// JURIA — matrice de permissions configurable par rôle.
//
// Catalogue des actions "métier" pouvant être activées/désactivées par
// rôle depuis l'écran Accès & permissions (réservé Associé + Administrateur
// IT — voir routes/acces.js). Le module Accès & permissions lui-même
// (comptes, rôles, cette matrice) N'EST PAS dans ce catalogue : il reste
// gardé par requireRole() en dur, pour qu'une erreur de manipulation dans
// la matrice ne puisse jamais retirer à tout le monde le moyen de la
// corriger.
//
// Chaque entrée correspond à une ligne du registre des commandes manuelles ;
// les entrées marquées "restreinte: true" sont réservées par défaut à la
// direction/comptabilité (voir schema.sql pour les valeurs de départ
// exactes) — 10 actions de création/décaissement (dès la mise en place de
// la matrice), + 4 actions de simple CONSULTATION ajoutées le 18/08/2026
// (factures/dépenses/rétrocessions/bulletins de paie « des autres ») après
// une demande explicite de « role level security » plus poussée : la
// matrice ne portait jusque-là que sur les actions de création/modification,
// jamais sur le simple fait de voir une liste sensible.
const { pool } = require("./db");

const CATALOGUE = [
  { code: "documents.creer", module: "Dossiers 360", label: "Déposer un document" },
  // Ajout 28/08/2026 : aucune route de suppression n'existait pour un
  // document GED (constat utilisateur « on ne peut pas supprimer de
  // documents »), pas un souci de matrice — même périmètre que
  // clients.kyc_piece.supprimer/biblio.supprimer (ouvert à tous par défaut).
  { code: "documents.supprimer", module: "Dossiers 360", label: "Supprimer un document (GED)" },
  { code: "communications.creer", module: "Dossiers 360", label: "Ajouter une communication" },
  { code: "dossiers.modifier", module: "Dossiers 360", label: "Modifier la fiche du dossier" },
  { code: "dossiers.archiver", module: "Dossiers 360", label: "Archiver un dossier clôturé", restreinte: true },
  { code: "dossiers.supprimer", module: "Dossiers 360", label: "Supprimer un dossier (sans activité enregistrée)", restreinte: true },
  { code: "dossiers.clients_additionnels.gerer", module: "Dossiers 360", label: "Ajouter/retirer un client supplémentaire sur le dossier" },
  { code: "dossiers.instances.gerer", module: "Dossiers 360", label: "Ajouter/modifier une instance (1re instance, appel, cassation…)" },
  { code: "dossiers.parties.gerer", module: "Dossiers 360", label: "Ajouter/rectifier/retirer une partie adverse après la création" },
  { code: "dossiers.intervenants.gerer", module: "Dossiers 360", label: "Ajouter/retirer un intervenant sur le dossier" },

  { code: "conflits.soumettre", module: "Nouveau dossier", label: "Soumettre un contrôle de conflit" },
  { code: "conflits.decision", module: "Nouveau dossier", label: "Décider sur un conflit potentiel", restreinte: true },
  { code: "dossiers.creer", module: "Nouveau dossier", label: "Créer le dossier" },
  { code: "dossiers.pro_bono.declarer", module: "Nouveau dossier", label: "Déclarer un dossier pro bono (réservé aux avocats)", restreinte: true },

  { code: "clients.consulter", module: "Clients & KYC", label: "Consulter le registre clients", restreinte: true },
  { code: "clients.creer", module: "Clients & KYC", label: "Créer un client" },
  { code: "clients.modifier", module: "Clients & KYC", label: "Modifier la fiche client" },
  { code: "clients.supprimer", module: "Clients & KYC", label: "Supprimer un client (sans activité enregistrée)", restreinte: true },
  { code: "clients.kyc_piece.ajouter", module: "Clients & KYC", label: "Ajouter une pièce KYC" },
  { code: "clients.kyc_piece.supprimer", module: "Clients & KYC", label: "Supprimer une pièce KYC" },
  { code: "originaux.creer", module: "Clients & KYC", label: "Enregistrer un original confié" },
  { code: "originaux.restituer", module: "Clients & KYC", label: "Restituer un original" },

  // .consulter (29/08/2026) : contrairement à factures/dépenses/rétrocessions/
  // bulletins (18/08/2026, module réservé à une petite grappe direction dès
  // l'origine), ces 4 modules étaient ouverts à TOUS les rôles sans
  // exception — le besoin ici est l'inverse : fermer le module pour un
  // profil précis (ex. associé-fondateur) sans toucher aux autres. Seedé
  // TRUE pour tous les rôles sauf exception explicite, pas sur une petite
  // grappe — voir schema.sql.
  { code: "echeancier.consulter", module: "Échéances", label: "Consulter l'échéancier", restreinte: true },
  { code: "evenements.creer", module: "Échéances", label: "Ajouter une échéance" },
  { code: "evenements.jobs.declencher", module: "Échéances", label: "Déclencher manuellement le job d'alertes de délais", restreinte: true },

  { code: "audiences.consulter", module: "Rôle d'audience", label: "Consulter le rôle d'audience", restreinte: true },
  { code: "audiences.ligne.creer", module: "Rôle d'audience", label: "Inscrire une audience au rôle" },
  { code: "audiences.role.valider", module: "Rôle d'audience", label: "Valider le rôle de la semaine", restreinte: true },
  { code: "audiences.role.diffuser", module: "Rôle d'audience", label: "Diffuser le rôle", restreinte: true },
  { code: "audiences.retour.saisir", module: "Rôle d'audience", label: "Saisir un retour d'audience" },
  // Diligences (11/09/2026) — table déjà prévue (planning des diligences,
  // promis par le commentaire d'origine de ce module) mais jamais reliée à
  // aucune route ni écran ; comblé en répondant à une question de
  // l'utilisateur sur l'interconnexion des modules. Ouvert par défaut,
  // même périmètre que les 2 actions ci-dessus.
  { code: "audiences.diligence.gerer", module: "Rôle d'audience", label: "Créer/mettre à jour une diligence" },

  { code: "courriers.consulter", module: "Registre du courrier", label: "Consulter le registre du courrier", restreinte: true },
  { code: "courriers.creer", module: "Registre du courrier", label: "Enregistrer un courrier" },
  { code: "courriers.acte_audience.deposer", module: "Registre du courrier", label: "Déposer un acte reçu avec audience (étape 1 du parcours)" },
  { code: "courriers.acte_audience.programmer", module: "Registre du courrier", label: "Programmer l'audience d'un acte reçu (rattacher au dossier, inscrire au rôle)", restreinte: true },
  { code: "courriers.statut.modifier", module: "Registre du courrier", label: "Faire évoluer le statut" },
  { code: "courriers.signer", module: "Registre du courrier", label: "Signer un courrier (apposer le cachet et la signature)", restreinte: true },
  // 15/10/2026 — réflexion "Registre courrier" (Q1) : visa de l'avocat,
  // réservé par défaut aux rôles avocat (vérifié en plus, côté route,
  // être le responsable ou un intervenant du dossier concerné).
  { code: "courriers.viser", module: "Registre du courrier", label: "Viser un courrier (avocat du dossier)", restreinte: true },

  { code: "actes.consulter", module: "Atelier d'actes", label: "Consulter l'atelier d'actes", restreinte: true },
  { code: "actes.generer", module: "Atelier d'actes", label: "Générer un acte" },
  { code: "actes.modeles.gerer", module: "Atelier d'actes", label: "Ajouter/modifier/désactiver un modèle d'acte", restreinte: true },

  { code: "biblio.creer", module: "Bibliothèque", label: "Ajouter une ressource" },
  { code: "biblio.supprimer", module: "Bibliothèque", label: "Supprimer une ressource" },

  { code: "taches.consulter", module: "Plan d'action", label: "Consulter le plan d'action", restreinte: true },
  { code: "taches.creer", module: "Plan d'action", label: "Créer une tâche" },
  { code: "taches.statut.modifier", module: "Plan d'action", label: "Déplacer une tâche" },
  { code: "taches.valider", module: "Plan d'action", label: "Valider une tâche", restreinte: true },

  { code: "honoraires.consulter", module: "Chrono & Facturation", label: "Voir les honoraires (montant convenu, abonnement, total facturé, lettre de mission)", restreinte: true },
  { code: "honoraires.modifier", module: "Chrono & Facturation", label: "Modifier le montant convenu et le montant d'abonnement", restreinte: true },
  { code: "factures.consulter", module: "Chrono & Facturation", label: "Consulter les factures (liste, montants)", restreinte: true },
  { code: "factures.consulter_dossiers", module: "Chrono & Facturation", label: "Consulter les factures d'un dossier (sans les chiffres globaux du cabinet)", restreinte: true },
  { code: "factures.corriger_payeur", module: "Chrono & Facturation", label: "Corriger le payeur d'une facture émise", restreinte: true },
  { code: "factures.restreindre", module: "Chrono & Facturation", label: "Restreindre la diffusion d'une facture (et lever la restriction)", restreinte: true },
  { code: "factures.voir_restreintes", module: "Chrono & Facturation", label: "Voir les factures à diffusion restreinte", restreinte: true },
  { code: "temps.creer", module: "Chrono & Facturation", label: "Saisir du temps passé" },
  { code: "factures.creer", module: "Chrono & Facturation", label: "Émettre une facture" },
  { code: "factures.paiement.ajouter", module: "Chrono & Facturation", label: "Encaisser un paiement" },
  { code: "factures.annuler", module: "Chrono & Facturation", label: "Annuler une facture émise (non réglée)", restreinte: true },
  { code: "factures.corriger_montant", module: "Chrono & Facturation", label: "Corriger le montant HT et les frais d'une facture émise, même réglée", restreinte: true },
  { code: "factures.corriger_tva", module: "Chrono & Facturation", label: "Corriger la TVA d'une facture émise, même réglée", restreinte: true },

  { code: "depenses.consulter", module: "Dépenses & caisse", label: "Consulter les dépenses (liste, montants)", restreinte: true },
  { code: "depenses.creer", module: "Dépenses & caisse", label: "Soumettre une dépense" },
  { code: "depenses.decision", module: "Dépenses & caisse", label: "Valider / rejeter une dépense", restreinte: true },
  { code: "depenses.decaisser", module: "Dépenses & caisse", label: "Décaisser une dépense", restreinte: true },
  { code: "depenses.engager", module: "Dépenses & caisse", label: "Engager une dépense sur la petite caisse (contrôlée ensuite par un associé)", restreinte: true },
  { code: "depenses.petite_caisse.doter", module: "Dépenses & caisse", label: "Doter la petite caisse du mois", restreinte: true },
  { code: "depenses.vignettes.mouvement", module: "Dépenses & caisse", label: "Mouvement de vignettes" },

  { code: "stock.chemises.consulter", module: "Administratif & RH", label: "Consulter le stock de chemises à rabat", restreinte: true },
  { code: "stock.chemises.gerer", module: "Administratif & RH", label: "Gérer le stock de chemises (entrées, ajustements, régularisation, seuils)", restreinte: true },

  { code: "fonds_tiers.consulter", module: "Fonds de tiers (CARPA)", label: "Consulter les fonds de tiers (soldes, mouvements)", restreinte: true },
  { code: "fonds_tiers.enregistrer", module: "Fonds de tiers (CARPA)", label: "Enregistrer une réception de fonds de tiers", restreinte: true },
  { code: "fonds_tiers.reverser", module: "Fonds de tiers (CARPA)", label: "Reverser aux clients, imputer des honoraires, annuler un mouvement", restreinte: true },

  { code: "retrocessions.consulter", module: "Rétrocessions", label: "Consulter les rétrocessions de tous (montants, rémunération)", restreinte: true },
  { code: "retrocessions.creer", module: "Rétrocessions", label: "Enregistrer une rétrocession" },
  { code: "retrocessions.decaisser", module: "Rétrocessions", label: "Décaisser une rétrocession", restreinte: true },

  // Ne gate QUE la vue d'équipe/échéances RH (supervision) — pas congés/
  // présence, qui restent du libre-service même si le module est masqué du
  // menu pour un profil donné (voir cabinet.js).
  { code: "cabinet.consulter", module: "Administratif & RH", label: "Consulter l'équipe et les échéances RH", restreinte: true },
  { code: "cabinet.conge.demander", module: "Administratif & RH", label: "Demander un congé" },
  { code: "cabinet.conge.saisir_pour_autrui", module: "Administratif & RH", label: "Saisir un congé au nom d'une autre personne", restreinte: true },
  { code: "cabinet.conge.decision", module: "Administratif & RH", label: "Valider / rejeter un congé", restreinte: true },
  { code: "cabinet.conge.regler_soldes", module: "Administratif & RH", label: "Régler les compteurs de congés (reports et droits)", restreinte: true },
  { code: "cabinet.conge.notifier", module: "Administratif & RH", label: "Être averti par e-mail des demandes de congé" },
  { code: "cabinet.presence.pointer", module: "Administratif & RH", label: "Pointer (présence)" },
  { code: "cabinet.bulletin.generer", module: "Administratif & RH", label: "Générer un bulletin", restreinte: true },
  { code: "cabinet.bulletins.consulter", module: "Administratif & RH", label: "Consulter les bulletins de paie de tous (au-delà des siens)", restreinte: true },
  // Échéances administratives du cabinet (fiscal/social/ordinal…), pas de
  // dossier — déplacées d'Échéances vers Cabinet le 12/09/2026 (demande
  // explicite de l'utilisateur, confidentialité : Échéances était ouvert à
  // quasiment tout le cabinet, ces obligations relèvent de la direction/
  // comptabilité comme le reste de ce module). Permission de consultation
  // DÉDIÉE plutôt que réutiliser cabinet.consulter : ce dernier exclut
  // volontairement l'associé-fondateur (confidentialité des taux horaires,
  // 29/08/2026) — un motif sans rapport avec les obligations fiscales, qui
  // n'ont pas à hériter de cette exclusion précise.
  { code: "echeances_admin.consulter", module: "Administratif & RH", label: "Consulter les échéances administratives du cabinet", restreinte: true },
  { code: "echeances_admin.gerer", module: "Administratif & RH", label: "Gérer les échéances administratives du cabinet", restreinte: true },

  // Pas de route GET à garder ici (chaque capacité IA est un POST déjà
  // individuellement gardé) — ia.consulter sert uniquement à masquer
  // l'onglet du menu, pas de donnée à protéger par elle-même.
  { code: "ia.consulter", module: "Assistant IA", label: "Consulter l'Assistant IA", restreinte: true },
  { code: "ia.resume", module: "Assistant IA", label: "Résumer" },
  { code: "ia.chronologie", module: "Assistant IA", label: "Reconstituer une chronologie" },
  { code: "ia.extraction_faits", module: "Assistant IA", label: "Extraire des faits" },
  { code: "ia.analyse_contrat", module: "Assistant IA", label: "Analyser un contrat" },
  { code: "ia.traduction", module: "Assistant IA", label: "Traduire" },
  { code: "ia.comparaison", module: "Assistant IA", label: "Comparer deux textes" },

  { code: "messagerie.creer_conversation", module: "Messagerie", label: "Créer une conversation" },
  { code: "messagerie.envoyer_message", module: "Messagerie", label: "Envoyer un message" },
  // Masquer/archiver/supprimer (13/09/2026, demande explicite de
  // l'utilisateur) : purement personnel — n'affecte QUE la vue de son
  // auteur, jamais celle des autres participants, aucune donnée réellement
  // effacée en base (voir schema.sql). Ouvertes à tous sans distinction,
  // volontairement pas de "restreinte" : rien ici n'est destructeur pour
  // qui que ce soit d'autre que soi-même.
  { code: "messagerie.conversation.masquer", module: "Messagerie", label: "Masquer une conversation (soi-même)" },
  { code: "messagerie.conversation.archiver", module: "Messagerie", label: "Archiver une conversation (soi-même)" },
  { code: "messagerie.conversation.supprimer", module: "Messagerie", label: "Supprimer une conversation (soi-même)" },
  { code: "messagerie.message.supprimer", module: "Messagerie", label: "Supprimer un message (soi-même)" },

  // Code inchangé depuis sa création (18/08/2026) pour éviter une migration
  // de renommage ; le périmètre s'est réduit au pro bono depuis l'abandon
  // du seuil classique (150 000 FCFA) le même jour.
  { code: "parametres.honoraires.modifier", module: "Paramètres cabinet", label: "Modifier le seuil de frais pro bono et le quota mensuel", restreinte: true },

  // Ajout 28/08/2026 (facture PDF enrichie) : identité du cabinet (en-tête
  // facture) + comptes bancaires (RIB imprimé sur la facture) n'avaient
  // aucune route d'écriture jusqu'ici — voir schema.sql.
  { code: "parametres.taux_change.modifier", module: "Paramètres cabinet", label: "Saisir un taux de change (dollar, livre)", restreinte: true },
  { code: "parametres.cabinet.modifier", module: "Paramètres cabinet", label: "Modifier l'identité du cabinet et les comptes bancaires", restreinte: true },
];

const CODES_VALIDES = new Set(CATALOGUE.map((a) => a.code));

// Middleware : autorise req.user.role à passer si (role, actionCode) est
// marqué autorise=TRUE dans permissions_role. Refuse par défaut si aucune
// ligne n'existe (jamais d'accès implicite) — voir schema.sql pour le
// remplissage initial qui reproduit le comportement d'avant cette matrice.
// Version "inline" du même contrôle, pour les cas où l'autorisation dépend
// d'une condition dans le body (ex. dossiers.js : seule la déclaration
// pro_bono=true exige la permission, pas la création elle-même) et ne peut
// donc pas être un simple middleware de route.
//
// userId (09/10/2026) : en plus du rôle, vérifie si CET utilisateur précis
// bénéficie d'une délégation d'accès active et ciblée sur cette action
// précise (delegations_acces.action_code) — demande explicite de
// l'utilisateur ("menu déroulant avec les permissions précises, pour
// choisir l'autorisation exacte à déléguer à un profil"). Avant cette
// évolution, une délégation était purement déclarative (texte libre, zéro
// effet sur le contrôle d'accès réel — voir CLAUDE.md/HISTORY.md pour le
// constat fait en l'auditant). Le rôle reste vérifié en premier (chemin le
// plus fréquent, pas de coût d'une 2e requête pour la quasi-totalité des
// appels) ; la délégation n'est consultée qu'en repli, et seulement si un
// userId est fourni (les quelques appelants qui ne passent que (role,
// actionCode) gardent le comportement strictement par rôle).
async function estAutorise(role, actionCode, userId) {
  const { rows } = await pool.query(
    "SELECT autorise FROM permissions_role WHERE role = $1 AND action_code = $2",
    [role, actionCode]
  );
  if (rows[0] && rows[0].autorise) return true;
  if (!userId) return false;
  const { rows: deleg } = await pool.query(
    `SELECT 1 FROM delegations_acces
     WHERE utilisateur_id = $1 AND action_code = $2 AND actif = TRUE
       AND date_debut <= current_date
       AND (portee = 'permanent' OR date_fin IS NULL OR date_fin >= current_date)
     LIMIT 1`,
    [userId, actionCode]
  );
  return deleg.length > 0;
}

function requirePermission(actionCode) {
  return async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Non authentifié" });
    try {
      if (!(await estAutorise(req.user.role, actionCode, req.user.sub))) {
        return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
      }
      next();
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  };
}

// Accès accordé si l'utilisateur détient AU MOINS UNE des actions listées (écrans partagés entre plusieurs métiers).
function requireAnyPermission(actionCodes) {
  return async (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Non authentifié" });
    try {
      for (const code of actionCodes) {
        if (await estAutorise(req.user.role, code, req.user.sub)) return next();
      }
      return res.status(403).json({ error: "Accès refusé (fonctionnalité non autorisée pour ce rôle)" });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  };
}

module.exports = { CATALOGUE, CODES_VALIDES, requirePermission, requireAnyPermission, estAutorise };
