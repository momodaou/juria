// JURIA — Facturation & paiements
const express = require("express");
const { pool } = require("../db");
const { requirePermission, requireAnyPermission, estAutorise } = require("../permissions");
const { voitRestreintes } = require("../honoraires");
const traduction = require("../traduction");
const { envoyerFacturePdf, chargerDonnees, champsTraduisibles, traductionAJour, traductionIncomplete } = require("../facturePdf");
const { logAudit, diffChamps } = require("../audit");
const { declencherSansEchec } = require("../retrocessionsAuto");
const { procedureDe } = require("../instanceActuelle");
const { MOYENS, comptesEligibles, preparerReglement, referenceCourte, PAR_CODE } = require("../moyensPaiement");
const router = express.Router();

// Qui supporte les frais retenus en route (virement de l'étranger, mobile money,
// transferts) : indiqué à la saisie, sinon d'après la mention de la facture.
// Frais à la charge du client : seule la somme réellement reçue (nette) est
// imputée sur la facture, qui reste due des frais ; à la charge du cabinet : le
// montant payé est imputé en entier.
function fraisACharge(demande, mention) {
  if (demande === "client" || demande === "cabinet") return demande;
  return /charge du client/i.test(mention || "") ? "client" : "cabinet";
}
function montantImpute(montant, frais, charge) {
  return frais > 0 && charge === "client" ? montant - frais : montant;
}

// Recalcule et met à jour le statut d'une facture selon les paiements reçus.
async function majStatut(factureId) {
  const f = await pool.query("SELECT montant_ttc FROM factures WHERE id = $1", [factureId]);
  if (!f.rows[0]) return;
  const ttc = Number(f.rows[0].montant_ttc);
  const p = await pool.query("SELECT COALESCE(SUM(montant),0) AS regle FROM paiements WHERE facture_id = $1", [factureId]);
  const regle = Number(p.rows[0].regle);
  let statut = "emise";
  if (regle <= 0) statut = "emise";
  else if (regle < ttc) statut = "partielle";
  else statut = "payee";
  await pool.query("UPDATE factures SET statut = $1 WHERE id = $2", [statut, factureId]);
  // Rétrocessions des avocats apporteurs : nées à l'encaissement intégral (13/11/2026), sans jamais faire échouer le paiement.
  if (statut === "payee") await declencherSansEchec(factureId);
  return statut;
}

// Résout le taux XOF applicable à une devise pour une facture qu'on émet
// maintenant, et le FIGE (règle « verrouillé à l'émission » du cahier des
// charges) :
//  - devise à parité fixe (XOF, EUR) : le taux vient de devises.parite_xof,
//    non négociable (ex. EUR = 655,957, arrimage BCEAO) — un taux_applique
//    fourni par l'appelant est ignoré pour ces devises.
//  - devise flottante (USD, GBP...) : soit l'appelant fournit b.taux_applique
//    pour CETTE facture (et on l'archive dans taux_change pour historique),
//    soit on reprend le dernier taux_change connu pour cette devise ; sans
//    l'un ou l'autre, on refuse (pas de taux inventé).
async function resoudreTauxChange(devise, tauxFourni, userId) {
  const d = await pool.query("SELECT code, flottante, parite_xof, actif FROM devises WHERE code = $1", [devise]);
  if (!d.rows[0] || !d.rows[0].actif) {
    return { erreur: `Devise inconnue ou inactive : ${devise}` };
  }
  const dev = d.rows[0];
  if (!dev.flottante) {
    return { taux: Number(dev.parite_xof) };
  }
  if (tauxFourni != null) {
    const taux = Number(tauxFourni);
    if (!(taux > 0)) return { erreur: "taux_applique invalide" };
    await pool.query(
      `INSERT INTO taux_change (devise_code, taux_vers_xof, source, saisi_par)
       VALUES ($1,$2,'saisie manuelle (facture)',$3)
       ON CONFLICT (devise_code, date_taux) DO UPDATE SET taux_vers_xof = EXCLUDED.taux_vers_xof`,
      [devise, taux, userId]
    );
    return { taux };
  }
  const t = await pool.query(
    "SELECT taux_vers_xof FROM taux_change WHERE devise_code = $1 ORDER BY date_taux DESC LIMIT 1",
    [devise]
  );
  if (!t.rows[0]) {
    return { erreur: `Aucun taux de change enregistré pour ${devise} — fournir taux_applique.` };
  }
  return { taux: Number(t.rows[0].taux_vers_xof) };
}

// GET /api/factures/moyens-paiement — catalogue des moyens d'encaissement et de
// leurs références (20/10/2026), d'après lequel l'écran construit le formulaire.
// GET /api/factures/debours?dossier_id= — frais avancés à refacturer sur CE dossier (04/12/2026) : qui émet des factures
// doit les voir pour ne pas les oublier, sans avoir accès au reste des dépenses (ni moyen, ni compte, ni bénéficiaire).
router.get("/debours", requirePermission("factures.creer"), async (req, res) => {
  const { dossier_id } = req.query;
  if (!/^[0-9a-f-]{36}$/i.test(String(dossier_id || ""))) return res.status(400).json({ error: "dossier_id requis" });
  try {
    const { rows } = await pool.query(
      `SELECT id, date_depense, libelle, montant FROM depenses
       WHERE dossier_id = $1::uuid AND refacturable_client = TRUE AND statut = 'decaissee' AND facture_id IS NULL
       ORDER BY date_depense DESC, cree_le DESC`,
      [dossier_id]);
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// Informations de paiement imprimées sur la facture (31/12/2026) : compte choisi + portefeuilles mobile money cochés dans Accès &
// permissions (défaut, comportement historique), compte choisi seul, ou aucune coordonnée de paiement.
const AFFICHAGES_PAIEMENT = ["compte_et_mobile", "compte", "aucun"];

// Fiche payeur minimale (30/12/2026) : lecture et contrôle des champs saisis, puis création. Sert à l'émission et à la correction.
function lireFichePayeur(n) {
  const texte = (v) => (String(v ?? "").trim() || null);
  const type = ["physique", "morale", "entrepreneur_individuel"].includes(n?.type) ? n.type : "morale";
  const fiche = { type, denomination: texte(n?.denomination), prenom: texte(n?.prenom), nom: texte(n?.nom),
    adresse: texte(n?.adresse), ville: texte(n?.ville), pays: texte(n?.pays), rccm: texte(n?.rccm), nif: texte(n?.nif) };
  const manque = type === "morale" ? !fiche.denomination : !fiche.nom;
  return { fiche, erreur: manque ? (type === "morale" ? "Nom du payeur requis." : "Nom du payeur requis (nom et prénom).") : null };
}
async function creerFichePayeur(db, fiche, req) {
  const { rows: [nouveau] } = await db.query(
    `INSERT INTO clients (type, denomination, prenom, nom, adresse, ville, pays, rccm, nif, cree_par)
     VALUES ($1::type_client,$2,$3,$4,$5,$6,COALESCE($7,'Mali'),$8,$9,$10::uuid) RETURNING id`,
    [fiche.type, fiche.type === "morale" ? fiche.denomination : null, fiche.prenom, fiche.type === "morale" ? null : fiche.nom,
     fiche.adresse, fiche.ville, fiche.pays, fiche.rccm, fiche.nif, req.user.sub]);
  await logAudit({ utilisateurId: req.user.sub, action: "creer_client", entite: "clients", entiteId: nouveau.id,
    details: { via: "payeur_facture", denomination: fiche.denomination || fiche.nom }, ip: req.ip });
  return nouveau.id;
}

// Une facture à diffusion restreinte ne s'ouvre (PDF, paiements) que pour les personnes habilitées et son auteur.
async function accesRestreint(req, res, next) {
  try {
    const { rows: [f] } = await pool.query("SELECT diffusion_restreinte, emise_par FROM factures WHERE id = $1", [req.params.id]);
    if (f?.diffusion_restreinte && f.emise_par !== req.user.sub && !(await voitRestreintes(req.user))) {
      return res.status(403).json({ error: "Facture à diffusion restreinte." });
    }
    next();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
}

router.get("/moyens-paiement", requirePermission("factures.consulter"), (req, res) => {
  res.json(MOYENS.map((m) => ({ code: m.code, libelle: m.libelle, famille: m.famille, frais: !!m.frais, champs: m.champs })));
});

// GET /api/factures/moyens-paiement/:code/comptes — comptes pouvant recevoir ce moyen.
router.get("/moyens-paiement/:code/comptes", requirePermission("factures.consulter"), async (req, res) => {
  const moyen = PAR_CODE[req.params.code];
  if (!moyen) return res.status(404).json({ error: "Moyen inconnu" });
  try { res.json(await comptesEligibles(pool, moyen)); }
  catch (e) { console.error(e); res.status(500).json({ error: "Erreur serveur" }); }
});

// GET /api/factures/especes-a-deposer — encaissements en espèces pas encore déposés en banque.
router.get("/especes-a-deposer", requirePermission("factures.consulter"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.id, p.facture_id, f.numero AS facture_numero, p.date_paiement, p.montant, p.devise,
              p.references_paiement->>'numero_recu' AS numero_recu,
              COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client
       FROM paiements p JOIN factures f ON f.id = p.facture_id JOIN clients c ON c.id = COALESCE(f.payeur_client_id, f.client_id)
       WHERE p.depot_statut = 'en_attente' AND ($1::boolean OR NOT f.diffusion_restreinte OR f.emise_par = $2::uuid) ORDER BY p.date_paiement, p.cree_le`,
      [await voitRestreintes(req.user), req.user.sub]
    );
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: "Erreur serveur" }); }
});

// POST /api/factures/paiements/:paiementId/depot { compte_id, date_depot? } — enregistre le
// dépôt en banque d'un encaissement en espèces.
router.post("/paiements/:paiementId/depot", requirePermission("factures.paiement.ajouter"), async (req, res) => {
  const b = req.body || {};
  if (!b.compte_id) return res.status(400).json({ error: "Compte de dépôt requis." });
  const date = b.date_depot || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || new Date(date) > new Date()) return res.status(400).json({ error: "Date de dépôt invalide." });
  try {
    const { rows: [p] } = await pool.query("SELECT id, facture_id, depot_statut FROM paiements WHERE id = $1", [req.params.paiementId]);
    if (!p) return res.status(404).json({ error: "Paiement introuvable" });
    if (p.depot_statut !== "en_attente") return res.status(409).json({ error: "Cet encaissement n'est pas en attente de dépôt." });
    const eligibles = await comptesEligibles(pool, PAR_CODE.especes);
    if (!eligibles.some((c) => c.id === b.compte_id)) return res.status(400).json({ error: "Ce compte ne peut pas recevoir un dépôt d'espèces." });
    await pool.query("UPDATE paiements SET depot_statut = 'depose', date_depot = $1::date, compte_id = $2::uuid WHERE id = $3", [date, b.compte_id, p.id]);
    await logAudit({ utilisateurId: req.user.sub, action: "deposer_especes", entite: "factures", entiteId: p.facture_id,
      details: { paiement_id: p.id, compte_id: b.compte_id, date_depot: date }, ip: req.ip });
    res.json({ id: p.id, depot_statut: "depose" });
  } catch (e) { console.error(e); res.status(500).json({ error: "Erreur serveur" }); }
});

// GET /api/factures?statut=  |  GET /api/factures/impayees
router.get("/impayees", requirePermission("factures.consulter"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.id, f.numero, c.id AS client_id, f.montant_ttc, f.devise, f.statut, f.date_echeance,
              COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client,
              f.montant_ttc - COALESCE((SELECT SUM(montant) FROM paiements p WHERE p.facture_id = f.id),0) AS reste
       FROM factures f JOIN clients c ON c.id = COALESCE(f.payeur_client_id, f.client_id)
       WHERE f.statut IN ('emise','partielle','impayee') AND ($1::boolean OR NOT f.diffusion_restreinte OR f.emise_par = $2::uuid)
       ORDER BY f.date_echeance NULLS LAST`,
      [await voitRestreintes(req.user), req.user.sub]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/factures/encaissements?mode=&debut=&fin=&client_id=&dossier_id=
// Vue "Encaissements" (16/10/2026) : une ligne par PAIEMENT (et non par
// facture, qui peut être réglée par plusieurs moyens), avec le total par
// moyen de paiement en FCFA (montant_xof, repli sur montant pour XOF).
router.get("/encaissements", requirePermission("factures.consulter"), async (req, res) => {
  const { mode, debut, fin, client_id, dossier_id } = req.query;
  const params = [];
  const clauses = [];
  if (mode) { params.push(mode); clauses.push(`p.mode = $${params.length}::mode_paiement`); }
  if (debut) { params.push(debut); clauses.push(`p.date_paiement >= $${params.length}::date`); }
  if (fin) { params.push(fin); clauses.push(`p.date_paiement <= $${params.length}::date`); }
  if (client_id) { params.push(client_id); clauses.push(`COALESCE(f.payeur_client_id, f.client_id) = $${params.length}::uuid`); }
  if (dossier_id) { params.push(dossier_id); clauses.push(`f.dossier_id = $${params.length}::uuid`); }
  try {
    params.push(await voitRestreintes(req.user), req.user.sub);
    clauses.push(`($${params.length - 1}::boolean OR NOT f.diffusion_restreinte OR f.emise_par = $${params.length}::uuid)`);
    const where = `WHERE ${clauses.join(" AND ")}`;
    const { rows } = await pool.query(
      `SELECT p.id, p.facture_id, f.numero AS facture_numero, c.id AS client_id, f.dossier_id,
              d.numero AS dossier_numero, p.date_paiement, p.mode, p.montant, p.devise,
              COALESCE(p.montant_xof, p.montant) AS montant_xof, p.reference,
              p.frais_retenus, p.frais_a_charge, p.depot_statut, cb.intitule AS compte_intitule,
              COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client
       FROM paiements p
       JOIN factures f ON f.id = p.facture_id
       JOIN clients c ON c.id = COALESCE(f.payeur_client_id, f.client_id)
       LEFT JOIN dossiers d ON d.id = f.dossier_id
       LEFT JOIN comptes_bancaires cb ON cb.id = p.compte_id
       ${where}
       ORDER BY p.date_paiement DESC, p.cree_le DESC LIMIT 500`,
      params
    );
    const totaux = {};
    for (const r of rows) {
      const t = (totaux[r.mode] ||= { mode: r.mode, nb: 0, montant_xof: 0 });
      t.nb += 1;
      t.montant_xof += Number(r.montant_xof);
    }
    res.json({
      lignes: rows,
      totaux: Object.values(totaux).sort((a, b) => b.montant_xof - a.montant_xof),
      total_xof: rows.reduce((s, r) => s + Number(r.montant_xof), 0),
      tronque: rows.length >= 500,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

router.get("/", requireAnyPermission(["factures.consulter", "factures.consulter_dossiers"]), async (req, res) => {
  const { statut, dossier_id, client_id, etat } = req.query;
  const params = [];
  const clauses = [];
  if (statut) { params.push(statut); clauses.push(`f.statut = $${params.length}::statut_facture`); }
  // Filtres métier (16/10/2026) : "payee" = intégralement réglée (soldée),
  // "non_soldee" = reste à payer (émise ou partielle), "partielle", "annulee",
  // "en_retard" = échéance dépassée avec un reliquat. Le statut "impayee"
  // n'est jamais posé : le retard est dérivé, pas stocké.
  const REGLE = "COALESCE((SELECT SUM(p.montant) FROM paiements p WHERE p.facture_id = f.id),0)";
  if (etat === "payee") clauses.push("f.statut = 'payee'");
  else if (etat === "non_soldee") clauses.push("f.statut IN ('emise','partielle')");
  else if (etat === "partielle") clauses.push("f.statut = 'partielle'");
  else if (etat === "annulee") clauses.push("f.statut = 'annulee'");
  else if (etat === "en_retard") clauses.push(`f.statut IN ('emise','partielle') AND f.date_echeance < current_date AND f.montant_ttc - ${REGLE} > 0`);
  try {
    // 04/12/2026 — sans la consultation d'ensemble, un seul dossier à la fois : ses factures, plus les factures
    // d'abonnement de son client (pour ne pas facturer deux fois). Jamais la liste du cabinet.
    if (await estAutorise(req.user.role, "factures.consulter", req.user.sub)) {
      if (dossier_id) { params.push(dossier_id); clauses.push(`f.dossier_id = $${params.length}`); }
      if (client_id) { params.push(client_id); clauses.push(`(f.client_id = $${params.length} OR f.payeur_client_id = $${params.length})`); }
    } else {
      if (!/^[0-9a-f-]{36}$/i.test(String(dossier_id || ""))) {
        return res.status(403).json({ error: "Choisissez un dossier : seule la consultation par dossier vous est ouverte." });
      }
      params.push(dossier_id);
      clauses.push(`(f.dossier_id = $${params.length}::uuid OR (f.dossier_id IS NULL AND f.client_id = (
        SELECT cl.id FROM dossiers ds JOIN clients cl ON cl.id = ds.client_id
        WHERE ds.id = $${params.length}::uuid AND cl.abonnement_periodicite IS NOT NULL)))`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const { rows } = await pool.query(
      `SELECT f.id, f.numero, f.objet, f.mode, f.montant_ht, f.taux_tva, f.montant_frais, f.montant_debours, f.montant_ttc, f.devise,
              f.taux_applique, f.montant_ttc_xof, f.statut, f.mention, f.mode_reglement, f.compte_reglement_id,
              f.date_emission, f.numero_origine, f.date_echeance, f.dossier_id, f.client_id, f.retro_exclue, f.avec_tva, f.motif_exoneration, ${procedureDe("f").select},
              f.emise_par, f.diffusion_restreinte, f.restriction_motif, f.payeur_client_id, f.affichage_paiement,
              COALESCE(NULLIF(py.denomination, ''), py.prenom || ' ' || py.nom) AS payeur_nom,
              (SELECT u.prenom || ' ' || u.nom FROM utilisateurs u WHERE u.id = f.emise_par) AS emise_par_nom,
              f.cree_le, inter.nom AS modifiee_par_nom, inter.le AS modifiee_le,
              COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client,
              d.numero AS dossier_numero,
              COALESCE((SELECT SUM(p.montant) FROM paiements p WHERE p.facture_id = f.id),0) AS encaisse,
              CASE WHEN f.statut = 'annulee' THEN 0
                   ELSE f.montant_ttc - COALESCE((SELECT SUM(p.montant) FROM paiements p WHERE p.facture_id = f.id),0) END AS reliquat
       FROM factures f
       JOIN clients c ON c.id = f.client_id
       LEFT JOIN clients py ON py.id = f.payeur_client_id
       LEFT JOIN dossiers d ON d.id = f.dossier_id
       LEFT JOIN LATERAL (
         SELECT u.prenom || ' ' || u.nom AS nom, j.horodatage AS le
         FROM journal_audit j JOIN utilisateurs u ON u.id = j.utilisateur_id
         WHERE j.entite = 'factures' AND j.entite_id = f.id AND j.action IN ('modifier_facture', 'annuler_facture')
         ORDER BY j.horodatage DESC LIMIT 1
       ) inter ON TRUE
       ${procedureDe("f").join}
       ${where}
       ORDER BY f.cree_le DESC LIMIT 200`,
      params
    );
    // Rétrocessions (13/11/2026) : l'indicateur « exclue de la rétrocession » n'est communiqué qu'aux profils concernés.
    if (!(await estAutorise(req.user.role, "retrocessions.consulter", req.user.sub))) rows.forEach((r) => { delete r.retro_exclue; });
    if (await voitRestreintes(req.user)) return res.json(rows);
    // Diffusion restreinte : une simple mention (numéro et date) ; sous un filtre d'état, la ligne disparaît pour ne rien révéler.
    const filtreEtat = Boolean(statut || etat);
    res.json(rows.flatMap((r) => {
      if (r.diffusion_restreinte && r.emise_par !== req.user.sub) {
        return filtreEtat ? [] : [{ id: r.id, numero: r.numero, date_emission: r.date_emission, client_id: r.client_id, client: r.client,
          dossier_id: r.dossier_id, dossier_numero: r.dossier_numero, restreinte: true }];
      }
      const { restriction_motif, ...reste } = r;
      return [reste];
    }));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// Vérifie qu'un lot de lignes (temps ou dépenses) verrouillées appartient
// toutes à un même dossier, cohérent avec dossierId s'il est déjà connu —
// factorisé pour éviter de dupliquer la même logique entre temps_ids et
// depense_ids (voir diagnostic Facturation, 22-25/08/2026).
function verifierDossierUnique(rows, dossierIdConnu) {
  const distincts = new Set(rows.map((r) => r.dossier_id));
  if (distincts.size > 1) return { erreur: "Les lignes sélectionnées appartiennent à des dossiers différents." };
  const dossierLignes = rows[0].dossier_id;
  if (dossierIdConnu && dossierLignes && dossierIdConnu !== dossierLignes) {
    return { erreur: "dossier_id ne correspond pas au dossier des lignes sélectionnées." };
  }
  return { dossierId: dossierLignes || dossierIdConnu };
}

// 07/11/2026 — factures émises avant JURIA : la date d'émission peut être indiquée (jamais dans le futur) et un
// « N° d'origine » facultatif garde le lien avec l'ancien numéro. Le numéro JURIA reste automatique (année de la date d'émission).
function lireDateEmission(valeur) {
  if (valeur === undefined || valeur === null || valeur === "") return { date: null };
  const v = String(valeur);
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
    return { erreur: "Date d'émission invalide (AAAA-MM-JJ)." };
  }
  if (v > new Date().toISOString().slice(0, 10)) return { erreur: "La date d'émission ne peut pas être dans le futur." };
  if (v < "2000-01-01") return { erreur: "Date d'émission invalide (antérieure à 2000)." };
  return { date: v };
}
function lireNumeroOrigine(valeur) {
  if (valeur === undefined || valeur === null) return { numero: null };
  const v = String(valeur).trim();
  if (v.length > 60) return { erreur: "N° d'origine trop long (60 caractères au plus)." };
  return { numero: v || null };
}

// POST /api/factures
// { dossier_id?, client_id?, mode, montant_ht, devise?, taux_applique?,
//   taux_tva?, provision?, montant_frais?, date_emission?, numero_origine?, date_echeance? }
// ... ou, pour facturer du temps déjà saisi plutôt que saisir un montant :
// { dossier_id, mode, temps_ids: [...], devise?('XOF' uniquement), ... }
// — montant_ht est alors calculé depuis les temps sélectionnés (voir
// diagnostic Facturation du 22/08/2026, HISTORY.md) et b.montant_ht est
// ignoré s'il est fourni en même temps que temps_ids.
// ... et/ou, pour refacturer des débours déjà avancés pour le client :
// { depense_ids: [...] } — montant_debours calculé depuis les dépenses
// `refacturable_client=TRUE` et déjà décaissées sélectionnées (diagnostic
// Facturation, 25/08/2026 — « le schéma proposé suffit-il ? »). temps_ids
// et depense_ids sont combinables sur une même facture.
// mode_reglement?, compte_reglement_id?, mention? : existaient déjà au
// schéma (17/08/2026) mais n'étaient acceptés par aucune route — câblés le
// 28/08/2026 (facture PDF enrichie) pour imprimer les coordonnées
// bancaires du cabinet et une instruction libre sur la facture.
// objet? : distinct de l'objet du dossier lié (dossiers.objet, toujours
// affiché en repli sur le PDF si absent) — permet de préciser/écraser sur
// UNE facture donnée sans toucher à la fiche dossier (diagnostic
// Facturation, 05/09/2026).
// Procédures (lot 3, 13/11/2026). Une facture d'une procédure INCIDENTE déclarée après une procédure préalable du dossier est
// exclue de la rétrocession (règle du cabinet) ; un incident qui est la première procédure du dossier n'est pas exclu.
async function incidentPosterieur(db, instanceId) {
  const { rows: [r] } = await db.query(
    `SELECT i.nature,
            EXISTS (SELECT 1 FROM instances j WHERE j.dossier_id = i.dossier_id AND j.id <> i.id AND (
              COALESCE(j.date_debut, j.cree_le::date) < COALESCE(i.date_debut, i.cree_le::date)
              OR (COALESCE(j.date_debut, j.cree_le::date) = COALESCE(i.date_debut, i.cree_le::date) AND j.cree_le < i.cree_le))) AS anterieure
     FROM instances i WHERE i.id = $1`, [instanceId]);
  return !!r && r.nature === "incidente" && r.anterieure;
}
const MOTIF_INCIDENT_AUTO = "Incident postérieur à une procédure préalable (automatique)";

router.post("/", requirePermission("factures.creer"), async (req, res) => {
  const b = req.body || {};
  const tempsIds = Array.isArray(b.temps_ids) ? b.temps_ids.filter(Boolean) : [];
  const depenseIds = Array.isArray(b.depense_ids) ? b.depense_ids.filter(Boolean) : [];
  const emission = lireDateEmission(b.date_emission);
  if (emission.erreur) return res.status(400).json({ error: emission.erreur });
  const origine = lireNumeroOrigine(b.numero_origine);
  if (origine.erreur) return res.status(400).json({ error: origine.erreur });
  if (emission.date && b.date_echeance && String(b.date_echeance) < emission.date) {
    return res.status(400).json({ error: "L'échéance ne peut pas précéder la date d'émission." });
  }
  // 04/12/2026 — émettre n'autorise pas à encaisser : un acompte à l'émission exige le droit d'enregistrer un paiement.
  if (b.acompte && (b.acompte.integral === true || Number(b.acompte.montant) > 0)
      && !(await estAutorise(req.user.role, "factures.paiement.ajouter", req.user.sub))) {
    return res.status(403).json({ error: "Vous pouvez émettre la facture, mais pas enregistrer de paiement." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let clientId = b.client_id;
    let dossierId = b.dossier_id || null;

    // Le taux horaire des temps saisis (comme le montant d'une dépense) est
    // toujours enregistré en FCFA — la conversion vers une autre devise n'a
    // pas de sens ici sans un taux à appliquer à un montant qui n'existe pas
    // encore comme tel : refusé plutôt que de deviner.
    const devise = (b.devise || "XOF").toUpperCase();
    if ((tempsIds.length || depenseIds.length) && devise !== "XOF") {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "La facturation depuis des temps saisis ou des débours n'est prise en charge qu'en XOF (montants toujours enregistrés en FCFA)." });
    }

    let ht;
    let tempsFactures = [];
    let tempsInstances = [];
    if (tempsIds.length) {
      // Verrouille les lignes sélectionnées pour éviter qu'un même temps
      // soit facturé deux fois en cas de double clic/appel concurrent
      // (même famille de garde que les corrections de concurrence du
      // 17/08/2026, cf. CLAUDE.md).
      const t = await client.query(
        `SELECT id, dossier_id, duree_minutes, taux_horaire, instance_id FROM temps
         WHERE id = ANY($1::uuid[]) AND facturable = TRUE AND facture_id IS NULL
         FOR UPDATE`,
        [tempsIds]
      );
      if (t.rows.length !== tempsIds.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Certains temps sélectionnés ont déjà été facturés ou ne sont plus disponibles." });
      }
      const verif = verifierDossierUnique(t.rows, dossierId);
      if (verif.erreur) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: verif.erreur });
      }
      dossierId = verif.dossierId;
      ht = t.rows.reduce((somme, r) => somme + Math.round((Number(r.duree_minutes) / 60) * Number(r.taux_horaire)), 0);
      tempsFactures = t.rows.map((r) => r.id);
      tempsInstances = [...new Set(t.rows.map((r) => r.instance_id))];
    } else if (!depenseIds.length) {
      const htRaw = Number(b.montant_ht);
      if (!Number.isFinite(htRaw) || htRaw <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "montant_ht invalide (nombre positif requis)" });
      }
      ht = Math.round(htRaw);
    } else {
      // Facture composée uniquement de débours (pas d'honoraires) : montant_ht
      // reste optionnel, 0 par défaut plutôt que rejeté.
      const htRaw = b.montant_ht !== undefined ? Number(b.montant_ht) : 0;
      if (!Number.isFinite(htRaw) || htRaw < 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "montant_ht invalide (nombre positif ou nul)" });
      }
      ht = Math.round(htRaw);
    }

    let debours = 0;
    let deboursFactures = [];
    if (depenseIds.length) {
      // Une dépense n'est refacturable que si elle a été explicitement
      // marquée comme telle ET réellement décaissée (le cabinet a bien
      // avancé l'argent) — pas juste soumise/validée.
      const d = await client.query(
        `SELECT id, dossier_id, montant FROM depenses
         WHERE id = ANY($1::uuid[]) AND refacturable_client = TRUE AND statut = 'decaissee' AND facture_id IS NULL
         FOR UPDATE`,
        [depenseIds]
      );
      if (d.rows.length !== depenseIds.length) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "Certaines dépenses sélectionnées ne sont plus disponibles (déjà refacturées, non décaissées, ou non refacturables)." });
      }
      const verif = verifierDossierUnique(d.rows, dossierId);
      if (verif.erreur) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: verif.erreur });
      }
      dossierId = verif.dossierId;
      debours = d.rows.reduce((somme, r) => somme + Math.round(Number(r.montant)), 0);
      deboursFactures = d.rows.map((r) => r.id);
    }

    const frais = b.montant_frais !== undefined ? Math.round(Number(b.montant_frais)) : 0;
    if (!Number.isFinite(frais) || frais < 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "montant_frais invalide" });
    }

    if (!clientId && dossierId) {
      const d = await client.query("SELECT client_id FROM dossiers WHERE id = $1", [dossierId]);
      clientId = d.rows[0] ? d.rows[0].client_id : null;
    }
    if (!clientId) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "client_id ou dossier_id valide requis" });
    }
    // 30/12/2026 — payeur (débiteur) différent du client : un client existant, ou une fiche minimale créée ici.
    let payeurId = null;
    if (b.payeur_nouveau) {
      if (!(await estAutorise(req.user.role, "clients.creer", req.user.sub))) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "Vous ne pouvez pas créer de fiche client : choisissez un payeur déjà enregistré." });
      }
      const lue = lireFichePayeur(b.payeur_nouveau);
      if (lue.erreur) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: lue.erreur });
      }
      payeurId = await creerFichePayeur(client, lue.fiche, req);
    } else if (b.payeur_client_id) {
      if (!/^[0-9a-f-]{36}$/i.test(String(b.payeur_client_id))) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Payeur invalide." });
      }
      const { rows: [existe] } = await client.query("SELECT id FROM clients WHERE id = $1::uuid", [b.payeur_client_id]);
      if (!existe) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Payeur introuvable." });
      }
      payeurId = existe.id;
    }
    if (payeurId === clientId) payeurId = null;
    if (b.affichage_paiement !== undefined && !AFFICHAGES_PAIEMENT.includes(b.affichage_paiement)) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Informations de paiement invalides." });
    }
    if (!b.mode) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "mode d'honoraires requis" });
    }

    // Procédure concernée (facultative) : choisie, sinon celle de toutes les lignes de temps si elles sont d'une même procédure.
    let instanceId = b.instance_id || null;
    if (!instanceId && tempsInstances.length === 1 && tempsInstances[0]) instanceId = tempsInstances[0];
    let retroExclue = false;
    if (instanceId) {
      const { rows: [inst] } = dossierId ? await client.query("SELECT 1 FROM instances WHERE id = $1 AND dossier_id = $2", [instanceId, dossierId]) : { rows: [] };
      if (!inst) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "La procédure choisie n'appartient pas au dossier de cette facture." });
      }
      retroExclue = await incidentPosterieur(client, instanceId);
    }

    const { taux, erreur } = await resoudreTauxChange(devise, b.taux_applique, req.user.sub);
    if (erreur) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: erreur });
    }

    // TVA : 18 % par défaut pour un client localisé au Mali, 0 % par défaut
    // pour un client hors Mali (prestation hors territorialité) — ce sont
    // des VALEURS DE DÉPART, pas un avis fiscal, toujours écrasées si
    // b.taux_tva est fourni explicitement. À valider avec l'expert-comptable
    // du cabinet avant de s'y fier en production réelle. Comparaison
    // insensible à la casse/espaces (« MALI », « mali » ne tombaient pas
    // dans la règle par défaut avant ce correctif — diagnostic du 22/08/2026).
    let tauxTva = b.taux_tva !== undefined && b.taux_tva !== null && b.taux_tva !== "" ? Number(b.taux_tva) : null;
    // 28/11/2026 — « TVA non applicable » (prestation exonérée / hors champ) : taux 0, mentionné comme tel sur la facture.
    const avecTvaCreation = b.avec_tva !== false;
    if (!avecTvaCreation) tauxTva = 0;
    if (tauxTva == null) {
      const cl = await client.query("SELECT pays FROM clients WHERE id = $1", [clientId]);
      const pays = cl.rows[0] ? cl.rows[0].pays : null;
      tauxTva = !pays || pays.trim().toLowerCase() === "mali" ? 18 : 0;
    }

    // TVA calculée uniquement sur les honoraires (HT) — frais et débours
    // sont hors TVA (un débours est un remboursement, pas une prestation ;
    // même traitement retenu pour les frais par cohérence, faute de cas
    // d'usage contraire signalé).
    const tva = Math.round((ht * tauxTva) / 100);
    const ttc = ht + tva + frais + debours;
    const ttcXof = Math.round(ttc * taux);
    const libellePrincipal = ["xof", "devise"].includes(b.libelle_principal)
      ? b.libelle_principal
      : (devise === "XOF" ? "xof" : "devise");

    // Numérotation automatique : F-AA-XXX
    const yy = (emission.date || new Date().toISOString().slice(0, 10)).slice(2, 4);
    // 21/10/2026 — « plus grand numéro + 1 » (et non « nombre de factures + 1 », qui retombait
    // sur un numéro déjà pris après une suppression ou un numéro saisi à la main) ; verrou de
    // transaction pour que deux émissions simultanées n'obtiennent pas le même numéro.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('numero_facture'))");
    const c = await client.query(
      "SELECT COALESCE(MAX(CAST(substring(numero from '^F-[0-9]{2}-([0-9]+)$') AS integer)), 0) + 1 AS n FROM factures WHERE numero LIKE $1",
      [`F-${yy}-%`]);
    const numero = b.numero || `F-${yy}-${String(c.rows[0].n).padStart(3, "0")}`;

    const { rows } = await client.query(
      `INSERT INTO factures
         (numero, client_id, dossier_id, mode, montant_ht, taux_tva, montant_tva, montant_ttc,
          provision, devise, taux_applique, date_taux, taux_verrouille, montant_ttc_xof,
          libelle_principal, montant_frais, montant_debours, statut, date_emission, date_echeance,
          mode_reglement, compte_reglement_id, mention, objet, numero_origine, instance_id, retro_exclue, retro_exclue_motif,
          avec_tva, motif_exoneration, emise_par, payeur_client_id, affichage_paiement)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9,0),$10,$11,COALESCE($21::date, current_date),TRUE,$12,
               $13,$14,$15,'emise',COALESCE($21::date, current_date),$16,$17,$18,$19,$20,$22,$23::uuid,$24,$25,$26,$27,$28::uuid,$29::uuid,$30)
       RETURNING id, numero, numero_origine, date_emission::text AS date_emission, objet, montant_ht, montant_ttc, devise, taux_applique, montant_ttc_xof,
                 montant_frais, montant_debours, statut`,
      [numero, clientId, dossierId, b.mode, ht, tauxTva, tva, ttc, b.provision,
       devise, taux, ttcXof, libellePrincipal, frais, debours, b.date_echeance || null,
       b.mode_reglement || null, b.compte_reglement_id || null, b.mention || null, b.objet || null,
       emission.date, origine.numero, instanceId, retroExclue, retroExclue ? MOTIF_INCIDENT_AUTO : null,
       avecTvaCreation, avecTvaCreation ? null : (String(b.motif_exoneration || "").trim() || null), req.user.sub, payeurId, b.affichage_paiement || "compte_et_mobile"]
    );

    // Acompte / provision reçu à l'émission (16/10/2026) : un premier
    // paiement partiel enregistré dans la même transaction que la facture.
    let acompteEnregistre = null;
    // « Payée intégralement à l'émission » (15/11/2026) : acompte.integral = true reprend le total TTC calculé ici, sans que l'utilisateur
    // ait à le connaître ni à le saisir (TVA, frais et débours inclus).
    if (b.acompte && (b.acompte.integral === true || Number(b.acompte.montant) > 0)) {
      const mnt = b.acompte.integral === true ? Math.round(Number(rows[0].montant_ttc)) : Math.round(Number(b.acompte.montant));
      if (!b.acompte.mode) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Acompte : moyen de paiement requis." }); }
      if (mnt > Math.round(Number(rows[0].montant_ttc))) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: `Acompte : le montant (${mnt}) dépasse le total de la facture (${rows[0].montant_ttc}).` });
      }
      if (!(await estAutorise(req.user.role, "factures.paiement.ajouter", req.user.sub))) {
        await client.query("ROLLBACK");
        return res.status(403).json({ error: "Vous n'avez pas le droit d'enregistrer un paiement." });
      }
      const regl = await preparerReglement(client, { ...b.acompte, date_paiement: undefined }, { montant: mnt, compteParDefaut: b.compte_reglement_id || null });
      if (regl.erreur) { await client.query("ROLLBACK"); return res.status(400).json({ error: `Acompte : ${regl.erreur}` }); }
      const v = regl.valeurs;
      const charge = fraisACharge(b.acompte.frais_a_charge, b.mention);
      const imputeA = montantImpute(mnt, v.frais_retenus, charge);
      if (imputeA <= 0) { await client.query("ROLLBACK"); return res.status(400).json({ error: "Acompte : les frais retenus absorbent tout le paiement." }); }
      await client.query(
        `INSERT INTO paiements (facture_id, montant, mode, date_paiement, reference, devise, taux_applique, montant_xof,
                                compte_id, references_paiement, frais_retenus, depot_statut, date_depot, montant_verse, frais_a_charge)
         VALUES ($1,$2,$3::mode_paiement,COALESCE($15::date, current_date),$4,$5,$6,$7,$8::uuid,$9::jsonb,$10,$11,$12::date,$13,$14)`,
        [rows[0].id, imputeA, b.acompte.mode, referenceCourte(v.references) || b.acompte.reference || null, rows[0].devise, rows[0].taux_applique,
         Math.round(imputeA * Number(rows[0].taux_applique)), v.compte_id, JSON.stringify(v.references), v.frais_retenus, v.depot_statut, v.date_depot, mnt, charge,
         emission.date]
      );
      acompteEnregistre = imputeA;
    }

    if (tempsFactures.length) {
      await client.query("UPDATE temps SET facture_id = $1 WHERE id = ANY($2::uuid[])", [rows[0].id, tempsFactures]);
    }
    if (deboursFactures.length) {
      await client.query("UPDATE depenses SET facture_id = $1 WHERE id = ANY($2::uuid[])", [rows[0].id, deboursFactures]);
    }

    await client.query("COMMIT");
    await logAudit({ utilisateurId: req.user.sub, action: "creer_facture", entite: "factures", entiteId: rows[0].id,
      details: { numero: rows[0].numero, montant_ttc: Number(rows[0].montant_ttc), devise: rows[0].devise, acompte: acompteEnregistre || null }, ip: req.ip });
    const statutFinal = acompteEnregistre ? await majStatut(rows[0].id) : rows[0].statut;
    res.status(201).json({
      ...rows[0],
      statut: statutFinal,
      acompte: acompteEnregistre || undefined,
      temps_factures: tempsFactures.length || undefined,
      depenses_facturees: deboursFactures.length || undefined,
    });
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// POST /api/factures/:id/annuler
// Annule une facture émise à tort — refusée si un paiement a déjà été
// enregistré dessus (une facture partiellement/totalement réglée ne
// s'annule pas, elle se corrige par un avoir, hors périmètre actuel —
// diagnostic Facturation du 22/08/2026, HISTORY.md). Les temps et dépenses
// éventuellement rattachés (b.temps_ids/b.depense_ids à la création) sont
// libérés (facture_id remis à NULL) pour pouvoir être refacturés.
router.post("/:id/annuler", requirePermission("factures.annuler"), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const p = await client.query("SELECT COALESCE(SUM(montant),0) AS regle FROM paiements WHERE facture_id = $1", [req.params.id]);
    if (Number(p.rows[0].regle) > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Facture déjà réglée (au moins partiellement) : impossible de l'annuler." });
    }
    const maj = await client.query(
      "UPDATE factures SET statut = 'annulee' WHERE id = $1 AND statut <> 'annulee' RETURNING id, numero, statut",
      [req.params.id]
    );
    if (!maj.rows[0]) {
      await client.query("ROLLBACK");
      const existe = await pool.query("SELECT id FROM factures WHERE id = $1", [req.params.id]);
      return res.status(existe.rows[0] ? 409 : 404).json(
        existe.rows[0] ? { error: "Facture déjà annulée." } : { error: "Facture introuvable" }
      );
    }
    await client.query("UPDATE temps SET facture_id = NULL WHERE facture_id = $1", [req.params.id]);
    await client.query("UPDATE depenses SET facture_id = NULL WHERE facture_id = $1", [req.params.id]);
    await client.query("COMMIT");
    await logAudit({ utilisateurId: req.user.sub, action: "annuler_facture", entite: "factures", entiteId: req.params.id, details: { numero: maj.rows[0].numero }, ip: req.ip });
    res.json(maj.rows[0]);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// PUT /api/factures/:id  { objet?, mode? (mode d'honoraires), montant_ht?, taux_tva?, montant_frais?,
//   date_emission?, numero_origine?, date_echeance?, mode_reglement?, compte_reglement_id?, mention? }
// Corrige une facture émise. Réutilise le taux de change et le montant de
// débours déjà figés à l'émission (ni l'un ni l'autre ne se corrigent ici —
// annuler/recréer si la devise ou les débours rattachés doivent changer) ;
// même palier de permission que l'annulation (factures.annuler).
//
// 09/10/2026 (gap signalé par l'utilisateur — « aucune possibilité de
// mettre à jour les montants des factures déjà émises en raison d'une
// erreur ») : jusqu'ici UN SEUL paiement, même une poussière, même saisi
// par erreur, bloquait TOUTE correction — y compris un simple objet/mention
// sans aucun rapport avec le montant. Distingue désormais deux familles de
// champs : ceux qui AFFECTENT le montant dû (montant_ht/taux_tva/
// montant_frais) restent verrouillés dès qu'un paiement existe (intégrité
// du montant déjà réglé — retirer le paiement d'abord via
// DELETE /:id/paiements/:paiementId, qui réévalue le statut et rouvre
// cette correction, voir majStatut) ; les champs purement administratifs
// (objet, échéance, règlement, mention) restent corrigibles à tout moment
// tant que la facture n'est pas annulée (seul état réellement figé).
// 28/11/2026 — droits champ par champ : HT/frais = factures.corriger_montant (associés) ; TVA = factures.corriger_tva
// (associés + admin générale) ; les autres champs (objet, mode, dates, règlement, mention, procédure) = factures.annuler.
const CHAMPS_ADMINISTRATIFS = ["objet", "mode", "date_emission", "numero_origine", "date_echeance", "mode_reglement", "compte_reglement_id", "mention", "instance_id", "affichage_paiement"];
router.put("/:id", requireAnyPermission(["factures.annuler", "factures.corriger_montant", "factures.corriger_tva", "factures.corriger_payeur"]), async (req, res) => {
  const b = req.body || {};
  try {
    const cur = await pool.query(
      `SELECT statut, montant_ht, taux_tva, avec_tva, motif_exoneration, montant_frais, montant_debours, taux_applique, montant_ttc, objet,
              date_emission::text AS date_emission, numero_origine,
              date_echeance::text AS date_echeance, mode_reglement, compte_reglement_id, mention, mode, affichage_paiement FROM factures WHERE id = $1`,
      [req.params.id]
    );
    if (!cur.rows[0]) return res.status(404).json({ error: "Facture introuvable" });
    if (cur.rows[0].statut === "annulee") {
      return res.status(409).json({ error: "Facture annulée — non modifiable. Recréez-la si nécessaire." });
    }
    const MODES_HONORAIRES = ["forfait", "temps_passe", "success_fee", "abonnement", "consultation", "autre"];
    if (b.mode && !MODES_HONORAIRES.includes(b.mode)) return res.status(400).json({ error: "Mode d'honoraires invalide." });
    if (b.affichage_paiement !== undefined && !AFFICHAGES_PAIEMENT.includes(b.affichage_paiement)) return res.status(400).json({ error: "Informations de paiement invalides." });
    if (b.mode_reglement && !PAR_CODE[b.mode_reglement]) return res.status(400).json({ error: "Moyen de règlement invalide : choisissez dans la liste." });
    // 28/11/2026 (signalé par l'utilisateur : TVA impossible à corriger sur une facture déjà réglée) : seuls le HT et
    // les frais restent verrouillés dès qu'un paiement existe (le HT est la base des rétrocessions). La TVA se corrige
    // à tout moment, à condition que le nouveau TTC ne descende pas sous le montant déjà encaissé ; le statut
    // (émise / partielle / payée) est ensuite recalculé.
    const peut = (code) => estAutorise(req.user.role, code, req.user.sub);
    const montantTouche = b.montant_ht !== undefined || b.montant_frais !== undefined;
    const tvaTouchee = b.taux_tva !== undefined || b.avec_tva !== undefined || b.motif_exoneration !== undefined;
    const adminTouche = CHAMPS_ADMINISTRATIFS.some((c) => Object.prototype.hasOwnProperty.call(b, c));
    if (montantTouche && !(await peut("factures.corriger_montant"))) {
      return res.status(403).json({ error: "Vous n'êtes pas autorisé à corriger le montant HT ou les frais d'une facture." });
    }
    if (tvaTouchee && !(await peut("factures.corriger_tva"))) {
      return res.status(403).json({ error: "Vous n'êtes pas autorisé à corriger la TVA d'une facture." });
    }
    if (adminTouche && !(await peut("factures.annuler"))) {
      return res.status(403).json({ error: "Vous n'êtes autorisé qu'à corriger la TVA de cette facture." });
    }
    // Payeur (30/12/2026) : aucun effet sur les montants ; associés et administration générale ; autorisé même après paiement.
    const payeurTouche = Object.prototype.hasOwnProperty.call(b, "payeur_client_id") || Boolean(b.payeur_nouveau);
    if (payeurTouche && !(await peut("factures.corriger_payeur"))) {
      return res.status(403).json({ error: "Seuls les associés et l'administration générale corrigent le payeur d'une facture." });
    }
    let nouveauPayeur = null;
    let fichePayeur = null;
    if (b.payeur_nouveau) {
      if (!(await peut("clients.creer"))) {
        return res.status(403).json({ error: "Vous ne pouvez pas créer de fiche client : choisissez un payeur déjà enregistré." });
      }
      const lue = lireFichePayeur(b.payeur_nouveau);
      if (lue.erreur) return res.status(400).json({ error: lue.erreur });
      fichePayeur = lue.fiche;
    } else if (payeurTouche && b.payeur_client_id) {
      const { rows: [pc] } = /^[0-9a-f-]{36}$/i.test(String(b.payeur_client_id))
        ? await pool.query("SELECT id FROM clients WHERE id = $1::uuid", [b.payeur_client_id]) : { rows: [] };
      if (!pc) return res.status(400).json({ error: "Payeur introuvable." });
      nouveauPayeur = pc.id;
    }

    // Date d'émission (07/11/2026) : corrigible, jamais dans le futur, jamais après un paiement déjà enregistré ;
    // le numéro de la facture, lui, ne change jamais. N° d'origine : vide = effacer.
    const emission = lireDateEmission(b.date_emission);
    if (emission.erreur) return res.status(400).json({ error: emission.erreur });
    const origine = lireNumeroOrigine(b.numero_origine);
    if (origine.erreur) return res.status(400).json({ error: origine.erreur });
    if (emission.date) {
      const prem = await pool.query("SELECT MIN(date_paiement)::text AS d FROM paiements WHERE facture_id = $1", [req.params.id]);
      if (prem.rows[0].d && emission.date > prem.rows[0].d) {
        return res.status(409).json({ error: `La date d'émission ne peut pas être postérieure au premier paiement (${prem.rows[0].d}).` });
      }
    }
    const echeanceFinale = b.date_echeance || cur.rows[0].date_echeance;
    const emissionFinale = emission.date || cur.rows[0].date_emission;
    if (emission.date && echeanceFinale && echeanceFinale < emissionFinale) {
      return res.status(400).json({ error: "L'échéance ne peut pas précéder la date d'émission." });
    }

    const ht = b.montant_ht !== undefined ? Math.round(Number(b.montant_ht)) : Number(cur.rows[0].montant_ht);
    // HT nul admis pour une facture de débours seuls (sinon toute correction de cette facture était refusée).
    if (!Number.isFinite(ht) || ht < 0 || (ht === 0 && !(Number(cur.rows[0].montant_debours) > 0))) {
      return res.status(400).json({ error: "montant_ht invalide (nombre positif requis)" });
    }
    // 28/11/2026 — « TVA non applicable » : avec_tva = false force le taux à 0 (mention sur la facture, motif facultatif) ;
    // la réactiver exige un taux positif.
    const avecTva = b.avec_tva !== undefined ? b.avec_tva !== false : cur.rows[0].avec_tva !== false;
    let tauxTva = b.taux_tva !== undefined && b.taux_tva !== null && b.taux_tva !== "" ? Number(b.taux_tva) : Number(cur.rows[0].taux_tva);
    if (!avecTva) tauxTva = 0;
    if (!Number.isFinite(tauxTva) || tauxTva < 0) return res.status(400).json({ error: "taux_tva invalide" });
    if (avecTva && cur.rows[0].avec_tva === false && !(tauxTva > 0)) {
      return res.status(400).json({ error: "Indiquez le taux de TVA à appliquer (ex. 18)." });
    }
    const motifExo = avecTva ? null
      : (b.motif_exoneration !== undefined ? (String(b.motif_exoneration || "").trim() || null) : cur.rows[0].motif_exoneration);
    const frais = b.montant_frais !== undefined ? Math.round(Number(b.montant_frais)) : Number(cur.rows[0].montant_frais);
    if (!Number.isFinite(frais) || frais < 0) return res.status(400).json({ error: "montant_frais invalide" });
    const debours = Number(cur.rows[0].montant_debours);
    const tauxApplique = Number(cur.rows[0].taux_applique);

    const tva = Math.round((ht * tauxTva) / 100);
    const ttc = ht + tva + frais + debours;
    const ttcXof = Math.round(ttc * tauxApplique);
    const { rows: [deja] } = await pool.query("SELECT COALESCE(SUM(montant),0) AS regle FROM paiements WHERE facture_id = $1", [req.params.id]);
    const regle = Number(deja.regle);
    if (regle > 0 && ttc < regle) {
      return res.status(409).json({
        error: `Correction impossible : le nouveau total TTC (${ttc.toLocaleString("fr-FR")}) serait inférieur au montant déjà encaissé (${regle.toLocaleString("fr-FR")}). Retirez ou corrigez d'abord le paiement.`,
      });
    }
    // Rétrocessions automatiques des apporteurs (base = HT, nées à l'encaissement intégral) : si le HT change, ou si la
    // facture cesse d'être intégralement réglée, celles qui ne sont pas encore décaissées sont retirées puis recréées
    // à l'encaissement intégral sur le nouveau HT ; une rétrocession déjà décaissée bloque ces corrections.
    const htChange = ht !== Number(cur.rows[0].montant_ht);
    const resteReglee = regle >= ttc && ttc > 0;
    const retroAReprendre = htChange || (cur.rows[0].statut === "payee" && !resteReglee);
    if (retroAReprendre) {
      const { rows: [dec] } = await pool.query(
        "SELECT COUNT(*)::int AS n FROM retrocessions WHERE facture_id = $1 AND origine = 'apport' AND statut = 'decaissee'", [req.params.id]);
      if (dec.n > 0) {
        return res.status(409).json({
          error: "Correction impossible : une rétrocession calculée sur cette facture a déjà été décaissée. Régularisez-la d'abord dans Rétrocessions.",
        });
      }
    }

    const { rows } = await pool.query(
      `UPDATE factures SET
         objet = COALESCE($1, objet), montant_ht = $2, taux_tva = $3, montant_tva = $4,
         montant_frais = $5, montant_ttc = $6, montant_ttc_xof = $7,
         date_echeance = COALESCE($8, date_echeance), mode_reglement = COALESCE($9::mode_paiement, mode_reglement),
         compte_reglement_id = COALESCE($10::uuid, compte_reglement_id), mention = COALESCE($11, mention),
         mode = COALESCE($13::mode_honoraires, mode), date_emission = COALESCE($14::date, date_emission),
         numero_origine = CASE WHEN $15::boolean THEN $16 ELSE numero_origine END,
         avec_tva = $17, motif_exoneration = $18,
         affichage_paiement = COALESCE($19, affichage_paiement)
       WHERE id = $12
       RETURNING id, numero, numero_origine, date_emission::text AS date_emission, objet, montant_ht, montant_tva, montant_frais, montant_ttc, montant_ttc_xof, statut, date_echeance::text AS date_echeance,
                 mode_reglement, compte_reglement_id, mention, taux_tva, mode, avec_tva, motif_exoneration, affichage_paiement`,
      [b.objet ?? null, ht, tauxTva, tva, frais, ttc, ttcXof,
       b.date_echeance || null, b.mode_reglement || null, b.compte_reglement_id || null, b.mention ?? null,
       req.params.id, b.mode || null, emission.date, b.numero_origine !== undefined, origine.numero, avecTva, motifExo, b.affichage_paiement || null]
    );
    // Le TTC a pu changer (TVA corrigée sur une facture déjà réglée) : statut recalculé d'après les paiements.
    let retrosRetirees = 0;
    if (retroAReprendre) {
      const del = await pool.query(
        "DELETE FROM retrocessions WHERE facture_id = $1 AND origine = 'apport' AND statut <> 'decaissee'", [req.params.id]);
      retrosRetirees = del.rowCount;
    }
    if (regle > 0 && (ttc !== Number(cur.rows[0].montant_ttc) || retrosRetirees)) rows[0].statut = await majStatut(req.params.id);
    // Procédure concernée (lot 3) : modifiable tant qu'aucune rétrocession n'existe sur la facture ; une facture d'incident
    // postérieur est alors exclue de la rétrocession (jamais réintégrée automatiquement : action « Réintégrer » du menu).
    if (Object.prototype.hasOwnProperty.call(b, "instance_id")) {
      const nouvelle = b.instance_id || null;
      const { rows: [f2] } = await pool.query("SELECT dossier_id FROM factures WHERE id = $1", [req.params.id]);
      const { rows: [retro] } = await pool.query("SELECT 1 FROM retrocessions WHERE facture_id = $1 LIMIT 1", [req.params.id]);
      if (retro) return res.status(409).json({ error: "Des rétrocessions existent déjà sur cette facture : la procédure ne peut plus être modifiée." });
      if (nouvelle) {
        const { rows: [inst] } = f2.dossier_id ? await pool.query("SELECT 1 FROM instances WHERE id = $1 AND dossier_id = $2", [nouvelle, f2.dossier_id]) : { rows: [] };
        if (!inst) return res.status(400).json({ error: "La procédure choisie n'appartient pas au dossier de cette facture." });
      }
      const exclue = nouvelle ? await incidentPosterieur(pool, nouvelle) : false;
      await pool.query(
        `UPDATE factures SET instance_id = $1::uuid,
                retro_exclue = retro_exclue OR $2::boolean,
                retro_exclue_motif = CASE WHEN $2::boolean AND NOT retro_exclue THEN $3 ELSE retro_exclue_motif END
         WHERE id = $4`, [nouvelle, exclue, MOTIF_INCIDENT_AUTO, req.params.id]);
    }
    if (payeurTouche) {
      const { rows: [av] } = await pool.query(
        `SELECT f.client_id, f.payeur_client_id,
                (SELECT COALESCE(NULLIF(x.denomination, ''), x.prenom || ' ' || x.nom) FROM clients x WHERE x.id = f.payeur_client_id) AS ancien
         FROM factures f WHERE f.id = $1`, [req.params.id]);
      if (fichePayeur) nouveauPayeur = await creerFichePayeur(pool, fichePayeur, req);
      const cible = nouveauPayeur === av.client_id ? null : nouveauPayeur;
      if ((cible || null) !== (av.payeur_client_id || null)) {
        await pool.query("UPDATE factures SET payeur_client_id = $1::uuid WHERE id = $2", [cible, req.params.id]);
        const { rows: [ap] } = cible
          ? await pool.query("SELECT COALESCE(NULLIF(denomination, ''), prenom || ' ' || nom) AS nom FROM clients WHERE id = $1", [cible])
          : { rows: [{ nom: null }] };
        await logAudit({ utilisateurId: req.user.sub, action: "corriger_payeur_facture", entite: "factures", entiteId: req.params.id,
          details: { numero: rows[0].numero, payeur_avant: av.ancien || null, payeur_apres: ap.nom || null }, ip: req.ip });
      }
      rows[0].payeur_client_id = cible;
    }
    // Trace (avant / après) d'une correction de facture émise ou payée (29/10/2026).
    const changements = diffChamps(cur.rows[0], rows[0], ["objet", "mode", "montant_ht", "taux_tva", "avec_tva", "motif_exoneration", "montant_frais", "montant_ttc", "date_emission", "numero_origine", "date_echeance", "mode_reglement", "compte_reglement_id", "mention", "affichage_paiement"]);
    if (Object.keys(changements).length) {
      await logAudit({ utilisateurId: req.user.sub, action: "modifier_facture", entite: "factures", entiteId: req.params.id,
        details: { numero: rows[0].numero, statut: rows[0].statut, changements, ...(retrosRetirees ? { retrocessions_recalculees: retrosRetirees } : {}) }, ip: req.ip });
    }
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// POST /api/factures/:id/paiements  { montant, mode, reference? }
// Un paiement est toujours dans la devise de sa facture (pas de règlement
// multi-devises sur une même facture) ; l'équivalence FCFA reprend le taux
// figé de la facture (déjà verrouillé à l'émission).
router.post("/:id/paiements", requirePermission("factures.paiement.ajouter"), async (req, res) => {
  const b = req.body || {};
  if (!b.montant || !b.mode) return res.status(400).json({ error: "montant et mode requis" });
  const montant = Math.round(Number(b.montant));
  if (!(montant > 0)) return res.status(400).json({ error: "Le montant doit être positif." });
  if (b.date_paiement && new Date(b.date_paiement) > new Date()) {
    return res.status(400).json({ error: "La date du paiement ne peut pas être dans le futur." });
  }
  try {
    const f = await pool.query(
      `SELECT f.devise, f.taux_applique, f.statut, f.montant_ttc, f.compte_reglement_id, f.mention,
              COALESCE((SELECT SUM(p.montant) FROM paiements p WHERE p.facture_id = f.id),0) AS regle
       FROM factures f WHERE f.id = $1`, [req.params.id]);
    if (!f.rows[0]) return res.status(404).json({ error: "Facture introuvable" });
    if (f.rows[0].statut === "annulee") return res.status(409).json({ error: "Facture annulée : aucun paiement possible." });
    const regl = await preparerReglement(pool, b, { montant, compteParDefaut: f.rows[0].compte_reglement_id });
    if (regl.erreur) return res.status(400).json({ error: regl.erreur });
    const v = regl.valeurs;
    const charge = fraisACharge(b.frais_a_charge, f.rows[0].mention);
    const impute = montantImpute(montant, v.frais_retenus, charge);
    if (impute <= 0) return res.status(400).json({ error: "Les frais retenus absorbent tout le paiement." });
    // Un paiement ne peut pas dépasser le reliquat (contrôle de saisie : un
    // trop-perçu serait un autre sujet — avoir/remboursement — à traiter à part).
    const reliquat = Number(f.rows[0].montant_ttc) - Number(f.rows[0].regle);
    if (impute > reliquat) {
      return res.status(409).json({ error: `Le montant imputé (${impute}) dépasse le reliquat de la facture (${reliquat}).`, reliquat });
    }
    const montantXof = Math.round(impute * Number(f.rows[0].taux_applique));
    await pool.query(
      `INSERT INTO paiements (facture_id, montant, mode, date_paiement, reference, devise, taux_applique, montant_xof,
                              compte_id, references_paiement, frais_retenus, depot_statut, date_depot, montant_verse, frais_a_charge)
       VALUES ($1,$2,$3::mode_paiement,COALESCE($4::date, current_date),$5,$6,$7,$8,$9::uuid,$10::jsonb,$11,$12,$13::date,$14,$15)`,
      [req.params.id, impute, b.mode, b.date_paiement || null, referenceCourte(v.references) || b.reference || null,
       f.rows[0].devise, f.rows[0].taux_applique, montantXof, v.compte_id, JSON.stringify(v.references), v.frais_retenus, v.depot_statut, v.date_depot, montant, charge]
    );
    const statut = await majStatut(req.params.id);
    await logAudit({ utilisateurId: req.user.sub, action: "ajouter_paiement", entite: "factures", entiteId: req.params.id,
      details: { montant: impute, mode: b.mode, date_paiement: b.date_paiement || null, statut }, ip: req.ip });
    res.status(201).json({ facture_id: req.params.id, statut, reliquat: reliquat - impute });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// PUT /api/factures/:id/paiements/:paiementId  { montant?, mode?, compte_id?, references?, frais_retenus?, frais_a_charge?,
// date_paiement?, date_depot? } — « Corriger » un paiement déjà enregistré, sans le supprimer (29/10/2026 : le moyen ;
// 29/11/2026 : aussi le montant, cas d'un paiement saisi à 354 000 au lieu de 300 000). `montant` est la somme payée par
// le client, comme à la saisie ; le montant imputé n'est recalculé que si elle, les frais ou leur charge changent.
// Garde-fous : total des paiements ≤ TTC ; statut recalculé ; si la facture n'est plus intégralement réglée, les
// rétrocessions d'apporteurs non décaissées sont retirées (recréées à l'encaissement intégral) et une rétrocession déjà
// décaissée bloque la correction. Même palier que la suppression (factures.annuler) ; tracé avant / après.
router.put("/:id/paiements/:paiementId", requirePermission("factures.annuler"), async (req, res) => {
  const b = req.body || {};
  try {
    const { rows: [p] } = await pool.query(
      `SELECT id, montant, montant_verse, mode, date_paiement::text AS date_paiement, reference, compte_id, references_paiement,
              frais_retenus, frais_a_charge, taux_applique, depot_statut, date_depot::text AS date_depot
       FROM paiements WHERE id = $1 AND facture_id = $2`,
      [req.params.paiementId, req.params.id]);
    if (!p) return res.status(404).json({ error: "Paiement introuvable" });
    const { rows: [fac] } = await pool.query(
      `SELECT statut, montant_ttc, COALESCE((SELECT SUM(montant) FROM paiements WHERE facture_id = f.id), 0) AS regle
       FROM factures f WHERE id = $1`, [req.params.id]);
    if (!fac || fac.statut === "annulee") return res.status(409).json({ error: "Facture annulée : paiement non modifiable." });
    const { rows: [issuDeFonds] } = await pool.query("SELECT 1 FROM fonds_tiers_mouvements WHERE paiement_id = $1 AND statut = 'valide' LIMIT 1", [p.id]);
    if (issuDeFonds) return res.status(409).json({ error: "Ce paiement provient d'une imputation sur les fonds de tiers (CARPA) : corrigez-le dans « Fonds de tiers »." });
    const date = b.date_paiement || p.date_paiement;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return res.status(400).json({ error: "Date de paiement invalide (AAAA-MM-JJ)." });
    if (new Date(date) > new Date()) return res.status(400).json({ error: "La date du paiement ne peut pas être dans le futur." });
    const verseAvant = Number(p.montant_verse ?? p.montant);
    const verse = b.montant === undefined || b.montant === null || b.montant === "" ? verseAvant : Math.round(Number(b.montant));
    if (!(verse > 0)) return res.status(400).json({ error: "Le montant doit être positif." });
    const mode = b.mode || p.mode;
    const memeMoyen = mode === p.mode;
    const regl = await preparerReglement(pool, {
      mode,
      compte_id: "compte_id" in b ? (b.compte_id || null) : (memeMoyen ? p.compte_id : null),
      references: b.references !== undefined ? b.references : (memeMoyen ? p.references_paiement : {}),
      frais_retenus: "frais_retenus" in b ? b.frais_retenus : p.frais_retenus,
      date_depot: b.date_depot || (memeMoyen && p.date_depot ? p.date_depot : undefined),
      date_paiement: date,
    }, { montant: verse });
    if (regl.erreur) return res.status(400).json({ error: regl.erreur });
    const v = regl.valeurs;
    const charge = b.frais_a_charge === "client" || b.frais_a_charge === "cabinet" ? b.frais_a_charge : p.frais_a_charge;
    const montantTouche = verse !== verseAvant || v.frais_retenus !== Number(p.frais_retenus) || charge !== p.frais_a_charge;
    const impute = montantTouche ? montantImpute(verse, v.frais_retenus, charge) : Number(p.montant);
    if (impute <= 0) return res.status(400).json({ error: "Les frais retenus absorbent tout le paiement." });

    const imputeChange = impute !== Number(p.montant);
    const ttc = Number(fac.montant_ttc);
    const autres = Number(fac.regle) - Number(p.montant);
    const resteReglee = autres + impute >= ttc;
    if (imputeChange) {
      if (autres + impute > ttc) {
        return res.status(409).json({
          error: `Correction impossible : avec ce montant, les paiements dépasseraient le total de la facture. Maximum pour ce paiement : ${(ttc - autres).toLocaleString("fr-FR")}.`,
        });
      }
      if (!resteReglee) {
        const { rows: [dec] } = await pool.query(
          "SELECT COUNT(*)::int AS n FROM retrocessions WHERE facture_id = $1 AND statut = 'decaissee'", [req.params.id]);
        if (dec.n > 0) {
          return res.status(409).json({
            error: "Correction impossible : une rétrocession liée à cette facture a déjà été décaissée sur la base de cet encaissement. Régularisez-la d'abord dans Rétrocessions.",
          });
        }
      }
    }
    // Une référence libre ancienne (sans champs détaillés) est conservée tant que le moyen ne change pas.
    const reference = referenceCourte(v.references) || (memeMoyen && !referenceCourte(p.references_paiement || {}) ? p.reference : null);
    await pool.query(
      `UPDATE paiements SET mode = $1::mode_paiement, date_paiement = $2::date, reference = $3, compte_id = $4::uuid,
              references_paiement = $5::jsonb, depot_statut = $6, date_depot = $7::date,
              montant = $9, montant_xof = CASE WHEN $10::boolean THEN $11::numeric ELSE montant_xof END,
              montant_verse = CASE WHEN $10::boolean THEN $12::numeric ELSE montant_verse END,
              frais_retenus = $13, frais_a_charge = $14
       WHERE id = $8`,
      [mode, date, reference, v.compte_id, JSON.stringify(v.references), v.depot_statut, v.date_depot, p.id,
       impute, montantTouche, Math.round(impute * Number(p.taux_applique || 1)), verse, v.frais_retenus, charge]);
    let statut = fac.statut;
    let retrosRetirees = 0;
    if (imputeChange) {
      if (!resteReglee) {
        const del = await pool.query(
          "DELETE FROM retrocessions WHERE facture_id = $1 AND origine = 'apport' AND statut <> 'decaissee'", [req.params.id]);
        retrosRetirees = del.rowCount;
      }
      statut = await majStatut(req.params.id);
    }
    await logAudit({
      utilisateurId: req.user.sub, action: "corriger_paiement", entite: "factures", entiteId: req.params.id,
      details: { paiement_id: p.id,
                 avant: { montant: Number(p.montant), montant_verse: verseAvant, frais_retenus: Number(p.frais_retenus), mode: p.mode, compte_id: p.compte_id, date_paiement: p.date_paiement, references: p.references_paiement },
                 apres: { montant: impute, montant_verse: verse, frais_retenus: v.frais_retenus, mode, compte_id: v.compte_id, date_paiement: date, references: v.references },
                 statut, ...(retrosRetirees ? { retrocessions_recalculees: retrosRetirees } : {}) },
      ip: req.ip,
    });
    res.json({ id: p.id, montant: impute, statut, mode, compte_id: v.compte_id, date_paiement: date, references: v.references, depot_statut: v.depot_statut });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// GET /api/factures/:id/paiements — historique des règlements d'une facture
// (25/09/2026 : jusqu'ici aucun écran ne listait les paiements enregistrés).
router.get("/:id/paiements", requireAnyPermission(["factures.consulter", "factures.consulter_dossiers"]), accesRestreint, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.id, p.montant, p.mode, p.date_paiement, p.reference, p.devise, p.cree_le,
              p.references_paiement, p.frais_retenus, p.frais_a_charge, p.montant_verse,
              COALESCE(p.montant_verse, p.montant) - p.frais_retenus AS montant_recu_net,
              p.depot_statut, p.date_depot, p.compte_id, cb.intitule AS compte_intitule,
              f.montant_ttc - SUM(p.montant) OVER (ORDER BY p.date_paiement, p.cree_le) AS reste_apres
       FROM paiements p JOIN factures f ON f.id = p.facture_id
       LEFT JOIN comptes_bancaires cb ON cb.id = p.compte_id
       WHERE p.facture_id = $1 ORDER BY p.date_paiement, p.cree_le`,
      [req.params.id]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// DELETE /api/factures/:id/paiements/:paiementId — supprimer un paiement
// saisi par erreur (25/09/2026). Même palier que factures.annuler (même
// sensibilité : touche au statut d'une facture émise). Le statut de la
// facture est recalculé (payée → partielle/émise). Refusé si une
// rétrocession liée à cette facture a déjà été décaissée : la règle « tout
// ou rien » reposait sur cet encaissement. Tracé dans journal_audit.
router.delete("/:id/paiements/:paiementId", requirePermission("factures.annuler"), async (req, res) => {
  try {
    const { rows: [p] } = await pool.query(
      "SELECT id, montant, mode, date_paiement, reference FROM paiements WHERE id = $1 AND facture_id = $2",
      [req.params.paiementId, req.params.id]
    );
    if (!p) return res.status(404).json({ error: "Paiement introuvable" });
    const { rows: [issuDeFonds] } = await pool.query(
      "SELECT 1 FROM fonds_tiers_mouvements WHERE paiement_id = $1 AND statut = 'valide' LIMIT 1", [p.id]
    );
    if (issuDeFonds) {
      return res.status(409).json({ error: "Ce paiement provient d'une imputation sur les fonds de tiers (CARPA) : annulez l'imputation dans « Fonds de tiers »." });
    }
    const { rows: [retro] } = await pool.query(
      "SELECT 1 FROM retrocessions WHERE facture_id = $1 AND statut = 'decaissee' LIMIT 1", [req.params.id]
    );
    if (retro) {
      return res.status(409).json({ error: "Une rétrocession liée à cette facture a déjà été décaissée sur la base de cet encaissement — suppression refusée." });
    }
    await pool.query("DELETE FROM paiements WHERE id = $1", [p.id]);
    const statut = await majStatut(req.params.id);
    await logAudit({
      utilisateurId: req.user.sub, action: "supprimer_paiement", entite: "factures", entiteId: req.params.id,
      details: { paiement_id: p.id, montant: p.montant, mode: p.mode, date_paiement: p.date_paiement, reference: p.reference },
      ip: req.ip,
    });
    res.json({ facture_id: req.params.id, statut });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/factures/:id/pdf
// Support « papier numérique » d'une facture — générée à la volée depuis
// les données figées en base (voir facturePdf.js), pas persistée en GED.
router.get("/:id/pdf", requireAnyPermission(["factures.consulter", "factures.consulter_dossiers"]), accesRestreint, async (req, res) => {
  try {
    // ?langue=en : traduction de courtoisie, seulement si confirmée et à jour (la version française reste la seule valable).
    const langue = req.query.langue === "en" ? "en" : "fr";
    const trouvee = await envoyerFacturePdf(pool, req.params.id, res, langue);
    if (!trouvee) res.status(404).json({ error: "Facture introuvable" });
  } catch (e) {
    if (e.status === 409) return res.status(409).json({ error: e.message });
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/factures/:id/traduction-en — textes libres à traduire + traductions enregistrées (à revoir si le français a changé).
router.get("/:id/traduction-en", requireAnyPermission(["factures.consulter", "factures.consulter_dossiers"]), accesRestreint, async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "Facture introuvable" });
    const donnees = await chargerDonnees(pool, req.params.id);
    if (!donnees) return res.status(404).json({ error: "Facture introuvable" });
    const enreg = (donnees.fac.traduction_en && donnees.fac.traduction_en.champs) || {};
    const champs = champsTraduisibles(donnees).map((c) => {
      const p = enreg[c.cle];
      return { ...c, en: p && p.en ? p.en : "", a_revoir: !!(p && p.en) && !traductionAJour(p, c.fr) };
    });
    let validee_par = null;
    if (donnees.fac.traduction_en_validee_par) {
      const { rows: [u] } = await pool.query("SELECT prenom, nom FROM utilisateurs WHERE id = $1", [donnees.fac.traduction_en_validee_par]);
      validee_par = u ? `${u.prenom} ${u.nom}` : null;
    }
    res.json({
      numero: donnees.fac.numero,
      champs,
      validee_le: donnees.fac.traduction_en_validee_le,
      validee_par,
      prete: !traductionIncomplete(donnees),
      peut_modifier: await estAutorise(req.user.role, "factures.creer", req.user.sub),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/factures/:id/traduction-en/brouillon — propose un BROUILLON (rien n'est enregistré) pour les textes sans traduction à jour.
router.post("/:id/traduction-en/brouillon", requirePermission("factures.creer"), accesRestreint, async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "Facture introuvable" });
    const donnees = await chargerDonnees(pool, req.params.id);
    if (!donnees) return res.status(404).json({ error: "Facture introuvable" });
    const enreg = (donnees.fac.traduction_en && donnees.fac.traduction_en.champs) || {};
    const aTraduire = {};
    for (const c of champsTraduisibles(donnees)) if (!traductionAJour(enreg[c.cle], c.fr)) aTraduire[c.cle] = c.fr;
    const brouillon = await traduction.traduire(aTraduire);
    await logAudit({ utilisateurId: req.user.sub, action: "brouillon_traduction_facture", entite: "factures", entiteId: req.params.id,
      details: { numero: donnees.fac.numero, caracteres: Object.values(aTraduire).reduce((n, t) => n + String(t).length, 0) }, ip: req.ip });
    res.json({ champs: brouillon });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/factures/:id/traduction-en { champs: { cle: "texte anglais" } } — confirmation de la traduction par un utilisateur.
router.put("/:id/traduction-en", requirePermission("factures.creer"), accesRestreint, async (req, res) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "Facture introuvable" });
    const donnees = await chargerDonnees(pool, req.params.id);
    if (!donnees) return res.status(404).json({ error: "Facture introuvable" });
    const saisi = req.body && typeof req.body.champs === "object" && req.body.champs ? req.body.champs : {};
    const champs = {};
    const vides = [];
    for (const c of champsTraduisibles(donnees)) {
      const en = String(saisi[c.cle] ?? "").trim().slice(0, 2000);
      if (!en) { vides.push(c.libelle); continue; }
      champs[c.cle] = { fr: c.fr, en };
    }
    if (vides.length) return res.status(400).json({ error: `Texte anglais manquant : ${vides.join(", ")}.` });
    await pool.query(
      `UPDATE factures SET traduction_en = $2::jsonb, traduction_en_validee_le = now(), traduction_en_validee_par = $3::uuid WHERE id = $1::uuid`,
      [req.params.id, JSON.stringify({ champs }), req.user.sub]);
    await logAudit({ utilisateurId: req.user.sub, action: "confirmer_traduction_facture", entite: "factures", entiteId: req.params.id,
      details: { numero: donnees.fac.numero }, ip: req.ip });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/factures/:id/restriction { restreinte, motif } — diffusion restreinte (lot C) : motif obligatoire, tracé.
router.post("/:id/restriction", requirePermission("factures.restreindre"), async (req, res) => {
  const restreinte = req.body?.restreinte === true;
  const motif = String(req.body?.motif || "").trim().slice(0, 300);
  if (restreinte && !motif) return res.status(400).json({ error: "Indiquez le motif de la restriction." });
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: "Facture introuvable" });
  try {
    const { rows: [f] } = await pool.query(
      `UPDATE factures SET diffusion_restreinte = $2::boolean, restriction_motif = $3,
         restreinte_par = $4::uuid, restreinte_le = now()
       WHERE id = $1::uuid RETURNING id, numero, diffusion_restreinte`,
      [req.params.id, restreinte, restreinte ? motif : null, req.user.sub]);
    if (!f) return res.status(404).json({ error: "Facture introuvable" });
    await logAudit({ utilisateurId: req.user.sub, action: restreinte ? "restreindre_facture" : "lever_restriction_facture",
      entite: "factures", entiteId: f.id, details: { numero: f.numero, motif: motif || null }, ip: req.ip });
    res.json(f);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

module.exports = router;
module.exports.majStatut = majStatut;
