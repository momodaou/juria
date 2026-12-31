-- =====================================================================
--  JURIA — Application de gestion de cabinet & de pratique juridique
--  JFC AVOCATS MALI
--  Schéma de base de données — MVP (PostgreSQL 15+)
--  Version 1.0 — 8 juillet 2026
-- ---------------------------------------------------------------------
--  Périmètre MVP : Utilisateurs/rôles · Clients + KYC + conflits ·
--  Dossiers + parties + intervenants · GED · Échéances/délais · Tâches ·
--  Temps & facturation · Communications · Journal d'audit.
--  Devise par défaut : FCFA (XOF). Montants stockés en entiers (pas de
--  centimes en usage courant au Mali) via NUMERIC(14,0).
-- =====================================================================

BEGIN;

-- Extensions ----------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "pgcrypto";      -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS "unaccent";      -- recherche sans accents
CREATE EXTENSION IF NOT EXISTS "pg_trgm";       -- recherche floue / plein texte

-- =====================================================================
--  TYPES ÉNUMÉRÉS
-- =====================================================================
CREATE TYPE role_utilisateur AS ENUM
  ('associe','collaborateur','stagiaire','assistante','comptable','admin');

-- 10/10/2026 : 'entrepreneur_individuel' ajouté (personne physique
-- commerçante, identifiée par prénom/nom comme 'physique' mais avec
-- RCCM/NIF comme 'morale' — un pur 'physique', lui, n'a ni l'un ni
-- l'autre). Voir CLAUDE.md « Clients : type Entrepreneur individuel ».
CREATE TYPE type_client AS ENUM ('physique','morale','entrepreneur_individuel');

CREATE TYPE statut_kyc AS ENUM ('a_faire','a_jour','piece_expiree','incomplet');

CREATE TYPE pole_cabinet AS ENUM ('conseil','contentieux');

CREATE TYPE urgence_niveau AS ENUM ('basse','moyenne','haute');

CREATE TYPE statut_dossier AS ENUM ('ouvert','en_cours','suspendu','clos','archive');

CREATE TYPE phase_procedurale AS ENUM
  ('consultation','ouverture','mise_en_etat','plaidoirie','decision',
   'execution','recours','cloture');

CREATE TYPE role_partie AS ENUM ('adverse','tiers','conseil_adverse','co_demandeur','co_defendeur');

CREATE TYPE resultat_conflit AS ENUM ('absence','potentiel','avere');
CREATE TYPE decision_conflit AS ENUM ('en_attente','accepte','refuse','oriente');

CREATE TYPE categorie_document AS ENUM
  ('correspondance','piece_client','contrat','conclusions','decision',
   'courrier_officiel','facture','note_interne','recherche','autre');

CREATE TYPE statut_document AS ENUM ('brouillon','valide','signe','archive');

CREATE TYPE confidentialite AS ENUM ('dossier','equipe','interne','restreint');

CREATE TYPE type_evenement AS ENUM
  ('audience','rendez_vous','delai_procedure','delai_recours',
   'echeance_contractuelle','depot','relance_client','prescription');

CREATE TYPE statut_evenement AS ENUM ('a_venir','traite','reporte','annule');

CREATE TYPE type_tache AS ENUM
  ('recherche','redaction','revue','depot','appel_client','facturation',
   'relance','collecte_pieces','autre');

CREATE TYPE priorite_tache AS ENUM ('basse','normale','haute','urgente');
CREATE TYPE statut_tache AS ENUM ('a_faire','en_cours','a_valider','termine','annule');

CREATE TYPE mode_honoraires AS ENUM
  ('forfait','temps_passe','success_fee','abonnement','consultation');

CREATE TYPE statut_facture AS ENUM ('brouillon','emise','partielle','payee','impayee','annulee');
CREATE TYPE mode_paiement AS ENUM
  ('virement','cheque','especes','orange_money','moov_money','wave','sama_money',
   'western_union','moneygram','virement_etranger','mobile_money','autre');

CREATE TYPE type_communication AS ENUM ('email','courrier','appel','whatsapp','reunion','note');

-- =====================================================================
--  UTILISATEURS & PERMISSIONS
-- =====================================================================
CREATE TABLE utilisateurs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code            VARCHAR(8)  UNIQUE NOT NULL,         -- ex. « FCa » (1re du prénom + 2 du nom)
    prenom          VARCHAR(80) NOT NULL,
    nom             VARCHAR(80) NOT NULL,
    email           VARCHAR(160) UNIQUE NOT NULL,
    mot_de_passe    VARCHAR(255) NOT NULL,               -- hash (bcrypt/argon2)
    role            role_utilisateur NOT NULL,
    pole            pole_cabinet,                        -- pôle d'animation (associés)
    taux_horaire    NUMERIC(14,0) DEFAULT 0,             -- FCFA HT
    mfa_actif       BOOLEAN NOT NULL DEFAULT FALSE,
    actif           BOOLEAN NOT NULL DEFAULT TRUE,
    derniere_connexion TIMESTAMPTZ,
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now(),
    maj_le          TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE utilisateurs IS 'Membres du cabinet ; rôle déterminant les permissions.';

-- =====================================================================
--  CLIENTS, KYC & LIENS
-- =====================================================================
CREATE TABLE clients (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference       VARCHAR(20) UNIQUE,                  -- code client interne
    type            type_client NOT NULL,
    -- personne morale
    denomination    VARCHAR(200),
    rccm            VARCHAR(60),
    nif             VARCHAR(60),
    forme_juridique VARCHAR(80),
    -- personne physique
    prenom          VARCHAR(120),
    nom             VARCHAR(120),
    nationalite     VARCHAR(80),
    -- coordonnées communes
    email           VARCHAR(160),
    telephone       VARCHAR(60),
    adresse         TEXT,
    ville           VARCHAR(80),
    pays            VARCHAR(80) DEFAULT 'Mali',
    -- KYC
    kyc_statut      statut_kyc NOT NULL DEFAULT 'a_faire',
    kyc_maj_le      DATE,
    beneficiaires_effectifs TEXT,
    notes           TEXT,
    cree_par        UUID REFERENCES utilisateurs(id),
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now(),
    maj_le          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_identite CHECK (
        (type = 'morale'  AND denomination IS NOT NULL) OR
        (type IN ('physique','entrepreneur_individuel') AND nom IS NOT NULL)
    )
);
CREATE INDEX idx_clients_nom ON clients USING gin ((coalesce(denomination,'') || ' ' || coalesce(nom,'') || ' ' || coalesce(prenom,'')) gin_trgm_ops);

-- Documents d'identité / KYC rattachés au client
CREATE TABLE client_pieces_kyc (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id    UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    libelle      VARCHAR(160) NOT NULL,          -- ex. « Passeport », « Statuts », « RCCM »
    chemin_storage VARCHAR(500),                 -- objet Cloud Storage
    date_expiration DATE,
    cree_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Liens entre personnes/sociétés (groupes, représentants, dirigeants)
CREATE TABLE client_liens (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id    UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    lie_a_id     UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    nature       VARCHAR(80) NOT NULL,           -- « filiale », « dirigeant », « représentant »...
    cree_le      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_lien_distinct CHECK (client_id <> lie_a_id)
);

-- =====================================================================
--  DOSSIERS, PARTIES & INTERVENANTS
-- =====================================================================
CREATE TABLE dossiers (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    numero          VARCHAR(30) UNIQUE NOT NULL,         -- ex. AFF-26-018 (pôle-année-ordre)
    intitule        VARCHAR(240) NOT NULL,
    client_id       UUID NOT NULL REFERENCES clients(id),
    pole            pole_cabinet NOT NULL,
    matiere         VARCHAR(120),                        -- sous-pôle / matière
    source_droit    VARCHAR(120),                        -- national, OHADA, UEMOA, CEDEAO...
    juridiction     VARCHAR(160),
    numero_role     VARCHAR(60),                          -- n° RG / rôle
    pays            VARCHAR(80) DEFAULT 'Mali',
    objet           TEXT,
    montant_litige  NUMERIC(14,0),                       -- FCFA
    devise          CHAR(3) NOT NULL DEFAULT 'XOF',
    mode_honoraires mode_honoraires,
    statut          statut_dossier NOT NULL DEFAULT 'ouvert',
    phase           phase_procedurale NOT NULL DEFAULT 'ouverture',
    urgence         urgence_niveau NOT NULL DEFAULT 'moyenne',
    responsable_id  UUID NOT NULL REFERENCES utilisateurs(id),
    date_ouverture  DATE NOT NULL DEFAULT current_date,
    -- Date d'ouverture réelle au cabinet AVANT sa saisie dans JURIA, pour un
    -- dossier antérieur repris pour suivi (10/09/2026) — purement informatif,
    -- affiché sur la fiche mais n'entre dans AUCUN calcul (numérotation,
    -- alertes honoraires, quota pro bono) : ceux-ci restent basés sur
    -- date_ouverture (toujours la date de saisie) et numero (toujours généré
    -- selon l'année en cours), exactement comme un dossier neuf — décision
    -- explicite de l'utilisateur pour ne pas alourdir le processus. Voir
    -- CLAUDE.md/HISTORY.md.
    date_ouverture_origine DATE,
    date_cloture    DATE,
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now(),
    maj_le          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_dossiers_client   ON dossiers(client_id);
CREATE INDEX idx_dossiers_statut   ON dossiers(statut);
CREATE INDEX idx_dossiers_resp     ON dossiers(responsable_id);
CREATE INDEX idx_dossiers_urgence  ON dossiers(urgence);

-- Parties adverses / tiers du dossier
CREATE TABLE dossier_parties (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id   UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    role         role_partie NOT NULL,
    denomination VARCHAR(200) NOT NULL,
    client_lie_id UUID REFERENCES clients(id),          -- si la partie est aussi une fiche connue
    conseil      VARCHAR(200),
    cree_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_parties_dossier ON dossier_parties(dossier_id);
CREATE INDEX idx_parties_nom ON dossier_parties USING gin (denomination gin_trgm_ops);

-- Équipe affectée au dossier
CREATE TABLE dossier_intervenants (
    dossier_id   UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    role_dossier VARCHAR(60) NOT NULL DEFAULT 'collaborateur',
    PRIMARY KEY (dossier_id, utilisateur_id)
);

-- =====================================================================
--  VÉRIFICATION DES CONFLITS D'INTÉRÊTS (conflict check)
-- =====================================================================
CREATE TABLE conflict_checks (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id    UUID REFERENCES dossiers(id) ON DELETE SET NULL,  -- rempli si dossier créé
    intitule_projet VARCHAR(240),                       -- avant création du dossier
    noms_recherches TEXT NOT NULL,                       -- client, adverses, liés
    resultat      resultat_conflit NOT NULL,
    details       TEXT,                                  -- rapprochements trouvés
    decision      decision_conflit NOT NULL DEFAULT 'en_attente',
    motif         TEXT,
    decide_par    UUID REFERENCES utilisateurs(id),      -- associé
    decide_le     TIMESTAMPTZ,
    cree_par      UUID REFERENCES utilisateurs(id),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
    vu_le         TIMESTAMPTZ  -- 13/10/2026 : créateur a masqué/repris ce
                               -- contrôle depuis son panneau « Vos contrôles
                               -- de conflit » (ouverture.component.ts) —
                               -- purement personnel, sans effet sur `decision`.
);
CREATE INDEX idx_conflict_dossier ON conflict_checks(dossier_id);

-- =====================================================================
--  GESTION DOCUMENTAIRE (GED)
-- =====================================================================
CREATE TABLE documents (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id    UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    nom           VARCHAR(240) NOT NULL,
    categorie     categorie_document NOT NULL DEFAULT 'autre',
    version       INTEGER NOT NULL DEFAULT 1,
    statut        statut_document NOT NULL DEFAULT 'brouillon',
    confidentialite confidentialite NOT NULL DEFAULT 'dossier',
    chemin_storage VARCHAR(500) NOT NULL,                -- objet Cloud Storage
    type_mime     VARCHAR(120),
    taille_octets BIGINT,
    ocr_texte     TEXT,                                  -- texte extrait (recherche plein texte)
    auteur_id     UUID REFERENCES utilisateurs(id),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_documents_dossier ON documents(dossier_id);
CREATE INDEX idx_documents_ocr ON documents USING gin (ocr_texte gin_trgm_ops);

-- =====================================================================
--  ÉVÉNEMENTS, AUDIENCES & DÉLAIS
-- =====================================================================
CREATE TABLE evenements (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id    UUID REFERENCES dossiers(id) ON DELETE CASCADE,
    type          type_evenement NOT NULL,
    titre         VARCHAR(200) NOT NULL,
    description   TEXT,
    date_echeance TIMESTAMPTZ NOT NULL,
    lieu          VARCHAR(160),
    responsable_id UUID REFERENCES utilisateurs(id),
    statut        statut_evenement NOT NULL DEFAULT 'a_venir',
    -- alertes en cascade (J-30 / J-15 / J-7 / J-1 / jour J)
    alerte_j30    BOOLEAN NOT NULL DEFAULT FALSE,
    alerte_j15    BOOLEAN NOT NULL DEFAULT FALSE,
    alerte_j7     BOOLEAN NOT NULL DEFAULT FALSE,
    alerte_j1     BOOLEAN NOT NULL DEFAULT FALSE,
    alerte_j0     BOOLEAN NOT NULL DEFAULT FALSE,
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_evenements_dossier ON evenements(dossier_id);
CREATE INDEX idx_evenements_echeance ON evenements(date_echeance);
CREATE INDEX idx_evenements_resp ON evenements(responsable_id);

-- =====================================================================
--  TÂCHES INTERNES
-- =====================================================================
CREATE TABLE taches (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id    UUID REFERENCES dossiers(id) ON DELETE CASCADE,
    titre         VARCHAR(200) NOT NULL,
    type          type_tache NOT NULL DEFAULT 'autre',
    description   TEXT,
    responsable_id UUID REFERENCES utilisateurs(id),
    priorite      priorite_tache NOT NULL DEFAULT 'normale',
    statut        statut_tache NOT NULL DEFAULT 'a_faire',
    echeance      DATE,
    validation_requise BOOLEAN NOT NULL DEFAULT FALSE,
    valide_par    UUID REFERENCES utilisateurs(id),
    valide_le     TIMESTAMPTZ,
    cree_par      UUID REFERENCES utilisateurs(id),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
    maj_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_taches_dossier ON taches(dossier_id);
CREATE INDEX idx_taches_resp ON taches(responsable_id);
CREATE INDEX idx_taches_statut ON taches(statut);

-- =====================================================================
--  TEMPS PASSÉ (timesheet)
-- =====================================================================
CREATE TABLE temps (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id    UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id),
    date_saisie   DATE NOT NULL DEFAULT current_date,
    duree_minutes INTEGER NOT NULL CHECK (duree_minutes > 0),
    taux_horaire  NUMERIC(14,0) NOT NULL DEFAULT 0,      -- FCFA HT au moment de la saisie
    facturable    BOOLEAN NOT NULL DEFAULT TRUE,
    description   TEXT,
    facture_id    UUID,                                  -- FK ajoutée plus bas
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_temps_dossier ON temps(dossier_id);
CREATE INDEX idx_temps_user ON temps(utilisateur_id);
CREATE INDEX idx_temps_date ON temps(date_saisie);

-- =====================================================================
--  FACTURATION & PAIEMENTS
-- =====================================================================
CREATE TABLE factures (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    numero        VARCHAR(30) UNIQUE NOT NULL,           -- ex. F-26-108
    client_id     UUID NOT NULL REFERENCES clients(id),
    dossier_id    UUID REFERENCES dossiers(id),
    mode          mode_honoraires NOT NULL,
    montant_ht    NUMERIC(14,0) NOT NULL DEFAULT 0,
    taux_tva      NUMERIC(5,2) NOT NULL DEFAULT 18.00,    -- TVA Mali (indicatif)
    montant_tva   NUMERIC(14,0) NOT NULL DEFAULT 0,
    montant_ttc   NUMERIC(14,0) NOT NULL DEFAULT 0,
    provision     NUMERIC(14,0) NOT NULL DEFAULT 0,
    devise        CHAR(3) NOT NULL DEFAULT 'XOF',
    statut        statut_facture NOT NULL DEFAULT 'brouillon',
    date_emission DATE,
    date_echeance DATE,
    notes         TEXT,
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
    maj_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_factures_client ON factures(client_id);
CREATE INDEX idx_factures_dossier ON factures(dossier_id);
CREATE INDEX idx_factures_statut ON factures(statut);

-- lien temps -> facture (déféré car factures créée après temps)
ALTER TABLE temps
  ADD CONSTRAINT fk_temps_facture
  FOREIGN KEY (facture_id) REFERENCES factures(id) ON DELETE SET NULL;

CREATE TABLE paiements (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facture_id    UUID NOT NULL REFERENCES factures(id) ON DELETE CASCADE,
    montant       NUMERIC(14,0) NOT NULL CHECK (montant > 0),
    mode          mode_paiement NOT NULL,
    date_paiement DATE NOT NULL DEFAULT current_date,
    reference     VARCHAR(120),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_paiements_facture ON paiements(facture_id);

-- =====================================================================
--  COMMUNICATIONS (fil du dossier)
-- =====================================================================
CREATE TABLE communications (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id    UUID REFERENCES dossiers(id) ON DELETE CASCADE,
    client_id     UUID REFERENCES clients(id) ON DELETE SET NULL,
    type          type_communication NOT NULL,
    sujet         VARCHAR(240),
    resume        TEXT,
    interlocuteur VARCHAR(160),
    utilisateur_id UUID REFERENCES utilisateurs(id),
    date_comm     TIMESTAMPTZ NOT NULL DEFAULT now(),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_comm_dossier ON communications(dossier_id);
CREATE INDEX idx_comm_client ON communications(client_id);

-- =====================================================================
--  JOURNAL D'AUDIT (traçabilité des connexions & modifications)
-- =====================================================================
CREATE TABLE journal_audit (
    id            BIGSERIAL PRIMARY KEY,
    utilisateur_id UUID REFERENCES utilisateurs(id),
    action        VARCHAR(40) NOT NULL,                 -- login, create, update, delete, view
    entite        VARCHAR(60),                          -- table concernée
    entite_id     UUID,
    details       JSONB,
    adresse_ip    INET,
    horodatage    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_user ON journal_audit(utilisateur_id);
CREATE INDEX idx_audit_entite ON journal_audit(entite, entite_id);
CREATE INDEX idx_audit_date ON journal_audit(horodatage);

-- =====================================================================
--  DÉCLENCHEUR — mise à jour automatique de maj_le
-- =====================================================================
CREATE OR REPLACE FUNCTION set_maj_le() RETURNS trigger AS $$
BEGIN
  NEW.maj_le = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maj_utilisateurs BEFORE UPDATE ON utilisateurs
  FOR EACH ROW EXECUTE FUNCTION set_maj_le();
CREATE TRIGGER trg_maj_clients BEFORE UPDATE ON clients
  FOR EACH ROW EXECUTE FUNCTION set_maj_le();
CREATE TRIGGER trg_maj_dossiers BEFORE UPDATE ON dossiers
  FOR EACH ROW EXECUTE FUNCTION set_maj_le();
CREATE TRIGGER trg_maj_taches BEFORE UPDATE ON taches
  FOR EACH ROW EXECUTE FUNCTION set_maj_le();
CREATE TRIGGER trg_maj_factures BEFORE UPDATE ON factures
  FOR EACH ROW EXECUTE FUNCTION set_maj_le();

-- =====================================================================
--  VUES UTILES (Cockpit)
-- =====================================================================
-- Rentabilité indicative par dossier : temps facturable valorisé vs facturé
CREATE VIEW v_rentabilite_dossier AS
SELECT d.id AS dossier_id, d.numero, d.intitule,
       COALESCE(SUM(t.duree_minutes) FILTER (WHERE t.facturable),0) / 60.0 AS heures_facturables,
       COALESCE(SUM((t.duree_minutes/60.0) * t.taux_horaire) FILTER (WHERE t.facturable),0)::NUMERIC(14,0) AS valeur_temps,
       (SELECT COALESCE(SUM(f.montant_ht),0) FROM factures f WHERE f.dossier_id = d.id) AS total_facture_ht
FROM dossiers d
LEFT JOIN temps t ON t.dossier_id = d.id
GROUP BY d.id, d.numero, d.intitule;

-- Délais à venir avec nombre de jours restants
CREATE VIEW v_delais_a_venir AS
SELECT e.id, e.dossier_id, d.numero AS dossier_numero, d.intitule,
       e.type, e.titre, e.date_echeance, e.responsable_id,
       (e.date_echeance::date - current_date) AS jours_restants
FROM evenements e
JOIN dossiers d ON d.id = e.dossier_id
WHERE e.statut = 'a_venir' AND e.date_echeance >= now()
ORDER BY e.date_echeance;

-- =====================================================================
--  RÔLE D'AUDIENCE (agenda des audiences) — spécifique contentieux
--  Circuit : audience -> résultat (renvoi/délibéré/plaidé) + motif de
--  renvoi + prochaine date -> compilation d'un RÔLE hebdomadaire (semaine
--  N+1) émis, validé, diffusé et notifié à toute l'équipe.
-- =====================================================================
CREATE TYPE type_audience     AS ENUM ('mise_en_etat','plaidoirie','conciliation','refere','prononce','autre');
CREATE TYPE resultat_audience AS ENUM ('renvoi','delibere','plaide','radiation','conciliation','autre');
CREATE TYPE statut_role       AS ENUM ('brouillon','valide','diffuse');

-- Liste paramétrable des motifs de renvoi (répliques, production de pièces,
-- comparution, etc.) — alimentée par le cabinet.
CREATE TABLE motifs_renvoi (
    id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    libelle  VARCHAR(160) UNIQUE NOT NULL,
    actif    BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO motifs_renvoi (libelle) VALUES
 ('Dépôt de conclusions'),
 ('Répliques de la partie adverse'),
 ('Production / communication de pièces'),
 ('Constitution d''un nouveau conseil'),
 ('Comparution des parties'),
 ('Absence / défaut d''une partie'),
 ('Renvoi d''un commun accord'),
 ('Régularisation de la procédure'),
 ('Assignation / réassignation'),
 ('Indisponibilité de la juridiction'),
 ('Autre (préciser)')
ON CONFLICT (libelle) DO NOTHING;

-- Une audience tenue (ou à tenir) pour un dossier, avec son issue.
CREATE TABLE audiences (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id     UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    avocat_id      UUID REFERENCES utilisateurs(id),          -- avocat présent
    juridiction    VARCHAR(160),
    date_audience  DATE NOT NULL,
    type           type_audience NOT NULL DEFAULT 'mise_en_etat',
    resultat       resultat_audience,                          -- rempli au retour d'audience
    motif_renvoi_id UUID REFERENCES motifs_renvoi(id),
    prochaine_date DATE,                                        -- date de renvoi
    observations   TEXT,
    evenement_id   UUID REFERENCES evenements(id) ON DELETE SET NULL,  -- alerte liée
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audiences_dossier ON audiences(dossier_id);
CREATE INDEX idx_audiences_date ON audiences(date_audience);
CREATE INDEX idx_audiences_prochaine ON audiences(prochaine_date);

-- Rôle hebdomadaire : agenda de toutes les audiences de la semaine à venir.
CREATE TABLE roles_audience (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    semaine_debut DATE NOT NULL,
    semaine_fin  DATE NOT NULL,
    statut       statut_role NOT NULL DEFAULT 'brouillon',
    valide_par   UUID REFERENCES utilisateurs(id),
    valide_le    TIMESTAMPTZ,
    diffuse_le   TIMESTAMPTZ,                                   -- notification à l'équipe
    cree_par     UUID REFERENCES utilisateurs(id),
    cree_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lignes du rôle (une audience programmée par ligne, avec l'avocat affecté).
CREATE TABLE role_audience_lignes (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id      UUID NOT NULL REFERENCES roles_audience(id) ON DELETE CASCADE,
    audience_id  UUID REFERENCES audiences(id) ON DELETE SET NULL,
    dossier_id   UUID NOT NULL REFERENCES dossiers(id),
    date_prevue  DATE NOT NULL,
    juridiction  VARCHAR(160),
    type         type_audience NOT NULL DEFAULT 'mise_en_etat',
    avocat_id    UUID REFERENCES utilisateurs(id)
);
CREATE INDEX idx_role_lignes_role ON role_audience_lignes(role_id);

-- =====================================================================
--  REGISTRE DU COURRIER (arrivée / départ) & RÉFÉRENCEMENT
--  Suivi de tout courrier ou acte reçu ou émis par le cabinet (papier
--  ET numérique), avec référence unique, imputation et lien GED.
-- =====================================================================
CREATE TYPE sens_courrier    AS ENUM ('arrivee','depart');
CREATE TYPE type_courrier    AS ENUM ('lettre','acte_huissier','acte_notaire','decision_justice','conclusions','courrier_officiel','administratif','autre');
CREATE TYPE acteur_courrier  AS ENUM ('client','confrere','huissier','notaire','juridiction','administration','autre');
CREATE TYPE support_courrier AS ENUM ('papier','numerique','mixte');
CREATE TYPE statut_courrier  AS ENUM ('recu','impute','en_traitement','traite','expedie');

CREATE TABLE courriers (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference     VARCHAR(40) UNIQUE NOT NULL,                 -- ex. ARR-2026-000123 / DEP-2026-000045
    sens          sens_courrier NOT NULL,
    type          type_courrier NOT NULL DEFAULT 'lettre',
    date_courrier DATE NOT NULL DEFAULT current_date,
    acteur_type   acteur_courrier,                             -- nature de l'expéditeur/destinataire
    correspondant VARCHAR(240),                                -- expéditeur (arrivée) ou destinataire (départ)
    objet         VARCHAR(300),
    dossier_id    UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    support       support_courrier NOT NULL DEFAULT 'papier',
    statut        statut_courrier NOT NULL DEFAULT 'recu',
    imputation_id UUID REFERENCES utilisateurs(id),            -- personne à qui le courrier est imputé
    document_id   UUID REFERENCES documents(id) ON DELETE SET NULL,  -- pièce numérisée (GED)
    observations  TEXT,
    cree_par      UUID REFERENCES utilisateurs(id),            -- généralement la secrétaire
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_courriers_dossier ON courriers(dossier_id);
CREATE INDEX idx_courriers_sens ON courriers(sens);
CREATE INDEX idx_courriers_date ON courriers(date_courrier);

-- =====================================================================
--  COMPTES DU CABINET & MOYENS DE PAIEMENT
--  Le cabinet dispose de plusieurs comptes (CARPA, fonctionnement,
--  mobile money par opérateur, virements étrangers). Chaque encaissement
--  ou dépense précise son moyen de paiement et le compte concerné.
-- =====================================================================
CREATE TYPE type_compte AS ENUM ('carpa','fonctionnement','especes','mobile_money','virement_etranger');
CREATE TYPE operateur_mobile AS ENUM ('orange_money','moov_money','wave','sama_money','autre');

CREATE TABLE comptes_bancaires (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    intitule   VARCHAR(160) NOT NULL,
    type       type_compte NOT NULL,
    banque     VARCHAR(120),                 -- ex. BDM sa
    numero     VARCHAR(60),                  -- référence / n° de compte
    operateur  operateur_mobile,             -- si compte mobile money
    actif      BOOLEAN NOT NULL DEFAULT TRUE,
    cree_le    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Encaissements : préciser le moyen de paiement et le compte destinataire.
ALTER TABLE paiements ADD COLUMN compte_id UUID REFERENCES comptes_bancaires(id);
ALTER TABLE paiements ADD COLUMN verse_au_compte BOOLEAN NOT NULL DEFAULT TRUE;  -- argent effectivement versé au compte ?

-- =====================================================================
--  DÉPENSES & CHARGES (fixes et ponctuelles) · PETITE CAISSE · VIGNETTES
-- =====================================================================
CREATE TYPE type_depense AS ENUM ('fixe','ponctuelle');
CREATE TYPE categorie_depense AS ENUM
  ('loyer','eau','electricite','nettoyage','carburant','telephonie','internet',
   'consommables','fournitures','deplacement','hebergement','restauration',
   'entretien','vignette_plaidoirie','frais_procedure','autre');

CREATE TABLE dotations_petite_caisse (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mois             DATE NOT NULL,                        -- 1er du mois concerné
    montant_alloue   NUMERIC(14,0) NOT NULL DEFAULT 0,     -- FCFA
    administrateur_id UUID REFERENCES utilisateurs(id),
    cree_le          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (mois)
);

CREATE TABLE depenses (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type           type_depense NOT NULL,
    categorie      categorie_depense NOT NULL DEFAULT 'autre',
    libelle        VARCHAR(240) NOT NULL,
    montant        NUMERIC(14,0) NOT NULL DEFAULT 0,        -- FCFA
    date_depense   DATE NOT NULL DEFAULT current_date,
    mode_paiement  mode_paiement,
    compte_id      UUID REFERENCES comptes_bancaires(id),
    petite_caisse  BOOLEAN NOT NULL DEFAULT FALSE,          -- dépense sur petite caisse
    justificatif   BOOLEAN NOT NULL DEFAULT FALSE,          -- pièce justificative disponible
    document_id    UUID REFERENCES documents(id) ON DELETE SET NULL,
    refacturable_client BOOLEAN NOT NULL DEFAULT FALSE,     -- débours refacturable
    dossier_id     UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_depenses_date ON depenses(date_depense);
CREATE INDEX idx_depenses_type ON depenses(type);
CREATE INDEX idx_depenses_dossier ON depenses(dossier_id);

-- Vignettes / droits de plaidoirie (10 000 FCFA l'unité, à la charge du client).
-- Mouvements de stock : achat (approvisionnement) / utilisation (par dossier).
CREATE TABLE vignettes_plaidoirie (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mouvement      VARCHAR(12) NOT NULL CHECK (mouvement IN ('achat','utilisation')),
    quantite       INTEGER NOT NULL CHECK (quantite > 0),
    montant_unitaire NUMERIC(14,0) NOT NULL DEFAULT 10000,
    dossier_id     UUID REFERENCES dossiers(id) ON DELETE SET NULL,  -- pour une utilisation
    refacturee     BOOLEAN NOT NULL DEFAULT FALSE,
    date_mouvement DATE NOT NULL DEFAULT current_date,
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Vue : stock de vignettes (achats - utilisations)
CREATE VIEW v_stock_vignettes AS
SELECT COALESCE(SUM(quantite) FILTER (WHERE mouvement='achat'),0)
     - COALESCE(SUM(quantite) FILTER (WHERE mouvement='utilisation'),0) AS stock
FROM vignettes_plaidoirie;

-- =====================================================================
--  RÔLE D'AUDIENCE — enrichissements (instructions, suivi du CR, alertes)
-- =====================================================================
ALTER TABLE audiences ADD COLUMN instructions TEXT;            -- consignes à l'avocat qui se rend à l'audience
ALTER TABLE audiences ADD COLUMN cr_redige BOOLEAN NOT NULL DEFAULT FALSE;  -- compte rendu d'audience fait ?
ALTER TABLE audiences ADD COLUMN cr_date TIMESTAMPTZ;
ALTER TABLE audiences ADD COLUMN urgente BOOLEAN NOT NULL DEFAULT FALSE;    -- dossier de dernière minute
-- Une alerte est levée par l'application lorsque cr_redige = FALSE après la date d'audience
-- (CR ou motif de renvoi omis), et pour toute audience urgente à échéance très proche.

-- =====================================================================
--  COMPTE RENDU AU CLIENT (lettre émise par le secrétariat)
-- =====================================================================
CREATE TYPE statut_cr_client AS ENUM ('brouillon','a_signer','signe','envoye');

CREATE TABLE lettres_cr_client (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id  UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    audience_id UUID REFERENCES audiences(id) ON DELETE SET NULL,
    client_id   UUID REFERENCES clients(id),
    objet       VARCHAR(240),
    contenu     TEXT,
    statut      statut_cr_client NOT NULL DEFAULT 'brouillon',
    document_id UUID REFERENCES documents(id) ON DELETE SET NULL,   -- lettre générée
    date_cr     DATE NOT NULL DEFAULT current_date,
    cree_par    UUID REFERENCES utilisateurs(id),
    cree_le     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_crclient_dossier ON lettres_cr_client(dossier_id);

-- =====================================================================
--  PRO BONO — dossiers gracieux (quota par associé)
-- =====================================================================
ALTER TABLE dossiers ADD COLUMN pro_bono BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dossiers ADD COLUMN frais_procedure NUMERIC(14,0) DEFAULT 0;  -- ex. 45 000 FCFA obligatoires même en pro bono (MAJ 23/07/2026)
-- Règle de gestion (appliquée par l'application) : 2 dossiers pro bono / mois / associé,
-- non reportables ; au-delà, facturation obligatoire.

-- =====================================================================
--  CIRCUIT DE VALIDATION DES DÉPENSES (soumission → validation → décaissement)
--  Toute dépense est soumise par l'administrateur, validée/autorisée par un
--  gérant, puis décaissée par la comptabilité. Les trois étapes sont visibles.
-- =====================================================================
CREATE TYPE statut_depense AS ENUM ('soumise','validee','rejetee','decaissee');

ALTER TABLE depenses ADD COLUMN statut statut_depense NOT NULL DEFAULT 'soumise';
ALTER TABLE depenses ADD COLUMN recurrente BOOLEAN NOT NULL DEFAULT FALSE;  -- charge fixe récurrente (validée une fois)
ALTER TABLE depenses ADD COLUMN soumis_par UUID REFERENCES utilisateurs(id);
ALTER TABLE depenses ADD COLUMN valide_par UUID REFERENCES utilisateurs(id);   -- gérant / co-gérant
ALTER TABLE depenses ADD COLUMN valide_le TIMESTAMPTZ;
ALTER TABLE depenses ADD COLUMN motif_rejet TEXT;
ALTER TABLE depenses ADD COLUMN decaisse_par UUID REFERENCES utilisateurs(id); -- comptabilité
ALTER TABLE depenses ADD COLUMN decaisse_le TIMESTAMPTZ;
-- Recommandation : les charges fixes récurrentes (recurrente = true) sont validées
-- une seule fois (engagement) puis exécutées automatiquement ; les dépenses
-- ponctuelles suivent le circuit complet à chaque fois.

-- =====================================================================
--  GESTION & ÉVOLUTION DES ACCÈS (délégations, changements temporaires/permanents)
--  L'identité de chaque utilisateur (nom, prénom, code, e-mail, rôle) et toutes
--  ses actions sont déjà tracées (table journal_audit). Ci-dessous : la possibilité
--  de faire évoluer un accès (promotion) ou d'accorder un accès temporaire/permanent.
-- =====================================================================
CREATE TYPE portee_delegation AS ENUM ('temporaire','permanent');

CREATE TABLE delegations_acces (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    accorde_par   UUID REFERENCES utilisateurs(id),        -- associé / direction
    portee        portee_delegation NOT NULL DEFAULT 'temporaire',
    description   VARCHAR(240) NOT NULL,                   -- ex. « accès facturation », « rôle associé »
    -- action_code (09/10/2026) : optionnel — pas de FK (le catalogue des 80
    -- actions vit dans backend/src/permissions.js, pas en base, même
    -- convention que permissions_role.action_code ci-dessous). Si renseigné,
    -- la délégation devient RÉELLEMENT effective pour cette action précise
    -- pendant sa période (voir permissions.js estAutorise()) — avant cette
    -- évolution, une délégation était purement déclarative (description en
    -- texte libre, aucun effet sur le contrôle d'accès réel).
    action_code   VARCHAR(80),
    date_debut    DATE NOT NULL DEFAULT current_date,
    date_fin      DATE,                                    -- nul si permanent
    motif         TEXT,
    actif         BOOLEAN NOT NULL DEFAULT TRUE,
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_deleg_user ON delegations_acces(utilisateur_id);

-- =====================================================================
--  RÉFÉRENCEMENT DES DOSSIERS & REPRISE DU PAPIER
-- =====================================================================
-- La référence des dossiers (colonne dossiers.numero) suit une formule paramétrable
-- (voir « Guide de référencement des dossiers »). On conserve l'ancienne référence.
ALTER TABLE dossiers ADD COLUMN reference_ancienne VARCHAR(80);   -- ex. 0048/26-12-2017/MDJ
ALTER TABLE dossiers ADD COLUMN support VARCHAR(20) DEFAULT 'numerique'; -- papier / numerique / mixte
ALTER TABLE dossiers ADD COLUMN etiquette_imprimee BOOLEAN NOT NULL DEFAULT FALSE; -- étiquette pré-référencée éditée
ALTER TABLE dossiers ADD COLUMN couleur_chemise VARCHAR(20);      -- déduite de la matière (voir codes_matiere)

-- Référentiel des codes de matière (type, libellé, couleur de chemise).
-- Paramétrable : sert au référencement automatique et au code couleur physique.
CREATE TABLE codes_matiere (
    code     VARCHAR(6) NOT NULL,             -- ex. CIV, COM, AFF…
    type     pole_cabinet NOT NULL,           -- conseil / contentieux
    libelle  VARCHAR(120) NOT NULL,
    couleur  VARCHAR(20),                      -- rouge, jaune, bleu, vert, orange, violet, gris
    PRIMARY KEY (code, type)                   -- ex. SOC existe en contentieux ET en conseil
);
INSERT INTO codes_matiere (code, type, libelle, couleur) VALUES
  ('PEN','contentieux','Pénal','rouge'),
  ('CIV','contentieux','Civil','jaune'),
  ('FAM','contentieux','Famille','jaune'),
  ('COM','contentieux','Commercial','bleu'),
  ('OHA','contentieux','OHADA / affaires','bleu'),
  ('SOC','contentieux','Social / travail','vert'),
  ('FON','contentieux','Foncier','orange'),
  ('IMM','contentieux','Immobilier','orange'),
  ('ADM','contentieux','Administratif','violet'),
  ('FIS','contentieux','Fiscal','violet'),
  ('ARB','contentieux','Arbitrage / CCJA','violet'),
  ('NUM','contentieux','Numérique / NTIC','gris'),
  ('AUT','contentieux','Autre','gris'),
  ('AFF','conseil','Droit des affaires','gris'),
  ('DDG','conseil','Due diligence','gris'),
  ('AVI','conseil','Avis / consultation','gris'),
  ('SOC','conseil','Sociétés','gris'),
  ('FIN','conseil','Financement de projet','gris'),
  ('FOR','conseil','Formalités','gris'),
  ('BAN','conseil','Bancaire / sûretés','gris'),
  ('MIN','conseil','Minier','gris');
-- Note : le code SOC existe en contentieux (Social) et en conseil (Sociétés) ; il est
-- distingué par le type. La couleur du dossier découle de (type, matière).

-- =====================================================================
--  AFFAIRES, DOSSIERS LIÉS & INSTANCES
--  Principe : chaque dossier garde une RÉFÉRENCE UNIQUE et STABLE. Une AFFAIRE
--  regroupe des dossiers liés (volet conseil + contentieux, procédures
--  parallèles, dossiers d'un même groupe) — pour les voir ensemble sans
--  fusionner les références. Les instances d'un même dossier (1re instance,
--  appel, cassation) sont suivies via la phase et la table « instances »
--  (chaque degré ayant son propre numéro de rôle / RG).
-- =====================================================================
CREATE TYPE degre_instance AS ENUM
  ('premiere_instance','appel','cassation','opposition','refere','execution','autre');

CREATE TABLE affaires (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reference   VARCHAR(40) UNIQUE,             -- référence d'affaire (optionnelle)
    intitule    VARCHAR(240) NOT NULL,
    client_id   UUID REFERENCES clients(id),
    cree_le     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Rattachement d'un dossier à une affaire (regroupement) et sous-dossier (volet).
ALTER TABLE dossiers ADD COLUMN affaire_id UUID REFERENCES affaires(id) ON DELETE SET NULL;
ALTER TABLE dossiers ADD COLUMN dossier_parent_id UUID REFERENCES dossiers(id) ON DELETE SET NULL;
CREATE INDEX idx_dossiers_affaire ON dossiers(affaire_id);

-- Instances d'un même dossier (1re instance, appel, cassation…) avec RG propre.
CREATE TABLE instances (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id   UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    degre        degre_instance NOT NULL DEFAULT 'premiere_instance',
    juridiction  VARCHAR(160),
    numero_role  VARCHAR(60),                   -- n° de rôle / RG propre à l'instance
    date_debut   DATE,
    decision     TEXT,
    cree_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_instances_dossier ON instances(dossier_id);

-- =====================================================================
--  POINTAGE / PRÉSENCES DES SALARIÉS (temps de travail)
--  Distinct du timesheet (temps facturable par dossier) : suivi des heures de
--  présence de chaque membre (journalier / mensuel).
-- =====================================================================
CREATE TABLE presences (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    date_jour     DATE NOT NULL DEFAULT current_date,
    heure_arrivee TIME,
    heure_depart  TIME,
    heures        NUMERIC(5,2),                            -- calculé ou saisi
    source        VARCHAR(20) DEFAULT 'saisie',           -- saisie / badge / pointeuse
    observations  TEXT,
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (utilisateur_id, date_jour)
);
CREATE INDEX idx_presences_user ON presences(utilisateur_id);
CREATE INDEX idx_presences_date ON presences(date_jour);

CREATE VIEW v_heures_mensuelles AS
SELECT utilisateur_id, date_trunc('month', date_jour) AS mois,
       COALESCE(SUM(heures),0) AS total_heures, COUNT(*) AS jours_pointes
FROM presences GROUP BY utilisateur_id, date_trunc('month', date_jour);

-- ---------------------------------------------------------------------
--  Listes de valeurs PARAMÉTRABLES (menus déroulants du cabinet).
--  Principe transversal : chaque liste de choix « métier » est éditable
--  par la direction (ajout d'options), porte un ordre et un indicateur
--  actif/inactif (on désactive au lieu de supprimer, pour la traçabilité),
--  et comprend TOUJOURS une entrée « autre » ; lorsqu'elle est choisie,
--  l'utilisateur saisit une description libre dans le champ observations /
--  precision de l'enregistrement concerné.
--  (Généralise la table motifs_renvoi déjà présente.)
-- ---------------------------------------------------------------------
CREATE TABLE listes_valeurs (
    id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    domaine   VARCHAR(50) NOT NULL,        -- ex. resultat_audience, type_courrier…
    code      VARCHAR(50) NOT NULL,        -- valeur technique
    libelle   VARCHAR(160) NOT NULL,       -- libellé affiché
    ordre     INT NOT NULL DEFAULT 0,      -- ordre d'affichage
    actif     BOOLEAN NOT NULL DEFAULT TRUE,
    systeme   BOOLEAN NOT NULL DEFAULT FALSE,  -- valeur socle (non supprimable)
    cree_par  UUID REFERENCES utilisateurs(id),
    cree_le   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (domaine, code)
);
CREATE INDEX idx_listes_domaine ON listes_valeurs(domaine, actif, ordre);

-- Valeurs par défaut (extensibles par la direction) — chaque domaine finit par « autre »
INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('resultat_audience','renvoi','Renvoi',1,TRUE),
 ('resultat_audience','delibere','Mise en délibéré',2,TRUE),
 ('resultat_audience','plaide','Affaire plaidée',3,TRUE),
 ('resultat_audience','radiation','Radiation',4,TRUE),
 ('resultat_audience','jonction','Jonction de procédures',5,FALSE),
 ('resultat_audience','disjonction','Disjonction',6,FALSE),
 ('resultat_audience','sursis','Sursis à statuer',7,FALSE),
 ('resultat_audience','desistement','Désistement',8,FALSE),
 ('resultat_audience','conciliation','Conciliation / médiation',9,FALSE),
 ('resultat_audience','incompetence','Incompétence',10,FALSE),
 ('resultat_audience','reouverture','Réouverture des débats',11,FALSE),
 ('resultat_audience','comparution_perso','Comparution personnelle ordonnée',12,FALSE),
 ('resultat_audience','expertise','Expertise ordonnée',13,FALSE),
 ('resultat_audience','mise_en_etat','Audience de mise en état',14,FALSE),
 ('resultat_audience','retenue','Affaire retenue',15,FALSE),
 ('resultat_audience','autre','Autre (préciser)',99,TRUE),
 ('motif_renvoi','depot_conclusions','Dépôt de conclusions',1,TRUE),
 ('motif_renvoi','repliques','Répliques de la partie adverse',2,TRUE),
 ('motif_renvoi','production_pieces','Production / communication de pièces',3,TRUE),
 ('motif_renvoi','nouveau_conseil','Constitution d''un nouveau conseil',4,FALSE),
 ('motif_renvoi','comparution','Comparution des parties',5,FALSE),
 ('motif_renvoi','absence_partie','Absence / défaut d''une partie',6,FALSE),
 ('motif_renvoi','accord_parties','Renvoi d''un commun accord',7,FALSE),
 ('motif_renvoi','regularisation','Régularisation de la procédure',8,FALSE),
 ('motif_renvoi','assignation','Assignation / réassignation',9,FALSE),
 ('motif_renvoi','indisponibilite','Indisponibilité de la juridiction',10,FALSE),
 ('motif_renvoi','autre','Autre (préciser)',99,TRUE),
 ('instruction_audience','lettre_constitution','Déposer la lettre de constitution',1,TRUE),
 ('instruction_audience','demande_renvoi','Demander un renvoi (dépôt de conclusions)',2,TRUE),
 ('instruction_audience','mise_delibere','Solliciter la mise en délibéré',3,TRUE),
 ('instruction_audience','retour_assignation','Retour de l''assignation',4,FALSE),
 ('instruction_audience','comparaitre','Comparaître / représenter',5,FALSE),
 ('instruction_audience','deposer_conclusions','Déposer des conclusions',6,FALSE),
 ('instruction_audience','plaider','Plaider',7,FALSE),
 ('instruction_audience','verser_pieces','Verser des pièces',8,FALSE),
 ('instruction_audience','prendre_date','Prendre date',9,FALSE),
 ('instruction_audience','autre','Autre (préciser)',99,TRUE),
 ('type_courrier','lettre','Lettre',1,TRUE),
 ('type_courrier','acte_huissier','Acte d''huissier',2,TRUE),
 ('type_courrier','acte_notaire','Acte de notaire',3,TRUE),
 ('type_courrier','decision_justice','Décision de justice',4,TRUE),
 ('type_courrier','conclusions','Conclusions',5,FALSE),
 ('type_courrier','requete','Requête',6,FALSE),
 ('type_courrier','assignation','Assignation',7,FALSE),
 ('type_courrier','notification','Notification',8,FALSE),
 ('type_courrier','convocation','Convocation',9,FALSE),
 ('type_courrier','courrier_officiel','Courrier officiel',10,FALSE),
 ('type_courrier','administratif','Courrier administratif',11,FALSE),
 ('type_courrier','autre','Autre (préciser)',99,TRUE),
 ('nature_correspondant','client','Client',1,TRUE),
 ('nature_correspondant','confrere','Confrère',2,TRUE),
 ('nature_correspondant','huissier','Huissier',3,TRUE),
 ('nature_correspondant','notaire','Notaire',4,TRUE),
 ('nature_correspondant','juridiction','Juridiction',5,TRUE),
 ('nature_correspondant','administration','Administration',6,TRUE),
 ('nature_correspondant','expert','Expert',7,FALSE),
 ('nature_correspondant','banque','Banque',8,FALSE),
 ('nature_correspondant','partie_adverse','Partie adverse',9,FALSE),
 ('nature_correspondant','autre','Autre (préciser)',99,TRUE),
 ('categorie_depense','loyer','Loyer',1,TRUE),
 ('categorie_depense','eau','Eau',2,TRUE),
 ('categorie_depense','electricite','Électricité',3,TRUE),
 ('categorie_depense','nettoyage','Nettoyage',4,FALSE),
 ('categorie_depense','carburant','Carburant',5,FALSE),
 ('categorie_depense','telephonie','Téléphonie',6,FALSE),
 ('categorie_depense','internet','Internet',7,FALSE),
 ('categorie_depense','consommables','Consommables',8,FALSE),
 ('categorie_depense','fournitures','Fournitures',9,FALSE),
 ('categorie_depense','deplacement','Déplacement (billets)',10,FALSE),
 ('categorie_depense','hebergement','Hébergement',11,FALSE),
 ('categorie_depense','restauration','Restauration',12,FALSE),
 ('categorie_depense','entretien','Entretien',13,FALSE),
 ('categorie_depense','vignette_plaidoirie','Vignette de plaidoirie',14,FALSE),
 ('categorie_depense','frais_procedure','Frais de procédure',15,FALSE),
 ('categorie_depense','mission','Frais de mission',16,FALSE),
 ('categorie_depense','autre','Autre (préciser)',99,TRUE),
 ('mode_honoraires','forfait','Forfait',1,TRUE),
 ('mode_honoraires','temps_passe','Temps passé',2,TRUE),
 ('mode_honoraires','success_fee','Success fee',3,TRUE),
 ('mode_honoraires','abonnement','Abonnement',4,TRUE),
 ('mode_honoraires','consultation','Consultation ponctuelle',5,TRUE),
 ('mode_honoraires','mixte','Mixte',6,FALSE),
 ('mode_honoraires','autre','Autre (préciser)',99,TRUE),
 ('type_conge','annuel','Congés annuels',1,TRUE),
 ('type_conge','maladie','Maladie',2,TRUE),
 ('type_conge','maternite','Maternité / paternité',3,TRUE),
 ('type_conge','exceptionnel','Absence exceptionnelle',4,FALSE),
 ('type_conge','formation','Formation',5,FALSE),
 ('type_conge','sans_solde','Sans solde',6,FALSE),
 ('type_conge','autre','Autre (préciser)',99,TRUE),
 ('motif_delegation','remplacement','Remplacement',1,TRUE),
 ('motif_delegation','conge','Congé',2,TRUE),
 ('motif_delegation','surcroit','Surcroît d''activité',3,FALSE),
 ('motif_delegation','mission','Mission spécifique',4,FALSE),
 ('motif_delegation','promotion','Promotion / évolution',5,FALSE),
 ('motif_delegation','autre','Autre (préciser)',99,TRUE),
 ('type_evenement','audience','Audience',1,TRUE),
 ('type_evenement','echeance','Échéance',2,TRUE),
 ('type_evenement','delai_recours','Délai de recours',3,TRUE),
 ('type_evenement','prescription','Prescription',4,TRUE),
 ('type_evenement','rdv','Rendez-vous',5,FALSE),
 ('type_evenement','relance','Relance client',6,FALSE),
 ('type_evenement','formalite','Formalité',7,FALSE),
 ('type_evenement','autre','Autre (préciser)',99,TRUE);

-- Domaines complémentaires (échéances administratives récurrentes)
INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('categorie_echeance','fiscale','Fiscale',1,TRUE),
 ('categorie_echeance','sociale','Sociale',2,TRUE),
 ('categorie_echeance','ordinale','Ordinale (Ordre / Barreau)',3,TRUE),
 ('categorie_echeance','assurance','Assurance',4,FALSE),
 ('categorie_echeance','contrat','Contrat / abonnement',5,FALSE),
 ('categorie_echeance','rh','Ressources humaines',6,FALSE),
 ('categorie_echeance','autre','Autre (préciser)',99,TRUE),
 ('periodicite','mensuelle','Mensuelle',1,TRUE),
 ('periodicite','trimestrielle','Trimestrielle',2,TRUE),
 ('periodicite','semestrielle','Semestrielle',3,FALSE),
 ('periodicite','annuelle','Annuelle',4,TRUE),
 ('periodicite','ponctuelle','Ponctuelle',5,TRUE);

-- Champ de précision libre pour les valeurs « Autre » (là où il manquait)
ALTER TABLE depenses     ADD COLUMN IF NOT EXISTS precision TEXT;   -- si catégorie = autre
ALTER TABLE audiences    ADD COLUMN IF NOT EXISTS resultat_autre TEXT;  -- si résultat = autre (sinon observations)

-- ---------------------------------------------------------------------
--  Échéances administratives RÉCURRENTES du cabinet (hors dossier).
--  Obligations fiscales (TVA, IS, patente…), sociales (INPS, AMO, ITS),
--  ordinales (cotisation à l'Ordre), assurances (RC pro), contrats/
--  abonnements et échéances RH (fin d'essai, CDD, visite médicale).
--  L'application régénère la prochaine occurrence selon la périodicité
--  et déclenche des alertes J-… au responsable. Elle NE calcule PAS
--  l'impôt : elle rappelle l'échéance (voir principe « le comptable
--  calcule et déclare »).
-- ---------------------------------------------------------------------
CREATE TABLE echeances_administratives (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    categorie      VARCHAR(30) NOT NULL DEFAULT 'fiscale',   -- listes_valeurs('categorie_echeance')
    libelle        VARCHAR(200) NOT NULL,                    -- ex. « Déclaration TVA »
    periodicite    VARCHAR(20) NOT NULL DEFAULT 'mensuelle', -- listes_valeurs('periodicite')
    jour_echeance  INT,                                      -- jour du mois (ex. 15) si périodique
    prochaine_date DATE NOT NULL,                            -- prochaine occurrence
    responsable_id UUID REFERENCES utilisateurs(id),         -- comptable / administrateur
    montant_estime NUMERIC(14,0),                            -- FCFA, indicatif
    rappel_jours   INT[] NOT NULL DEFAULT '{15,7,1,0}',      -- alertes J-…
    statut         VARCHAR(20) NOT NULL DEFAULT 'a_faire',   -- a_faire / declare / paye / en_retard
    reference_ext  VARCHAR(120),                             -- n° NIF, matricule INPS, police d'assurance…
    actif          BOOLEAN NOT NULL DEFAULT TRUE,
    observations   TEXT,                                     -- description si catégorie = autre
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_echeances_admin_date ON echeances_administratives(prochaine_date, actif);
CREATE INDEX idx_echeances_admin_cat  ON echeances_administratives(categorie);

-- Obligations récurrentes — périodicités et échéances vérifiées auprès de la DGI Mali et de l'INPS
-- (juillet 2026 ; montants à renseigner par le cabinet ; à revalider chaque année / loi de finances).
INSERT INTO echeances_administratives (categorie, libelle, periodicite, jour_echeance, prochaine_date, statut, observations) VALUES
 ('fiscale','Déclaration & paiement de la TVA (18%)','mensuelle',15,
   date_trunc('month',current_date)+interval '1 month 14 day','a_faire',
   'Au plus tard le 15 du mois suivant les opérations (DGI Mali).'),
 ('sociale','Cotisations sociales INPS (parts patronale + salariale)','mensuelle',15,
   date_trunc('month',current_date)+interval '1 month 14 day','a_faire',
   'Dans les 15 jours suivant le mois si effectif >= 10 salaries ; TRIMESTRIELLE (15 j. apres le trimestre) si < 10 salaries — a ajuster selon l''effectif (INPS).'),
 ('sociale','Impôt sur les traitements et salaires (ITS)','mensuelle',15,
   date_trunc('month',current_date)+interval '1 month 14 day','a_faire',
   'Retenue a la source reversee au plus tard le 15 du mois suivant (DGI Mali).'),
 ('fiscale','Acomptes provisionnels Impôt sur les Sociétés (IS)','trimestrielle',NULL,
   date_trunc('year',current_date)+interval '10 month 29 day','a_faire',
   'Trois acomptes egaux : 31 mars, 31 juillet, 30 novembre ; solde a la declaration de resultat (DGI Mali).'),
 ('fiscale','Contribution des patentes','annuelle',NULL,
   date_trunc('year',current_date)+interval '1 year 3 month 29 day','a_faire',
   'Avant le 1er mai (patente synthetique : au plus tard 31 mars ; autres : 30 avril — a confirmer chaque annee).'),
 ('ordinale','Cotisation à l''Ordre des avocats du Mali','annuelle',NULL,
   date_trunc('year',current_date)+interval '1 year','a_faire',
   'Date fixee par l''Ordre / le Barreau.'),
 ('assurance','Assurance responsabilité civile professionnelle','annuelle',NULL,
   date_trunc('year',current_date)+interval '1 year','a_faire',
   'A la date d''echeance du contrat.');

-- ---------------------------------------------------------------------
--  Bulletins de paie — OPTION LÉGÈRE (archivage + suivi + export).
--  Le calcul officiel et les déclarations sociales (INPS, AMO, ITS)
--  restent HORS application : JURIA alimente et exporte, le comptable
--  calcule et déclare. Montants stockés à titre indicatif.
-- ---------------------------------------------------------------------
CREATE TABLE bulletins_paie (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id   UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    mois             DATE NOT NULL,                       -- 1er du mois concerné
    salaire_brut     NUMERIC(14,2),
    salaire_net      NUMERIC(14,2),
    cotisations_salariales NUMERIC(14,2),                 -- indicatif
    cotisations_patronales NUMERIC(14,2),                 -- indicatif
    primes           NUMERIC(14,2),
    document_id      UUID REFERENCES documents(id),       -- bulletin PDF archivé (GED)
    verse_le         DATE,
    observations     TEXT,
    cree_par         UUID REFERENCES utilisateurs(id),
    cree_le          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (utilisateur_id, mois)
);
CREATE INDEX idx_bulletins_user ON bulletins_paie(utilisateur_id);
CREATE INDEX idx_bulletins_mois ON bulletins_paie(mois);

-- Domaines complémentaires pour les 3 options
INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('type_original','titre_propriete','Titre de propriété',1,FALSE),
 ('type_original','contrat','Contrat original',2,FALSE),
 ('type_original','piece_identite','Pièce d''identité',3,FALSE),
 ('type_original','acte_notarie','Acte notarié',4,FALSE),
 ('type_original','decision_justice','Décision de justice (grosse/expédition)',5,FALSE),
 ('type_original','statuts','Statuts / RCCM',6,FALSE),
 ('type_original','cheque_effet','Chèque / effet de commerce',7,FALSE),
 ('type_original','autre','Autre (préciser)',99,TRUE),
 ('type_contrat','cdi','CDI',1,TRUE),
 ('type_contrat','cdd','CDD',2,TRUE),
 ('type_contrat','collaboration','Contrat de collaboration',3,TRUE),
 ('type_contrat','stage','Convention de stage',4,TRUE),
 ('type_contrat','prestation','Prestation de service',5,FALSE),
 ('type_contrat','autre','Autre (préciser)',99,TRUE);

-- ---------------------------------------------------------------------
--  OPTION 1 — Originaux & pièces confiés par le client (à restituer).
--  Registre des documents originaux remis au cabinet, avec obligation
--  de restitution en fin de dossier (évite les litiges).
-- ---------------------------------------------------------------------
CREATE TABLE originaux_confies (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id      UUID REFERENCES clients(id) ON DELETE SET NULL,
    dossier_id     UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    type_piece     VARCHAR(40),                          -- listes_valeurs('type_original')
    description    VARCHAR(300) NOT NULL,
    recu_le        DATE NOT NULL DEFAULT current_date,
    recu_par       UUID REFERENCES utilisateurs(id),
    emplacement    VARCHAR(160),                         -- coffre, armoire, dossier physique…
    restitue       BOOLEAN NOT NULL DEFAULT FALSE,
    restitue_le    DATE,
    restitue_a     VARCHAR(200),                         -- personne à qui l'original a été remis
    observations   TEXT,
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_originaux_client  ON originaux_confies(client_id);
CREATE INDEX idx_originaux_dossier ON originaux_confies(dossier_id);
CREATE INDEX idx_originaux_restit  ON originaux_confies(restitue);

-- ---------------------------------------------------------------------
--  OPTION 2 — Alertes RH sur le personnel (échéances liées au contrat).
--  Champs ajoutés aux utilisateurs ; surfacés en alertes (vue ci-dessous).
-- ---------------------------------------------------------------------
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS type_contrat        VARCHAR(30); -- listes_valeurs('type_contrat')
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS date_debut          DATE;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS date_fin_essai      DATE;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS date_fin_contrat    DATE;  -- CDD / échéance
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS date_visite_medicale DATE; -- prochaine visite

-- Vue : échéances RH à venir (fin d'essai, fin de contrat, visite médicale)
CREATE VIEW v_echeances_rh AS
SELECT id AS utilisateur_id, prenom, nom, 'fin_essai'::text AS type_echeance, date_fin_essai AS echeance
  FROM utilisateurs WHERE actif AND date_fin_essai IS NOT NULL
UNION ALL
SELECT id, prenom, nom, 'fin_contrat', date_fin_contrat
  FROM utilisateurs WHERE actif AND date_fin_contrat IS NOT NULL
UNION ALL
SELECT id, prenom, nom, 'visite_medicale', date_visite_medicale
  FROM utilisateurs WHERE actif AND date_visite_medicale IS NOT NULL;

-- ---------------------------------------------------------------------
--  OPTION 3 — Rappels de renouvellement KYC (pièces client expirées/à venir).
--  S'appuie sur client_pieces_kyc.date_expiration (déjà présent).
-- ---------------------------------------------------------------------
CREATE VIEW v_kyc_a_renouveler AS
SELECT k.id AS piece_id, k.client_id, c.type AS type_client,
       COALESCE(c.denomination, c.nom) AS client, k.libelle, k.date_expiration,
       (k.date_expiration - current_date) AS jours_restants
FROM client_pieces_kyc k
JOIN clients c ON c.id = k.client_id
WHERE k.date_expiration IS NOT NULL
  AND k.date_expiration <= current_date + INTERVAL '60 day';

-- =====================================================================
--  MISE À JOUR 23/07/2026
--  Facturation légale · charges cabinet vs débours client · courrier
--  (description) · rôle enrichi · planning des diligences · rétrocessions
-- =====================================================================

-- ---- Domaines de listes complémentaires ----
INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('nature_procedure','annulation_vente','Annulation de vente',1,FALSE),
 ('nature_procedure','recouvrement','Recouvrement de créance',2,FALSE),
 ('nature_procedure','dommages_interets','Réclamation de droits & dommages-intérêts',3,FALSE),
 ('nature_procedure','escroquerie','Escroquerie',4,FALSE),
 ('nature_procedure','abus_confiance','Abus de confiance',5,FALSE),
 ('nature_procedure','divorce','Divorce / droit de la famille',6,FALSE),
 ('nature_procedure','succession','Succession / partage',7,FALSE),
 ('nature_procedure','licenciement','Licenciement / litige social',8,FALSE),
 ('nature_procedure','bail','Bail / expulsion',9,FALSE),
 ('nature_procedure','execution','Exécution / saisie',10,FALSE),
 ('nature_procedure','autre','Autre (préciser)',99,TRUE),
 ('type_diligence','audition_juridiction','Audition / assistance en juridiction',1,FALSE),
 ('type_diligence','enquete','Assistance en unité d''enquête (police, gendarmerie)',2,FALSE),
 ('type_diligence','formalite','Formalité (greffe, RCCM, notaire…)',3,FALSE),
 ('type_diligence','diligence','Diligence / démarche',4,FALSE),
 ('type_diligence','rendez_vous','Rendez-vous client / partenaire',5,FALSE),
 ('type_diligence','expertise','Assistance à expertise',6,FALSE),
 ('type_diligence','autre','Autre (préciser)',99,TRUE),
 ('ligne_facture','honoraire','Honoraires',1,TRUE),
 ('ligne_facture','frais','Frais',2,TRUE),
 ('ligne_facture','debours','Débours (avancés pour le client)',3,TRUE),
 ('ligne_facture','provision','Provision (à déduire)',4,TRUE),
 ('categorie_depense','huissier','Frais d''huissier (débours client)',20,FALSE),
 ('categorie_depense','notaire','Frais de notaire (débours client)',21,FALSE),
 ('categorie_depense','formalites','Formalités / greffe (débours client)',22,FALSE),
 ('categorie_depense','diligences','Diligences (débours client)',23,FALSE),
 ('categorie_depense','consignation','Consignation (débours client)',24,FALSE),
 ('categorie_depense','voyage_avocat','Voyage de l''avocat',25,FALSE),
 ('categorie_depense','hotel','Hébergement / hôtel',26,FALSE);

-- ---- Courrier : colonne description (en plus de « Autre » dans les listes) ----
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS description TEXT;  -- précision libre à côté du correspondant / de la partie

-- ---- Rôle d'audience enrichi ----
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS heure             TIME;                  -- heure de l'audience (important)
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS nature_procedure  VARCHAR(60);           -- listes_valeurs('nature_procedure')
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS nature_precision  TEXT;                  -- si nature = autre
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS nouveau_role      BOOLEAN DEFAULT TRUE;  -- nouveau dans le rôle ou dossier déjà ancien
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS audience_prec_id  UUID REFERENCES audiences(id);  -- audience précédente (chaînage)
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS dernier_motif_id  UUID REFERENCES motifs_renvoi(id); -- dernier motif de renvoi connu
-- Contrôle de cohérence (app) : à l'émission du rôle, si dernier_motif_id diffère du motif
-- réellement saisi au retour d'audience précédent, lever une alerte de cohérence.
-- 23/09/2026 — motifs_renvoi n'a pas de "code" stable (juste un libellé de
-- catalogue) : "Autre (préciser)" est repéré par correspondance de libellé
-- côté app, même limite que les autres motifs "autre" de ce schéma. Ces 2
-- colonnes portent le texte libre quand ce motif précis est choisi.
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS motif_renvoi_precision   VARCHAR(200); -- si motif_renvoi_id = "Autre (préciser)"
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS dernier_motif_precision  VARCHAR(200); -- idem, reporté depuis l'audience précédente

-- ---- Planning des diligences & assistances (2e « rôle » hebdomadaire) ----
--  Auditions en juridiction, assistances en unité d'enquête, formalités,
--  diligences et rendez-vous à accomplir par les membres, d'une semaine à l'autre.
CREATE TABLE diligences (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type_diligence VARCHAR(40) NOT NULL DEFAULT 'diligence',  -- listes_valeurs('type_diligence')
    type_precision TEXT,                                      -- si type = autre
    dossier_id     UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    membre_id      UUID REFERENCES utilisateurs(id),          -- membre assigné
    date_diligence DATE NOT NULL,
    heure          TIME,
    lieu           VARCHAR(200),                              -- juridiction, unité d'enquête, étude…
    objet          VARCHAR(300),
    statut         VARCHAR(20) NOT NULL DEFAULT 'a_faire',    -- a_faire / fait / reporte / annule
    semaine        DATE,                                      -- lundi de la semaine concernée
    observations   TEXT,
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_diligences_date   ON diligences(date_diligence);
CREATE INDEX idx_diligences_membre ON diligences(membre_id);

-- ---- Paramètres du cabinet (en-tête de facture, mentions légales) ----
CREATE TABLE parametres_cabinet (
    id              INT PRIMARY KEY DEFAULT 1,
    raison_sociale  VARCHAR(200) NOT NULL DEFAULT 'JFC AVOCATS MALI',
    forme           VARCHAR(120) DEFAULT 'Société civile professionnelle d''avocats — Barreau du Mali',
    adresse         TEXT,
    telephone       VARCHAR(80),
    email           VARCHAR(160),
    nif             VARCHAR(60),
    rccm            VARCHAR(60),
    compte_carpa    VARCHAR(120),
    mentions_legales TEXT,                                    -- pied de facture (pénalités de retard, TVA…)
    logo_path       VARCHAR(300),
    CONSTRAINT one_row CHECK (id = 1)
);
INSERT INTO parametres_cabinet (id) VALUES (1) ON CONFLICT DO NOTHING;

-- ---- Facturation : assujettissement TVA du client & enrichissement facture ----
ALTER TABLE clients  ADD COLUMN IF NOT EXISTS assujetti_tva BOOLEAN DEFAULT TRUE;  -- selon localisation (client hors champ = hors Mali/UEMOA)
ALTER TABLE factures ADD COLUMN IF NOT EXISTS type_document VARCHAR(20) NOT NULL DEFAULT 'facture'; -- facture / note_de_frais / avoir
ALTER TABLE factures ADD COLUMN IF NOT EXISTS avec_tva      BOOLEAN NOT NULL DEFAULT TRUE;          -- calculée selon la localisation du client
ALTER TABLE factures ADD COLUMN IF NOT EXISTS motif_exoneration TEXT;                               -- si avec_tva = false
ALTER TABLE factures ADD COLUMN IF NOT EXISTS adresse_facturation TEXT;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS montant_frais   NUMERIC(14,0) NOT NULL DEFAULT 0;      -- frais refacturés
ALTER TABLE factures ADD COLUMN IF NOT EXISTS montant_debours NUMERIC(14,0) NOT NULL DEFAULT 0;      -- débours avancés (hors TVA)
-- Moyen de règlement choisi à l'édition (imprimé comme instruction de paiement sur la facture)
ALTER TABLE factures ADD COLUMN IF NOT EXISTS mode_reglement  mode_paiement;                          -- virement / especes / mobile money / cheque…
ALTER TABLE factures ADD COLUMN IF NOT EXISTS compte_reglement_id UUID REFERENCES comptes_bancaires(id); -- si virement : compte du cabinet à créditer

-- Lignes de facture : honoraires (soumis TVA), frais, débours (avancés pour le client), provision
CREATE TABLE lignes_facture (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    facture_id    UUID NOT NULL REFERENCES factures(id) ON DELETE CASCADE,
    categorie     VARCHAR(20) NOT NULL DEFAULT 'honoraire',  -- listes_valeurs('ligne_facture')
    designation   VARCHAR(300) NOT NULL,
    quantite      NUMERIC(10,2) NOT NULL DEFAULT 1,
    prix_unitaire NUMERIC(14,0) NOT NULL DEFAULT 0,
    montant_ht    NUMERIC(14,0) NOT NULL DEFAULT 0,
    tva_applicable BOOLEAN NOT NULL DEFAULT TRUE,             -- débours : généralement FALSE
    depense_id    UUID REFERENCES depenses(id),              -- lien vers le débours avancé, le cas échéant
    ordre         INT NOT NULL DEFAULT 0
);
CREATE INDEX idx_lignes_facture ON lignes_facture(facture_id);

-- ---- Débours avancés pour le client (à refacturer) ----
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS avance_pour_client BOOLEAN NOT NULL DEFAULT FALSE;  -- le cabinet avance pour le client
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS refacture BOOLEAN NOT NULL DEFAULT FALSE;           -- déjà porté sur une facture

-- Vue : débours à refacturer (avancés, refacturables, pas encore refacturés)
CREATE VIEW v_debours_a_refacturer AS
SELECT d.id, d.dossier_id, d.categorie, d.libelle, d.montant, d.date_depense
FROM depenses d
WHERE d.refacturable_client = TRUE
  AND COALESCE(d.avance_pour_client, FALSE) = TRUE
  AND COALESCE(d.refacture, FALSE) = FALSE;

-- =====================================================================
--  MISE À JOUR — ouverture (objet), présence/verrou, courrier (parapheur),
--  déclencheurs acte->planning
-- =====================================================================

-- Objet du litige / de la demande sur le dossier
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS objet TEXT;

-- ---- Édition concurrente : présence + verrouillage optimiste ----
CREATE TABLE verrous_edition (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    entite        VARCHAR(40) NOT NULL,                 -- 'dossier','courrier','facture','role'…
    entite_id     UUID NOT NULL,
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    depuis        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (entite, entite_id)                          -- une présence « en édition » à la fois (informatif)
);
-- Contrôle de version (verrou optimiste) sur les fiches sensibles
ALTER TABLE dossiers  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
ALTER TABLE factures  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

-- ---- Courrier : fiche de transmission (parapheur) + numérisation GED ----
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS recu_par    UUID REFERENCES utilisateurs(id);   -- qui a reçu (arrivée)
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS transmis_par UUID REFERENCES utilisateurs(id);  -- qui transmet au parapheur
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS transmis_le  TIMESTAMPTZ;                        -- date de transmission
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS vise_le      TIMESTAMPTZ;                        -- visa de l'avocat
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS a_numeriser  BOOLEAN NOT NULL DEFAULT FALSE;     -- papier en attente de scan
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS numerise     BOOLEAN NOT NULL DEFAULT FALSE;     -- rattaché à la GED

-- ---- Déclencheurs : type de source (courrier/acte) -> événement suggéré ----
CREATE TABLE declencheurs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_domaine VARCHAR(30) NOT NULL,                -- 'type_courrier' / 'categorie_document'
    source_code    VARCHAR(50) NOT NULL,                -- ex. 'assignation','convocation','acte_huissier'
    type_evenement VARCHAR(40) NOT NULL,                -- 'audience' / 'diligence' / 'delai' / 'echeance'
    libelle_suggere VARCHAR(200),
    delai_jours    INT,                                 -- délai à calculer, le cas échéant
    actif          BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO declencheurs (source_domaine, source_code, type_evenement, libelle_suggere, delai_jours) VALUES
 ('type_courrier','assignation','audience','Audience de mise en état (assignation)',NULL),
 ('type_courrier','convocation','diligence','Rendez-vous / convocation à honorer',NULL),
 ('type_courrier','acte_huissier','delai','Calcul du délai (signification)',15),
 ('type_courrier','decision_justice','echeance','Délai de recours (décision)',30);
-- Rattachement de l'événement/diligence créé à la pièce et au dossier d'origine
ALTER TABLE evenements ADD COLUMN IF NOT EXISTS courrier_id UUID REFERENCES courriers(id);
ALTER TABLE diligences ADD COLUMN IF NOT EXISTS courrier_id UUID REFERENCES courriers(id);

-- =====================================================================
--  BIBLIOTHÈQUE — jurisprudence, textes OHADA/nationaux, veille
--  législative, modèles documentaires, consultations anonymisées,
--  checklists. Fichier associé optionnel (GED).
-- =====================================================================
CREATE TYPE type_ressource_biblio AS ENUM
  ('jurisprudence','texte_loi','veille','modele','consultation','checklist');

CREATE TABLE ressources_biblio (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type             type_ressource_biblio NOT NULL,
    titre            VARCHAR(300) NOT NULL,
    reference        VARCHAR(120),                       -- ex. « CCJA 045/2020 », « AUS »
    source           VARCHAR(80) DEFAULT 'National',      -- OHADA / National / Interne
    matiere          VARCHAR(120),
    date_publication DATE,
    resume           TEXT,
    chemin_storage   VARCHAR(500),                        -- fichier associé (Cloud Storage), optionnel
    type_mime        VARCHAR(120),
    cree_par         UUID REFERENCES utilisateurs(id),
    cree_le          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_biblio_type ON ressources_biblio(type);
CREATE INDEX idx_biblio_recherche ON ressources_biblio
  USING gin ((titre || ' ' || COALESCE(reference,'') || ' ' || COALESCE(matiere,'')) gin_trgm_ops);

-- =====================================================================
--  RÉTROCESSIONS D'HONORAIRES — calcul et suivi par qualité du
--  bénéficiaire. Règle « tout ou rien » : décaissable seulement une fois
--  la facture liée intégralement encaissée (vérifié côté application).
-- =====================================================================
CREATE TYPE qualite_retro AS ENUM ('associe', 'collaborateur', 'non_avocat');
-- Taux par défaut (modifiable au cas par cas) : associé 30 %,
-- collaborateur avocat/stagiaire/Of Counsel 25 %, collaborateur non-avocat 10 %.

CREATE TYPE statut_retro AS ENUM ('attente', 'a_decaisser', 'decaissee');

CREATE TABLE retrocessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    beneficiaire_id UUID NOT NULL REFERENCES utilisateurs(id),
    qualite         qualite_retro NOT NULL,
    taux            NUMERIC(5,2) NOT NULL,               -- % appliqué (peut différer du taux par défaut)
    dossier_id      UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    facture_id      UUID REFERENCES factures(id) ON DELETE SET NULL,
    base_ht         NUMERIC(14,0) NOT NULL DEFAULT 0,     -- honoraires HT servant de base au calcul
    montant         NUMERIC(14,0) NOT NULL DEFAULT 0,     -- base_ht * taux / 100
    statut          statut_retro NOT NULL DEFAULT 'attente',
    decaisse_par    UUID REFERENCES utilisateurs(id),
    decaisse_le     TIMESTAMPTZ,
    cree_par        UUID REFERENCES utilisateurs(id),
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_retro_beneficiaire ON retrocessions(beneficiaire_id);
CREATE INDEX idx_retro_statut ON retrocessions(statut);

-- =====================================================================
--  CONGÉS — demandes et validation, par membre du cabinet.
-- =====================================================================
CREATE TYPE type_conge AS ENUM ('annuel', 'maladie', 'maternite', 'paternite', 'sans_solde', 'autre');
CREATE TYPE statut_conge AS ENUM ('demande', 'approuve', 'refuse');

CREATE TABLE conges (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    type           type_conge NOT NULL DEFAULT 'annuel',
    date_debut     DATE NOT NULL,
    date_fin       DATE NOT NULL,
    statut         statut_conge NOT NULL DEFAULT 'demande',
    approuve_par   UUID REFERENCES utilisateurs(id),
    approuve_le    TIMESTAMPTZ,
    motif          TEXT,
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_conge_dates CHECK (date_fin >= date_debut)
);
CREATE INDEX idx_conges_user ON conges(utilisateur_id);
CREATE INDEX idx_conges_statut ON conges(statut);

-- =====================================================================
--  VALIDATION DES COMPTES À LA CRÉATION
--  Un compte créé par un associé/admin démarre inactif (actif = FALSE,
--  valide_le NULL). Il ne devient utilisable qu'après une validation
--  explicite (distincte d'une simple réactivation après suspension,
--  reconnaissable à valide_le déjà renseigné) :
--    actif = TRUE                         -> compte actif
--    actif = FALSE ET valide_le IS NULL   -> en attente de validation
--    actif = FALSE ET valide_le IS NOT NULL -> suspendu (déjà validé un jour)
-- =====================================================================
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS valide_par UUID REFERENCES utilisateurs(id);
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS valide_le  TIMESTAMPTZ;

COMMIT;

-- =====================================================================
--  FIN DU SCHÉMA MVP JURIA
--  Extensions prévues (post-MVP) : modèles d'actes & clauses types,
--  bibliothèque juridique, abonnements, portail client, signatures
--  électroniques, intégrations (WhatsApp, e-mail, agendas).
-- =====================================================================


-- =====================================================================
--  MODULE MULTI-DEVISES (option)  — ajout
--  Le franc CFA (XOF) reste la devise PIVOT légale et comptable (SYSCOHADA,
--  TVA/DGI en FCFA). Le multi-devises est une OPTION activée par dossier
--  (dossiers.multidevise) : tous les dossiers n'y sont pas soumis.
--  EUR : parité figée (1 EUR = 655,957 XOF). Devises flottantes (USD, GBP…):
--  taux du jour SAISI manuellement puis VERROUILLÉ à l'émission du document.
--  On stocke le taux appliqué, sa date et la contre-valeur FCFA (base
--  TVA/comptabilité). Pas de calcul automatique d'écart de change :
--  l'équivalence est saisie au taux du jour ; l'écart éventuel est traité
--  par le comptable hors application.
-- =====================================================================

CREATE TABLE devises (
    code        CHAR(3) PRIMARY KEY,               -- ISO 4217 : XOF, EUR, USD, GBP...
    libelle     VARCHAR(60) NOT NULL,
    symbole     VARCHAR(6),
    flottante   BOOLEAN NOT NULL DEFAULT TRUE,      -- FALSE = parité figée (XOF, EUR)
    parite_xof  NUMERIC(18,6),                      -- renseigné si figée (EUR = 655.957)
    actif       BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO devises (code,libelle,symbole,flottante,parite_xof) VALUES
 ('XOF','Franc CFA (BCEAO)','FCFA',FALSE,1),
 ('EUR','Euro','EUR',FALSE,655.957),
 ('USD','Dollar americain','USD',TRUE,NULL),
 ('GBP','Livre sterling','GBP',TRUE,NULL)
ON CONFLICT (code) DO NOTHING;

-- Taux de référence saisis (historique). Le taux réellement appliqué à un
-- document est copié et FIGÉ sur le document (colonnes taux_applique/date_taux).
CREATE TABLE taux_change (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    devise_code   CHAR(3) NOT NULL REFERENCES devises(code),
    taux_vers_xof NUMERIC(18,6) NOT NULL,           -- 1 unité de devise = X XOF
    date_taux     DATE NOT NULL DEFAULT current_date,
    source        VARCHAR(120),                     -- « saisie manuelle », « BCEAO », « banque »...
    saisi_par     UUID REFERENCES utilisateurs(id),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (devise_code, date_taux)
);
INSERT INTO taux_change (devise_code,taux_vers_xof,source) VALUES
 ('EUR',655.957,'Parite fixe (arrimage FCFA)')
ON CONFLICT DO NOTHING;

-- Option multi-devises au niveau du dossier ; dossiers.devise = devise de négociation.
ALTER TABLE dossiers  ADD COLUMN IF NOT EXISTS multidevise BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dossiers  ADD CONSTRAINT fk_dossiers_devise  FOREIGN KEY (devise) REFERENCES devises(code);

-- Facture bi-devise : montant_* exprimés dans « devise » ; contre-valeur FCFA figée.
ALTER TABLE factures  ADD COLUMN IF NOT EXISTS taux_applique     NUMERIC(18,6) NOT NULL DEFAULT 1;
ALTER TABLE factures  ADD COLUMN IF NOT EXISTS date_taux         DATE;
ALTER TABLE factures  ADD COLUMN IF NOT EXISTS taux_verrouille   BOOLEAN NOT NULL DEFAULT FALSE;   -- figé à l'émission
ALTER TABLE factures  ADD COLUMN IF NOT EXISTS montant_ttc_xof   NUMERIC(14,0);                     -- contre-valeur FCFA (base TVA/compta)
ALTER TABLE factures  ADD COLUMN IF NOT EXISTS libelle_principal VARCHAR(6) NOT NULL DEFAULT 'xof'; -- 'xof' | 'devise' : choix PAR facture
ALTER TABLE factures  ADD CONSTRAINT fk_factures_devise  FOREIGN KEY (devise) REFERENCES devises(code);
ALTER TABLE factures  ADD CONSTRAINT chk_factures_libelle CHECK (libelle_principal IN ('xof','devise'));

-- Débours / dépenses éventuellement engagés en devise.
ALTER TABLE depenses  ADD COLUMN IF NOT EXISTS devise        CHAR(3) NOT NULL DEFAULT 'XOF' REFERENCES devises(code);
ALTER TABLE depenses  ADD COLUMN IF NOT EXISTS taux_applique NUMERIC(18,6) NOT NULL DEFAULT 1;
ALTER TABLE depenses  ADD COLUMN IF NOT EXISTS montant_xof   NUMERIC(14,0);                        -- contre-valeur FCFA

-- Encaissements : devise reçue + équivalence FCFA au taux du jour.
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS devise        CHAR(3) NOT NULL DEFAULT 'XOF' REFERENCES devises(code);
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS taux_applique NUMERIC(18,6) NOT NULL DEFAULT 1;
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS montant_xof   NUMERIC(14,0);                        -- montant encaissé converti en FCFA

-- Vue de contrôle : équivalence FCFA d'une facture.
CREATE OR REPLACE VIEW v_factures_devise AS
SELECT f.id, f.numero, f.devise, f.libelle_principal, f.taux_applique, f.date_taux,
       f.montant_ttc AS montant_ttc_devise,
       COALESCE(f.montant_ttc_xof, ROUND(f.montant_ttc * f.taux_applique)) AS contre_valeur_xof
FROM factures f;
-- ===================== FIN MODULE MULTI-DEVISES =====================

-- =====================================================================
--  STATUTS RÉELS DU PERSONNEL + MATRICE DE PERMISSIONS CONFIGURABLE
--  (ajout 17/08/2026)
--
--  6 rôles techniques -> 11 statuts réels du cabinet. Renommage + ajouts
--  sur l'enum existant, HORS de toute transaction explicite (tout ce qui
--  précède ce point est déjà validé par le COMMIT ligne 1389) : une valeur
--  ajoutée par ALTER TYPE ... ADD VALUE ne peut pas être utilisée dans la
--  même transaction qui l'a ajoutée (restriction PostgreSQL, y compris en
--  version 15) — d'où l'exécution en instructions autonomes ci-dessous,
--  chacune validée (autocommit) avant la suivante.
-- =====================================================================
ALTER TYPE role_utilisateur RENAME VALUE 'admin' TO 'admin_general';
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'of_counsel';
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'juriste';
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'assistant_comptable';
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'admin_it';
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'archiviste';

-- Table de permissions par rôle, éditable depuis l'écran Accès & permissions
-- (réservé Associé + Administrateur IT — voir backend/src/routes/acces.js).
-- Absence de ligne = accès refusé par défaut (jamais d'accès implicite) ;
-- voir backend/src/permissions.js pour le catalogue des action_code et le
-- middleware requirePermission() qui interroge cette table.
-- Le module Accès & permissions lui-même (comptes, rôles, cette matrice)
-- N'EST PAS piloté par cette table : contrôle d'accès codé en dur, pour
-- qu'une erreur de manipulation dans la matrice ne puisse jamais retirer à
-- tout le monde le moyen de la corriger.
CREATE TABLE permissions_role (
    role        role_utilisateur NOT NULL,
    action_code VARCHAR(80) NOT NULL,
    autorise    BOOLEAN NOT NULL DEFAULT FALSE,
    maj_par     UUID REFERENCES utilisateurs(id),
    maj_le      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (role, action_code)
);

BEGIN;

-- 34 actions déjà ouvertes à tout le monde aujourd'hui : on préserve ce
-- comportement (TRUE pour les 11 rôles) au moment de la bascule. Un
-- administrateur pourra resserrer chaque case individuellement ensuite.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY[
  'documents.creer','communications.creer','conflits.soumettre','dossiers.creer',
  'clients.creer','clients.modifier','clients.kyc_piece.ajouter','clients.kyc_piece.supprimer',
  'originaux.creer','originaux.restituer','evenements.creer',
  'audiences.ligne.creer','audiences.retour.saisir',
  'courriers.creer','courriers.statut.modifier','actes.generer',
  'biblio.creer','biblio.supprimer',
  'taches.creer','taches.statut.modifier',
  'temps.creer','factures.creer','factures.paiement.ajouter',
  'depenses.creer','depenses.vignettes.mouvement',
  'retrocessions.creer',
  'cabinet.conge.demander','cabinet.presence.pointer',
  'ia.resume','ia.chronologie','ia.extraction_faits','ia.analyse_contrat','ia.traduction','ia.comparaison'
]) AS a
ON CONFLICT (role, action_code) DO NOTHING;

-- 10 actions déjà réservées aujourd'hui (requireRole en dur) : on reproduit
-- exactement les rôles actuellement autorisés, admin_general et admin_it
-- se substituant à l'ancien rôle unique 'admin'. Tout le reste (of_counsel,
-- juriste, assistante, assistant_comptable, stagiaire, collaborateur,
-- archiviste) démarre donc à FALSE sur ces 10 actions, cohérent avec le
-- comportement actuel où seuls associé/admin/comptable y avaient accès.
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','conflits.decision',TRUE),('admin_general','conflits.decision',TRUE),('admin_it','conflits.decision',TRUE),
 ('associe','audiences.role.valider',TRUE),('admin_general','audiences.role.valider',TRUE),('admin_it','audiences.role.valider',TRUE),
 ('associe','audiences.role.diffuser',TRUE),('admin_general','audiences.role.diffuser',TRUE),('admin_it','audiences.role.diffuser',TRUE),
 ('associe','taches.valider',TRUE),('admin_general','taches.valider',TRUE),('admin_it','taches.valider',TRUE),
 ('associe','depenses.decision',TRUE),('admin_general','depenses.decision',TRUE),('admin_it','depenses.decision',TRUE),
 ('associe','depenses.decaisser',TRUE),('admin_general','depenses.decaisser',TRUE),('admin_it','depenses.decaisser',TRUE),('comptable','depenses.decaisser',TRUE),
 ('associe','depenses.petite_caisse.doter',TRUE),('admin_general','depenses.petite_caisse.doter',TRUE),('admin_it','depenses.petite_caisse.doter',TRUE),
 ('associe','retrocessions.decaisser',TRUE),('admin_general','retrocessions.decaisser',TRUE),('admin_it','retrocessions.decaisser',TRUE),('comptable','retrocessions.decaisser',TRUE),
 ('associe','cabinet.conge.decision',TRUE),('admin_general','cabinet.conge.decision',TRUE),('admin_it','cabinet.conge.decision',TRUE),
 ('associe','cabinet.bulletin.generer',TRUE),('admin_general','cabinet.bulletin.generer',TRUE),('admin_it','cabinet.bulletin.generer',TRUE),('comptable','cabinet.bulletin.generer',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

COMMIT;
-- =============== FIN STATUTS PERSONNEL + PERMISSIONS ===============

-- =====================================================================
--  MESSAGERIE INSTANTANÉE INTERNE (ajout 17/08/2026)
--  Diffusion en direct via Postgres LISTEN/NOTIFY (backend/src/
--  messagerie-bus.js) + flux SSE côté client — pas de service GCP
--  supplémentaire. Distincte de `communications` (fil de traçabilité
--  d'un dossier) : ceci est un vrai canal de discussion entre personnes.
-- =====================================================================
BEGIN;

CREATE TABLE conversations (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    titre      VARCHAR(160),                    -- optionnel (surtout utile à 3+ participants)
    dossier_id UUID REFERENCES dossiers(id),     -- rattachement optionnel, pas obligatoire
    cree_par   UUID REFERENCES utilisateurs(id),
    cree_le    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversation_participants (
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    utilisateur_id  UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    rejoint_le      TIMESTAMPTZ NOT NULL DEFAULT now(),
    dernier_lu_le   TIMESTAMPTZ,                 -- pour calculer les non-lus
    PRIMARY KEY (conversation_id, utilisateur_id)
);
CREATE INDEX idx_conv_participants_user ON conversation_participants(utilisateur_id);

CREATE TABLE messages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    auteur_id       UUID NOT NULL REFERENCES utilisateurs(id),
    contenu         TEXT NOT NULL,
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, cree_le);

-- Catalogue de permissions : 2 nouvelles actions, ouvertes à tous les
-- rôles par défaut (même esprit que les autres outils de communication).
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY['messagerie.creer_conversation','messagerie.envoyer_message']) AS a
ON CONFLICT (role, action_code) DO NOTHING;

COMMIT;
-- =============== FIN MESSAGERIE ===============

-- =====================================================================
--  STATUTS COMPLÉMENTAIRES DU PERSONNEL (ajout 17/08/2026, précision de
--  l'utilisateur après coup) : « Avocat associé-fondateur » (chairman,
--  droits identiques à l'Associé, y compris la matrice de permissions —
--  voir acces.js) omis initialement ; « Avocat stagiaire » (parcours
--  avocat) distingué de « Stagiaire » simple (non-avocat), jusqu'ici
--  fondus dans une seule valeur d'enum.
--
--  Même prudence que pour le premier lot de rôles : ALTER TYPE hors de
--  toute transaction explicite (une valeur ajoutée/renommée par ALTER TYPE
--  ne peut pas être utilisée dans la même transaction qui l'a modifiée).
-- =====================================================================
ALTER TYPE role_utilisateur RENAME VALUE 'stagiaire' TO 'avocat_stagiaire';
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'stagiaire';           -- nouveau sens : stagiaire non-avocat
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'associe_fondateur';

BEGIN;

-- associe_fondateur reprend EXACTEMENT les permissions actuelles d'associe
-- sur les actions métier cataloguées (plutôt que ré-énumérer les 46 actions
-- à la main, source d'erreur). L'accès à la matrice elle-même n'est PAS ici
-- : ce n'est pas une action cataloguée, c'est un requireRole() en dur dans
-- acces.js (associé + admin IT uniquement, associé-fondateur volontairement
-- exclu — précision explicite de l'utilisateur).
INSERT INTO permissions_role (role, action_code, autorise)
SELECT 'associe_fondateur', action_code, TRUE
FROM permissions_role WHERE role = 'associe'
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

-- Le nouveau stagiaire (non-avocat) démarre avec le même profil que les
-- autres statuts non privilégiés (ex. archiviste) : actions déjà ouvertes
-- autorisées, rien sur les 10 actions réservées à la direction.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT 'stagiaire', action_code, autorise
FROM permissions_role WHERE role = 'archiviste'
ON CONFLICT (role, action_code) DO NOTHING;

COMMIT;
-- =============== FIN STATUTS COMPLÉMENTAIRES ===============

-- =====================================================================
--  ACTIONS DE CONSULTATION SENSIBLES (ajout 18/08/2026)
--
--  Suite à une discussion « role level security » : la matrice ne portait
--  jusque-là que sur les actions de création/modification/décaissement,
--  jamais sur le simple fait de VOIR une liste. Constat fait en creusant :
--  factures/dépenses/rétrocessions/bulletins de paie étaient visibles par
--  n'importe quel rôle ayant l'accès de base au module — y compris la
--  rémunération individuelle de chacun (rétrocessions) et les bulletins de
--  paie d'autrui (contournable via ?utilisateur_id= malgré le filtrage par
--  défaut « soi-même »). Formule retenue (axe B validé par l'utilisateur,
--  l'axe A — confidentialité fine par dossier/élément — volontairement
--  mis de côté pour l'instant) :
--    - factures / dépenses : module entier invisible si non autorisé, pas
--      d'exception (ce ne sont pas des données personnelles).
--    - rétrocessions / bulletins de paie : chacun voit toujours les siens
--      (traité en code, pas ici — voir retrocessions.js / cabinet.js),
--      cette table ne couvre que le droit de voir CEUX DES AUTRES.
--    - Administrateur IT explicitement exclu des deux actions de
--      rémunération (retrocessions.consulter, cabinet.bulletins.consulter) :
--      son rôle est technique, pas de supervision financière — s'il a un
--      besoin ponctuel de dépannage, il peut se l'accorder lui-même via la
--      matrice (il en a le droit) puis le retirer, plutôt que de l'avoir
--      ouvert en permanence par défaut.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','factures.consulter',TRUE),('associe_fondateur','factures.consulter',TRUE),
 ('admin_general','factures.consulter',TRUE),('admin_it','factures.consulter',TRUE),
 ('comptable','factures.consulter',TRUE),('assistant_comptable','factures.consulter',TRUE),

 ('associe','depenses.consulter',TRUE),('associe_fondateur','depenses.consulter',TRUE),
 ('admin_general','depenses.consulter',TRUE),('admin_it','depenses.consulter',TRUE),
 ('comptable','depenses.consulter',TRUE),('assistant_comptable','depenses.consulter',TRUE),

 ('associe','retrocessions.consulter',TRUE),('associe_fondateur','retrocessions.consulter',TRUE),
 ('admin_general','retrocessions.consulter',TRUE),
 ('comptable','retrocessions.consulter',TRUE),('assistant_comptable','retrocessions.consulter',TRUE),

 ('associe','cabinet.bulletins.consulter',TRUE),('associe_fondateur','cabinet.bulletins.consulter',TRUE),
 ('admin_general','cabinet.bulletins.consulter',TRUE),
 ('comptable','cabinet.bulletins.consulter',TRUE),('assistant_comptable','cabinet.bulletins.consulter',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN ACTIONS DE CONSULTATION SENSIBLES ===============

-- =====================================================================
--  SEUIL MINIMUM D'HONORAIRES PAR DOSSIER (anti-dissimulation, ajout
--  18/08/2026)
--
--  Objectif métier : aucun dossier classique (non pro bono) ne doit rester
--  sans honoraires facturés au-delà d'un plancher ; un dossier pro bono a
--  son propre plancher (frais de procédure minimum) ET un quota mensuel de
--  dossiers pro bono par responsable — sans blocage réel de ce quota,
--  marquer un dossier "pro bono" serait une échappatoire triviale au
--  plancher classique. Design complet et raisonnement dans HISTORY.md.
--
--  Les 3 seuils sont configurables (parametres_cabinet), pas codés en dur
--  — même logique que la matrice de permissions : le seuil sert de soupape
--  réglable, pas de blocage rigide. Valeurs de départ : 150 000 FCFA
--  d'honoraires minimum classique, 50 000 FCFA de frais de procédure
--  minimum pro bono, 2 dossiers pro bono/mois/responsable.
-- =====================================================================
ALTER TABLE parametres_cabinet
  ADD COLUMN honoraires_min_xof NUMERIC(14,0) NOT NULL DEFAULT 150000,
  ADD COLUMN frais_procedure_pro_bono_min_xof NUMERIC(14,0) NOT NULL DEFAULT 50000,
  ADD COLUMN quota_pro_bono_mensuel INT NOT NULL DEFAULT 2;

-- Alertes échelonnées (J+3/J+7/J+15 depuis date_ouverture) pour un dossier
-- resté sous le seuil applicable — même patron que evenements.alerte_j30
-- etc. : une colonne booléenne par palier pour ne notifier qu'au
-- franchissement (idempotent).
ALTER TABLE dossiers
  ADD COLUMN alerte_honoraires_j3  BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN alerte_honoraires_j7  BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN alerte_honoraires_j15 BOOLEAN NOT NULL DEFAULT FALSE;

-- Journal des alertes honoraires envoyées (persistance/traçabilité) —
-- table dédiée plutôt que la messagerie interne (conversations/messages,
-- pensée pour le chat humain, auteur_id NOT NULL) : une alerte système
-- n'est pas une conversation.
CREATE TABLE alertes_honoraires (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id      UUID NOT NULL REFERENCES dossiers(id),
    niveau          VARCHAR(4) NOT NULL CHECK (niveau IN ('j3','j7','j15')),
    destinataire_id UUID NOT NULL REFERENCES utilisateurs(id),
    cree_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_alertes_honoraires_dossier ON alertes_honoraires(dossier_id);
CREATE INDEX idx_alertes_honoraires_dest    ON alertes_honoraires(destinataire_id);

BEGIN;

-- dossiers.pro_bono.declarer : réservé par défaut au même cluster
-- "direction" que factures.consulter — le champ dossiers.pro_bono existait
-- déjà en base depuis le 17/08/2026 mais n'était réglable par aucune route ;
-- il le devient ici, sous cette permission dédiée (pas dossiers.creer,
-- ouverte à tous les rôles).
--
-- evenements.jobs.declencher : le déclenchement manuel du job d'alertes de
-- délais n'avait jusqu'ici aucun contrôle de permission (n'importe quel
-- utilisateur authentifié pouvait l'appeler) — trouvé en creusant le même
-- patron pour construire le job d'alertes honoraires, corrigé au passage.
--
-- parametres.honoraires.modifier : édition des 3 seuils ci-dessus, réservée
-- par défaut à associé + administrateur IT (même périmètre que la matrice
-- de permissions elle-même, mais pas un requireRole en dur — pas de risque
-- d'auto-verrouillage analogue à faire dépendre ce réglage de la matrice).
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','dossiers.pro_bono.declarer',TRUE),('associe_fondateur','dossiers.pro_bono.declarer',TRUE),
 ('admin_general','dossiers.pro_bono.declarer',TRUE),('admin_it','dossiers.pro_bono.declarer',TRUE),

 ('associe','evenements.jobs.declencher',TRUE),('associe_fondateur','evenements.jobs.declencher',TRUE),
 ('admin_general','evenements.jobs.declencher',TRUE),('admin_it','evenements.jobs.declencher',TRUE),

 ('associe','parametres.honoraires.modifier',TRUE),('admin_it','parametres.honoraires.modifier',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

COMMIT;
-- =============== FIN SEUIL MINIMUM D'HONORAIRES ===============

-- =====================================================================
--  ÉDITION D'UN DOSSIER APRÈS CRÉATION (ajout 18/08/2026)
--  Jusqu'ici PUT /api/dossiers/:id n'existait pas du tout — signalé par
--  l'utilisateur (« on n'arrive pas à faire de modification une fois
--  quelque chose validée »). dossiers.modifier ouverte à tous les rôles,
--  même périmètre que clients.modifier (cohérence entre les deux écrans).
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'dossiers.modifier', TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN ÉDITION D'UN DOSSIER ===============

-- =====================================================================
--  ABANDON DU SEUIL D'HONORAIRES CLASSIQUE (18/08/2026)
--
--  Décision explicite de l'utilisateur après mise en place le même jour :
--  on abandonne le seuil de 150 000 FCFA pour les dossiers non pro bono
--  (retrait complet — pas de désactivation cachée). Le volet pro bono est
--  CONSERVÉ (frais de procédure minimum 50 000 FCFA + quota mensuel
--  bloquant/responsable) : ce sont des règles distinctes, pas concernées
--  par cet abandon.
--
--  Complément : « seuls les avocats ont droit à l'option Pro bono » —
--  associé, associé-fondateur, Of Counsel, avocat collaborateur. Le seed
--  initial de dossiers.pro_bono.declarer (17/08→18/08) incluait à tort
--  admin_general/admin_it (calqué sur le cluster "direction" habituel) et
--  omettait of_counsel/collaborateur — corrigé ici.
-- =====================================================================
ALTER TABLE parametres_cabinet DROP COLUMN honoraires_min_xof;

DELETE FROM permissions_role
WHERE action_code = 'dossiers.pro_bono.declarer' AND role IN ('admin_general','admin_it');

INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('of_counsel','dossiers.pro_bono.declarer',TRUE),
 ('collaborateur','dossiers.pro_bono.declarer',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN ABANDON SEUIL CLASSIQUE ===============

-- =====================================================================
--  SUPPRESSION / ARCHIVAGE DE DOSSIER OU CLIENT, CLIENTS MULTIPLES
--  (ajout 18/08/2026, demande explicite de l'utilisateur)
--
--  Suppression volontairement limitée aux dossiers/clients "à l'ouverture"
--  (sans activité réelle enregistrée) — vérifié en code (routes/dossiers.js,
--  routes/clients.js), pas seulement documenté ici : les tables avec
--  ON DELETE CASCADE (documents, temps, evenements, taches, KYC, originaux…)
--  auraient sinon permis une suppression silencieuse de données réelles.
--  L'archivage (dossiers.statut = 'archive', déjà possible depuis l'ajout
--  du PUT ci-dessus) reste la voie normale pour un dossier clôturé.
--
--  dossier_clients_additionnels : un dossier garde un client "principal"
--  (dossiers.client_id, inchangé — pas de rupture des requêtes existantes)
--  et peut désormais avoir d'autres identités clientes associées
--  (personnes physiques ou morales), table de liaison dédiée plutôt qu'une
--  refonte de client_id en relation N-N (bien plus disruptif pour le reste
--  de l'application, qui suppose partout un client unique par dossier).
-- =====================================================================
CREATE TABLE dossier_clients_additionnels (
    dossier_id UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    client_id  UUID NOT NULL REFERENCES clients(id),
    cree_le    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (dossier_id, client_id)
);

INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','dossiers.supprimer',TRUE),('associe_fondateur','dossiers.supprimer',TRUE),
 ('admin_general','dossiers.supprimer',TRUE),('admin_it','dossiers.supprimer',TRUE),

 ('associe','clients.supprimer',TRUE),('associe_fondateur','clients.supprimer',TRUE),
 ('admin_general','clients.supprimer',TRUE),('admin_it','clients.supprimer',TRUE),

 ('associe','dossiers.archiver',TRUE),('associe_fondateur','dossiers.archiver',TRUE),
 ('admin_general','dossiers.archiver',TRUE),('admin_it','dossiers.archiver',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

-- dossiers.clients_additionnels.gerer : ouverte à tous, même périmètre que
-- dossiers.creer/modifier — ajouter un co-client n'est pas plus sensible
-- que modifier la fiche elle-même.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'dossiers.clients_additionnels.gerer', TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
ON CONFLICT (role, action_code) DO NOTHING;
-- =============== FIN SUPPRESSION / ARCHIVAGE / CLIENTS MULTIPLES ===============

-- dossiers.parties.gerer (20/08/2026) : rectifier une partie adverse après
-- la création (gap signalé — seule l'ouverture permettait de les saisir).
-- Ouverte à tous par défaut, même rationale que clients_additionnels.gerer
-- ci-dessus : une partie adverse n'est pas une fiche client, aucun KYC n'y
-- est attaché, corriger son nom n'est pas plus sensible que le reste de la
-- fiche dossier.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'dossiers.parties.gerer', TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
ON CONFLICT (role, action_code) DO NOTHING;

-- =====================================================================
--  CHAMPS CONDITIONNELS PAR PÔLE + BRANCHEMENT DE LA GESTION MULTI-
--  INSTANCE (ajout 19/08/2026, demande utilisateur)
--
--  dossiers.objet existait déjà (utilisé par actes.js) mais n'était
--  exposé dans aucun formulaire — comblé ici, pas recréé. La table
--  `instances` (degré/juridiction/n° de rôle par degré de juridiction)
--  existait déjà en base, commentée comme LE mécanisme prévu pour le
--  suivi 1re instance/appel/cassation, mais jamais branchée à aucune
--  route ni écran — branchée ici pour la première fois. matiere/
--  statut_procedure/juridiction passent par le mécanisme générique
--  listes_valeurs déjà en place (pas un nouvel ALTER TYPE Postgres :
--  ces listes sont appelées à évoluir, mieux servies par une table
--  éditable par la direction sans session de dev).
-- =====================================================================
ALTER TABLE dossiers
  ADD COLUMN statut_procedure VARCHAR(60),            -- code listes_valeurs('statut_procedure')
  ADD COLUMN statut_procedure_precision TEXT,         -- si code = 'autre'
  ADD COLUMN intermediaire VARCHAR(200);              -- cabinet/avocat correspondant, facultatif

INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('statut_procedure','assistance','Assistance',1,TRUE),
 ('statut_procedure','representation','Représentation',2,TRUE),
 ('statut_procedure','juridictionnelle_demande','Juridictionnelle — en demande',3,TRUE),
 ('statut_procedure','juridictionnelle_defense','Juridictionnelle — en défense',4,TRUE),
 ('statut_procedure','gracieuse','Gracieuse',5,TRUE),
 ('statut_procedure','autre','Autre (préciser)',99,TRUE),

 ('matiere','recouvrement','Recouvrement de créances',1,FALSE),
 ('matiere','droit_commercial_ohada','Droit commercial / OHADA',2,FALSE),
 ('matiere','droit_social','Droit social / travail',3,FALSE),
 ('matiere','penal_affaires','Droit pénal des affaires',4,FALSE),
 ('matiere','famille','Droit de la famille',5,FALSE),
 ('matiere','immobilier_bail','Immobilier / bail',6,FALSE),
 ('matiere','fiscal','Contentieux fiscal',7,FALSE),
 ('matiere','arbitrage','Arbitrage',8,FALSE),
 ('matiere','autre','Autre (préciser)',99,TRUE),

 ('juridiction','tpi_bamako','Tribunal de première instance de Bamako',1,FALSE),
 ('juridiction','tribunal_commerce_bamako','Tribunal de Commerce de Bamako',2,FALSE),
 ('juridiction','tribunal_travail_bamako','Tribunal du Travail de Bamako',3,FALSE),
 ('juridiction','cour_appel_bamako','Cour d''Appel de Bamako',4,FALSE),
 ('juridiction','cour_supreme_mali','Cour Suprême du Mali',5,FALSE),
 ('juridiction','ccja','CCJA (Cour Commune de Justice et d''Arbitrage — Abidjan)',6,FALSE),
 ('juridiction','autre','Autre (préciser)',99,TRUE)
ON CONFLICT (domaine, code) DO NOTHING;

-- dossiers.instances.gerer : ouverte à tous, même périmètre que
-- dossiers.creer/modifier/clients_additionnels.gerer.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'dossiers.instances.gerer', TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
ON CONFLICT (role, action_code) DO NOTHING;
-- =============== FIN CHAMPS CONDITIONNELS PAR PÔLE ===============

-- =====================================================================
--  RÉFÉRENCEMENT DES DOSSIERS SELON LE GUIDE ADOPTÉ (ajout 19/08/2026)
--
--  Le « Guide de référencement des dossiers » (JFC Avocats, fourni par
--  l'utilisateur, DOC/CLAUDE CODE - JURIA/) impose la formule
--  [TYPE]-[MATIÈRE]-[ANNÉE]-[N° d'ordre], ex. CX-CIV-2026-0048, avec un
--  compteur remis à 0001 chaque année PAR type+matière (pas global). La
--  table codes_matiere existait déjà en base (précisément pour cette
--  formule, seedée dès la création du schéma) mais n'était branchée à
--  AUCUNE route — POST /api/dossiers générait un « AFF-AA-XXX » générique
--  sans rapport avec le guide. Corrigé ici, pas réinventé.
--
--  Deux codes manquaient dans le seed initial de codes_matiere par rapport
--  au guide lui-même : IND (« Indéterminée — à qualifier », chemise
--  neutre, les deux types) et, côté conseil, FIS/AUT (présents côté
--  contentieux mais oubliés côté conseil alors que le guide les liste pour
--  les deux). Le code IND permet d'ouvrir un dossier avant que sa matière
--  soit connue (§3 du guide) ; la référence n'est reconstruite QUE dans ce
--  cas précis de requalification depuis IND — sinon elle reste stable et
--  immuable comme le guide l'exige explicitement.
--
--  dossiers.matiere (texte libre) reste pour l'affichage rapide (libellé),
--  alimenté automatiquement depuis codes_matiere.libelle — code_matiere
--  porte la valeur qui compte pour la référence et la couleur de chemise.
--  Le domaine listes_valeurs('matiere') créé le 18/08/2026 (avant la
--  découverte de codes_matiere) est désactivé, pas supprimé — traçabilité,
--  même principe que le reste de ce mécanisme.
-- =====================================================================
ALTER TABLE dossiers ADD COLUMN code_matiere VARCHAR(6);
ALTER TABLE dossiers ADD CONSTRAINT fk_dossiers_code_matiere
  FOREIGN KEY (code_matiere, pole) REFERENCES codes_matiere(code, type);

INSERT INTO codes_matiere (code, type, libelle, couleur) VALUES
 ('IND','contentieux','Indéterminée — à qualifier','gris'),
 ('IND','conseil','Indéterminée — à qualifier','gris'),
 ('FIS','conseil','Fiscal (conseil)','gris'),
 ('AUT','conseil','Autre','gris')
ON CONFLICT (code, type) DO NOTHING;

UPDATE listes_valeurs SET actif = FALSE WHERE domaine = 'matiere';
-- =============== FIN RÉFÉRENCEMENT SELON LE GUIDE ===============

-- =====================================================================
--  JURIDICTIONS SUPPLÉMENTAIRES (ajout 19/08/2026, demande utilisateur)
--  Complète le domaine listes_valeurs('juridiction') (§ ci-dessus) avec
--  les organes manquants : TGI I à VI (juridictions de première instance
--  de Bamako par commune), juridictions administratives, pôles
--  spécialisés et tribunal pour enfants.
-- =====================================================================
INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('juridiction','tgi_1','TGI I',7,FALSE),
 ('juridiction','tgi_2','TGI II',8,FALSE),
 ('juridiction','tgi_3','TGI III',9,FALSE),
 ('juridiction','tgi_4','TGI IV',10,FALSE),
 ('juridiction','tgi_5','TGI V',11,FALSE),
 ('juridiction','tgi_6','TGI VI',12,FALSE),
 ('juridiction','ta_bamako','TA - Tribunal Administratif de Bamako',13,FALSE),
 ('juridiction','caa_bamako','CAA - Cour d''Appel Administrative de Bamako',14,FALSE),
 ('juridiction','pnef','PNEF - Pôle National Économique & Financier',15,FALSE),
 ('juridiction','pole_cybercriminalite','Pôle Cybercriminalité',16,FALSE),
 ('juridiction','pole_judiciaire_specialise','Pôle Judiciaire Spécialisé',17,FALSE),
 ('juridiction','tribunal_enfants','Tribunal pour Enfants',18,FALSE)
ON CONFLICT (domaine, code) DO NOTHING;
-- =============== FIN JURIDICTIONS SUPPLÉMENTAIRES ===============

-- =====================================================================
--  RÔLES DE PARTIE PÉNAUX (ajout 20/08/2026, demande utilisateur)
--  ⚠️ Fonctionnalité abandonnée le jour même (« on oublie les hypothèses
--  pénales ») — code applicatif retiré (dossiers.js, ouverture.component.ts,
--  dossier-detail.component.ts). Ces deux valeurs restent en base (déjà
--  migrées en production, un ALTER TYPE ne se défait pas proprement) mais
--  ne sont plus utilisées nulle part — même principe que le domaine
--  listes_valeurs('matiere') désactivé le 19/08 : conservé, pas masqué.
-- =====================================================================
ALTER TYPE role_partie ADD VALUE IF NOT EXISTS 'ministere_public';
ALTER TYPE role_partie ADD VALUE IF NOT EXISTS 'partie_civile';
-- =============== FIN RÔLES DE PARTIE PÉNAUX ===============

-- =====================================================================
--  APERÇU DE FICHIER SANS OUVERTURE (ajout 21/08/2026, demande utilisateur)
--  client_pieces_kyc n'avait jamais capturé le type MIME du fichier
--  téléversé (contrairement à documents/ressources_biblio, qui l'ont dès
--  le premier schéma) — la route de téléchargement ne pouvait donc pas
--  fixer un Content-Type correct, empêchant tout aperçu fiable (et même,
--  en pratique, faisant tout télécharger en application/octet-stream par
--  défaut). Les pièces déjà téléversées avant cette migration resteront à
--  NULL (pas de mimetype d'origine à retrouver a posteriori) — le libellé
--  (ex. « Passeport ») n'étant pas non plus un nom de fichier avec
--  extension, l'aperçu affichera simplement « non disponible » pour ces
--  pièces-là (repli explicite, pas une détection hasardeuse) ; seules les
--  pièces téléversées après cette migration bénéficient d'un aperçu fiable.
-- =====================================================================
ALTER TABLE client_pieces_kyc ADD COLUMN IF NOT EXISTS type_mime VARCHAR(120);
-- =============== FIN APERÇU DE FICHIER SANS OUVERTURE ===============

-- =====================================================================
--  DIAGNOSTIC FACTURATION — TEMPS -> FACTURE + ANNULATION (ajout 25/08/2026)
--
--  Suite au diagnostic Facturation du 22/08/2026 (HISTORY.md), 2 des 6
--  gaps identifiés tranchés par l'utilisateur :
--   - temps passé enfin relié à la facturation : POST /api/factures accepte
--     désormais b.temps_ids (temps.facture_id, prévu au schéma depuis le
--     début, jamais alimenté) — pas de nouvelle action cataloguée, réutilise
--     factures.creer (créer une facture depuis des temps reste créer une
--     facture).
--   - correction d'une facture émise : annulation seule (pas de correction
--     de montant après coup) — POST /api/factures/:id/annuler, nouvelle
--     action dédiée, refusée si un paiement existe déjà. Même cluster
--     "direction/comptabilité" que factures.consulter/depenses.decaisser.
--  (Les 4 autres constats du diagnostic — TVA robustesse, validation
--  montant_ht, verrouillage taux du jour, valeurs mortes de statut_facture —
--  sont des correctifs de code sans impact sur permissions_role.)
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','factures.annuler',TRUE),('associe_fondateur','factures.annuler',TRUE),
 ('admin_general','factures.annuler',TRUE),('admin_it','factures.annuler',TRUE),
 ('comptable','factures.annuler',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN DIAGNOSTIC FACTURATION (25/08/2026) ===============

-- =====================================================================
--  FACTURE PDF + DÉBOURS REFACTURABLES ENFIN CÂBLÉS (ajout 25/08/2026)
--
--  Question utilisateur : « une facture émise ne s'affiche pas (aucun
--  fichier visible) — le schéma proposé suffit-il ? ». Réponse : les
--  DONNÉES étaient quasi suffisantes (parametres_cabinet, clients,
--  factures) ; ce qui manquait réellement était (1) tout mécanisme de
--  génération de PDF (aucun, nulle part dans l'appli — voir
--  backend/src/facturePdf.js, pdfkit) et (2) le câblage des débours
--  refacturables au client, prévu en base sous une forme jamais utilisée
--  (`depenses.avance_pour_client`/`refacture`, vue `v_debours_a_refacturer`
--  jamais interrogée par aucune route) — même mal que `temps.facture_id`
--  avant le 25/08/2026 (voir plus haut dans ce fichier).
--
--  Remplacé par le même patron que `temps.facture_id` (traçabilité de QUELLE
--  facture a absorbé quelle dépense, pas juste un booléen "déjà facturée" —
--  permet aussi de libérer la dépense si la facture est annulée, comme pour
--  les temps). Les deux colonnes remplacées n'avaient jamais été écrites
--  par aucune route depuis leur création (colonnes mortes confirmées) :
--  contrairement aux valeurs d'ENUM (non modifiables proprement), une
--  colonne booléenne inutilisée peut être retirée sans risque de perte de
--  données réelles.
-- =====================================================================
DROP VIEW IF EXISTS v_debours_a_refacturer;
ALTER TABLE depenses
  DROP COLUMN IF EXISTS avance_pour_client,
  DROP COLUMN IF EXISTS refacture,
  ADD COLUMN IF NOT EXISTS facture_id UUID REFERENCES factures(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_depenses_facture ON depenses(facture_id);
-- =============== FIN FACTURE PDF + DÉBOURS REFACTURABLES ===============

-- =====================================================================
--  FACTURE PDF ENRICHIE — informations manquantes (ajout 28/08/2026)
--
--  Demande utilisateur : la facture PDF du 25/08/2026 ne reprenait pas
--  toutes les informations d'une note d'honoraires professionnelle (modèle
--  papier fourni en référence, DOC/CLAUDE CODE - JURIA/Modèle - Note
--  d'honoraires...) : montant en toutes lettres, dossier suivi par,
--  coordonnées bancaires du cabinet pour le règlement, mention libre.
--
--  - comptes_bancaires : n'avait que banque/numero (texte libre) — un
--    virement demande un RIB structuré (code banque, code guichet, clé
--    RIB) + IBAN/BIC pour l'international. Colonnes nullables : un compte
--    espèces/mobile money n'a pas de RIB.
--  - factures.mention : instruction libre imprimée sur la facture (ex.
--    « Les frais de transfert sont à la charge du client », cf. modèle) —
--    distincte de parametres_cabinet.mentions_legales (mentions légales
--    fixes du cabinet, pas une instruction propre à CETTE facture).
--  - mode_reglement/compte_reglement_id existaient déjà sur factures
--    depuis le 17/08/2026 mais n'étaient alimentés par aucune route
--    (POST /api/factures ne les acceptait pas) — câblés ici.
--
--  Gestion de l'identité du cabinet (parametres_cabinet.raison_sociale/
--  adresse/telephone/email/nif/rccm/compte_carpa/mentions_legales) et des
--  comptes bancaires eux-mêmes (comptes_bancaires) n'avait — comme le
--  seuil pro bono avant le 18/08/2026 — AUCUNE route d'écriture : seule
--  une valeur par défaut ('JFC AVOCATS MALI') existait, le reste à NULL.
--  Nouvelle action cataloguée parametres.cabinet.modifier (même cluster
--  "direction/comptabilité" que factures.annuler — la comptabilité gère
--  couramment les RIB du cabinet), permet désormais de les saisir sans
--  passer par un import SQL manuel.
-- =====================================================================
ALTER TABLE comptes_bancaires
  ADD COLUMN IF NOT EXISTS code_banque  VARCHAR(20),
  ADD COLUMN IF NOT EXISTS code_guichet VARCHAR(20),
  ADD COLUMN IF NOT EXISTS cle_rib      VARCHAR(10),
  ADD COLUMN IF NOT EXISTS iban         VARCHAR(40),
  ADD COLUMN IF NOT EXISTS bic          VARCHAR(20);

ALTER TABLE factures ADD COLUMN IF NOT EXISTS mention TEXT;

INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','parametres.cabinet.modifier',TRUE),('associe_fondateur','parametres.cabinet.modifier',TRUE),
 ('admin_general','parametres.cabinet.modifier',TRUE),('admin_it','parametres.cabinet.modifier',TRUE),
 ('comptable','parametres.cabinet.modifier',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN FACTURE PDF ENRICHIE ===============

-- =====================================================================
--  SUPPRESSION D'UN DOCUMENT GED (ajout 28/08/2026)
--
--  Constat utilisateur : « on ne peut pas supprimer de documents du GED,
--  je suppose que cette action doit nécessairement être listée dans les
--  permissions ». Vérifié : ce n'est pas un souci de matrice — il
--  n'existait tout simplement AUCUNE route DELETE pour `documents` (ni
--  bouton côté écran). Nouvelle action `documents.supprimer`, ouverte à
--  tous les rôles par défaut — même périmètre que les suppressions déjà
--  existantes et non restreintes (clients.kyc_piece.supprimer,
--  biblio.supprimer).
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'documents.supprimer', TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN SUPPRESSION D'UN DOCUMENT GED ===============

-- =====================================================================
--  VISIBILITÉ DE MODULE PAR PROFIL — ÉCHÉANCIER / RÔLE D'AUDIENCE /
--  REGISTRE DU COURRIER / CABINET RH (ajout 29/08/2026)
--
--  Exercice « pour chaque profil, quels onglets » demandé par l'utilisateur
--  (matrice de référence publiée en artefact) : premier cas concret,
--  l'Avocat associé-fondateur ne doit plus voir ces 4 onglets.
--
--  Différent du patron factures/dépenses/rétrocessions/bulletins du
--  18/08/2026 (modules réservés à une petite grappe direction dès
--  l'origine) : ces 4 modules étaient ouverts à TOUS les rôles sans
--  exception. Le besoin est donc l'inverse — fermer pour UN profil précis
--  sans toucher aux 12 autres — d'où un seed « tout le monde sauf
--  associe_fondateur » plutôt qu'une petite grappe positive.
--
--  cabinet.consulter ne garde que la vue de supervision d'équipe
--  (GET /equipe, /echeances) — congés/présence restent en libre-service
--  (cabinet.conge.demander/cabinet.presence.pointer, déjà ouverts à tous)
--  même si le module est masqué du menu pour un profil donné : un
--  associé-fondateur qui ne voit plus l'onglet Cabinet (RH) garde la
--  capacité de poser un congé ou pointer par ailleurs (hors périmètre de
--  cet écran-là) — nuance actée avec l'utilisateur en construisant le
--  correctif.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY['echeancier.consulter','audiences.consulter','courriers.consulter','cabinet.consulter']) AS a
WHERE r <> 'associe_fondateur'
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN VISIBILITÉ DE MODULE PAR PROFIL ===============

-- =====================================================================
--  ARCHIVISTE — MENU RÉDUIT À GED / COURRIER / BIBLIOTHÈQUE (29/08/2026)
--
--  Suite de l'exercice « pour chaque profil, quels onglets » : le rôle
--  Archiviste est décrit depuis le 17/08/2026 comme « pensé pour GED/
--  courrier/bibliothèque mais pas verrouillé en dur » — cette passe le
--  verrouille enfin, sur confirmation explicite de l'utilisateur.
--
--  3 nouvelles actions .consulter (même patron « tout le monde sauf
--  l'exception » que la passe précédente) : clients.consulter (menu
--  seulement — GET /api/clients reste volontairement non gardé côté
--  serveur, partagé avec le sélecteur de client <app-client-picker> des
--  écrans Dossiers, qu'on ne veut pas casser pour les autres rôles),
--  actes.consulter (garde GET /api/actes/modeles), taches.consulter
--  (garde GET /api/taches — Plan d'action ET la liste tâches affichée
--  dans Échéancier, les deux onglets partant ensemble pour Archiviste,
--  aucun autre rôle n'est aujourd'hui dans cette situation).
--
--  ia.consulter n'a aucune route à garder (chaque capacité IA est un POST
--  déjà individuellement gardé, rien à lister) — sert uniquement à masquer
--  l'onglet du menu.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY['clients.consulter','actes.consulter','taches.consulter','ia.consulter']) AS a
WHERE r <> 'archiviste'
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

-- Nouveau dossier (dossiers.creer/conflits.soumettre) et le reste du menu
-- déjà masqué (Échéancier/Rôle d'audience via la passe précédente) :
-- révoqués pour Archiviste spécifiquement, en plus du masquage du menu —
-- ce n'est pas qu'un habillage d'écran, la capacité elle-même disparaît.
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('archiviste','dossiers.creer',FALSE),('archiviste','conflits.soumettre',FALSE),
 ('archiviste','clients.creer',FALSE),('archiviste','clients.modifier',FALSE),
 ('archiviste','clients.kyc_piece.ajouter',FALSE),('archiviste','clients.kyc_piece.supprimer',FALSE),
 ('archiviste','originaux.creer',FALSE),('archiviste','originaux.restituer',FALSE),
 ('archiviste','evenements.creer',FALSE),
 ('archiviste','audiences.ligne.creer',FALSE),('archiviste','audiences.retour.saisir',FALSE),
 ('archiviste','actes.generer',FALSE),
 ('archiviste','taches.creer',FALSE),('archiviste','taches.statut.modifier',FALSE),
 ('archiviste','ia.resume',FALSE),('archiviste','ia.chronologie',FALSE),
 ('archiviste','ia.extraction_faits',FALSE),('archiviste','ia.analyse_contrat',FALSE),
 ('archiviste','ia.traduction',FALSE),('archiviste','ia.comparaison',FALSE),
 ('archiviste','echeancier.consulter',FALSE),('archiviste','audiences.consulter',FALSE),
 ('archiviste','cabinet.consulter',FALSE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = FALSE;
-- =============== FIN ARCHIVISTE — MENU RÉDUIT ===============

-- =====================================================================
--  CABINET (RH) — VUE D'ÉQUIPE RÉSERVÉE À LA DIRECTION/FINANCE (29/08/2026)
--
--  cabinet.consulter (ajout précédent, seedé « tout le monde sauf
--  associe_fondateur ») exposait le taux horaire de chaque membre
--  (GET /equipe) à tout le cabinet. Resserré sur confirmation explicite
--  de l'utilisateur : réservé à Associé/Administrateur général/
--  Administrateur IT/Comptable — congés/présence restent en libre-service
--  pour tous, inchangé (voir passe précédente).
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('of_counsel','cabinet.consulter',FALSE),('collaborateur','cabinet.consulter',FALSE),
 ('avocat_stagiaire','cabinet.consulter',FALSE),('stagiaire','cabinet.consulter',FALSE),
 ('juriste','cabinet.consulter',FALSE),('assistante','cabinet.consulter',FALSE),
 ('assistant_comptable','cabinet.consulter',FALSE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = FALSE;
-- =============== FIN CABINET (RH) RÉSERVÉ DIRECTION/FINANCE ===============

-- =====================================================================
--  ARCHIVISTE — 5 ACTIONS RÉTABLIES DANS SON PROPRE PÉRIMÈTRE (29/08/2026)
--
--  En vérifiant le déploiement de la passe précédente, courriers.consulter
--  s'est révélé à FALSE pour archiviste — contradiction directe avec la
--  décision de lui garder Registre du courrier — corrigé en production
--  d'abord (PUT /api/acces/permissions), reporté ici.
--
--  En creusant plus loin (à la demande de l'utilisateur, qui a explicitement
--  invité à ne pas suivre l'état actuel de la matrice sans esprit critique),
--  4 autres actions déjà à FALSE avant même cette semaine se sont révélées
--  incohérentes avec le périmètre GED/courrier/bibliothèque du rôle :
--  documents.supprimer (son cœur de métier), courriers.creer/statut.modifier
--  (registre du courrier explicitement dans son périmètre), biblio.supprimer
--  (incohérent avec biblio.creer, déjà accordé). depenses.creer en plus :
--  action de libre-service ouverte à tous les autres rôles (soumettre une
--  dépense personnelle), rien ne justifiait qu'elle seule en soit privée.
--
--  Les autres actions déjà à FALSE pour archiviste (factures.creer,
--  retrocessions.creer, dossiers.clients_additionnels/instances/
--  parties.gerer, depenses.vignettes.mouvement...) sont laissées telles
--  quelles — gestion de dossier/finance, hors du périmètre du rôle.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('archiviste','courriers.consulter',TRUE),
 ('archiviste','documents.supprimer',TRUE),
 ('archiviste','courriers.creer',TRUE),
 ('archiviste','courriers.statut.modifier',TRUE),
 ('archiviste','depenses.creer',TRUE),
 ('archiviste','biblio.supprimer',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN ARCHIVISTE — ACTIONS RÉTABLIES ===============

-- =====================================================================
--  AUDIT COMPLET DES 10 PROFILS RESTANTS (29/08/2026)
--
--  Suite de l'exercice « pour chaque profil » : l'utilisateur délègue
--  entièrement (« je te laisse traiter les profils par toi-même »).
--  Plutôt que de décider du périmètre onglet par onglet comme pour
--  Cabinet RH/Archiviste, audit systématique de l'état RÉEL de
--  permissions_role pour les 10 rôles encore non passés en revue,
--  comparé à l'intention documentée (CLAUDE.md/HISTORY.md) — révèle
--  plusieurs écarts non liés à cette session (dérive historique, même
--  famille que courriers.consulter trouvé faux pour Archiviste plus tôt
--  aujourd'hui), pas des décisions de périmètre.
--
--  - of_counsel : décision du 18/08/2026 « identique à Avocat
--    collaborateur » jamais respectée en pratique (27/62 actions au lieu
--    d'être un miroir exact) — 14 actions manquantes accordées.
--  - avocat_stagiaire / juriste : 3-4 actions restreintes (déclencher le
--    job d'alertes, valider une tâche, déclarer un pro bono, diffuser le
--    rôle) accordées à tort à des profils censés être plus encadrés
--    qu'un collaborateur/avocat titulaire — révoquées.
--  - stagiaire : cabinet.conge.demander/depenses.creer — actions de
--    libre-service ouvertes à tous les 12 autres rôles, manquantes ici
--    sans raison apparente — rétablies.
--  - admin_general / comptable / assistant_comptable / admin_it :
--    plusieurs actions explicitement seedées TRUE lors de leur création
--    (18/08 et 25/08/2026, citations exactes dans HISTORY.md) mais FALSE
--    en réalité — retrocessions.consulter, factures.consulter/creer/
--    annuler, depenses.consulter/creer, cabinet.bulletins.consulter,
--    temps.creer — rétablies conformément à l'intention documentée.
--
--  40 corrections au total, déjà appliquées en production via
--  PUT /api/acces/permissions (une par une, tracées dans journal_audit) ;
--  reportées ici pour qu'une base locale fraîche reste cohérente.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('of_counsel','audiences.ligne.creer',TRUE),
 ('of_counsel','clients.modifier',TRUE),
 ('of_counsel','courriers.consulter',TRUE),
 ('of_counsel','courriers.creer',TRUE),
 ('of_counsel','depenses.creer',TRUE),
 ('of_counsel','depenses.vignettes.mouvement',TRUE),
 ('of_counsel','dossiers.clients_additionnels.gerer',TRUE),
 ('of_counsel','dossiers.instances.gerer',TRUE),
 ('of_counsel','dossiers.modifier',TRUE),
 ('of_counsel','dossiers.parties.gerer',TRUE),
 ('of_counsel','echeancier.consulter',TRUE),
 ('of_counsel','evenements.creer',TRUE),
 ('of_counsel','taches.creer',TRUE),
 ('of_counsel','taches.statut.modifier',TRUE),
 ('avocat_stagiaire','audiences.role.diffuser',FALSE),
 ('avocat_stagiaire','dossiers.pro_bono.declarer',FALSE),
 ('avocat_stagiaire','evenements.jobs.declencher',FALSE),
 ('avocat_stagiaire','taches.valider',FALSE),
 ('juriste','dossiers.pro_bono.declarer',FALSE),
 ('juriste','evenements.jobs.declencher',FALSE),
 ('juriste','taches.valider',FALSE),
 ('stagiaire','cabinet.conge.demander',TRUE),
 ('stagiaire','depenses.creer',TRUE),
 ('admin_general','retrocessions.consulter',TRUE),
 ('admin_general','factures.annuler',TRUE),
 ('admin_general','factures.creer',TRUE),
 ('assistante','echeancier.consulter',TRUE),
 ('assistante','evenements.creer',TRUE),
 ('comptable','factures.annuler',TRUE),
 ('comptable','retrocessions.consulter',TRUE),
 ('comptable','cabinet.bulletins.consulter',TRUE),
 ('assistant_comptable','retrocessions.consulter',TRUE),
 ('assistant_comptable','cabinet.bulletins.consulter',TRUE),
 ('assistant_comptable','factures.consulter',TRUE),
 ('admin_it','factures.consulter',TRUE),
 ('admin_it','depenses.consulter',TRUE),
 ('admin_it','factures.creer',TRUE),
 ('admin_it','factures.annuler',TRUE),
 ('admin_it','depenses.creer',TRUE),
 ('admin_it','temps.creer',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;
-- =============== FIN AUDIT COMPLET DES 10 PROFILS RESTANTS ===============

-- =====================================================================
--  OF COUNSEL — EXCEPTION EXPLICITE : PROFIL RESTREINT CONSERVÉ (30/08/2026)
--
--  Annule et remplace, pour ce rôle précis, la décision du 18/08/2026
--  (« Of Counsel identique à Avocat collaborateur ») rétablie la veille
--  (29/08/2026, audit des 10 profils). Décision explicite de l'utilisateur :
--  statut spécifique, Of Counsel intervient surtout à l'externe et
--  périodiquement — garder son profil d'origine plus étroit, augmentable
--  au cas par cas depuis la Matrice si un besoin réel se présente, plutôt
--  qu'un miroir automatique de Collaborateur.
--
--  Revient exactement sur les 14 actions accordées la veille.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('of_counsel','audiences.ligne.creer',FALSE),
 ('of_counsel','clients.modifier',FALSE),
 ('of_counsel','courriers.consulter',FALSE),
 ('of_counsel','courriers.creer',FALSE),
 ('of_counsel','depenses.creer',FALSE),
 ('of_counsel','depenses.vignettes.mouvement',FALSE),
 ('of_counsel','dossiers.clients_additionnels.gerer',FALSE),
 ('of_counsel','dossiers.instances.gerer',FALSE),
 ('of_counsel','dossiers.modifier',FALSE),
 ('of_counsel','dossiers.parties.gerer',FALSE),
 ('of_counsel','echeancier.consulter',FALSE),
 ('of_counsel','evenements.creer',FALSE),
 ('of_counsel','taches.creer',FALSE),
 ('of_counsel','taches.statut.modifier',FALSE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = FALSE;
-- =============== FIN OF COUNSEL — PROFIL RESTREINT ===============

-- =====================================================================
--  PRO BONO ATTRIBUÉ À UN ASSOCIÉ, PAS SEULEMENT DÉCLARÉ PAR UN AVOCAT
--  HABILITÉ (30/08/2026)
--
--  Précision de l'utilisateur, en poursuivant l'exercice « pour chaque
--  profil » : un collaborateur peut SAISIR un dossier pro bono, mais
--  uniquement sur instruction d'un associé — seuls les associés ont droit
--  au pro bono (quota compté par responsable). Le système ne peut pas
--  vérifier une instruction verbale ; traduit en vérifiant ce qui EST
--  vérifiable — backend/src/routes/dossiers.js exige désormais que le
--  responsable d'un dossier pro bono soit associe/associe_fondateur, quel
--  que soit le rôle du compte qui soumet le formulaire. Frontend
--  (ouverture.component.ts) : liste des responsables filtrée aux associés
--  dès que la case pro bono est cochée (garde-fou indicatif, la vraie
--  garde est côté serveur).
--
--  dossiers.pro_bono.declarer rétabli pour collaborateur, redevenu sûr
--  grâce à cette nouvelle garde (contrairement à hier où le seul rempart
--  était cette permission — désormais un second niveau de contrôle
--  existe). Conforme à la décision du 18/08/2026 (« associé, associé-
--  fondateur, Of Counsel, collaborateur » habilités) — trouvée fausse
--  pour collaborateur en creusant ce point avec l'utilisateur.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('collaborateur','dossiers.pro_bono.declarer',TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;
-- =============== FIN PRO BONO ATTRIBUÉ À UN ASSOCIÉ ===============

-- =====================================================================
--  QUI RÉCLAME LE MONTANT DU LITIGE (31/08/2026)
--
--  Observation utilisateur : « le montant du litige s'affiche sans
--  indication de qui le réclame — peut être une somme réclamée par la
--  partie adverse, ou par notre client (recouvrement de créance, droits,
--  indemnités de travail…) ». La nature de la demande reste portée par le
--  champ objet (texte libre, déjà existant) — seule la polarité (qui
--  réclame) manquait, sans équivalent structuré ailleurs dans le schéma.
-- =====================================================================
CREATE TYPE sens_montant_litige AS ENUM
    ('reclame_par_client','reclame_par_partie_adverse','indetermine');

ALTER TABLE dossiers ADD COLUMN montant_litige_sens sens_montant_litige NOT NULL DEFAULT 'indetermine';
-- =============== FIN QUI RÉCLAME LE MONTANT DU LITIGE ===============

-- =====================================================================
--  QUI RÉCLAME LE MONTANT DU LITIGE : LIBELLÉS RACCOURCIS + OPTION
--  « AUTRE » (31/08/2026, même jour)
--
--  2 retours utilisateur sur la fonctionnalité précédente : libellés trop
--  longs (demande explicitement le plus court possible) ; ajouter une
--  option « autre » pour les cas où ni « client » ni « partie adverse » ne
--  convient (nature de la somme différente) — avec une précision libre,
--  même patron que statut_procedure/statut_procedure_precision déjà
--  utilisé dans ce schéma.
--
--  Pas d'usage de 'autre' dans ce même script (aucun INSERT/UPDATE ne le
--  référence ici) : l'ALTER TYPE ADD VALUE seul, sans utilisation dans la
--  même transaction, ne bute pas sur le piège déjà rencontré le 17-18/08.
-- =====================================================================
ALTER TYPE sens_montant_litige ADD VALUE 'autre';

ALTER TABLE dossiers ADD COLUMN montant_litige_sens_precision VARCHAR(120);
-- =============== FIN LIBELLÉS RACCOURCIS + OPTION AUTRE ===============

-- =====================================================================
--  RÉINITIALISATION DE MOT DE PASSE EN LIBRE-SERVICE (31/08/2026)
--
--  Comble un gap documenté depuis le 17/08/2026 : un utilisateur qui
--  oublie son mot de passe n'avait aucun moyen de le récupérer lui-même
--  (devait demander à un associé/admin). Jeton à usage unique, courte
--  durée de vie, seul le hash est stocké (jamais le jeton en clair,
--  même principe que les mots de passe) — un jeton compromis en base ne
--  permet pas de réinitialiser un compte.
-- =====================================================================
CREATE TABLE reinitialisations_mot_de_passe (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    jeton_hash     VARCHAR(64) NOT NULL,   -- sha256 hex du jeton envoyé par e-mail
    expire_le      TIMESTAMPTZ NOT NULL,
    utilise_le     TIMESTAMPTZ,
    demande_ip     VARCHAR(64),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_reinit_mdp_utilisateur ON reinitialisations_mot_de_passe(utilisateur_id);
CREATE UNIQUE INDEX idx_reinit_mdp_jeton ON reinitialisations_mot_de_passe(jeton_hash);
-- =============== FIN RÉINITIALISATION DE MOT DE PASSE ===============

-- =====================================================================
--  CONSOLIDATION DES COULEURS DE CHEMISE À 6 COULEURS (03/09/2026)
--
--  Demande utilisateur : Civil → jaune ; Commercial → bleu ; Pénal →
--  orange ; Social → vert ; Administratif et fiscal → violet ; Conseil
--  et divers → gris (couleur "rouge" retirée du référentiel).
--
--  Seuls 4 codes changent réellement de couleur — les 21 autres étaient
--  déjà conformes à ce découpage : PEN (rouge→orange) et FON/IMM/ARB
--  (orange/violet→gris, rejoignant le panier « divers » où toutes les
--  matières de conseil étaient déjà). Mapping des codes non nommés
--  explicitement par l'utilisateur (FON/IMM/ARB/NUM/AUT/IND → divers)
--  déduit par Claude — à corriger via une nouvelle UPDATE si besoin.
--
--  couleur_chemise des dossiers déjà enregistrés (dénormalisée à la
--  création, jamais mise à jour depuis) recalculée dans la foulée.
-- =====================================================================
UPDATE codes_matiere SET couleur = 'orange' WHERE code = 'PEN' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'gris'   WHERE code = 'FON' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'gris'   WHERE code = 'IMM' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'gris'   WHERE code = 'ARB' AND type = 'contentieux';

UPDATE dossiers d SET couleur_chemise = cm.couleur
FROM codes_matiere cm
WHERE cm.code = d.code_matiere AND cm.type = d.pole
  AND d.couleur_chemise IS DISTINCT FROM cm.couleur;
-- =============== FIN CONSOLIDATION COULEURS DE CHEMISE ===============

-- =====================================================================
--  RETOUR AUX 7 COULEURS DE CHEMISE D'ORIGINE (03/09/2026, même jour)
--
--  Annule et remplace le bloc précédent, à la demande explicite de
--  l'utilisateur : PEN/FON/IMM/ARB reprennent leur couleur d'avant la
--  consolidation (rouge/orange/orange/violet). L'historique ci-dessus
--  n'est pas réécrit — même convention que la marche arrière Of Counsel
--  du 30/08/2026.
-- =====================================================================
UPDATE codes_matiere SET couleur = 'rouge'  WHERE code = 'PEN' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'orange' WHERE code = 'FON' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'orange' WHERE code = 'IMM' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'violet' WHERE code = 'ARB' AND type = 'contentieux';

UPDATE dossiers d SET couleur_chemise = cm.couleur
FROM codes_matiere cm
WHERE cm.code = d.code_matiere AND cm.type = d.pole
  AND d.couleur_chemise IS DISTINCT FROM cm.couleur;
-- =============== FIN RETOUR AUX 7 COULEURS D'ORIGINE ===============

-- =====================================================================
--  DIAGNOSTIC FACTURATION, 3 GAPS COMBLÉS (05/09/2026)
--
--  1) Objet dédié à la facture : jusqu'ici l'objet imprimé sur la note
--     d'honoraires n'était QUE celui du dossier lié (dossiers.objet), sans
--     override possible facture par facture (ex. facture couvrant une
--     phase précise de la procédure, ou un dossier sans objet renseigné).
--     Optionnel, pré-rempli côté écran depuis l'objet du dossier choisi
--     mais éditable, jamais recalculé après création.
--  2) « Autre » (facturer un client sans dossier) : POST /api/factures
--     acceptait déjà client_id seul (aucun dossier requis), mais le
--     formulaire de saisie manuelle de facturation.component.ts n'offrait
--     qu'un choix de dossier — le cas légitime de note d'honoraires hors
--     dossier (consultation ponctuelle, abonnement) n'avait nulle part où
--     s'accrocher côté UI. Aucun changement de schéma : câblage frontend
--     uniquement (voir HISTORY.md).
--  3) Correction d'une facture émise avant tout règlement (PUT
--     /api/factures/:id, factures.js) : évite d'avoir à annuler/recréer
--     pour une simple faute de frappe sur le montant/l'objet/l'échéance
--     tant qu'aucun paiement n'est encore enregistré (le statut passe à
--     partielle/payee au premier paiement, hors de la portée de cette
--     route). Décision actée avec l'utilisateur : pas de cycle de vie
--     brouillon complet (numérotation différée, etc.) — jugé disproportionné
--     par rapport au gain, l'édition directe d'une facture non réglée
--     suffit. Réutilise le palier de permission de factures.annuler (même
--     sensibilité : corriger un montant déjà officiel n'est pas moins
--     engageant que l'annuler).
-- =====================================================================
ALTER TABLE factures ADD COLUMN IF NOT EXISTS objet VARCHAR(240);
-- ============ FIN DIAGNOSTIC FACTURATION (05/09/2026) ============

-- =====================================================================
--  DATE D'OUVERTURE D'ORIGINE — DOSSIERS ANTÉRIEURS À JURIA (10/09/2026)
--
--  Répond à une question de l'utilisateur : comment reprendre dans JURIA
--  un dossier déjà ouvert au cabinet avant sa mise en service, sans fausser
--  les calculs qui se basent sur date_ouverture (job d'alertes honoraires
--  J+3/J+7/J+15, quota pro bono mensuel) ni la numérotation (toujours selon
--  l'année en cours) ? Décision actée après plusieurs allers-retours :
--  - date_ouverture et numero restent TOUJOURS générés comme pour un
--    dossier neuf (date du jour, référence de l'année en cours) — pas
--    d'exception, pas de complexité ajoutée au processus standard.
--  - date_ouverture_origine (nouvelle colonne, nullable) porte la date
--    réelle d'ouverture au cabinet quand elle diffère — purement informatif,
--    affiché sur la fiche dossier, n'entre dans AUCUN calcul métier.
--  Une référence antérieure (numéro papier déjà utilisé) a été envisagée en
--  parallèle puis écartée par l'utilisateur : aucun des dossiers concernés
--  n'a de référence formelle citée dans des pièces déjà échangées.
-- =====================================================================
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS date_ouverture_origine DATE;
-- ============ FIN DATE D'OUVERTURE D'ORIGINE ============

-- =====================================================================
--  ÉCHÉANCIER : TYPES « DILIGENCE »/« AUTRE » + ÉCHÉANCES ADMINISTRATIVES
--  DU CABINET ENFIN BRANCHÉES (11/09/2026)
--
--  Répond à une demande de l'utilisateur : le menu déroulant de
--  l'Échéancier n'exposait que 6 des 8 types déjà prévus par l'ENUM
--  type_evenement (Rendez-vous et Relance client manquaient à l'écran),
--  aucun n'incluait de notion générique de « diligence »/« démarche », et
--  aucune option « Autre ». Ajouté : 'diligence' (signification, mise en
--  demeure, formalité… tout ce qui ne rentre pas déjà dans un type précis)
--  et 'autre' + une colonne de précision libre, même principe déjà utilisé
--  ailleurs dans JURIA (depenses.precision, montant_litige_sens_precision).
--
--  Deuxième volet, plus significatif : la table echeances_administratives
--  (échéances fiscales/sociales/ordinales du CABINET, sans dossier),
--  prévue dans le tout premier schéma et déjà pré-remplie (TVA, INPS, ITS,
--  IS, patente, Ordre des avocats, assurance RC pro — voir plus haut dans
--  ce fichier) n'a JAMAIS été reliée à la moindre route ni au moindre
--  écran depuis le 16/08/2026 — gap trouvé en répondant à la question de
--  l'utilisateur sur les délais non rattachés à un dossier. Les catalogues
--  listes_valeurs('categorie_echeance') et listes_valeurs('periodicite')
--  existaient déjà eux aussi, jamais exposés. Comblé ici par un nouveau
--  fichier de routes (backend/src/routes/echeances-administratives.js),
--  réutilisant GET /api/listes-valeurs (déjà générique) pour les 2
--  catalogues plutôt que d'en recréer.
--
--  ⚠️ Piège de migration déjà connu (ALTER TYPE ADD VALUE + usage de la
--  nouvelle valeur dans le MÊME script importé via `gcloud sql import
--  sql`) : à scinder en imports séquentiels au moment du déploiement,
--  comme à chaque fois précédemment (voir CLAUDE.md).
-- =====================================================================
ALTER TYPE type_evenement ADD VALUE 'diligence';
ALTER TYPE type_evenement ADD VALUE 'autre';
ALTER TABLE evenements ADD COLUMN precision TEXT;  -- si type = 'autre'

INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','echeances_admin.gerer',TRUE),
 ('associe_fondateur','echeances_admin.gerer',TRUE),
 ('admin_general','echeances_admin.gerer',TRUE),
 ('admin_it','echeances_admin.gerer',TRUE),
 ('comptable','echeances_admin.gerer',TRUE);
-- ============ FIN ÉCHÉANCIER : DILIGENCE/AUTRE + ÉCHÉANCES ADMIN ============

-- =====================================================================
--  INTERCONNEXION RÔLE D'AUDIENCE / REGISTRE DU COURRIER / DOSSIERS
--  (11/09/2026)
--
--  Répond à une question de l'utilisateur : « Rôle d'audience » et
--  « Registre du courrier » ont-ils un renvoi vers le dossier, et le
--  courrier peut-il être versé dans la GED ? Diagnostic avant correction
--  (pas de nouvelle donnée à créer, juste du code manquant) :
--  - courriers.document_id existait déjà (« pièce numérisée (GED) ») mais
--    n'était jamais renseigné par aucune route — aucun moyen de joindre le
--    scan d'un courrier à son enregistrement.
--  - La table `diligences` (planning des diligences, promis par le
--    commentaire d'origine de audiences.js) et son catalogue
--    listes_valeurs('type_diligence') existaient déjà, pré-remplis, mais
--    seul le déclencheur automatique de courriers.js y écrivait — aucune
--    route pour les consulter, créer à la main ou les faire évoluer.
--  - `audiences` (table du Rôle d'audience) n'avait aucune visibilité
--    depuis la fiche dossier (contrairement à documents/factures/temps/
--    taches/courriers) — gap comblé par un nouveau panneau en lecture
--    seule sur la fiche dossier plutôt qu'un lien vers Rôle d'audience
--    (modèle hebdomadaire, ne peut pas être filtré par dossier — même
--    limite déjà actée le 06-07/09/2026).
--  - Trouvé au passage en construisant ce panneau : `audiences` a un
--    `ON DELETE CASCADE` sur dossier_id comme documents/temps/evenements/
--    taches (déjà protégés contre une suppression silencieuse de dossier)
--    mais audiences en était absent — ajouté à TABLES_ACTIVITE_DOSSIER
--    (dossiers.js), pas de changement de schéma pour ce point précis.
--  - Bug préexistant trouvé en écrivant un test honnête (pas supposé) sur
--    le déclencheur automatique : la table `declencheurs` seedée dès le
--    premier schéma prévoit 2 règles ('assignation'->audience,
--    'convocation'->diligence) dont le `source_code` ne correspond à
--    AUCUNE valeur réelle de l'ENUM `type_courrier` (seulement lettre/
--    acte_huissier/acte_notaire/decision_justice/conclusions/
--    courrier_officiel/administratif/autre) — impossible de créer un
--    courrier de ce type, donc ces 2 règles n'ont jamais pu se déclencher
--    depuis le 16/08/2026. Corrigé en ajoutant les 2 valeurs manquantes à
--    l'ENUM plutôt qu'en réécrivant les règles (matérialise ce que les
--    déclencheurs prévoyaient déjà).
-- =====================================================================
ALTER TYPE type_courrier ADD VALUE 'assignation';
ALTER TYPE type_courrier ADD VALUE 'convocation';

INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY['audiences.diligence.gerer']) AS a
ON CONFLICT (role, action_code) DO NOTHING;
-- ============ FIN INTERCONNEXION AUDIENCE/COURRIER/DOSSIERS ============

-- =====================================================================
--  ÉCHÉANCES ADMINISTRATIVES : FORMULE AUTO-CALCULÉE + LIEN DÉPENSES
--  (11/09/2026)
--
--  Suite de la question de l'utilisateur sur l'automatisation des
--  échéances administratives récurrentes et le lien avec Dépenses &
--  caisse.
--
--  1) Jusqu'ici, `prochaine_date` était une valeur stockée qu'il fallait
--     avancer manuellement à chaque « Marquer traité » (+1 intervalle) —
--     si personne ne cliquait, la date restait figée dans le passé sans
--     refléter la réalité du calendrier. Remplacé par un calcul dynamique
--     (backend/src/routes/echeances-administratives.js) à partir d'une
--     formule fixée une fois : périodicité + jour du mois + mois d'ancrage
--     (nouvelle colonne mois_echeance, utile pour les échéances
--     annuelles) + dernière période effectivement traitée (nouvelle
--     colonne dernier_traite_le, remplace la mutation de prochaine_date).
--     `prochaine_date` reste en base (NOT NULL) mais devient un simple
--     repère historique/de secours pour les échéances récurrentes — la
--     valeur réellement affichée est recalculée à la volée à chaque
--     lecture, toujours exacte, sans dérive possible.
--  2) L'IS (Acomptes provisionnels) avait 3 échéances par an à dates
--     fixes inégales (31 mars / 31 juillet / 30 novembre) — pas un vrai
--     rythme "tous les 3 mois". Modélisé en 3 lignes annuelles distinctes
--     plutôt que de forcer un rythme trimestriel qui aurait dérivé.
--  3) Nouvelle colonne echeances_administratives.depense_id : au moment
--     de « Marquer traité » une échéance qui implique un vrai paiement,
--     possibilité de créer/lier la dépense réellement décaissée dans
--     Dépenses & caisse (montant réel, pas l'estimation) plutôt que deux
--     mondes disjoints comme aujourd'hui. Nouvelle catégorie de dépense
--     dédiée (aucune des catégories existantes ne correspond à un impôt/
--     une charge sociale — tout aurait été noyé dans "Autre").
-- =====================================================================
ALTER TABLE echeances_administratives ADD COLUMN mois_echeance INT;      -- 1-12, ancrage pour periodicite='annuelle'
ALTER TABLE echeances_administratives ADD COLUMN dernier_traite_le DATE; -- dernière période effectivement traitée
ALTER TABLE echeances_administratives ADD COLUMN depense_id UUID REFERENCES depenses(id) ON DELETE SET NULL;

-- Rétro-calcule jour_echeance/mois_echeance des échéances annuelles déjà
-- en base (patente, Ordre, assurance) à partir de leur prochaine_date
-- actuelle — exact quelle que soit la date à laquelle le schéma a été
-- chargé la première fois, pas une valeur devinée.
UPDATE echeances_administratives
SET jour_echeance = EXTRACT(DAY FROM prochaine_date)::int,
    mois_echeance = EXTRACT(MONTH FROM prochaine_date)::int
WHERE periodicite = 'annuelle' AND jour_echeance IS NULL;

-- IS : scinde l'unique ligne trimestrielle en 3 lignes annuelles à dates
-- fixes (31/03, 31/07, 30/11), conformément à la réalité fiscale déjà
-- documentée dans les observations de cette échéance.
UPDATE echeances_administratives
SET periodicite = 'annuelle', jour_echeance = 31, mois_echeance = 3
WHERE libelle = 'Acomptes provisionnels Impôt sur les Sociétés (IS)' AND periodicite = 'trimestrielle';

INSERT INTO echeances_administratives (categorie, libelle, periodicite, jour_echeance, mois_echeance, prochaine_date, statut, observations)
SELECT categorie, libelle, 'annuelle', 31, 7,
       make_date(EXTRACT(YEAR FROM prochaine_date)::int, 7, 31), statut, observations
FROM echeances_administratives
WHERE libelle = 'Acomptes provisionnels Impôt sur les Sociétés (IS)' AND jour_echeance = 31 AND mois_echeance = 3
UNION ALL
SELECT categorie, libelle, 'annuelle', 30, 11,
       make_date(EXTRACT(YEAR FROM prochaine_date)::int, 11, 30), statut, observations
FROM echeances_administratives
WHERE libelle = 'Acomptes provisionnels Impôt sur les Sociétés (IS)' AND jour_echeance = 31 AND mois_echeance = 3;

ALTER TYPE categorie_depense ADD VALUE 'charges_fiscales_sociales';
-- ============ FIN ÉCHÉANCES ADMINISTRATIVES : FORMULE + LIEN DÉPENSES ============

-- =====================================================================
--  ÉCHÉANCES ADMINISTRATIVES DU CABINET : DÉPLACÉES VERS CABINET (12/09/2026)
--
--  Demande explicite de l'utilisateur, suite à une remarque sur la
--  confidentialité : la consultation des échéances administratives
--  (TVA, INPS, ITS, IS, patente, Ordre, assurance) était gardée par
--  `echeancier.consulter`, ouvert à quasiment tout le cabinet — la
--  gestion (echeances_admin.gerer) était déjà correctement resserrée
--  depuis sa création la veille (associé/associé-fondateur/admin
--  général/admin IT/comptable), mais pas la simple consultation.
--
--  Déplacé du module « Échéances » vers « Cabinet » (audience proche :
--  direction/finance) plutôt que dans Accès & permissions (écarté :
--  ce module est verrouillé en dur au code sur associe/admin_general/
--  admin_it UNIQUEMENT — le Comptable, premier concerné en pratique par
--  ces obligations, en est structurellement exclu, décision volontaire
--  du 17/08/2026 pour protéger la gestion des comptes/permissions, sans
--  rapport avec ce sujet).
--
--  Nouvelle permission DÉDIÉE (echeances_admin.consulter) plutôt que
--  réutiliser cabinet.consulter : ce dernier exclut volontairement
--  l'associé-fondateur (confidentialité des taux horaires de l'équipe,
--  29/08/2026) — un motif sans rapport avec les obligations fiscales,
--  qui n'ont pas à hériter de cette exclusion précise. Seedée au même
--  périmètre que echeances_admin.gerer (déjà correct depuis hier).
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','echeances_admin.consulter',TRUE),
 ('associe_fondateur','echeances_admin.consulter',TRUE),
 ('admin_general','echeances_admin.consulter',TRUE),
 ('admin_it','echeances_admin.consulter',TRUE),
 ('comptable','echeances_admin.consulter',TRUE);
-- ============ FIN ÉCHÉANCES ADMINISTRATIVES DÉPLACÉES VERS CABINET ============

-- =====================================================================
--  RESPONSABLE DOSSIER RÉSERVÉ AUX AVOCATS + INTERVENANT(S) (12/09/2026)
--
--  Demande explicite de l'utilisateur : distinguer le « Responsable
--  dossier » (déontologiquement réservé à un avocat — associé,
--  associé-fondateur, Of Counsel, avocat stagiaire, collaborateur) du
--  « Porteur »/« Intervenant(s) » (n'importe quel statut, ex. juriste
--  collaborateur, peut travailler sur le dossier sans en être
--  responsable). Nom final retenu par l'utilisateur : « Intervenant(s) ».
--
--  Contrôle NON rétroactif (décision explicite) : la règle avocat-only
--  n'est vérifiée qu'à la création/modification du responsable, aucune
--  correction forcée des dossiers déjà en base avec un responsable
--  non-avocat (autorisé par l'ancienne règle).
--
--  dossier_intervenants existait déjà dans le schéma depuis l'origine
--  (lue uniquement par facturePdf.js pour « Dossier suivi par », jamais
--  de route d'écriture/écran) — juste exposée ici via une nouvelle
--  permission dédiée, ouverte à tous les 13 rôles par défaut (ajouter/
--  retirer un intervenant n'a pas la sensibilité de l'attribution du
--  responsable, laissée sans restriction particulière comme les autres
--  actions de gestion courante de la fiche dossier, ex.
--  dossiers.parties.gerer/dossiers.clients_additionnels.gerer).
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY['dossiers.intervenants.gerer']) AS a
ON CONFLICT (role, action_code) DO NOTHING;
-- ============ FIN RESPONSABLE DOSSIER AVOCAT-ONLY + INTERVENANT(S) ============

-- =====================================================================
--  MESSAGERIE : PRÉSENCE + NOTIFICATION E-MAIL + ACCUSÉ DE LECTURE
--  (13/09/2026, demande différée le 11/09/2026, reprise sur demande
--  explicite de l'utilisateur après l'audit de la messagerie)
--
--  Présence : pas de Redis/Memorystore (écarté explicitement le
--  11/09/2026, cohérent avec le choix LISTEN/NOTIFY du 17/08/2026) —
--  une simple table Postgres, alimentée par le ping SSE déjà existant
--  (25s, messagerie.js) sans nouveau timer. « En ligne » = dernière
--  activité de moins de ~45s (calculé à la lecture, pas stocké) — un
--  ping manqué ne fait pas passer quelqu'un hors ligne à tort, et une
--  déconnexion sale (crash, coupure réseau) s'auto-corrige sans job de
--  ménage dédié une fois la fenêtre de 45s dépassée.
-- =====================================================================
CREATE TABLE presence_utilisateurs (
    utilisateur_id    UUID PRIMARY KEY REFERENCES utilisateurs(id) ON DELETE CASCADE,
    derniere_activite TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Notification e-mail groupée par conversation (pas un e-mail par
-- message) : ce marqueur empêche de renotifier tant que le destinataire
-- n'a pas effectivement lu la conversation depuis la dernière fois —
-- une fois qu'il lit (dernier_lu_le avance), un nouveau message non lu
-- 10 minutes plus tard pourra de nouveau déclencher un e-mail.
ALTER TABLE conversation_participants ADD COLUMN dernier_email_notifie_le TIMESTAMPTZ;

-- Marqueur « Important » posé par l'auteur au moment de l'envoi (même
-- jour, 13/09/2026, en amendement suite à une remarque de l'utilisateur :
-- la seule règle « ≥2 messages non lus » ratait le cas d'un message
-- UNIQUE mais réellement important). Décision : pas de détection
-- automatique de l'importance (contenu, mots-clés) — trop incertain et
-- plus complexe qu'utile pour ce besoin ; seul l'auteur sait vraiment si
-- son message est important, comme il le fait déjà pour l'urgence d'un
-- dossier. Le job de notification (messagerieNotifications.js) notifie
-- désormais dès qu'un message non lu est marqué important, même seul,
-- SANS attendre un 2e message.
ALTER TABLE messages ADD COLUMN important BOOLEAN NOT NULL DEFAULT FALSE;
-- ============ FIN MESSAGERIE : PRÉSENCE + E-MAIL + ACCUSÉ DE LECTURE ============

-- =====================================================================
--  ATELIER D'ACTES : MODÈLES DYNAMIQUES + CYCLE BROUILLON/ÉDITION/PDF
--  (13/09/2026, demande explicite de l'utilisateur, suite à une analyse
--  des pratiques du secteur)
--
--  Jusqu'ici les 4 modèles étaient codés en dur dans actes.js (objet JS
--  `MODELES`, fonctions de fusion) — aucun moyen d'en ajouter sans toucher
--  au code, et le résultat généré (texte brut) n'était ni modifiable ni
--  imprimable proprement (juste un <pre> figé). Remplacé par une vraie
--  table, sur le modèle de `ressources_biblio` : un `corps` texte avec
--  placeholders {{...}}, fusionnés par une fonction de substitution simple
--  (voir actes.js, applatirContexte()/fusionner()) — pas un moteur de
--  template externe, cohérent avec le reste du projet (pas de nouvelle
--  dépendance). Les 4 modèles d'origine sont migrés à l'identique (même
--  texte, juste réécrit en placeholders) + une entrée « Autre » (squelette
--  vierge) + 7 squelettes structurels supplémentaires (assignation,
--  requête, mémoire, compte rendu d'audience, lettre de constitution,
--  avis juridique, courrier de transmission) — volontairement minimaux
--  (en-tête + objet + corps à compléter), à enrichir par le cabinet
--  lui-même via le nouvel écran de gestion des modèles : je ne suis pas
--  en position de rédiger un contenu juridique de fond fiable pour des
--  actes de procédure OHADA précis.
-- =====================================================================
CREATE TABLE modeles_actes (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code       VARCHAR(60) UNIQUE NOT NULL,
    nom        VARCHAR(200) NOT NULL,
    categorie  categorie_document NOT NULL DEFAULT 'autre',
    corps      TEXT NOT NULL,
    actif      BOOLEAN NOT NULL DEFAULT TRUE,
    cree_par   UUID REFERENCES utilisateurs(id),
    cree_le    TIMESTAMPTZ NOT NULL DEFAULT now(),
    modifie_le TIMESTAMPTZ
);

INSERT INTO modeles_actes (code, nom, categorie, corps) VALUES
('mise_en_demeure', 'Mise en demeure (recouvrement)', 'correspondance',
$${{cabinet_raison_sociale}}
{{cabinet_forme}}
{{cabinet_adresse}} — {{cabinet_telephone}} — {{cabinet_email}}
RCCM {{cabinet_rccm}} · NIF {{cabinet_nif}}

Bamako, le {{date}}

À l'attention de : {{destinataire}}
Réf. dossier : {{dossier_numero}}

Objet : MISE EN DEMEURE — {{dossier_objet_ou_intitule}}

Maître,

Nous avons été saisis par notre client {{client}} dans le cadre du dossier référencé en objet.

Malgré nos précédentes relances, nous constatons à ce jour l'absence de règlement de la créance
due, ainsi que le rappellent les pièces du dossier.

En conséquence, nous vous mettons en demeure, par la présente, de bien vouloir régulariser
votre situation dans un délai de QUINZE (15) jours à compter de la réception des présentes,
faute de quoi nous serons contraints d'engager toute voie de droit utile, y compris judiciaire,
sans autre avis ni sommation, aux frais, risques et périls du débiteur.

Sous toutes réserves.

Visas : Code civil (obligations), Acte uniforme OHADA portant organisation des procédures
simplifiées de recouvrement et des voies d'exécution.

{{avocat}}
{{cabinet_forme}}$$),

('lettre_mission', 'Lettre de mission / d''engagement', 'correspondance',
$${{cabinet_raison_sociale}}
{{cabinet_adresse}} — {{cabinet_telephone}} — {{cabinet_email}}

Bamako, le {{date}}

À l'attention de : {{client}}
Réf. dossier : {{dossier_numero}}

Objet : Lettre de mission — {{dossier_intitule}}

Cher client, chère cliente,

Nous vous confirmons par la présente les termes de notre mission dans le dossier référencé
en objet : {{dossier_objet_ou_intitule}}.

Cette lettre a pour objet de préciser l'étendue de notre mandat, les modalités d'intervention
du cabinet {{cabinet_raison_sociale}}, ainsi que les conditions de facturation applicables
(mode d'honoraires : {{dossier_mode_honoraires}}).

Nous vous remercions de nous retourner un exemplaire signé pour accord.

{{avocat}}
Pour {{cabinet_raison_sociale}}$$),

('demande_provision', 'Demande de provision', 'correspondance',
$${{cabinet_raison_sociale}}
Compte CARPA : {{cabinet_compte_carpa}}

Bamako, le {{date}}

À l'attention de : {{client}}
Réf. dossier : {{dossier_numero}} — {{dossier_intitule}}

Objet : Demande de provision sur honoraires et frais

Cher client, chère cliente,

Dans le cadre du suivi de votre dossier, nous vous prions de bien vouloir procéder au
versement d'une provision destinée à couvrir les diligences à venir ainsi que les frais
et débours prévisibles (huissier, greffe, expertise, le cas échéant).

Nous restons à votre disposition pour toute précision.

{{avocat}}$$),

('conclusions_trame', 'Trame de conclusions', 'conclusions',
$$POUR : {{client}}
CONTRE : {{partie_adverse}}

CONCLUSIONS

Dossier : {{dossier_numero}} — {{dossier_intitule}}
Juridiction : {{dossier_juridiction}}

PLAISE À LA JURIDICTION

RAPPEL DES FAITS ET DE LA PROCÉDURE
[à compléter]

DISCUSSION
[à compléter]

PAR CES MOTIFS

Il est demandé à la juridiction de :
- [à compléter]

SOUS TOUTES RÉSERVES

{{avocat}}
{{cabinet_forme}}
Fait à Bamako, le {{date}}$$),

('assignation', 'Assignation', 'conclusions',
$${{cabinet_raison_sociale}}
{{cabinet_forme}}

ASSIGNATION

Dossier : {{dossier_numero}} — {{dossier_intitule}}
Juridiction : {{dossier_juridiction}}

L'AN {{date}}

À LA REQUÊTE DE : {{client}}

J'AI, HUISSIER SOUSSIGNÉ, DONNÉ ASSIGNATION À :
{{partie_adverse}}

D'AVOIR À COMPARAÎTRE devant la juridiction susvisée, à l'effet de s'entendre :

EXPOSÉ DES FAITS
[à compléter]

MOYENS ET DISCUSSION
[à compléter]

PAR CES MOTIFS
[à compléter]

SOUS TOUTES RÉSERVES

{{avocat}}
{{cabinet_forme}}$$),

('requete', 'Requête', 'conclusions',
$${{cabinet_raison_sociale}}

REQUÊTE

Dossier : {{dossier_numero}} — {{dossier_intitule}}
Juridiction : {{dossier_juridiction}}

À MONSIEUR/MADAME LE PRÉSIDENT DE LA JURIDICTION

A l'honneur de vous exposer respectueusement ce qui suit pour le compte de {{client}} :

EXPOSÉ DES FAITS
[à compléter]

DISCUSSION
[à compléter]

PAR CES MOTIFS

Plaise à la juridiction de :
- [à compléter]

SOUS TOUTES RÉSERVES

Fait à Bamako, le {{date}}

{{avocat}}
{{cabinet_forme}}$$),

('memoire', 'Mémoire (recours/appel)', 'conclusions',
$${{cabinet_raison_sociale}}

MÉMOIRE

Dossier : {{dossier_numero}} — {{dossier_intitule}}
Juridiction : {{dossier_juridiction}}

POUR : {{client}}
CONTRE : {{partie_adverse}}

RAPPEL DE LA PROCÉDURE ET DE LA DÉCISION ENTREPRISE
[à compléter]

MOYENS
[à compléter]

PAR CES MOTIFS

Il est demandé de :
- [à compléter]

SOUS TOUTES RÉSERVES

Fait à Bamako, le {{date}}

{{avocat}}
{{cabinet_forme}}$$),

('compte_rendu_audience', 'Compte rendu d''audience', 'note_interne',
$$COMPTE RENDU D'AUDIENCE

Dossier : {{dossier_numero}} — {{dossier_intitule}}
Juridiction : {{dossier_juridiction}}
Date de l'audience : {{date}}

Présents :
[à compléter]

Déroulement de l'audience :
[à compléter]

Décision / renvoi :
[à compléter]

Suites à donner :
[à compléter]

Rédigé par {{avocat}}$$),

('lettre_constitution', 'Lettre de constitution d''avocat', 'correspondance',
$${{cabinet_raison_sociale}}
{{cabinet_adresse}} — {{cabinet_telephone}} — {{cabinet_email}}

Bamako, le {{date}}

À l'attention de : {{destinataire}}
Réf. dossier : {{dossier_numero}} — {{dossier_intitule}}

Objet : Constitution d'avocat

Maître,

Nous avons l'honneur de vous informer que le cabinet {{cabinet_raison_sociale}} se constitue
pour la défense des intérêts de {{client}} dans le cadre du dossier référencé en objet.

Nous vous remercions de bien vouloir nous adresser désormais toute correspondance relative
à cette affaire.

{{avocat}}
{{cabinet_forme}}$$),

('avis_juridique', 'Avis juridique / Legal opinion', 'recherche',
$${{cabinet_raison_sociale}}

AVIS JURIDIQUE

Dossier : {{dossier_numero}} — {{dossier_intitule}}
Destinataire : {{client}}
Date : {{date}}

QUESTION POSÉE
[à compléter]

RÉSUMÉ DE L'AVIS
[à compléter]

ANALYSE
[à compléter — visas, textes applicables, jurisprudence]

CONCLUSION / RECOMMANDATION
[à compléter]

Cet avis est établi sur la base des éléments communiqués à la date ci-dessus et ne saurait
engager le cabinet au-delà des informations fournies.

{{avocat}}
{{cabinet_forme}}$$),

('courrier_transmission', 'Courrier de transmission', 'correspondance',
$${{cabinet_raison_sociale}}
{{cabinet_adresse}} — {{cabinet_telephone}} — {{cabinet_email}}

Bamako, le {{date}}

À l'attention de : {{destinataire}}
Réf. dossier : {{dossier_numero}} — {{dossier_intitule}}

Objet : Transmission de pièces

Maître, Madame, Monsieur,

Nous vous prions de bien vouloir trouver ci-joint, pour votre information/attribution,
les pièces suivantes :
- [à compléter]

Restant à votre disposition pour toute précision utile.

{{avocat}}$$),

('autre', 'Autre (page vierge)', 'autre',
$${{cabinet_raison_sociale}}
{{cabinet_adresse}} — {{cabinet_telephone}} — {{cabinet_email}}

Bamako, le {{date}}

Réf. dossier : {{dossier_numero}} — {{dossier_intitule}}

Objet : [à préciser]


[Rédiger librement le contenu ici]


{{avocat}}
{{cabinet_forme}}$$);

-- Nouvelle permission dédiée à la gestion du catalogue de modèles
-- (distincte de « générer un acte », qui reste ouverte par défaut) —
-- cluster direction/administratif, même esprit que parametres.cabinet.modifier.
INSERT INTO permissions_role (role, action_code, autorise) VALUES
 ('associe','actes.modeles.gerer',TRUE),
 ('associe_fondateur','actes.modeles.gerer',TRUE),
 ('admin_general','actes.modeles.gerer',TRUE),
 ('admin_it','actes.modeles.gerer',TRUE);

-- Cycle d'édition (13/09/2026) : documents n'avait jamais été modifié après
-- création (aucun UPDATE nulle part dans le code avant ce jour) — ajout de
-- l'audit minimal correspondant, même patron que valide_par/valide_le
-- ailleurs dans le schéma.
ALTER TABLE documents ADD COLUMN modifie_le TIMESTAMPTZ;
ALTER TABLE documents ADD COLUMN modifie_par UUID REFERENCES utilisateurs(id);
-- ============ FIN ATELIER D'ACTES : MODÈLES + CYCLE ÉDITION/PDF ============

-- =====================================================================
--  MESSAGERIE : MASQUER / ARCHIVER / SUPPRIMER (personnel, non destructif)
--  (13/09/2026, demande explicite de l'utilisateur — modèle WhatsApp)
--
--  Principe central, validé avec l'utilisateur : ces 3 actions sur une
--  conversation, + la suppression d'un message précis, ne modifient QUE
--  la vue de leur auteur — jamais visibles chez les autres participants,
--  AUCUNE ligne réellement supprimée en base (la traçabilité du cabinet
--  reste intacte pour tout le monde sauf pour soi-même). On ne "quitte"
--  jamais une conversation (pas de "Quitter un groupe" demandé) : les
--  nouveaux messages continuent d'arriver normalement.
--
--  Comportement différencié à la relecture (calculé, pas stocké tel quel) :
--   - masquee_le   : reste caché indéfiniment, y compris si de nouveaux
--                    messages arrivent — seule une action explicite
--                    "afficher" (masquee_le remis à NULL) la fait revenir.
--   - archivee_le  : caché de la liste par défaut, mais réapparaît tout
--                    seul dès qu'un nouveau message arrive après cette date.
--   - supprimee_le : caché de la liste par défaut, réapparaît lui aussi
--                    dès qu'un nouveau message arrive après cette date —
--                    MAIS sert aussi de barrière définitive sur l'historique :
--                    tous les messages antérieurs à cette date restent
--                    invisibles pour cette personne pour toujours (même
--                    une fois la conversation réapparue avec de nouveaux
--                    messages), exactement le comportement "Supprimer la
--                    discussion" de WhatsApp.
-- =====================================================================
ALTER TABLE conversation_participants ADD COLUMN masquee_le TIMESTAMPTZ;
ALTER TABLE conversation_participants ADD COLUMN archivee_le TIMESTAMPTZ;
ALTER TABLE conversation_participants ADD COLUMN supprimee_le TIMESTAMPTZ;

-- Suppression d'un message précis, pour soi-même uniquement : table de
-- jointure plutôt qu'une colonne sur `messages` (qui n'a aucune notion
-- d'auteur multiple à qui s'adresser individuellement) — chaque
-- participant qui supprime un message chez lui obtient sa propre ligne,
-- les autres continuent de voir le message normalement.
CREATE TABLE messages_masques (
    message_id     UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
    masque_le      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, utilisateur_id)
);

-- Catalogue de permissions : 4 nouvelles actions, ouvertes à tous les
-- rôles par défaut (aucune n'est destructrice pour autrui, cf. ci-dessus).
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, a, TRUE
FROM unnest(enum_range(NULL::role_utilisateur)) AS r
CROSS JOIN unnest(ARRAY[
  'messagerie.conversation.masquer','messagerie.conversation.archiver',
  'messagerie.conversation.supprimer','messagerie.message.supprimer'
]) AS a;
-- ============ FIN MESSAGERIE : MASQUER / ARCHIVER / SUPPRIMER ============

-- =====================================================================
--  DISCIPLINE DE FACTURATION — BLOC A : FORMALISATION À LA CRÉATION
--  (18/09/2026, suite à une discussion approfondie avec l'utilisateur sur
--  l'incitation à facturer systématiquement les dossiers non pro bono —
--  voir CLAUDE.md/HISTORY.md pour la synthèse complète de la conception.
--  Principe directeur retenu : jamais bloquer une action liée à un délai
--  de procédure — ce bloc agit uniquement sur la formalisation à
--  l'ouverture, jamais sur la capacité à travailler le dossier ensuite.)
--
--  mode_honoraires devient obligatoire CÔTÉ APPLICATION (POST /api/dossiers
--  refuse désormais sa création sans lui) — pas de contrainte NOT NULL en
--  base : des dossiers réels existent déjà sans cette valeur, une
--  contrainte dure casserait leur lecture/mise à jour. Nouvelle valeur
--  d'ENUM 'autre' (cas d'urgence — référé de nuit, garde à vue — où les
--  honoraires ne peuvent pas encore être fixés) + sa précision libre.
ALTER TYPE mode_honoraires ADD VALUE IF NOT EXISTS 'autre';

ALTER TABLE dossiers ADD COLUMN mode_honoraires_precision TEXT;

-- Montant convenu avec le client : PAS une facture (aucun document fiscal
-- émis à ce stade) — une donnée de référence qui pré-remplira la vraie
-- facture le moment venu (même principe que factures.objet pré-rempli
-- depuis dossiers.objet, 05/09/2026). Verrouillé côté application aux
-- modes forfait/consultation/abonnement (décision explicite de
-- l'utilisateur, 18/09/2026) — sans objet pour temps passé/success
-- fee/autre, où aucun chiffre ferme n'existe à l'ouverture.
ALTER TABLE dossiers ADD COLUMN montant_convenu_xof NUMERIC(14,0);

-- Lettre de mission générée automatiquement à la création (réutilise le
-- modèle 'lettre_mission' déjà seedé dans modeles_actes le 13/09/2026,
-- jusqu'ici jamais déclenché nulle part) — exceptions actées avec
-- l'utilisateur : mode 'abonnement' (convention-cadre déjà signée en
-- amont) et mode 'success_fee' quand le client a déjà un autre dossier en
-- abonnement (la convention-cadre couvre alors aussi ce volet au
-- résultat). lettre_mission_document_id pointe vers le document GED
-- généré, pour l'afficher/le lier depuis la fiche.
ALTER TABLE dossiers ADD COLUMN lettre_mission_document_id UUID REFERENCES documents(id);

-- Suivi du retour signé — purement informatif (n'entre dans aucun calcul,
-- ne bloque jamais rien), simple date renseignée manuellement pour cette
-- première version plutôt que branchée sur le Registre du courrier
-- (simplification assumée : le rattachement automatique via un type de
-- courrier dédié est un raffinement possible plus tard, pas nécessaire
-- pour que le suivi soit déjà utile).
ALTER TABLE dossiers ADD COLUMN lettre_mission_retour_le DATE;

-- Le modèle 'lettre_mission' seedé le 13/09/2026 ne mentionnait que le
-- mode d'honoraires, pas de montant — complété par une ligne
-- supplémentaire (UPDATE ciblé plutôt que réécrire le seed d'origine, qui
-- a déjà été appliqué en production et ne se rejoue pas). Garde
-- idempotente (NOT LIKE) pour ne pas dupliquer la ligne si rejoué.
UPDATE modeles_actes
SET corps = REPLACE(
  corps,
  '(mode d''honoraires : {{dossier_mode_honoraires}}).',
  '(mode d''honoraires : {{dossier_mode_honoraires}} ; montant convenu : {{dossier_montant_convenu}}).'
)
WHERE code = 'lettre_mission' AND corps NOT LIKE '%dossier_montant_convenu%';
-- ============ FIN DISCIPLINE DE FACTURATION — BLOC A ============

-- =====================================================================
--  DISCIPLINE DE FACTURATION — BLOC C : ESCALADE PAR COURRIEL
--  (18/09/2026, même session — voir CLAUDE.md/HISTORY.md)
--
--  Deux alertes indépendantes, même patron idempotent que le job
--  d'alertes honoraires du 18/08/2026 (colonnes booléennes par palier,
--  jamais redéclenchées une fois marquées) :
--   - Impayé (factures.alerte_impaye_j60/j90) : mêmes bornes déjà
--     utilisées par la tuile "Ancienneté des impayés" du Tableau de bord
--     (jours écoulés depuis l'échéance : >60 puis >90 jours) — pas de
--     nouveau seuil inventé.
--   - Jamais facturé (dossiers.alerte_facturation_j30/j60) : mêmes seuils
--     que le marquage visuel du Bloc B (statut_facturation), la même
--     donnée pilotant le mail et le badge visuel.
-- =====================================================================
ALTER TABLE factures ADD COLUMN alerte_impaye_j60 BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE factures ADD COLUMN alerte_impaye_j90 BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE dossiers ADD COLUMN alerte_facturation_j30 BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dossiers ADD COLUMN alerte_facturation_j60 BOOLEAN NOT NULL DEFAULT FALSE;
-- ============ FIN DISCIPLINE DE FACTURATION — BLOC C ============

-- =====================================================================
--  STATUT DE LA PARTIE DANS L'INSTANCE (19/09/2026)
--  (demande explicite de l'utilisateur — information jugée importante,
--  absente jusqu'ici : rien ne capturait la position procédurale de
--  notre client, seule la table dossier_parties existait, et elle ne
--  décrit que les AUTRES parties — adverse, tiers, conseil adverse.)
--
--  Porté par `instances` (pas par `dossiers`) car le libellé — et parfois
--  le statut lui-même — dépend du DEGRÉ : un même camp peut être
--  Demandeur en 1re instance puis Appelant ou Intimé en appel selon qui
--  interjette appel. Le statut est donc toujours rattaché à une instance
--  déjà créée, jamais indépendant.
--
--  Conception discutée et confirmée avec l'utilisateur :
--   - demandeur/defendeur : libellé dérivé du degré côté frontend
--     (Demandeur/Défendeur en 1re instance, référé, exécution ;
--     Demandeur en opposition/Défendeur en opposition ; Appelant/Intimé
--     en appel ; Demandeur au pourvoi/Défendeur au pourvoi en cassation).
--   - intervenant_volontaire/intervenant_force : qualité à part, distincte
--     de demandeur/défendeur (client appelé à une instance à laquelle il
--     n'est pas partie à l'origine, ou ayant intérêt à y intervenir) —
--     libellé invariant quel que soit le degré.
--   - prevenu/partie_civile : axe propre au pénal, invariant quel que
--     soit le degré (confirmé explicitement — pas d'"appelant" en matière
--     pénale dans l'usage du cabinet).
--   - autre + précision libre : même patron que statut_procedure/
--     statut_procedure_precision, pour les cas hors de cette liste.
-- =====================================================================
CREATE TYPE statut_partie_instance AS ENUM
  ('demandeur','defendeur','intervenant_volontaire','intervenant_force','prevenu','partie_civile','autre');

ALTER TABLE instances ADD COLUMN statut_partie statut_partie_instance;
ALTER TABLE instances ADD COLUMN statut_partie_precision TEXT;
-- ============ FIN STATUT DE LA PARTIE DANS L'INSTANCE ============

-- =====================================================================
--  ACTIONS DE CORRECTION MANQUANTES (25/09/2026)
--  Audit « modifier / supprimer / annuler » demandé par l'utilisateur :
--  échéances (traiter/annuler/modifier/reporter), tâches (modifier),
--  pointage (date + correction + calcul des heures), dépenses (retirer),
--  paiements (supprimer), congés approuvés (annuler). Seuls ces 2 points
--  touchent la base — le reste est purement applicatif.
-- =====================================================================
-- Congé approuvé puis annulé (la personne renonce) : jamais supprimé.
ALTER TYPE statut_conge ADD VALUE IF NOT EXISTS 'annule';

-- Les heures de pointage n'étaient jamais calculées (l'écran n'envoyait
-- que arrivée/départ, le compteur mensuel restait à 0 h) : rattrapage des
-- pointages déjà enregistrés.
UPDATE presences SET heures = round((extract(epoch FROM heure_depart - heure_arrivee) / 3600)::numeric, 2)
WHERE heures IS NULL AND heure_arrivee IS NOT NULL AND heure_depart IS NOT NULL AND heure_depart > heure_arrivee;
-- ============ FIN ACTIONS DE CORRECTION MANQUANTES ============

-- =====================================================================
--  ALIGNEMENT DE LA MATRICE DE PERMISSIONS SUR LA PRODUCTION (25/09/2026)
--  Annule et remplace tous les seeds de permissions_role ci-dessus.
--  Audit du 25/09/2026 : la Matrice (Accès & permissions) a été réglée à
--  la main en production (29/08, 30/08, 04/09, 25/09) et ces réglages
--  n'étaient jamais reportés ici — une base neuve divergeait de 237 cases.
--  Ce bloc est la photographie exacte de la production au 25/09/2026
--  (13 rôles × catalogue complet, TRUE et FALSE explicites).
--  ⚠️ Toute modification ultérieure faite dans la Matrice en production
--  doit être reportée ici, sinon la divergence réapparaît.
-- =====================================================================
DELETE FROM permissions_role;
INSERT INTO permissions_role (role, action_code, autorise) VALUES
('associe','documents.creer',TRUE),
('associe','documents.supprimer',TRUE),
('associe','communications.creer',TRUE),
('associe','dossiers.modifier',TRUE),
('associe','dossiers.archiver',TRUE),
('associe','dossiers.supprimer',TRUE),
('associe','dossiers.clients_additionnels.gerer',TRUE),
('associe','dossiers.instances.gerer',TRUE),
('associe','dossiers.parties.gerer',TRUE),
('associe','dossiers.intervenants.gerer',TRUE),
('associe','conflits.soumettre',TRUE),
('associe','conflits.decision',TRUE),
('associe','dossiers.creer',TRUE),
('associe','dossiers.pro_bono.declarer',TRUE),
('associe','clients.consulter',TRUE),
('associe','clients.creer',TRUE),
('associe','clients.modifier',TRUE),
('associe','clients.supprimer',TRUE),
('associe','clients.kyc_piece.ajouter',TRUE),
('associe','clients.kyc_piece.supprimer',TRUE),
('associe','originaux.creer',TRUE),
('associe','originaux.restituer',TRUE),
('associe','echeancier.consulter',TRUE),
('associe','evenements.creer',TRUE),
('associe','evenements.jobs.declencher',TRUE),
('associe','audiences.consulter',TRUE),
('associe','audiences.ligne.creer',TRUE),
('associe','audiences.role.valider',TRUE),
('associe','audiences.role.diffuser',TRUE),
('associe','audiences.retour.saisir',TRUE),
('associe','audiences.diligence.gerer',TRUE),
('associe','courriers.consulter',TRUE),
('associe','courriers.creer',TRUE),
('associe','courriers.statut.modifier',TRUE),
('associe','actes.consulter',TRUE),
('associe','actes.generer',TRUE),
('associe','actes.modeles.gerer',TRUE),
('associe','biblio.creer',TRUE),
('associe','biblio.supprimer',TRUE),
('associe','taches.consulter',TRUE),
('associe','taches.creer',TRUE),
('associe','taches.statut.modifier',TRUE),
('associe','taches.valider',TRUE),
('associe','factures.consulter',TRUE),
('associe','temps.creer',TRUE),
('associe','factures.creer',TRUE),
('associe','factures.paiement.ajouter',TRUE),
('associe','factures.annuler',TRUE),
('associe','depenses.consulter',TRUE),
('associe','depenses.creer',TRUE),
('associe','depenses.decision',TRUE),
('associe','depenses.decaisser',TRUE),
('associe','depenses.petite_caisse.doter',TRUE),
('associe','depenses.vignettes.mouvement',TRUE),
('associe','retrocessions.consulter',TRUE),
('associe','retrocessions.creer',TRUE),
('associe','retrocessions.decaisser',TRUE),
('associe','cabinet.consulter',TRUE),
('associe','cabinet.conge.demander',TRUE),
('associe','cabinet.conge.decision',TRUE),
('associe','cabinet.conge.saisir_pour_autrui',TRUE),
('associe','cabinet.presence.pointer',TRUE),
('associe','cabinet.bulletin.generer',TRUE),
('associe','cabinet.bulletins.consulter',TRUE),
('associe','echeances_admin.consulter',TRUE),
('associe','echeances_admin.gerer',TRUE),
('associe','ia.consulter',TRUE),
('associe','ia.resume',TRUE),
('associe','ia.chronologie',TRUE),
('associe','ia.extraction_faits',TRUE),
('associe','ia.analyse_contrat',TRUE),
('associe','ia.traduction',TRUE),
('associe','ia.comparaison',TRUE),
('associe','messagerie.creer_conversation',TRUE),
('associe','messagerie.envoyer_message',TRUE),
('associe','messagerie.conversation.masquer',TRUE),
('associe','messagerie.conversation.archiver',TRUE),
('associe','messagerie.conversation.supprimer',TRUE),
('associe','messagerie.message.supprimer',TRUE),
('associe','parametres.honoraires.modifier',TRUE),
('associe','parametres.cabinet.modifier',TRUE),
('associe_fondateur','documents.creer',TRUE),
('associe_fondateur','documents.supprimer',FALSE),
('associe_fondateur','communications.creer',TRUE),
('associe_fondateur','dossiers.modifier',FALSE),
('associe_fondateur','dossiers.archiver',FALSE),
('associe_fondateur','dossiers.supprimer',FALSE),
('associe_fondateur','dossiers.clients_additionnels.gerer',FALSE),
('associe_fondateur','dossiers.instances.gerer',FALSE),
('associe_fondateur','dossiers.parties.gerer',FALSE),
('associe_fondateur','dossiers.intervenants.gerer',TRUE),
('associe_fondateur','conflits.soumettre',TRUE),
('associe_fondateur','conflits.decision',FALSE),
('associe_fondateur','dossiers.creer',TRUE),
('associe_fondateur','dossiers.pro_bono.declarer',TRUE),
('associe_fondateur','clients.consulter',TRUE),
('associe_fondateur','clients.creer',TRUE),
('associe_fondateur','clients.modifier',FALSE),
('associe_fondateur','clients.supprimer',FALSE),
('associe_fondateur','clients.kyc_piece.ajouter',TRUE),
('associe_fondateur','clients.kyc_piece.supprimer',FALSE),
('associe_fondateur','originaux.creer',TRUE),
('associe_fondateur','originaux.restituer',FALSE),
('associe_fondateur','echeancier.consulter',FALSE),
('associe_fondateur','evenements.creer',FALSE),
('associe_fondateur','evenements.jobs.declencher',FALSE),
('associe_fondateur','audiences.consulter',TRUE),
('associe_fondateur','audiences.ligne.creer',FALSE),
('associe_fondateur','audiences.role.valider',FALSE),
('associe_fondateur','audiences.role.diffuser',FALSE),
('associe_fondateur','audiences.retour.saisir',FALSE),
('associe_fondateur','audiences.diligence.gerer',TRUE),
('associe_fondateur','courriers.consulter',FALSE),
('associe_fondateur','courriers.creer',FALSE),
('associe_fondateur','courriers.statut.modifier',FALSE),
('associe_fondateur','actes.consulter',TRUE),
('associe_fondateur','actes.generer',TRUE),
('associe_fondateur','actes.modeles.gerer',TRUE),
('associe_fondateur','biblio.creer',TRUE),
('associe_fondateur','biblio.supprimer',FALSE),
('associe_fondateur','taches.consulter',TRUE),
('associe_fondateur','taches.creer',FALSE),
('associe_fondateur','taches.statut.modifier',FALSE),
('associe_fondateur','taches.valider',FALSE),
('associe_fondateur','factures.consulter',FALSE),
('associe_fondateur','temps.creer',TRUE),
('associe_fondateur','factures.creer',FALSE),
('associe_fondateur','factures.paiement.ajouter',FALSE),
('associe_fondateur','factures.annuler',FALSE),
('associe_fondateur','depenses.consulter',FALSE),
('associe_fondateur','depenses.creer',FALSE),
('associe_fondateur','depenses.decision',FALSE),
('associe_fondateur','depenses.decaisser',FALSE),
('associe_fondateur','depenses.petite_caisse.doter',FALSE),
('associe_fondateur','depenses.vignettes.mouvement',FALSE),
('associe_fondateur','retrocessions.consulter',FALSE),
('associe_fondateur','retrocessions.creer',FALSE),
('associe_fondateur','retrocessions.decaisser',FALSE),
('associe_fondateur','cabinet.consulter',FALSE),
('associe_fondateur','cabinet.conge.demander',TRUE),
('associe_fondateur','cabinet.conge.decision',TRUE),
('associe_fondateur','cabinet.conge.saisir_pour_autrui',FALSE),
('associe_fondateur','cabinet.presence.pointer',FALSE),
('associe_fondateur','cabinet.bulletin.generer',FALSE),
('associe_fondateur','cabinet.bulletins.consulter',FALSE),
('associe_fondateur','echeances_admin.consulter',TRUE),
('associe_fondateur','echeances_admin.gerer',TRUE),
('associe_fondateur','ia.consulter',FALSE),
('associe_fondateur','ia.resume',TRUE),
('associe_fondateur','ia.chronologie',TRUE),
('associe_fondateur','ia.extraction_faits',TRUE),
('associe_fondateur','ia.analyse_contrat',TRUE),
('associe_fondateur','ia.traduction',TRUE),
('associe_fondateur','ia.comparaison',TRUE),
('associe_fondateur','messagerie.creer_conversation',TRUE),
('associe_fondateur','messagerie.envoyer_message',TRUE),
('associe_fondateur','messagerie.conversation.masquer',TRUE),
('associe_fondateur','messagerie.conversation.archiver',TRUE),
('associe_fondateur','messagerie.conversation.supprimer',TRUE),
('associe_fondateur','messagerie.message.supprimer',TRUE),
('associe_fondateur','parametres.honoraires.modifier',FALSE),
('associe_fondateur','parametres.cabinet.modifier',FALSE),
('of_counsel','documents.creer',TRUE),
('of_counsel','documents.supprimer',FALSE),
('of_counsel','communications.creer',TRUE),
('of_counsel','dossiers.modifier',FALSE),
('of_counsel','dossiers.archiver',FALSE),
('of_counsel','dossiers.supprimer',FALSE),
('of_counsel','dossiers.clients_additionnels.gerer',FALSE),
('of_counsel','dossiers.instances.gerer',FALSE),
('of_counsel','dossiers.parties.gerer',FALSE),
('of_counsel','dossiers.intervenants.gerer',TRUE),
('of_counsel','conflits.soumettre',TRUE),
('of_counsel','conflits.decision',FALSE),
('of_counsel','dossiers.creer',TRUE),
('of_counsel','dossiers.pro_bono.declarer',FALSE),
('of_counsel','clients.consulter',TRUE),
('of_counsel','clients.creer',TRUE),
('of_counsel','clients.modifier',FALSE),
('of_counsel','clients.supprimer',FALSE),
('of_counsel','clients.kyc_piece.ajouter',TRUE),
('of_counsel','clients.kyc_piece.supprimer',FALSE),
('of_counsel','originaux.creer',TRUE),
('of_counsel','originaux.restituer',FALSE),
('of_counsel','echeancier.consulter',FALSE),
('of_counsel','evenements.creer',FALSE),
('of_counsel','evenements.jobs.declencher',FALSE),
('of_counsel','audiences.consulter',TRUE),
('of_counsel','audiences.ligne.creer',FALSE),
('of_counsel','audiences.role.valider',FALSE),
('of_counsel','audiences.role.diffuser',FALSE),
('of_counsel','audiences.retour.saisir',TRUE),
('of_counsel','audiences.diligence.gerer',TRUE),
('of_counsel','courriers.consulter',FALSE),
('of_counsel','courriers.creer',FALSE),
('of_counsel','courriers.statut.modifier',FALSE),
('of_counsel','actes.consulter',TRUE),
('of_counsel','actes.generer',TRUE),
('of_counsel','actes.modeles.gerer',FALSE),
('of_counsel','biblio.creer',TRUE),
('of_counsel','biblio.supprimer',FALSE),
('of_counsel','taches.consulter',TRUE),
('of_counsel','taches.creer',FALSE),
('of_counsel','taches.statut.modifier',FALSE),
('of_counsel','taches.valider',FALSE),
('of_counsel','factures.consulter',FALSE),
('of_counsel','temps.creer',TRUE),
('of_counsel','factures.creer',FALSE),
('of_counsel','factures.paiement.ajouter',FALSE),
('of_counsel','factures.annuler',FALSE),
('of_counsel','depenses.consulter',FALSE),
('of_counsel','depenses.creer',FALSE),
('of_counsel','depenses.decision',FALSE),
('of_counsel','depenses.decaisser',FALSE),
('of_counsel','depenses.petite_caisse.doter',FALSE),
('of_counsel','depenses.vignettes.mouvement',FALSE),
('of_counsel','retrocessions.consulter',FALSE),
('of_counsel','retrocessions.creer',FALSE),
('of_counsel','retrocessions.decaisser',FALSE),
('of_counsel','cabinet.consulter',FALSE),
('of_counsel','cabinet.conge.demander',TRUE),
('of_counsel','cabinet.conge.decision',FALSE),
('of_counsel','cabinet.conge.saisir_pour_autrui',FALSE),
('of_counsel','cabinet.presence.pointer',TRUE),
('of_counsel','cabinet.bulletin.generer',FALSE),
('of_counsel','cabinet.bulletins.consulter',FALSE),
('of_counsel','echeances_admin.consulter',FALSE),
('of_counsel','echeances_admin.gerer',FALSE),
('of_counsel','ia.consulter',FALSE),
('of_counsel','ia.resume',TRUE),
('of_counsel','ia.chronologie',TRUE),
('of_counsel','ia.extraction_faits',TRUE),
('of_counsel','ia.analyse_contrat',TRUE),
('of_counsel','ia.traduction',TRUE),
('of_counsel','ia.comparaison',TRUE),
('of_counsel','messagerie.creer_conversation',TRUE),
('of_counsel','messagerie.envoyer_message',TRUE),
('of_counsel','messagerie.conversation.masquer',TRUE),
('of_counsel','messagerie.conversation.archiver',TRUE),
('of_counsel','messagerie.conversation.supprimer',TRUE),
('of_counsel','messagerie.message.supprimer',TRUE),
('of_counsel','parametres.honoraires.modifier',FALSE),
('of_counsel','parametres.cabinet.modifier',FALSE),
('collaborateur','documents.creer',TRUE),
('collaborateur','documents.supprimer',FALSE),
('collaborateur','communications.creer',TRUE),
('collaborateur','dossiers.modifier',TRUE),
('collaborateur','dossiers.archiver',FALSE),
('collaborateur','dossiers.supprimer',FALSE),
('collaborateur','dossiers.clients_additionnels.gerer',TRUE),
('collaborateur','dossiers.instances.gerer',TRUE),
('collaborateur','dossiers.parties.gerer',TRUE),
('collaborateur','dossiers.intervenants.gerer',TRUE),
('collaborateur','conflits.soumettre',TRUE),
('collaborateur','conflits.decision',FALSE),
('collaborateur','dossiers.creer',TRUE),
('collaborateur','dossiers.pro_bono.declarer',FALSE),
('collaborateur','clients.consulter',TRUE),
('collaborateur','clients.creer',TRUE),
('collaborateur','clients.modifier',TRUE),
('collaborateur','clients.supprimer',FALSE),
('collaborateur','clients.kyc_piece.ajouter',TRUE),
('collaborateur','clients.kyc_piece.supprimer',FALSE),
('collaborateur','originaux.creer',TRUE),
('collaborateur','originaux.restituer',FALSE),
('collaborateur','echeancier.consulter',TRUE),
('collaborateur','evenements.creer',TRUE),
('collaborateur','evenements.jobs.declencher',FALSE),
('collaborateur','audiences.consulter',TRUE),
('collaborateur','audiences.ligne.creer',TRUE),
('collaborateur','audiences.role.valider',FALSE),
('collaborateur','audiences.role.diffuser',FALSE),
('collaborateur','audiences.retour.saisir',TRUE),
('collaborateur','audiences.diligence.gerer',TRUE),
('collaborateur','courriers.consulter',TRUE),
('collaborateur','courriers.creer',TRUE),
('collaborateur','courriers.statut.modifier',FALSE),
('collaborateur','actes.consulter',TRUE),
('collaborateur','actes.generer',TRUE),
('collaborateur','actes.modeles.gerer',FALSE),
('collaborateur','biblio.creer',TRUE),
('collaborateur','biblio.supprimer',FALSE),
('collaborateur','taches.consulter',TRUE),
('collaborateur','taches.creer',TRUE),
('collaborateur','taches.statut.modifier',TRUE),
('collaborateur','taches.valider',FALSE),
('collaborateur','factures.consulter',FALSE),
('collaborateur','temps.creer',TRUE),
('collaborateur','factures.creer',TRUE),
('collaborateur','factures.paiement.ajouter',FALSE),
('collaborateur','factures.annuler',FALSE),
('collaborateur','depenses.consulter',FALSE),
('collaborateur','depenses.creer',TRUE),
('collaborateur','depenses.decision',FALSE),
('collaborateur','depenses.decaisser',FALSE),
('collaborateur','depenses.petite_caisse.doter',FALSE),
('collaborateur','depenses.vignettes.mouvement',TRUE),
('collaborateur','retrocessions.consulter',FALSE),
('collaborateur','retrocessions.creer',FALSE),
('collaborateur','retrocessions.decaisser',FALSE),
('collaborateur','cabinet.consulter',FALSE),
('collaborateur','cabinet.conge.demander',TRUE),
('collaborateur','cabinet.conge.decision',FALSE),
('collaborateur','cabinet.conge.saisir_pour_autrui',FALSE),
('collaborateur','cabinet.presence.pointer',TRUE),
('collaborateur','cabinet.bulletin.generer',FALSE),
('collaborateur','cabinet.bulletins.consulter',FALSE),
('collaborateur','echeances_admin.consulter',FALSE),
('collaborateur','echeances_admin.gerer',FALSE),
('collaborateur','ia.consulter',FALSE),
('collaborateur','ia.resume',TRUE),
('collaborateur','ia.chronologie',TRUE),
('collaborateur','ia.extraction_faits',TRUE),
('collaborateur','ia.analyse_contrat',TRUE),
('collaborateur','ia.traduction',TRUE),
('collaborateur','ia.comparaison',TRUE),
('collaborateur','messagerie.creer_conversation',TRUE),
('collaborateur','messagerie.envoyer_message',TRUE),
('collaborateur','messagerie.conversation.masquer',TRUE),
('collaborateur','messagerie.conversation.archiver',TRUE),
('collaborateur','messagerie.conversation.supprimer',TRUE),
('collaborateur','messagerie.message.supprimer',TRUE),
('collaborateur','parametres.honoraires.modifier',FALSE),
('collaborateur','parametres.cabinet.modifier',FALSE),
('avocat_stagiaire','documents.creer',TRUE),
('avocat_stagiaire','documents.supprimer',FALSE),
('avocat_stagiaire','communications.creer',TRUE),
('avocat_stagiaire','dossiers.modifier',TRUE),
('avocat_stagiaire','dossiers.archiver',FALSE),
('avocat_stagiaire','dossiers.supprimer',FALSE),
('avocat_stagiaire','dossiers.clients_additionnels.gerer',TRUE),
('avocat_stagiaire','dossiers.instances.gerer',TRUE),
('avocat_stagiaire','dossiers.parties.gerer',TRUE),
('avocat_stagiaire','dossiers.intervenants.gerer',TRUE),
('avocat_stagiaire','conflits.soumettre',TRUE),
('avocat_stagiaire','conflits.decision',FALSE),
('avocat_stagiaire','dossiers.creer',TRUE),
('avocat_stagiaire','dossiers.pro_bono.declarer',FALSE),
('avocat_stagiaire','clients.consulter',TRUE),
('avocat_stagiaire','clients.creer',TRUE),
('avocat_stagiaire','clients.modifier',TRUE),
('avocat_stagiaire','clients.supprimer',FALSE),
('avocat_stagiaire','clients.kyc_piece.ajouter',TRUE),
('avocat_stagiaire','clients.kyc_piece.supprimer',TRUE),
('avocat_stagiaire','originaux.creer',TRUE),
('avocat_stagiaire','originaux.restituer',TRUE),
('avocat_stagiaire','echeancier.consulter',TRUE),
('avocat_stagiaire','evenements.creer',TRUE),
('avocat_stagiaire','evenements.jobs.declencher',FALSE),
('avocat_stagiaire','audiences.consulter',TRUE),
('avocat_stagiaire','audiences.ligne.creer',TRUE),
('avocat_stagiaire','audiences.role.valider',FALSE),
('avocat_stagiaire','audiences.role.diffuser',FALSE),
('avocat_stagiaire','audiences.retour.saisir',TRUE),
('avocat_stagiaire','audiences.diligence.gerer',TRUE),
('avocat_stagiaire','courriers.consulter',TRUE),
('avocat_stagiaire','courriers.creer',TRUE),
('avocat_stagiaire','courriers.statut.modifier',FALSE),
('avocat_stagiaire','actes.consulter',TRUE),
('avocat_stagiaire','actes.generer',TRUE),
('avocat_stagiaire','actes.modeles.gerer',FALSE),
('avocat_stagiaire','biblio.creer',TRUE),
('avocat_stagiaire','biblio.supprimer',TRUE),
('avocat_stagiaire','taches.consulter',TRUE),
('avocat_stagiaire','taches.creer',TRUE),
('avocat_stagiaire','taches.statut.modifier',TRUE),
('avocat_stagiaire','taches.valider',FALSE),
('avocat_stagiaire','factures.consulter',FALSE),
('avocat_stagiaire','temps.creer',TRUE),
('avocat_stagiaire','factures.creer',TRUE),
('avocat_stagiaire','factures.paiement.ajouter',FALSE),
('avocat_stagiaire','factures.annuler',FALSE),
('avocat_stagiaire','depenses.consulter',FALSE),
('avocat_stagiaire','depenses.creer',TRUE),
('avocat_stagiaire','depenses.decision',FALSE),
('avocat_stagiaire','depenses.decaisser',FALSE),
('avocat_stagiaire','depenses.petite_caisse.doter',FALSE),
('avocat_stagiaire','depenses.vignettes.mouvement',TRUE),
('avocat_stagiaire','retrocessions.consulter',FALSE),
('avocat_stagiaire','retrocessions.creer',FALSE),
('avocat_stagiaire','retrocessions.decaisser',FALSE),
('avocat_stagiaire','cabinet.consulter',FALSE),
('avocat_stagiaire','cabinet.conge.demander',TRUE),
('avocat_stagiaire','cabinet.conge.decision',FALSE),
('avocat_stagiaire','cabinet.conge.saisir_pour_autrui',FALSE),
('avocat_stagiaire','cabinet.presence.pointer',TRUE),
('avocat_stagiaire','cabinet.bulletin.generer',FALSE),
('avocat_stagiaire','cabinet.bulletins.consulter',FALSE),
('avocat_stagiaire','echeances_admin.consulter',FALSE),
('avocat_stagiaire','echeances_admin.gerer',FALSE),
('avocat_stagiaire','ia.consulter',FALSE),
('avocat_stagiaire','ia.resume',TRUE),
('avocat_stagiaire','ia.chronologie',TRUE),
('avocat_stagiaire','ia.extraction_faits',TRUE),
('avocat_stagiaire','ia.analyse_contrat',TRUE),
('avocat_stagiaire','ia.traduction',TRUE),
('avocat_stagiaire','ia.comparaison',TRUE),
('avocat_stagiaire','messagerie.creer_conversation',TRUE),
('avocat_stagiaire','messagerie.envoyer_message',TRUE),
('avocat_stagiaire','messagerie.conversation.masquer',TRUE),
('avocat_stagiaire','messagerie.conversation.archiver',TRUE),
('avocat_stagiaire','messagerie.conversation.supprimer',TRUE),
('avocat_stagiaire','messagerie.message.supprimer',TRUE),
('avocat_stagiaire','parametres.honoraires.modifier',FALSE),
('avocat_stagiaire','parametres.cabinet.modifier',FALSE),
('stagiaire','documents.creer',TRUE),
('stagiaire','documents.supprimer',FALSE),
('stagiaire','communications.creer',TRUE),
('stagiaire','dossiers.modifier',FALSE),
('stagiaire','dossiers.archiver',FALSE),
('stagiaire','dossiers.supprimer',FALSE),
('stagiaire','dossiers.clients_additionnels.gerer',FALSE),
('stagiaire','dossiers.instances.gerer',TRUE),
('stagiaire','dossiers.parties.gerer',FALSE),
('stagiaire','dossiers.intervenants.gerer',TRUE),
('stagiaire','conflits.soumettre',TRUE),
('stagiaire','conflits.decision',FALSE),
('stagiaire','dossiers.creer',TRUE),
('stagiaire','dossiers.pro_bono.declarer',FALSE),
('stagiaire','clients.consulter',TRUE),
('stagiaire','clients.creer',TRUE),
('stagiaire','clients.modifier',TRUE),
('stagiaire','clients.supprimer',FALSE),
('stagiaire','clients.kyc_piece.ajouter',FALSE),
('stagiaire','clients.kyc_piece.supprimer',FALSE),
('stagiaire','originaux.creer',FALSE),
('stagiaire','originaux.restituer',FALSE),
('stagiaire','echeancier.consulter',FALSE),
('stagiaire','evenements.creer',FALSE),
('stagiaire','evenements.jobs.declencher',FALSE),
('stagiaire','audiences.consulter',TRUE),
('stagiaire','audiences.ligne.creer',TRUE),
('stagiaire','audiences.role.valider',FALSE),
('stagiaire','audiences.role.diffuser',FALSE),
('stagiaire','audiences.retour.saisir',TRUE),
('stagiaire','audiences.diligence.gerer',TRUE),
('stagiaire','courriers.consulter',FALSE),
('stagiaire','courriers.creer',FALSE),
('stagiaire','courriers.statut.modifier',FALSE),
('stagiaire','actes.consulter',TRUE),
('stagiaire','actes.generer',FALSE),
('stagiaire','actes.modeles.gerer',FALSE),
('stagiaire','biblio.creer',TRUE),
('stagiaire','biblio.supprimer',FALSE),
('stagiaire','taches.consulter',TRUE),
('stagiaire','taches.creer',FALSE),
('stagiaire','taches.statut.modifier',FALSE),
('stagiaire','taches.valider',FALSE),
('stagiaire','factures.consulter',FALSE),
('stagiaire','temps.creer',TRUE),
('stagiaire','factures.creer',FALSE),
('stagiaire','factures.paiement.ajouter',FALSE),
('stagiaire','factures.annuler',FALSE),
('stagiaire','depenses.consulter',FALSE),
('stagiaire','depenses.creer',TRUE),
('stagiaire','depenses.decision',FALSE),
('stagiaire','depenses.decaisser',FALSE),
('stagiaire','depenses.petite_caisse.doter',FALSE),
('stagiaire','depenses.vignettes.mouvement',FALSE),
('stagiaire','retrocessions.consulter',FALSE),
('stagiaire','retrocessions.creer',FALSE),
('stagiaire','retrocessions.decaisser',FALSE),
('stagiaire','cabinet.consulter',FALSE),
('stagiaire','cabinet.conge.demander',FALSE),
('stagiaire','cabinet.conge.decision',FALSE),
('stagiaire','cabinet.conge.saisir_pour_autrui',FALSE),
('stagiaire','cabinet.presence.pointer',TRUE),
('stagiaire','cabinet.bulletin.generer',FALSE),
('stagiaire','cabinet.bulletins.consulter',FALSE),
('stagiaire','echeances_admin.consulter',FALSE),
('stagiaire','echeances_admin.gerer',FALSE),
('stagiaire','ia.consulter',FALSE),
('stagiaire','ia.resume',TRUE),
('stagiaire','ia.chronologie',TRUE),
('stagiaire','ia.extraction_faits',TRUE),
('stagiaire','ia.analyse_contrat',TRUE),
('stagiaire','ia.traduction',TRUE),
('stagiaire','ia.comparaison',TRUE),
('stagiaire','messagerie.creer_conversation',TRUE),
('stagiaire','messagerie.envoyer_message',TRUE),
('stagiaire','messagerie.conversation.masquer',TRUE),
('stagiaire','messagerie.conversation.archiver',TRUE),
('stagiaire','messagerie.conversation.supprimer',TRUE),
('stagiaire','messagerie.message.supprimer',TRUE),
('stagiaire','parametres.honoraires.modifier',FALSE),
('stagiaire','parametres.cabinet.modifier',FALSE),
('juriste','documents.creer',TRUE),
('juriste','documents.supprimer',FALSE),
('juriste','communications.creer',TRUE),
('juriste','dossiers.modifier',TRUE),
('juriste','dossiers.archiver',FALSE),
('juriste','dossiers.supprimer',FALSE),
('juriste','dossiers.clients_additionnels.gerer',TRUE),
('juriste','dossiers.instances.gerer',TRUE),
('juriste','dossiers.parties.gerer',TRUE),
('juriste','dossiers.intervenants.gerer',TRUE),
('juriste','conflits.soumettre',TRUE),
('juriste','conflits.decision',FALSE),
('juriste','dossiers.creer',TRUE),
('juriste','dossiers.pro_bono.declarer',FALSE),
('juriste','clients.consulter',TRUE),
('juriste','clients.creer',TRUE),
('juriste','clients.modifier',TRUE),
('juriste','clients.supprimer',FALSE),
('juriste','clients.kyc_piece.ajouter',TRUE),
('juriste','clients.kyc_piece.supprimer',TRUE),
('juriste','originaux.creer',TRUE),
('juriste','originaux.restituer',TRUE),
('juriste','echeancier.consulter',TRUE),
('juriste','evenements.creer',TRUE),
('juriste','evenements.jobs.declencher',FALSE),
('juriste','audiences.consulter',TRUE),
('juriste','audiences.ligne.creer',TRUE),
('juriste','audiences.role.valider',FALSE),
('juriste','audiences.role.diffuser',FALSE),
('juriste','audiences.retour.saisir',TRUE),
('juriste','audiences.diligence.gerer',TRUE),
('juriste','courriers.consulter',TRUE),
('juriste','courriers.creer',TRUE),
('juriste','courriers.statut.modifier',FALSE),
('juriste','actes.consulter',TRUE),
('juriste','actes.generer',TRUE),
('juriste','actes.modeles.gerer',FALSE),
('juriste','biblio.creer',TRUE),
('juriste','biblio.supprimer',TRUE),
('juriste','taches.consulter',TRUE),
('juriste','taches.creer',TRUE),
('juriste','taches.statut.modifier',TRUE),
('juriste','taches.valider',FALSE),
('juriste','factures.consulter',FALSE),
('juriste','temps.creer',TRUE),
('juriste','factures.creer',TRUE),
('juriste','factures.paiement.ajouter',FALSE),
('juriste','factures.annuler',FALSE),
('juriste','depenses.consulter',FALSE),
('juriste','depenses.creer',TRUE),
('juriste','depenses.decision',FALSE),
('juriste','depenses.decaisser',FALSE),
('juriste','depenses.petite_caisse.doter',FALSE),
('juriste','depenses.vignettes.mouvement',TRUE),
('juriste','retrocessions.consulter',FALSE),
('juriste','retrocessions.creer',FALSE),
('juriste','retrocessions.decaisser',FALSE),
('juriste','cabinet.consulter',FALSE),
('juriste','cabinet.conge.demander',TRUE),
('juriste','cabinet.conge.decision',FALSE),
('juriste','cabinet.conge.saisir_pour_autrui',FALSE),
('juriste','cabinet.presence.pointer',TRUE),
('juriste','cabinet.bulletin.generer',FALSE),
('juriste','cabinet.bulletins.consulter',FALSE),
('juriste','echeances_admin.consulter',FALSE),
('juriste','echeances_admin.gerer',FALSE),
('juriste','ia.consulter',FALSE),
('juriste','ia.resume',TRUE),
('juriste','ia.chronologie',TRUE),
('juriste','ia.extraction_faits',TRUE),
('juriste','ia.analyse_contrat',TRUE),
('juriste','ia.traduction',TRUE),
('juriste','ia.comparaison',TRUE),
('juriste','messagerie.creer_conversation',TRUE),
('juriste','messagerie.envoyer_message',TRUE),
('juriste','messagerie.conversation.masquer',TRUE),
('juriste','messagerie.conversation.archiver',TRUE),
('juriste','messagerie.conversation.supprimer',TRUE),
('juriste','messagerie.message.supprimer',TRUE),
('juriste','parametres.honoraires.modifier',FALSE),
('juriste','parametres.cabinet.modifier',FALSE),
('admin_general','documents.creer',TRUE),
('admin_general','documents.supprimer',FALSE),
('admin_general','communications.creer',TRUE),
('admin_general','dossiers.modifier',TRUE),
('admin_general','dossiers.archiver',FALSE),
('admin_general','dossiers.supprimer',FALSE),
('admin_general','dossiers.clients_additionnels.gerer',TRUE),
('admin_general','dossiers.instances.gerer',TRUE),
('admin_general','dossiers.parties.gerer',TRUE),
('admin_general','dossiers.intervenants.gerer',TRUE),
('admin_general','conflits.soumettre',FALSE),
('admin_general','conflits.decision',FALSE),
('admin_general','dossiers.creer',TRUE),
('admin_general','dossiers.pro_bono.declarer',FALSE),
('admin_general','clients.consulter',TRUE),
('admin_general','clients.creer',TRUE),
('admin_general','clients.modifier',TRUE),
('admin_general','clients.supprimer',FALSE),
('admin_general','clients.kyc_piece.ajouter',TRUE),
('admin_general','clients.kyc_piece.supprimer',FALSE),
('admin_general','originaux.creer',TRUE),
('admin_general','originaux.restituer',FALSE),
('admin_general','echeancier.consulter',TRUE),
('admin_general','evenements.creer',TRUE),
('admin_general','evenements.jobs.declencher',TRUE),
('admin_general','audiences.consulter',TRUE),
('admin_general','audiences.ligne.creer',TRUE),
('admin_general','audiences.role.valider',FALSE),
('admin_general','audiences.role.diffuser',FALSE),
('admin_general','audiences.retour.saisir',TRUE),
('admin_general','audiences.diligence.gerer',TRUE),
('admin_general','courriers.consulter',TRUE),
('admin_general','courriers.creer',TRUE),
('admin_general','courriers.statut.modifier',FALSE),
('admin_general','actes.consulter',TRUE),
('admin_general','actes.generer',TRUE),
('admin_general','actes.modeles.gerer',TRUE),
('admin_general','biblio.creer',TRUE),
('admin_general','biblio.supprimer',FALSE),
('admin_general','taches.consulter',TRUE),
('admin_general','taches.creer',TRUE),
('admin_general','taches.statut.modifier',TRUE),
('admin_general','taches.valider',FALSE),
('admin_general','factures.consulter',TRUE),
('admin_general','temps.creer',TRUE),
('admin_general','factures.creer',TRUE),
('admin_general','factures.paiement.ajouter',TRUE),
('admin_general','factures.annuler',FALSE),
('admin_general','depenses.consulter',TRUE),
('admin_general','depenses.creer',TRUE),
('admin_general','depenses.decision',FALSE),
('admin_general','depenses.decaisser',FALSE),
('admin_general','depenses.petite_caisse.doter',FALSE),
('admin_general','depenses.vignettes.mouvement',TRUE),
('admin_general','retrocessions.consulter',FALSE),
('admin_general','retrocessions.creer',FALSE),
('admin_general','retrocessions.decaisser',FALSE),
('admin_general','cabinet.consulter',TRUE),
('admin_general','cabinet.conge.demander',TRUE),
('admin_general','cabinet.conge.decision',FALSE),
('admin_general','cabinet.conge.saisir_pour_autrui',TRUE),
('admin_general','cabinet.presence.pointer',TRUE),
('admin_general','cabinet.bulletin.generer',FALSE),
('admin_general','cabinet.bulletins.consulter',FALSE),
('admin_general','echeances_admin.consulter',TRUE),
('admin_general','echeances_admin.gerer',TRUE),
('admin_general','ia.consulter',FALSE),
('admin_general','ia.resume',FALSE),
('admin_general','ia.chronologie',FALSE),
('admin_general','ia.extraction_faits',FALSE),
('admin_general','ia.analyse_contrat',FALSE),
('admin_general','ia.traduction',TRUE),
('admin_general','ia.comparaison',FALSE),
('admin_general','messagerie.creer_conversation',TRUE),
('admin_general','messagerie.envoyer_message',TRUE),
('admin_general','messagerie.conversation.masquer',TRUE),
('admin_general','messagerie.conversation.archiver',TRUE),
('admin_general','messagerie.conversation.supprimer',TRUE),
('admin_general','messagerie.message.supprimer',TRUE),
('admin_general','parametres.honoraires.modifier',FALSE),
('admin_general','parametres.cabinet.modifier',TRUE),
('assistante','documents.creer',TRUE),
('assistante','documents.supprimer',FALSE),
('assistante','communications.creer',TRUE),
('assistante','dossiers.modifier',TRUE),
('assistante','dossiers.archiver',FALSE),
('assistante','dossiers.supprimer',FALSE),
('assistante','dossiers.clients_additionnels.gerer',TRUE),
('assistante','dossiers.instances.gerer',TRUE),
('assistante','dossiers.parties.gerer',TRUE),
('assistante','dossiers.intervenants.gerer',TRUE),
('assistante','conflits.soumettre',FALSE),
('assistante','conflits.decision',FALSE),
('assistante','dossiers.creer',TRUE),
('assistante','dossiers.pro_bono.declarer',FALSE),
('assistante','clients.consulter',TRUE),
('assistante','clients.creer',TRUE),
('assistante','clients.modifier',TRUE),
('assistante','clients.supprimer',FALSE),
('assistante','clients.kyc_piece.ajouter',TRUE),
('assistante','clients.kyc_piece.supprimer',TRUE),
('assistante','originaux.creer',TRUE),
('assistante','originaux.restituer',TRUE),
('assistante','echeancier.consulter',TRUE),
('assistante','evenements.creer',TRUE),
('assistante','evenements.jobs.declencher',FALSE),
('assistante','audiences.consulter',TRUE),
('assistante','audiences.ligne.creer',TRUE),
('assistante','audiences.role.valider',FALSE),
('assistante','audiences.role.diffuser',FALSE),
('assistante','audiences.retour.saisir',TRUE),
('assistante','audiences.diligence.gerer',TRUE),
('assistante','courriers.consulter',TRUE),
('assistante','courriers.creer',TRUE),
('assistante','courriers.statut.modifier',TRUE),
('assistante','actes.consulter',TRUE),
('assistante','actes.generer',TRUE),
('assistante','actes.modeles.gerer',FALSE),
('assistante','biblio.creer',TRUE),
('assistante','biblio.supprimer',TRUE),
('assistante','taches.consulter',TRUE),
('assistante','taches.creer',TRUE),
('assistante','taches.statut.modifier',TRUE),
('assistante','taches.valider',FALSE),
('assistante','factures.consulter',FALSE),
('assistante','temps.creer',TRUE),
('assistante','factures.creer',TRUE),
('assistante','factures.paiement.ajouter',FALSE),
('assistante','factures.annuler',FALSE),
('assistante','depenses.consulter',FALSE),
('assistante','depenses.creer',TRUE),
('assistante','depenses.decision',FALSE),
('assistante','depenses.decaisser',FALSE),
('assistante','depenses.petite_caisse.doter',FALSE),
('assistante','depenses.vignettes.mouvement',TRUE),
('assistante','retrocessions.consulter',FALSE),
('assistante','retrocessions.creer',FALSE),
('assistante','retrocessions.decaisser',FALSE),
('assistante','cabinet.consulter',FALSE),
('assistante','cabinet.conge.demander',TRUE),
('assistante','cabinet.conge.decision',FALSE),
('assistante','cabinet.conge.saisir_pour_autrui',FALSE),
('assistante','cabinet.presence.pointer',TRUE),
('assistante','cabinet.bulletin.generer',FALSE),
('assistante','cabinet.bulletins.consulter',FALSE),
('assistante','echeances_admin.consulter',FALSE),
('assistante','echeances_admin.gerer',FALSE),
('assistante','ia.consulter',FALSE),
('assistante','ia.resume',FALSE),
('assistante','ia.chronologie',FALSE),
('assistante','ia.extraction_faits',FALSE),
('assistante','ia.analyse_contrat',FALSE),
('assistante','ia.traduction',TRUE),
('assistante','ia.comparaison',FALSE),
('assistante','messagerie.creer_conversation',TRUE),
('assistante','messagerie.envoyer_message',TRUE),
('assistante','messagerie.conversation.masquer',TRUE),
('assistante','messagerie.conversation.archiver',TRUE),
('assistante','messagerie.conversation.supprimer',TRUE),
('assistante','messagerie.message.supprimer',TRUE),
('assistante','parametres.honoraires.modifier',FALSE),
('assistante','parametres.cabinet.modifier',FALSE),
('comptable','documents.creer',TRUE),
('comptable','documents.supprimer',FALSE),
('comptable','communications.creer',TRUE),
('comptable','dossiers.modifier',FALSE),
('comptable','dossiers.archiver',FALSE),
('comptable','dossiers.supprimer',FALSE),
('comptable','dossiers.clients_additionnels.gerer',FALSE),
('comptable','dossiers.instances.gerer',FALSE),
('comptable','dossiers.parties.gerer',FALSE),
('comptable','dossiers.intervenants.gerer',TRUE),
('comptable','conflits.soumettre',FALSE),
('comptable','conflits.decision',FALSE),
('comptable','dossiers.creer',FALSE),
('comptable','dossiers.pro_bono.declarer',FALSE),
('comptable','clients.consulter',TRUE),
('comptable','clients.creer',FALSE),
('comptable','clients.modifier',FALSE),
('comptable','clients.supprimer',FALSE),
('comptable','clients.kyc_piece.ajouter',FALSE),
('comptable','clients.kyc_piece.supprimer',FALSE),
('comptable','originaux.creer',FALSE),
('comptable','originaux.restituer',FALSE),
('comptable','echeancier.consulter',TRUE),
('comptable','evenements.creer',TRUE),
('comptable','evenements.jobs.declencher',FALSE),
('comptable','audiences.consulter',FALSE),
('comptable','audiences.ligne.creer',FALSE),
('comptable','audiences.role.valider',FALSE),
('comptable','audiences.role.diffuser',FALSE),
('comptable','audiences.retour.saisir',FALSE),
('comptable','audiences.diligence.gerer',TRUE),
('comptable','courriers.consulter',FALSE),
('comptable','courriers.creer',FALSE),
('comptable','courriers.statut.modifier',FALSE),
('comptable','actes.consulter',TRUE),
('comptable','actes.generer',TRUE),
('comptable','actes.modeles.gerer',FALSE),
('comptable','biblio.creer',FALSE),
('comptable','biblio.supprimer',FALSE),
('comptable','taches.consulter',TRUE),
('comptable','taches.creer',FALSE),
('comptable','taches.statut.modifier',FALSE),
('comptable','taches.valider',FALSE),
('comptable','factures.consulter',TRUE),
('comptable','temps.creer',TRUE),
('comptable','factures.creer',TRUE),
('comptable','factures.paiement.ajouter',TRUE),
('comptable','factures.annuler',FALSE),
('comptable','depenses.consulter',TRUE),
('comptable','depenses.creer',TRUE),
('comptable','depenses.decision',FALSE),
('comptable','depenses.decaisser',TRUE),
('comptable','depenses.petite_caisse.doter',FALSE),
('comptable','depenses.vignettes.mouvement',FALSE),
('comptable','retrocessions.consulter',FALSE),
('comptable','retrocessions.creer',FALSE),
('comptable','retrocessions.decaisser',FALSE),
('comptable','cabinet.consulter',TRUE),
('comptable','cabinet.conge.demander',TRUE),
('comptable','cabinet.conge.decision',FALSE),
('comptable','cabinet.conge.saisir_pour_autrui',FALSE),
('comptable','cabinet.presence.pointer',FALSE),
('comptable','cabinet.bulletin.generer',FALSE),
('comptable','cabinet.bulletins.consulter',FALSE),
('comptable','echeances_admin.consulter',TRUE),
('comptable','echeances_admin.gerer',TRUE),
('comptable','ia.consulter',FALSE),
('comptable','ia.resume',FALSE),
('comptable','ia.chronologie',FALSE),
('comptable','ia.extraction_faits',FALSE),
('comptable','ia.analyse_contrat',FALSE),
('comptable','ia.traduction',FALSE),
('comptable','ia.comparaison',FALSE),
('comptable','messagerie.creer_conversation',TRUE),
('comptable','messagerie.envoyer_message',TRUE),
('comptable','messagerie.conversation.masquer',TRUE),
('comptable','messagerie.conversation.archiver',TRUE),
('comptable','messagerie.conversation.supprimer',TRUE),
('comptable','messagerie.message.supprimer',TRUE),
('comptable','parametres.honoraires.modifier',FALSE),
('comptable','parametres.cabinet.modifier',FALSE),
('assistant_comptable','documents.creer',TRUE),
('assistant_comptable','documents.supprimer',FALSE),
('assistant_comptable','communications.creer',TRUE),
('assistant_comptable','dossiers.modifier',TRUE),
('assistant_comptable','dossiers.archiver',FALSE),
('assistant_comptable','dossiers.supprimer',FALSE),
('assistant_comptable','dossiers.clients_additionnels.gerer',FALSE),
('assistant_comptable','dossiers.instances.gerer',FALSE),
('assistant_comptable','dossiers.parties.gerer',FALSE),
('assistant_comptable','dossiers.intervenants.gerer',TRUE),
('assistant_comptable','conflits.soumettre',FALSE),
('assistant_comptable','conflits.decision',FALSE),
('assistant_comptable','dossiers.creer',FALSE),
('assistant_comptable','dossiers.pro_bono.declarer',FALSE),
('assistant_comptable','clients.consulter',TRUE),
('assistant_comptable','clients.creer',FALSE),
('assistant_comptable','clients.modifier',FALSE),
('assistant_comptable','clients.supprimer',FALSE),
('assistant_comptable','clients.kyc_piece.ajouter',FALSE),
('assistant_comptable','clients.kyc_piece.supprimer',FALSE),
('assistant_comptable','originaux.creer',FALSE),
('assistant_comptable','originaux.restituer',FALSE),
('assistant_comptable','echeancier.consulter',TRUE),
('assistant_comptable','evenements.creer',FALSE),
('assistant_comptable','evenements.jobs.declencher',FALSE),
('assistant_comptable','audiences.consulter',FALSE),
('assistant_comptable','audiences.ligne.creer',FALSE),
('assistant_comptable','audiences.role.valider',FALSE),
('assistant_comptable','audiences.role.diffuser',FALSE),
('assistant_comptable','audiences.retour.saisir',FALSE),
('assistant_comptable','audiences.diligence.gerer',TRUE),
('assistant_comptable','courriers.consulter',FALSE),
('assistant_comptable','courriers.creer',FALSE),
('assistant_comptable','courriers.statut.modifier',FALSE),
('assistant_comptable','actes.consulter',TRUE),
('assistant_comptable','actes.generer',FALSE),
('assistant_comptable','actes.modeles.gerer',FALSE),
('assistant_comptable','biblio.creer',FALSE),
('assistant_comptable','biblio.supprimer',FALSE),
('assistant_comptable','taches.consulter',TRUE),
('assistant_comptable','taches.creer',FALSE),
('assistant_comptable','taches.statut.modifier',FALSE),
('assistant_comptable','taches.valider',FALSE),
('assistant_comptable','factures.consulter',TRUE),
('assistant_comptable','temps.creer',TRUE),
('assistant_comptable','factures.creer',FALSE),
('assistant_comptable','factures.paiement.ajouter',TRUE),
('assistant_comptable','factures.annuler',FALSE),
('assistant_comptable','depenses.consulter',TRUE),
('assistant_comptable','depenses.creer',TRUE),
('assistant_comptable','depenses.decision',FALSE),
('assistant_comptable','depenses.decaisser',FALSE),
('assistant_comptable','depenses.petite_caisse.doter',FALSE),
('assistant_comptable','depenses.vignettes.mouvement',FALSE),
('assistant_comptable','retrocessions.consulter',FALSE),
('assistant_comptable','retrocessions.creer',FALSE),
('assistant_comptable','retrocessions.decaisser',FALSE),
('assistant_comptable','cabinet.consulter',FALSE),
('assistant_comptable','cabinet.conge.demander',TRUE),
('assistant_comptable','cabinet.conge.decision',FALSE),
('assistant_comptable','cabinet.conge.saisir_pour_autrui',FALSE),
('assistant_comptable','cabinet.presence.pointer',TRUE),
('assistant_comptable','cabinet.bulletin.generer',FALSE),
('assistant_comptable','cabinet.bulletins.consulter',FALSE),
('assistant_comptable','echeances_admin.consulter',FALSE),
('assistant_comptable','echeances_admin.gerer',FALSE),
('assistant_comptable','ia.consulter',FALSE),
('assistant_comptable','ia.resume',FALSE),
('assistant_comptable','ia.chronologie',FALSE),
('assistant_comptable','ia.extraction_faits',FALSE),
('assistant_comptable','ia.analyse_contrat',FALSE),
('assistant_comptable','ia.traduction',FALSE),
('assistant_comptable','ia.comparaison',FALSE),
('assistant_comptable','messagerie.creer_conversation',TRUE),
('assistant_comptable','messagerie.envoyer_message',TRUE),
('assistant_comptable','messagerie.conversation.masquer',TRUE),
('assistant_comptable','messagerie.conversation.archiver',TRUE),
('assistant_comptable','messagerie.conversation.supprimer',TRUE),
('assistant_comptable','messagerie.message.supprimer',TRUE),
('assistant_comptable','parametres.honoraires.modifier',FALSE),
('assistant_comptable','parametres.cabinet.modifier',FALSE),
('admin_it','documents.creer',TRUE),
('admin_it','documents.supprimer',TRUE),
('admin_it','communications.creer',TRUE),
('admin_it','dossiers.modifier',TRUE),
('admin_it','dossiers.archiver',TRUE),
('admin_it','dossiers.supprimer',TRUE),
('admin_it','dossiers.clients_additionnels.gerer',TRUE),
('admin_it','dossiers.instances.gerer',TRUE),
('admin_it','dossiers.parties.gerer',TRUE),
('admin_it','dossiers.intervenants.gerer',TRUE),
('admin_it','conflits.soumettre',TRUE),
('admin_it','conflits.decision',FALSE),
('admin_it','dossiers.creer',TRUE),
('admin_it','dossiers.pro_bono.declarer',FALSE),
('admin_it','clients.consulter',TRUE),
('admin_it','clients.creer',TRUE),
('admin_it','clients.modifier',TRUE),
('admin_it','clients.supprimer',TRUE),
('admin_it','clients.kyc_piece.ajouter',TRUE),
('admin_it','clients.kyc_piece.supprimer',TRUE),
('admin_it','originaux.creer',TRUE),
('admin_it','originaux.restituer',TRUE),
('admin_it','echeancier.consulter',TRUE),
('admin_it','evenements.creer',TRUE),
('admin_it','evenements.jobs.declencher',TRUE),
('admin_it','audiences.consulter',TRUE),
('admin_it','audiences.ligne.creer',TRUE),
('admin_it','audiences.role.valider',TRUE),
('admin_it','audiences.role.diffuser',TRUE),
('admin_it','audiences.retour.saisir',TRUE),
('admin_it','audiences.diligence.gerer',TRUE),
('admin_it','courriers.consulter',TRUE),
('admin_it','courriers.creer',TRUE),
('admin_it','courriers.statut.modifier',TRUE),
('admin_it','actes.consulter',TRUE),
('admin_it','actes.generer',TRUE),
('admin_it','actes.modeles.gerer',TRUE),
('admin_it','biblio.creer',TRUE),
('admin_it','biblio.supprimer',TRUE),
('admin_it','taches.consulter',TRUE),
('admin_it','taches.creer',TRUE),
('admin_it','taches.statut.modifier',TRUE),
('admin_it','taches.valider',TRUE),
('admin_it','factures.consulter',FALSE),
('admin_it','temps.creer',TRUE),
('admin_it','factures.creer',FALSE),
('admin_it','factures.paiement.ajouter',FALSE),
('admin_it','factures.annuler',FALSE),
('admin_it','depenses.consulter',TRUE),
('admin_it','depenses.creer',TRUE),
('admin_it','depenses.decision',FALSE),
('admin_it','depenses.decaisser',FALSE),
('admin_it','depenses.petite_caisse.doter',FALSE),
('admin_it','depenses.vignettes.mouvement',FALSE),
('admin_it','retrocessions.consulter',FALSE),
('admin_it','retrocessions.creer',FALSE),
('admin_it','retrocessions.decaisser',FALSE),
('admin_it','cabinet.consulter',FALSE),
('admin_it','cabinet.conge.demander',TRUE),
('admin_it','cabinet.conge.decision',FALSE),
('admin_it','cabinet.conge.saisir_pour_autrui',FALSE),
('admin_it','cabinet.presence.pointer',TRUE),
('admin_it','cabinet.bulletin.generer',TRUE),
('admin_it','cabinet.bulletins.consulter',FALSE),
('admin_it','echeances_admin.consulter',TRUE),
('admin_it','echeances_admin.gerer',TRUE),
('admin_it','ia.consulter',TRUE),
('admin_it','ia.resume',TRUE),
('admin_it','ia.chronologie',TRUE),
('admin_it','ia.extraction_faits',TRUE),
('admin_it','ia.analyse_contrat',TRUE),
('admin_it','ia.traduction',TRUE),
('admin_it','ia.comparaison',TRUE),
('admin_it','messagerie.creer_conversation',TRUE),
('admin_it','messagerie.envoyer_message',TRUE),
('admin_it','messagerie.conversation.masquer',TRUE),
('admin_it','messagerie.conversation.archiver',TRUE),
('admin_it','messagerie.conversation.supprimer',TRUE),
('admin_it','messagerie.message.supprimer',TRUE),
('admin_it','parametres.honoraires.modifier',TRUE),
('admin_it','parametres.cabinet.modifier',TRUE),
('archiviste','documents.creer',TRUE),
('archiviste','documents.supprimer',TRUE),
('archiviste','communications.creer',TRUE),
('archiviste','dossiers.modifier',TRUE),
('archiviste','dossiers.archiver',FALSE),
('archiviste','dossiers.supprimer',FALSE),
('archiviste','dossiers.clients_additionnels.gerer',FALSE),
('archiviste','dossiers.instances.gerer',FALSE),
('archiviste','dossiers.parties.gerer',FALSE),
('archiviste','dossiers.intervenants.gerer',TRUE),
('archiviste','conflits.soumettre',FALSE),
('archiviste','conflits.decision',FALSE),
('archiviste','dossiers.creer',FALSE),
('archiviste','dossiers.pro_bono.declarer',FALSE),
('archiviste','clients.consulter',FALSE),
('archiviste','clients.creer',FALSE),
('archiviste','clients.modifier',FALSE),
('archiviste','clients.supprimer',FALSE),
('archiviste','clients.kyc_piece.ajouter',FALSE),
('archiviste','clients.kyc_piece.supprimer',FALSE),
('archiviste','originaux.creer',FALSE),
('archiviste','originaux.restituer',FALSE),
('archiviste','echeancier.consulter',FALSE),
('archiviste','evenements.creer',FALSE),
('archiviste','evenements.jobs.declencher',FALSE),
('archiviste','audiences.consulter',FALSE),
('archiviste','audiences.ligne.creer',FALSE),
('archiviste','audiences.role.valider',FALSE),
('archiviste','audiences.role.diffuser',FALSE),
('archiviste','audiences.retour.saisir',FALSE),
('archiviste','audiences.diligence.gerer',TRUE),
('archiviste','courriers.consulter',TRUE),
('archiviste','courriers.creer',TRUE),
('archiviste','courriers.statut.modifier',TRUE),
('archiviste','actes.consulter',FALSE),
('archiviste','actes.generer',FALSE),
('archiviste','actes.modeles.gerer',FALSE),
('archiviste','biblio.creer',TRUE),
('archiviste','biblio.supprimer',TRUE),
('archiviste','taches.consulter',FALSE),
('archiviste','taches.creer',FALSE),
('archiviste','taches.statut.modifier',FALSE),
('archiviste','taches.valider',FALSE),
('archiviste','factures.consulter',FALSE),
('archiviste','temps.creer',TRUE),
('archiviste','factures.creer',FALSE),
('archiviste','factures.paiement.ajouter',FALSE),
('archiviste','factures.annuler',FALSE),
('archiviste','depenses.consulter',FALSE),
('archiviste','depenses.creer',TRUE),
('archiviste','depenses.decision',FALSE),
('archiviste','depenses.decaisser',FALSE),
('archiviste','depenses.petite_caisse.doter',FALSE),
('archiviste','depenses.vignettes.mouvement',FALSE),
('archiviste','retrocessions.consulter',FALSE),
('archiviste','retrocessions.creer',FALSE),
('archiviste','retrocessions.decaisser',FALSE),
('archiviste','cabinet.consulter',FALSE),
('archiviste','cabinet.conge.demander',TRUE),
('archiviste','cabinet.conge.decision',FALSE),
('archiviste','cabinet.conge.saisir_pour_autrui',FALSE),
('archiviste','cabinet.presence.pointer',TRUE),
('archiviste','cabinet.bulletin.generer',FALSE),
('archiviste','cabinet.bulletins.consulter',FALSE),
('archiviste','echeances_admin.consulter',FALSE),
('archiviste','echeances_admin.gerer',FALSE),
('archiviste','ia.consulter',FALSE),
('archiviste','ia.resume',FALSE),
('archiviste','ia.chronologie',FALSE),
('archiviste','ia.extraction_faits',FALSE),
('archiviste','ia.analyse_contrat',FALSE),
('archiviste','ia.traduction',FALSE),
('archiviste','ia.comparaison',FALSE),
('archiviste','messagerie.creer_conversation',TRUE),
('archiviste','messagerie.envoyer_message',TRUE),
('archiviste','messagerie.conversation.masquer',TRUE),
('archiviste','messagerie.conversation.archiver',TRUE),
('archiviste','messagerie.conversation.supprimer',TRUE),
('archiviste','messagerie.message.supprimer',TRUE),
('archiviste','parametres.honoraires.modifier',FALSE),
('archiviste','parametres.cabinet.modifier',FALSE);
-- ============ FIN ALIGNEMENT MATRICE DE PERMISSIONS ============

-- =====================================================================
--  26/09/2026 — Rôle d'audience : distinction « délibéré » (décision
--  réservée, date de prononcé connue) / « délibéré vidé » (décision
--  effectivement rendue le jour du prononcé) + avant dire droit (ADD).
--  Demande de l'utilisateur : le résultat d'une audience de prononcé ne
--  doit pas se confondre avec la mise en délibéré qui l'a programmée, et
--  une décision intermédiaire (ADD, ex. expertise ordonnée) qui ne donne
--  aucune date automatique — il faut réenrôler le dossier, démarche
--  externe — doit être distinguée d'un renvoi/délibéré classiques.
-- =====================================================================
-- resultat_audience élargi : les 2 valeurs demandées explicitement, PLUS
-- 10 valeurs trouvées en creusant : déjà présentes dans
-- listes_valeurs('resultat_audience') depuis le tout premier schéma
-- (systeme=FALSE, libellés déjà prêts en français — jonction, sursis à
-- statuer, désistement, expertise ordonnée...) mais jamais ajoutées à
-- l'ENUM lui-même, donc jamais réellement sélectionnables malgré leur
-- présence dans le catalogue — même famille de gap que temps.facture_id/
-- echeances_administratives (prévu au schéma, jamais câblé). Activées ici
-- plutôt que laissées mortes, puisqu'elles répondent directement au
-- constat de l'utilisateur (« ce n'est pas exhaustif »).
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'jonction';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'disjonction';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'sursis';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'desistement';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'incompetence';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'reouverture';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'comparution_perso';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'expertise';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'mise_en_etat';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'retenue';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'decision_rendue';
ALTER TYPE resultat_audience ADD VALUE IF NOT EXISTS 'avant_dire_droit';

INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('resultat_audience','decision_rendue','Décision rendue',16,TRUE),
 ('resultat_audience','avant_dire_droit','Avant dire droit (ADD)',17,TRUE)
ON CONFLICT (domaine, code) DO NOTHING;

-- Document de la décision (jugement/arrêt/ordonnance), joint directement
-- depuis le retour d'audience quand resultat = 'decision_rendue' — la
-- catégorie 'decision' existe dans categorie_document depuis le premier
-- schéma mais n'était reliée à rien de précis (voir
-- POST /api/roles-audience/audiences/:id/decision-document).
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS decision_document_id UUID REFERENCES documents(id) ON DELETE SET NULL;

-- =====================================================================
--  05/10/2026 — Clients contractuels (abonnement) : périodicité de
--  facturation + suivi "à jour/en retard". Voir CLAUDE.md/HISTORY.md pour
--  l'analyse complète demandée par l'utilisateur. Une seule convention-
--  cadre active par client pour l'instant (confirmé explicitement) — le
--  dossier déjà en mode_honoraires='abonnement' sert d'ombrelle, pas de
--  nouvelle table. Même moteur de récurrence que echeances_administratives
--  (periodicite/jour_echeance/mois_echeance), factorisé dans
--  backend/src/periodicite.js. Le statut "à jour/en retard" n'est JAMAIS
--  stocké : dérivé à la volée de la dernière facture réellement émise et
--  liée à ce dossier (factures.dossier_id) — voir backend/src/abonnements.js.
--  abonnement_alerte_envoyee_pour (jobs/alertesAbonnements.js) : mémorise la
--  date d'échéance déjà notifiée par e-mail, pour ne jamais ré-alerter deux
--  fois pour la même période en retard (même patron que les colonnes
--  alerte_* de dossiers/factures, 18/08/2026 et 18/09/2026).
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS abonnement_periodicite VARCHAR(20);       -- listes_valeurs('periodicite'), mensuelle/trimestrielle/semestrielle/annuelle
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS abonnement_jour_facturation INT;          -- 1-31, ancrage (voir periodicite.js, deriverFormule)
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS abonnement_mois_facturation INT;          -- 1-12, NULL pour une périodicité mensuelle
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS abonnement_alerte_envoyee_pour DATE;

-- =====================================================================
--  VIGNETTES DE PLAIDOIRIE — ancrage sur l'instance, numéro, lien
--  facturation (08/10/2026, voir CLAUDE.md/HISTORY.md pour l'analyse
--  complète menée avec l'utilisateur)
-- =====================================================================
-- Jusqu'ici : quantité agrégée, dossier_id facultatif, "refacturee" purement
-- déclaratif (jamais relié à aucune facture) — aucune traçabilité réelle, et
-- rien n'empêchait de consommer des vignettes sans indiquer de dossier.
-- Une vignette marque l'entrée en procédure du cabinet dans UNE instance
-- précise (1re instance, appel, cassation...), en demande ou en défense —
-- jamais par audience, une seule fois par instance (contrainte d'unicité
-- ci-dessous).
ALTER TABLE vignettes_plaidoirie ADD COLUMN IF NOT EXISTS instance_id UUID REFERENCES instances(id) ON DELETE SET NULL;
ALTER TABLE vignettes_plaidoirie ADD COLUMN IF NOT EXISTS numero_vignette INTEGER;
ALTER TABLE vignettes_plaidoirie ADD COLUMN IF NOT EXISTS depense_id UUID REFERENCES depenses(id) ON DELETE SET NULL;
-- Plage de numéros connue à l'achat — facultatif, certains ravitaillements
-- fournissent les numéros à l'avance (booklets séquentiels de l'Ordre),
-- d'autres non.
ALTER TABLE vignettes_plaidoirie ADD COLUMN IF NOT EXISTS numero_debut INTEGER;
ALTER TABLE vignettes_plaidoirie ADD COLUMN IF NOT EXISTS numero_fin INTEGER;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'ux_vignette_instance') THEN
    CREATE UNIQUE INDEX ux_vignette_instance ON vignettes_plaidoirie(instance_id)
      WHERE mouvement = 'utilisation' AND instance_id IS NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'ux_vignette_numero_utilisation') THEN
    CREATE UNIQUE INDEX ux_vignette_numero_utilisation ON vignettes_plaidoirie(numero_vignette)
      WHERE mouvement = 'utilisation' AND numero_vignette IS NOT NULL;
  END IF;
END $$;

-- Pool de numéros individuels disponibles — alimenté seulement quand un
-- achat précise une plage (numero_debut/numero_fin) ; reste vide sinon, la
-- saisie du numéro à la consommation redevient alors libre (facultatif de
-- bout en bout, comme demandé).
CREATE TABLE IF NOT EXISTS vignettes_numeros_stock (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    numero         INTEGER NOT NULL UNIQUE,
    achat_id       UUID NOT NULL REFERENCES vignettes_plaidoirie(id) ON DELETE CASCADE,
    disponible     BOOLEAN NOT NULL DEFAULT TRUE,
    utilisation_id UUID REFERENCES vignettes_plaidoirie(id) ON DELETE SET NULL,
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vignettes_numeros_dispo ON vignettes_numeros_stock(disponible);

-- Seuil d'alerte de stock (configurable), même esprit que les seuils
-- honoraires/pro bono déjà en place.
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS seuil_alerte_vignettes INTEGER NOT NULL DEFAULT 10;

-- =====================================================================
--  TRAÇABILITÉ "CRÉÉ PAR" — dossiers (09/10/2026, question explicite de
--  l'utilisateur : « c'est quand même important de savoir qui a créé un
--  dossier ou un client... apparent dans les fiches »)
-- =====================================================================
-- `clients.cree_par` existait déjà (premier schéma) mais n'était jamais
-- résolu/affiché. `dossiers` n'avait, elle, AUCUNE colonne équivalente —
-- `responsable_id` est réattribuable (voir dossiers.js), donc ne répond
-- pas à "qui a créé", seulement "qui en a la charge aujourd'hui".
-- Non rétroactif : NULL pour tout dossier déjà existant — affiché « — »
-- côté écran, même principe que les autres ajouts non rétroactifs du
-- projet (ex. règle responsable-avocat du 12/09/2026).
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS cree_par UUID REFERENCES utilisateurs(id);

-- =====================================================================
--  DÉLÉGATIONS D'ACCÈS RÉELLEMENT EFFECTIVES (09/10/2026, question
--  explicite de l'utilisateur sur la tuile "Délégations d'accès" : menu
--  déroulant avec une action précise du catalogue de permissions)
-- =====================================================================
-- Constat avant cette évolution : une délégation n'avait AUCUN effet sur
-- le contrôle d'accès réel (ni requirePermission, ni requireRole, ni
-- /api/profil ne lisaient jamais cette table) — un simple registre
-- déclaratif en texte libre. action_code (optionnel, pas de FK — voir le
-- commentaire sur la colonne plus haut) rend la délégation effective pour
-- cette action précise, pendant sa période, via permissions.js
-- estAutorise().
ALTER TABLE delegations_acces ADD COLUMN IF NOT EXISTS action_code VARCHAR(80);

-- =====================================================================
--  NOUVELLE MAQUETTE DE CHEMISES À RABAT — 4 couleurs physiques
--  (09/10/2026, demande explicite de l'utilisateur à partir de
--  `DOC/CLAUDE CODE - JURIA/JFC - 4 CHEMISES A RABAT.pdf`, 4 pages)
-- =====================================================================
-- Le cabinet n'imprime plus que 4 couleurs de chemise physique (vérifié
-- par lecture directe des 4 pages du PDF, couleurs extraites par
-- décodage pixel — même méthode que le logo du 28/08/2026) :
--   Bleu   #2E7DC2 — "Commercial · OHADA · Arbitrage"
--   Doré   #C89938 — "Civil - Foncier"  (nouvelle couleur, ni jaune ni
--                      orange — fusion explicite des deux)
--   Rouge  #5B1B1D — "Pénal"
--   Vert   #1D6434 — "Social"
-- Mapping des matières non nommées sur une chemise, confirmé explicitement
-- par l'utilisateur (pas déduit par Claude, contrairement à la 1re
-- consolidation du 03/09/2026 qui avait été reprise le jour même) :
-- Famille et Immobilier rejoignent Civil/Foncier (doré, même logique
-- civiliste) ; Administratif/Fiscal restent violet ; Pénal reste rouge ;
-- Social reste vert ; les 8 codes Conseil restent gris — aucun de ces 3
-- derniers groupes ne change. Arbitrage (ARB), jusqu'ici violet comme
-- Administratif/Fiscal, rejoint Bleu (groupé avec Commercial/OHADA sur la
-- même page de la maquette) — seul changement non explicitement énoncé
-- par l'utilisateur mais directement visible sur l'artefact fourni.
-- Numérique/NTIC (NUM) et Autre (AUT) ne figurent sur aucune des 4 pages
-- et ne sont pas mentionnés par l'utilisateur : laissés inchangés (gris).
-- "jaune" et "orange" deviennent des valeurs mortes du référentiel (plus
-- aucun code n'y pointe) — non supprimées de `couleursCss` côté frontend,
-- même principe que les autres valeurs d'ENUM devenues obsolètes sans
-- être retirées ailleurs dans ce projet.
UPDATE codes_matiere SET couleur = 'dore' WHERE code = 'CIV' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'dore' WHERE code = 'FAM' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'dore' WHERE code = 'IMM' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'dore' WHERE code = 'FON' AND type = 'contentieux';
UPDATE codes_matiere SET couleur = 'bleu' WHERE code = 'ARB' AND type = 'contentieux';

-- couleur_chemise des dossiers déjà enregistrés (dénormalisée à la
-- création, jamais mise à jour depuis) recalculée dans la foulée — même
-- mécanisme que les 2 passes du 03/09/2026.
UPDATE dossiers d SET couleur_chemise = cm.couleur
FROM codes_matiere cm
WHERE cm.code = d.code_matiere AND cm.type = d.pole
  AND d.couleur_chemise IS DISTINCT FROM cm.couleur;

-- =====================================================================
--  CLIENTS CONTRACTUELS (ABONNEMENT) — ANCRAGE PAR CLIENT, PAS PAR
--  DOSSIER (09/10/2026, revue approfondie demandée par l'utilisateur)
-- =====================================================================
-- Constat : le mécanisme du 05/10/2026 ancrait périodicité/statut sur LE
-- DOSSIER (factures.dossier_id = d.id) — mais la réalité métier (ex. BDM :
-- une facture trimestrielle unique rémunère TOUS les dossiers du client ;
-- Orabank : une facture annuelle unique couvre toute l'année, tous
-- dossiers confondus) est au niveau du CLIENT. Conséquence concrète
-- trouvée par l'utilisateur : une facture consolidée liée à un seul
-- dossier (ou à aucun, via "Autre") ne remettait "à jour" ni les autres
-- dossiers du même client, ni même celui-ci si facturée sans dossier_id
-- (JOIN_ABONNEMENT_FACTURE filtrait strictement dossier_id = d.id).
--
-- Déplacé sur `clients` — un dossier `mode_honoraires='abonnement'` n'est
-- plus qu'un INDICATEUR dérivé de l'état du client (voir dossiers.js,
-- resoudreModeHonorairesEffectif) : si le client a une convention active,
-- TOUT dossier qui lui est rattaché est automatiquement considéré comme
-- "abonnement", sans configuration par dossier. Les 3 champs
-- périodicité/ancrage ne sont donc plus jamais saisis au niveau du
-- dossier — seulement ici.
--
-- Règle confirmée explicitement par l'utilisateur (09/10/2026, à retenir
-- partout où un dossier de client sous convention est traité) : ces
-- dossiers ne font l'objet d'AUCUNE rétrocession (pas de base HT
-- attribuable par dossier sur une facture consolidée) — voir le garde-fou
-- ajouté dans retrocessions.js.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS abonnement_periodicite VARCHAR(20);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS abonnement_jour_facturation INT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS abonnement_mois_facturation INT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS abonnement_montant_convenu_xof NUMERIC(14,0);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS abonnement_alerte_envoyee_pour DATE;

-- Migration des données déjà saisies (05-07/10/2026) : pour chaque client
-- ayant au moins un dossier mode_honoraires='abonnement' avec une
-- périodicité déjà configurée, reprend celle du dossier le plus
-- récemment modifié (règle déterministe, "une seule convention active par
-- client" déjà actée le 05/10/2026 mais jamais vérifiée par le code — si
-- plusieurs dossiers d'un même client avaient des périodicités
-- DIFFÉRENTES par erreur, celle du dossier le plus récemment édité
-- l'emporte).
WITH plus_recent AS (
  SELECT DISTINCT ON (client_id)
    client_id, abonnement_periodicite, abonnement_jour_facturation,
    abonnement_mois_facturation, montant_convenu_xof
  FROM dossiers
  WHERE mode_honoraires = 'abonnement' AND abonnement_periodicite IS NOT NULL
  ORDER BY client_id, maj_le DESC
)
UPDATE clients c SET
  abonnement_periodicite = pr.abonnement_periodicite,
  abonnement_jour_facturation = pr.abonnement_jour_facturation,
  abonnement_mois_facturation = pr.abonnement_mois_facturation,
  abonnement_montant_convenu_xof = pr.montant_convenu_xof
FROM plus_recent pr
WHERE pr.client_id = c.id;

-- Nettoyage des colonnes dossier (plus jamais lues ni écrites par le
-- code applicatif — ni supprimées ni laissées à une valeur maintenant
-- trompeuse). Colonnes conservées en base (jamais DROP sur ce projet)
-- pour ne perdre aucune trace, simplement vidées une fois leur contenu
-- recopié sur le client.
UPDATE dossiers SET
  abonnement_periodicite = NULL,
  abonnement_jour_facturation = NULL,
  abonnement_mois_facturation = NULL,
  abonnement_alerte_envoyee_pour = NULL,
  montant_convenu_xof = NULL
WHERE mode_honoraires = 'abonnement';

-- ---- Rôle d'audience : heure de la prochaine audience programmée (10/10/2026) ----
-- Demande explicite de l'utilisateur : la tuile « Retour d'audience »
-- (renvoi / mise en délibéré) ne portait que la date de la prochaine
-- audience, jamais son heure, alors que `audiences.heure` existe déjà pour
-- l'audience en cours. Même principe que `prochaine_date` (dupliquée sur
-- l'audience d'ORIGINE pour affichage/pré-remplissage, en plus de l'heure
-- réellement posée sur l'audience « suite » elle-même via
-- `synchroniserProchaineAudience()`, lue par la jointure déjà en place
-- côté Rôle d'audience — voir audiences.js).
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS prochaine_heure TIME;  -- heure de la prochaine audience (renvoi/délibéré), miroir de prochaine_date

-- ---- Rôle d'audience : précision du type d'audience "Autre" (14/10/2026) ----
-- Demande explicite de l'utilisateur, « Programmer une audience » : le
-- type « Autre » n'avait aucun champ de saisie du libellé réel, contrairement
-- à "Procédure" (nature_procedure/nature_precision) et au motif de renvoi,
-- qui ont déjà ce même patron "autre" + précision libre.
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS type_precision TEXT;  -- si type = autre

-- ---- Registre du courrier : précision du type "Autre" (14/10/2026) ----
-- Même demande explicite de l'utilisateur, même jour, appliquée au type de
-- courrier — même patron que ci-dessus (et que nature_precision) : un
-- champ TEXT dédié plutôt que le `courriers.description` déjà existant
-- (11/09/2026), resté une colonne morte jamais câblée et dont l'intention
-- documentée ("précision libre à côté du correspondant / de la partie")
-- est plus large que le seul cas "type = autre" — pas réutilisé ici pour
-- ne pas mélanger 2 usages distincts sous un même nom ambigu.
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS type_precision TEXT;  -- si type = autre

-- ---- Retour d'audience : précision du résultat "Autre" (14/10/2026) ----
-- 3e demande du même jour, même motif : "Résultat" (resultat_audience)
-- compte "autre" parmi ses 18 valeurs mais n'avait aucun champ dédié pour
-- le préciser (contrairement à "Motif du renvoi", qui a déjà
-- motif_renvoi_id/motif_renvoi_precision) — seule la case "Observations",
-- générale, pouvait servir de repli. Même patron COALESCE simple que
-- nature_precision/type_precision (pas le déclencheur explicite réservé
-- à dernier_motif_id/motif_renvoi_id, qui doivent pouvoir être EFFACÉS).
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS resultat_precision TEXT;  -- si resultat = autre

-- ---- Registre du courrier : scan conservé avant même qu'un dossier
--      n'existe (14/10/2026) ----
-- Gap signalé par l'utilisateur : `documents.dossier_id` est NOT NULL
-- (la GED est organisée par dossier depuis le premier schéma), donc
-- POST /api/courriers/:id/document refusait tout téléversement tant
-- qu'aucun dossier n'était rattaché — alors qu'en pratique un courrier
-- (demande initiale, premier contact) précède souvent l'ouverture du
-- dossier. Ces 4 colonnes servent de dépôt TEMPORAIRE, hors GED, pour
-- un courrier encore sans dossier ; dès qu'un dossier lui est rattaché
-- (PUT /api/courriers/:id), le fichier est migré automatiquement dans
-- la GED (categorie "correspondance", comme le circuit normal) et ces
-- 4 colonnes sont vidées — voir courriers.js, classerDansGed().
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS fichier_brut_chemin VARCHAR(500);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS fichier_brut_nom VARCHAR(240);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS fichier_brut_type_mime VARCHAR(120);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS fichier_brut_taille BIGINT;

-- ---- Registre du courrier : visa avocat, envoi effectif, échéance
--      interne, types manquants (15/10/2026) ----
-- Suite directe du document de réflexion "Priompt Registre courrier
-- JURIA.docx" (DOC/CLAUDE CODE - JURIA/), 10 questions tranchées avec
-- l'utilisateur avant toute implémentation.
--
-- 1) Visa de l'avocat (vise_par/vise_le) : `vise_le` existait déjà dans le
--    schéma depuis le tout premier jour ("visa de l'avocat") mais jamais
--    câblé à aucune route ni écran — `vise_par` n'existait pas du tout,
--    ajouté ici pour savoir QUI a visé, pas seulement quand. Le visa
--    (POST /api/courriers/:id/viser) est réservé à un avocat du dossier
--    (responsable ou intervenant — voir ROLES_AVOCAT dans dossiers.js/
--    courriers.js), surtout utile quand l'imputation_id n'est pas déjà un
--    avocat (collaborateur non-avocat, stagiaire, personnel administratif) :
--    c'est la seule trace formelle qu'une supervision par un avocat a eu
--    lieu avant que le courrier passe au statut "traité".
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS vise_par UUID REFERENCES utilisateurs(id);

-- 2) Envoi effectif côté départ (expedie_par/expedie_le), symétrique à
--    transmis_par/transmis_le déjà posés automatiquement côté arrivée
--    quand le statut passe à "impute" (PUT /:id/statut) — l'envoi
--    effectif (statut "expedie") n'avait jusqu'ici aucune trace de qui/
--    quand, alors que la date d'envoi peut faire courir un délai côté
--    adverse (utile en cas de contestation).
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS expedie_par UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS expedie_le  TIMESTAMPTZ;

-- 3) Échéance interne vs délai légal réel (Q5) : le déclencheur automatique
--    sur une Assignation/Convocation créait jusqu'ici une tâche/diligence
--    à échéance "aujourd'hui" (date_courrier elle-même, declencheurs.
--    delai_jours étant NULL) — peu utile comme rappel et dangereux si
--    jamais pris pour un vrai délai de procédure. Décision actée : JAMAIS
--    de délai légal calculé seul par JURIA (dépend du degré/juridiction,
--    seul l'avocat peut le déterminer correctement) — seulement un rappel
--    interne générique à très court terme (J+3), pour qu'un document reçu
--    ne reste jamais sans réaction immédiate. Le vrai délai légal reste à
--    saisir manuellement par l'avocat dans Échéances (delai_procedure),
--    via un raccourci proposé au moment du visa (frontend uniquement).
UPDATE declencheurs SET delai_jours = 3
 WHERE source_domaine = 'type_courrier' AND source_code IN ('assignation','convocation') AND delai_jours IS NULL;

-- 4) Types de courrier manquants : "Requête" et "Notification" figurent
--    dans le référentiel `listes_valeurs('type_courrier')` depuis le tout
--    premier schéma (destinés à couvrir notamment la "notification
--    d'avocat à avocat" citée explicitement par l'utilisateur) mais
--    n'avaient JAMAIS été ajoutés à l'ENUM Postgres `type_courrier`
--    lui-même (seuls 'assignation'/'convocation' l'avaient été, le
--    11/09/2026) — ni donc au menu déroulant réel de l'écran. Comblé ici,
--    pas réinventé.
ALTER TYPE type_courrier ADD VALUE IF NOT EXISTS 'requete';
ALTER TYPE type_courrier ADD VALUE IF NOT EXISTS 'notification';

-- 5) Nouvelle action cataloguée `courriers.viser`, ouverte par défaut aux
--    seuls rôles avocat (même liste que ROLES_AVOCAT) — absence de ligne
--    pour les 8 autres rôles = refus par défaut, comportement standard de
--    la matrice, aucune ligne FALSE à écrire explicitement.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'courriers.viser', TRUE
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','avocat_stagiaire','collaborateur']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

-- =====================================================================
--  16/10/2026 — Dépenses : « Nature » (dossier / cabinet) + pièces multiples
--  (audit Dépenses & Facturation retraité, chantier n°4). Idempotent.
-- =====================================================================
-- Nature : distinction demandée par l'utilisateur entre les charges liées
-- aux dossiers/procédures et les charges propres au fonctionnement du cabinet.
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS nature VARCHAR(10);
UPDATE depenses SET nature = CASE WHEN dossier_id IS NOT NULL THEN 'dossier' ELSE 'cabinet' END WHERE nature IS NULL;
ALTER TABLE depenses ALTER COLUMN nature SET DEFAULT 'cabinet';
ALTER TABLE depenses ALTER COLUMN nature SET NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_depenses_nature') THEN
    ALTER TABLE depenses ADD CONSTRAINT chk_depenses_nature CHECK (nature IN ('dossier','cabinet'));
  END IF;
END $$;

-- Pièces d'une dépense : devis (plusieurs possibles, un seul « retenu » par
-- le valideur), facture, preuve de paiement, autre. Stockées hors GED (une
-- charge du cabinet n'a pas de dossier, et documents.dossier_id est NOT NULL).
CREATE TABLE IF NOT EXISTS depense_pieces (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    depense_id     UUID NOT NULL REFERENCES depenses(id) ON DELETE CASCADE,
    type           VARCHAR(20) NOT NULL CHECK (type IN ('devis','facture','preuve_paiement','autre')),
    nom            VARCHAR(240) NOT NULL,
    type_mime      VARCHAR(120),
    taille_octets  BIGINT,
    chemin_storage TEXT NOT NULL,
    retenu         BOOLEAN NOT NULL DEFAULT FALSE,
    retenu_par     UUID REFERENCES utilisateurs(id),
    retenu_le      TIMESTAMPTZ,
    ajoute_par     UUID REFERENCES utilisateurs(id),
    ajoute_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_depense_pieces_depense ON depense_pieces(depense_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_depense_devis_retenu ON depense_pieces(depense_id) WHERE retenu = TRUE;

-- =====================================================================
--  17/10/2026 — Petite caisse renforcée : engagement avec validation après
--  coup, plafond par dépense, rapprochement mensuel (audit Dépenses &
--  Facturation retraité, chantier n°5). Idempotent.
-- =====================================================================
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS petite_caisse_plafond_depense NUMERIC(14,0);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS engagee_par       UUID REFERENCES utilisateurs(id);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS engagee_le        TIMESTAMPTZ;
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS apres_coup_statut VARCHAR(10);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS apres_coup_par    UUID REFERENCES utilisateurs(id);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS apres_coup_le     TIMESTAMPTZ;
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS apres_coup_motif  TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_depenses_apres_coup') THEN
    ALTER TABLE depenses ADD CONSTRAINT chk_depenses_apres_coup
      CHECK (apres_coup_statut IS NULL OR apres_coup_statut IN ('a_valider','validee','contestee'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_depenses_apres_coup ON depenses(apres_coup_statut) WHERE apres_coup_statut IS NOT NULL;

CREATE TABLE IF NOT EXISTS rapprochements_petite_caisse (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mois          DATE NOT NULL,
    solde_calcule NUMERIC(14,0) NOT NULL,
    solde_reel    NUMERIC(14,0) NOT NULL,
    ecart         NUMERIC(14,0) NOT NULL,
    note          TEXT,
    fait_par      UUID REFERENCES utilisateurs(id),
    fait_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rapprochements_mois ON rapprochements_petite_caisse(mois);

-- Nouvelle action cataloguée : engager une dépense sur la petite caisse
-- (administrateur général, comptable et associés — décision du 17/10/2026).
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'depenses.engager', r IN ('associe','associe_fondateur','admin_general','comptable')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;

-- =====================================================================
--  17/10/2026 (suite) — Annulation d'une dépense validée/décaissée avec
--  motif (associés). Une dépense annulée passe en statut « rejetee »
--  (donc exclue d'elle-même de toutes les sommes : solde de petite caisse,
--  coûts par dossier, débours à refacturer, résultat du mois) et garde la
--  trace de l'annulation. Idempotent.
-- =====================================================================
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS annulee_le              TIMESTAMPTZ;
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS annulee_par             UUID REFERENCES utilisateurs(id);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS annulation_motif        TEXT;
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS statut_avant_annulation VARCHAR(12);

-- =====================================================================
--  17/10/2026 — Registre du courrier : destinataire, orientation, imputation
--  avec instructions (acte reçu sans dossier, ex. assignation). Idempotent.
--  Parcours : enregistré avec le destinataire avocat → orienté (rattaché à
--  un dossier existant / dossier créé / sans suite) → imputé à un collaborateur
--  avec instructions (crée une tâche liée au courrier).
-- =====================================================================
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS destinataire_id  UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS orientation      VARCHAR(12);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS oriente_par      UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS oriente_le       TIMESTAMPTZ;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS orientation_motif TEXT;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS instructions_imputation TEXT;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS imputee_par      UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS imputee_le       TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_courriers_orientation') THEN
    ALTER TABLE courriers ADD CONSTRAINT chk_courriers_orientation
      CHECK (orientation IS NULL OR orientation IN ('a_orienter','rattache','cree','sans_suite'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_courriers_orientation ON courriers(orientation) WHERE orientation = 'a_orienter';
CREATE INDEX IF NOT EXISTS idx_courriers_destinataire ON courriers(destinataire_id);

ALTER TABLE taches ADD COLUMN IF NOT EXISTS courrier_id    UUID REFERENCES courriers(id) ON DELETE SET NULL;
ALTER TABLE taches ADD COLUMN IF NOT EXISTS courrier_etape VARCHAR(12);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_taches_courrier_etape') THEN
    ALTER TABLE taches ADD CONSTRAINT chk_taches_courrier_etape
      CHECK (courrier_etape IS NULL OR courrier_etape IN ('orienter','imputation','declencheur'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_taches_courrier ON taches(courrier_id) WHERE courrier_id IS NOT NULL;

-- =====================================================================
--  20/10/2026 — Stock de chemises à rabat (Administratif & RH). Idempotent.
--  Stock = somme des mouvements (jamais un compteur modifiable à la main).
--  5 couleurs physiques : bleu, doré, rouge, vert, violet (le gris « Conseil
--  et divers » n'a pas de chemise). Sortie automatique à la création d'un
--  dossier ; régularisation unique des dossiers déjà existants, après aperçu.
-- =====================================================================
CREATE TABLE IF NOT EXISTS stock_chemises_mouvements (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    couleur    VARCHAR(10) NOT NULL CHECK (couleur IN ('bleu','dore','rouge','vert','violet')),
    quantite   INTEGER NOT NULL CHECK (quantite <> 0),
    type       VARCHAR(14) NOT NULL CHECK (type IN ('initial','entree','ajustement','dossier','regularisation')),
    dossier_id UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    motif      TEXT,
    cree_par   UUID REFERENCES utilisateurs(id),
    cree_le    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chemise_par_dossier ON stock_chemises_mouvements(dossier_id)
  WHERE type IN ('dossier','regularisation') AND dossier_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_chemises_couleur ON stock_chemises_mouvements(couleur, cree_le);

CREATE TABLE IF NOT EXISTS stock_chemises_seuils (
    couleur VARCHAR(10) PRIMARY KEY CHECK (couleur IN ('bleu','dore','rouge','vert','violet')),
    seuil   INTEGER NOT NULL DEFAULT 50 CHECK (seuil >= 0)
);
INSERT INTO stock_chemises_seuils (couleur) VALUES ('bleu'),('dore'),('rouge'),('vert'),('violet')
ON CONFLICT (couleur) DO NOTHING;

-- Consulter : direction, administratrice générale, assistante, comptables, archiviste.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'stock.chemises.consulter', r IN ('associe','associe_fondateur','admin_general','assistante','comptable','assistant_comptable','archiviste')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;
-- Gérer (initialiser, entrées, ajustements, régularisation, seuils) : associés, administratrice générale, assistante.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'stock.chemises.gerer', r IN ('associe','associe_fondateur','admin_general','assistante')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;

-- =====================================================================
--  20/10/2026 — Comptes du cabinet : deux familles (Banque / Mobile money).
--  Numéro de portefeuille mobile money dans une colonne dédiée (il était dans
--  `numero`, nommé « N° compte ») ; option d'affichage sur les factures.
--  Les valeurs 'especes' et 'virement_etranger' de type_compte restent pour
--  l'historique mais ne se créent plus. Idempotent.
-- =====================================================================
ALTER TABLE comptes_bancaires ADD COLUMN IF NOT EXISTS telephone VARCHAR(30);
ALTER TABLE comptes_bancaires ADD COLUMN IF NOT EXISTS afficher_sur_factures BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE comptes_bancaires SET telephone = numero WHERE type = 'mobile_money' AND telephone IS NULL AND numero IS NOT NULL;

-- =====================================================================
--  20/10/2026 — Moyens d'encaissement : références propres à chaque moyen,
--  frais retenus, compte crédité, espèces « en attente de dépôt ». Idempotent.
--  `references_paiement` (JSONB) est validé côté serveur selon le moyen
--  (backend/src/moyensPaiement.js) ; `reference` garde un résumé court.
-- =====================================================================
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS references_paiement JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS frais_retenus NUMERIC(14,0) NOT NULL DEFAULT 0;
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS depot_statut VARCHAR(10);
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS date_depot DATE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_paiements_depot_statut') THEN
    ALTER TABLE paiements ADD CONSTRAINT chk_paiements_depot_statut CHECK (depot_statut IS NULL OR depot_statut IN ('en_attente','depose'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_paiements_depot ON paiements(date_paiement) WHERE depot_statut = 'en_attente';

-- =====================================================================
--  20/10/2026 — Dépenses : références du moyen de paiement (bénéficiaire,
--  n° d'opération, n° de chèque, identifiant de transaction…), validées côté
--  serveur selon le moyen (backend/src/moyensPaiement.js). Idempotent.
-- =====================================================================
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS references_paiement JSONB NOT NULL DEFAULT '{}'::jsonb;

-- =====================================================================
--  20/10/2026 — Frais retenus : qui les supporte. `montant` reste la somme
--  imputée sur la facture (nette si les frais sont à la charge du client) ;
--  `montant_verse` est la somme réellement payée par le client (brute).
--  Idempotent.
-- =====================================================================
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS montant_verse NUMERIC(14,0);
ALTER TABLE paiements ADD COLUMN IF NOT EXISTS frais_a_charge VARCHAR(8) NOT NULL DEFAULT 'cabinet';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_paiements_frais_a_charge') THEN
    ALTER TABLE paiements ADD CONSTRAINT chk_paiements_frais_a_charge CHECK (frais_a_charge IN ('client','cabinet'));
  END IF;
END $$;

-- =====================================================================
--  20/10/2026 — Fonds de tiers (compte CARPA du cabinet) : sommes reçues pour
--  le compte de clients, destinées à les désintéresser. Ce ne sont PAS des
--  honoraires : une réception n'est jamais un paiement de facture. Trois
--  mouvements : réception (+), reversement au client (−), imputation
--  d'honoraires (−, crée un paiement sur la facture, avec l'accord du client).
--  Solde = réceptions − reversements − imputations (mouvements valides).
--  Idempotent.
-- =====================================================================
CREATE TABLE IF NOT EXISTS fonds_tiers_mouvements (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type           VARCHAR(12) NOT NULL CHECK (type IN ('reception','reversement','imputation')),
    client_id      UUID NOT NULL REFERENCES clients(id),
    dossier_id     UUID REFERENCES dossiers(id) ON DELETE SET NULL,
    montant        NUMERIC(14,0) NOT NULL CHECK (montant > 0),
    date_mouvement DATE NOT NULL DEFAULT current_date,
    mode           mode_paiement,
    compte_id      UUID REFERENCES comptes_bancaires(id),
    references_paiement JSONB NOT NULL DEFAULT '{}'::jsonb,
    tiers          VARCHAR(200),
    motif          TEXT,
    facture_id     UUID REFERENCES factures(id),
    paiement_id    UUID REFERENCES paiements(id) ON DELETE SET NULL,
    statut         VARCHAR(8) NOT NULL DEFAULT 'valide' CHECK (statut IN ('valide','annule')),
    annule_motif   TEXT,
    annule_par     UUID REFERENCES utilisateurs(id),
    annule_le      TIMESTAMPTZ,
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fonds_tiers_client ON fonds_tiers_mouvements(client_id, statut);
CREATE INDEX IF NOT EXISTS idx_fonds_tiers_dossier ON fonds_tiers_mouvements(dossier_id) WHERE dossier_id IS NOT NULL;

-- Consulter : direction, administratrice générale, comptables ; enregistrer une réception : idem sauf assistant comptable ;
-- reverser / imputer / annuler : associés et comptable. Réglable dans la Matrice.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'fonds_tiers.consulter', r IN ('associe','associe_fondateur','admin_general','comptable','assistant_comptable')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'fonds_tiers.enregistrer', r IN ('associe','associe_fondateur','admin_general','comptable')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'fonds_tiers.reverser', r IN ('associe','associe_fondateur','comptable')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;

-- =====================================================================
--  21/10/2026 — Suspension temporaire des e-mails de conflit et de création de
--  dossier (intégration de dossiers en rafale). Date de fin : NULL ou passée =
--  envois actifs ; la suspension s'éteint donc toute seule. Idempotent.
-- =====================================================================
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS emails_dossiers_suspendus_jusqu_a TIMESTAMPTZ;

-- =====================================================================
--  24/10/2026 — État mensuel des charges (dépenses du cabinet)
--  Fonctionnement du cabinet : l'administratrice générale (ou le comptable)
--  présente aux associés, chaque fin de mois, un tableau des charges à payer
--  (fixes et ponctuelles) ; les associés approuvent, rejettent ou REPORTENT
--  chaque ligne et orientent le moyen de paiement ; l'administratrice paie.
--  - charges_modeles : catalogue des charges habituelles (ne déclenche jamais
--    de paiement : il sert uniquement à pré-remplir l'état).
--  - etats_charges : un état par mois (en_preparation → soumis → clos).
--  - etats_charges_lignes : une ligne par charge ; l'approbation crée une
--    dépense « validée » dans le circuit existant (le décaissement reste inchangé).
--  Une ligne reportée revient dans l'état du mois suivant (report_de, retard_mois).
--  Les salaires restent dans le module RH (jamais dans cet état). Idempotent.
-- =====================================================================
CREATE TABLE IF NOT EXISTS charges_modeles (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    libelle          VARCHAR(240) NOT NULL,
    categorie        categorie_depense NOT NULL DEFAULT 'autre',
    type             type_depense NOT NULL DEFAULT 'fixe',
    montant_habituel NUMERIC(14,0) NOT NULL DEFAULT 0,        -- FCFA, point de départ modifiable
    montant_variable BOOLEAN NOT NULL DEFAULT FALSE,          -- le montant change d'un mois à l'autre
    periodicite      VARCHAR(20) NOT NULL DEFAULT 'mensuelle'
                     CHECK (periodicite IN ('mensuelle','trimestrielle','annuelle')),
    mois_echeance    SMALLINT CHECK (mois_echeance BETWEEN 1 AND 12),   -- mois de l'année (annuelle) ou 1er mois du cycle (trimestrielle)
    mode_paiement    mode_paiement,                           -- moyen habituel (proposition aux associés)
    compte_id        UUID REFERENCES comptes_bancaires(id),
    actif            BOOLEAN NOT NULL DEFAULT TRUE,
    cree_par         UUID REFERENCES utilisateurs(id),
    cree_le          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS etats_charges (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mois        DATE NOT NULL UNIQUE,                         -- 1er du mois concerné
    statut      VARCHAR(14) NOT NULL DEFAULT 'en_preparation'
                CHECK (statut IN ('en_preparation','soumis','clos')),
    note        TEXT,
    prepare_par UUID REFERENCES utilisateurs(id),
    soumis_le   TIMESTAMPTZ,
    clos_par    UUID REFERENCES utilisateurs(id),
    clos_le     TIMESTAMPTZ,
    cree_le     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS etats_charges_lignes (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    etat_id       UUID NOT NULL REFERENCES etats_charges(id) ON DELETE CASCADE,
    modele_id     UUID REFERENCES charges_modeles(id) ON DELETE SET NULL,
    libelle       VARCHAR(240) NOT NULL,
    categorie     categorie_depense NOT NULL DEFAULT 'autre',
    type          type_depense NOT NULL DEFAULT 'ponctuelle',
    montant       NUMERIC(14,0) NOT NULL DEFAULT 0,           -- FCFA
    periode_debut DATE,                                       -- période couverte (distincte de la date de paiement)
    periode_fin   DATE,
    observation   TEXT,
    mode_paiement mode_paiement,
    compte_id     UUID REFERENCES comptes_bancaires(id),
    decision      VARCHAR(10) NOT NULL DEFAULT 'en_attente'
                  CHECK (decision IN ('en_attente','approuvee','rejetee','reportee')),
    motif         TEXT,
    decide_par    UUID REFERENCES utilisateurs(id),
    decide_le     TIMESTAMPTZ,
    report_de     UUID REFERENCES etats_charges_lignes(id) ON DELETE SET NULL,
    retard_mois   SMALLINT NOT NULL DEFAULT 0,                -- nombre de mois de report accumulés
    depense_id    UUID REFERENCES depenses(id) ON DELETE SET NULL,
    ordre         INTEGER NOT NULL DEFAULT 0,
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_etats_charges_lignes_etat ON etats_charges_lignes(etat_id);
CREATE INDEX IF NOT EXISTS idx_etats_charges_lignes_report ON etats_charges_lignes(report_de);

-- =====================================================================
--  IDENTITÉ DÉTAILLÉE POUR LES ACTES (27/10/2026)
--  Modèles d'actes (Atelier d'actes) : les actes de procédure s'ouvrent sur
--  une identité complète des parties (« né le… à…, fils de… et de…,
--  profession… » ; « société…, au capital de…, représentée par… ») que les
--  fiches ne conservaient pas. Toutes les colonnes sont facultatives
--  (aucune obligation de saisie) ; une donnée absente apparaît
--  « [à compléter] » dans l'acte généré. Migration idempotente.
--  Capital social en texte libre (devise variable : F CFA, €…).
-- =====================================================================
ALTER TABLE clients ADD COLUMN IF NOT EXISTS civilite VARCHAR(12);          -- M, Mme, Mlle (accords « né/née », « domicilié/domiciliée »)
ALTER TABLE clients ADD COLUMN IF NOT EXISTS date_naissance DATE;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS lieu_naissance VARCHAR(160);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS pere VARCHAR(160);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS mere VARCHAR(160);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS profession VARCHAR(160);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS capital_social VARCHAR(80);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS rccm_date DATE;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS representant_nom VARCHAR(160);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS representant_qualite VARCHAR(160);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS boite_postale VARCHAR(60);
ALTER TABLE clients ADD COLUMN IF NOT EXISTS droit_applicable VARCHAR(200);  -- société étrangère : « droit français, RCS Strasbourg »

ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS type_partie VARCHAR(12);  -- 'physique' | 'morale'
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS civilite VARCHAR(12);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS date_naissance DATE;
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS lieu_naissance VARCHAR(160);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS pere VARCHAR(160);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS mere VARCHAR(160);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS profession VARCHAR(160);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS nationalite VARCHAR(80);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS adresse TEXT;
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS boite_postale VARCHAR(60);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS forme_juridique VARCHAR(80);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS rccm VARCHAR(60);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS rccm_date DATE;
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS capital_social VARCHAR(80);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS representant_nom VARCHAR(160);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS representant_qualite VARCHAR(160);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS droit_applicable VARCHAR(200);
ALTER TABLE dossier_parties ADD COLUMN IF NOT EXISTS conseil_adresse TEXT;

-- Titre de l'avocat signataire (« Avocat au Barreau du Mali et de Paris »), saisi par chacun dans Mon compte.
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS titre_avocat VARCHAR(200);
-- ============ FIN IDENTITÉ DÉTAILLÉE POUR LES ACTES ============

-- =====================================================================
--  MODÈLES D'ACTES : QUESTIONNAIRE, VALIDATION, CLASSEMENT (28/10/2026)
--  Pilote des modèles d'actes : un modèle déclare les champs à renseigner à
--  la génération (`champs`, JSONB — voir questionnaireActes.js), peut
--  réserver un numéro de courrier départ (`courrier_depart`, numérotation du
--  registre du courrier), et n'est proposé à la génération qu'une fois
--  validé par un avocat (`statut_validation`). Les modèles existants restent
--  « valide ». Idempotent.
-- =====================================================================
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS famille VARCHAR(80);
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS matiere VARCHAR(80);
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS champs JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS courrier_depart BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS statut_validation VARCHAR(12) NOT NULL DEFAULT 'valide';
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS valide_par UUID REFERENCES utilisateurs(id);
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS valide_le TIMESTAMPTZ;
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS responsable_id UUID REFERENCES utilisateurs(id);
ALTER TABLE modeles_actes ADD COLUMN IF NOT EXISTS textes_cites JSONB NOT NULL DEFAULT '[]'::jsonb;  -- [{ texte, verifie_le }]
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_modeles_actes_validation') THEN
    ALTER TABLE modeles_actes ADD CONSTRAINT chk_modeles_actes_validation CHECK (statut_validation IN ('valide','a_valider'));
  END IF;
END $$;

-- Juridictions rencontrées dans les actes de référence (liste complétée par le cabinet au fil de l'eau).
INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('juridiction','tgi_sikasso','Tribunal de Grande Instance de Sikasso',19,FALSE),
 ('juridiction','cour_supreme_section_judiciaire','Cour Suprême — Section judiciaire',20,FALSE),
 ('juridiction','cour_supreme_chambre_instruction_criminelle','Cour Suprême — Chambre d''instruction criminelle',21,FALSE),
 ('juridiction','cour_appel_bamako_chambre_sociale','Cour d''Appel de Bamako — Chambre sociale',22,FALSE),
 ('juridiction','cour_appel_bamako_chambre_referes','Cour d''Appel de Bamako — Chambre des référés',23,FALSE)
ON CONFLICT (domaine, code) DO NOTHING;
-- ============ FIN MODÈLES D'ACTES : QUESTIONNAIRE ============

-- Trois modèles pilotes (28/10/2026), créés « à valider » : à relire et valider par un avocat avant tout usage.
INSERT INTO modeles_actes (code, nom, categorie, corps, famille, matiere, champs, courrier_depart, textes_cites, statut_validation) VALUES
($mod$lettre_constitution_juridiction$mod$, $mod$Lettre de constitution (à la juridiction)$mod$, 'courrier_officiel', $mod$Bamako, le {{date}}

À {{destinataire_titre_libelle}}
{{#si juridiction_destinataire=autre}}
{{juridiction_autre}}
{{#sinon}}
{{juridiction_destinataire_libelle}}
{{/si}}
Bamako

N/Réf : {{n_ref}}
{{#si client_defendeur}}
Affaire : {{partie_adverse}}
C/
{{client}}
{{#sinon}}
Affaire : {{client}}
C/
{{partie_adverse}}
{{/si}}
{{#si audience_date}}
Audience du {{audience_date}}
{{/si}}
Nature : {{nature}}
Objet : {{objet}}

{{destinataire_titre_libelle}},

Nous avons l'honneur de vous informer de notre constitution{{#si confrere}}, aux côtés du Cabinet {{confrere}},{{/si}} pour assurer la défense des intérêts de {{client}}{{#si client_qualite}} ({{client_qualite}}){{/si}} dans le cadre de l'affaire visée ci-dessus.
{{#si en_appel}}
Cette affaire fait suite à l'appel interjeté, par acte d'appel n° {{appel_acte_numero}} du {{appel_acte_date}}, contre le jugement n° {{jugement_numero}} rendu le {{jugement_date}} par {{jugement_juridiction}}.
{{/si}}
{{#si renvoi}}
Par la présente, nous sollicitons le renvoi de l'évocation de cette affaire pour citation régulière de {{client}}. En effet, celui-ci (celle-ci) n'est pas domicilié(e) au Mali mais à l'adresse suivante :
{{adresse_etranger}}
{{/si}}
Nous vous prions de bien vouloir nous en donner acte et nous associer aux différents actes de la procédure.

En vous souhaitant bonne réception de la présente, nous vous prions de recevoir, {{destinataire_titre_libelle}}, l'expression de nos salutations distinguées.

P/La SCPA JFC AVOCATS MALI
{{avocat}}
{{avocat_titre}}
$mod$, $mod$Lettres à la juridiction$mod$, NULL, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}, {"valeur": "m_premier_president", "libelle": "Monsieur le Premier Président"}, {"valeur": "mme_premiere_presidente", "libelle": "Madame la Première Présidente"}, {"valeur": "m_greffier", "libelle": "Monsieur le Greffier en Chef"}]}, {"cle": "juridiction_destinataire", "libelle": "Juridiction", "type": "choix", "requis": true, "options": [{"valeur": "tgi_c1", "libelle": "du Tribunal de Grande Instance de la Commune I du District de Bamako"}, {"valeur": "tgi_c2", "libelle": "du Tribunal de Grande Instance de la Commune II du District de Bamako"}, {"valeur": "tgi_c3", "libelle": "du Tribunal de Grande Instance de la Commune III du District de Bamako"}, {"valeur": "tgi_c4", "libelle": "du Tribunal de Grande Instance de la Commune IV du District de Bamako"}, {"valeur": "tgi_c5", "libelle": "du Tribunal de Grande Instance de la Commune V du District de Bamako"}, {"valeur": "tgi_c6", "libelle": "du Tribunal de Grande Instance de la Commune VI du District de Bamako"}, {"valeur": "tc_bamako", "libelle": "du Tribunal de Commerce de Bamako"}, {"valeur": "tt_bamako", "libelle": "du Tribunal du Travail de Bamako"}, {"valeur": "ta_bamako", "libelle": "du Tribunal Administratif de Bamako"}, {"valeur": "ca_bamako", "libelle": "de la Cour d'Appel de Bamako"}, {"valeur": "caa_bamako", "libelle": "de la Cour d'Appel Administrative de Bamako"}, {"valeur": "cs_judiciaire", "libelle": "de la Cour Suprême du Mali (Section judiciaire)"}, {"valeur": "cs_instruction", "libelle": "de la Chambre d'instruction criminelle de la Cour Suprême du Mali"}, {"valeur": "tgi_sikasso", "libelle": "du Tribunal de Grande Instance de Sikasso"}, {"valeur": "autre", "libelle": "Autre juridiction (à préciser)"}]}, {"cle": "juridiction_autre", "libelle": "Juridiction (désignation complète, ex. « du Tribunal … »)", "type": "texte", "requis": true, "si": "juridiction_destinataire=autre"}, {"cle": "nature", "libelle": "Nature de l'affaire", "type": "texte", "requis": true, "aide": "Ex. Divorce, Réclamation de droits et dommages-intérêts"}, {"cle": "objet", "libelle": "Objet", "type": "texte", "requis": true, "defaut": "Constitution"}, {"cle": "audience_date", "libelle": "Audience du", "type": "date", "defaut_balise": "audience_prochaine_date"}, {"cle": "client_defendeur", "libelle": "Notre client est défendeur ou intimé (la partie adverse est citée en premier)", "type": "oui_non", "defaut": "non"}, {"cle": "confrere", "libelle": "Constitution aux côtés d'un confrère : nom du cabinet", "type": "texte"}, {"cle": "en_appel", "libelle": "L'affaire est en appel", "type": "oui_non", "defaut": "non"}, {"cle": "appel_acte_numero", "libelle": "Acte d'appel : numéro", "type": "texte", "si": "en_appel=oui"}, {"cle": "appel_acte_date", "libelle": "Acte d'appel : date", "type": "date", "si": "en_appel=oui"}, {"cle": "jugement_numero", "libelle": "Jugement attaqué : numéro", "type": "texte", "si": "en_appel=oui"}, {"cle": "jugement_date", "libelle": "Jugement attaqué : date", "type": "date", "si": "en_appel=oui"}, {"cle": "jugement_juridiction", "libelle": "Jugement attaqué : juridiction", "type": "texte", "si": "en_appel=oui"}, {"cle": "renvoi", "libelle": "Demander le renvoi pour citation régulière", "type": "oui_non", "defaut": "non"}, {"cle": "adresse_etranger", "libelle": "Adresse du client à l'étranger", "type": "texte_long", "requis": true, "si": "renvoi=oui"}]$mod$::jsonb, TRUE, $mod$[{"texte": "Acte uniforme OHADA sur les procédures simplifiées de recouvrement et les voies d'exécution (cité dans la déclaration d'appel de référence)", "verifie_le": null}]$mod$::jsonb, 'a_valider'),
($mod$requete_divorce_consentement_mutuel$mod$, $mod$Requête conjointe de divorce par consentement mutuel$mod$, 'conclusions', $mod$REQUETE CONJOINTE AUX FINS DE DIVORCE PAR CONSENTEMENT MUTUEL

À {{destinataire_titre_libelle}}
du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako.

À la demande de :
{{client_identification}}
ET
{{co_demandeurs_identification}}

Ayant pour Conseil la SCPA JFC AVOCATS, cabinet d'avocats inscrit au Barreau du Mali, sis à {{cabinet_adresse}}, Tél. {{cabinet_telephone}}, plaidant par l'organe de Me {{avocat}}, {{avocat_titre}}, en l'étude duquel domicile est élu pour les besoins de la présente et ses suites éventuelles ;

ONT L'HONNEUR DE VOUS EXPOSER

Qu'ils ont contracté mariage le {{mariage_date}} par devant l'Officier de l'État civil du {{mariage_centre}}, {{mariage_commune}}, sous le régime matrimonial de {{#si regime=autre}}{{regime_autre}}{{#sinon}}{{regime_libelle}}{{/si}} et avec comme option matrimoniale la {{option_libelle}} ;
(Cf. Extrait d'acte de mariage, pièce n° 1).
{{#si enfants}}
De cette union {{#si enfants_nombre=1}}est né un enfant mineur{{#sinon}}sont nés {{enfants_nombre}} enfants mineurs{{/si}} :
{{#chaque enfants}}
• {{prenom}}, né(e) le {{naissance}} à {{lieu}} ;
{{/chaque}}
(Cf. Extraits de naissance des enfants, pièce n° 2).
{{#sinon}}
De leur union n'est issu aucun enfant ;
{{/si}}
Attendu que les époux ne sont plus en mesure de poursuivre une vie conjugale commune pour des raisons qui leur sont personnelles ;
Que, conformément aux dispositions légales relatives au divorce par consentement mutuel, ils ne sont pas tenus d'exposer les raisons de leur séparation, leur accord valant seule cause du divorce ;
Qu'ils ont donc décidé de taire ces raisons en vertu des dispositions de l'article 337 de la loi n° 2011-087 du 30 décembre 2011 portant Code des Personnes et de la Famille qui dispose :
« Les deux époux, lorsqu'ils demandent conjointement le divorce, n'ont pas à en faire connaître la cause ; ils doivent seulement soumettre à l'approbation du juge un projet de convention qui en règle les conséquences » ;
Attendu que les époux, tous deux majeurs, ont librement et sérieusement consenti à leur séparation, comme en témoignent leurs signatures et la constitution d'un avocat ;
Qu'ils confirment leur volonté claire et persistante de rompre le lien conjugal et qu'ils ont établi, à cet effet, une convention de divorce annexée à la présente requête, destinée à régler les conséquences de leur rupture ;
(Cf. Convention de divorce, pièce n° {{#si enfants}}3{{#sinon}}2{{/si}}).
Qu'en tout état de cause les époux sont éligibles aux conditions de fond de la procédure de divorce par consentement mutuel en ce que leur mariage date de plus de 6 mois et qu'ils ne sont pas placés sous le régime de protection des incapables.
En conséquence, au vu des dispositions des articles 338 à 347 ainsi que de l'article 367 du Code des personnes et de la famille du Mali, les époux sollicitent respectueusement :
{{#si convocation}}
• De les convoquer pour constater la recevabilité de la requête ;
{{#sinon}}
• De constater la recevabilité de la requête ;
{{/si}}
• De constater la réalité de leur consentement libre et éclairé ;
• De prononcer leur divorce par consentement mutuel ;
• D'homologuer la convention de divorce annexée à la présente requête, réglant leurs rapports et les conséquences de leur séparation.
{{#si par_ces_motifs}}

PAR CES MOTIFS

EN LA FORME :
• Déclarer recevable leur requête conjointe de divorce.

AU FOND :
• Déclarer la requête bien fondée, y faisant droit ;
• Prononcer en dernier ressort le divorce entre les époux ;
• Homologuer la convention réglant les effets et conséquences du divorce.
{{/si}}

Bamako, le {{date}}

P/Les époux
Le Conseil
{{avocat_identification}}
$mod$, $mod$Requêtes conjointes$mod$, $mod$famille$mod$, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}]}, {"cle": "commune", "libelle": "Tribunal de Grande Instance de la Commune", "type": "choix", "requis": true, "options": [{"valeur": "I", "libelle": "I"}, {"valeur": "II", "libelle": "II"}, {"valeur": "III", "libelle": "III"}, {"valeur": "IV", "libelle": "IV"}, {"valeur": "V", "libelle": "V"}, {"valeur": "VI", "libelle": "VI"}]}, {"cle": "mariage_date", "libelle": "Date du mariage", "type": "date", "requis": true}, {"cle": "mariage_centre", "libelle": "Centre d'état civil (ex. Centre secondaire de …)", "type": "texte", "requis": true}, {"cle": "mariage_commune", "libelle": "Commune du mariage (ex. Commune V du District de Bamako)", "type": "texte", "requis": true}, {"cle": "option", "libelle": "Option matrimoniale", "type": "choix", "requis": true, "defaut": "monogamie", "options": [{"valeur": "monogamie", "libelle": "monogamie"}, {"valeur": "polygamie", "libelle": "polygamie"}]}, {"cle": "regime", "libelle": "Régime matrimonial", "type": "choix", "requis": true, "options": [{"valeur": "separation", "libelle": "la séparation de biens"}, {"valeur": "communaute", "libelle": "la communauté de biens"}, {"valeur": "autre", "libelle": "Autre régime (à préciser)"}]}, {"cle": "regime_autre", "libelle": "Régime matrimonial (désignation)", "type": "texte", "requis": true, "si": "regime=autre"}, {"cle": "enfants", "libelle": "Enfants mineurs issus du mariage", "type": "liste", "sous_champs": [{"cle": "prenom", "libelle": "Prénoms", "type": "texte"}, {"cle": "naissance", "libelle": "Date de naissance", "type": "date"}, {"cle": "lieu", "libelle": "Lieu de naissance", "type": "texte"}]}, {"cle": "convocation", "libelle": "Demander la convocation des époux", "type": "oui_non", "defaut": "non"}, {"cle": "par_ces_motifs", "libelle": "Ajouter le dispositif « Par ces motifs »", "type": "oui_non", "defaut": "oui"}]$mod$::jsonb, FALSE, $mod$[{"texte": "Loi n° 2011-087 du 30 décembre 2011 portant Code des personnes et de la famille, art. 337, 338 à 347, 367", "verifie_le": null}]$mod$::jsonb, 'a_valider'),
($mod$requete_injonction_de_payer$mod$, $mod$Requête en injonction de payer$mod$, 'conclusions', $mod$REQUETE AUX FINS D'INJONCTION DE PAYER
(Article 5 et suivants de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution)

À {{destinataire_titre_libelle}} {{#si juridiction=autre}}{{juridiction_autre}}{{#sinon}}{{juridiction_libelle}}{{/si}}.

{{clients_identification}}

{{#si clients_nombre!=1}}Tous ayant{{#sinon}}Ayant{{/si}} pour Conseil la SCPA JFC AVOCATS, plaidant par {{avocats_dossier}}, Avocats inscrits au Barreau du Mali, sis à {{cabinet_adresse}}, Tél. {{cabinet_telephone}}, en l'étude desquels domicile est élu pour les besoins de la présente et de ses suites éventuelles ;

ONT L'HONNEUR DE VOUS EXPOSER CE QUI SUIT :

{{#chaque faits}}
{{texte}}
{{#si pieces_texte}}
{{pieces_texte}}
{{/si}}

{{/chaque}}
{{#si mise_en_demeure}}
Préalablement à toute action contentieuse, les requérants ont mis en demeure les débiteurs de payer, par l'intermédiaire de leur Conseil, selon courrier du {{mise_en_demeure_date}} ;

{{/si}}
C'est pourquoi, conformément aux dispositions des articles 5 et suivants de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution, il vous est demandé d'enjoindre à :
{{parties_adverses_identification}}
le paiement de la somme de {{montant_phrase}} en principal, outre les frais, au bénéfice de :
{{clients_identification}}

SOUS TOUTES RESERVES

Bamako, le {{date}}
Le Conseil
SCPA JFC AVOCATS MALI
{{#si projet_ordonnance}}

ORDONNANCE N° ______________ :

Nous, {{#si president_nom}}{{president_nom}}{{#sinon}}[à compléter]{{/si}}, Président {{#si juridiction=autre}}{{juridiction_autre}}{{#sinon}}{{juridiction_libelle}}{{/si}}.
Vu la requête qui précède, les arguments y développés, les pièces à l'appui et les dispositions de la loi, notamment les articles 5 et suivants de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution,
Enjoignons à :
{{parties_adverses_identification}}
de payer à :
{{clients_identification}}
la somme de {{montant_phrase}} en principal, outre les frais.
Désignons Maître __________________________________, Huissier-Commissaire de Justice à Bamako pour formalisation.
DONNÉE EN NOTRE CABINET, Bamako, le ______________
Le Président du Tribunal
{{/si}}
{{#si pieces_nombre!=0}}

{{bordereau_pieces}}
{{/si}}
$mod$, $mod$Requêtes unilatérales au président$mod$, $mod$recouvrement$mod$, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}]}, {"cle": "juridiction", "libelle": "Juridiction", "type": "choix", "requis": true, "defaut": "tc_bamako", "options": [{"valeur": "tc_bamako", "libelle": "du Tribunal de Commerce de Bamako"}, {"valeur": "autre", "libelle": "Autre juridiction (à préciser)"}]}, {"cle": "juridiction_autre", "libelle": "Juridiction (désignation complète, ex. « du Tribunal … »)", "type": "texte", "requis": true, "si": "juridiction=autre"}, {"cle": "montant", "libelle": "Somme réclamée en principal", "type": "montant", "requis": true}, {"cle": "faits", "libelle": "Exposé des faits (un paragraphe par ligne, avec ses pièces)", "type": "liste", "requis": true, "sous_champs": [{"cle": "texte", "libelle": "Paragraphe", "type": "texte"}, {"cle": "pieces", "libelle": "Pièces citées (une par ligne)", "type": "pieces"}]}, {"cle": "mise_en_demeure", "libelle": "Une mise en demeure préalable a été adressée", "type": "oui_non", "defaut": "non"}, {"cle": "mise_en_demeure_date", "libelle": "Date de la mise en demeure", "type": "date", "requis": true, "si": "mise_en_demeure=oui"}, {"cle": "projet_ordonnance", "libelle": "Joindre le projet d'ordonnance", "type": "oui_non", "defaut": "oui"}, {"cle": "president_nom", "libelle": "Nom du Président (projet d'ordonnance)", "type": "texte"}]$mod$::jsonb, FALSE, $mod$[{"texte": "Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution, art. 5 et suivants", "verifie_le": null}]$mod$::jsonb, 'a_valider')
ON CONFLICT (code) DO NOTHING;

-- Convention de divorce par consentement mutuel (28/10/2026), créée « à valider » : à relire et valider par un avocat.
INSERT INTO modeles_actes (code, nom, categorie, corps, famille, matiere, champs, courrier_depart, textes_cites, statut_validation) VALUES
($mod$convention_divorce_consentement_mutuel$mod$, $mod$Convention de divorce par consentement mutuel$mod$, 'contrat', $mod$CONVENTION DE DIVORCE PAR CONSENTEMENT MUTUEL

ENTRE :
• {{#si client_est=epoux}}{{client_identification}}{{#sinon}}{{co_demandeurs_identification}}{{/si}}
Ci-après dénommé « l'époux », d'une part ;
ET
• {{#si client_est=epoux}}{{co_demandeurs_identification}}{{#sinon}}{{client_identification}}{{/si}}
Ci-après dénommée « l'épouse », d'autre part ;

EXPOSÉ PRÉLIMINAIRE

Les époux ont contracté mariage le {{mariage_date}} par devant l'Officier de l'État civil du {{mariage_centre}}, {{mariage_commune}}, sous le régime matrimonial de {{#si regime=autre}}{{regime_autre}}{{#sinon}}{{regime_libelle}}{{/si}} et avec comme option matrimoniale la {{option_libelle}} (cf. pièce jointe) ;
{{#si enfants}}
De cette union {{#si enfants_nombre=1}}est issu un enfant mineur{{#sinon}}sont issus {{enfants_nombre}} enfants mineurs{{/si}} :
{{#chaque enfants}}
• {{prenom}}, né(e) le {{naissance}} à {{lieu}} ;
{{/chaque}}
{{#sinon}}
De cette union n'est issu aucun enfant ;
{{/si}}
Que pour des raisons qui leur sont personnelles et en raison d'une volonté librement manifestée, éclairée et exempte de vice, conformément aux dispositions de l'article 337 et suivants de la loi n° 2011-087 du 30 décembre 2011 portant Code des Personnes et de la Famille, ils souhaitent voir mettre fin au lien conjugal qui les unit ;
En conséquence, ils entendent par le présent acte convenir des mesures qui suivent, lesquelles seront soumises à l'examen et à l'approbation du juge.

Article 1er : SUR LE PRINCIPE DU DIVORCE
Les époux décident, de commun accord, de dissoudre leur mariage par la voie de la procédure de divorce par consentement mutuel.
Les parties conviennent de n'invoquer aucun grief l'un à l'égard de l'autre au cours de cette procédure qui soit de nature à mettre en cause les mœurs, la moralité ou la dignité de l'un ou l'autre des époux.

Article 2 : SUR LE NOM DE L'ÉPOUSE
Conformément à l'article 367 du Code des Personnes et de la Famille, à la suite du divorce, l'épouse précédemment mariée reprendra l'usage de son nom de jeune fille.

Article 3 : SUR LA SÉPARATION DES ÉPOUX
{{#si residence=attribuee}}
La résidence conjugale située à {{residence_adresse}} est attribuée à {{residence_attribuee_libelle}}, l'autre époux s'engageant à la quitter.
{{#sinon}}
Les époux ayant, au moment des présentes, chacun une nouvelle résidence, conviennent qu'il n'y a pas lieu de déterminer l'attribution d'une résidence commune à l'un ou à l'autre.
{{/si}}

Article 4 : VÊTEMENTS ET EFFETS PERSONNELS
Les époux déclarent qu'ils ont d'ores et déjà repris possession de leurs vêtements et effets personnels.

Article 5 : SUR LA GARDE DES ENFANTS
{{#si enfants}}
Les époux s'accordent sur les modalités de garde de leurs enfants suivantes :
{{#chaque enfants}}
• La garde de l'enfant {{prenom}} sera confiée à {{garde_a_libelle}}{{#si garde_jusqua}} jusqu'à {{garde_jusqua}}{{/si}} ;
{{/chaque}}
{{#si garde_retour!=aucun}}
À l'échéance des périodes indiquées ci-dessus, la garde des enfants reviendra à {{garde_retour_libelle}}, au domicile duquel ils résideront désormais.
{{/si}}
{{#si engagement_documents}}
Aux fins d'assurer le retour des enfants dans de bonnes conditions, le parent qui en a la garde s'engage à fournir, produire et/ou signer tout document administratif requis (notamment les autorisations de voyage) pour le voyage et la réinstallation des enfants chez l'autre parent.
{{/si}}
Les parents conviennent qu'au cours de la période pendant laquelle l'un dispose de la garde d'un enfant, l'autre parent bénéficie de droits de visite dont le rythme, la période, les conditions et modalités, ainsi que la durée sont arrêtés de commun accord, avec la plus grande flexibilité et sans que ces accords soient figés dans le temps.
En outre, les parents s'entendent par avance sur les modalités d'organisation des vacances scolaires de leurs enfants. Le parent qui envisage de voyager en compagnie de l'un ou de plusieurs des enfants doit impérativement en informer l'autre à l'avance et requérir son autorisation le cas échéant.
Enfin, les parents s'engagent à se comporter en adultes responsables concernant l'éducation de leurs enfants. Ils s'engagent notamment à privilégier le dialogue.
{{#sinon}}
Sans objet : aucun enfant mineur n'est issu du mariage.
{{/si}}

Article 6 : SUR LA PENSION ALIMENTAIRE ET AUTRES CHARGES DES ENFANTS
{{#si enfants}}
{{#si frais_scolarite}}
Au titre des charges des enfants, {{debiteur_pension_libelle}} s'engage à prendre en charge l'intégralité de leurs frais de scolarité.
{{/si}}
{{#si frais_sante}}
S'agissant des frais de santé : {{frais_sante}}
{{/si}}
{{#si frais_transport}}
Les frais de transport des enfants entre leur lieu de résidence et l'école sont pris en charge par {{debiteur_pension_libelle}} ; ils sont fixés à {{frais_transport_chiffres}} par mois.
{{/si}}
Les frais indiqués ci-dessus seront acquittés au bénéfice des enfants par {{debiteur_pension_libelle}}, sous réserve de la présentation des justificatifs de chaque dépense par l'autre parent.
En outre, {{debiteur_pension_libelle}} s'engage à verser à {{#si debiteur_pension=epoux}}l'épouse{{#sinon}}l'époux{{/si}} :
• Au titre de la pension alimentaire principale : la somme de {{pension_principale_chiffres}} par mois et par enfant, soit une somme totale de {{pension_principale_totale_chiffres}} par mois ;
{{#si pension_complementaire}}
• Au titre de la pension alimentaire complémentaire : la somme de {{pension_complementaire_chiffres}} par mois et par enfant, soit une somme totale de {{pension_complementaire_totale_chiffres}} par mois.
{{/si}}
Il est ainsi mis à la charge de {{debiteur_pension_libelle}} le paiement de la somme totale de {{pension_totale_phrase}} par mois au titre de la pension alimentaire.
{{#sinon}}
Sans objet : aucun enfant mineur n'est issu du mariage.
{{/si}}

Article 7 : RÉVISION ÉVENTUELLE DE LA PENSION ALIMENTAIRE
{{#si enfants}}
Il est expressément convenu entre les époux que, dans l'hypothèse où des événements nouveaux et imprévus interviendraient dans la situation professionnelle de {{debiteur_pension_libelle}} et auraient pour conséquence de baisser ses revenus, il sera procédé, au moyen d'un avenant, à la révision du montant de la pension alimentaire.
Les termes et modalités de cette révision seront discutés par les époux, toujours dans le sens de la sauvegarde de l'intérêt des enfants.
{{#sinon}}
Sans objet : aucun enfant mineur n'est issu du mariage.
{{/si}}

Article 8 : SUR LA LIQUIDATION DES DROITS MATRIMONIAUX
{{#si regime=separation}}
Les époux étant mariés sous le régime de la séparation de biens et n'ayant acquis aucun bien en commun, ils reconnaissent le droit de propriété de chacun sur les biens acquis à titre personnel avant et pendant le mariage.
{{#sinon}}
{{liquidation_texte}}
{{/si}}

Article 9 : SUR LES CONDITIONS SPÉCIFIQUES
{{#si conditions}}
Les époux ont constaté la nécessité de s'entendre sur un certain nombre de modalités pratiques. En conséquence, ils conviennent, à titre de conditions particulières, de ce qui suit :
{{#chaque conditions}}
• {{titre}}
{{texte}}
{{/chaque}}
{{#sinon}}
Les époux déclarent n'avoir convenu d'aucune condition particulière.
{{/si}}

Article 10 : SUR LA DATE D'EFFET DU DIVORCE
La date du divorce sera fixée au prononcé du jugement qui sera rendu par la juridiction désignée par requête conjointe aux fins de dissolution du mariage contracté par les époux.

Article 11 : SUR LES EFFETS DE LA CONVENTION
La présente convention vaut transaction entre les parties, qui reconnaissent avoir pris connaissance des dispositions de l'article 77 du Régime Général des Obligations en vigueur en République du Mali, qui dispose :
« Les conventions légalement formées tiennent lieu de loi à ceux qui les ont faites ».
En conséquence, la présente convention constitue entre les parties une transaction. Elle aura, dès son homologation, autorité de chose jugée.
En contrepartie de la bonne exécution de ce qui précède, les époux déclarent :
• Ne plus avoir aucun grief l'un envers l'autre ;
• Renoncer à toute instance, action ou poursuite présente ou à venir, à l'exception de la seule procédure de divorce entre eux, les présentes valant transaction.

Faite et passée à Bamako, le {{date}}.
(Précédée de la mention « lu et approuvé »)

L'époux : {{#si client_est=epoux}}{{client}}{{#sinon}}{{co_demandeur_nom}}{{/si}}
L'épouse : {{#si client_est=epoux}}{{co_demandeur_nom}}{{#sinon}}{{client}}{{/si}}
$mod$, $mod$Conventions et contrats$mod$, $mod$famille$mod$, $mod$[{"cle": "client_est", "libelle": "Notre client est", "type": "choix", "requis": true, "options": [{"valeur": "epoux", "libelle": "l'époux"}, {"valeur": "epouse", "libelle": "l'épouse"}], "aide": "Détermine l'ordre des parties et les mentions « l'époux » / « l'épouse »."}, {"cle": "mariage_date", "libelle": "Date du mariage", "type": "date", "requis": true}, {"cle": "mariage_centre", "libelle": "Centre d'état civil (ex. Centre secondaire de …)", "type": "texte", "requis": true}, {"cle": "mariage_commune", "libelle": "Commune du mariage (ex. Commune V du District de Bamako)", "type": "texte", "requis": true}, {"cle": "option", "libelle": "Option matrimoniale", "type": "choix", "requis": true, "defaut": "monogamie", "options": [{"valeur": "monogamie", "libelle": "monogamie"}, {"valeur": "polygamie", "libelle": "polygamie"}]}, {"cle": "regime", "libelle": "Régime matrimonial", "type": "choix", "requis": true, "options": [{"valeur": "separation", "libelle": "la séparation de biens"}, {"valeur": "communaute", "libelle": "la communauté de biens"}, {"valeur": "autre", "libelle": "Autre régime (à préciser)"}]}, {"cle": "regime_autre", "libelle": "Régime matrimonial (désignation)", "type": "texte", "requis": true, "si": "regime=autre"}, {"cle": "enfants", "libelle": "Enfants mineurs issus du mariage", "type": "liste", "sous_champs": [{"cle": "prenom", "libelle": "Prénoms", "type": "texte"}, {"cle": "naissance", "libelle": "Date de naissance", "type": "date"}, {"cle": "lieu", "libelle": "Lieu de naissance", "type": "texte"}, {"cle": "garde_a", "libelle": "Garde confiée à", "type": "choix", "options": [{"valeur": "epouse", "libelle": "l'épouse"}, {"valeur": "epoux", "libelle": "l'époux"}]}, {"cle": "garde_jusqua", "libelle": "Jusqu'à (ex. ses 10 ans, la rentrée 2028-2029)", "type": "texte"}]}, {"cle": "residence", "libelle": "Résidence conjugale", "type": "choix", "requis": true, "defaut": "separes", "options": [{"valeur": "separes", "libelle": "Chaque époux a une nouvelle résidence"}, {"valeur": "attribuee", "libelle": "La résidence conjugale est attribuée à l'un des époux"}]}, {"cle": "residence_adresse", "libelle": "Adresse de la résidence conjugale", "type": "texte", "requis": true, "si": "residence=attribuee"}, {"cle": "residence_attribuee", "libelle": "Résidence attribuée à", "type": "choix", "requis": true, "si": "residence=attribuee", "options": [{"valeur": "epoux", "libelle": "l'époux"}, {"valeur": "epouse", "libelle": "l'épouse"}]}, {"cle": "garde_retour", "libelle": "À l'échéance des périodes de garde, les enfants reviennent à", "type": "choix", "si": "enfants_nombre!=0", "defaut": "aucun", "options": [{"valeur": "aucun", "libelle": "Aucun changement prévu"}, {"valeur": "epoux", "libelle": "l'époux"}, {"valeur": "epouse", "libelle": "l'épouse"}]}, {"cle": "engagement_documents", "libelle": "Prévoir l'engagement de fournir les documents administratifs pour le voyage et la réinstallation des enfants", "type": "oui_non", "si": "enfants_nombre!=0", "defaut": "non"}, {"cle": "debiteur_pension", "libelle": "Époux qui supporte les frais et la pension", "type": "choix", "requis": true, "si": "enfants_nombre!=0", "options": [{"valeur": "epoux", "libelle": "l'époux"}, {"valeur": "epouse", "libelle": "l'épouse"}]}, {"cle": "frais_scolarite", "libelle": "Frais de scolarité intégralement pris en charge", "type": "oui_non", "si": "enfants_nombre!=0", "defaut": "oui"}, {"cle": "frais_sante", "libelle": "Frais de santé (rédaction libre, ex. couverts par l'assurance médicale du père)", "type": "texte_long", "si": "enfants_nombre!=0"}, {"cle": "frais_transport", "libelle": "Frais de transport scolaire, par mois (facultatif)", "type": "montant", "devise_fixe": "XOF", "si": "enfants_nombre!=0"}, {"cle": "pension_principale", "libelle": "Pension alimentaire principale, par mois et par enfant", "type": "montant", "devise_fixe": "XOF", "requis": true, "si": "enfants_nombre!=0"}, {"cle": "pension_complementaire", "libelle": "Pension alimentaire complémentaire, par mois et par enfant (facultatif)", "type": "montant", "devise_fixe": "XOF", "si": "enfants_nombre!=0"}, {"cle": "pension_principale_totale", "libelle": "Total pension principale", "type": "calcul", "formule": "enfants_nombre*pension_principale", "si": "enfants_nombre!=0"}, {"cle": "pension_complementaire_totale", "libelle": "Total pension complémentaire", "type": "calcul", "formule": "enfants_nombre*pension_complementaire", "si": "enfants_nombre!=0"}, {"cle": "pension_totale", "libelle": "Total pension", "type": "calcul", "formule": "enfants_nombre*(pension_principale+pension_complementaire)", "si": "enfants_nombre!=0"}, {"cle": "liquidation_texte", "libelle": "Liquidation des droits matrimoniaux (rédaction libre)", "type": "texte_long", "requis": true, "si": "regime!=separation"}, {"cle": "conditions", "libelle": "Conditions particulières (une par élément)", "type": "liste", "sous_champs": [{"cle": "titre", "libelle": "Intitulé", "type": "texte"}, {"cle": "texte", "libelle": "Texte", "type": "texte"}]}]$mod$::jsonb, FALSE, $mod$[{"texte": "Loi n° 2011-087 du 30 décembre 2011 portant Code des personnes et de la famille, art. 337 et suivants, art. 367", "verifie_le": null}, {"texte": "Régime général des obligations (Mali), art. 77", "verifie_le": null}]$mod$::jsonb, 'a_valider')
ON CONFLICT (code) DO NOTHING;

-- =====================================================================
--  ATELIER D'ACTES : MÉMOIRE DES RÉPONSES PAR DOSSIER (28/10/2026)
--  Les champs d'un modèle marqués « memoriser » (mariage, régime, enfants…) sont conservés après
--  chaque génération réussie et proposés, modifiables, dans les actes suivants du même dossier :
--  la même information ne se ressaisit pas d'un acte à l'autre. Une ligne par (dossier, clé).
-- =====================================================================
CREATE TABLE IF NOT EXISTS actes_reponses (
    dossier_id  UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    cle         VARCHAR(41) NOT NULL,
    valeur      JSONB NOT NULL,
    modifie_par UUID REFERENCES utilisateurs(id),
    modifie_le  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (dossier_id, cle)
);

-- Marque « memoriser » sur les champs communs aux deux modèles de divorce (déjà en base : on ajoute
-- seulement le drapeau, sans toucher au reste du questionnaire ni au statut de validation).
UPDATE modeles_actes SET champs = (
  SELECT jsonb_agg(CASE WHEN c->>'cle' IN ('mariage_date','mariage_centre','mariage_commune','option','regime','regime_autre','enfants')
                        THEN c || '{"memoriser": true}'::jsonb ELSE c END ORDER BY ord)
  FROM jsonb_array_elements(champs) WITH ORDINALITY AS t(c, ord))
WHERE code IN ('requete_divorce_consentement_mutuel','convention_divorce_consentement_mutuel') AND jsonb_array_length(champs) > 0;
-- ============ FIN MÉMOIRE DES RÉPONSES ============

-- Ancienne « Lettre de constitution d'avocat » (squelette de 2026) supplantée par `lettre_constitution_juridiction`
-- (28/10/2026) : désactivée, jamais supprimée (historique). Idempotent.
UPDATE modeles_actes SET actif = FALSE, modifie_le = now() WHERE code = 'lettre_constitution' AND actif;

-- =====================================================================
--  ÉTAT DES CHARGES : colonne « periodicite » trop courte (28/10/2026)
--  VARCHAR(12) refusait « trimestrielle » (13 caractères) : impossible d'ajouter au catalogue une charge
--  habituelle trimestrielle (« value too long for type character varying(12) »). Élargie à 20 ; la
--  contrainte CHECK est conservée. Idempotent (sans effet si déjà élargie).
-- =====================================================================
ALTER TABLE charges_modeles ALTER COLUMN periodicite TYPE VARCHAR(20);
-- ============ FIN ÉTAT DES CHARGES : PERIODICITE ============

-- ============================================================
-- ÉTAT DES CHARGES : PRÉCISION DE LA CATÉGORIE « AUTRE » (28/10/2026)
-- Nature de la charge, obligatoire quand la catégorie est « Autre » (contrôlé par l'API).
-- ============================================================
ALTER TABLE charges_modeles ADD COLUMN IF NOT EXISTS precision_autre VARCHAR(120);
ALTER TABLE etats_charges_lignes ADD COLUMN IF NOT EXISTS precision_autre VARCHAR(120);

-- ============================================================
-- ÉTAT DES CHARGES : catégories étoffées, justificatifs, dossier, bénéficiaire (28/10/2026)
-- (a) valeurs d'ENUM : à importer SEPARÉMENT en production (ALTER TYPE ADD VALUE) ;
-- (b) le reste est indépendant des nouvelles valeurs.
-- ============================================================
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'telephonie_fixe';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'credit_telephonique';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'transport';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'papeterie';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'petit_materiel';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'impressions';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'encres';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'maintenance_informatique';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'reparation';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'abonnements';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'assurance';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_bancaires';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_expedition';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_consignation';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_grosse';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'extrait_plumitif';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_diligences';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_huissier';

ALTER TABLE etats_charges_lignes ADD COLUMN IF NOT EXISTS nature VARCHAR(10) NOT NULL DEFAULT 'cabinet';
ALTER TABLE etats_charges_lignes ADD COLUMN IF NOT EXISTS dossier_id UUID REFERENCES dossiers(id) ON DELETE SET NULL;
ALTER TABLE etats_charges_lignes ADD COLUMN IF NOT EXISTS refacturable_client BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE etats_charges_lignes ADD COLUMN IF NOT EXISTS beneficiaire VARCHAR(160);
ALTER TABLE charges_modeles ADD COLUMN IF NOT EXISTS beneficiaire VARCHAR(160);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS beneficiaire VARCHAR(160);
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS seuil_justificatif_decaissement NUMERIC(14,0) NOT NULL DEFAULT 0;

-- Pièces justificatives d'une ligne de l'état (avant et après soumission) ; à l'approbation elles sont
-- recopiées (fichier compris) dans depense_pieces.
CREATE TABLE IF NOT EXISTS etats_charges_pieces (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ligne_id       UUID NOT NULL REFERENCES etats_charges_lignes(id) ON DELETE CASCADE,
    type           VARCHAR(20) NOT NULL CHECK (type IN ('devis','facture','preuve_paiement','autre')),
    nom            VARCHAR(240) NOT NULL,
    type_mime      VARCHAR(120),
    taille_octets  BIGINT,
    chemin_storage TEXT NOT NULL,
    ajoute_par     UUID REFERENCES utilisateurs(id),
    ajoute_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_etats_charges_pieces_ligne ON etats_charges_pieces(ligne_id);

-- Arriéré déclaré sur une charge habituelle (usage unique, remis à zéro dès qu'il est repris dans un état) — 29/10/2026.
ALTER TABLE charges_modeles ADD COLUMN IF NOT EXISTS arriere_mois SMALLINT NOT NULL DEFAULT 0;

-- ============================================================
-- E-MAILS DES DEMANDES DE CONGÉ (29/10/2026)
-- « Être averti par e-mail des demandes de congé » : associés et administration générale par défaut
-- (l'administration générale reçoit pour information, sans droit de décision). Réglable dans la Matrice.
-- ============================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'cabinet.conge.notifier', r IN ('associe','admin_general')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO NOTHING;

-- Décaissement des dépenses validées (29/10/2026) : l'administration générale exécute les paiements (numéro et date de chèque,
-- référence de virement…) ; les associés décident, le comptable enregistre et supplée, l'administrateur informatique n'y a pas accès.
-- À cocher aussi dans la Matrice de production (Accès & permissions › Décaisser une dépense) ; ce bloc en est le report.
INSERT INTO permissions_role (role, action_code, autorise) VALUES ('admin_general', 'depenses.decaisser', TRUE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = TRUE;

-- ============================================================
-- RÉSERVATION DE NUMÉRO DE COURRIER DÉPART (04/11/2026)
-- La lettre est rédigée sur Word AVANT d'être enregistrée : on réserve d'abord la référence (DEP-…),
-- on la reporte sur la lettre, puis on joint la lettre signée. Un numéro non utilisé s'ANNULE (jamais
-- de trou silencieux) : la référence reste visible au registre avec son motif.
-- ============================================================
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS numero_reserve BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS annule_le TIMESTAMPTZ;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS annule_par UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS annule_motif TEXT;

-- ============================================================
-- GÉNÉRATEUR DE COURRIERS — LOT 1 (05/11/2026) : socle
-- Réglages du cabinet (papier à en-tête, logo, cachet), signature et qualité des signataires,
-- permission « courriers.signer ». Les fichiers (cachet, signatures) sont stockés dans le bucket privé :
-- seul le serveur les lit, aucune route ne les renvoie. Mesures par défaut : feuille vierge du 04/11/2026.
-- ============================================================
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS qualite_signature VARCHAR(160);       -- ex. « Avocat aux Barreaux du Mali & de Paris »
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS signature_chemin  VARCHAR(300);       -- signature scannée (PNG transparent), privée
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS signature_maj_le  TIMESTAMPTZ;
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS apposition_defaut JSONB;              -- derniers réglages de taille/position retenus

ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_logo_defaut VARCHAR(10) NOT NULL DEFAULT 'mali'
  CHECK (courrier_logo_defaut IN ('mali','std'));
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_decor BOOLEAN NOT NULL DEFAULT TRUE;           -- décor pâle (sortie B)
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_texte_x_page1_cm NUMERIC(4,2) NOT NULL DEFAULT 6.20;   -- texte de la page 1 (à droite du filet, 5,86 cm)
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_colonne_droite_cm NUMERIC(4,2) NOT NULL DEFAULT 10.30; -- date, destinataire, signature
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_page1_haut_cm NUMERIC(4,2) NOT NULL DEFAULT 3.50;      -- première ligne (logo jusqu'à 3,0 cm)
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_page1_bas_cm NUMERIC(4,2) NOT NULL DEFAULT 27.10;      -- dernière ligne (barre dès 28,94 cm)
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_cachet_largeur_cm NUMERIC(4,2) NOT NULL DEFAULT 5.40; -- largeur du cachet à 100 %
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_cachet_chemin VARCHAR(300);
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS courrier_cachet_maj_le TIMESTAMPTZ;

-- Signer un courrier (apposer cachet + signature) : associés seulement par défaut.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'courriers.signer', r IN ('associe','associe_fondateur')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO NOTHING;

-- GÉNÉRATEUR DE COURRIERS — LOT 2 (05/11/2026) : nom sous la signature (ex. « Mamadou I. KONATE » ; à défaut « Prénom NOM »)
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS nom_signature VARCHAR(160);

-- ============================================================
-- GÉNÉRATEUR DE COURRIERS — LOT 3 (05/11/2026) : rédaction, versions
-- Un courrier rédigé dans JURIA porte son contenu (valeurs saisies), ses options, son état de rédaction
-- (brouillon / à signer / signée) et son signataire ; chaque génération (Word + PDF) est une VERSION conservée.
-- Les fichiers des versions sont stockés de façon privée ; la pièce définitive (signée) est rattachée au
-- registre ou à la GED au lot 5.
-- ============================================================
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS gabarit_code VARCHAR(40);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS contenu JSONB;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS options_redaction JSONB;      -- { sortie, logo, decor, bloc_signature }
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS etat_redaction VARCHAR(12) CHECK (etat_redaction IN ('brouillon','a_signer','signee'));
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS signataire_id UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS signee_le TIMESTAMPTZ;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS signee_par UUID REFERENCES utilisateurs(id);
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS apposition JSONB;             -- tailles/position retenues à la signature (lot 5)

CREATE TABLE IF NOT EXISTS courrier_versions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    courrier_id   UUID NOT NULL REFERENCES courriers(id) ON DELETE CASCADE,
    numero        INTEGER NOT NULL,
    contenu       JSONB NOT NULL,
    options       JSONB,
    signataire_id UUID REFERENCES utilisateurs(id),
    pages         INTEGER NOT NULL,
    pdf_chemin    VARCHAR(300) NOT NULL,
    docx_chemin   VARCHAR(300) NOT NULL,
    cree_par      UUID REFERENCES utilisateurs(id),
    cree_le       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (courrier_id, numero)
);
CREATE INDEX IF NOT EXISTS idx_courrier_versions_courrier ON courrier_versions(courrier_id);

-- GÉNÉRATEUR DE COURRIERS — LOT 5 (05/11/2026) : signature (cachet + signature apposés sur le PDF, PDF figé)
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS pdf_signe_chemin VARCHAR(300);   -- PDF signé, privé ; la pièce est aussi rattachée à la GED du dossier ou au courrier


-- ============================================================
-- PARCOURS « ACTE REÇU AVEC AUDIENCE » — LOT 1 (06/11/2026)
-- Dépôt d'un acte reçu du client (assignation transmise par e-mail) : courrier arrivée sans dossier + pièce + avocat désigné.
-- Les lots suivants ouvrent le dossier et programment l'audience (permission distincte, associés par défaut).
-- ============================================================
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS acte_audience BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS date_signification DATE;        -- date de signification de l'acte au client (point de départ des délais)
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS audience_indiquee DATE;         -- date d'audience lue sur l'acte (indication, pas encore au rôle)
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS audience_juridiction VARCHAR(160);
CREATE INDEX IF NOT EXISTS idx_courriers_acte_audience ON courriers(audience_indiquee) WHERE acte_audience;

-- Qui peut déposer l'acte (étape 1) : associés, avocats, juriste, assistante. Of Counsel, stagiaire, archiviste et les autres : non (réglable dans la Matrice).
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'courriers.acte_audience.deposer',
       r IN ('associe','associe_fondateur','collaborateur','avocat_stagiaire','juriste','assistante')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO NOTHING;


-- ============================================================
-- PARCOURS « ACTE REÇU AVEC AUDIENCE » — LOT 2 (06/11/2026)
-- Rattachement de l'acte au dossier + inscription de l'audience au rôle. Un dossier n'existe qu'après le contrôle de
-- conflits : l'audience est donc programmée une fois le dossier ouvert (ou retrouvé) ; d'ici là la tuile du Tableau
-- de bord garde l'acte en rouge. Permission distincte : associés par défaut, accordable aux autres dans la Matrice.
-- ============================================================
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS audience_programmee_le TIMESTAMPTZ;
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS audience_id UUID REFERENCES audiences(id) ON DELETE SET NULL;

INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'courriers.acte_audience.programmer', r IN ('associe','associe_fondateur')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO NOTHING;


-- ============================================================
-- PARCOURS « ACTE REÇU AVEC AUDIENCE » — LOT 3 (06/11/2026)
-- Heure d'audience indiquée au dépôt ; correction, remplacement du fichier et annulation d'un acte déposé (colonnes
-- annule_* existantes) ; avertissement de doublon ; mémorisation par client (lecture seule) ; tâche confiée à la programmation.
-- ============================================================
ALTER TABLE courriers ADD COLUMN IF NOT EXISTS audience_heure VARCHAR(5);   -- HH:MM lue sur l'acte

-- ============================================================
-- FACTURES ÉMISES AVANT JURIA (07/11/2026) : « N° d'origine » facultatif
-- (ancien numéro, pour garder le lien avec le papier). Le numéro JURIA reste automatique ; la date d'émission
-- est désormais indiquée/corrigible (jamais dans le futur) et l'année du numéro suit cette date.
-- ============================================================
ALTER TABLE factures ADD COLUMN IF NOT EXISTS numero_origine VARCHAR(60);

-- ============================================================
-- CENTRE DE NOTIFICATIONS — LOT 1 (07/11/2026)
-- Cloche + toast dans l'application. Une ligne par destinataire ; le TEXTE n'est pas stocké : il est composé à
-- l'affichage à partir de (type, charge, nombre) — aucun montant ni nom de client. `cle_regroupement` : tant qu'une
-- notification du même destinataire et de la même clé n'est pas lue, un nouvel événement l'incrémente (« 5 dossiers
-- créés aujourd'hui ») au lieu d'en créer une autre. `a_traiter` reste vrai tant que l'action n'est pas accomplie.
-- `repli_envoye_le` : e-mail de repli (job planifié, créé EN PAUSE ; interrupteur général
-- parametres_cabinet.notifications_email_actif, FALSE par défaut : aucun e-mail de notification ne part tant qu'il n'est pas activé).
-- ============================================================
CREATE TABLE IF NOT EXISTS notifications (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  destinataire_id  UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  type             VARCHAR(60) NOT NULL,
  niveau           VARCHAR(12) NOT NULL DEFAULT 'information' CHECK (niveau IN ('information','action','critique')),
  charge           JSONB NOT NULL DEFAULT '{}'::jsonb,
  lien             VARCHAR(300),
  cle_regroupement VARCHAR(160),
  nombre           INTEGER NOT NULL DEFAULT 1,
  a_traiter        BOOLEAN NOT NULL DEFAULT FALSE,
  cree_le          TIMESTAMPTZ NOT NULL DEFAULT now(),
  lue_le           TIMESTAMPTZ,
  traitee_le       TIMESTAMPTZ,
  repli_envoye_le  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notifications_dest ON notifications (destinataire_id, cree_le DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_ref ON notifications (type, ((charge->>'ref')));
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_regroupement
  ON notifications (destinataire_id, cle_regroupement) WHERE cle_regroupement IS NOT NULL AND lue_le IS NULL;

ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS notifications_email_actif BOOLEAN NOT NULL DEFAULT FALSE;

-- ============================================================
--  DÉPENSES — ORDRE DE PAIEMENT ET BLOCAGE (11/11/2026, projet « Dépenses & caisses », lot A)
--  Les associés ORDONNENT le paiement (moyen + compte à débiter, à la validation ou après) ; l'administration générale
--  et le comptable EXÉCUTENT (références de l'opération seulement). `ordre_paiement_le` = feu vert. Les dépenses déjà
--  validées ou décaissées au moment de la bascule sont réputées « ordonnées » (elles restent exécutables comme avant).
--  `blocage_*` : l'exécutant signale un empêchement (solde insuffisant, chèque indisponible…) ; effacé quand l'associé
--  redonne l'ordre.
-- ============================================================
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS ordre_paiement_le  TIMESTAMPTZ;
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS ordre_paiement_par UUID REFERENCES utilisateurs(id);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS blocage_motif      TEXT;
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS blocage_par        UUID REFERENCES utilisateurs(id);
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS blocage_le         TIMESTAMPTZ;
UPDATE depenses SET ordre_paiement_le = COALESCE(valide_le, cree_le, now())
 WHERE statut IN ('validee','decaissee') AND ordre_paiement_le IS NULL;

-- ============================================================
--  PETITE CAISSE — NATURES AUTORISÉES (11/11/2026, projet « Dépenses & caisses », lot B)
--  Liste des catégories de dépenses acceptées sur la petite caisse (réglée par les associés dans Accès & permissions →
--  Seuils). Par défaut : petites dépenses courantes (transport, fournitures, entretien, courrier…) ; hors liste : loyers,
--  salaires, impôts, honoraires, charges récurrentes, « autre ». Hors liste = circuit normal de validation.
-- ============================================================
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS petite_caisse_categories TEXT[] NOT NULL DEFAULT ARRAY[
  'transport','deplacement','carburant','restauration','fournitures','papeterie','petit_materiel','consommables',
  'impressions','encres','reparation','entretien','nettoyage','credit_telephonique','frais_expedition'];

-- ============================================================
--  CAISSE « FRAIS DE JUSTICE & DÉBOURS » (11/11/2026, projet « Dépenses & caisses », lot D)
--  Deuxième caisse, sur le moteur de la petite caisse : dotation mensuelle et solde propres, plafond par dépense
--  (25 000 FCFA par défaut), natures autorisées propres (frais de procédure, consignations, grosse, expéditions,
--  plumitif, diligences, huissier), dossier OBLIGATOIRE, débours refacturable au client par défaut. Les gros montants
--  restent au circuit normal (validation + ordre de paiement). `depenses.caisse_procedure` : dépense de cette caisse
--  (jamais en même temps que `petite_caisse`). Dotations et rapprochements portent la caisse concernée.
-- ============================================================
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS caisse_procedure BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS caisse_procedure_plafond_depense NUMERIC(14,0) NOT NULL DEFAULT 25000;
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS caisse_procedure_categories TEXT[] NOT NULL DEFAULT ARRAY[
  'frais_procedure','frais_consignation','frais_grosse','frais_expedition','extrait_plumitif','frais_diligences','frais_huissier'];
ALTER TABLE dotations_petite_caisse ADD COLUMN IF NOT EXISTS caisse VARCHAR(20) NOT NULL DEFAULT 'petite_caisse';
ALTER TABLE dotations_petite_caisse DROP CONSTRAINT IF EXISTS dotations_petite_caisse_mois_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_dotations_caisse_mois ON dotations_petite_caisse (caisse, mois);
ALTER TABLE rapprochements_petite_caisse ADD COLUMN IF NOT EXISTS caisse VARCHAR(20) NOT NULL DEFAULT 'petite_caisse';

-- ============================================================
--  VIGNETTES DE PLAIDOIRIE — PROPOSITION AUTOMATIQUE, AFFECTATION MANUELLE (11/11/2026, projet « Dépenses & caisses », lot F)
--  Une vignette est un objet physique numéroté : JURIA ne décompte donc rien tout seul. À la création d'une instance sur un
--  dossier contentieux, il signale « vignette à affecter » (notification, tuile, liste) ; la personne affecte la prochaine
--  vignette du stock en un clic (numéro pré-rempli, confirmé ou corrigé). `instances.vignette_dispensee` : aucune vignette
--  nécessaire pour cette instance. `vignettes_suivi_depuis` : seules les instances créées à partir de cette date sont suivies
--  (les anciennes ne sont pas réputées en attente de vignette).
-- ============================================================
ALTER TABLE instances ADD COLUMN IF NOT EXISTS vignette_dispensee BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS vignettes_suivi_depuis DATE NOT NULL DEFAULT current_date;

-- ============================================================
--  DÉBOURS = FRAIS DE JUSTICE (11/11/2026) : les catégories « débours et frais de procédure » ne sont plus acceptées sur la petite
--  caisse (elles relèvent de la caisse « frais de justice & débours » ou du circuit normal). La liste par défaut de la petite caisse
--  perd « frais d'expédition » ; les listes déjà enregistrées sont nettoyées. La dépense d'une vignette affectée reste sans caisse
--  (l'argent est sorti à l'achat du stock) mais s'affiche dans l'onglet « frais de justice & débours ».
-- ============================================================
ALTER TABLE parametres_cabinet ALTER COLUMN petite_caisse_categories SET DEFAULT ARRAY[
  'transport','deplacement','carburant','restauration','fournitures','papeterie','petit_materiel','consommables',
  'impressions','encres','reparation','entretien','nettoyage','credit_telephonique'];
UPDATE parametres_cabinet SET petite_caisse_categories = ARRAY(
  SELECT c FROM unnest(petite_caisse_categories) AS c
   WHERE c NOT IN ('vignette_plaidoirie','frais_procedure','frais_consignation','frais_grosse','frais_expedition','extrait_plumitif','frais_diligences','frais_huissier'))
 WHERE id = 1;

-- ============================================================
--  CATALOGUES DE NATURES PAR CAISSE (11/11/2026, observations de l'utilisateur)
--  (a) VALEURS D'ENUM — à importer SEPARÉMENT en production (ALTER TYPE ADD VALUE, 1er import) :
--      petite caisse : frais de réception, boissons du cabinet, désodorisants, produits d'entretien, entretien du véhicule ;
--      frais de justice : frais de greffe, timbres et droits d'enregistrement, extraits de pièces (RCCM, casier, état civil),
--      traduction, annonces légales.
-- ============================================================
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_reception';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'boissons';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'desodorisants';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'produits_entretien';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'entretien_vehicule';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_greffe';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'timbres_enregistrement';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'extraits_pieces';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'traduction';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'annonces_legales';
-- ============ FIN CATALOGUES : VALEURS D'ENUM ============

-- ============================================================
--  CATALOGUES DE NATURES PAR CAISSE — suite (2e import)
--  (b) Chaque caisse a son catalogue, sans mélange (petite caisse = charges courantes ; frais de justice = frais de procédure,
--      dossier obligatoire). Plafond par dépense : 25 000 FCFA pour les deux caisses (valeur par défaut de la petite caisse
--      posée seulement si rien n'était réglé). Frais de greffe : on précise lequel (`precision_nature`).
--      La dépense d'une vignette naît à l'affectation à une instance (plus de dépense saisie à l'achat du lot).
-- ============================================================
ALTER TABLE depenses ADD COLUMN IF NOT EXISTS precision_nature VARCHAR(40);
ALTER TABLE parametres_cabinet ALTER COLUMN petite_caisse_plafond_depense SET DEFAULT 25000;
UPDATE parametres_cabinet SET petite_caisse_plafond_depense = 25000 WHERE id = 1 AND petite_caisse_plafond_depense IS NULL;
ALTER TABLE parametres_cabinet ALTER COLUMN petite_caisse_categories SET DEFAULT ARRAY[
  'transport','deplacement','carburant','restauration','frais_reception','boissons','fournitures','consommables',
  'papeterie','impressions','encres','petit_materiel','reparation','produits_entretien','desodorisants',
  'credit_telephonique','entretien_vehicule'];
ALTER TABLE parametres_cabinet ALTER COLUMN caisse_procedure_categories SET DEFAULT ARRAY[
  'frais_greffe','frais_grosse','frais_consignation','extrait_plumitif','frais_huissier','frais_diligences',
  'frais_procedure','frais_expedition','timbres_enregistrement','extraits_pieces','traduction','annonces_legales'];
-- Listes déjà enregistrées : on garde ce qui reste au catalogue et on ajoute les nouvelles natures validées.
UPDATE parametres_cabinet SET petite_caisse_categories = ARRAY(
  SELECT DISTINCT c FROM unnest(petite_caisse_categories || ARRAY['frais_reception','boissons','desodorisants','produits_entretien','entretien_vehicule']) AS c
   WHERE c IN ('transport','deplacement','carburant','restauration','frais_reception','boissons','fournitures','consommables',
               'papeterie','impressions','encres','petit_materiel','reparation','produits_entretien','desodorisants',
               'credit_telephonique','entretien_vehicule'))
 WHERE id = 1;
UPDATE parametres_cabinet SET caisse_procedure_categories = ARRAY(
  SELECT DISTINCT c FROM unnest(caisse_procedure_categories || ARRAY['frais_greffe','timbres_enregistrement','extraits_pieces','traduction','annonces_legales']) AS c
   WHERE c IN ('frais_greffe','frais_grosse','frais_consignation','extrait_plumitif','frais_huissier','frais_diligences',
               'frais_procedure','frais_expedition','timbres_enregistrement','extraits_pieces','traduction','annonces_legales'))
 WHERE id = 1;

-- ============================================================
--  RÉGLAGES PERSONNELS DE NOTIFICATION (12/11/2026)
--  Trois cases par personne, qui ne décident que de recevoir EN PLUS un e-mail (la cloche, le bandeau et la bulle restent pour tous).
--  Sans ligne : valeurs par défaut du rôle (voir backend/src/preferencesNotifications.js).
-- ============================================================
CREATE TABLE IF NOT EXISTS preferences_notifications (
  utilisateur_id  UUID PRIMARY KEY REFERENCES utilisateurs(id) ON DELETE CASCADE,
  recap_lundi     BOOLEAN NOT NULL,
  recap_quotidien BOOLEAN NOT NULL,
  email_urgence   BOOLEAN NOT NULL,
  modifie_le      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Travaux, équipements et installations (12/11/2026) : nouvelles natures de dépenses (hors caisses).
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'climatisation';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'travaux_electricite';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'travaux_reseau_telecom';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'plomberie';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'amenagement_locaux';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'securite_surete';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'mobilier_agencement';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'materiel_informatique';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'energie_secours';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'honoraires_techniques';
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'vehicule_reparations';

-- Requête conjointe aux fins d'homologation de protocole d'accord transactionnel (13/11/2026), créée « à valider » : à relire et valider par un avocat.
INSERT INTO modeles_actes (code, nom, categorie, corps, famille, matiere, champs, courrier_depart, textes_cites, statut_validation) VALUES
($mod$requete_homologation_protocole$mod$, $mod$Requête conjointe d'homologation de protocole transactionnel$mod$, 'conclusions', $mod$REQUETE CONJOINTE AUX FINS D'HOMOLOGATION
DE PROTOCOLE D'ACCORD TRANSACTIONNEL

À {{destinataire_titre_libelle}} {{#si juridiction=tc_bamako}}du Tribunal de Commerce de Bamako{{/si}}{{#si juridiction=tgi_commune}}du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako{{/si}}{{#si juridiction=autre}}{{juridiction_autre}}{{/si}}.

À la demande des soussignés :

{{clients_identification}}

Ayant pour Conseil la SCPA JFC AVOCATS, plaidant par {{avocats_dossier}}, Avocats inscrits au Barreau du Mali, sis à {{cabinet_adresse}}, Tél. {{cabinet_telephone}}, en l'étude desquels domicile est élu pour les besoins de la présente et de ses suites éventuelles ;

D'une part ;

ET :

{{parties_adverses_identification}}
{{#si conseil_autre_partie}}
Ayant pour conseil : {{conseil_autre_partie}}
{{/si}}
D'autre part ;

ONT L'HONNEUR DE VOUS EXPOSER :

{{#chaque faits}}
{{texte}}
{{#si pieces_texte}}
{{pieces_texte}}
{{/si}}

{{/chaque}}
Dans le but de sauvegarder leurs relations, les parties ont décidé de se rapprocher, sous l'égide de leurs Conseils respectifs, à l'effet de conclure un accord amiable ;

C'est ainsi qu'il fut établi et signé entre elles un protocole d'accord transactionnel en date du {{protocole_date}}, afin d'être homologué par la juridiction de céans ;

Ledit protocole, dont l'homologation est sollicitée, ne contient aucune clause nulle, ne déroge pas à la loi et ne porte pas atteinte aux bonnes mœurs ;
{{#si entree_en_vigueur}}

Attendu qu'aux termes de l'article {{article_homologation}} dudit protocole, celui-ci n'entre en vigueur qu'après son homologation par un tribunal ;
{{/si}}
{{#si chose_jugee}}

Attendu que la transaction ainsi conclue a, entre les parties, l'autorité de la chose jugée, mais qu'elle ne saurait recevoir force exécutoire sans être homologuée par le juge, dont le contrôle porte sur la seule conformité de l'accord à l'ordre public ;
{{/si}}
{{#si article_77}}

En vertu de l'article 77 de la loi n° 87-31/AN-RM portant Régime Général des Obligations au Mali, le contrat est la loi des parties, d'où il est important pour elles d'en assurer l'exécution effective ;
{{/si}}

En conséquence, les parties sollicitent qu'il vous plaise, {{destinataire_titre_libelle}}, les autoriser à comparaître volontairement à l'audience la plus proche pour entendre :

• Homologuer en sa forme et teneur le protocole d'accord transactionnel signé par les parties le {{protocole_date}}, avec toutes les conséquences de droit ;
{{#si force_executoire}}
• Lui conférer la force exécutoire et en autoriser la mise en exécution ;
{{/si}}
{{#si donner_acte}}
• Leur en donner acte ;
{{/si}}
{{#si depens}}
• Mettre les dépens à la charge des parties.
{{/si}}

SOUS TOUTES RESERVES

Bamako, le {{date}}

P/Les Requérants
Les Conseils
SCPA JFC AVOCATS MALI
{{avocat_identification}}
{{#si conseil_autre_partie}}
{{conseil_autre_partie}}
{{/si}}
{{#si projet_ordonnance}}

ORDONNANCE N° ______________

Nous, {{#si president_nom}}{{president_nom}}{{#sinon}}[à compléter]{{/si}}, Président {{#si juridiction=tc_bamako}}du Tribunal de Commerce de Bamako{{/si}}{{#si juridiction=tgi_commune}}du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako{{/si}}{{#si juridiction=autre}}{{juridiction_autre}}{{/si}} ;
Vu la requête qui précède ;
Vu les pièces produites et les arguments y développés ;
Vu les textes de loi en la matière ;
Autorisons les requérants à comparaître devant nous à notre audience du ____/____/________ pour venir statuer sur le mérite de la requête ci-dessus.
Donnée en notre Cabinet, Bamako, le ____/____/________
Le Président
{{/si}}
{{#si pieces_nombre!=0}}

{{bordereau_pieces}}
{{/si}}
$mod$, $mod$Requêtes conjointes$mod$, $mod$transaction$mod$, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}]}, {"cle": "juridiction", "libelle": "Juridiction", "type": "choix", "requis": true, "defaut": "tc_bamako", "options": [{"valeur": "tc_bamako", "libelle": "Tribunal de Commerce de Bamako"}, {"valeur": "tgi_commune", "libelle": "Tribunal de Grande Instance d'une commune de Bamako"}, {"valeur": "autre", "libelle": "Autre juridiction (à préciser)"}]}, {"cle": "commune", "libelle": "Commune du Tribunal de Grande Instance", "type": "choix", "requis": true, "si": "juridiction=tgi_commune", "options": [{"valeur": "I", "libelle": "I"}, {"valeur": "II", "libelle": "II"}, {"valeur": "III", "libelle": "III"}, {"valeur": "IV", "libelle": "IV"}, {"valeur": "V", "libelle": "V"}, {"valeur": "VI", "libelle": "VI"}]}, {"cle": "juridiction_autre", "libelle": "Juridiction (désignation complète, ex. « du Tribunal … »)", "type": "texte", "requis": true, "si": "juridiction=autre"}, {"cle": "conseil_autre_partie", "libelle": "Conseil de l'autre partie (nom, titre ; laisser vide s'il n'en a pas)", "type": "texte"}, {"cle": "faits", "libelle": "Exposé (un paragraphe par ligne : contrat, différend, négociations ; citer le protocole dans les pièces)", "type": "liste", "requis": true, "sous_champs": [{"cle": "texte", "libelle": "Paragraphe", "type": "texte"}, {"cle": "pieces", "libelle": "Pièces citées (une par ligne)", "type": "pieces"}]}, {"cle": "protocole_date", "libelle": "Date du protocole d'accord transactionnel", "type": "date", "requis": true}, {"cle": "entree_en_vigueur", "libelle": "Le protocole subordonne son entrée en vigueur à son homologation", "type": "oui_non", "defaut": "non"}, {"cle": "article_homologation", "libelle": "N° de l'article du protocole prévoyant l'homologation", "type": "texte", "requis": true, "si": "entree_en_vigueur=oui"}, {"cle": "chose_jugee", "libelle": "Rappeler l'autorité de la chose jugée et le contrôle de l'ordre public par le juge", "type": "oui_non", "defaut": "oui"}, {"cle": "article_77", "libelle": "Citer l'article 77 du Régime Général des Obligations (le contrat est la loi des parties)", "type": "oui_non", "defaut": "oui"}, {"cle": "force_executoire", "libelle": "Demander la force exécutoire et la mise en exécution", "type": "oui_non", "defaut": "oui"}, {"cle": "donner_acte", "libelle": "Demander qu'il leur en soit donné acte", "type": "oui_non", "defaut": "oui"}, {"cle": "depens", "libelle": "Mettre les dépens à la charge des parties", "type": "oui_non", "defaut": "oui"}, {"cle": "projet_ordonnance", "libelle": "Joindre le projet d'ordonnance autorisant la comparution", "type": "oui_non", "defaut": "oui"}, {"cle": "president_nom", "libelle": "Nom du Président (projet d'ordonnance)", "type": "texte"}]$mod$::jsonb, FALSE, $mod$[{"texte": "Loi n° 87-31/AN-RM portant Régime Général des Obligations au Mali, art. 77", "verifie_le": null}]$mod$::jsonb, 'a_valider')
ON CONFLICT (code) DO NOTHING;

-- Requêtes unilatérales au président, lot C (13/11/2026), créées « à valider » : à relire et valider par un avocat.
INSERT INTO modeles_actes (code, nom, categorie, corps, famille, matiere, champs, courrier_depart, textes_cites, statut_validation) VALUES
($mod$requete_saisie_conservatoire$mod$, $mod$Requête aux fins de saisie conservatoire$mod$, 'conclusions', $mod$REQUETE AUX FINS DE SAISIE CONSERVATOIRE{{#si mesure=creances}} DE CREANCES{{/si}}
(Articles 54 et suivants de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution)

À {{destinataire_titre_libelle}} {{#si juridiction=tc_bamako}}du Tribunal de Commerce de Bamako{{/si}}{{#si juridiction=tgi_commune}}du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako{{/si}}{{#si juridiction=autre}}{{juridiction_autre}}{{/si}}.

{{clients_identification}}

{{#si clients_nombre!=1}}Tous ayant{{#sinon}}Ayant{{/si}} pour Conseil la SCPA JFC AVOCATS, plaidant par {{avocats_dossier}}, Avocats inscrits au Barreau du Mali, sis à {{cabinet_adresse}}, Tél. {{cabinet_telephone}}, en l'étude desquels domicile est élu pour les besoins de la présente et de ses suites éventuelles ;

A L'HONNEUR DE VOUS EXPOSER CE QUI SUIT :

{{#chaque faits}}
{{texte}}
{{#si pieces_texte}}
{{pieces_texte}}
{{/si}}

{{/chaque}}{{#si mise_en_demeure}}Que, malgré la mise en demeure adressée au débiteur en date du {{mise_en_demeure_date}}, la créance demeure impayée ;

{{/si}}Attendu que la créance du requérant est fondée en son principe et que son recouvrement se trouve menacé : {{menace}} ;
{{#si citer_article_57}}

Qu'aux termes de l'article 57 de l'Acte uniforme portant organisation des procédures simplifiées de recouvrement et des voies d'exécution : « Toute personne dont la créance paraît fondée en son principe peut, par requête, solliciter de la juridiction compétente du domicile ou du lieu où demeure le débiteur, l'autorisation de pratiquer une mesure conservatoire sur les biens mobiliers corporels ou incorporels de son débiteur, sans commandement préalable, si elle justifie de circonstances de nature à en menacer le recouvrement » ;
{{/si}}

C'est pourquoi le requérant sollicite qu'il vous plaise, {{destinataire_titre_libelle}}, l'autoriser à pratiquer une saisie conservatoire {{#si mesure=creances}}de créances{{#sinon}}sur les biens mobiliers corporels et incorporels{{/si}} à l'encontre de :
{{parties_adverses_identification}}
{{#si tiers_saisi}}
entre les mains de {{tiers_saisi}},
{{/si}}
pour avoir sûreté et paiement de sa créance évaluée à la somme de {{montant_phrase}} en principal, outre les frais de poursuite ;

CE SERA JUSTICE

SOUS TOUTES RESERVES

Bamako, le {{date}}
Le Conseil
SCPA JFC AVOCATS MALI
{{avocat_identification}}
{{#si projet_ordonnance}}

ORDONNANCE N° ______________

Nous, {{#si president_nom}}{{president_nom}}{{#sinon}}[à compléter]{{/si}}, Président {{#si juridiction=tc_bamako}}du Tribunal de Commerce de Bamako{{/si}}{{#si juridiction=tgi_commune}}du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako{{/si}}{{#si juridiction=autre}}{{juridiction_autre}}{{/si}} ;
Vu la requête qui précède, les arguments y développés, les pièces à l'appui et les dispositions de la loi, notamment les articles 54 et suivants de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution ;
Autorisons :
{{clients_identification}}
à faire pratiquer une saisie conservatoire {{#si mesure=creances}}de créances{{#sinon}}sur les biens mobiliers corporels et incorporels{{/si}} à l'encontre de :
{{parties_adverses_identification}}
{{#si tiers_saisi}}
entre les mains de {{tiers_saisi}},
{{/si}}
en garantie du paiement de la somme de {{montant_phrase}} en principal, outre les frais de poursuite ;
Disons la présente ordonnance caduque si la mesure n'a pas été pratiquée dans un délai de trois mois ;
Disons que le créancier devra nous saisir de sa demande de titre exécutoire dans le délai d'un mois à compter de la date de la saisie, à peine de caducité de ladite saisie ;
Désignons Maître __________________________________, Huissier-Commissaire de Justice à Bamako, aux fins de formaliser la présente ordonnance et ses suites éventuelles ;
Disons qu'il nous en sera référé en cas de difficultés.
Fait en notre Cabinet, Bamako, le ____/____/________
Le Président
{{/si}}{{#si pieces_nombre!=0}}

{{bordereau_pieces}}
{{/si}}
$mod$, $mod$Requêtes unilatérales au président$mod$, $mod$recouvrement$mod$, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}]}, {"cle": "juridiction", "libelle": "Juridiction", "type": "choix", "requis": true, "defaut": "tc_bamako", "options": [{"valeur": "tc_bamako", "libelle": "Tribunal de Commerce de Bamako"}, {"valeur": "tgi_commune", "libelle": "Tribunal de Grande Instance d'une commune de Bamako"}, {"valeur": "autre", "libelle": "Autre juridiction (à préciser)"}]}, {"cle": "commune", "libelle": "Commune du Tribunal de Grande Instance", "type": "choix", "requis": true, "si": "juridiction=tgi_commune", "options": [{"valeur": "I", "libelle": "I"}, {"valeur": "II", "libelle": "II"}, {"valeur": "III", "libelle": "III"}, {"valeur": "IV", "libelle": "IV"}, {"valeur": "V", "libelle": "V"}, {"valeur": "VI", "libelle": "VI"}]}, {"cle": "juridiction_autre", "libelle": "Juridiction (désignation complète, ex. « du Tribunal … »)", "type": "texte", "requis": true, "si": "juridiction=autre"}, {"cle": "mesure", "libelle": "Nature de la mesure", "type": "choix", "requis": true, "defaut": "creances", "options": [{"valeur": "creances", "libelle": "Saisie conservatoire de créances"}, {"valeur": "biens", "libelle": "Saisie conservatoire sur les biens mobiliers corporels et incorporels"}]}, {"cle": "tiers_saisi", "libelle": "Tiers saisi, entre les mains de qui la saisie est pratiquée (laisser vide s'il n'y en a pas)", "type": "texte"}, {"cle": "montant", "libelle": "Créance évaluée (principal)", "type": "montant", "requis": true}, {"cle": "faits", "libelle": "Exposé des faits (un paragraphe par ligne, avec ses pièces)", "type": "liste", "requis": true, "sous_champs": [{"cle": "texte", "libelle": "Paragraphe", "type": "texte"}, {"cle": "pieces", "libelle": "Pièces citées (une par ligne)", "type": "pieces"}]}, {"cle": "mise_en_demeure", "libelle": "Une mise en demeure préalable a été adressée", "type": "oui_non", "defaut": "non"}, {"cle": "mise_en_demeure_date", "libelle": "Date de la mise en demeure", "type": "date", "requis": true, "si": "mise_en_demeure=oui"}, {"cle": "menace", "libelle": "Circonstances de nature à menacer le recouvrement", "type": "texte", "requis": true}, {"cle": "citer_article_57", "libelle": "Citer l'article 57 de l'Acte uniforme (mesure conservatoire sans commandement préalable)", "type": "oui_non", "defaut": "oui"}, {"cle": "projet_ordonnance", "libelle": "Joindre le projet d'ordonnance", "type": "oui_non", "defaut": "oui"}, {"cle": "president_nom", "libelle": "Nom du Président (projet d'ordonnance)", "type": "texte"}]$mod$::jsonb, FALSE, $mod$[{"texte": "Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution, art. 54 et suivants, art. 57", "verifie_le": null}]$mod$::jsonb, 'a_valider'),
($mod$requete_designation_sequestre$mod$, $mod$Requête aux fins de désignation de séquestre$mod$, 'conclusions', $mod$REQUETE AUX FINS DE DESIGNATION DE SEQUESTRE
(Article 166 de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution)

À {{destinataire_titre_libelle}} {{#si juridiction=tc_bamako}}du Tribunal de Commerce de Bamako{{/si}}{{#si juridiction=tgi_commune}}du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako{{/si}}{{#si juridiction=autre}}{{juridiction_autre}}{{/si}}.

À la requête de :
{{clients_identification}}

{{#si clients_nombre!=1}}Tous ayant{{#sinon}}Ayant{{/si}} pour Conseil la SCPA JFC AVOCATS, plaidant par {{avocats_dossier}}, Avocats inscrits au Barreau du Mali, sis à {{cabinet_adresse}}, Tél. {{cabinet_telephone}}, en l'étude desquels domicile est élu pour les besoins de la présente et de ses suites éventuelles ;

A L'HONNEUR DE VOUS EXPOSER CE QUI SUIT :

{{#chaque faits}}
{{texte}}
{{#si pieces_texte}}
{{pieces_texte}}
{{/si}}

{{/chaque}}Attendu que les sommes en cause font l'objet d'une contestation entre les parties ;
{{#si citer_article_166}}

Qu'aux termes de l'article 166 de l'Acte uniforme portant organisation des procédures simplifiées de recouvrement et des voies d'exécution, en cas de contestation, toute partie peut demander à la juridiction compétente, sur requête, la désignation d'un séquestre pour préserver les intérêts des parties afin de leur assurer la représentation éventuelle des sommes en cause ;
{{/si}}

Qu'il y a lieu, au regard de ces circonstances, de faire droit à la demande et d'ordonner la séquestration ;

C'est pourquoi le requérant sollicite qu'il vous plaise, {{destinataire_titre_libelle}}, l'autoriser à séquestrer la somme de {{montant_phrase}} entre les mains de {{sequestre}}, désigné en qualité de séquestre, {{duree_sequestre}} ;

CE SERA JUSTICE

SOUS TOUTES RESERVES

Bamako, le {{date}}
Le Conseil
SCPA JFC AVOCATS MALI
{{avocat_identification}}
{{#si projet_ordonnance}}

ORDONNANCE N° ______________

Nous, {{#si president_nom}}{{president_nom}}{{#sinon}}[à compléter]{{/si}}, Président {{#si juridiction=tc_bamako}}du Tribunal de Commerce de Bamako{{/si}}{{#si juridiction=tgi_commune}}du Tribunal de Grande Instance de la Commune {{commune}} du District de Bamako{{/si}}{{#si juridiction=autre}}{{juridiction_autre}}{{/si}} ;
Vu la requête qui précède, les arguments y développés et les pièces à l'appui ;
Vu les textes de loi en la matière, notamment l'article 166 de l'Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution ;
Autorisons le requérant à séquestrer la somme de {{montant_phrase}} entre les mains de {{sequestre}}, qui est désigné en qualité de séquestre pour la recevoir ;
Disons que le montant sera séquestré {{duree_sequestre}} ;
{{#si suspension}}
Disons que la consignation suspend toute procédure d'exécution à l'encontre du requérant ;
{{/si}}
Disons que la présente ordonnance sera signifiée à compter de sa signature ;
Désignons Maître __________________________________, Huissier-Commissaire de Justice à Bamako, pour formalisation.
Disons qu'il nous en sera référé en cas de difficultés.
Fait en notre Cabinet, Bamako, le ____/____/________
Le Président
{{/si}}{{#si pieces_nombre!=0}}

{{bordereau_pieces}}
{{/si}}
$mod$, $mod$Requêtes unilatérales au président$mod$, $mod$recouvrement$mod$, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}]}, {"cle": "juridiction", "libelle": "Juridiction", "type": "choix", "requis": true, "defaut": "tgi_commune", "options": [{"valeur": "tc_bamako", "libelle": "Tribunal de Commerce de Bamako"}, {"valeur": "tgi_commune", "libelle": "Tribunal de Grande Instance d'une commune de Bamako"}, {"valeur": "autre", "libelle": "Autre juridiction (à préciser)"}]}, {"cle": "commune", "libelle": "Commune du Tribunal de Grande Instance", "type": "choix", "requis": true, "si": "juridiction=tgi_commune", "options": [{"valeur": "I", "libelle": "I"}, {"valeur": "II", "libelle": "II"}, {"valeur": "III", "libelle": "III"}, {"valeur": "IV", "libelle": "IV"}, {"valeur": "V", "libelle": "V"}, {"valeur": "VI", "libelle": "VI"}]}, {"cle": "juridiction_autre", "libelle": "Juridiction (désignation complète, ex. « du Tribunal … »)", "type": "texte", "requis": true, "si": "juridiction=autre"}, {"cle": "faits", "libelle": "Exposé des faits (un paragraphe par ligne, avec ses pièces)", "type": "liste", "requis": true, "sous_champs": [{"cle": "texte", "libelle": "Paragraphe", "type": "texte"}, {"cle": "pieces", "libelle": "Pièces citées (une par ligne)", "type": "pieces"}]}, {"cle": "montant", "libelle": "Somme à séquestrer (principal, intérêts et frais)", "type": "montant", "requis": true}, {"cle": "sequestre", "libelle": "Séquestre désigné", "type": "texte", "requis": true, "defaut": "la Caisse Autonome de Recouvrement de Paiement des Avocats (CARPA)"}, {"cle": "duree_sequestre", "libelle": "Durée ou condition du séquestre (ex. « jusqu'à décision définitive de … »)", "type": "texte", "requis": true}, {"cle": "suspension", "libelle": "Demander que la consignation suspende toute procédure d'exécution", "type": "oui_non", "defaut": "non"}, {"cle": "citer_article_166", "libelle": "Citer l'article 166 de l'Acte uniforme (séquestre en cas de contestation)", "type": "oui_non", "defaut": "oui"}, {"cle": "projet_ordonnance", "libelle": "Joindre le projet d'ordonnance", "type": "oui_non", "defaut": "oui"}, {"cle": "president_nom", "libelle": "Nom du Président (projet d'ordonnance)", "type": "texte"}]$mod$::jsonb, FALSE, $mod$[{"texte": "Acte uniforme OHADA portant organisation des procédures simplifiées de recouvrement et des voies d'exécution, art. 166", "verifie_le": null}]$mod$::jsonb, 'a_valider'),
($mod$requete_mise_liberte_provisoire$mod$, $mod$Requête aux fins de mise en liberté provisoire$mod$, 'conclusions', $mod$REQUÊTE AUX FINS DE MISE EN LIBERTÉ PROVISOIRE

À {{destinataire_titre_libelle}} {{juridiction_texte}}.

{{destinataire_titre_libelle}},

{{clients_identification}}

{{#si clients_nombre!=1}}Tous ayant{{#sinon}}Ayant{{/si}} pour Conseil{{#si autres_conseils}}s{{/si}} : la SCPA JFC AVOCATS, plaidant par {{avocats_dossier}}, Avocats inscrits au Barreau du Mali, sis à {{cabinet_adresse}}, Tél. {{cabinet_telephone}} ;
{{#si autres_conseils}}
{{autres_conseils}} ;
{{/si}}

À L'HONNEUR DE VOUS EXPOSER :

Que, dans le cadre du dossier{{#si dossier_nom}} dit {{dossier_nom}}{{/si}}, le requérant a été inculpé de {{infractions}} ;

Que, dans le cadre de cette procédure, il a été placé sous mandat de dépôt en date du {{mandat_date}} par {{mandat_organe}} ;

{{#chaque faits}}
{{texte}}
{{#si pieces_texte}}
{{pieces_texte}}
{{/si}}

{{/chaque}}
{{#chaque garanties}}
Que {{texte}} ;

{{/chaque}}
{{#si sans_antecedent}}
Qu'il n'a aucun antécédent judiciaire ;

{{/si}}
{{#si utilite_verite}}
Que son maintien sous mandat de dépôt n'est plus utile à la manifestation de la vérité, et que sa mise en liberté provisoire ne nuirait ni à l'ordre public, ni à la poursuite sereine de l'instruction ;

{{/si}}
Que le requérant fait élection de domicile au cabinet de ses Conseils ;

C'est pour toutes ces raisons qu'il sollicite très humblement sa mise en liberté provisoire, conformément aux dispositions des articles 148 et suivants du Code de procédure pénale ;

ET CE SERA JUSTICE

SOUS TOUTES RÉSERVES

Bamako, le {{date}}
Le Conseil
SCPA JFC AVOCATS MALI
{{avocat_identification}}
{{#si pieces_nombre!=0}}

{{bordereau_pieces}}
{{/si}}
$mod$, $mod$Requêtes unilatérales au président$mod$, $mod$pénal$mod$, $mod$[{"cle": "destinataire_titre", "libelle": "Destinataire", "type": "choix", "requis": true, "options": [{"valeur": "m_president", "libelle": "Monsieur le Président"}, {"valeur": "mme_presidente", "libelle": "Madame la Présidente"}]}, {"cle": "juridiction_texte", "libelle": "Juridiction saisie (ex. « de la Chambre d'Instruction Criminelle de la Cour Suprême du Mali »)", "type": "texte", "requis": true, "defaut": "de la Chambre d'Instruction Criminelle de la Cour Suprême du Mali"}, {"cle": "autres_conseils", "libelle": "Autres conseils du requérant (cabinet, avocat ; laisser vide s'il n'y en a pas)", "type": "texte"}, {"cle": "dossier_nom", "libelle": "Nom du dossier d'instruction (ex. « EDM-SA » ; facultatif)", "type": "texte"}, {"cle": "infractions", "libelle": "Infractions reprochées", "type": "texte", "requis": true}, {"cle": "mandat_date", "libelle": "Date du mandat de dépôt", "type": "date", "requis": true}, {"cle": "mandat_organe", "libelle": "Autorité qui a décerné le mandat de dépôt", "type": "texte", "requis": true}, {"cle": "faits", "libelle": "Exposé (explications données, déroulement de l'instruction ; un paragraphe par ligne, avec ses pièces)", "type": "liste", "sous_champs": [{"cle": "texte", "libelle": "Paragraphe", "type": "texte"}, {"cle": "pieces", "libelle": "Pièces citées (une par ligne)", "type": "pieces"}]}, {"cle": "garanties", "libelle": "Garanties de représentation (ex. « le requérant demeure à … et offre des garanties suffisantes à se présenter à toute réquisition de la justice »)", "type": "liste", "sous_champs": [{"cle": "texte", "libelle": "Garantie (complète la phrase « Que … »)", "type": "texte"}]}, {"cle": "sans_antecedent", "libelle": "Le requérant n'a aucun antécédent judiciaire", "type": "oui_non", "defaut": "non"}, {"cle": "utilite_verite", "libelle": "Soutenir que le maintien en détention n'est plus utile à la manifestation de la vérité et ne nuit pas à l'ordre public", "type": "oui_non", "defaut": "oui"}]$mod$::jsonb, FALSE, $mod$[{"texte": "Code de procédure pénale, art. 148 et suivants", "verifie_le": null}]$mod$::jsonb, 'a_valider')
ON CONFLICT (code) DO NOTHING;

-- =====================================================================
--  RÉTROCESSIONS DES AVOCATS APPORTEURS (13/11/2026)
--  Règles : date d'effet 01/01/2027 (dossiers ouverts à compter de cette date), 1..n avocats apporteurs avec
--  part en % (total 100), rétrocession créée automatiquement à l'encaissement intégral de chaque facture
--  éligible (hors honoraires de résultat et factures exclues), abonnements : une seule fois, sur le montant
--  convenu, si la convention le prévoit.
-- =====================================================================
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS retro_date_effet DATE NOT NULL DEFAULT DATE '2027-01-01';

CREATE TABLE IF NOT EXISTS apporteurs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id     UUID REFERENCES dossiers(id) ON DELETE CASCADE,
    client_id      UUID REFERENCES clients(id) ON DELETE CASCADE,       -- convention-cadre (abonnement) : portée par le client
    utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id),
    part_pct       NUMERIC(5,2) NOT NULL CHECK (part_pct > 0 AND part_pct <= 100),
    cree_par       UUID REFERENCES utilisateurs(id),
    cree_le        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((dossier_id IS NULL) <> (client_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_apporteurs_dossier ON apporteurs(dossier_id, utilisateur_id) WHERE dossier_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_apporteurs_client ON apporteurs(client_id, utilisateur_id) WHERE client_id IS NOT NULL;

-- Convention-cadre : 'aucune' (pas de rétrocession) ou 'une_fois' (une seule fois, à la première exécution)
ALTER TABLE clients ADD COLUMN IF NOT EXISTS retro_abonnement VARCHAR(10) NOT NULL DEFAULT 'aucune';
-- Facture exclue de la rétrocession (incident postérieur à une procédure préalable, etc.)
ALTER TABLE factures ADD COLUMN IF NOT EXISTS retro_exclue BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS retro_exclue_motif TEXT;
-- Origine d'une rétrocession : 'manuelle' (saisie existante) ou 'apport' (créée automatiquement)
ALTER TABLE retrocessions ADD COLUMN IF NOT EXISTS origine VARCHAR(10) NOT NULL DEFAULT 'manuelle';
ALTER TABLE retrocessions ADD COLUMN IF NOT EXISTS part_pct NUMERIC(5,2);
CREATE UNIQUE INDEX IF NOT EXISTS uq_retro_apport_facture ON retrocessions(facture_id, beneficiaire_id) WHERE origine = 'apport';

-- =====================================================================
--  PROCÉDURES D'UN DOSSIER — lot 1 (13/11/2026)
--  Un dossier = une affaire ; chaque procédure est une instance. Une procédure incidente (défense à exécution, sursis,
--  opposition…) est une instance rattachée à la procédure qu'elle vise, avec sa propre juridiction et son propre n° de rôle.
-- =====================================================================
ALTER TABLE instances ADD COLUMN IF NOT EXISTS nature VARCHAR(10) NOT NULL DEFAULT 'principale';       -- principale | incidente
ALTER TABLE instances ADD COLUMN IF NOT EXISTS type_procedure VARCHAR(120);                              -- libellé libre (suggestions : listes_valeurs)
ALTER TABLE instances ADD COLUMN IF NOT EXISTS parent_instance_id UUID REFERENCES instances(id) ON DELETE SET NULL;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS statut_procedure VARCHAR(10) NOT NULL DEFAULT 'en_cours'; -- en_cours | terminee
ALTER TABLE instances ADD COLUMN IF NOT EXISTS date_fin DATE;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS facturation VARCHAR(10) NOT NULL DEFAULT 'incluse';      -- incluse | a_part
ALTER TABLE instances ADD COLUMN IF NOT EXISTS responsable_id UUID REFERENCES utilisateurs(id);          -- facultatif (défaut : celui du dossier)
CREATE INDEX IF NOT EXISTS idx_instances_parent ON instances(parent_instance_id);

INSERT INTO listes_valeurs (domaine, code, libelle, ordre, systeme) VALUES
 ('type_procedure_incidente','defense_execution','Défense à exécution',1,FALSE),
 ('type_procedure_incidente','sursis_execution','Sursis à exécution',2,FALSE),
 ('type_procedure_incidente','refere','Référé',3,FALSE),
 ('type_procedure_incidente','opposition','Opposition',4,FALSE),
 ('type_procedure_incidente','tierce_opposition','Tierce opposition',5,FALSE),
 ('type_procedure_incidente','rectification','Rectification d''erreur matérielle',6,FALSE),
 ('type_procedure_incidente','interpretation','Interprétation',7,FALSE),
 ('type_procedure_incidente','recusation','Récusation / renvoi pour cause de suspicion',8,FALSE),
 ('type_procedure_incidente','inscription_faux','Inscription de faux',9,FALSE),
 ('type_procedure_incidente','mise_en_etat','Incident de mise en état',10,FALSE)
ON CONFLICT (domaine, code) DO NOTHING;

-- =====================================================================
--  PROCÉDURES D'UN DOSSIER — lot 2 (13/11/2026) : une audience peut être rattachée à la procédure (instance) concernée.
--  Facultatif : une audience sans procédure reste rattachée au dossier (audiences déjà saisies).
-- =====================================================================
ALTER TABLE audiences ADD COLUMN IF NOT EXISTS instance_id UUID REFERENCES instances(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_audiences_instance ON audiences(instance_id);

-- =====================================================================
--  PROCÉDURES D'UN DOSSIER — lot 3 (13/11/2026) : procédure concernée par une facture ou une ligne de temps (facultatif).
--  Une facture d'incident postérieur à une procédure préalable est marquée « exclue de la rétrocession » à l'émission.
-- =====================================================================
ALTER TABLE factures ADD COLUMN IF NOT EXISTS instance_id UUID REFERENCES instances(id) ON DELETE SET NULL;
ALTER TABLE temps    ADD COLUMN IF NOT EXISTS instance_id UUID REFERENCES instances(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_factures_instance ON factures(instance_id);
CREATE INDEX IF NOT EXISTS idx_temps_instance ON temps(instance_id);

-- =====================================================================
--  DOSSIERS LIÉS (14/11/2026) : relier deux dossiers de la même affaire (ex. appel et défense à exécution ouverts séparément).
--  Un lien ne déplace rien : chaque dossier garde ses factures, audiences, numéro et étiquette. Réversible.
-- =====================================================================
CREATE TABLE IF NOT EXISTS dossier_liens (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_a  UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    dossier_b  UUID NOT NULL REFERENCES dossiers(id) ON DELETE CASCADE,
    nature     VARCHAR(12) NOT NULL DEFAULT 'lie',     -- incident : A est l'incident de B ; suite : A est la suite de B ; lie : lien simple
    cree_par   UUID REFERENCES utilisateurs(id),
    cree_le    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (dossier_a <> dossier_b)
);
-- un seul lien par paire de dossiers, quel que soit le sens
CREATE UNIQUE INDEX IF NOT EXISTS uq_dossier_liens_paire ON dossier_liens (LEAST(dossier_a, dossier_b), GREATEST(dossier_a, dossier_b));
CREATE INDEX IF NOT EXISTS idx_dossier_liens_a ON dossier_liens(dossier_a);
CREATE INDEX IF NOT EXISTS idx_dossier_liens_b ON dossier_liens(dossier_b);

-- =====================================================================
--  18/11/2026 — Suspension des e-mails de CONFLIT seuls (sans toucher aux e-mails de création de dossier). Idempotent.
-- =====================================================================
ALTER TABLE parametres_cabinet ADD COLUMN IF NOT EXISTS emails_conflits_suspendus_jusqu_a TIMESTAMPTZ;

-- =====================================================================
-- 19/11/2026 — Nouvelle nature « Frais de notaire » (débours, caisse frais de justice). IMPORT 1/2 : valeur d'enum seule. Idempotent.
ALTER TYPE categorie_depense ADD VALUE IF NOT EXISTS 'frais_notaire';
-- ============ (import 2/2 : après le 1/2) ============
-- 19/11/2026 — « Frais de notaire » : IMPORT 2/2 (après le 1/2) — catalogue de la caisse frais de justice. Idempotent.
ALTER TABLE parametres_cabinet ALTER COLUMN caisse_procedure_categories SET DEFAULT ARRAY[
  'frais_greffe','frais_grosse','frais_consignation','extrait_plumitif','frais_huissier','frais_notaire','frais_diligences',
  'frais_procedure','frais_expedition','timbres_enregistrement','extraits_pieces','traduction','annonces_legales'];
-- Liste déjà enregistrée : on ajoute la nouvelle nature sans toucher aux autres réglages.
UPDATE parametres_cabinet SET caisse_procedure_categories = array_append(caisse_procedure_categories, 'frais_notaire')
 WHERE id = 1 AND caisse_procedure_categories IS NOT NULL AND NOT ('frais_notaire' = ANY(caisse_procedure_categories));

-- =====================================================================
-- 28/11/2026 — Correction des factures émises, même réglées (HT/frais : associés ; TVA : associés + admin générale).
-- Associé-fondateur exclu (décision de l utilisateur). Ajustable dans la Matrice. Idempotent.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'factures.corriger_montant', r IN ('associe')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO NOTHING;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT r, 'factures.corriger_tva', r IN ('associe','admin_general')
FROM unnest(ARRAY['associe','associe_fondateur','of_counsel','collaborateur','avocat_stagiaire','stagiaire','juriste',
                  'admin_general','assistante','comptable','assistant_comptable','admin_it','archiviste']::role_utilisateur[]) AS r
ON CONFLICT (role, action_code) DO NOTHING;

-- =====================================================================
-- 01/12/2026 — Congés, lot 0 : qui a saisi la demande pour une autre personne (NULL = le demandeur lui-même).
-- =====================================================================
ALTER TABLE conges ADD COLUMN IF NOT EXISTS saisi_par UUID REFERENCES utilisateurs(id) ON DELETE SET NULL;

-- =====================================================================
-- 01/12/2026 — Rôle « Agent de liaison » : ses congés et son pointage uniquement (périmètre fermé côté serveur,
-- voir backend/src/rolesLimites.js). IMPORT 1/2 : valeur d'enum seule. Idempotent.
-- =====================================================================
ALTER TYPE role_utilisateur ADD VALUE IF NOT EXISTS 'agent_liaison';
-- IMPORT 2/2 (après le 1/2) : ses droits.
INSERT INTO permissions_role (role, action_code, autorise)
SELECT 'agent_liaison'::role_utilisateur, a.action_code, a.action_code IN ('cabinet.conge.demander','cabinet.presence.pointer')
FROM (SELECT DISTINCT action_code FROM permissions_role) AS a
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;

-- =====================================================================
-- 03/12/2026 — Compteur de congés (lot 1) : report, droit annuel et date à partir de laquelle les départs sont comptés.
-- Réglage réservé aux associés et à l'associé fondateur (ajustable dans la Matrice). Idempotent.
-- =====================================================================
CREATE TABLE IF NOT EXISTS conges_compteurs (
    utilisateur_id UUID PRIMARY KEY REFERENCES utilisateurs(id) ON DELETE CASCADE,
    report_jours   NUMERIC(5,1) NOT NULL DEFAULT 0 CHECK (report_jours >= 0),
    droit_annuel   NUMERIC(5,1) NOT NULL DEFAULT 30 CHECK (droit_annuel >= 0),
    compter_depuis DATE NOT NULL,
    note           TEXT,
    maj_par        UUID REFERENCES utilisateurs(id) ON DELETE SET NULL,
    maj_le         TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'cabinet.conge.regler_soldes', p.role::text IN ('associe','associe_fondateur')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;

-- =====================================================================
-- 04/12/2026 — Confidentialité des honoraires, lot A. Droits « Voir » et « Modifier » les honoraires (ajustables dans la
-- Matrice) et marquage des documents qui les reprennent (lettre de mission, actes avec le montant convenu). Idempotent.
-- =====================================================================
ALTER TABLE documents ADD COLUMN IF NOT EXISTS contient_honoraires BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE documents d SET contient_honoraires = TRUE
WHERE NOT d.contient_honoraires AND (
      d.id IN (SELECT lettre_mission_document_id FROM dossiers WHERE lettre_mission_document_id IS NOT NULL)
   OR d.nom ~* 'lettre.{0,3}de.{0,3}mission'
   OR EXISTS (SELECT 1 FROM modeles_actes m WHERE m.corps LIKE '%dossier_montant_convenu%' AND d.nom LIKE m.nom || ' — %'));
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'honoraires.consulter',
       p.role::text IN ('associe','associe_fondateur','collaborateur','avocat_stagiaire','admin_general','comptable','assistant_comptable')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'honoraires.modifier', p.role::text IN ('associe','associe_fondateur','admin_general')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;

-- =====================================================================
-- 04/12/2026 — Confidentialité des honoraires, lot B : consultation des factures par dossier pour les avocats ;
-- l'associé fondateur consulte et émet ; juristes, assistantes et avocats stagiaires n'émettent plus. Idempotent.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'factures.consulter_dossiers',
       p.role::text IN ('associe','associe_fondateur','collaborateur','avocat_stagiaire','admin_general','comptable','assistant_comptable')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;
INSERT INTO permissions_role (role, action_code, autorise) VALUES
  ('associe_fondateur','factures.consulter',TRUE),
  ('associe_fondateur','factures.creer',TRUE),
  ('collaborateur','factures.creer',TRUE),
  ('juriste','factures.creer',FALSE),
  ('assistante','factures.creer',FALSE),
  ('avocat_stagiaire','factures.creer',FALSE),
  ('stagiaire','factures.creer',FALSE),
  ('collaborateur','factures.paiement.ajouter',FALSE)
ON CONFLICT (role, action_code) DO UPDATE SET autorise = EXCLUDED.autorise;

-- =====================================================================
-- 04/12/2026 — Confidentialité des honoraires, lot C : auteur de la facture et diffusion restreinte. Idempotent.
-- =====================================================================
ALTER TABLE factures ADD COLUMN IF NOT EXISTS emise_par UUID REFERENCES utilisateurs(id) ON DELETE SET NULL;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS diffusion_restreinte BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS restriction_motif TEXT;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS restreinte_par UUID REFERENCES utilisateurs(id) ON DELETE SET NULL;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS restreinte_le TIMESTAMPTZ;
-- Factures déjà émises : auteur repris du journal d'audit.
UPDATE factures f SET emise_par = j.utilisateur_id
FROM journal_audit j
WHERE f.emise_par IS NULL AND j.entite = 'factures' AND j.action = 'creer_facture' AND j.entite_id = f.id;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'factures.restreindre', p.role::text IN ('associe','associe_fondateur')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'factures.voir_restreintes', p.role::text IN ('associe','associe_fondateur','admin_general','comptable','assistant_comptable')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;

-- Devise du montant d'honoraires convenu (21/12/2026) : montant_convenu_xof est exprimé dans cette devise (FCFA par défaut).
ALTER TABLE dossiers ADD COLUMN IF NOT EXISTS montant_convenu_devise CHAR(3) NOT NULL DEFAULT 'XOF' REFERENCES devises(code);

-- Version anglaise (traduction de courtoisie) des factures, 23/12/2026. Idempotente.
-- traduction_en = { "champs": { "<cle>": { "fr": "texte français au moment de la confirmation", "en": "texte anglais" } } }
ALTER TABLE factures ADD COLUMN IF NOT EXISTS traduction_en JSONB;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS traduction_en_validee_le TIMESTAMPTZ;
ALTER TABLE factures ADD COLUMN IF NOT EXISTS traduction_en_validee_par UUID REFERENCES utilisateurs(id);

-- =====================================================================
-- 30/12/2026 — Payeur d'une facture (débiteur différent du client du dossier). NULL = le client lui-même. Idempotent.
-- =====================================================================
ALTER TABLE factures ADD COLUMN IF NOT EXISTS payeur_client_id UUID REFERENCES clients(id);
CREATE INDEX IF NOT EXISTS idx_factures_payeur ON factures(payeur_client_id) WHERE payeur_client_id IS NOT NULL;
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'factures.corriger_payeur', p.role::text IN ('associe','admin_general')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;

-- =====================================================================
-- 31/12/2026 — Informations de paiement imprimées sur une facture : compte_et_mobile (défaut, comportement historique),
-- compte (compte choisi seul) ou aucun. Idempotent.
-- =====================================================================
ALTER TABLE factures ADD COLUMN IF NOT EXISTS affichage_paiement VARCHAR(20) NOT NULL DEFAULT 'compte_et_mobile';
DO $$ BEGIN
  ALTER TABLE factures ADD CONSTRAINT chk_factures_affichage_paiement CHECK (affichage_paiement IN ('compte_et_mobile','compte','aucun'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- =====================================================================
-- 31/12/2026 — Saisie d'un taux de change (dollar, livre) sans facturer : associés et associé fondateur (ajustable dans la Matrice).
-- Idempotent.
-- =====================================================================
INSERT INTO permissions_role (role, action_code, autorise)
SELECT p.role, 'parametres.taux_change.modifier', p.role::text IN ('associe','associe_fondateur')
FROM (SELECT DISTINCT role FROM permissions_role) AS p
ON CONFLICT (role, action_code) DO NOTHING;
