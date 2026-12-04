// JURIA — GED : téléversement et téléchargement des pièces
const express = require("express");
const multer = require("multer");
const { pool } = require("../db");
const { saveObject, readObject, deleteObject, FichierIntrouvableError, enteteContentDisposition } = require("../storage");
const { filtreTypeFichier } = require("../uploadFilter");
const { requirePermission } = require("../permissions");
const { nomAvecExtension } = require("../nomDocument");
const { logAudit } = require("../audit");
const { estDocumentVisible, chargerContexteDossier } = require("../confidentialiteDocuments");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 }, // 30 Mo
  fileFilter: filtreTypeFichier,
});
const { voitHonoraires, documentHonoraires } = require("../honoraires");
const router = express.Router();

// POST /api/documents  (multipart/form-data)
// champs : fichier (binaire), dossier_id, categorie?, confidentialite?, nom?
router.post("/", requirePermission("documents.creer"), upload.single("fichier"), async (req, res) => {
  const b = req.body || {};
  if (!req.file) return res.status(400).json({ error: "Fichier manquant" });
  if (!b.dossier_id) return res.status(400).json({ error: "dossier_id requis" });
  try {
    const nom = b.nom && String(b.nom).trim() ? nomAvecExtension(b.nom, req.file.originalname) : req.file.originalname;
    // Versioning : version = max(version) + 1 pour le même dossier + nom
    const v = await pool.query(
      "SELECT COALESCE(MAX(version), 0) + 1 AS v FROM documents WHERE dossier_id = $1 AND nom = $2",
      [b.dossier_id, nom]
    );
    const version = v.rows[0].v;
    const dest = `${b.dossier_id}/${Date.now()}_${nom}`.replace(/\s+/g, "_");
    const chemin = await saveObject(req.file.buffer, dest, req.file.mimetype);

    const ins = await pool.query(
      `INSERT INTO documents
         (dossier_id, nom, categorie, version, statut, confidentialite,
          chemin_storage, type_mime, taille_octets, auteur_id, contient_honoraires)
       VALUES ($1,$2,COALESCE($3::categorie_document,'autre'),$4,'brouillon',COALESCE($5::confidentialite,'dossier'),$6,$7,$8,$9,$10)
       RETURNING id, nom, categorie, version, statut, confidentialite, cree_le`,
      [b.dossier_id, nom, b.categorie, version, b.confidentialite,
       chemin, req.file.mimetype, req.file.size, req.user.sub, documentHonoraires({ nom })]
    );
    res.status(201).json(ins.rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// GET /api/documents/:id/download  -> renvoie le fichier
// Défense en profondeur (28/09/2026) : la liste (`GET /api/dossiers/:id/
// documents`) ne renvoie déjà que les documents visibles pour l'appelant,
// mais l'URL de téléchargement reste directement joignable par id — même
// contrôle de confidentialité appliqué ici (voir confidentialiteDocuments.js).
router.get("/:id/download", async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT nom, type_mime, chemin_storage, dossier_id, confidentialite, contient_honoraires FROM documents WHERE id = $1",
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Document introuvable" });
    const contexte = await chargerContexteDossier(pool, rows[0].dossier_id, req.user);
    if (!estDocumentVisible(rows[0].confidentialite, contexte, req.user, false, rows[0].contient_honoraires)) {
      return res.status(403).json({ error: "Accès refusé (document à confidentialité restreinte)" });
    }
    const buf = await readObject(rows[0].chemin_storage);
    res.setHeader("Content-Type", rows[0].type_mime || "application/octet-stream");
    res.setHeader("Content-Disposition", enteteContentDisposition(rows[0].nom));
    res.send(buf);
  } catch (e) {
    if (e instanceof FichierIntrouvableError) {
      // Cas réel rencontré (28/08/2026) : documents déposés avant le
      // correctif GED du 21/08/2026 (GED_BUCKET absent), écrits sur le
      // disque éphémère du conteneur puis perdus au(x) redéploiement(s)
      // suivant(s) — fichier définitivement introuvable, pas une panne.
      return res.status(404).json({ error: "Fichier introuvable dans le stockage — probablement déposé avant le 21/08/2026 (perdu lors d'un redéploiement, cf. HISTORY.md) ; à retéléverser." });
    }
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/documents/:id/confidentialite  { confidentialite }
// Gap comblé (03/10/2026, audit Atelier d'actes) : documents.confidentialite
// (28/09/2026) n'était réglable qu'au moment du téléversement, jamais
// ensuite — aucun moyen de rendre confidentiel après coup un document déjà
// en GED (ex. une lettre de mission qui mentionne un montant sensible).
// Même permission que la création (documents.creer) : qui peut déjà choisir
// librement n'importe quel niveau à l'upload peut le corriger après coup,
// pas une nouvelle restriction inventée.
router.put("/:id/confidentialite", requirePermission("documents.creer"), async (req, res) => {
  const niveau = req.body?.confidentialite;
  if (!["dossier", "interne", "equipe", "restreint"].includes(niveau)) {
    return res.status(400).json({ error: "confidentialite invalide" });
  }
  try {
    const { rows } = await pool.query(
      "UPDATE documents SET confidentialite = $1::confidentialite WHERE id = $2 RETURNING id, nom, confidentialite",
      [niveau, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Document introuvable" });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/documents/:id/nom  { nom }
// Renomme la pièce (nom affiché seulement : le fichier stocké ne bouge pas). Extension
// verrouillée ; même permission que le téléversement ; tracé dans le journal d'audit.
router.put("/:id/nom", requirePermission("documents.creer"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, dossier_id, nom, confidentialite, contient_honoraires FROM documents WHERE id = $1", [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Document introuvable" });
    const ctx = await chargerContexteDossier(pool, rows[0].dossier_id, req.user);
    if (!estDocumentVisible(rows[0].confidentialite, ctx, req.user, false, rows[0].contient_honoraires)) {
      return res.status(403).json({ error: "Accès refusé (document à confidentialité restreinte)" });
    }
    const nom = nomAvecExtension(req.body?.nom, rows[0].nom);
    if (nom === rows[0].nom) return res.json({ id: rows[0].id, nom });
    const maj = await pool.query(
      "UPDATE documents SET nom = $1, modifie_le = NOW(), modifie_par = $2, contient_honoraires = contient_honoraires OR $4::boolean WHERE id = $3 RETURNING id, nom",
      [nom, req.user.sub, req.params.id, documentHonoraires({ nom })]
    );
    await logAudit({
      utilisateurId: req.user.sub, action: "document_renomme", entite: "document", entiteId: req.params.id,
      details: { dossier_id: rows[0].dossier_id, avant: rows[0].nom, apres: nom }, ip: req.ip,
    });
    res.json(maj.rows[0]);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// DELETE /api/documents/:id
// Constat utilisateur (28/08/2026) : « on ne peut pas supprimer de
// documents du GED » — confirmé, il n'existait tout simplement aucune
// route de suppression (ni permission dédiée, ni bouton côté écran), pas
// un souci de matrice de permissions comme suspecté. Ajouté ici, même
// patron que clients.js (kyc-pieces) et biblio.js — ouvert à tous les
// rôles par défaut (voir schema.sql), pas restreint à la direction.
// Supprime aussi l'objet physique (deleteObject, tolérant à un objet déjà
// absent) : les suppressions KYC/bibliothèque existantes ne le faisaient
// pas (gap déjà documenté le 21/08/2026, cf. HISTORY.md) — corrigé ici dès
// la création de cette route plutôt que reproduit.
router.delete("/:id", requirePermission("documents.supprimer"), async (req, res) => {
  try {
    const { rows } = await pool.query("SELECT chemin_storage, contient_honoraires FROM documents WHERE id = $1", [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: "Document introuvable" });
    if (rows[0].contient_honoraires && !(await voitHonoraires(req.user))) {
      return res.status(403).json({ error: "Accès refusé (document portant des honoraires)" });
    }
    await pool.query("DELETE FROM documents WHERE id = $1", [req.params.id]);
    await deleteObject(rows[0].chemin_storage);
    res.status(204).end();
  } catch (e) {
    // Contrainte de clé étrangère (ex. bulletin de paie archivant ce
    // document) : refus explicite plutôt qu'un 500 brut. Cas non atteint
    // en pratique aujourd'hui (cabinet.js n'écrit jamais bulletins_paie.
    // document_id), gardé par précaution.
    if (e.code === "23503") {
      return res.status(409).json({ error: "Ce document est référencé ailleurs (ex. un bulletin de paie archivé) et ne peut pas être supprimé." });
    }
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

module.exports = router;
