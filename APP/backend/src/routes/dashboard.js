// JURIA — route Cockpit (tableau de bord)
//
// Cockpit interactif (04/09/2026) : après une maquette cliquable (données
// fictives) pour valider le principe, câblage réel — chaque tuile devient
// cliquable côté frontend et va chercher son détail via
// GET /api/dashboard/detail/:type, avec tri en direct côté client (jeux de
// résultats plafonnés à 100-300 lignes, pas besoin d'un tri serveur).
// 3 nouvelles tuiles ajoutées par rapport à la version du 17/08/2026 :
// congés en attente, dossiers dormants, taux de réalisation — les deux
// premières comblent des gaps déjà signalés (« tâches perso »/« rentabilité »
// de la spec d'origine du Cockpit, jamais construits), la troisième est un
// vrai gap trouvé en listant les 17 modules pour cette maquette.
//
// Confidentialité (trouvé le 04/09/2026 en répondant à une question directe
// de l'utilisateur) : les tuiles financières/RH suivent EXACTEMENT les
// mêmes permissions que les écrans dont elles tirent leurs données
// (factures.consulter, cabinet.consulter) — jamais un nouveau concept de
// permission, jamais une exception pour le Cockpit.
const express = require("express");
const { pool } = require("../db");
const { estAutorise } = require("../permissions");
const { etatStock } = require("../stockChemises");
const { etatSuspension } = require("../suspensionEmails");
const { STATUT_FACTURATION_EXPR, SELECT_STATUT_FACTURATION, JOIN_STATUT_FACTURATION } = require("../facturationDiscipline");
const { JOIN_ABONNEMENT_FACTURE, SELECT_ABONNEMENT_BRUT, calculerStatutAbonnement } = require("../abonnements");
const { DOUBLONS_CTE } = require("../doublons");
const router = express.Router();

const NOM_CLIENT = `COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom)`;

// Ordre d'urgence des tâches (07/09/2026, tuiles "Mes tâches"/"Tâches
// urgentes" — gap signalé par l'utilisateur : rien sur le Tableau de bord
// ne reflétait le Plan d'action, alors que la démo HTML de spécification
// d'origine avait un panneau "Mes tâches" jamais construit) : en retard
// d'abord, puis par priorité, puis par échéance la plus proche.
const ORDRE_URGENCE_TACHES = `
  (t.echeance IS NOT NULL AND t.echeance < current_date) DESC,
  CASE t.priorite WHEN 'urgente' THEN 0 WHEN 'haute' THEN 1 WHEN 'normale' THEN 2 ELSE 3 END,
  t.echeance ASC NULLS LAST
`;

// Rentabilité par dossier (07/09/2026, 2e gap trouvé le même jour dans la
// démo HTML de spécification d'origine — panneau "Rentabilité par dossier",
// jamais construit non plus). Marge = facturé HT − dépenses réellement
// décaissées − rétrocessions liées au dossier. ⚠️ Approximation assumée et
// documentée, pas un vrai coût complet : JURIA n'a pas de taux horaire de
// revient distinct du taux de facturation (temps.taux_horaire sert aux
// deux), donc le temps des collaborateurs n'est pas déduit ici — seuls les
// coûts monétaires réels déjà enregistrés (dépenses, rétrocessions) le
// sont. `statut_retro` n'a aucune valeur de refus (attente/a_decaisser/
// decaissee) : toute rétrocession créée est un engagement de coût, comptée
// sans filtre de statut ; les dépenses ne comptent qu'une fois `decaissee`
// (une dépense simplement soumise n'est pas encore un coût réel).
// avecRetro=false (13/11/2026) : les profils qui ne consultent pas les rétrocessions voient la marge SANS la déduction des
// rétrocessions (sinon ils pourraient en déduire le montant à partir de la marge).
const coutsCte = (avecRetro) => `
  WITH couts AS (
    SELECT d.id AS dossier_id, d.numero, d.intitule, d.mode_honoraires::text AS mode_honoraires,
           u.prenom || ' ' || u.nom AS responsable,
           COALESCE((SELECT SUM(f.montant_ht) FROM factures f
                     WHERE f.dossier_id = d.id AND f.statut NOT IN ('brouillon','annulee')), 0) AS facture_ht,
           COALESCE((SELECT SUM(dep.montant) FROM depenses dep
                     WHERE dep.dossier_id = d.id AND dep.statut = 'decaissee'), 0) AS depenses,
           ${avecRetro ? "COALESCE((SELECT SUM(r.montant) FROM retrocessions r WHERE r.dossier_id = d.id), 0)" : "0"} AS retro
    FROM dossiers d
    JOIN utilisateurs u ON u.id = d.responsable_id
  )
`;
const MARGE_DOSSIER_SELECT = `
  dossier_id, numero, intitule, mode_honoraires, responsable, facture_ht,
  (facture_ht - depenses - retro) AS marge_ht,
  ROUND(100.0 * (facture_ht - depenses - retro) / facture_ht) AS marge_pct
`;

// 26/09/2026 — audit doublons, phase 5 (filet de sécurité). Requête
// partagée extraite dans doublons.js le 12/10/2026 (réutilisée aussi par
// jobs/alertesDoublons.js) — voir ce fichier pour le détail des
// catégories couvertes, dont 'Client'/'Dossier' ajoutées ce jour-là.

// GET /api/dashboard  -> indicateurs agrégés (les nombres affichés sur les tuiles)
// 25/10/2026 — « Mes diligences » : les diligences qui me sont attribuées et
// restent à faire, plus celles reportées/annulées par quelqu'un d'autre depuis
// 7 jours (c'est le « on vous a prévenu » côté tableau de bord, en attendant un
// éventuel e-mail). « nouvelle » = confiée par quelqu'un d'autre depuis 3 jours.
const MES_DILIGENCES = `
  SELECT dl.id, dl.objet, dl.type_diligence, dl.dossier_id, d.numero AS dossier_numero,
         dl.date_diligence, dl.heure, dl.statut,
         CASE WHEN dl.cree_par IS DISTINCT FROM dl.membre_id THEN cp.prenom || ' ' || cp.nom END AS confiee_par,
         (dl.cree_par IS DISTINCT FROM dl.membre_id AND dl.cree_le >= now() - interval '3 days') AS nouvelle
  FROM diligences dl
  LEFT JOIN dossiers d ON d.id = dl.dossier_id
  LEFT JOIN utilisateurs cp ON cp.id = dl.cree_par
  WHERE dl.membre_id = $1
    AND (dl.statut = 'a_faire'
         OR (dl.statut IN ('reporte','annule') AND EXISTS (
              SELECT 1 FROM journal_audit ja
              WHERE ja.entite = 'diligences' AND ja.entite_id = dl.id
                AND ja.action = 'modifier_statut_diligence'
                AND ja.utilisateur_id IS DISTINCT FROM $1
                AND ja.horodatage >= now() - interval '7 days')))`;

// 25/10/2026 — « Audiences (7 j) » lisait uniquement `evenements` (type
// audience, saisies à la main) et ignorait les audiences du Rôle d'audience
// (table `audiences`), source de vérité. Les deux sont réunies ici le temps
// que les anciens délais de type « audience » soient résorbés.
const AUDIENCES_7J = `
  SELECT d.id AS dossier_id, d.numero, d.intitule AS titre,
         (a.date_audience + COALESCE(a.heure, TIME '00:00')) AS date_echeance
  FROM audiences a JOIN dossiers d ON d.id = a.dossier_id
  WHERE a.resultat IS NULL
    AND a.date_audience >= current_date AND a.date_audience < current_date + 7
  UNION ALL
  SELECT d.id, d.numero, e.titre, e.date_echeance
  FROM evenements e JOIN dossiers d ON d.id = e.dossier_id
  WHERE e.type = 'audience' AND e.statut = 'a_venir'
    AND e.date_echeance >= now() AND e.date_echeance < now() + interval '7 days'`;

router.get("/", async (req, res) => {
  try {
    const one = async (sql, params = []) => (await pool.query(sql, params)).rows[0];

    const dossiers = await one(
      `SELECT
         count(*) FILTER (WHERE statut IN ('ouvert','en_cours')) AS actifs,
         count(*) FILTER (WHERE urgence = 'haute' AND statut <> 'clos') AS urgents
       FROM dossiers`
    );
    const audiences = await one(`SELECT count(*) AS n FROM (${AUDIENCES_7J}) x`);
    // Impayés : donnée financière (factures), gardée par la même permission
    // que la liste des factures elle-même (factures.consulter) — trouvé et
    // corrigé le 04/09/2026 (contournait silencieusement le verrou posé le
    // 18/08/2026 sur l'écran Facturation). Absente (null) plutôt qu'une
    // erreur 403 sur toute la route — même principe que le menu qui
    // disparaît en silence.
    const voitFactures = await estAutorise(req.user.role, "factures.consulter", req.user.sub);
    const voitCabinet = await estAutorise(req.user.role, "cabinet.consulter", req.user.sub);
    // 24/09/2026 — gap signalé par l'utilisateur (« quelle solution existe-t-il
    // lorsqu'une audience n'a pas eu de retour ») : aucun mécanisme ne
    // repérait jusqu'ici une audience/diligence dont la date est déjà
    // passée sans qu'un résultat ait été saisi (omission). Même permission
    // que le module qui porte ces deux tables (audiences.consulter — Rôle
    // d'audience gère aussi bien les audiences que les diligences).
    const voitAudiencesModule = await estAutorise(req.user.role, "audiences.consulter", req.user.sub);
    // 26/09/2026 — audit doublons, phase 5 (filet de sécurité) : les phases
    // 1-4 préviennent la saisie (garde anti-double-clic + avertissement non
    // bloquant), mais rien ne repère un doublon déjà entré AVANT ces
    // correctifs, ni un doublon créé malgré l'avertissement (l'utilisateur
    // reste toujours libre de continuer). Calculée en direct à chaque
    // chargement (pas de job planifié — comme "Retours en attente"/
    // "Dossiers dormants", toujours à jour, aucune infrastructure
    // supplémentaire). Réservée au même cluster que la gestion des comptes
    // bancaires (direction/admin IT) — la tuile agrège des données de
    // plusieurs modules (dépenses/rétrocessions inclus), pas seulement le
    // module qui la porte.
    const voitDoublons = await estAutorise(req.user.role, "parametres.cabinet.modifier", req.user.sub);
    const impayes = voitFactures
      ? await one(
          `SELECT COALESCE(SUM(montant_ttc),0) AS total
           FROM factures WHERE statut IN ('emise','partielle','impayee')`
        )
      : null;
    const temps = await one(
      `SELECT COALESCE(SUM(duree_minutes),0) / 60.0 AS heures
       FROM temps WHERE date_saisie >= date_trunc('month', current_date)`
    );
    const delais = await pool.query(
      `SELECT * FROM v_delais_a_venir LIMIT 8`
    );
    // Dossiers pro bono sous le seuil de frais de procédure (18/08/2026) —
    // portait à l'origine sur tous les dossiers (seuil classique inclus),
    // rescopé au pro bono uniquement le même jour (seuil classique
    // abandonné). Même calcul que routes/dossiers.js.
    const sousSeuil = await one(
      `SELECT count(*) AS n
       FROM dossiers d
       CROSS JOIN parametres_cabinet p
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(f.montant_ttc_xof), 0) AS cumul_xof
         FROM factures f WHERE f.dossier_id = d.id AND f.statut <> 'annulee'
       ) fh ON true
       WHERE d.statut IN ('ouvert','en_cours') AND d.pro_bono
         AND fh.cumul_xof < p.frais_procedure_pro_bono_min_xof`
    );
    // Congés en attente de décision — RH, même permission que la vue
    // d'équipe (cabinet.consulter, resserrée direction/finance le 29/08/2026).
    const conges = voitCabinet
      ? await one(`SELECT count(*) AS n FROM conges WHERE statut = 'demande'`)
      : null;
    // Retours en attente (audiences + diligences dont la date est déjà
    // passée sans résultat/statut définitif) — combinées dans une seule
    // tuile, pas deux, parce que le risque (omission) et l'e-mail
    // d'escalade quotidien les traitent ensemble.
    let retoursManquantsN = null, retoursManquantsApercu = [];
    if (voitAudiencesModule) {
      const rm = await one(`
        SELECT
          (SELECT count(*) FROM audiences a WHERE a.resultat IS NULL AND a.date_audience < current_date)
          + (SELECT count(*) FROM diligences dl WHERE dl.statut = 'a_faire' AND dl.date_diligence < current_date) AS n
      `);
      retoursManquantsN = Number(rm.n);
      const rma = await pool.query(`
        SELECT 'audience' AS type, a.id, a.dossier_id, d.numero AS dossier_numero,
               a.date_audience AS date, d.intitule AS libelle
        FROM audiences a JOIN dossiers d ON d.id = a.dossier_id
        WHERE a.resultat IS NULL AND a.date_audience < current_date
        UNION ALL
        SELECT 'diligence' AS type, dl.id, dl.dossier_id, d.numero AS dossier_numero,
               dl.date_diligence AS date, COALESCE(dl.objet, dl.type_diligence) AS libelle
        FROM diligences dl LEFT JOIN dossiers d ON d.id = dl.dossier_id
        WHERE dl.statut = 'a_faire' AND dl.date_diligence < current_date
        ORDER BY date ASC LIMIT 2
      `);
      retoursManquantsApercu = rma.rows;
    }
    // Dossiers en attente de réenrôlement (26/09/2026) — un « avant dire
    // droit » (ADD) et assimilés ne donnent aucune date de suite
    // automatique (contrairement à renvoi/délibéré) : il faut réenrôler le
    // dossier auprès du tribunal, démarche externe à JURIA. Signal =
    // l'audience la plus récente du dossier (par date) a ce résultat, et
    // aucune date n'a encore matérialisé de retour. Même permission que
    // "Retours en attente" (le module Rôle d'audience porte les deux).
    let reenrolementN = null, reenrolementApercu = [];
    if (voitAudiencesModule) {
      const derniereAudienceParDossier = `
        SELECT DISTINCT ON (a.dossier_id) a.dossier_id, a.resultat, a.date_audience,
               d.numero AS dossier_numero, d.intitule AS dossier_intitule
        FROM audiences a JOIN dossiers d ON d.id = a.dossier_id
        WHERE d.statut IN ('ouvert','en_cours')
        ORDER BY a.dossier_id, a.date_audience DESC`;
      const re = await one(`
        SELECT count(*) AS n FROM (${derniereAudienceParDossier}) der WHERE der.resultat = 'avant_dire_droit'
      `);
      reenrolementN = Number(re.n);
      const rea = await pool.query(`
        SELECT * FROM (${derniereAudienceParDossier}) der WHERE der.resultat = 'avant_dire_droit'
        ORDER BY der.date_audience ASC LIMIT 2
      `);
      reenrolementApercu = rea.rows;
    }
    // Dépenses engagées sur la petite caisse, à valider après coup (17/10/2026) :
    // visible de ceux qui peuvent valider (depenses.decision — associés).
    let apresCoupN = null, apresCoupApercu = [];
    if (await estAutorise(req.user.role, "depenses.decision", req.user.sub)) {
      const ac = await one(`SELECT count(*) AS n FROM depenses WHERE apres_coup_statut = 'a_valider'`);
      apresCoupN = Number(ac.n);
      const aca = await pool.query(`
        SELECT d.id, d.libelle, d.montant, d.engagee_le, u.prenom || ' ' || u.nom AS engagee_par
        FROM depenses d LEFT JOIN utilisateurs u ON u.id = d.engagee_par
        WHERE d.apres_coup_statut = 'a_valider' ORDER BY d.engagee_le ASC LIMIT 2`);
      apresCoupApercu = aca.rows;
    }
    // Courriers départ (lot 6, 05/11/2026) : mes lettres à signer, mes brouillons, mes numéros réservés sans lettre.
    // Tuile personnelle, pour ceux qui peuvent rédiger ou signer un courrier.
    let courriersDepart = null;
    if ((await estAutorise(req.user.role, "courriers.creer", req.user.sub)) || (await estAutorise(req.user.role, "courriers.signer", req.user.sub))) {
      // Isolée (05/11/2026) : une erreur sur cette seule tuile (ex. migration non appliquée) ne doit jamais empêcher
      // le Tableau de bord de se charger ; la tuile est alors simplement absente et l'erreur reste dans les journaux.
      try {
        courriersDepart = await require("../courrier/redaction").resume(req.user);
      } catch (e) {
        console.error("Tuile Courriers départ indisponible :", e.message);
        courriersDepart = null;
      }
    }
    // Courriers reçus à orienter (17/10/2026) : actes reçus sans dossier, en
    // attente de la décision de l'avocat destinataire. Les associés voient tout ;
    // un destinataire voit les siens (la tuile n'apparaît que s'il y en a).
    let courriersOrienterN = null, courriersOrienterApercu = [];
    {
      const estAssocie = ["associe", "associe_fondateur"].includes(req.user.role);
      const filtre = estAssocie ? "" : "AND c.destinataire_id = $1::uuid";
      const args = estAssocie ? [] : [req.user.sub];
      const cn = await pool.query(`SELECT count(*) AS n FROM courriers c WHERE c.orientation = 'a_orienter' ${filtre}`, args);
      if (estAssocie || Number(cn.rows[0].n) > 0) {
        courriersOrienterN = Number(cn.rows[0].n);
        const ca = await pool.query(
          `SELECT c.id, c.reference, c.type, c.correspondant, c.date_courrier, dest.prenom || ' ' || dest.nom AS destinataire
           FROM courriers c LEFT JOIN utilisateurs dest ON dest.id = c.destinataire_id
           WHERE c.orientation = 'a_orienter' ${filtre} ORDER BY c.date_courrier ASC LIMIT 2`, args);
        courriersOrienterApercu = ca.rows;
      }
    }
    // Actes reçus avec audience dans moins de 7 jours, pas encore traités (06/11/2026, parcours « Acte reçu avec audience »).
    // Associés : tous ; avocat désigné : les siens (la tuile n'apparaît que s'il y en a). Isolée : une erreur ne casse jamais le tableau de bord.
    let actesAudienceN = null, actesAudienceApercu = [], actesSansDateN = 0;
    try {
      const estAssocie = ["associe", "associe_fondateur"].includes(req.user.role);
      const filtre = estAssocie ? "" : "AND c.destinataire_id = $1::uuid";
      const args = estAssocie ? [] : [req.user.sub];
      const cond = `c.acte_audience AND c.audience_programmee_le IS NULL AND c.annule_le IS NULL AND c.orientation IS DISTINCT FROM 'sans_suite' AND c.audience_indiquee IS NOT NULL AND c.audience_indiquee <= current_date + 7 ${filtre}`;
      const condSans = `c.acte_audience AND c.audience_programmee_le IS NULL AND c.annule_le IS NULL AND c.orientation IS DISTINCT FROM 'sans_suite' AND c.audience_indiquee IS NULL ${filtre}`;
      const sn = await pool.query(`SELECT count(*) AS n FROM courriers c WHERE ${condSans}`, args);
      actesSansDateN = Number(sn.rows[0].n);
      const an = await pool.query(`SELECT count(*) AS n FROM courriers c WHERE ${cond}`, args);
      if (estAssocie || Number(an.rows[0].n) > 0 || actesSansDateN > 0) {
        actesAudienceN = Number(an.rows[0].n);
        const aa = await pool.query(
          `SELECT c.id, c.reference, c.correspondant, c.audience_indiquee, c.audience_heure, (c.audience_indiquee - current_date) AS jours_restants
           FROM courriers c WHERE ${cond} ORDER BY c.audience_indiquee ASC LIMIT 2`, args);
        actesAudienceApercu = aa.rows;
      }
    } catch (e) {
      console.error("Tuile Actes avec audience indisponible :", e.message);
      actesAudienceN = null; actesAudienceApercu = []; actesSansDateN = 0;
    }
    // Stock de chemises bas (20/10/2026) : couleurs au niveau du seuil ou en dessous,
    // seulement si le stock est initialisé et que le profil peut le consulter.
    let chemisesBas = null;
    if (await estAutorise(req.user.role, "stock.chemises.consulter", req.user.sub)) {
      const init = await pool.query("SELECT 1 FROM stock_chemises_mouvements WHERE type = 'initial' LIMIT 1");
      if (init.rowCount) {
        const bas = (await etatStock(pool)).filter((s) => s.bas);
        if (bas.length) chemisesBas = bas;
      }
    }
    // Suspension temporaire des e-mails de conflit et de création de dossier (21/10/2026) : rappel visible des associés et de l'admin IT.
    let emailsSuspendusJusqua = null;
    if (["associe", "associe_fondateur", "admin_it"].includes(req.user.role)) {
      emailsSuspendusJusqua = (await etatSuspension()).jusqu_a;
    }
    // Espèces encaissées pas encore déposées en banque (20/10/2026).
    let especesADeposer = null;
    if (await estAutorise(req.user.role, "factures.paiement.ajouter", req.user.sub)) {
      const e = await pool.query(
        "SELECT count(*)::int AS n, COALESCE(sum(montant_xof), 0)::bigint AS montant FROM paiements WHERE depot_statut = 'en_attente'");
      if (e.rows[0].n > 0) especesADeposer = { n: e.rows[0].n, montant: Number(e.rows[0].montant) };
    }
    // Doublons potentiels (26/09/2026) — voir DOUBLONS_CTE ci-dessus.
    let doublonsN = null, doublonsApercu = [];
    if (voitDoublons) {
      const dn = await one(`${DOUBLONS_CTE} SELECT count(*) AS n FROM doublons`);
      doublonsN = Number(dn.n);
      const da = await pool.query(`${DOUBLONS_CTE} SELECT * FROM doublons ORDER BY categorie LIMIT 2`);
      doublonsApercu = da.rows;
    }
    // Dossiers dormants : aucun mouvement (pièce, facture, événement,
    // communication, temps) depuis 30 jours — public, aucune donnée
    // financière ni RH, juste un signal de suivi opérationnel.
    const dormants = await one(
      `SELECT count(*) AS n
       FROM dossiers d
       CROSS JOIN LATERAL (
         SELECT GREATEST(
           d.date_ouverture::timestamptz,
           COALESCE((SELECT MAX(cree_le) FROM documents WHERE dossier_id = d.id), '-infinity'),
           COALESCE((SELECT MAX(cree_le) FROM communications WHERE dossier_id = d.id), '-infinity'),
           COALESCE((SELECT MAX(cree_le) FROM evenements WHERE dossier_id = d.id), '-infinity'),
           COALESCE((SELECT MAX(cree_le) FROM factures WHERE dossier_id = d.id), '-infinity'),
           COALESCE((SELECT MAX(date_saisie)::timestamptz FROM temps WHERE dossier_id = d.id), '-infinity')
         ) AS dernier
       ) act
       WHERE d.statut IN ('ouvert','en_cours')
         AND (current_date - act.dernier::date) >= 30`
    );
    // Discipline de facturation — Bloc B (18/09/2026) : dossiers non pro
    // bono « en attente de facturation »/« toujours pas facturé », voir
    // facturationDiscipline.js pour la définition exacte (30j/60j,
    // exemptions success fee/abonnement). Même permission que le reste des
    // tuiles financières — c'est une donnée de facturation comme les autres.
    const enAttenteFacturation = voitFactures
      ? await one(
          `SELECT count(*) AS n
           FROM dossiers d
           ${JOIN_STATUT_FACTURATION}
           WHERE (${STATUT_FACTURATION_EXPR}) IS NOT NULL`
        )
      : null;
    // Clients contractuels (abonnement) — ancrage par CLIENT (09/10/2026,
    // revu depuis le 05/10/2026, voir abonnements.js/CLAUDE.md). Compte +
    // aperçu (2 pires retards), même permission que le reste des tuiles
    // financières. Statut dérivé en JS (calculerStatutAbonnement), pas en
    // SQL — peu de lignes concernées (un par client sous convention), pas
    // besoin d'un calcul serveur plus élaboré.
    let abonnementsRetardN = null, abonnementsRetardApercu = [];
    if (voitFactures) {
      const { rows: abonnementsRows } = await pool.query(
        `SELECT c.id AS client_id,
                COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client,
                ${SELECT_ABONNEMENT_BRUT}
         FROM clients c
         ${JOIN_ABONNEMENT_FACTURE}
         WHERE c.abonnement_periodicite IS NOT NULL`
      );
      const aujourdHuiIso = new Date().toISOString().slice(0, 10);
      const enRetard = abonnementsRows
        .map((r) => ({ ...r, ...calculerStatutAbonnement(r, aujourdHuiIso) }))
        .filter((r) => r.abonnement_statut === "en_retard")
        .sort((a, b) => (a.abonnement_prochaine_echeance < b.abonnement_prochaine_echeance ? -1 : 1));
      abonnementsRetardN = enRetard.length;
      abonnementsRetardApercu = enRetard.slice(0, 2).map((r) => ({
        client_id: r.client_id, client: r.client,
        prochaine_echeance: r.abonnement_prochaine_echeance,
      }));
    }
    // Taux de réalisation (rentabilité) — heures facturées / heures saisies
    // ce mois, cabinet entier. Dérivé de temps.facture_id (câblé le
    // 25/08/2026) — même permission que les autres données financières.
    // Exclut le temps saisi sur un dossier dont le CLIENT est sous
    // convention-cadre (09/10/2026) : ce temps n'est structurellement
    // jamais rattaché à une facture au niveau du dossier (la facturation
    // se fait au niveau du client, souvent sans dossier_id) — le compter
    // ici ferait baisser artificiellement le taux sans rien y changer de
    // réel, pour tout collaborateur travaillant sur ce type de client.
    const realisation = voitFactures
      ? await one(
          `SELECT ROUND(100.0 * SUM(t.duree_minutes) FILTER (WHERE t.facture_id IS NOT NULL)
                  / NULLIF(SUM(t.duree_minutes), 0)) AS taux
           FROM temps t
           JOIN dossiers d ON d.id = t.dossier_id
           JOIN clients c ON c.id = d.client_id
           WHERE t.date_saisie >= date_trunc('month', current_date)
             AND c.abonnement_periodicite IS NULL`
        )
      : null;

    // 6 indicateurs de performance ajoutés le 04/09/2026 (demande explicite
    // de l'utilisateur, suite au benchmark du 03/09/2026) — tous financiers,
    // tous gardés par factures.consulter comme le reste.
    let caMois = null, tendancePct = null, impayes60 = null, recouvrement = null;
    let poleDominantNom = null, poleDominantPct = null, concentrationPct = null, productiviteMois = null;
    // Résultat du mois (11/09/2026, suite à une question de l'utilisateur
    // sur la convergence recettes/dépenses — aucune vue cabinet entier de
    // ce type n'existait, seulement une marge par dossier). recettesMois
    // réutilise le même "encaissé du mois" déjà calculé pour le taux de
    // recouvrement ci-dessous (rec.encaisse) — pas une 2e requête.
    let recettesMois = null, depensesMois = null, resultatMois = null;
    if (voitFactures) {
      const ca = await one(
        `SELECT
           COALESCE(SUM(montant_ht) FILTER (
             WHERE date_emission >= date_trunc('month', current_date)
               AND date_emission < date_trunc('month', current_date) + interval '1 month'), 0) AS ce_mois,
           COALESCE(SUM(montant_ht) FILTER (
             WHERE date_emission >= date_trunc('month', current_date) - interval '1 month'
               AND date_emission < date_trunc('month', current_date)), 0) AS mois_precedent
         FROM factures WHERE statut NOT IN ('brouillon','annulee')`
      );
      caMois = Number(ca.ce_mois);
      const precedent = Number(ca.mois_precedent);
      tendancePct = precedent > 0 ? Math.round((100 * (caMois - precedent)) / precedent) : null;

      const aging = await one(
        `SELECT COALESCE(SUM(montant_ttc), 0) AS montant
         FROM factures
         WHERE statut IN ('emise','partielle','impayee')
           AND date_echeance IS NOT NULL AND (current_date - date_echeance) > 60`
      );
      impayes60 = Number(aging.montant);

      const rec = await one(
        `SELECT
           COALESCE((SELECT SUM(montant_ttc) FROM factures
             WHERE statut NOT IN ('brouillon','annulee')
               AND date_emission >= date_trunc('month', current_date)
               AND date_emission < date_trunc('month', current_date) + interval '1 month'), 0) AS facture,
           COALESCE((SELECT SUM(montant) FROM paiements
             WHERE date_paiement >= date_trunc('month', current_date)
               AND date_paiement < date_trunc('month', current_date) + interval '1 month'), 0) AS encaisse`
      );
      recouvrement = Number(rec.facture) > 0 ? Math.round((100 * Number(rec.encaisse)) / Number(rec.facture)) : null;
      recettesMois = Number(rec.encaisse);

      // montant (pas montant_xof) : cette dernière colonne, prévue pour le
      // multi-devises, n'est en réalité jamais renseignée par
      // depenses.js (vérifié — aucune route n'écrit dedans), contrairement
      // à factures.montant_ttc_xof qui, lui, l'est. montant est toujours en
      // XOF en pratique pour les dépenses du cabinet.
      const dep = await one(
        `SELECT COALESCE(SUM(montant), 0) AS montant
         FROM depenses
         WHERE statut = 'decaissee'
           AND date_depense >= date_trunc('month', current_date)
           AND date_depense < date_trunc('month', current_date) + interval '1 month'`
      );
      depensesMois = Number(dep.montant);
      resultatMois = recettesMois - depensesMois;

      const parPole = await pool.query(
        `SELECT d.pole::text AS pole, SUM(f.montant_ht) AS ca
         FROM factures f JOIN dossiers d ON d.id = f.dossier_id
         WHERE f.statut NOT IN ('brouillon','annulee')
           AND f.date_emission >= date_trunc('month', current_date)
           AND f.date_emission < date_trunc('month', current_date) + interval '1 month'
         GROUP BY d.pole`
      );
      const totalPole = parPole.rows.reduce((s, r) => s + Number(r.ca), 0);
      if (totalPole > 0) {
        const top = parPole.rows.reduce((a, b) => (Number(a.ca) > Number(b.ca) ? a : b));
        poleDominantNom = top.pole === "conseil" ? "Conseil" : "Contentieux";
        poleDominantPct = Math.round((100 * Number(top.ca)) / totalPole);
      }

      const concentration = await one(
        `WITH parclient AS (
           SELECT client_id, SUM(montant_ht) AS ca
           FROM factures
           WHERE statut NOT IN ('brouillon','annulee') AND date_emission >= current_date - interval '12 months'
           GROUP BY client_id
         )
         SELECT
           COALESCE((SELECT SUM(ca) FROM (SELECT ca FROM parclient ORDER BY ca DESC LIMIT 5) x), 0) AS top5,
           COALESCE((SELECT SUM(ca) FROM parclient), 0) AS total`
      );
      concentrationPct = Number(concentration.total) > 0
        ? Math.round((100 * Number(concentration.top5)) / Number(concentration.total))
        : null;

      const productivite = await one(
        `SELECT COALESCE(SUM(duree_minutes / 60.0 * taux_horaire) FILTER (WHERE facture_id IS NOT NULL), 0) AS valeur
         FROM temps WHERE date_saisie >= date_trunc('month', current_date)`
      );
      productiviteMois = Number(productivite.valeur);
    }

    // Aperçus & tendances (07/09/2026, suite à une maquette de comparaison
    // validée par l'utilisateur — voir HISTORY.md) : 3 tuiles listant du
    // concret actionnable (urgents/audiences/impayés) gagnent un aperçu des
    // 2 premiers éléments directement dans l'agrégat, pour éviter un aller-
    // retour réseau supplémentaire au chargement ; CA du mois gagne un
    // historique 6 mois (sparkline) ; Impayés +60 jours gagne la répartition
    // exacte du même seuil (61-90 j / +90 j — pas les tranches plus jeunes,
    // qui ne font pas partie de cet agrégat).
    // 20/09/2026 (version « resserrée » du Tableau de bord, analyse
    // best-practices vs. mosaïque libre) : 3 de ces aperçus (urgentsApercu,
    // mesTachesApercu, impayesApercu — un par section) deviennent le
    // contenu de tuiles "héros" 2 colonnes × 2 rangées, LIMIT porté de 2 à
    // 5 pour qu'une tuile deux fois plus haute affiche vraiment plus de
    // contenu (pas juste plus d'espace vide). Les 3 autres aperçus
    // (audiencesApercu, tachesUrgentesApercu, nonRentablesApercu) restent à
    // LIMIT 2 — tuiles larges (1 rangée) mais pas héros.
    const urgentsApercu = await pool.query(
      `SELECT d.id AS dossier_id, d.numero, d.intitule, ev.jours_restants
       FROM dossiers d
       LEFT JOIN LATERAL (
         SELECT (e.date_echeance::date - current_date) AS jours_restants
         FROM evenements e WHERE e.dossier_id = d.id AND e.statut = 'a_venir' AND e.date_echeance >= now()
         ORDER BY e.date_echeance LIMIT 1
       ) ev ON true
       WHERE d.urgence = 'haute' AND d.statut <> 'clos'
       ORDER BY ev.jours_restants ASC NULLS LAST LIMIT 5`
    );
    const audiencesApercu = await pool.query(
      `SELECT * FROM (${AUDIENCES_7J}) x ORDER BY date_echeance LIMIT 2`
    );
    let impayesApercu = [];
    let caHistorique = null;
    let impayesTranches = null;
    if (voitFactures) {
      const ia = await pool.query(
        `SELECT c.id AS client_id, ${NOM_CLIENT} AS client, f.montant_ttc
         FROM factures f JOIN clients c ON c.id = COALESCE(f.payeur_client_id, f.client_id)
         WHERE f.statut IN ('emise','partielle','impayee')
         ORDER BY f.montant_ttc DESC LIMIT 5`
      );
      impayesApercu = ia.rows;

      const hist = await pool.query(
        `SELECT to_char(m, 'YYYY-MM') AS mois,
                COALESCE((SELECT SUM(montant_ht) FROM factures f
                          WHERE f.statut NOT IN ('brouillon','annulee')
                            AND date_trunc('month', f.date_emission) = m), 0) AS ca
         FROM generate_series(date_trunc('month', current_date) - interval '5 months',
                               date_trunc('month', current_date), interval '1 month') AS m
         ORDER BY m`
      );
      caHistorique = hist.rows.map((r) => Number(r.ca));

      const tranches = await one(
        `SELECT
           COALESCE(SUM(montant_ttc) FILTER (
             WHERE (current_date - date_echeance) > 60 AND (current_date - date_echeance) <= 90), 0) AS t_61_90,
           COALESCE(SUM(montant_ttc) FILTER (WHERE (current_date - date_echeance) > 90), 0) AS t_plus90
         FROM factures WHERE statut IN ('emise','partielle','impayee') AND date_echeance IS NOT NULL`
      );
      impayesTranches = { j61_90: Number(tranches.t_61_90), jPlus90: Number(tranches.t_plus90) };
    }

    // "Mes tâches" (personnel, toujours visible — ce sont mes propres
    // tâches) et "Tâches urgentes" (cabinet entier, gardée par
    // cabinet.consulter comme le reste des tuiles de charge de travail).
    const mesTaches = await one(
      `SELECT count(*) AS n FROM taches t
       WHERE t.responsable_id = $1 AND t.statut NOT IN ('termine','annule')`,
      [req.user.sub]
    );
    const mesTachesApercu = await pool.query(
      `SELECT t.id, t.titre, t.dossier_id, d.numero AS dossier_numero, t.echeance, t.priorite::text AS priorite
       FROM taches t LEFT JOIN dossiers d ON d.id = t.dossier_id
       WHERE t.responsable_id = $1 AND t.statut NOT IN ('termine','annule')
       ORDER BY ${ORDRE_URGENCE_TACHES} LIMIT 5`,
      [req.user.sub]
    );
    const mesDiligences = await one(`SELECT count(*) AS n FROM (${MES_DILIGENCES}) x`, [req.user.sub]);
    const mesDiligencesApercu = await pool.query(
      `SELECT * FROM (${MES_DILIGENCES}) x ORDER BY (statut = 'a_faire') DESC, date_diligence, heure NULLS LAST LIMIT 5`,
      [req.user.sub]
    );
    let tachesUrgentesN = null, tachesUrgentesApercu = [];
    if (voitCabinet) {
      const tu = await one(
        `SELECT count(*) AS n FROM taches t
         WHERE t.statut NOT IN ('termine','annule')
           AND (t.priorite = 'urgente' OR (t.echeance IS NOT NULL AND t.echeance < current_date))`
      );
      tachesUrgentesN = Number(tu.n);
      const tua = await pool.query(
        `SELECT t.id, t.titre, t.dossier_id, d.numero AS dossier_numero, t.echeance, t.priorite::text AS priorite,
                u.prenom || ' ' || u.nom AS responsable
         FROM taches t
         LEFT JOIN dossiers d ON d.id = t.dossier_id
         LEFT JOIN utilisateurs u ON u.id = t.responsable_id
         WHERE t.statut NOT IN ('termine','annule')
           AND (t.priorite = 'urgente' OR (t.echeance IS NOT NULL AND t.echeance < current_date))
         ORDER BY ${ORDRE_URGENCE_TACHES} LIMIT 2`
      );
      tachesUrgentesApercu = tua.rows;
    }

    // "Tâches que j'ai confiées" (10/10/2026, Bloc B du diagnostic
    // "instruction avocat -> collaborateur" — voir CLAUDE.md) : symétrique
    // de "Mes tâches" côté DONNEUR d'instruction plutôt qu'exécutant —
    // jusqu'ici aucune vue ne permettait à qui a délégué une tâche de
    // vérifier que ça avance sans aller fouiller le Plan d'action filtré à
    // la main. "responsable_id <> moi" exclut les tâches auto-assignées
    // (déjà couvertes par "Mes tâches", redondant sinon). Personnelle
    // comme "Mes tâches" (ce sont MES délégations) : aucune permission
    // dédiée, ouverte à tout le monde.
    const tachesConfiees = await one(
      `SELECT count(*) AS n FROM taches t
       WHERE t.cree_par = $1 AND t.responsable_id IS DISTINCT FROM $1 AND t.statut NOT IN ('termine','annule')`,
      [req.user.sub]
    );
    const tachesConfieesApercu = await pool.query(
      `SELECT t.id, t.titre, t.dossier_id, d.numero AS dossier_numero, t.echeance, t.priorite::text AS priorite,
              u.prenom || ' ' || u.nom AS responsable
       FROM taches t LEFT JOIN dossiers d ON d.id = t.dossier_id LEFT JOIN utilisateurs u ON u.id = t.responsable_id
       WHERE t.cree_par = $1 AND t.responsable_id IS DISTINCT FROM $1 AND t.statut NOT IN ('termine','annule')
       ORDER BY ${ORDRE_URGENCE_TACHES} LIMIT 5`,
      [req.user.sub]
    );

    // "Dossiers non rentables" — même famille que les autres tuiles CA/
    // marge, gardée par factures.consulter. Compte + aperçu des 2 pires
    // marges (dossiers facturés à perte), pas la liste complète (voir le
    // détail au clic pour la vue d'ensemble triable, meilleure comme pire).
    let dossiersNonRentablesN = null, nonRentablesApercu = [];
    const voitRetro = voitFactures && (await estAutorise(req.user.role, "retrocessions.consulter", req.user.sub));
    if (voitFactures) {
      const nr = await one(
        `${coutsCte(voitRetro)}
         SELECT count(*) AS n FROM couts WHERE facture_ht > 0 AND (facture_ht - depenses - retro) < 0`
      );
      dossiersNonRentablesN = Number(nr.n);
      const nra = await pool.query(
        `${coutsCte(voitRetro)}
         SELECT ${MARGE_DOSSIER_SELECT} FROM couts
         WHERE facture_ht > 0 AND (facture_ht - depenses - retro) < 0
         ORDER BY marge_ht ASC LIMIT 2`
      );
      nonRentablesApercu = nra.rows;
    }

    res.json({
      dossiers_actifs: Number(dossiers.actifs),
      dossiers_urgents: Number(dossiers.urgents),
      audiences_semaine: Number(audiences.n),
      impayes_ttc: voitFactures ? Number(impayes.total) : null,
      heures_mois: Number(temps.heures),
      dossiers_sous_seuil_honoraires: Number(sousSeuil.n),
      conges_attente: voitCabinet ? Number(conges.n) : null,
      dossiers_dormants: Number(dormants.n),
      dossiers_en_attente_facturation: voitFactures ? Number(enAttenteFacturation.n) : null,
      abonnements_retard_n: abonnementsRetardN,
      abonnements_retard_apercu: abonnementsRetardApercu,
      taux_realisation: voitFactures && realisation.taux !== null ? Number(realisation.taux) : null,
      ca_mois: caMois,
      ca_tendance_pct: tendancePct,
      impayes_60j_plus: impayes60,
      taux_recouvrement: recouvrement,
      ca_pole_dominant_nom: poleDominantNom,
      ca_pole_dominant_pct: poleDominantPct,
      concentration_top5_pct: concentrationPct,
      productivite_mois: productiviteMois,
      delais_a_venir: delais.rows,
      urgents_apercu: urgentsApercu.rows,
      audiences_apercu: audiencesApercu.rows,
      impayes_apercu: impayesApercu,
      ca_historique: caHistorique,
      impayes_tranches: impayesTranches,
      mes_diligences_n: Number(mesDiligences.n),
      mes_diligences_apercu: mesDiligencesApercu.rows,
      mes_taches_n: Number(mesTaches.n),
      mes_taches_apercu: mesTachesApercu.rows,
      taches_confiees_n: Number(tachesConfiees.n),
      taches_confiees_apercu: tachesConfieesApercu.rows,
      taches_urgentes_n: tachesUrgentesN,
      taches_urgentes_apercu: tachesUrgentesApercu,
      dossiers_non_rentables: dossiersNonRentablesN,
      non_rentables_apercu: nonRentablesApercu,
      retours_manquants_n: retoursManquantsN,
      retours_manquants_apercu: retoursManquantsApercu,
      chemises_stock_bas: chemisesBas,
      emails_suspendus_jusqu_a: emailsSuspendusJusqua,
      especes_a_deposer: especesADeposer,
      courriers_depart: courriersDepart,
      actes_audience_n: actesAudienceN,
      actes_audience_apercu: actesAudienceApercu,
      actes_sans_date_n: actesSansDateN,
      courriers_a_orienter_n: courriersOrienterN,
      courriers_a_orienter_apercu: courriersOrienterApercu,
      depenses_apres_coup_n: apresCoupN,
      depenses_apres_coup_apercu: apresCoupApercu,
      reenrolement_n: reenrolementN,
      reenrolement_apercu: reenrolementApercu,
      doublons_n: doublonsN,
      doublons_apercu: doublonsApercu,
      recettes_mois: recettesMois,
      depenses_mois: depensesMois,
      resultat_mois: resultatMois,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/dashboard/detail/:type -> détail d'une tuile (liste sous-jacente)
// Chaque type gère lui-même sa permission (au lieu d'un requirePermission de
// routeur, différent selon le type) et renvoie un tableau de lignes ; le tri
// et le filtre se font côté client (Angular), le volume est toujours borné.
router.get("/detail/:type", async (req, res) => {
  const { type } = req.params;
  try {
    switch (type) {
      case "actifs": {
        const { rows } = await pool.query(
          `SELECT d.id AS dossier_id, d.numero, d.intitule, ${NOM_CLIENT} AS client, d.pole::text AS pole, d.date_ouverture
           FROM dossiers d JOIN clients c ON c.id = d.client_id
           WHERE d.statut IN ('ouvert','en_cours')
           ORDER BY d.date_ouverture DESC LIMIT 200`
        );
        return res.json(rows);
      }
      case "urgents": {
        const { rows } = await pool.query(
          `SELECT d.id AS dossier_id, d.numero, d.intitule, ${NOM_CLIENT} AS client, u.prenom || ' ' || u.nom AS responsable,
                  ev.date_echeance, ev.jours_restants
           FROM dossiers d
           JOIN clients c ON c.id = d.client_id
           JOIN utilisateurs u ON u.id = d.responsable_id
           LEFT JOIN LATERAL (
             SELECT e.date_echeance, (e.date_echeance::date - current_date) AS jours_restants
             FROM evenements e WHERE e.dossier_id = d.id AND e.statut = 'a_venir' AND e.date_echeance >= now()
             ORDER BY e.date_echeance LIMIT 1
           ) ev ON true
           WHERE d.urgence = 'haute' AND d.statut <> 'clos'
           ORDER BY ev.jours_restants ASC NULLS LAST LIMIT 200`
        );
        return res.json(rows);
      }
      case "audiences": {
        const { rows } = await pool.query(
          `SELECT dossier_id, numero AS dossier, titre, date_echeance FROM (${AUDIENCES_7J}) x
           ORDER BY date_echeance LIMIT 200`
        );
        return res.json(rows);
      }
      case "impayes": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT f.dossier_id, f.client_id, f.numero, ${NOM_CLIENT} AS client, f.montant_ttc, f.date_echeance,
                  CASE WHEN f.date_echeance IS NULL THEN NULL
                       ELSE GREATEST(0, current_date - f.date_echeance) END AS jours_retard
           FROM factures f JOIN clients c ON c.id = COALESCE(f.payeur_client_id, f.client_id)
           WHERE f.statut IN ('emise','partielle','impayee')
           ORDER BY f.montant_ttc DESC LIMIT 200`
        );
        return res.json(rows);
      }
      case "heures": {
        if (!(await estAutorise(req.user.role, "cabinet.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT u.prenom || ' ' || u.nom AS nom, ROUND(SUM(t.duree_minutes) / 60.0, 1) AS heures
           FROM temps t JOIN utilisateurs u ON u.id = t.utilisateur_id
           WHERE t.date_saisie >= date_trunc('month', current_date)
           GROUP BY u.id, u.prenom, u.nom
           ORDER BY heures DESC LIMIT 100`
        );
        return res.json(rows);
      }
      case "probono": {
        const { rows } = await pool.query(
          `SELECT d.id AS dossier_id, d.numero, ${NOM_CLIENT} AS client, u.prenom || ' ' || u.nom AS responsable, fh.cumul_xof AS frais
           FROM dossiers d
           JOIN clients c ON c.id = d.client_id
           JOIN utilisateurs u ON u.id = d.responsable_id
           CROSS JOIN parametres_cabinet p
           LEFT JOIN LATERAL (
             SELECT COALESCE(SUM(f.montant_ttc_xof), 0) AS cumul_xof
             FROM factures f WHERE f.dossier_id = d.id AND f.statut <> 'annulee'
               AND ($1::boolean OR NOT f.diffusion_restreinte)
           ) fh ON true
           WHERE d.statut IN ('ouvert','en_cours') AND d.pro_bono
             AND fh.cumul_xof < p.frais_procedure_pro_bono_min_xof
           ORDER BY fh.cumul_xof ASC LIMIT 200`,
          [await estAutorise(req.user.role, "factures.voir_restreintes", req.user.sub)]
        );
        const voit = await estAutorise(req.user.role, "honoraires.consulter", req.user.sub);
        return res.json(voit ? rows : rows.map((r) => ({ ...r, frais: null })));
      }
      case "conges": {
        if (!(await estAutorise(req.user.role, "cabinet.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        // 01/12/2026 : le type de congé (maladie, maternité…) n'est communiqué qu'à qui décide des congés.
        const voitType = await estAutorise(req.user.role, "cabinet.conge.decision", req.user.sub);
        const { rows } = await pool.query(
          `SELECT u.prenom || ' ' || u.nom AS demandeur,
                  CASE WHEN $1::boolean OR c.utilisateur_id = $2::uuid THEN c.type::text END AS type,
                  c.date_debut, c.date_fin, c.cree_le::date AS soumis
           FROM conges c JOIN utilisateurs u ON u.id = c.utilisateur_id
           WHERE c.statut = 'demande'
           ORDER BY c.date_debut ASC LIMIT 200`,
          [voitType, req.user.sub]
        );
        return res.json(rows);
      }
      case "dormants": {
        const { rows } = await pool.query(
          `SELECT d.id AS dossier_id, d.numero, d.intitule, u.prenom || ' ' || u.nom AS responsable,
                  act.dernier::date AS dernier_mouvement,
                  (current_date - act.dernier::date) AS jours_inactivite
           FROM dossiers d
           JOIN utilisateurs u ON u.id = d.responsable_id
           CROSS JOIN LATERAL (
             SELECT GREATEST(
               d.date_ouverture::timestamptz,
               COALESCE((SELECT MAX(cree_le) FROM documents WHERE dossier_id = d.id), '-infinity'),
               COALESCE((SELECT MAX(cree_le) FROM communications WHERE dossier_id = d.id), '-infinity'),
               COALESCE((SELECT MAX(cree_le) FROM evenements WHERE dossier_id = d.id), '-infinity'),
               COALESCE((SELECT MAX(cree_le) FROM factures WHERE dossier_id = d.id), '-infinity'),
               COALESCE((SELECT MAX(date_saisie)::timestamptz FROM temps WHERE dossier_id = d.id), '-infinity')
             ) AS dernier
           ) act
           WHERE d.statut IN ('ouvert','en_cours') AND (current_date - act.dernier::date) >= 30
           ORDER BY jours_inactivite DESC LIMIT 200`
        );
        return res.json(rows);
      }
      case "en_attente_facturation": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT d.id AS dossier_id, d.numero, d.intitule, u.prenom || ' ' || u.nom AS responsable,
                  d.date_ouverture, (current_date - d.date_ouverture) AS jours,
                  ${SELECT_STATUT_FACTURATION}
           FROM dossiers d
           JOIN utilisateurs u ON u.id = d.responsable_id
           ${JOIN_STATUT_FACTURATION}
           WHERE (${STATUT_FACTURATION_EXPR}) IS NOT NULL
           ORDER BY d.date_ouverture ASC LIMIT 200`
        );
        return res.json(rows);
      }
      // Clients contractuels (abonnement) en retard de facturation —
      // ancrage par CLIENT (09/10/2026, revu depuis le 05/10/2026) — même
      // donnée que la tuile, triable, pas de LIMIT 2.
      case "abonnements_retard": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT c.id AS client_id,
                  COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client,
                  ${SELECT_ABONNEMENT_BRUT}
           FROM clients c
           ${JOIN_ABONNEMENT_FACTURE}
           WHERE c.abonnement_periodicite IS NOT NULL`
        );
        const aujourdHui = new Date().toISOString().slice(0, 10);
        const enRetard = rows
          .map((r) => ({ ...r, ...calculerStatutAbonnement(r, aujourdHui) }))
          .filter((r) => r.abonnement_statut === "en_retard")
          .map((r) => ({
            client_id: r.client_id, client: r.client,
            periodicite: r.abonnement_periodicite, prochaine_echeance: r.abonnement_prochaine_echeance,
            jours_retard: Math.round((new Date(aujourdHui) - new Date(r.abonnement_prochaine_echeance)) / 86400000),
          }));
        return res.json(enRetard);
      }
      case "realisation": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT u.prenom || ' ' || u.nom AS nom,
                  ROUND(SUM(t.duree_minutes) / 60.0, 1) AS heures_saisies,
                  ROUND(SUM(t.duree_minutes) FILTER (WHERE t.facture_id IS NOT NULL) / 60.0, 1) AS heures_facturees,
                  ROUND(100.0 * SUM(t.duree_minutes) FILTER (WHERE t.facture_id IS NOT NULL)
                        / NULLIF(SUM(t.duree_minutes), 0)) AS taux
           FROM temps t JOIN utilisateurs u ON u.id = t.utilisateur_id
           WHERE t.date_saisie >= date_trunc('month', current_date)
           GROUP BY u.id, u.prenom, u.nom
           ORDER BY taux DESC NULLS LAST LIMIT 100`
        );
        return res.json(rows);
      }
      case "ca_mois": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT f.dossier_id, f.client_id, f.numero, ${NOM_CLIENT} AS client, f.montant_ht, f.date_emission
           FROM factures f JOIN clients c ON c.id = f.client_id
           WHERE f.statut NOT IN ('brouillon','annulee')
             AND f.date_emission >= date_trunc('month', current_date)
             AND f.date_emission < date_trunc('month', current_date) + interval '1 month'
           ORDER BY f.montant_ht DESC LIMIT 200`
        );
        return res.json(rows);
      }
      case "impayes_aging": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `WITH classees AS (
             SELECT
               CASE
                 WHEN date_echeance IS NULL OR current_date - date_echeance < 0 THEN 'Non échu'
                 WHEN current_date - date_echeance <= 30 THEN '0-30 jours'
                 WHEN current_date - date_echeance <= 60 THEN '31-60 jours'
                 WHEN current_date - date_echeance <= 90 THEN '61-90 jours'
                 ELSE '+90 jours'
               END AS tranche,
               CASE
                 WHEN date_echeance IS NULL OR current_date - date_echeance < 0 THEN 0
                 WHEN current_date - date_echeance <= 30 THEN 1
                 WHEN current_date - date_echeance <= 60 THEN 2
                 WHEN current_date - date_echeance <= 90 THEN 3
                 ELSE 4
               END AS rang,
               montant_ttc
             FROM factures WHERE statut IN ('emise','partielle','impayee')
           )
           SELECT tranche, count(*) AS nb_factures, COALESCE(SUM(montant_ttc), 0) AS montant
           FROM classees GROUP BY tranche, rang ORDER BY rang`
        );
        return res.json(rows);
      }
      case "recouvrement": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `WITH fact AS (
             SELECT client_id, SUM(montant_ttc) AS facture
             FROM factures
             WHERE statut NOT IN ('brouillon','annulee')
               AND date_emission >= date_trunc('month', current_date)
               AND date_emission < date_trunc('month', current_date) + interval '1 month'
             GROUP BY client_id
           ), enc AS (
             SELECT f.client_id, SUM(p.montant) AS encaisse
             FROM paiements p JOIN factures f ON f.id = p.facture_id
             WHERE p.date_paiement >= date_trunc('month', current_date)
               AND p.date_paiement < date_trunc('month', current_date) + interval '1 month'
             GROUP BY f.client_id
           )
           SELECT c.id AS client_id, ${NOM_CLIENT} AS client, COALESCE(fact.facture, 0) AS facture, COALESCE(enc.encaisse, 0) AS encaisse,
                  COALESCE(fact.facture, 0) - COALESCE(enc.encaisse, 0) AS ecart
           FROM clients c
           LEFT JOIN fact ON fact.client_id = c.id
           LEFT JOIN enc ON enc.client_id = c.id
           WHERE fact.client_id IS NOT NULL OR enc.client_id IS NOT NULL
           ORDER BY facture DESC LIMIT 200`
        );
        return res.json(rows);
      }
      case "ca_pole": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT (CASE d.pole WHEN 'conseil' THEN 'Conseil' ELSE 'Contentieux' END) AS pole,
                  SUM(f.montant_ht) AS ca,
                  ROUND(100.0 * SUM(f.montant_ht) / SUM(SUM(f.montant_ht)) OVER())::int AS pct
           FROM factures f JOIN dossiers d ON d.id = f.dossier_id
           WHERE f.statut NOT IN ('brouillon','annulee')
             AND f.date_emission >= date_trunc('month', current_date)
             AND f.date_emission < date_trunc('month', current_date) + interval '1 month'
           GROUP BY d.pole ORDER BY ca DESC`
        );
        return res.json(rows);
      }
      case "top_clients": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT c.id AS client_id, ${NOM_CLIENT} AS client, SUM(f.montant_ht) AS ca
           FROM factures f JOIN clients c ON c.id = f.client_id
           WHERE f.statut NOT IN ('brouillon','annulee') AND f.date_emission >= current_date - interval '12 months'
           GROUP BY c.id ORDER BY ca DESC LIMIT 20`
        );
        return res.json(rows);
      }
      case "productivite": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT u.prenom || ' ' || u.nom AS nom,
                  ROUND(SUM(t.duree_minutes) FILTER (WHERE t.facture_id IS NOT NULL) / 60.0, 1) AS heures_facturees,
                  COALESCE(SUM(t.duree_minutes / 60.0 * t.taux_horaire) FILTER (WHERE t.facture_id IS NOT NULL), 0) AS valeur
           FROM temps t JOIN utilisateurs u ON u.id = t.utilisateur_id
           WHERE t.date_saisie >= date_trunc('month', current_date)
           GROUP BY u.id, u.prenom, u.nom
           HAVING SUM(t.duree_minutes) FILTER (WHERE t.facture_id IS NOT NULL) > 0
           ORDER BY valeur DESC LIMIT 100`
        );
        return res.json(rows);
      }
      case "mes_diligences": {
        const { rows } = await pool.query(
          `SELECT * FROM (${MES_DILIGENCES}) x ORDER BY (statut = 'a_faire') DESC, date_diligence, heure NULLS LAST LIMIT 200`,
          [req.user.sub]
        );
        return res.json(rows);
      }
      case "mes_taches": {
        const { rows } = await pool.query(
          `SELECT t.id, t.titre, t.dossier_id, d.numero AS dossier_numero, t.echeance, t.priorite::text AS priorite, t.statut::text AS statut
           FROM taches t LEFT JOIN dossiers d ON d.id = t.dossier_id
           WHERE t.responsable_id = $1 AND t.statut NOT IN ('termine','annule')
           ORDER BY ${ORDRE_URGENCE_TACHES} LIMIT 200`,
          [req.user.sub]
        );
        return res.json(rows);
      }
      case "taches_confiees": {
        const { rows } = await pool.query(
          `SELECT t.id, t.titre, t.dossier_id, d.numero AS dossier_numero, t.echeance, t.priorite::text AS priorite,
                  t.statut::text AS statut, u.prenom || ' ' || u.nom AS responsable
           FROM taches t LEFT JOIN dossiers d ON d.id = t.dossier_id LEFT JOIN utilisateurs u ON u.id = t.responsable_id
           WHERE t.cree_par = $1 AND t.responsable_id IS DISTINCT FROM $1 AND t.statut NOT IN ('termine','annule')
           ORDER BY ${ORDRE_URGENCE_TACHES} LIMIT 200`,
          [req.user.sub]
        );
        return res.json(rows);
      }
      case "taches_urgentes": {
        if (!(await estAutorise(req.user.role, "cabinet.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(
          `SELECT t.id, t.titre, t.dossier_id, d.numero AS dossier_numero, t.echeance, t.priorite::text AS priorite,
                  u.prenom || ' ' || u.nom AS responsable
           FROM taches t
           LEFT JOIN dossiers d ON d.id = t.dossier_id
           LEFT JOIN utilisateurs u ON u.id = t.responsable_id
           WHERE t.statut NOT IN ('termine','annule')
             AND (t.priorite = 'urgente' OR (t.echeance IS NOT NULL AND t.echeance < current_date))
           ORDER BY ${ORDRE_URGENCE_TACHES} LIMIT 200`
        );
        return res.json(rows);
      }
      // 24/09/2026 — "Retours en attente" : audiences + diligences dont la
      // date est déjà passée sans résultat/statut définitif (voir la note
      // sur la tuile agrégée plus haut dans ce fichier).
      case "retours_manquants": {
        if (!(await estAutorise(req.user.role, "audiences.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(`
          SELECT 'audience' AS type, a.id, a.dossier_id, d.numero AS dossier_numero, d.intitule AS dossier_intitule,
                 a.date_audience AS date, a.juridiction AS detail, (current_date - a.date_audience) AS jours_retard
          FROM audiences a JOIN dossiers d ON d.id = a.dossier_id
          WHERE a.resultat IS NULL AND a.date_audience < current_date
          UNION ALL
          SELECT 'diligence' AS type, dl.id, dl.dossier_id, d.numero AS dossier_numero, d.intitule AS dossier_intitule,
                 dl.date_diligence AS date, COALESCE(dl.lieu, dl.type_diligence) AS detail,
                 (current_date - dl.date_diligence) AS jours_retard
          FROM diligences dl LEFT JOIN dossiers d ON d.id = dl.dossier_id
          WHERE dl.statut = 'a_faire' AND dl.date_diligence < current_date
          ORDER BY date ASC LIMIT 300
        `);
        return res.json(rows);
      }
      // 26/09/2026 — "Dossiers en attente de réenrôlement" (voir la note sur
      // la tuile agrégée plus haut dans ce fichier).
      case "reenrolement": {
        if (!(await estAutorise(req.user.role, "audiences.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(`
          SELECT * FROM (
            SELECT DISTINCT ON (a.dossier_id) a.dossier_id, a.resultat, a.date_audience,
                   d.numero AS dossier_numero, d.intitule AS dossier_intitule,
                   (current_date - a.date_audience) AS jours_attente
            FROM audiences a JOIN dossiers d ON d.id = a.dossier_id
            WHERE d.statut IN ('ouvert','en_cours')
            ORDER BY a.dossier_id, a.date_audience DESC
          ) der WHERE der.resultat = 'avant_dire_droit'
          ORDER BY der.date_audience ASC LIMIT 200
        `);
        return res.json(rows);
      }
      // 06/11/2026 — actes reçus avec audience dans moins de 7 jours, à traiter.
      case "actes_audience": {
        const estAssocie = ["associe", "associe_fondateur"].includes(req.user.role);
        const { rows } = await pool.query(`
          SELECT c.id, c.reference, c.correspondant, c.type_precision AS nature, c.date_signification, c.audience_indiquee, c.audience_heure,
                 (c.audience_indiquee - current_date) AS jours_restants, dest.prenom || ' ' || dest.nom AS destinataire
          FROM courriers c LEFT JOIN utilisateurs dest ON dest.id = c.destinataire_id
          WHERE c.acte_audience AND c.audience_programmee_le IS NULL AND c.annule_le IS NULL AND c.orientation IS DISTINCT FROM 'sans_suite'
            AND (c.audience_indiquee IS NULL OR c.audience_indiquee <= current_date + 7) ${estAssocie ? "" : "AND c.destinataire_id = $1::uuid"}
          ORDER BY c.audience_indiquee ASC NULLS LAST LIMIT 200`, estAssocie ? [] : [req.user.sub]);
        return res.json(rows);
      }
      // 17/10/2026 — courriers reçus sans dossier, à orienter par l'avocat destinataire.
      case "courriers_a_orienter": {
        const estAssocie = ["associe", "associe_fondateur"].includes(req.user.role);
        const { rows } = await pool.query(`
          SELECT c.id, c.reference, c.type, c.correspondant, c.objet, c.date_courrier,
                 dest.prenom || ' ' || dest.nom AS destinataire, (current_date - c.date_courrier) AS jours_attente
          FROM courriers c LEFT JOIN utilisateurs dest ON dest.id = c.destinataire_id
          WHERE c.orientation = 'a_orienter' ${estAssocie ? "" : "AND c.destinataire_id = $1::uuid"}
          ORDER BY c.date_courrier ASC LIMIT 200`, estAssocie ? [] : [req.user.sub]);
        return res.json(rows);
      }
      // 17/10/2026 — dépenses engagées sur la petite caisse, à valider après coup.
      case "depenses_apres_coup": {
        if (!(await estAutorise(req.user.role, "depenses.decision", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(`
          SELECT d.id, d.libelle, d.montant, d.mode_paiement, d.engagee_le,
                 u.prenom || ' ' || u.nom AS engagee_par,
                 (current_date - d.engagee_le::date) AS jours_attente
          FROM depenses d LEFT JOIN utilisateurs u ON u.id = d.engagee_par
          WHERE d.apres_coup_statut = 'a_valider' ORDER BY d.engagee_le ASC LIMIT 200
        `);
        return res.json(rows);
      }
      // 26/09/2026 — "Doublons potentiels" (voir DOUBLONS_CTE plus haut).
      case "doublons": {
        if (!(await estAutorise(req.user.role, "parametres.cabinet.modifier", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        const { rows } = await pool.query(`${DOUBLONS_CTE} SELECT * FROM doublons ORDER BY categorie LIMIT 200`);
        return res.json(rows);
      }
      case "non_rentables": {
        if (!(await estAutorise(req.user.role, "factures.consulter", req.user.sub))) {
          return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
        }
        // Vue complète des dossiers facturés (meilleure comme pire marge),
        // pas seulement les non rentables — l'aperçu de la tuile se limite
        // aux pires, mais "voir le détail" doit permettre le classement
        // inverse (`Marge (décroissante)`) sans changer de tuile.
        const voitRetro = await estAutorise(req.user.role, "retrocessions.consulter", req.user.sub);
        const { rows } = await pool.query(
          `${coutsCte(voitRetro)}
           SELECT ${MARGE_DOSSIER_SELECT} FROM couts WHERE facture_ht > 0
           ORDER BY marge_ht ASC LIMIT 200`
        );
        return res.json(rows);
      }
      default:
        return res.status(400).json({ error: "Type de détail inconnu" });
    }
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

module.exports = router;
