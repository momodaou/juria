# JURIA — Contexte du projet

> **Ce fichier est volontairement court (limite de 150 000 caractères).** Le détail chronologique de tout ce qui a été construit se trouve dans `HISTORY.md`. La version complète de l'ancien `CLAUDE.md` (état au 16/10/2026, ~486 000 caractères) est conservée dans `DOC/CLAUDE_archive_16.10.2026.md` — la lire seulement pour retrouver un détail précis (grep), jamais en entier.

## Description
JURIA est une application de gestion de cabinet d'avocats développée pour **JFC Avocats Mali** (droit OHADA) : dossiers, clients/KYC, procédure et échéances, facturation, administratif/RH, assistant IA.
Dépôt GitHub : https://github.com/momodaou/juria.git — branche `main`.
Spécification initiale : démo HTML (`JURIA demo - MAJ 09.08.2026.html`), retranscrite dans `DOC/JURIA - Dossier de Specifications Fonctionnelles - MAJ 16.08.2026.docx`.

### Modules (17 + messagerie)
Tableau de bord (ex-Cockpit) · Dossiers 360 · Nouveau dossier (ouverture + contrôle de conflits) · Clients & KYC · Échéances (ex-Échéancier) · Rôle d'audience · Registre du courrier · Atelier d'actes · Bibliothèque · Tâches (ex-Plan d'action, route `/plan-action`) · Chrono & Facturation · Dépenses & caisse · Rétrocessions · Accès & permissions · Administratif & RH (ex-Cabinet RH) · Assistant IA · Portail client (simple aperçu côté cabinet, pas un vrai extranet) · Messagerie instantanée interne (module 18).
Les renommages sont des renommages d'**affichage** : routes et noms de fichiers techniques inchangés.

### Rôles (14 statuts réels)
`associe`, `associe_fondateur` (chairman — mêmes droits qu'un associé SAUF la matrice de permissions et le module Accès & permissions), `of_counsel` (profil volontairement restreint), `collaborateur` (avocat), `avocat_stagiaire`, `stagiaire` (non-avocat), `juriste` (collaborateur non-avocat), `admin_general` (volontairement sans droits de décision : congés, dépenses, conflits, bulletins), `assistante`, `comptable`, `assistant_comptable`, `admin_it`, `archiviste`, `agent_liaison` (**périmètre fermé** : ses congés et son pointage uniquement). Plus Client (portail, sans authentification séparée).
Rôle à périmètre fermé : liste d'adresses et d'actions dans `backend/src/rolesLimites.js` (contrôlé par `authenticate`, la Matrice ne peut pas l'élargir) et `ROLES_LIMITES` de `frontend/src/app/core/roles.ts`. Tout nouvel envoi « à tout le personnel » doit l'écarter.
Permissions : table `permissions_role` + catalogue statique `backend/src/permissions.js` + middleware `requirePermission(code)`. Modifiables dans la Matrice (écran Accès & permissions, réservé associé + admin_it). Le module Accès & permissions lui-même reste verrouillé en dur (`requireRole`) pour éviter tout auto-verrouillage.

### Règles métier transverses
- Export Excel/CSV + impression PDF (en-tête cabinet) sur chaque écran (composant générique `export-print`)
- Alertes de délai : J-7 rouge / J-15 orange / au-delà bleu
- Multi-instance (1re instance / appel / cassation-CCJA) sous une référence de dossier unique
- FCFA devise pivot, EUR à 655,957 fixe, autres devises au taux du jour verrouillé à l'émission
- Échéances fiscales/sociales maliennes pré-paramétrées (TVA, INPS, ITS, IS, patente, Ordre, RC pro)
- Référence dossier : `[CS|CX]-[MATIÈRE]-[ANNÉE]-[N°]` (ex. `CX-CIV-2026-0048`), code `IND` si matière non qualifiée
- Rétrocessions réservées aux avocats **apporteurs** (1..n, parts en %, partage) : associé 30 % / collaborateur-stagiaire-Of Counsel 25 % ; effet pour les dossiers ouverts dès le 01/01/2027 ; créées automatiquement à l'encaissement intégral de chaque facture éligible (hors honoraires de résultat et factures exclues) ; convention-cadre (abonnement) : une seule fois, si la convention le prévoit (détail `HISTORY.md` 13/11/2026)
- Pro bono : quota mensuel par responsable (2 par défaut), responsable obligatoirement associé

## Structure du dépôt
- `APP/` code (backend Node, frontend Angular, db, scripts, monitoring) · `DOC/` documentation (`DOC/CLAUDE CODE - JURIA/` = maquettes, chartes, registres, **non versionné**) · `CLAUDE.md` ce fichier · `HISTORY.md` journal chronologique détaillé.

## Stack technique
- **Frontend** : Angular 22 (standalone, signals, `@if`/`@for`), TypeScript, `APP/frontend/`. Aperçu de fichiers côté client (`mammoth`, `xlsx` depuis le CDN SheetJS, pas npm). `qrcode` pour les étiquettes.
- **Backend** : Node.js/Express en **JavaScript**, JWT (`jsonwebtoken` + `bcryptjs`), `multer` pour les uploads, `@google-cloud/storage` pour la GED, `pdfkit` pour les PDF (factures, actes, rôle), `nodemailer` via `backend/src/mailer.js` (SMTP Infomaniak).
- **Base** : PostgreSQL 15, SQL écrit à la main (`APP/db/schema.sql`, aucun ORM), client `pg`.
- **Prod** : GCP projet `jfc-juria`, région `europe-west1` — Cloud Run (services `juria` = API, `juria-web` = frontend), Cloud SQL `juria-pg`, bucket GCS privé `jfc-juria-ged`, Secret Manager, Cloud Scheduler. Domaine cible `juria.jfcavocats-mali.com` (variable `FRONTEND_URL` posée sur le service API pour les liens des e-mails).
- **IA** : Gemini/Vertex AI prévu (`backend/src/ia.js`), toujours avec garde-fou « projet à valider ».
- **Dev local** : Docker uniquement (pas de Node sur la machine) — voir `APP/README.md`. Tests : Jest + Supertest dans `backend/tests/` (lancement documenté dans `APP/README.md`, base neuve, conteneur `node:22` ; ne pas lancer via l'image `api` de prod qui fixe `NODE_ENV=production`). Vérifs visuelles : Playwright headless via Docker (`--host-resolver-rules=MAP localhost <IP hôte>` pour garder l'origine `localhost` côté CORS ; ne pas utiliser `waitUntil:'networkidle'`, le flux SSE de la messagerie ne se termine jamais).

## Déploiement (commandes pour l'utilisateur — le classificateur de permissions les bloque pour Claude, il les lance via `!`)
- `./scripts/deploy.sh api | web | both | migration <fichier> [utilisateur]` — `gcloud` se pilote via `scripts/gcloud-docker.sh` (aucun outil GCP sur l'hôte). Le conteneur ne monte que le dépôt : un fichier de migration doit être copié dans le dépôt le temps de l'opération puis supprimé, jamais committé.
- Toujours demander l'accord explicite de l'utilisateur avant de déployer ou de toucher à l'infrastructure de production.
- Après déploiement : vérifier `/health` (API) et `/` (frontend) en `200`, et consigner révisions + vérifications dans `HISTORY.md`.

## Conventions
- Code backend/DB en français fonctionnel (`dossiers`, `utilisateurs`, `mot_de_passe`…), cohérent avec le kit d'origine.
- Toute décision structurante est consignée dans `HISTORY.md` **au fil de l'eau**, pas après coup ; garder ce fichier court (résumé + règles), le détail va dans `HISTORY.md`.
- Répondre à l'utilisateur **en français**.
- **Taille du texte** : la taille par défaut (13 px) est posée sur `body` dans `styles.css`, avec celles de `h2`/`h3`/`h4` — ne pas la retirer ; sans elle, tout texte sans taille explicite s'affiche à 16 px (corrigé le 30/11/2026). Après un nouvel écran, vérifier à l'affichage qu'aucun texte courant ne dépasse 15 px.
- Boutons, champs et libellés sont définis **une seule fois** dans `frontend/src/styles.css` (`.btn` + `.ghost`/`.sm`/`.danger`, `.in`, `.sel`, `label`) : ne pas les redéfinir dans un composant (le 14/11/2026, 26 écrans en avaient chacun une copie qui divergeait). Numéros de procédure écrits « N°3 » (`frontend/src/app/core/procedures.ts`). Les boutons « Exporter (Excel) » et « Imprimer / PDF » (`core/export-print.component.ts`) sont **volontairement plus discrets** (12 px, compacts, blancs à contour gris) que les boutons standard : usage rare, décision de l'utilisateur du 14/11/2026 — ne pas les aligner.

## Pièges techniques récurrents (à vérifier systématiquement)
1. **Pas de zone.js** : après un `.subscribe`, ne jamais muter une propriété d'un objet issu d'un signal — réécrire le signal (`.set()`/`.update()`). Un `computed()` ne se réévalue que si un **signal** change (pas une propriété modifiée par `[(ngModel)]`).
2. **SQL brut** : `COALESCE($n,'litteral')` ou `CASE WHEN $n=…` sur une colonne ENUM ou UUID → caster (`$n::mon_enum`, `$n::uuid`). Chaque `$n` du tableau de paramètres doit apparaître dans la requête (sinon « could not determine data type of parameter »).
3. **Templates Angular** : une apostrophe échappée dans une interpolation (`'l\'achat'`) casse le parseur sans erreur de build → utiliser des guillemets doubles ou une méthode TS. Un **backtick** dans un commentaire à l'intérieur d'un template literal (`styles`, `template`, SQL en `` ` ``) casse la compilation → vérifier le solde de backticks.
4. **Migrations Cloud SQL** (`gcloud sql import sql`) : le script s'exécute dans **une seule transaction** côté serveur. (a) `ALTER TYPE … ADD VALUE` ne peut pas être utilisé dans le même import → 2 imports séquentiels. (b) Une erreur n'importe où annule **tout** (y compris le début) → revérifier par une lecture applicative après un import qui a suivi un échec. (c) `--user=juria_app` est parfois refusé (« must be owner of table ») → réessayer avec `--user=postgres` (défaut du script). Rendre les migrations idempotentes (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`).
5. **Un déploiement ne rétroagit pas** sur une action passée : avant d'affirmer qu'un comportement déployé s'est appliqué à un événement antérieur, comparer l'heure de l'événement à l'heure de création de la révision (`gcloud run revisions list`).
6. Un composant `<button>` n'hérite pas la couleur de son parent (`color:inherit`) ; un enfant flex a besoin de `min-width:0` (ellipse) / `min-height:0` (défilement) ; `position:sticky` ne marche pas sur une cellule à `colspan` ni sans conteneur à hauteur bornée ; `position:absolute` d'un menu est coupé par un ancêtre en `overflow` → utiliser `position:fixed` (cf. `core/menu-actions.component.ts`).
7. Les nouveaux endpoints de **consultation** doivent être gardés par une permission adaptée à la sensibilité de la donnée (plusieurs fuites ont été trouvées par audit : congés, taux horaires, courriers par id, rétrocessions). Les lignes de données personnelles (rétrocessions, bulletins, congés) : chacun voit toujours les siennes, voir celles des autres exige une permission.
8. Tout bouton/panneau lié à une action du catalogue doit être masqué côté écran avec `auth.peut('code')` (pas seulement refusé en 403 au clic).
9. Les valeurs d'ENUM devenues obsolètes ne sont **jamais supprimées** (historique) mais plus utilisées par le code.

## Règles de conduite à respecter (décisions explicites de l'utilisateur)
- **CI/CD : abandonné** (17/08/2026). Ne pas relancer ce chantier sans demande explicite.
- **JURIA n'est pas responsive sur mobile** (menu latéral fixe 220 px) : mis de côté. Ne pas s'y attaquer sans demande explicite.
- **Cloud Scheduler en PAUSE — ne rien relancer sans autorisation écrite de l'utilisateur** (`gcloud scheduler jobs resume <nom> --project=jfc-juria --location=europe-west1`) : `juria-alertes-abonnements`, `juria-alertes-taches-retard`, `juria-alertes-doublons`. Il veut « nettoyer JURIA avant ». Les jobs actifs : `juria-alertes-delais`, `juria-alertes-honoraires` (aucun e-mail réel : indicateurs/notifications internes), `juria-alertes-facturation-discipline`, `juria-alertes-retours-manquants`, `juria-messagerie-notifications`.
- **Associé-fondateur suspendu** de deux volets : décision de conflit d'intérêts (`conflits.decision` = FALSE) et notification de création de dossier. Ne pas le réactiver sans demande explicite.
- **Réserve doublons** : pas de justification obligatoire à « Créer quand même », pas de correspondance floue, pas de couverture doublon pour tâches/courriers/documents/actes/bibliothèque/factures/événements — ne pas relancer sans demande.
- **Petite caisse — règle « engageur ≠ valideur »** (validation après coup par un autre associé) : tout assouplissement est **en réserve** (17/10/2026) — ne pas proposer d'exception sans demande explicite.
- **Rétrocessions** : `non_avocat` reste dans l'ENUM pour l'historique mais est refusé pour toute nouvelle rétrocession.
- **Of Counsel** garde un profil restreint (exception explicite) ; ajustable au cas par cas dans la Matrice.
- Les jetons, mots de passe temporaires et identifiants réels ne doivent jamais être committés (`DOC/CLAUDE CODE - JURIA/JURIA - Registre des identifiants - MAJ 04.09.2026.md` est volontairement hors Git).

## État de la production (au 15/10/2026)
- Frontend : https://juria-web-552099340909.europe-west1.run.app — API : https://juria-552099340909.europe-west1.run.app
- Dernières révisions : API `juria-00157-bdp`, frontend `juria-web-00206-k9k`. Tests backend : **601/601**.
- Comptes de service dédiés : `juria-api-sa`, `juria-web-sa`. Sauvegardes Cloud SQL quotidiennes + récupération à l'instant T. CORS restreint (`ALLOWED_ORIGINS`), helmet, limitation de débit sur `/auth`, filtrage de type sur les téléversements, GED sur GCS (`GED_BUCKET=jfc-juria-ged`), supervision e-mail (canal vérifié).
- **`APP/db/schema.sql` est la source du schéma, mais la production fait foi pour les permissions** : la matrice a été modifiée à la main en prod ; le bloc final « ALIGNEMENT DE LA MATRICE DE PERMISSIONS SUR LA PRODUCTION » (25/09/2026) en est la photographie. Toute case modifiée dans la Matrice doit être reportée dans ce bloc, et toute nouvelle action cataloguée doit y être ajoutée pour les 13 rôles.
- Documents de référence (hors Git, dans `DOC/CLAUDE CODE - JURIA/`) : registre des notifications par e-mail, registre des identifiants, chartes graphiques et supports physiques, maquettes des 4 chemises à rabat (étiquette JURIA 100×60 mm sur page A4 ; 4 couleurs : bleu, doré, rouge, vert).
- Fonctions notables à connaître (détail dans `HISTORY.md` et l'archive) : lettre de mission auto-générée à l'ouverture ; discipline de facturation (statuts « en attente »/« toujours pas facturé » + alertes) ; convention-cadre (abonnement) portée par le **client** ; vignettes de plaidoirie ancrées sur l'instance ; journal d'audit procédural + bandeaux « Créé par / Dernière modification » ; délégations d'accès réellement effectives ; contrôle de conflits asynchrone (registre `/conflits`) ; messagerie type WhatsApp (LISTEN/NOTIFY + SSE) ; rôle d'audience (retours, renvois chaînés, diffusion e-mail avec PDF) ; registre du courrier (viser, expédier, numérisation, dépôt temporaire avant dossier).

- **Revue des notifications + rubrique « Charges fiscales et sociales à payer » (déployé le 12/11/2026 : API juria-00237-gpt, web juria-web-00311-krf)** : une seule ligne par objet et par personne, décomptes « N … », « Déjà traité par Me X », « Marquer comme traitée » (Action seulement), plus aucun e-mail de repli, bulle du système neutre (focus + messagerie), rubrique repliable dans Dépenses & caisse (« Payer » → dépense liée à l échéance, clôture au décaissement). Détail : `HISTORY.md` (12/11/2026).
- **Centre de notifications (déployé 07-09/11/2026)** : lots 1 à 3 (29 notifications : tâches, diligences, délais, conflits, dossiers, dépenses, caisse, états de charges, facturation, stock), cloche + écran `/notifications` + bannière des urgences + alerte du navigateur, arrivée précise sur l'élément. `backend/src/notifications.js` (`notifier()`, catalogue). **E-mails éteints** (`parametres_cabinet.notifications_email_actif`) et **aucun job Cloud Scheduler du centre créé** : attendre le feu vert de l'utilisateur après ses essais. Détail : `HISTORY.md` et registre Word du 09/11/2026.

- **Dépenses & caisses (déployé 11/11/2026, lots A à F)** : les associés **ordonnent** le paiement (moyen + compte, à la validation ou via « ordre de paiement ») et l'administration générale/le comptable **exécutent** (références seulement, moyen/compte masqués avant l'ordre, « Signaler un blocage ») ; petite caisse encadrée (natures autorisées réglables, bénéficiaire obligatoire, plafond au **cumul sur 7 jours**) ; 2e caisse « frais de justice & débours » (plafond 25 000, dossier obligatoire, refacturable) ; onglets Cabinet / Petite caisse / Frais de justice / Tout ; pièces à toute étape ; vignettes : proposition automatique à la création d'une instance contentieuse, affectation manuelle en un clic (jamais de décompte automatique). Catalogue de natures propre à chaque caisse (plafond 25 000 pour les deux), frais de greffe précisés, vignette = dépense à l'affectation (jamais à l'achat du lot), « refacturable » décoché par défaut. Détail : `HISTORY.md` (11/11/2026).

- **Dernières révisions (déployé le 19/11/2026 : API juria-00252-snf, web juria-web-00341-qrk)** : réglages personnels de notification (e-mail seulement), filtres des liens de notification, 11 natures « Travaux, équipements et installations », aide « Application du Dock », **lot A de l'Atelier d'actes : 4 gabarits de lettres à la juridiction dans le générateur de courriers** (constitution en appel, constitution + renvoi, déclaration d'appel, réponse à sommation ; « à valider par un avocat »), **rétrocessions des avocats apporteurs** (calcul automatique, effet 01/01/2027), **procédures d'un dossier, lots 1-3** (instances principales/incidentes dans un même dossier, juridiction actuelle sur l'étiquette, audiences et étiquettes par procédure, ouverture guidée, procédure sur factures et temps, exclusion automatique des incidents de la rétrocession, alerte précoce à l'ouverture, dossiers liés sans fusion). Détail : `HISTORY.md` (12-13/11/2026).

- **Correction des factures réglées + « TVA non applicable » (déployé le 28/11/2026 : API juria-00254-c98, web juria-web-00343-h8k)** : case « TVA non applicable » + motif imprimé (colonnes `avec_tva`/`motif_exoneration`) à l'émission et en correction ; HT/frais (`factures.corriger_montant`, associés) et TVA (`factures.corriger_tva`, associés + admin générale) corrigibles même après paiement, fondateur exclu ; TTC jamais sous l'encaissé, statut recalculé, rétrocessions non décaissées recalculées (bloqué si déjà décaissée). Détail : `HISTORY.md` (28/11/2026).

- **« Corriger » un paiement de facture (déployé le 29/11/2026 : API juria-00255-8qd, web juria-web-00344-scl)** : montant, date, moyen, références et frais corrigés en place (`factures.annuler`) ; total des paiements ≤ TTC, statut recalculé, rétrocessions non décaissées retirées si la facture n'est plus réglée, refus si déjà décaissée. Détail : `HISTORY.md` (29/11/2026).

- **Congés, lot 0 (déployé le 01/12/2026 : API juria-00256-8fd, web juria-web-00347-f9s)** : saisie pour autrui réservée à `cabinet.conge.saisir_pour_autrui` (administration générale, colonne `conges.saisi_par`) ; approbation par associés + associé fondateur (admin IT retiré), jamais sa propre demande ; chevauchements refusés ; journal d'audit sans type ni motif ; le comptable peut demander. Salariés au Code du travail ; associés sans compteur ; stagiaire sans congés ; compteur = lot 1, sur demande. Détail : `HISTORY.md` (01/12/2026).

- **Rôle agent de liaison + e-mail de congé sans type (déployé le 01/12/2026 : API juria-00257-m2k, web juria-web-00348-w5s)** : rôle `agent_liaison` à périmètre fermé ; type et motif de congé écrits seulement à qui décide et à la personne concernée. Détail : `HISTORY.md` (01/12/2026).

- **Compteur de congés (déployé le 03/12/2026 : API juria-00259-sk8, web juria-web-00350-9kq)** : jours **calendaires** (30 par an, année civile), saisie par **date de reprise** ; table `conges_compteurs` (report, droit annuel, départ du compteur), réglage `cabinet.conge.regler_soldes` (associés + fondateur) ; seuls les congés annuels approuvés sont déduits, dépassement signalé sans blocage. Détail : `HISTORY.md` (01-03/12/2026).

- **Confidentialité des honoraires, lot A (déployé le 04/12/2026 : API juria-00260-jck, web juria-web-00351-v77)** : droits `honoraires.consulter` / `honoraires.modifier` (`backend/src/honoraires.js`) ; tout nouvel endpoint renvoyant un montant d'honoraires doit les respecter ; documents marqués `documents.contient_honoraires`. Lot B (déployé : API juria-00261-lcx, web juria-web-00352-924) : `factures.consulter_dossiers` (avocats, par dossier), émission = associés, fondateur, collaborateur, admin générale, comptable ; montants du journal masqués. Lot C (déployé : API juria-00263-kxr, web juria-web-00354-lgw) : `factures.emise_par`, diffusion restreinte (`factures.restreindre` / `factures.voir_restreintes`) — tout nouvel endpoint lisant des factures doit en tenir compte. Détail : `HISTORY.md` (04/12/2026).

- **Messagerie : participants cochés (déployé le 08/12/2026 : web juria-web-00355-pk7)** : cases à cocher + recherche + étiquettes pour créer un groupe (fin du Cmd + clic). Détail : `HISTORY.md` (08/12/2026).

## Notes pour les futures sessions Claude
- Avant toute action structurante, consigner l'entrée dans `HISTORY.md`.
- Tenir ce fichier à jour **en le gardant court** : ajouter une ligne de résumé ici, le détail dans `HISTORY.md`. Si ce fichier dépasse ~100 000 caractères, le réduire à nouveau.
