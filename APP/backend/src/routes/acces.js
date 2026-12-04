// JURIA — Accès & permissions : création de compte + validation à l'entrée,
// évolution des rôles, délégations d'accès temporaires/permanentes,
// consultation du journal d'audit.
// Toutes les routes de ce module sont réservées associé/admin (direction).
const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { pool } = require("../db");
const { requireRole } = require("../auth");
const { logAudit } = require("../audit");
const { CATALOGUE, CODES_VALIDES } = require("../permissions");
const { refusAction } = require("../rolesLimites");

const router = express.Router();
// Gestion des comptes/rôles/délégations : associé ou administrateur IT. La matrice de permissions ci-dessous (routes
// /permissions) applique une restriction plus étroite encore, volontairement
// écartée de cette garde commune — voir plus bas.
//
// associe_fondateur volontairement EXCLU (29/08/2026, correction explicite
// de l'utilisateur) : contrairement à la décision initiale du 17/08/2026
// (mêmes droits qu'associe SAUF la matrice), le module Accès & permissions
// dans son ensemble — comptes, délégations, journal d'audit — lui est
// désormais fermé, pas seulement la matrice.
//
// admin_general EXCLU à son tour (20/10/2026, correction explicite de
// l'utilisateur) : l'administratrice générale ne gère ni les comptes
// utilisateurs, ni les délégations, ni le journal d'audit, ni les comptes du
// cabinet. Ce retrait ne touche pas `parametres.cabinet.modifier` (case de la
// matrice, réglable à part).
router.use(requireRole("associe", "admin_it"));

// 14 statuts réels du cabinet (17/08/2026, complété après coup avec
// associe_fondateur, la distinction avocat_stagiaire/stagiaire, puis
// agent_liaison le 01/12/2026) — voir CLAUDE.md pour le détail de chacun.
const ROLES_VALIDES = [
  "associe", "associe_fondateur", "of_counsel", "collaborateur",
  "avocat_stagiaire", "stagiaire", "juriste",
  "admin_general", "assistante", "comptable", "assistant_comptable",
  "admin_it", "archiviste", "agent_liaison",
];

// Mot de passe temporaire lisible (12 caractères, sans caractères ambigus).
function genererMotDePasseTemporaire() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(crypto.randomBytes(12))
    .map((b) => alphabet[b % alphabet.length])
    .join("");
}

// POST /api/acces/utilisateurs  { code, prenom, nom, email, role, pole?, taux_horaire? }
// Crée le compte INACTIF (en attente de validation) et renvoie un mot de
// passe temporaire — affiché une seule fois dans cette réponse, jamais
// journalisé ni récupérable ensuite. Le compte ne pourra se connecter
// qu'après validation explicite (POST .../valider).
router.post("/utilisateurs", async (req, res) => {
  const b = req.body || {};
  if (!b.code || !b.prenom || !b.nom || !b.email || !ROLES_VALIDES.includes(b.role)) {
    return res.status(400).json({ error: "code, prenom, nom, email et role (valide) requis" });
  }
  const motDePasseTemporaire = genererMotDePasseTemporaire();
  try {
    const hash = await bcrypt.hash(motDePasseTemporaire, 10);
    const { rows } = await pool.query(
      `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, pole, actif, taux_horaire)
       VALUES ($1,$2,$3,$4,$5,$6::role_utilisateur,$7,FALSE,COALESCE($8,0))
       RETURNING id, code, prenom, nom, email, role`,
      [b.code, b.prenom, b.nom, b.email, hash, b.role, b.pole || null, b.taux_horaire ?? null]
    );
    await logAudit({
      utilisateurId: req.user.sub, action: "creer_compte", entite: "utilisateurs",
      entiteId: rows[0].id, details: { role: b.role }, ip: req.ip,
    });
    res.status(201).json({ ...rows[0], mot_de_passe_temporaire: motDePasseTemporaire });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// POST /api/acces/utilisateurs/:id/valider
// Première activation d'un compte en attente (distincte de la réactivation
// après suspension : renseigne valide_par/valide_le, une seule fois).
router.post("/utilisateurs/:id/valider", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE utilisateurs SET actif = TRUE, valide_par = $1, valide_le = now()
       WHERE id = $2 AND valide_le IS NULL
       RETURNING id, prenom, nom, actif, valide_le`,
      [req.user.sub, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Compte introuvable ou déjà validé" });
    await logAudit({ utilisateurId: req.user.sub, action: "valider_compte", entite: "utilisateurs", entiteId: req.params.id, ip: req.ip });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/acces/utilisateurs/:id/reinitialiser-mot-de-passe
// Génère un nouveau mot de passe temporaire pour un compte existant (mot de
// passe oublié). N'affecte ni le rôle, ni le statut actif/suspendu/en attente
// du compte — seule la connexion redevient possible avec ce nouveau mot de
// passe. Affiché une seule fois, jamais journalisé en clair.
router.post("/utilisateurs/:id/reinitialiser-mot-de-passe", async (req, res) => {
  const motDePasseTemporaire = genererMotDePasseTemporaire();
  try {
    const hash = await bcrypt.hash(motDePasseTemporaire, 10);
    const { rows } = await pool.query(
      `UPDATE utilisateurs SET mot_de_passe = $1 WHERE id = $2 RETURNING id, prenom, nom`,
      [hash, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Compte introuvable" });
    await logAudit({ utilisateurId: req.user.sub, action: "reinitialiser_mot_de_passe", entite: "utilisateurs", entiteId: req.params.id, ip: req.ip });
    res.json({ ...rows[0], mot_de_passe_temporaire: motDePasseTemporaire });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/acces/utilisateurs/:id  { code?, prenom?, nom?, email?, pole?, taux_horaire? }
// Corrige la fiche d'un compte existant (ex. e-mail erroné à la création) —
// jamais le rôle (route dédiée ci-dessous) ni le mot de passe (routes
// dédiées plus haut). Un champ omis garde sa valeur actuelle (COALESCE,
// même patron que dossiers.js/clients.js).
router.put("/utilisateurs/:id", async (req, res) => {
  const b = req.body || {};
  if (!b.code && !b.prenom && !b.nom && !b.email && !b.pole && b.taux_horaire === undefined) {
    return res.status(400).json({ error: "Au moins un champ à modifier (code, prenom, nom, email, pole, taux_horaire)" });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE utilisateurs SET
         code = COALESCE($1, code), prenom = COALESCE($2, prenom),
         nom = COALESCE($3, nom), email = COALESCE($4, email),
         pole = COALESCE($5::pole_cabinet, pole),
         taux_horaire = COALESCE($6, taux_horaire)
       WHERE id = $7
       RETURNING id, code, prenom, nom, email, role, pole, taux_horaire`,
      [b.code || null, b.prenom || null, b.nom || null, b.email || null, b.pole || null, b.taux_horaire ?? null, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Compte introuvable" });
    await logAudit({
      utilisateurId: req.user.sub, action: "modifier_compte", entite: "utilisateurs",
      entiteId: req.params.id, details: b, ip: req.ip,
    });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// PUT /api/acces/utilisateurs/:id/role  { role }
router.put("/utilisateurs/:id/role", async (req, res) => {
  const { role } = req.body || {};
  if (!ROLES_VALIDES.includes(role)) return res.status(400).json({ error: "Rôle invalide" });
  try {
    const { rows } = await pool.query(
      "UPDATE utilisateurs SET role = $1::role_utilisateur WHERE id = $2 RETURNING id, prenom, nom, role",
      [role, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Utilisateur introuvable" });
    await logAudit({
      utilisateurId: req.user.sub, action: "update_role", entite: "utilisateurs",
      entiteId: req.params.id, details: { nouveau_role: role }, ip: req.ip,
    });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// PUT /api/acces/utilisateurs/:id/actif  { actif }
router.put("/utilisateurs/:id/actif", async (req, res) => {
  const { actif } = req.body || {};
  try {
    const { rows } = await pool.query(
      "UPDATE utilisateurs SET actif = $1 WHERE id = $2 RETURNING id, prenom, nom, actif",
      [!!actif, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Utilisateur introuvable" });
    await logAudit({
      utilisateurId: req.user.sub, action: actif ? "reactiver_compte" : "desactiver_compte",
      entite: "utilisateurs", entiteId: req.params.id, ip: req.ip,
    });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/acces/delegations/catalogue-actions (09/10/2026) — inventaire
// des 80 actions (code/module/label) pour peupler le sélecteur "Action
// déléguée" du formulaire. Volontairement distinct de GET /permissions
// (réservé associe+admin_it, qui expose en plus l'état TRUE/FAUX par rôle,
// plus sensible) : la simple liste des noms d'action n'a rien de sensible,
// et la garde commune ci-dessus ne laisse passer que associe/admin_it.
router.get("/delegations/catalogue-actions", (req, res) => {
  res.json(CATALOGUE);
});

// GET /api/acces/delegations?utilisateur_id=&actif=
router.get("/delegations", async (req, res) => {
  const { utilisateur_id, actif } = req.query;
  const params = [];
  const clauses = [];
  if (utilisateur_id) { params.push(utilisateur_id); clauses.push(`d.utilisateur_id = $${params.length}`); }
  if (actif !== undefined) { params.push(actif === "true"); clauses.push(`d.actif = $${params.length}`); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  try {
    const { rows } = await pool.query(
      `SELECT d.id, d.portee, d.description, d.action_code, d.date_debut, d.date_fin, d.motif, d.actif,
              u.prenom || ' ' || u.nom AS utilisateur,
              a.prenom || ' ' || a.nom AS accorde_par
       FROM delegations_acces d
       JOIN utilisateurs u ON u.id = d.utilisateur_id
       LEFT JOIN utilisateurs a ON a.id = d.accorde_par
       ${where}
       ORDER BY d.date_debut DESC`,
      params
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/acces/delegations  { utilisateur_id, portee, description, action_code?, date_debut?, date_fin?, motif? }
// action_code (09/10/2026) : optionnel — une délégation reste possible
// sans action précise (simple note, comme avant cette évolution), mais si
// fournie, elle doit exister dans le catalogue ET devient alors RÉELLEMENT
// effective (voir permissions.js estAutorise()) pendant toute la période de
// la délégation, pas seulement un registre déclaratif.
router.post("/delegations", async (req, res) => {
  const b = req.body || {};
  if (!b.utilisateur_id || !b.description) return res.status(400).json({ error: "utilisateur_id et description requis" });
  if (b.action_code && !CODES_VALIDES.has(b.action_code)) {
    return res.status(400).json({ error: "action_code invalide" });
  }
  try {
    if (b.action_code) {
      const { rows: [cible] } = await pool.query("SELECT role::text AS role FROM utilisateurs WHERE id = $1::uuid", [b.utilisateur_id]);
      const refus = cible ? refusAction(cible.role, b.action_code) : null;
      if (refus) return res.status(400).json({ error: refus });
    }
    const { rows } = await pool.query(
      `INSERT INTO delegations_acces (utilisateur_id, accorde_par, portee, description, action_code, date_debut, date_fin, motif)
       VALUES ($1,$2,COALESCE($3::portee_delegation,'temporaire'),$4,$5,COALESCE($6,current_date),$7,$8)
       RETURNING id, portee, description, action_code, date_debut, date_fin`,
      [b.utilisateur_id, req.user.sub, b.portee, b.description, b.action_code || null, b.date_debut || null, b.date_fin || null, b.motif || null]
    );
    await logAudit({
      utilisateurId: req.user.sub, action: "accorder_delegation", entite: "delegations_acces",
      entiteId: rows[0].id, details: { utilisateur_id: b.utilisateur_id, description: b.description, action_code: b.action_code || null }, ip: req.ip,
    });
    res.status(201).json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// POST /api/acces/delegations/:id/revoquer
router.post("/delegations/:id/revoquer", async (req, res) => {
  try {
    const { rows } = await pool.query(
      "UPDATE delegations_acces SET actif = FALSE WHERE id = $1 RETURNING id, actif",
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Délégation introuvable" });
    await logAudit({ utilisateurId: req.user.sub, action: "revoquer_delegation", entite: "delegations_acces", entiteId: req.params.id, ip: req.ip });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

const { voitHonoraires } = require("../honoraires");

const ENTITES_HONORAIRES = ["factures", "paiements", "dossiers", "clients", "temps"];
const CLE_MONTANT = /montant|honoraires_precision|acompte|taux_horaire|_ttc|_ht$|^ttc$|^ht$|frais|encaisse/i;
const masquer = (v) => {
  if (Array.isArray(v)) return v.map(masquer);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, CLE_MONTANT.test(k) && x !== null ? "masqué" : masquer(x)]));
};
const sansMontants = (ligne) => (ENTITES_HONORAIRES.includes(ligne.entite) ? { ...ligne, details: masquer(ligne.details) } : ligne);

// GET /api/acces/audit?utilisateur_id=&entite=&action=&depuis=&jusqu_au=&limit=
// Filtres étendus le 09/10/2026 (demande explicite de l'utilisateur :
// pouvoir identifier au besoin, par le code d'un profil — mda/mdj/bco…,
// ce qui est déjà exposé par le sélecteur d'utilisateur côté écran —
// telle ou telle action effectuée). `utilisateur_id`/`entite` existaient
// déjà côté API sans jamais être câblés par le frontend ; `action` et la
// plage de dates (`depuis`/`jusqu_au`, bornes incluses sur la DATE,
// indépendante de l'heure) sont nouveaux. `u.code` ajouté à la sélection —
// résolu par jointure comme ailleurs dans l'appli (ex. audiences.js), pas
// dupliqué dans journal_audit lui-même.
router.get("/audit", async (req, res) => {
  const { utilisateur_id, entite, action } = req.query;
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const params = [];
  const clauses = [];
  if (utilisateur_id) { params.push(utilisateur_id); clauses.push(`j.utilisateur_id = $${params.length}`); }
  if (entite) { params.push(entite); clauses.push(`j.entite = $${params.length}`); }
  if (action) { params.push(action); clauses.push(`j.action = $${params.length}`); }
  if (req.query.depuis) { params.push(req.query.depuis); clauses.push(`j.horodatage >= $${params.length}::date`); }
  if (req.query.jusqu_au) { params.push(req.query.jusqu_au); clauses.push(`j.horodatage < $${params.length}::date + interval '1 day'`); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(limit);
  try {
    const { rows } = await pool.query(
      `SELECT j.id, j.action, j.entite, j.entite_id, j.details, j.horodatage,
              u.code AS utilisateur_code, u.prenom || ' ' || u.nom AS utilisateur
       FROM journal_audit j
       LEFT JOIN utilisateurs u ON u.id = j.utilisateur_id
       ${where}
       ORDER BY j.horodatage DESC LIMIT $${params.length}`,
      params
    );
    // 04/12/2026 — les montants d'honoraires et de factures ne se lisent pas par le journal.
    res.json((await voitHonoraires(req.user)) ? rows : rows.map(sansMontants));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// Matrice de permissions : restreinte à Associé + Administrateur IT
// uniquement — l'associé-fondateur a les mêmes droits qu'un associé
// classique PARTOUT AILLEURS dans ce module, mais est explicitement exclu
// de la matrice elle-même (précision de l'utilisateur, 17/08/2026). Les
// deux middlewares s'appliquent en ET : même si le garde commun ci-dessus
// laisse passer associe_fondateur/admin_general, celui-ci les rejette
// spécifiquement sur ces deux routes.
const requireAssocieOuAdminIt = requireRole("associe", "admin_it");

// GET /api/acces/permissions — catalogue complet croisé avec les valeurs
// actuelles (une case sans ligne en base est retournée à false : aucun accès
// implicite, cohérent avec requirePermission()).
router.get("/permissions", requireAssocieOuAdminIt, async (req, res) => {
  try {
    const { rows } = await pool.query("SELECT role, action_code, autorise FROM permissions_role");
    const valeurs = {};
    for (const r of rows) valeurs[`${r.role}::${r.action_code}`] = r.autorise;
    res.json({
      catalogue: CATALOGUE,
      roles: ROLES_VALIDES,
      valeurs, // clé "role::action_code" -> booléen ; absente = false
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/acces/permissions  { role, action_code, autorise }
router.put("/permissions", requireAssocieOuAdminIt, async (req, res) => {
  const { role, action_code, autorise } = req.body || {};
  if (!ROLES_VALIDES.includes(role)) return res.status(400).json({ error: "Rôle invalide" });
  if (!CODES_VALIDES.has(action_code)) return res.status(400).json({ error: "Action inconnue" });
  const refus = autorise ? refusAction(role, action_code) : null;
  if (refus) return res.status(400).json({ error: refus });
  try {
    const { rows } = await pool.query(
      `INSERT INTO permissions_role (role, action_code, autorise, maj_par, maj_le)
       VALUES ($1::role_utilisateur,$2,$3,$4,now())
       ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise, maj_par = EXCLUDED.maj_par, maj_le = now()
       RETURNING role, action_code, autorise`,
      [role, action_code, !!autorise, req.user.sub]
    );
    await logAudit({
      utilisateurId: req.user.sub, action: "maj_permission", entite: "permissions_role",
      entiteId: null, details: { role, action_code, autorise: !!autorise }, ip: req.ip,
    });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

module.exports = router;
