// JURIA — Discipline de facturation, Bloc C : escalade par courriel
// (18/09/2026, voir CLAUDE.md/HISTORY.md pour la synthèse de conception
// complète). Deux alertes indépendantes, même patron idempotent que
// jobs/alertesHonoraires.js (18/08/2026) — colonnes booléennes par
// palier, jamais redéclenchées une fois marquées :
//
//  - Impayé : facture émise, non soldée, au-delà de 60 puis 90 jours
//    après son échéance — mêmes bornes déjà utilisées par la tuile
//    "Ancienneté des impayés" du Tableau de bord (dashboard.js).
//  - Jamais facturé ("en attente de facturation") : dossier non pro bono
//    sans aucune facture au-delà de 30 puis 60 jours — réutilise
//    STATUT_FACTURATION_EXPR de facturationDiscipline.js, la même donnée
//    qui pilote le marquage visuel du Bloc B (Rôle d'audience, liste,
//    Tableau de bord) : un seul calcul, jamais deux définitions qui
//    pourraient diverger.
//
// Destinataires — IDENTIQUES pour les deux alertes. Règle d'origine
// (18/09/2026) : tout avocat à l'exclusion de l'associé-fondateur et de
// l'Of Counsel (associé, avocat stagiaire, collaborateur), plus
// Administrateur général et Comptable. **Révisée le 12/10/2026** (registre
// des notifications, colonne Observations) : resserrée aux associés
// uniquement (fondateur désormais inclus) + Administrateur général +
// Comptable — avocat stagiaire, collaborateur, Of Counsel et assistante
// retirés. Diffusion toujours large (visibilité collective plutôt que
// prévenir le seul responsable du dossier), mais limitée au cercle
// direction/comptabilité.
//
// Non fait ici, volontairement (déjà signalé comme angle mort dans la
// note de conception, pas encore tranché) : un e-mail récapitulatif
// groupé par destinataire plutôt qu'un e-mail par dossier/facture — cette
// version envoie un e-mail par événement, comme alertesHonoraires.js.
const { envoyerEmail } = require("../mailer");
const notif = require("../notifications");
const { STATUT_FACTURATION_EXPR, JOIN_STATUT_FACTURATION } = require("../facturationDiscipline");

const ROLES_DESTINATAIRES = ["associe", "associe_fondateur", "admin_general", "comptable"];

async function destinataires(pool) {
  const { rows } = await pool.query(
    "SELECT id, email, prenom FROM utilisateurs WHERE actif AND role = ANY($1::role_utilisateur[])",
    [ROLES_DESTINATAIRES]
  );
  return rows;
}

function lienDossier(dossierId) {
  const base = process.env.FRONTEND_URL || "https://juria-web-552099340909.europe-west1.run.app";
  return `${base}/dossiers/${dossierId}`;
}

// ---------------------------------------------------------------------
// Impayé — facture émise non soldée au-delà de 60 puis 90 jours après
// son échéance (bornes identiques à la tuile "Ancienneté des impayés").
// ---------------------------------------------------------------------
async function executerAlerteImpaye(pool, dests, emailsActifs) {
  const { rows: factures } = await pool.query(`
    SELECT f.id, f.numero, f.dossier_id, f.montant_ttc, f.date_echeance,
           (current_date - f.date_echeance) AS jours_retard,
           f.alerte_impaye_j60, f.alerte_impaye_j90,
           COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client
    FROM factures f JOIN clients c ON c.id = COALESCE(f.payeur_client_id, f.client_id)
    WHERE f.statut IN ('emise','partielle','impayee') AND f.date_echeance IS NOT NULL
      AND (current_date - f.date_echeance) > 60
  `);

  let notifies = 0, nouveaux = 0;
  for (const f of factures) {
    const jours = Number(f.jours_retard);
    let palier = null;
    if (jours > 90 && !f.alerte_impaye_j90) palier = "j90";
    else if (jours > 60 && !f.alerte_impaye_j60) palier = "j60";
    if (!palier) continue;

    nouveaux++;
    const colonnes = palier === "j90" ? ["alerte_impaye_j60", "alerte_impaye_j90"] : ["alerte_impaye_j60"];
    await pool.query(`UPDATE factures SET ${colonnes.map((c) => `${c} = TRUE`).join(", ")} WHERE id = $1`, [f.id]);

    const seuil = palier === "j90" ? "90 jours" : "60 jours";
    // Centre de notifications (lot 3) : la cloche regroupe (« N éléments de facturation à suivre ») ; quand l'interrupteur des
    // e-mails de notification est allumé, le récapitulatif du lundi remplace les e-mails par facture.
    // Revue du 12/11/2026 : plus d'e-mail par facture ni par dossier (même interrupteur éteint) ; la cloche porte deux lignes
    // regroupées (voir majFacturationCloche) et le récapitulatif du lundi est le seul canal e-mail.
    for (const d of []) {
      const resultat = await envoyerEmail({
        to: d.email,
        subject: `Facture impayée depuis plus de ${seuil} — ${f.numero}`,
        html: `<p>Bonjour ${d.prenom},</p>
               <p>La facture <strong>${f.numero}</strong> (${f.client}, ${Number(f.montant_ttc).toLocaleString("fr-FR")} FCFA)
               n'est toujours pas réglée, plus de <strong>${seuil}</strong> après son échéance.</p>
               <p><a href="${lienDossier(f.dossier_id)}">Voir le dossier sur JURIA</a></p>`,
      });
      if (resultat.envoye) notifies++;
    }
  }
  return { factures_concernees: factures.length, mails_envoyes: notifies, nouveaux };
}

// ---------------------------------------------------------------------
// Jamais facturé ("en attente de facturation") — dossier non pro bono
// sans aucune facture au-delà de 30 puis 60 jours.
// ---------------------------------------------------------------------
async function executerAlerteEnAttenteFacturation(pool, dests, emailsActifs) {
  const { rows: dossiers } = await pool.query(`
    SELECT d.id, d.numero, d.intitule, d.alerte_facturation_j30, d.alerte_facturation_j60,
           (${STATUT_FACTURATION_EXPR}) AS statut_facturation
    FROM dossiers d
    ${JOIN_STATUT_FACTURATION}
    WHERE (${STATUT_FACTURATION_EXPR}) IS NOT NULL
  `);

  let notifies = 0, nouveaux = 0;
  for (const d of dossiers) {
    let palier = null;
    if (d.statut_facturation === "toujours_pas" && !d.alerte_facturation_j60) palier = "j60";
    else if (d.statut_facturation === "en_attente" && !d.alerte_facturation_j30) palier = "j30";
    if (!palier) continue;

    nouveaux++;
    const colonnes = palier === "j60" ? ["alerte_facturation_j30", "alerte_facturation_j60"] : ["alerte_facturation_j30"];
    await pool.query(`UPDATE dossiers SET ${colonnes.map((c) => `${c} = TRUE`).join(", ")} WHERE id = $1`, [d.id]);

    const libelle = palier === "j60" ? "Toujours pas facturé" : "En attente de facturation";
    for (const dest of []) {
      const resultat = await envoyerEmail({
        to: dest.email,
        subject: `${libelle} — ${d.numero}`,
        html: `<p>Bonjour ${dest.prenom},</p>
               <p>Le dossier <strong>${d.numero} — ${d.intitule}</strong> n'a toujours aucune facture émise
               (statut : <strong>${libelle.toLowerCase()}</strong>).</p>
               <p><a href="${lienDossier(d.id)}">Voir le dossier sur JURIA</a></p>`,
      });
      if (resultat.envoye) notifies++;
    }
  }
  return { dossiers_concernes: dossiers.length, mails_envoyes: notifies, nouveaux };
}

// Cloche (revue du 12/11/2026) : DEUX lignes regroupées, impayés et dossiers à facturer, avec montant et gravité dans le texte.
// Chaque ligne est remise en tête seulement quand un nouveau palier est franchi ; sinon elle est mise à jour sans bruit.
async function majFacturationCloche(pool, dests, nouveauxImpayes, nouveauxDossiers) {
  const ids = dests.map((x) => x.id);
  const { rows: [imp] } = await pool.query(
    `SELECT count(*)::int AS n, COALESCE(sum(montant_ttc), 0)::numeric AS montant,
            count(*) FILTER (WHERE (current_date - date_echeance) > 90)::int AS j90
       FROM factures WHERE statut IN ('emise','partielle','impayee') AND date_echeance IS NOT NULL AND (current_date - date_echeance) > 60`);
  const { rows: [dos] } = await pool.query(
    `SELECT count(*) FILTER (WHERE s IS NOT NULL)::int AS n, count(*) FILTER (WHERE s = 'toujours_pas')::int AS toujours_pas
       FROM (SELECT (${STATUT_FACTURATION_EXPR}) AS s FROM dossiers d ${JOIN_STATUT_FACTURATION}) x`);
  const lignes = [
    { type: "facturation_impayes", cle: "facturation_impayes", n: imp.n, charge: { n: imp.n, montant: Number(imp.montant), j90: imp.j90 }, nouveau: nouveauxImpayes },
    { type: "facturation_a_facturer", cle: "facturation_a_facturer", n: dos.n, charge: { n: dos.n, toujours_pas: dos.toujours_pas }, nouveau: nouveauxDossiers },
  ];
  for (const l of lignes) {
    if (!l.n) { await notif.fermerParCle(l.cle, ids); continue; }
    const base = { type: l.type, destinataires: ids, cle: l.cle, charge: l.charge, aTraiter: true };
    if (l.nouveau) await notif.notifier({ ...base, mode: "remplacer" });
    else {
      const maj = await notif.notifier({ ...base, mode: "maj" });
      if (!maj.length) await notif.notifier({ ...base, mode: "remplacer" });
    }
  }
}

async function executerJobAlertesFacturationDiscipline(pool) {
  const dests = await destinataires(pool);
  const emailsActifs = await notif.emailsActifs(pool);
  const impaye = await executerAlerteImpaye(pool, dests, emailsActifs);
  const enAttenteFacturation = await executerAlerteEnAttenteFacturation(pool, dests, emailsActifs);
  await majFacturationCloche(pool, dests, impaye.nouveaux > 0, enAttenteFacturation.nouveaux > 0);
  return { destinataires: dests.length, impaye, en_attente_facturation: enAttenteFacturation };
}

module.exports = { executerJobAlertesFacturationDiscipline };
