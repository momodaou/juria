// JURIA — Cabinet (RH) : équipe et charge de travail, congés, alertes RH,
// pointage, compteur d'heures, bulletins de paie (option légère).
const express = require("express");
const { pool } = require("../db");
const { requirePermission, estAutorise } = require("../permissions");
const { logAudit } = require("../audit");
const { notifierDemande, notifierDecision, notifierAnnulation } = require("../notificationsConges");
const router = express.Router();

// GET /api/cabinet/equipe — membres, heures du mois, dossiers actifs, échéance de congé/contrat
// Gardé par cabinet.consulter (29/08/2026) : vue de supervision d'équipe —
// contrairement à congés/présence ci-dessous, laissés en libre-service même
// si le module est masqué du menu pour un profil donné.
router.get("/equipe", requirePermission("cabinet.consulter"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.code, u.prenom, u.nom, u.role, u.pole, u.taux_horaire, u.actif,
              u.type_contrat, u.date_fin_essai, u.date_fin_contrat,
              COALESCE(h.total_heures, 0) AS heures_mois,
              (SELECT COUNT(*) FROM dossiers d WHERE d.responsable_id = u.id AND d.statut = 'ouvert') AS dossiers_actifs,
              -- 10/10/2026 — Bloc C du diagnostic "instruction avocat ->
              -- collaborateur" (voir CLAUDE.md) : "charge de travail"
              -- n'agrégeait jusqu'ici que dossiers actifs + heures, malgré
              -- le libellé du module ("équipe et charge de travail") —
              -- tâches/diligences en cours jamais comptées nulle part.
              (SELECT COUNT(*) FROM taches t WHERE t.responsable_id = u.id AND t.statut NOT IN ('termine','annule')) AS taches_en_cours,
              (SELECT COUNT(*) FROM diligences dl WHERE dl.membre_id = u.id AND dl.statut = 'a_faire') AS diligences_en_cours
       FROM utilisateurs u
       LEFT JOIN v_heures_mensuelles h
              ON h.utilisateur_id = u.id AND h.mois = date_trunc('month', current_date)
       WHERE u.actif = TRUE
       ORDER BY u.prenom`
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/cabinet/echeances — fin d'essai, fin de contrat, visite médicale à venir
router.get("/echeances", requirePermission("cabinet.consulter"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT utilisateur_id, prenom, nom, type_echeance, echeance,
              (echeance - current_date) AS jours_restants
       FROM v_echeances_rh
       WHERE echeance >= current_date - interval '7 days'
       ORDER BY echeance`
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// ───────────────────────── Congés ─────────────────────────
// 01/12/2026 (lot 0, décisions de l'utilisateur) :
//  - saisir pour une autre personne : permission « cabinet.conge.saisir_pour_autrui » (administration générale) ;
//  - chacun voit les siens et ceux qu'il a saisis ; tout voir exige le droit de décision ;
//  - personne ne décide de sa propre demande ;
//  - pas deux congés actifs d'une même personne sur les mêmes jours ;
//  - saisie, décision, annulation et retrait sont inscrits au journal d'audit (sans type ni motif : santé).
const FORMAT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateValide = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

// Colonnes renvoyées par les écritures, pour le journal d'audit.
const RETOUR_TRACE = `utilisateur_id, date_debut::text AS du, date_fin::text AS au,
  (SELECT prenom || ' ' || nom FROM utilisateurs WHERE id = conges.utilisateur_id) AS membre`;

function tracerConge(req, action, congeId, c, details = {}) {
  return logAudit({
    utilisateurId: req.user.sub, action, entite: "conges", entiteId: congeId, ip: req.ip,
    details: { membre_id: c.utilisateur_id, membre: c.membre, du: c.du, au: c.au, ...details },
  });
}

// Sérialise les écritures de congés d'une même personne (deux envois simultanés ne passent pas tous les deux).
const verrouillerMembre = (client, membreId) =>
  client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`conges:${membreId}`]);

// Premier congé de la même personne qui recoupe la période, parmi les statuts donnés.
async function congeEnConflit(client, membreId, debut, fin, statuts, saufId = null) {
  const { rows: [x] } = await client.query(
    `SELECT to_char(date_debut, 'DD/MM/YYYY') AS du, to_char(date_fin, 'DD/MM/YYYY') AS au, statut
     FROM conges
     WHERE utilisateur_id = $1::uuid AND statut = ANY($2::statut_conge[])
       AND date_debut <= $4::date AND date_fin >= $3::date
       AND ($5::uuid IS NULL OR id <> $5::uuid)
     ORDER BY date_debut LIMIT 1`,
    [membreId, statuts, debut, fin, saufId]);
  return x || null;
}

// Le demandeur, la personne qui a saisi la demande, ou une personne habilitée à décider.
async function peutSuivre(req, conge) {
  return conge.utilisateur_id === req.user.sub || conge.saisi_par === req.user.sub
    || estAutorise(req.user.role, "cabinet.conge.decision", req.user.sub);
}

// GET /api/cabinet/conges?utilisateur_id=&statut=
// 27/09/2026 — un `motif` de congé maladie/maternité est une information de santé : chacun voit ses propres
// demandes (et, depuis le 01/12/2026, celles qu'il a saisies pour quelqu'un) ; tout voir exige cabinet.conge.decision.
router.get("/conges", async (req, res) => {
  const { statut } = req.query;
  try {
    const peutTout = await estAutorise(req.user.role, "cabinet.conge.decision", req.user.sub);
    const params = [];
    const clauses = [];
    if (!peutTout) {
      params.push(req.user.sub);
      clauses.push(`(c.utilisateur_id = $${params.length}::uuid OR c.saisi_par = $${params.length}::uuid)`);
    } else if (req.query.utilisateur_id) {
      params.push(req.query.utilisateur_id);
      clauses.push(`c.utilisateur_id = $${params.length}::uuid`);
    }
    if (statut) { params.push(statut); clauses.push(`c.statut = $${params.length}::statut_conge`); }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const { rows } = await pool.query(
      `SELECT c.id, c.utilisateur_id, c.type, c.date_debut, c.date_fin, c.statut, c.motif,
              (c.date_fin - c.date_debut + 1) AS nb_jours,
              u.prenom || ' ' || u.nom AS membre,
              a.prenom || ' ' || a.nom AS approuve_par,
              c.saisi_par, s.prenom || ' ' || s.nom AS saisi_par_nom
       FROM conges c
       JOIN utilisateurs u ON u.id = c.utilisateur_id
       LEFT JOIN utilisateurs a ON a.id = c.approuve_par
       LEFT JOIN utilisateurs s ON s.id = c.saisi_par
       ${where}
       ORDER BY c.date_debut DESC`,
      params
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// ---------------------------------------------------------------------------
// Compteur de congés (lot 1, 03/12/2026) — Code du travail art. L.151 : 30 jours calendaires par an, année civile
// (décision de l'utilisateur), reliquat reporté. Seul le congé « annuel » est décompté. Un compteur n'existe que
// s'il a été réglé (report, droit annuel, date à partir de laquelle les départs sont comptés).
const ROLES_SALARIES = ["collaborateur", "avocat_stagiaire", "juriste", "admin_general", "assistante", "comptable",
  "assistant_comptable", "admin_it", "archiviste", "agent_liaison"];
const ROLES_SANS_COMPTEUR = ["associe", "associe_fondateur", "stagiaire"];

// GET /api/cabinet/conges/soldes — chacun voit le sien ; voir ceux des autres exige de décider, de saisir pour autrui
// ou de régler les compteurs.
router.get("/conges/soldes", async (req, res) => {
  try {
    const droit = (a) => estAutorise(req.user.role, a, req.user.sub);
    const peutRegler = await droit("cabinet.conge.regler_soldes");
    const peutTout = peutRegler || (await droit("cabinet.conge.decision")) || (await droit("cabinet.conge.saisir_pour_autrui"));
    const { rows } = await pool.query(
      `WITH base AS (
         SELECT u.id, u.prenom || ' ' || u.nom AS membre, u.role, k.compter_depuis, k.note,
                k.report_jours::float8 AS report, k.droit_annuel::float8 AS droit,
                GREATEST(EXTRACT(YEAR FROM CURRENT_DATE), EXTRACT(YEAR FROM k.compter_depuis))::int AS annee
         FROM utilisateurs u LEFT JOIN conges_compteurs k ON k.utilisateur_id = u.id
         WHERE u.actif AND u.role::text <> ALL($3::text[])
           AND (k.utilisateur_id IS NOT NULL OR u.role::text = ANY($4::text[]))
           AND ($1::boolean OR u.id = $2::uuid)
       )
       SELECT b.id AS utilisateur_id, b.membre, b.role, b.compter_depuis::text AS compter_depuis, b.note,
              b.report, b.droit, b.annee,
              b.report + b.droit * (b.annee - EXTRACT(YEAR FROM b.compter_depuis)::int + 1) AS acquis,
              COALESCE(SUM(c.date_fin - c.date_debut + 1) FILTER (WHERE c.statut = 'approuve'), 0)::int AS approuves,
              COALESCE(SUM(c.date_fin - c.date_debut + 1) FILTER (WHERE c.statut = 'demande'), 0)::int AS en_attente
       FROM base b
       LEFT JOIN conges c ON c.utilisateur_id = b.id AND c.type = 'annuel' AND c.date_debut >= b.compter_depuis
       GROUP BY b.id, b.membre, b.role, b.compter_depuis, b.note, b.report, b.droit, b.annee
       ORDER BY b.membre`,
      [peutTout, req.user.sub, ROLES_SANS_COMPTEUR, ROLES_SALARIES]);
    res.json({
      peut_regler: peutRegler,
      soldes: rows.map((r) => ({ ...r, regle: r.compter_depuis !== null,
        disponible: r.compter_depuis === null ? null : r.acquis - r.approuves })),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/cabinet/conges/soldes/:utilisateurId  { report_jours, droit_annuel, compter_depuis, note? }
router.put("/conges/soldes/:utilisateurId", requirePermission("cabinet.conge.regler_soldes"), async (req, res) => {
  const id = String(req.params.utilisateurId).toLowerCase();
  const b = req.body || {};
  const nombre = (v, max) => (v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max && Number.isInteger(Number(v) * 2));
  if (!FORMAT_UUID.test(id)) return res.status(400).json({ error: "Personne invalide." });
  if (!nombre(b.report_jours, 120)) return res.status(400).json({ error: "Report invalide (de 0 à 120 jours, par demi-journée)." });
  if (!nombre(b.droit_annuel, 90)) return res.status(400).json({ error: "Droit annuel invalide (de 0 à 90 jours, par demi-journée)." });
  if (!dateValide(b.compter_depuis)) return res.status(400).json({ error: "Date de départ du compteur invalide." });
  try {
    const { rows: [m] } = await pool.query("SELECT role, prenom || ' ' || nom AS membre FROM utilisateurs WHERE id = $1::uuid", [id]);
    if (!m) return res.status(404).json({ error: "Personne introuvable." });
    if (ROLES_SANS_COMPTEUR.includes(m.role)) return res.status(400).json({ error: "Ce statut n'a pas de compteur de congés." });
    await pool.query(
      `INSERT INTO conges_compteurs (utilisateur_id, report_jours, droit_annuel, compter_depuis, note, maj_par, maj_le)
       VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, now())
       ON CONFLICT (utilisateur_id) DO UPDATE SET report_jours = $2, droit_annuel = $3, compter_depuis = $4,
         note = $5, maj_par = $6::uuid, maj_le = now()`,
      [id, Number(b.report_jours), Number(b.droit_annuel), b.compter_depuis, String(b.note || "").trim().slice(0, 300) || null, req.user.sub]);
    await logAudit({ utilisateurId: req.user.sub, action: "regler_compteur_conges", entite: "conges_compteurs", entiteId: id, ip: req.ip,
      details: { membre: m.membre, report_jours: Number(b.report_jours), droit_annuel: Number(b.droit_annuel), compter_depuis: b.compter_depuis } });
    res.status(204).end();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/cabinet/conges/verifier-doublon?date_debut=&date_fin=&utilisateur_id=
// (26/09/2026, audit doublons) — demandes déjà faites pour les mêmes dates par la même personne (défaut :
// l'appelant). Même règle de visibilité que la liste : on n'apprend rien sur les congés d'autrui.
router.get("/conges/verifier-doublon", requirePermission("cabinet.conge.demander"), async (req, res) => {
  const { date_debut, date_fin, utilisateur_id } = req.query;
  if (!date_debut || !date_fin) return res.json([]);
  try {
    const peutTout = await estAutorise(req.user.role, "cabinet.conge.decision", req.user.sub);
    const { rows } = await pool.query(
      `SELECT id, type, date_debut, date_fin, statut FROM conges
       WHERE utilisateur_id = COALESCE($3::uuid, $4::uuid) AND date_debut = $1 AND date_fin = $2
         AND ($5::boolean OR utilisateur_id = $4::uuid OR saisi_par = $4::uuid)`,
      [date_debut, date_fin, utilisateur_id || null, req.user.sub, peutTout]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/cabinet/conges  { utilisateur_id?, type, date_debut, date_fin, motif? }
// Sans utilisateur_id : demande pour soi-même.
router.post("/conges", requirePermission("cabinet.conge.demander"), async (req, res) => {
  const b = req.body || {};
  if (!b.date_debut || !b.date_fin) return res.status(400).json({ error: "date_debut et date_fin requises" });
  if (!dateValide(b.date_debut) || !dateValide(b.date_fin)) return res.status(400).json({ error: "Date invalide." });
  if (b.date_fin < b.date_debut) return res.status(400).json({ error: "La date de fin précède la date de début." });
  if (b.utilisateur_id && !FORMAT_UUID.test(b.utilisateur_id)) return res.status(400).json({ error: "Personne invalide." });
  const membreId = b.utilisateur_id ? String(b.utilisateur_id).toLowerCase() : req.user.sub;
  const pourAutrui = membreId !== req.user.sub;
  let client;
  try {
    if (pourAutrui) {
      if (!(await estAutorise(req.user.role, "cabinet.conge.saisir_pour_autrui", req.user.sub))) {
        return res.status(403).json({ error: "Vous ne pouvez demander un congé que pour vous-même." });
      }
      const { rows: [m] } = await pool.query("SELECT role, actif FROM utilisateurs WHERE id = $1::uuid", [membreId]);
      if (!m || !m.actif) return res.status(404).json({ error: "Personne introuvable ou compte inactif." });
      if (!(await estAutorise(m.role, "cabinet.conge.demander", membreId))) {
        return res.status(400).json({ error: "Le statut de cette personne n'ouvre pas de congés dans JURIA." });
      }
    }
    client = await pool.connect();
    await client.query("BEGIN");
    await verrouillerMembre(client, membreId);
    const conflit = await congeEnConflit(client, membreId, b.date_debut, b.date_fin, ["demande", "approuve"]);
    if (conflit) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        error: `Ces dates recoupent un congé ${conflit.statut === "approuve" ? "approuvé" : "en attente"} du ${conflit.du} au ${conflit.au}.`,
      });
    }
    const { rows: [cree] } = await client.query(
      `INSERT INTO conges (utilisateur_id, type, date_debut, date_fin, motif, saisi_par)
       VALUES ($1::uuid,COALESCE($2::type_conge,'annuel'),$3,$4,$5,$6::uuid)
       RETURNING id, type, date_debut, date_fin, statut, ${RETOUR_TRACE}`,
      [membreId, b.type || null, b.date_debut, b.date_fin, b.motif || null, pourAutrui ? req.user.sub : null]
    );
    await client.query("COMMIT");
    await tracerConge(req, pourAutrui ? "creer_conge_pour_autrui" : "creer_conge", cree.id, cree);
    const { id, type, date_debut, date_fin, statut } = cree;
    res.status(201).json({ id, type, date_debut, date_fin, statut });
    // E-mail aux personnes habilitées à être averties — après la réponse : jamais bloquant.
    notifierDemande(id, req.user.sub);
  } catch (e) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    if (client) client.release();
  }
});

// DELETE /api/cabinet/conges/:id — retirer une demande avant décision (19/09/2026) : le demandeur, la
// personne qui l'a saisie, ou quelqu'un habilité à décider — verrouillé dès qu'une décision est prise.
router.delete("/conges/:id", requirePermission("cabinet.conge.demander"), async (req, res) => {
  try {
    const { rows: [conge] } = await pool.query("SELECT utilisateur_id, saisi_par, statut FROM conges WHERE id = $1", [req.params.id]);
    if (!conge) return res.status(404).json({ error: "Demande introuvable" });
    if (!(await peutSuivre(req, conge))) {
      return res.status(403).json({ error: "Seul le demandeur ou une personne habilitée à décider peut retirer cette demande." });
    }
    const { rows: [retire] } = await pool.query(
      `DELETE FROM conges WHERE id = $1 AND statut = 'demande' RETURNING ${RETOUR_TRACE}`, [req.params.id]);
    if (!retire) return res.status(409).json({ error: "Demande déjà traitée — non retirable." });
    await tracerConge(req, "retirer_conge", req.params.id, retire);
    res.status(204).end();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/cabinet/conges/:id/relancer — renvoie l'e-mail aux personnes habilitées pour une demande restée sans réponse
// (29/10/2026 : demandes faites avant la mise en service des e-mails, ou oubliées). Demande encore « en attente »
// uniquement ; au plus un envoi toutes les 30 minutes par demande.
router.post("/conges/:id/relancer", requirePermission("cabinet.conge.demander"), async (req, res) => {
  try {
    const { rows: [c] } = await pool.query("SELECT utilisateur_id, saisi_par, statut FROM conges WHERE id = $1", [req.params.id]);
    if (!c) return res.status(404).json({ error: "Demande introuvable" });
    if (!(await peutSuivre(req, c))) {
      return res.status(403).json({ error: "Seul le demandeur ou une personne habilitée à décider peut relancer cette demande." });
    }
    if (c.statut !== "demande") return res.status(409).json({ error: "Cette demande a déjà été traitée." });
    const { rows: [recent] } = await pool.query(
      `SELECT 1 FROM journal_audit WHERE action = 'email_conge' AND entite_id = $1::uuid AND details->>'type' IN ('demande','relance')
         AND horodatage > now() - interval '30 minutes' LIMIT 1`, [req.params.id]);
    if (recent) return res.status(429).json({ error: "Les personnes habilitées ont déjà été averties il y a moins de 30 minutes." });
    const r = await notifierDemande(req.params.id, req.user.sub, { relance: true });
    if (!r.destinataires) return res.status(409).json({ error: "Aucune personne habilitée à recevoir cet e-mail (voir la permission « Être averti par e-mail des demandes de congé » dans la Matrice)." });
    res.json(r);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/cabinet/conges/:id/annuler  { motif? } — annuler un congé déjà
// APPROUVÉ (25/09/2026 : la personne renonce, ou erreur de décision).
// Réservé à qui peut décider (cabinet.conge.decision) : un congé approuvé
// engage l'organisation du cabinet. Jamais supprimé (statut 'annule', trace
// de qui a annulé dans approuve_par/approuve_le, motif ajouté).
router.post("/conges/:id/annuler", requirePermission("cabinet.conge.decision"), async (req, res) => {
  const motif = (req.body?.motif || "").trim();
  try {
    const { rows: [annule] } = await pool.query(
      `UPDATE conges SET statut = 'annule', approuve_par = $1, approuve_le = now(),
         motif = CASE WHEN $2::text = '' THEN motif ELSE concat_ws(' — ', motif, 'Annulé : ' || $2::text) END
       WHERE id = $3 AND statut = 'approuve' RETURNING id, statut, ${RETOUR_TRACE}`,
      [req.user.sub, motif, req.params.id]
    );
    if (!annule) {
      const existe = await pool.query("SELECT 1 FROM conges WHERE id = $1", [req.params.id]);
      return res.status(existe.rows[0] ? 409 : 404).json({
        error: existe.rows[0] ? "Seul un congé approuvé peut être annulé (déjà annulé entre-temps ?)" : "Demande introuvable",
      });
    }
    await tracerConge(req, "annuler_conge", annule.id, annule);
    res.json({ id: annule.id, statut: annule.statut });
    notifierAnnulation(req.params.id, req.user.sub, motif);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/cabinet/conges/:id/decision  { statut: 'approuve'|'refuse' }  (associés)
router.post("/conges/:id/decision", requirePermission("cabinet.conge.decision"), async (req, res) => {
  const { statut } = req.body || {};
  if (!["approuve", "refuse"].includes(statut)) return res.status(400).json({ error: "Statut invalide" });
  // Motif de refus facultatif (29/10/2026) : repris dans l'e-mail au demandeur et conservé avec la demande.
  const motifRefus = statut === "refuse" ? String(req.body?.motif || "").trim().slice(0, 300) : "";
  let client;
  try {
    const { rows: [c] } = await pool.query(
      "SELECT utilisateur_id, date_debut::text AS du, date_fin::text AS au, statut FROM conges WHERE id = $1", [req.params.id]);
    if (!c) return res.status(404).json({ error: "Demande introuvable" });
    if (c.utilisateur_id === req.user.sub) {
      return res.status(403).json({ error: "Vous ne pouvez pas décider de votre propre demande : un autre associé doit la traiter." });
    }
    client = await pool.connect();
    await client.query("BEGIN");
    await verrouillerMembre(client, c.utilisateur_id);
    if (statut === "approuve" && c.statut === "demande") {
      const conflit = await congeEnConflit(client, c.utilisateur_id, c.du, c.au, ["approuve"], req.params.id);
      if (conflit) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: `Un congé est déjà approuvé pour cette personne du ${conflit.du} au ${conflit.au}.` });
      }
    }
    // Garde contre une double décision concurrente sur la même demande.
    const { rows: [decide] } = await client.query(
      `UPDATE conges SET statut = $1::statut_conge, approuve_par = $2, approuve_le = now(),
         motif = CASE WHEN $4::text = '' THEN motif ELSE concat_ws(' — ', motif, 'Refus : ' || $4::text) END
       WHERE id = $3 AND statut = 'demande' RETURNING id, statut, ${RETOUR_TRACE}`,
      [statut, req.user.sub, req.params.id, motifRefus]
    );
    if (!decide) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Demande déjà traitée (par quelqu'un d'autre entre-temps ?)" });
    }
    await client.query("COMMIT");
    await tracerConge(req, statut === "approuve" ? "approuver_conge" : "refuser_conge", decide.id, decide);
    res.json({ id: decide.id, statut: decide.statut });
    notifierDecision(req.params.id, req.user.sub, motifRefus);
  } catch (e) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  } finally {
    if (client) client.release();
  }
});

// Bornes [début, fin] d'une période de consultation du pointage : soit un
// mois entier (paramètre `mois`, comportement historique), soit une plage
// explicite `debut`/`fin` — 27/09/2026, pour permettre à l'écran de basculer
// sur une semaine précise sans dépendre de v_heures_mensuelles (vue
// strictement mensuelle, inutilisable pour une semaine à cheval sur 2 mois).
function bornesPeriode(query) {
  if (query.debut && query.fin) return { debut: query.debut, fin: query.fin };
  const mois = query.mois || new Date().toISOString().slice(0, 8) + "01";
  const d = new Date(mois + "T00:00:00Z");
  const debut = d.toISOString().slice(0, 10);
  const finD = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return { debut, fin: finD.toISOString().slice(0, 10) };
}

// GET /api/cabinet/presences?utilisateur_id=&mois=YYYY-MM-01
// ou ?utilisateur_id=&debut=YYYY-MM-DD&fin=YYYY-MM-DD (27/09/2026, vue par
// semaine — voir bornesPeriode ci-dessus).
router.get("/presences", async (req, res) => {
  const uid = req.query.utilisateur_id || req.user.sub;
  // Voir le pointage de quelqu'un d'autre exige la vue de supervision RH
  // (25/09/2026 — même contournement ?utilisateur_id= que celui corrigé sur
  // les bulletins le 18/08/2026, jamais repris ici jusqu'à présent).
  if (uid !== req.user.sub && !(await estAutorise(req.user.role, "cabinet.consulter", req.user.sub))) {
    return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
  }
  const { debut, fin } = bornesPeriode(req.query);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(debut) || !/^\d{4}-\d{2}-\d{2}$/.test(fin) || debut > fin) {
    return res.status(400).json({ error: "Période invalide" });
  }
  try {
    const { rows: jours } = await pool.query(
      `SELECT date_jour, heure_arrivee, heure_depart, heures
       FROM presences WHERE utilisateur_id = $1 AND date_jour BETWEEN $2 AND $3
       ORDER BY date_jour DESC`,
      [uid, debut, fin]
    );
    // Total calculé directement sur la même plage (plutôt que
    // v_heures_mensuelles, qui ne connaît que des mois entiers et ne
    // pourrait pas répondre correctement à une semaine à cheval sur 2 mois).
    const { rows: [total] } = await pool.query(
      `SELECT COALESCE(SUM(heures), 0) AS total_heures, COUNT(*) FILTER (WHERE heures IS NOT NULL) AS jours_pointes
       FROM presences WHERE utilisateur_id = $1 AND date_jour BETWEEN $2 AND $3`,
      [uid, debut, fin]
    );
    res.json({ jours, total_heures: total?.total_heures ?? 0, jours_pointes: total?.jours_pointes ?? 0, debut, fin });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/cabinet/presences  { date_jour?, heure_arrivee?, heure_depart?, heures?, remplacer? }
// Pointage pour soi-même ; upsert sur (utilisateur_id, date_jour).
// 25/09/2026 :
//  - date_jour exposée à l'écran (correction d'un jour passé) — refusée dans
//    le futur ;
//  - remplacer=true : correction, les valeurs fournies remplacent celles du
//    jour (sinon un champ laissé vide ne peut jamais être effacé, COALESCE) ;
//  - heures calculées à partir de l'arrivée/départ quand elles ne sont pas
//    saisies : jusqu'ici l'écran n'envoyait jamais « heures », le compteur
//    mensuel (SUM(heures)) restait donc toujours à 0 h.
const HEURES_CALCULEES = `CASE WHEN heure_arrivee IS NOT NULL AND heure_depart IS NOT NULL AND heure_depart > heure_arrivee
  THEN round((extract(epoch FROM heure_depart - heure_arrivee) / 3600)::numeric, 2) ELSE NULL END`;
router.post("/presences", requirePermission("cabinet.presence.pointer"), async (req, res) => {
  const b = req.body || {};
  const date = b.date_jour || new Date().toISOString().slice(0, 10);
  if (date > new Date().toISOString().slice(0, 10)) return res.status(400).json({ error: "Impossible de pointer une date future." });
  const remplacer = b.remplacer === true;
  try {
    const { rows } = await pool.query(
      `INSERT INTO presences (utilisateur_id, date_jour, heure_arrivee, heure_depart, heures, source)
       VALUES ($1,$2,$3,$4,$5,'saisie')
       ON CONFLICT (utilisateur_id, date_jour) DO UPDATE SET
         heure_arrivee = CASE WHEN $6::boolean THEN EXCLUDED.heure_arrivee ELSE COALESCE(EXCLUDED.heure_arrivee, presences.heure_arrivee) END,
         heure_depart  = CASE WHEN $6::boolean THEN EXCLUDED.heure_depart  ELSE COALESCE(EXCLUDED.heure_depart, presences.heure_depart) END,
         heures        = CASE WHEN $6::boolean THEN EXCLUDED.heures        ELSE COALESCE(EXCLUDED.heures, presences.heures) END
       RETURNING id`,
      [req.user.sub, date, b.heure_arrivee || null, b.heure_depart || null, b.heures ?? null, remplacer]
    );
    // Heures saisies explicitement → respectées ; sinon recalculées.
    const { rows: [p] } = await pool.query(
      `UPDATE presences SET heures = CASE WHEN $2::boolean THEN heures ELSE ${HEURES_CALCULEES} END
       WHERE id = $1 RETURNING id, date_jour, heure_arrivee, heure_depart, heures`,
      [rows[0].id, b.heures !== undefined && b.heures !== null && b.heures !== ""]
    );
    res.status(201).json(p);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// DELETE /api/cabinet/presences/:date  (YYYY-MM-DD) — retirer SON pointage
// d'un jour saisi par erreur (25/09/2026). Uniquement le sien.
router.delete("/presences/:date", requirePermission("cabinet.presence.pointer"), async (req, res) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) return res.status(400).json({ error: "Date invalide" });
  try {
    const { rowCount } = await pool.query(
      "DELETE FROM presences WHERE utilisateur_id = $1 AND date_jour = $2::date", [req.user.sub, req.params.date]
    );
    if (!rowCount) return res.status(404).json({ error: "Aucun pointage ce jour-là" });
    res.status(204).end();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/cabinet/bulletins?utilisateur_id=
// Chacun voit toujours SON PROPRE bulletin sans permission particulière ;
// voir celui de quelqu'un d'autre exige cabinet.bulletins.consulter. Avant
// ce correctif, ?utilisateur_id=<autre> n'était filtré par rien d'autre que
// la valeur par défaut (fausse impression de sécurité).
router.get("/bulletins", async (req, res) => {
  const uid = req.query.utilisateur_id || req.user.sub;
  if (uid !== req.user.sub) {
    const { rows } = await pool.query(
      "SELECT autorise FROM permissions_role WHERE role = $1 AND action_code = 'cabinet.bulletins.consulter'",
      [req.user.role]
    );
    if (!rows[0] || !rows[0].autorise) {
      return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
    }
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, mois, salaire_brut, salaire_net, primes, verse_le
       FROM bulletins_paie WHERE utilisateur_id = $1 ORDER BY mois DESC`,
      [uid]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/cabinet/bulletins  (associé/admin/comptable)
// { utilisateur_id, mois, salaire_brut?, salaire_net?, cotisations_salariales?, cotisations_patronales?, primes?, verse_le? }
router.post("/bulletins", requirePermission("cabinet.bulletin.generer"), async (req, res) => {
  const b = req.body || {};
  if (!b.utilisateur_id || !b.mois) return res.status(400).json({ error: "utilisateur_id et mois requis" });
  try {
    const { rows } = await pool.query(
      `INSERT INTO bulletins_paie
         (utilisateur_id, mois, salaire_brut, salaire_net, cotisations_salariales, cotisations_patronales, primes, verse_le, cree_par)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (utilisateur_id, mois) DO UPDATE SET
         salaire_brut = EXCLUDED.salaire_brut, salaire_net = EXCLUDED.salaire_net,
         cotisations_salariales = EXCLUDED.cotisations_salariales,
         cotisations_patronales = EXCLUDED.cotisations_patronales,
         primes = EXCLUDED.primes, verse_le = EXCLUDED.verse_le
       RETURNING id, mois, salaire_brut, salaire_net`,
      [b.utilisateur_id, b.mois, b.salaire_brut || null, b.salaire_net || null,
       b.cotisations_salariales || null, b.cotisations_patronales || null,
       b.primes || null, b.verse_le || null, req.user.sub]
    );
    res.status(201).json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

module.exports = router;
