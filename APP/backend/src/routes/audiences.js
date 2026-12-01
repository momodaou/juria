// JURIA — Rôle d'audience : agenda hebdomadaire, diffusion à l'équipe,
// planning des diligences, retours d'audience (renvoi -> rôle de la semaine suivante).
const express = require("express");
const multer = require("multer");
const { pool } = require("../db");
const { requirePermission } = require("../permissions");
const { SELECT_STATUT_FACTURATION, JOIN_STATUT_FACTURATION } = require("../facturationDiscipline");
const { SELECT_INSTANCE_ACTUELLE, JOIN_INSTANCE_ACTUELLE, SELECT_PROCEDURE_AUDIENCE, JOIN_PROCEDURE_AUDIENCE } = require("../instanceActuelle");
const { envoyerRolePdf, genererRolePdfBuffer, chargerDonnees, formaterDate } = require("../rolePdf");
const { envoyerEmail } = require("../mailer");
const { saveObject } = require("../storage");
const { filtreTypeFichier } = require("../uploadFilter");
const { logAudit, diffChamps } = require("../audit");
const { CODES_ROLES_LIMITES } = require("../rolesLimites");
const router = express.Router();

// 26/09/2026 — joindre le document de la décision (jugement/arrêt/
// ordonnance) directement depuis le retour d'audience, même patron que
// "Courrier -> GED" du 11/09/2026 (courriers.js).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 }, // 30 Mo
  fileFilter: filtreTypeFichier,
});

// Lundi de la semaine contenant la date donnée (chaîne YYYY-MM-DD).
function lundiDeSemaine(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const jour = d.getUTCDay(); // 0 = dimanche
  const decalage = jour === 0 ? -6 : 1 - jour;
  d.setUTCDate(d.getUTCDate() + decalage);
  return d.toISOString().slice(0, 10);
}

// 10/10/2026 — vendredi de la semaine (lundi + 4 jours), pas dimanche
// (lundi + 6) : demande explicite de l'utilisateur, le rôle d'audience ne
// couvre que les 5 jours ouvrés (lundi-vendredi), jamais le week-end. Pure
// métadonnée d'affichage (en-tête écran + PDF) — n'a jamais borné aucune
// requête (une ligne appartient à une semaine via le lundi de sa
// `date_prevue`, pas via une comparaison à `semaine_fin`).
function vendrediDeSemaine(semaineDebutStr) {
  const d = new Date(semaineDebutStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 4);
  return d.toISOString().slice(0, 10);
}

// 12/10/2026 — correction de la règle du 21/09/2026 (« tout le monde peut
// être audiencier, avocat ou non avocat »), voir registre des
// notifications/CLAUDE.md : administrateur général, administrateur IT et
// assistante ne peuvent plus être DÉSIGNÉS audiencier — mais continuent de
// recevoir normalement l'e-mail de diffusion du rôle (audiences.js ne
// filtre jamais cette liste par rôle), les deux règles sont indépendantes.
const ROLES_EXCLUS_AUDIENCIER = ["admin_general", "admin_it", "assistante"];

async function verifierAudiencierAutorise(pool, avocatId) {
  if (!avocatId) return null;
  const { rows: [u] } = await pool.query("SELECT role FROM utilisateurs WHERE id = $1", [avocatId]);
  if (u && ROLES_EXCLUS_AUDIENCIER.includes(u.role)) {
    return "Ce profil (administrateur général, administrateur IT ou assistante) ne peut pas être désigné audiencier.";
  }
  return null;
}

async function trouverOuCreerRole(client, semaineDebut, creePar) {
  const existe = await client.query("SELECT * FROM roles_audience WHERE semaine_debut = $1", [semaineDebut]);
  if (existe.rows[0]) return existe.rows[0];
  const cree = await client.query(
    `INSERT INTO roles_audience (semaine_debut, semaine_fin, cree_par) VALUES ($1,$2,$3) RETURNING *`,
    [semaineDebut, vendrediDeSemaine(semaineDebut), creePar]
  );
  return cree.rows[0];
}

// GET /api/roles-audience?semaine=YYYY-MM-DD — rôle de la semaine (par défaut : semaine courante)
router.get("/", requirePermission("audiences.consulter"), async (req, res) => {
  const semaine = lundiDeSemaine(req.query.semaine || new Date().toISOString().slice(0, 10));
  try {
    const role = await pool.query("SELECT * FROM roles_audience WHERE semaine_debut = $1", [semaine]);
    if (!role.rows[0]) {
      // 24/09/2026 — gap signalé par l'utilisateur (« l'en-tête ne délimite
      // pas la semaine, X au [rien] ») : sur une semaine encore vide (aucune
      // ligne `roles_audience` créée), cette réponse omettait `semaine_fin`
      // — calculée ici comme `trouverOuCreerRole()` le fait déjà pour une
      // semaine qui a une ligne.
      return res.json({ semaine_debut: semaine, semaine_fin: vendrediDeSemaine(semaine), statut: null, lignes: [] });
    }

    const lignes = await pool.query(
      `SELECT l.id, l.date_prevue, l.juridiction, l.type, l.avocat_id, d.numero AS dossier_numero,
              d.intitule AS dossier_intitule, d.id AS dossier_id,
              u.prenom || ' ' || u.nom AS avocat_nom, u.code AS avocat_code,
              ur.prenom || ' ' || ur.nom AS responsable_dossier_nom, ur.code AS responsable_dossier_code,
              a.id AS audience_id, a.heure, a.instructions, a.urgente,
              a.resultat, a.resultat_precision, a.prochaine_date, a.prochaine_heure, a.observations,
              a.nature_procedure, a.nature_precision, a.type_precision,
              a.motif_renvoi_id, a.motif_renvoi_precision, mr.libelle AS motif_renvoi,
              a.dernier_motif_id, a.dernier_motif_precision, mrd.libelle AS motif_dernier_renvoi,
              a.decision_document_id, dd.nom AS decision_document_nom, dd.type_mime AS decision_document_mime,
              suite.date_audience AS suite_date, suite.heure AS suite_heure,
              suite.juridiction AS suite_juridiction, suite.type AS suite_type,
              suite.instructions AS suite_instructions, sa.code AS suite_avocat_code,
              ${SELECT_STATUT_FACTURATION},
              ${SELECT_INSTANCE_ACTUELLE},
              ${SELECT_PROCEDURE_AUDIENCE}
       FROM role_audience_lignes l
       JOIN dossiers d ON d.id = l.dossier_id
       LEFT JOIN utilisateurs u ON u.id = l.avocat_id
       LEFT JOIN utilisateurs ur ON ur.id = d.responsable_id
       LEFT JOIN audiences a ON a.id = l.audience_id
       LEFT JOIN motifs_renvoi mr ON mr.id = a.motif_renvoi_id
       LEFT JOIN motifs_renvoi mrd ON mrd.id = a.dernier_motif_id
       LEFT JOIN documents dd ON dd.id = a.decision_document_id
       -- 24/09/2026 — « Suite programmée » (aperçu inline, gap signalé par
       -- l'utilisateur) : l'audience déjà chaînée par un retour (renvoi OU
       -- mise en délibéré avec date de prononcé) est jointe directement ici
       -- pour affichage sur place, sans changer de semaine.
       LEFT JOIN audiences suite ON suite.audience_prec_id = a.id
       LEFT JOIN utilisateurs sa ON sa.id = suite.avocat_id
       ${JOIN_STATUT_FACTURATION}
       ${JOIN_INSTANCE_ACTUELLE}
       ${JOIN_PROCEDURE_AUDIENCE}
       WHERE l.role_id = $1
       ORDER BY l.date_prevue, l.juridiction`,
      [role.rows[0].id]
    );
    res.json({ ...role.rows[0], lignes: lignes.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/roles-audience/verifier-doublon?dossier_id=&date_prevue=
// (26/09/2026, audit doublons demandé par l'utilisateur) — aucune
// contrainte n'empêche de programmer deux fois la même audience pour le
// même dossier le même jour (ressaisie manuelle, pas un double-clic — voir
// POST /lignes ci-dessous pour la garde anti-double-clic côté écran).
// Même principe que GET /api/clients/verifier-doublon : signale, ne bloque
// jamais (un dossier peut légitimement avoir 2 audiences le même jour,
// pour 2 juridictions ou 2 instances différentes).
router.get("/verifier-doublon", requirePermission("audiences.ligne.creer"), async (req, res) => {
  const { dossier_id, date_prevue } = req.query;
  if (!dossier_id || !date_prevue) return res.json([]);
  try {
    const { rows } = await pool.query(
      `SELECT a.id AS audience_id, a.juridiction, a.type, a.heure
       FROM audiences a WHERE a.dossier_id = $1 AND a.date_audience = $2`,
      [dossier_id, date_prevue]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/roles-audience/lignes
// { dossier_id, date_prevue, juridiction, type, avocat_id?, heure?, instructions?, urgente?,
//   nature_procedure?, nature_precision?, type_precision? }
async function verifierInstanceDuDossier(db, dossierId, instanceId) {
  if (!instanceId) return null;
  const { rows: [i] } = await db.query("SELECT 1 FROM instances WHERE id = $1 AND dossier_id = $2", [instanceId, dossierId]);
  return i ? null : "La procédure choisie n'appartient pas à ce dossier.";
}

router.post("/lignes", requirePermission("audiences.ligne.creer"), async (req, res) => {
  const b = req.body || {};
  if (!b.dossier_id || !b.date_prevue) return res.status(400).json({ error: "dossier_id et date_prevue requis" });
  const erreurAudiencier = await verifierAudiencierAutorise(pool, b.avocat_id);
  if (erreurAudiencier) return res.status(400).json({ error: erreurAudiencier });
  // Procédure concernée (lot 2, 13/11/2026) : celle qui est choisie ; à défaut, la seule du dossier s'il n'en a qu'une.
  let instanceId = b.instance_id || null;
  if (instanceId) {
    const erreurInstance = await verifierInstanceDuDossier(pool, b.dossier_id, instanceId);
    if (erreurInstance) return res.status(400).json({ error: erreurInstance });
  } else {
    const { rows: inst } = await pool.query("SELECT id FROM instances WHERE dossier_id = $1 LIMIT 2", [b.dossier_id]);
    if (inst.length === 1) instanceId = inst[0].id;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const role = await trouverOuCreerRole(client, lundiDeSemaine(b.date_prevue), req.user.sub);
    const audience = await client.query(
      `INSERT INTO audiences
         (dossier_id, avocat_id, juridiction, date_audience, type, heure, instructions, urgente,
          nature_procedure, nature_precision, type_precision, cree_par, instance_id)
       VALUES ($1,$2,$3,$4,COALESCE($5::type_audience,'mise_en_etat'),$6,$7,COALESCE($8,FALSE),$9,$10,$11,$12,$13::uuid) RETURNING id`,
      [b.dossier_id, b.avocat_id || null, b.juridiction || null, b.date_prevue, b.type,
       b.heure || null, b.instructions || null, b.urgente,
       b.nature_procedure || null, b.nature_precision || null, b.type_precision || null, req.user.sub, instanceId]
    );
    const ligne = await client.query(
      `INSERT INTO role_audience_lignes (role_id, audience_id, dossier_id, date_prevue, juridiction, type, avocat_id)
       VALUES ($1,$2,$3,$4,$5,COALESCE($6::type_audience,'mise_en_etat'),$7) RETURNING id`,
      [role.id, audience.rows[0].id, b.dossier_id, b.date_prevue, b.juridiction || null, b.type, b.avocat_id || null]
    );
    await client.query("COMMIT");
    await logAudit({
      utilisateurId: req.user.sub, action: "creer_audience", entite: "audiences",
      entiteId: audience.rows[0].id,
      details: { dossier_id: b.dossier_id, date_prevue: b.date_prevue, juridiction: b.juridiction || null, type: b.type || null },
      ip: req.ip,
    });
    res.status(201).json({ id: ligne.rows[0].id, role_id: role.id, audience_id: audience.rows[0].id });
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// POST /api/roles-audience/:id/valider (associé/admin)
router.post("/:id/valider", requirePermission("audiences.role.valider"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE roles_audience SET statut = 'valide', valide_par = $1, valide_le = now()
       WHERE id = $2 AND statut = 'brouillon' RETURNING id, statut`,
      [req.user.sub, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Rôle introuvable ou déjà validé" });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// Résumé succinct inline (11/10/2026, demande explicite de l'utilisateur
// après une question sur l'efficacité PDF vs corps de mail — réponse :
// les 2, pas l'un contre l'autre). Une ligne par audience, pour une
// lecture rapide sans ouvrir la pièce jointe — le PDF (identique à
// "Imprimer le rôle") reste le document de référence détaillé/imprimable.
function resumeHtml(lignes) {
  if (!lignes.length) return "<p><em>Aucune audience programmée cette semaine.</em></p>";
  const items = lignes
    .map((l) => {
      const date = new Date(l.date_prevue).toLocaleDateString("fr-FR", { timeZone: "UTC" });
      const heure = l.heure ? ` à ${String(l.heure).slice(0, 5)}` : "";
      return `<li><strong>${date}${heure}</strong> — ${l.juridiction || "juridiction non précisée"} — ${l.dossier_numero} — ${l.dossier_intitule}</li>`;
    })
    .join("");
  return `<p><strong>Résumé de la semaine :</strong></p><ul>${items}</ul>`;
}

// Envoi effectif (factorisé le 11/10/2026 pour /diffuser ET /renvoyer —
// même PDF, même résumé, même liste de destinataires, un seul endroit à
// faire évoluer). Le PDF est régénéré à chaque appel (pas mis en cache)
// pour que la date "édité le" imprimée reflète le moment de l'envoi.
async function envoyerRoleParEmail(pool, role) {
  const [pdf, donnees] = await Promise.all([
    genererRolePdfBuffer(pool, role.id),
    chargerDonnees(pool, role.id),
  ]);
  // Tout le personnel actif, sauf les comptes à périmètre fermé (agent de liaison).
  const { rows: destinataires } = await pool.query(
    "SELECT email, prenom FROM utilisateurs WHERE actif AND role::text <> ALL($1::text[]) ORDER BY prenom, nom", [CODES_ROLES_LIMITES]
  );
  const periode = `du ${formaterDate(role.semaine_debut)} au ${formaterDate(role.semaine_fin)}`;
  const resume = resumeHtml(donnees ? donnees.lignes : []);
  let mailsEnvoyes = 0;
  for (const d of destinataires) {
    const resultat = await envoyerEmail({
      to: d.email,
      subject: `Rôle d'audience — semaine ${periode}`,
      html: `<p>Bonjour ${d.prenom},</p>
             <p>Le rôle d'audience de la semaine ${periode} vient d'être diffusé — résumé ci-dessous, détail complet en pièce jointe (PDF).</p>
             ${resume}
             <p>Il reste également consultable à tout moment sur JURIA (module Rôle d'audience).</p>`,
      attachments: pdf ? [{ filename: `Role-audience-${formaterDate(role.semaine_debut).replace(/\//g, "-")}.pdf`, content: pdf }] : undefined,
    });
    if (resultat.envoye) mailsEnvoyes++;
  }
  return { destinataires: destinataires.length, mails_envoyes: mailsEnvoyes };
}

// POST /api/roles-audience/:id/diffuser
// 11/10/2026 — « Diffuser » ne faisait jusqu'ici que basculer un statut
// (demande utilisateur : « l'option diffusée suppose un envoi mail à
// tous non ? »). Câblé pour de vrai : e-mail à tout le personnel ACTIF du
// cabinet, PDF du rôle (rolePdf.js, déjà existant côté "Imprimer le
// rôle") en pièce jointe — pas un second format à maintenir.
router.post("/:id/diffuser", requirePermission("audiences.role.diffuser"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE roles_audience SET statut = 'diffuse', diffuse_le = now()
       WHERE id = $1 AND statut = 'valide' RETURNING id, statut, diffuse_le, semaine_debut, semaine_fin`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Le rôle doit être validé avant diffusion" });
    const envoi = await envoyerRoleParEmail(pool, rows[0]);
    res.json({ id: rows[0].id, statut: rows[0].statut, diffuse_le: rows[0].diffuse_le, ...envoi });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/roles-audience/:id/renvoyer
// 11/10/2026 — comble un trou découvert le jour même : un rôle déjà
// "diffuse" ne pouvait plus jamais être renvoyé (le garde-fou de
// /diffuser, `WHERE statut='valide'`, l'en empêche volontairement, pour
// ne jamais déclencher deux diffusions "normales" du même rôle). Utile
// pour un renvoi correctif (ex. un rôle diffusé avant que l'envoi réel ne
// soit câblé — cas vécu ce jour-là) ou simplement si quelqu'un l'a raté.
// Ne touche jamais `statut`/`diffuse_le` (déjà posés par /diffuser) —
// uniquement l'envoi, répétable autant de fois que nécessaire.
router.post("/:id/renvoyer", requirePermission("audiences.role.diffuser"), async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, statut, semaine_debut, semaine_fin FROM roles_audience WHERE id = $1 AND statut = 'diffuse'",
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Rôle introuvable ou pas encore diffusé — utilisez « Diffuser »" });
    const envoi = await envoyerRoleParEmail(pool, rows[0]);
    res.json({ id: rows[0].id, statut: rows[0].statut, ...envoi });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/roles-audience/motifs-renvoi
router.get("/motifs-renvoi", async (req, res) => {
  try {
    const { rows } = await pool.query("SELECT id, libelle FROM motifs_renvoi WHERE actif = TRUE ORDER BY libelle");
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// PUT /api/roles-audience/audiences/:id — comble un gap signalé par
// l'utilisateur (21/09/2026, « impossible de modifier les informations du
// rôle ou d'une audience à venir ») : jusqu'ici seules 3 actions existaient
// (créer une ligne, valider/diffuser le rôle, saisir un retour), aucune ne
// permettant de corriger une erreur de saisie (date, heure, juridiction,
// type, avocat) avant ou après la tenue de l'audience — /retour ne touche
// que le résultat, jamais ces champs.
// Ancrée sur `audiences.id` (pas `role_audience_lignes.id`) délibérément :
// c'est le seul identifiant déjà exposé par LES DEUX écrans qui affichent
// une audience — le Rôle d'audience (`a.id AS audience_id`) et le panneau
// lecture seule de la fiche dossier (`a.id`) — une seule route sert donc
// les deux interfaces sans dupliquer la logique, demande explicite de
// l'utilisateur (« les 2 possibilités à la fois »). Met à jour `audiences`
// (source de vérité) et sa `role_audience_lignes` liée (colonnes dupliquées
// pour l'affichage du rôle hebdomadaire) dans la même transaction, pour ne
// jamais les laisser diverger.
// body : { date_audience?, heure?, juridiction?, type?, avocat_id?,
//          instructions?, urgente?, nature_procedure?, nature_precision?,
//          type_precision?, dernier_motif_id? } — jamais resultat/motif_renvoi_id/
// prochaine_date/observations, qui restent le rôle exclusif de /retour.
// 23/09/2026 — "dernier_motif_id" (motif de renvoi reporté depuis
// l'audience précédente par /retour, affiché en lecture seule jusqu'ici)
// devient corrigeable : gap trouvé par l'utilisateur (aucun moyen de
// réparer un motif recopié à tort). Traité à part des autres champs, qui
// utilisent tous COALESCE($n, colonne) — un $n absent/NULL y signifie
// "ne pas toucher", ce qui empêche structurellement de jamais EFFACER une
// valeur existante. Ici on veut justement pouvoir la vider (motif faux ->
// aucun motif) : la clé doit donc être présente dans le corps pour être
// appliquée ($10::boolean = "la toucher"), valeur NULL possible.
// "dernier_motif_precision" (texte libre du motif "Autre (préciser)")
// suit le même déclencheur que "dernier_motif_id" -- un seul et même
// geste de correction, pas un champ à part qui pourrait diverger.
// 14/10/2026 — "type_precision" (libellé libre pour un type d'audience
// "Autre") suit le même patron COALESCE que "nature_precision" ci-dessus,
// jamais le déclencheur explicite réservé à dernier_motif_id/precision
// (qui doit pouvoir être EFFACÉ, pas seulement complété).
const CHAMPS_PROCEDURAUX_AUDIENCE = [
  "date_audience", "heure", "juridiction", "type", "avocat_id", "instructions", "urgente",
  "nature_procedure", "nature_precision", "type_precision", "dernier_motif_id", "dernier_motif_precision", "instance_id",
];

router.put("/audiences/:id", requirePermission("audiences.ligne.creer"), async (req, res) => {
  const b = req.body || {};
  const erreurAudiencier = await verifierAudiencierAutorise(pool, b.avocat_id);
  if (erreurAudiencier) return res.status(400).json({ error: erreurAudiencier });
  const toucheMotif = Object.prototype.hasOwnProperty.call(b, "dernier_motif_id");
  const toucheInstance = Object.prototype.hasOwnProperty.call(b, "instance_id");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (toucheInstance && b.instance_id) {
      const { rows: [aud] } = await client.query("SELECT dossier_id FROM audiences WHERE id = $1", [req.params.id]);
      const erreurInstance = aud ? await verifierInstanceDuDossier(client, aud.dossier_id, b.instance_id) : null;
      if (erreurInstance) { await client.query("ROLLBACK"); return res.status(400).json({ error: erreurInstance }); }
    }
    const { rows: [avant] } = await client.query(
      `SELECT ${CHAMPS_PROCEDURAUX_AUDIENCE.join(", ")} FROM audiences WHERE id = $1`,
      [req.params.id]
    );
    if (!avant) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Audience introuvable" }); }
    const maj = await client.query(
      `UPDATE audiences SET
         date_audience = COALESCE($1, date_audience),
         heure = COALESCE($2, heure),
         juridiction = COALESCE($3, juridiction),
         type = COALESCE($4::type_audience, type),
         avocat_id = COALESCE($5::uuid, avocat_id),
         instructions = COALESCE($6, instructions),
         urgente = COALESCE($7, urgente),
         nature_procedure = COALESCE($8, nature_procedure),
         nature_precision = COALESCE($9, nature_precision),
         type_precision = COALESCE($14, type_precision),
         dernier_motif_id = CASE WHEN $10::boolean THEN $11::uuid ELSE dernier_motif_id END,
         dernier_motif_precision = CASE WHEN $10::boolean THEN $13 ELSE dernier_motif_precision END,
         instance_id = CASE WHEN $15::boolean THEN $16::uuid ELSE instance_id END
       WHERE id = $12 RETURNING *`,
      [b.date_audience || null, b.heure || null, b.juridiction || null, b.type || null,
       b.avocat_id || null, b.instructions || null, b.urgente ?? null,
       b.nature_procedure || null, b.nature_precision || null,
       toucheMotif, b.dernier_motif_id || null, req.params.id, b.dernier_motif_precision || null,
       b.type_precision || null, toucheInstance, b.instance_id || null]
    );
    if (!maj.rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Audience introuvable" }); }
    const a = maj.rows[0];
    await client.query(
      `UPDATE role_audience_lignes SET
         date_prevue = $1, juridiction = $2, type = $3::type_audience, avocat_id = $4
       WHERE audience_id = $5`,
      [a.date_audience, a.juridiction, a.type, a.avocat_id, a.id]
    );
    await client.query("COMMIT");
    const changements = diffChamps(avant, a, CHAMPS_PROCEDURAUX_AUDIENCE);
    if (Object.keys(changements).length) {
      await logAudit({
        utilisateurId: req.user.sub, action: "modifier_audience", entite: "audiences", entiteId: a.id,
        details: { dossier_id: a.dossier_id, changements }, ip: req.ip,
      });
    }
    res.json(a);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// Crée OU DÉPLACE l'audience "suivante" chaînée à `audienceOriginale`
// (renvoi) sur `prochaineDate` — 24/09/2026, extrait de l'ancien corps de
// POST /retour pour être réutilisé par la correction (PUT /retour
// ci-dessous) sans jamais dupliquer l'audience suivante déjà créée : si
// elle existe (audience_prec_id = audienceOriginale.id), on la DÉPLACE
// (nouvelle date + rôle de la semaine cible, recréé si besoin) plutôt que
// d'en recréer une deuxième.
// `resultat` (26/09/2026) : distingue l'audience de mise en délibéré de
// celle du jour du prononcé (« délibéré vidé », demande explicite de
// l'utilisateur) — la nouvelle audience créée pour un `delibere` porte
// désormais le type `prononce`, plutôt que de recopier bêtement le type de
// l'audience d'origine (une mise en délibéré n'a souvent pas ce type).
// `prochaineHeure` (10/10/2026, facultatif) : posée directement sur
// `audiences.heure` de l'audience « suite » (déplacée ou créée) — c'est
// cette colonne, déjà affichée pour l'audience courante, qui est jointe et
// montrée comme `suite_heure` par le GET / ci-dessus, sans changement de
// requête nécessaire côté lecture.
async function synchroniserProchaineAudience(client, audienceOriginale, prochaineDate, creePar, resultat, prochaineHeure) {
  const role = await trouverOuCreerRole(client, lundiDeSemaine(prochaineDate), creePar);
  const existante = await client.query(
    `SELECT a.id, l.id AS ligne_id FROM audiences a
     LEFT JOIN role_audience_lignes l ON l.audience_id = a.id
     WHERE a.audience_prec_id = $1`,
    [audienceOriginale.id]
  );
  if (existante.rows[0]) {
    const a2 = existante.rows[0];
    await client.query(
      `UPDATE audiences SET date_audience = $1, heure = $2 WHERE id = $3`,
      [prochaineDate, prochaineHeure || null, a2.id]
    );
    if (a2.ligne_id) {
      await client.query(
        `UPDATE role_audience_lignes SET role_id = $1, date_prevue = $2 WHERE id = $3`,
        [role.id, prochaineDate, a2.ligne_id]
      );
    } else {
      await client.query(
        `INSERT INTO role_audience_lignes (role_id, audience_id, dossier_id, date_prevue, juridiction, type, avocat_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [role.id, a2.id, audienceOriginale.dossier_id, prochaineDate, audienceOriginale.juridiction, audienceOriginale.type, audienceOriginale.avocat_id]
      );
    }
    return { role_id: role.id, ligne_id: a2.ligne_id, audience_id: a2.id, deplacee: true };
  }

  // 21/09/2026 — chaînage vers l'audience précédente (audience_prec_id) et
  // report de son motif de renvoi (dernier_motif_id) : colonnes prévues
  // au schéma depuis longtemps mais jamais câblées (aucune route ne les
  // lisait/écrivait) — permet d'afficher « pourquoi cette audience
  // existe » sans deviner par une jointure heuristique. La nature de la
  // procédure (nature_procedure/precision) est aussi reportée : même
  // affaire, même nature, d'un renvoi à l'autre. 23/09/2026 — idem pour
  // motif_renvoi_precision -> dernier_motif_precision (motif "Autre
  // (préciser)").
  const typeSuite = resultat === "delibere" ? "prononce" : audienceOriginale.type;
  // 14/10/2026 — le libellé "Autre" n'a de sens que si le type est
  // réellement reporté tel quel (renvoi) : sur un délibéré vidé, le type
  // change pour "prononce", donc l'ancien libellé "Autre" ne doit pas
  // survivre dessus.
  const typePrecisionSuite = typeSuite === audienceOriginale.type ? audienceOriginale.type_precision : null;
  const nouvelleAudience = await client.query(
    `INSERT INTO audiences
       (dossier_id, avocat_id, juridiction, date_audience, heure, type, type_precision,
        nature_procedure, nature_precision, audience_prec_id, dernier_motif_id,
        dernier_motif_precision, cree_par, instance_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [audienceOriginale.dossier_id, audienceOriginale.avocat_id, audienceOriginale.juridiction, prochaineDate, prochaineHeure || null, typeSuite, typePrecisionSuite,
     audienceOriginale.nature_procedure, audienceOriginale.nature_precision, audienceOriginale.id, audienceOriginale.motif_renvoi_id,
     audienceOriginale.motif_renvoi_precision, creePar, audienceOriginale.instance_id || null]
  );
  const ligne = await client.query(
    `INSERT INTO role_audience_lignes (role_id, audience_id, dossier_id, date_prevue, juridiction, type, avocat_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [role.id, nouvelleAudience.rows[0].id, audienceOriginale.dossier_id, prochaineDate, audienceOriginale.juridiction, typeSuite, audienceOriginale.avocat_id]
  );
  return { role_id: role.id, ligne_id: ligne.rows[0].id, audience_id: nouvelleAudience.rows[0].id, deplacee: false };
}

// POST /api/roles-audience/audiences/:id/retour — première saisie du
// retour uniquement (voir PUT ci-dessous pour corriger un retour déjà
// enregistré).
// 24/09/2026 — gap signalé par l'utilisateur (« aucune action ou
// constatation de report... de sorte à ce que les rôles des semaines qui
// suivent aient matérialisé ces informations ») : "prochaine_date" devient
// OBLIGATOIRE quand resultat = 'renvoi' — jusqu'ici facultative, rien
// n'empêchait d'enregistrer un renvoi sans reprogrammer l'audience
// suivante nulle part (ni rôle futur, ni fiche dossier), le dossier
// disparaissant alors silencieusement du suivi. Un second appel sur une
// audience déjà pourvue d'un retour est désormais refusé (409) — voir PUT
// /retour pour corriger (jusqu'ici un second POST était accepté et
// dupliquait l'audience suivante déjà créée, bug latent jamais rencontré
// faute d'UI de correction).
// body : { resultat, resultat_precision?, motif_renvoi_id?, motif_renvoi_precision?,
//          prochaine_date?, observations? }
// Si prochaine_date est fourni, inscrit automatiquement l'audience suivante au rôle
// de la semaine correspondante (renvoi -> compilation du rôle N+1).
router.post("/audiences/:id/retour", requirePermission("audiences.retour.saisir"), async (req, res) => {
  const b = req.body || {};
  if (!b.resultat) return res.status(400).json({ error: "resultat requis" });
  if (b.resultat === "renvoi" && !b.prochaine_date) {
    return res.status(400).json({ error: "La prochaine date est obligatoire pour un renvoi." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existante = await client.query("SELECT resultat FROM audiences WHERE id = $1", [req.params.id]);
    if (!existante.rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Audience introuvable" }); }
    if (existante.rows[0].resultat) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Un retour est déjà saisi pour cette audience — utilisez la correction (« Modifier le retour »)." });
    }
    const maj = await client.query(
      `UPDATE audiences SET resultat = $1, resultat_precision = $2, motif_renvoi_id = $3, motif_renvoi_precision = $4,
         prochaine_date = $5, prochaine_heure = $6, observations = $7
       WHERE id = $8 RETURNING *`,
      [b.resultat, b.resultat_precision || null, b.motif_renvoi_id || null, b.motif_renvoi_precision || null,
       b.prochaine_date || null, b.prochaine_heure || null, b.observations || null, req.params.id]
    );
    const a = maj.rows[0];

    let prochaine = null;
    if (b.prochaine_date) {
      prochaine = await synchroniserProchaineAudience(client, a, b.prochaine_date, req.user.sub, a.resultat, b.prochaine_heure || null);
    }
    await client.query("COMMIT");
    await logAudit({
      utilisateurId: req.user.sub, action: "saisir_retour_audience", entite: "audiences", entiteId: a.id,
      details: {
        dossier_id: a.dossier_id,
        resultat: a.resultat, motif_renvoi_id: a.motif_renvoi_id, prochaine_date: a.prochaine_date,
      },
      ip: req.ip,
    });
    res.json({ audience: a, prochaine_inscrite: prochaine });
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// PUT /api/roles-audience/audiences/:id/retour — corrige un retour déjà
// saisi (24/09/2026, demande explicite de l'utilisateur : « modifiable
// dans Audience du dossier et le Rôle d'audience à la fois » en cas
// d'erreur sur la date/le motif). Si la prochaine date change, l'audience
// déjà créée par le renvoi initial (chaînée via audience_prec_id) est
// DÉPLACÉE vers la nouvelle date/semaine par synchroniserProchaineAudience
// ci-dessus — jamais dupliquée.
// body : { resultat?, motif_renvoi_id?, motif_renvoi_precision?, prochaine_date?,
//          observations? } — tous facultatifs (COALESCE, ne touche que ce
// qui est fourni), sauf motif_renvoi_id/precision qui suivent le même
// déclencheur explicite que dans PUT /audiences/:id (un seul geste, une
// clé absente = "ne pas toucher", présente avec valeur vide = "effacer").
const CHAMPS_PROCEDURAUX_RETOUR = [
  "resultat", "resultat_precision", "motif_renvoi_id", "motif_renvoi_precision", "prochaine_date", "prochaine_heure", "observations",
];

router.put("/audiences/:id/retour", requirePermission("audiences.retour.saisir"), async (req, res) => {
  const b = req.body || {};
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existante = await client.query(
      `SELECT ${CHAMPS_PROCEDURAUX_RETOUR.join(", ")}, dossier_id FROM audiences WHERE id = $1`,
      [req.params.id]
    );
    if (!existante.rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Audience introuvable" }); }
    if (!existante.rows[0].resultat) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Aucun retour encore saisi pour cette audience — utilisez d'abord « Saisir le retour »." });
    }
    const toucheMotif = Object.prototype.hasOwnProperty.call(b, "motif_renvoi_id");
    const maj = await client.query(
      `UPDATE audiences SET
         resultat = COALESCE($1::resultat_audience, resultat),
         resultat_precision = COALESCE($9, resultat_precision),
         motif_renvoi_id = CASE WHEN $2::boolean THEN $3::uuid ELSE motif_renvoi_id END,
         motif_renvoi_precision = CASE WHEN $2::boolean THEN $4 ELSE motif_renvoi_precision END,
         prochaine_date = COALESCE($5, prochaine_date),
         prochaine_heure = COALESCE($6, prochaine_heure),
         observations = COALESCE($7, observations)
       WHERE id = $8 RETURNING *`,
      [b.resultat || null, toucheMotif, b.motif_renvoi_id || null, b.motif_renvoi_precision || null,
       b.prochaine_date || null, b.prochaine_heure || null, b.observations || null, req.params.id,
       b.resultat_precision || null]
    );
    const a = maj.rows[0];
    if (a.resultat === "renvoi" && !a.prochaine_date) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "La prochaine date est obligatoire pour un renvoi." });
    }

    let prochaine = null;
    if (b.prochaine_date) {
      // `a.prochaine_heure` (déjà COALESCE ci-dessus) plutôt que `b.prochaine_heure`
      // brut : si seule la date change (heure non refournie), l'audience "suite"
      // garde l'heure déjà connue au lieu de se la voir effacée.
      prochaine = await synchroniserProchaineAudience(client, a, b.prochaine_date, req.user.sub, a.resultat, a.prochaine_heure);
    }
    await client.query("COMMIT");
    const changements = diffChamps(existante.rows[0], a, CHAMPS_PROCEDURAUX_RETOUR);
    if (Object.keys(changements).length) {
      await logAudit({
        utilisateurId: req.user.sub, action: "corriger_retour_audience", entite: "audiences", entiteId: a.id,
        details: { dossier_id: a.dossier_id, changements }, ip: req.ip,
      });
    }
    res.json({ audience: a, prochaine_inscrite: prochaine });
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// POST /api/roles-audience/audiences/:id/decision-document (multipart,
// champ "fichier") — joint le document de la décision (jugement/arrêt/
// ordonnance) à la GED du dossier, catégorie « decision ». 26/09/2026 —
// répond au constat de l'utilisateur (« une décision rendue doit pouvoir
// être consignée et enregistrée quelque part ») : même patron que
// « Courrier -> GED » du 11/09/2026 (courriers.js, POST /:id/document).
router.post("/audiences/:id/decision-document", requirePermission("audiences.retour.saisir"), upload.single("fichier"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Fichier manquant" });
  try {
    const { rows } = await pool.query("SELECT dossier_id FROM audiences WHERE id = $1", [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: "Audience introuvable" });
    const dossierId = rows[0].dossier_id;
    const nom = req.file.originalname;
    const v = await pool.query(
      "SELECT COALESCE(MAX(version), 0) + 1 AS v FROM documents WHERE dossier_id = $1 AND nom = $2",
      [dossierId, nom]
    );
    const dest = `${dossierId}/${Date.now()}_${nom}`.replace(/\s+/g, "_");
    const chemin = await saveObject(req.file.buffer, dest, req.file.mimetype);
    const doc = await pool.query(
      `INSERT INTO documents
         (dossier_id, nom, categorie, version, statut, confidentialite, chemin_storage, type_mime, taille_octets, auteur_id)
       VALUES ($1,$2,'decision',$3,'signe','dossier',$4,$5,$6,$7)
       RETURNING id, nom, type_mime`,
      [dossierId, nom, v.rows[0].v, chemin, req.file.mimetype, req.file.size, req.user.sub]
    );
    await pool.query("UPDATE audiences SET decision_document_id = $1 WHERE id = $2", [doc.rows[0].id, req.params.id]);
    res.status(201).json({ decision_document_id: doc.rows[0].id, nom: doc.rows[0].nom, type_mime: doc.rows[0].type_mime });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// DELETE /api/roles-audience/audiences/:id — retire une ligne du rôle
// (et l'audience sous-jacente) après coup.
// 26/09/2026 — gap signalé par l'utilisateur (« il est possible d'avoir des
// dossiers en doublon dans le rôle d'audience... je n'ai vu nulle part la
// possibilité de supprimer le dossier intrus ») : le bug corrigé le
// 24/09/2026 (un second POST /retour dupliquait l'audience suivante) avait
// pu laisser de vrais doublons en production AVANT le correctif — sans
// aucune route pour les retirer. Clé = l'id de la table `audiences`
// (`audience_id` côté front), pas celui de `role_audience_lignes` : c'est
// le seul identifiant déjà exposé par les 2 écrans qui affichent une ligne
// de rôle (Rôle d'audience et le panneau Audiences de la fiche dossier),
// même choix que PUT /audiences/:id.
// Bloqué (409) si un retour a déjà été saisi (protège l'historique réel —
// utiliser la correction plutôt que la suppression) ou si une suite
// (renvoi/mise en délibéré) a déjà été chaînée depuis cette audience
// (retirer d'abord la suite, sans quoi son `audience_prec_id` empêcherait
// de toute façon la suppression au niveau de la contrainte de clé
// étrangère).
router.delete("/audiences/:id", requirePermission("audiences.ligne.creer"), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existante = await client.query("SELECT * FROM audiences WHERE id = $1", [req.params.id]);
    if (!existante.rows[0]) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Audience introuvable" }); }
    if (existante.rows[0].resultat) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Un retour a déjà été saisi pour cette audience — corrigez-la plutôt que de la supprimer." });
    }
    const suite = await client.query("SELECT id FROM audiences WHERE audience_prec_id = $1", [req.params.id]);
    if (suite.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Une suite (renvoi ou mise en délibéré) a déjà été programmée à partir de cette audience — retirez-la d'abord." });
    }
    await client.query("DELETE FROM role_audience_lignes WHERE audience_id = $1", [req.params.id]);
    await client.query("DELETE FROM audiences WHERE id = $1", [req.params.id]);
    await client.query("COMMIT");
    await logAudit({
      utilisateurId: req.user.sub, action: "supprimer_audience", entite: "audiences", entiteId: req.params.id,
      details: { dossier_id: existante.rows[0].dossier_id, audience: existante.rows[0] }, ip: req.ip,
    });
    res.status(204).end();
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// GET /api/roles-audience/:id/pdf
// 23/09/2026 — remplace l'impression HTML/navigateur (@page landscape,
// suggestion que Safari n'honore pas de façon fiable) par un vrai PDF
// généré côté serveur (voir rolePdf.js), orientation paysage garantie.
// ":id" est l'id de "roles_audience" (celui renvoyé par GET / dans
// "role.id"), pas une date — le front le connaît déjà (role().id).
router.get("/:id/pdf", requirePermission("audiences.consulter"), async (req, res) => {
  try {
    const trouve = await envoyerRolePdf(pool, req.params.id, res);
    if (!trouve) res.status(404).json({ error: "Rôle introuvable" });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: "Erreur serveur" });
  }
});

module.exports = router;
// Aides réutilisées par le parcours « Acte reçu avec audience » (routes/courriers.js, 06/11/2026).
module.exports.helpers = { lundiDeSemaine, trouverOuCreerRole, verifierAudiencierAutorise };
