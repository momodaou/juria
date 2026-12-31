import { Injectable } from '@angular/core';
import type { TauxChange } from './devises';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

// Rappels personnels des courriers rédigés dans JURIA (lot 6) : tuile du Tableau de bord et bandeau du registre.
export interface RappelsCourrier {
  a_signer_n: number;
  a_signer_apercu: { id: string; reference: string; objet: string }[];
  brouillons_n: number;
  brouillons_anciens_n: number;
  brouillons_apercu: { id: string; reference: string; objet: string; jours: number }[];
  reserves_n: number;
  jours_ancien: number;
}

export interface DashboardData {
  dossiers_actifs: number;
  dossiers_urgents: number;
  audiences_semaine: number;
  impayes_ttc: number | null; // null si le rôle n'a pas factures.consulter
  heures_mois: number;
  dossiers_sous_seuil_honoraires: number;
  conges_attente: number | null; // null si le rôle n'a pas cabinet.consulter
  dossiers_dormants: number;
  // Discipline de facturation, Bloc B (18/09/2026) — null si le rôle n'a pas factures.consulter.
  dossiers_en_attente_facturation: number | null;
  taux_realisation: number | null; // null si le rôle n'a pas factures.consulter
  // 6 indicateurs de performance (04/09/2026) — tous null si le rôle n'a pas factures.consulter
  ca_mois: number | null;
  ca_tendance_pct: number | null; // null aussi si pas de CA le mois précédent (division par zéro évitée)
  impayes_60j_plus: number | null;
  taux_recouvrement: number | null;
  ca_pole_dominant_nom: string | null;
  ca_pole_dominant_pct: number | null;
  concentration_top5_pct: number | null;
  productivite_mois: number | null;
  recettes_mois: number | null;
  depenses_mois: number | null;
  resultat_mois: number | null;
  delais_a_venir: any[];
  // Aperçus & tendances (07/09/2026) — voir dashboard.js pour le détail des
  // requêtes ; urgents_apercu/audiences_apercu toujours présents (mêmes
  // tuiles publiques), impayes_apercu/ca_historique/impayes_tranches à []/
  // null si factures.consulter absent.
  urgents_apercu: { dossier_id: string; numero: string; intitule: string; jours_restants: number | null }[];
  audiences_apercu: { dossier_id: string; numero: string; titre: string; date_echeance: string }[];
  impayes_apercu: { client_id: string; client: string; montant_ttc: number }[];
  ca_historique: number[] | null;
  impayes_tranches: { j61_90: number; jPlus90: number } | null;
  // "Mes tâches"/"Tâches urgentes" (07/09/2026) — comble le gap "Mes
  // tâches" de la démo HTML de spécification d'origine, jamais construit.
  // mes_taches_* toujours présents (personnel, aucune permission requise) ;
  // taches_urgentes_n reste `null` si le rôle n'a pas cabinet.consulter.
  // « Mes diligences » (25/10/2026) — personnel, toujours présent.
  mes_diligences_n: number;
  mes_diligences_apercu: { id: string; objet: string | null; type_diligence: string; dossier_id: string | null; dossier_numero: string | null; date_diligence: string; statut: string; confiee_par: string | null; nouvelle: boolean }[];
  mes_taches_n: number;
  mes_taches_apercu: { id: string; titre: string; dossier_id: string | null; dossier_numero: string | null; echeance: string | null; priorite: string }[];
  // "Tâches que j'ai confiées" (10/10/2026, Bloc B du diagnostic "instruction
  // avocat -> collaborateur") — symétrique de mes_taches côté donneur
  // d'instruction. Toujours présent (personnel, aucune permission requise).
  taches_confiees_n: number;
  taches_confiees_apercu: { id: string; titre: string; dossier_id: string | null; dossier_numero: string | null; echeance: string | null; priorite: string; responsable: string }[];
  taches_urgentes_n: number | null;
  taches_urgentes_apercu: { id: string; titre: string; dossier_id: string | null; dossier_numero: string | null; echeance: string | null; priorite: string; responsable: string }[];
  // "Dossiers non rentables" (07/09/2026) — marge = facturé HT − dépenses
  // décaissées − rétrocessions liées, voir dashboard.js pour la limitation
  // assumée (pas de coût horaire distinct du taux de facturation). `null`
  // si factures.consulter absent.
  dossiers_non_rentables: number | null;
  non_rentables_apercu: { dossier_id: string; numero: string; intitule: string; marge_ht: number; marge_pct: number }[];
  // "Retours en attente" (24/09/2026) — audiences + diligences dont la date
  // est passée sans résultat/statut définitif (question directe de
  // l'utilisateur : « quelle solution existe-t-il lorsqu'une audience n'a
  // pas eu de retour »). `null` si le rôle n'a pas audiences.consulter.
  retours_manquants_n: number | null;
  retours_manquants_apercu: { type: 'audience' | 'diligence'; id: string; dossier_id: string | null; dossier_numero: string | null; date: string; libelle: string | null }[];
  // "En attente de réenrôlement" (26/09/2026) — dernière audience du dossier
  // à « Avant dire droit » (ADD), qui ne donne aucune date de suite
  // automatique (démarche externe requise). `null` si audiences.consulter absent.
  reenrolement_n: number | null;
  reenrolement_apercu: { dossier_id: string; dossier_numero: string; dossier_intitule: string; date_audience: string }[];
  // "Doublons potentiels" (26/09/2026) — filet de sécurité de l'audit
  // doublons, calculé en direct (pas de job planifié). `null` si
  // parametres.cabinet.modifier absent (réservé direction/admin IT, la
  // tuile agrège des données de plusieurs modules).
  doublons_n: number | null;
  // Dépenses petite caisse engagées, à valider après coup (17/10/2026) — null sans depenses.decision.
  // Courriers reçus sans dossier, à orienter (17/10/2026) — null si rien à orienter pour ce profil.
  // Couleurs de chemise au seuil ou en dessous (20/10/2026) — null si rien à signaler ou sans droit.
  // Espèces encaissées pas encore déposées en banque (20/10/2026) — null si aucune ou sans droit.
  especes_a_deposer: { n: number; montant: number } | null;
  // Fin de la suspension des e-mails de conflit / création de dossier — null si aucune ou sans droit (21/10/2026).
  emails_suspendus_jusqu_a: string | null;
  chemises_stock_bas: { couleur: string; quantite: number; seuil: number }[] | null;
  // Courriers départ (lot 6, 05/11/2026) — personnel ; null si l'utilisateur ne peut ni rédiger ni signer de courrier.
  courriers_depart: RappelsCourrier | null;
  actes_audience_n: number | null;
  actes_sans_date_n: number;
  actes_audience_apercu: { id: string; reference: string; correspondant: string; audience_indiquee: string; audience_heure: string | null; jours_restants: number }[];
  courriers_a_orienter_n: number | null;
  courriers_a_orienter_apercu: { id: string; reference: string; type: string; correspondant: string; date_courrier: string; destinataire: string }[];
  depenses_apres_coup_n: number | null;
  depenses_apres_coup_apercu: { id: string; libelle: string; montant: number; engagee_par: string; engagee_le: string }[];
  doublons_apercu: { categorie: string; dossier_id: string | null; dossier_numero: string | null; description: string; nb: number }[];
  // Clients contractuels / abonnement — ancrage par CLIENT (09/10/2026,
  // revu depuis le 05/10/2026, voir CLAUDE.md/HISTORY.md). `null` si
  // factures.consulter absent. Statut dérivé de la dernière facture
  // réellement émise pour ce client (liée ou non à l'un de ses dossiers),
  // jamais une case à cocher — voir backend/src/abonnements.js.
  abonnements_retard_n: number | null;
  abonnements_retard_apercu: { client_id: string; client: string; prochaine_echeance: string }[];
}

export interface Dossier {
  id: string;
  matiere?: string | null;
  numero: string;
  intitule: string;
  // Ajouté à la liste le 05/09/2026 (diagnostic Facturation) — sert à
  // pré-remplir l'objet d'une facture depuis le dossier choisi.
  objet: string | null;
  statut: string;
  phase: string;
  urgence: string;
  client: string;
  client_id: string;
  responsable: string;
  pro_bono: boolean;
  // Mode d'honoraires du dossier (liste, 24/10/2026) — sert à la colonne unique « Honoraires ».
  mode_honoraires?: string | null;
  code_matiere: string | null;
  couleur_chemise: string | null;
  date_ouverture: string;
  cumul_xof: number | null; // null sans le droit « Voir les honoraires »
  a_facture?: boolean;
  voit_honoraires?: boolean;
  // null pour un dossier non pro bono — le seuil classique a été abandonné
  // le 18/08/2026, seul le volet pro bono reste suivi.
  honoraires_seuil_xof: number | null;
  statut_honoraires: 'sans_honoraires' | 'sous_seuil' | 'atteint' | null;
  // Discipline de facturation, Bloc B (18/09/2026) — null pour un dossier
  // pro bono (autre mécanisme ci-dessus), un mode success_fee/abonnement,
  // un dossier clos/archivé, ou déjà facturé. Voir facturationDiscipline.js.
  statut_facturation: 'en_attente' | 'toujours_pas' | null;
  // Statut de la partie sur l'instance la plus récente (19/09/2026, demande
  // utilisateur) — null si aucune instance enregistrée. instance_degre est
  // nécessaire pour dériver le bon libellé (Demandeur→Appelant→Demandeur au
  // pourvoi selon le degré) ; voir instanceActuelle.js côté backend.
  instance_degre: string | null;
  instance_statut_partie: string | null;
  instance_statut_partie_precision: string | null;
}

export interface ParametresHonoraires {
  frais_procedure_pro_bono_min_xof: number;
  quota_pro_bono_mensuel: number;
  seuil_alerte_vignettes: number;
  petite_caisse_plafond_depense: number | null;
  seuil_justificatif_decaissement: number;
  petite_caisse_categories: string[];
  caisse_procedure_plafond_depense: number;
  caisse_procedure_categories: string[];
}

// Identité du cabinet (en-tête facture/acte) — 28/08/2026, facture PDF enrichie.
export interface ParametresCabinet {
  raison_sociale: string;
  forme: string | null;
  adresse: string | null;
  telephone: string | null;
  email: string | null;
  nif: string | null;
  rccm: string | null;
  compte_carpa: string | null;
  mentions_legales: string | null;
}

export interface MoyenPaiement {
  code: string;
  libelle: string;
  famille: string;
  frais: boolean;
  champs: { cle: string; libelle: string; type: 'texte' | 'date' | 'tel'; requis: boolean }[];
}

export interface CompteBancaire {
  id: string;
  intitule: string;
  type: string;
  banque: string | null;
  numero: string | null;
  operateur: string | null;
  telephone?: string | null;
  afficher_sur_factures?: boolean;
  actif: boolean;
  code_banque?: string | null;
  code_guichet?: string | null;
  cle_rib?: string | null;
  iban?: string | null;
  bic?: string | null;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly base = environment.apiUrl;

  constructor(private http: HttpClient) {}

  dashboard(): Observable<DashboardData> {
    return this.http.get<DashboardData>(`${this.base}/api/dashboard`);
  }

  dashboardDetail(type: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/dashboard/detail/${type}`);
  }

  // filtres.statut/responsable/masquer_archives (20/08/2026, diagnostic
  // utilisateur) — le backend les acceptait déjà, jamais exposés à l'écran.
  // filtres.client_id (06/09/2026, navigation inter-modules) — idem.
  dossiers(recherche = '', filtres: { statut?: string; responsable?: string; masquer_archives?: boolean; client_id?: string } = {}): Observable<Dossier[]> {
    const params = new URLSearchParams();
    if (recherche) params.set('q', recherche);
    if (filtres.statut) params.set('statut', filtres.statut);
    if (filtres.responsable) params.set('responsable', filtres.responsable);
    if (filtres.masquer_archives) params.set('masquer_archives', 'true');
    if (filtres.client_id) params.set('client_id', filtres.client_id);
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<Dossier[]>(`${this.base}/api/dossiers${q}`);
  }

  // Liste des dossiers triée et paginée par 200 (18/11/2026) : { lignes, total }.
  dossiersTries(recherche: string, filtres: { statut?: string; responsable?: string; masquer_archives?: boolean; client_id?: string },
                tri: string, sens: 'asc' | 'desc', decalage = 0): Observable<{ lignes: Dossier[]; total: number }> {
    const params = new URLSearchParams();
    if (recherche) params.set('q', recherche);
    if (filtres.statut) params.set('statut', filtres.statut);
    if (filtres.responsable) params.set('responsable', filtres.responsable);
    if (filtres.masquer_archives) params.set('masquer_archives', 'true');
    if (filtres.client_id) params.set('client_id', filtres.client_id);
    params.set('tri', tri); params.set('sens', sens); params.set('avec_total', '1');
    if (decalage) params.set('decalage', String(decalage));
    return this.http.get<{ lignes: Dossier[]; total: number }>(`${this.base}/api/dossiers?${params.toString()}`);
  }

  dossier(id: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/dossiers/${id}`);
  }

  dossierEvenements(id: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/dossiers/${id}/evenements`);
  }
  // Dossiers connexes (10/10/2026, même client ou même partie adverse,
  // calculé à la volée — voir CLAUDE.md/HISTORY.md).
  // Dossiers liés (14/11/2026)
  dossierLiens(id: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/dossiers/${id}/liens`);
  }
  lierDossier(id: string, payload: { dossier_id: string; relation: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${id}/liens`, payload);
  }
  delierDossier(id: string, lienId: string): Observable<any> {
    return this.http.delete(`${this.base}/api/dossiers/${id}/liens/${lienId}`);
  }
  dossierConnexes(id: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/dossiers/${id}/connexes`);
  }
  // Historique des audiences du dossier (11/09/2026, gap comblé — voir
  // CLAUDE.md/HISTORY.md).
  dossierAudiences(id: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/dossiers/${id}/audiences`);
  }

  // `vueClient` (28/09/2026) : true depuis l'aperçu Portail client — ne
  // renvoie alors que les documents au niveau de confidentialité par
  // défaut (voir confidentialiteDocuments.js côté backend).
  dossierDocuments(id: string, vueClient = false): Observable<any[]> {
    const q = vueClient ? '?vue=client' : '';
    return this.http.get<any[]>(`${this.base}/api/dossiers/${id}/documents${q}`);
  }

  // GED — téléverser une pièce dans un dossier
  televerserDocument(dossierId: string, fichier: File, meta: { categorie?: string; confidentialite?: string; nom?: string } = {}): Observable<any> {
    const fd = new FormData();
    fd.append('fichier', fichier);
    if (meta.nom && meta.nom.trim()) fd.append('nom', meta.nom.trim());
    fd.append('dossier_id', dossierId);
    if (meta.categorie) fd.append('categorie', meta.categorie);
    if (meta.confidentialite) fd.append('confidentialite', meta.confidentialite);
    return this.http.post<any>(`${this.base}/api/documents`, fd);
  }

  // GED — télécharger une pièce (renvoie un blob authentifié)
  telechargerDocument(id: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/documents/${id}/download`, { responseType: 'blob' });
  }
  // 14/10/2026 — pièce d'un courrier déposée avant qu'un dossier n'existe
  // (voir courriers.js, POST /:id/document) — migrée automatiquement dans
  // la GED (telechargerDocument ci-dessus) dès qu'un dossier est rattaché.
  telechargerFichierBrutCourrier(courrierId: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/courriers/${courrierId}/fichier-brut`, { responseType: 'blob' });
  }
  // GED — supprimer une pièce (28/08/2026, gap comblé : aucune route n'existait)
  supprimerDocument(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/api/documents/${id}`);
  }
  // GED — renommer une pièce (nom affiché ; l'extension reste celle du fichier)
  renommerDocument(id: string, nom: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/documents/${id}/nom`, { nom });
  }
  // GED — modifier la confidentialité d'un document après coup (03/10/2026,
  // gap comblé : jusqu'ici réglable seulement au téléversement).
  changerConfidentialiteDocument(id: string, confidentialite: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/documents/${id}/confidentialite`, { confidentialite });
  }

  creerDossier(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers`, payload);
  }

  // 09/10/2026 — audit doublons, même patron que verifierDoublonClient (gap
  // comblé : la création d'un dossier lui-même n'avait jamais été couverte
  // par l'audit doublons du 26/09/2026).
  verifierDoublonDossier(clientId: string, codeMatiere?: string, adverses?: string): Observable<any[]> {
    const params = new URLSearchParams({ client_id: clientId });
    if (codeMatiere) params.set('code_matiere', codeMatiere);
    if (adverses) params.set('adverses', adverses);
    return this.http.get<any[]>(`${this.base}/api/dossiers/verifier-doublon?${params.toString()}`);
  }

  majDossier(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/dossiers/${id}`, payload);
  }

  supprimerDossier(id: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/dossiers/${id}`);
  }

  // Discipline de facturation — Bloc A (18/09/2026) : suivi du retour
  // signé de la lettre de mission, purement informatif.
  marquerRetourLettreMission(id: string, retourLe?: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/dossiers/${id}/lettre-mission-retour`, { retour_le: retourLe });
  }

  // 21/09/2026 — gap comblé : pro_bono était exclu de majDossier() (voir
  // commentaire backend) sans aucun autre moyen de le corriger après
  // création. Route dédiée, mêmes contrôles (permission/quota) qu'à la
  // création.
  basculerProBono(id: string, proBono: boolean): Observable<any> {
    return this.http.put<any>(`${this.base}/api/dossiers/${id}/pro-bono`, { pro_bono: proBono });
  }

  // Instances (19/08/2026) — 1re instance / appel / cassation… d'un dossier.
  ajouterInstance(dossierId: string, payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${dossierId}/instances`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonInstance(dossierId: string, degre: string, juridiction?: string): Observable<any[]> {
    const params = new URLSearchParams({ degre });
    if (juridiction) params.set('juridiction', juridiction);
    return this.http.get<any[]>(`${this.base}/api/dossiers/${dossierId}/instances/verifier-doublon?${params.toString()}`);
  }
  majInstance(dossierId: string, instanceId: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/dossiers/${dossierId}/instances/${instanceId}`, payload);
  }
  retirerInstanceDossier(dossierId: string, instanceId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/dossiers/${dossierId}/instances/${instanceId}`);
  }

  // Clients additionnels sur un dossier (18/08/2026) — un même dossier peut
  // comporter plusieurs identités clientes en plus du client principal.
  ajouterClientDossier(dossierId: string, clientId: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${dossierId}/clients`, { client_id: clientId });
  }
  retirerClientDossier(dossierId: string, clientId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/dossiers/${dossierId}/clients/${clientId}`);
  }

  // Parties adverses (20/08/2026) — rectification après la création.
  ajouterPartieDossier(dossierId: string, payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${dossierId}/parties`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonPartie(dossierId: string, role: string, denomination: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/dossiers/${dossierId}/parties/verifier-doublon?role=${role}&denomination=${encodeURIComponent(denomination)}`);
  }
  majPartieDossier(dossierId: string, partieId: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/dossiers/${dossierId}/parties/${partieId}`, payload);
  }
  retirerPartieDossier(dossierId: string, partieId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/dossiers/${dossierId}/parties/${partieId}`);
  }

  // Intervenant(s) sur un dossier (12/09/2026) — distinct du responsable
  // (réservé aux avocats) : n'importe quel statut, pluralité libre.
  ajouterIntervenant(dossierId: string, payload: { utilisateur_id: string; role_dossier?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${dossierId}/intervenants`, payload);
  }
  supprimerIntervenant(dossierId: string, utilisateurId: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/api/dossiers/${dossierId}/intervenants/${utilisateurId}`);
  }

  clients(recherche = '', kyc = ''): Observable<any[]> {
    const params = new URLSearchParams();
    if (recherche) params.set('q', recherche);
    if (kyc) params.set('kyc', kyc);
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/clients${q}`);
  }

  client(id: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/clients/${id}`);
  }

  creerClient(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/clients`, payload);
  }

  // Contrôle de doublon avant création (20/08/2026, diagnostic utilisateur) —
  // ne bloque rien, signale seulement une correspondance RCCM/NIF/nom déjà
  // en base pour laisser l'utilisateur confirmer ou aller sur la fiche
  // existante plutôt que de créer un doublon silencieux.
  verifierDoublonClient(payload: { type: string; denomination?: string; prenom?: string; nom?: string; rccm?: string; nif?: string }): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(payload).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    return this.http.get<any[]>(`${this.base}/api/clients/verifier-doublon?${params.toString()}`);
  }

  // Personnes/entités liées (20/08/2026) — bénéficiaires effectifs, filiales,
  // dirigeants… (table déjà en base, jusqu'ici inaccessible depuis l'écran).
  ajouterLienClient(clientId: string, payload: { lie_a_id: string; nature: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/clients/${clientId}/liens`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonLien(clientId: string, lieAId: string, nature: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/clients/${clientId}/liens/verifier-doublon?lie_a_id=${lieAId}&nature=${encodeURIComponent(nature)}`);
  }
  retirerLienClient(clientId: string, lienId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/clients/${clientId}/liens/${lienId}`);
  }

  majClient(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/clients/${id}`, payload);
  }

  supprimerClient(id: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/clients/${id}`);
  }

  kycAlertes(jours = 30): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/clients/kyc/alertes?jours=${jours}`);
  }

  // KYC — pièces d'identité / documents rattachés au client
  ajouterPieceKyc(clientId: string, libelle: string, dateExpiration: string | null, fichier: File | null): Observable<any> {
    const fd = new FormData();
    fd.append('libelle', libelle);
    if (dateExpiration) fd.append('date_expiration', dateExpiration);
    if (fichier) fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/clients/${clientId}/kyc-pieces`, fd);
  }

  telechargerPieceKyc(clientId: string, pieceId: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/clients/${clientId}/kyc-pieces/${pieceId}/download`, { responseType: 'blob' });
  }

  supprimerPieceKyc(clientId: string, pieceId: string): Observable<any> {
    return this.http.delete(`${this.base}/api/clients/${clientId}/kyc-pieces/${pieceId}`);
  }

  // Registre des originaux confiés
  originaux(filtres: { client_id?: string; dossier_id?: string; restitue?: boolean } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    if (filtres.client_id) params.set('client_id', filtres.client_id);
    if (filtres.dossier_id) params.set('dossier_id', filtres.dossier_id);
    if (filtres.restitue !== undefined) params.set('restitue', String(filtres.restitue));
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/originaux${q}`);
  }

  creerOriginal(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/originaux`, payload);
  }

  restituerOriginal(id: string, restitueA: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/originaux/${id}/restituer`, { restitue_a: restitueA });
  }

  // Listes de valeurs paramétrables (nomenclatures)
  listesValeurs(domaine: string): Observable<{ code: string; libelle: string }[]> {
    return this.http.get<{ code: string; libelle: string }[]>(`${this.base}/api/listes-valeurs?domaine=${domaine}`);
  }

  // Codes matière (Guide de référencement des dossiers, 19/08/2026) —
  // référentiel type+matière+couleur de chemise, pilote la référence.
  codesMatiere(pole?: string): Observable<{ code: string; type: string; libelle: string; couleur: string }[]> {
    const q = pole ? `?pole=${pole}` : '';
    return this.http.get<any[]>(`${this.base}/api/dossiers/meta/codes-matiere${q}`);
  }

  // Clients contractuels / abonnement — ancrage par CLIENT (09/10/2026,
  // revu depuis le 05/10/2026, voir CLAUDE.md/HISTORY.md) — registre des
  // clients sous convention-cadre, gardé par factures.consulter (même
  // permission que le reste des données financières agrégées).
  clientsAbonnements(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/clients/meta/abonnements`);
  }
  // Configure/corrige/retire la convention-cadre d'un client (périodicité +
  // date d'ancrage + montant convenu facultatif) — PUT dédié (clients.
  // modifier), distinct du PUT général réservé à l'identité/KYC.
  majAbonnementClient(id: string, payload: { abonnement_periodicite?: string | null; abonnement_prochaine_facturation?: string | null; montant_convenu?: number | null }): Observable<any> {
    return this.http.put<any>(`${this.base}/api/clients/${id}/abonnement`, payload);
  }

  // Contrôle des conflits : renvoie { id, resultat, details, message }
  conflictCheck(payload: { intitule_projet?: string; noms: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/conflict-checks`, payload);
  }

  decisionConflit(id: string, payload: { decision: string; motif?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/conflict-checks/${id}/decision`, payload);
  }

  // Registre des conflits en attente (13/10/2026) — décider à distance,
  // depuis son propre compte, sans être sur l'écran du collaborateur
  // bloqué. Réservé aux titulaires de conflits.decision (403 sinon).
  conflitsEnAttente(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/conflict-checks`);
  }

  // Retirer une entrée du registre sans décision (13/10/2026 après-midi) —
  // abandon/doublon, aucun lien avec les dossiers (voir conflicts.js).
  supprimerConflit(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/api/conflict-checks/${id}`);
  }

  // Panneau personnel « Vos contrôles de conflit » (13/10/2026) — tous
  // MES contrôles encore pertinents (en attente ou décidés non acquittés),
  // quel que soit leur nombre (contrairement au localStorage, limité au
  // dernier). Voir ouverture.component.ts.
  mesControlesConflit(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/conflict-checks/mes-controles`);
  }

  marquerConflitVu(id: string): Observable<void> {
    return this.http.post<void>(`${this.base}/api/conflict-checks/${id}/vu`, {});
  }

  // État d'un contrôle précis (13/10/2026) — utilisé pour restaurer l'écran
  // du créateur après un rafraîchissement (voir ouverture.component.ts).
  conflitCheckEtat(id: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/conflict-checks/${id}`);
  }

  // Temps
  tempsDossier(dossierId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/temps?dossier_id=${dossierId}`);
  }
  // Temps facturables pas encore rattachés à une facture (voir "Facturer les
  // temps" dans l'écran Facturation).
  tempsNonFactures(dossierId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/temps?dossier_id=${dossierId}&non_factures=true`);
  }
  creerTemps(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/temps`, payload);
  }

  // Factures & paiements
  factures(statut = '', filtres: { dossier_id?: string; client_id?: string; etat?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    if (statut) params.set('statut', statut);
    if (filtres.etat) params.set('etat', filtres.etat);
    if (filtres.dossier_id) params.set('dossier_id', filtres.dossier_id);
    if (filtres.client_id) params.set('client_id', filtres.client_id);
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/factures${q}`);
  }
  encaissements(f: { mode?: string; debut?: string; fin?: string } = {}): Observable<any> {
    const params = new URLSearchParams();
    if (f.mode) params.set('mode', f.mode);
    if (f.debut) params.set('debut', f.debut);
    if (f.fin) params.set('fin', f.fin);
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any>(`${this.base}/api/factures/encaissements${q}`);
  }
  facturesImpayees(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/factures/impayees`);
  }
  creerFacture(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/factures`, payload);
  }
  ajouterPaiement(id: string, payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/factures/${id}/paiements`, payload);
  }
  paiementsFacture(id: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/factures/${id}/paiements`);
  }
  // Moyens d'encaissement et leurs références (20/10/2026) — catalogue unique servi par le serveur.
  moyensPaiement(): Observable<MoyenPaiement[]> { return this.http.get<MoyenPaiement[]>(`${this.base}/api/factures/moyens-paiement`); }
  comptesPourMoyen(code: string): Observable<{ id: string; intitule: string }[]> {
    return this.http.get<{ id: string; intitule: string }[]>(`${this.base}/api/factures/moyens-paiement/${code}/comptes`);
  }
  // Suspension temporaire des e-mails de conflit et de création de dossier (21/10/2026).
  emailsDossiers(): Observable<{ suspendu: boolean; jusqu_a: string | null; conflits_suspendu?: boolean; conflits_jusqu_a?: string | null }> {
    return this.http.get<{ suspendu: boolean; jusqu_a: string | null; conflits_suspendu?: boolean; conflits_jusqu_a?: string | null }>(`${this.base}/api/parametres/emails-dossiers`);
  }
  majEmailsDossiers(body: { heures?: number; reactiver?: boolean }): Observable<{ suspendu: boolean; jusqu_a: string | null; conflits_suspendu?: boolean; conflits_jusqu_a?: string | null }> {
    return this.http.put<{ suspendu: boolean; jusqu_a: string | null; conflits_suspendu?: boolean; conflits_jusqu_a?: string | null }>(`${this.base}/api/parametres/emails-dossiers`, body);
  }
  // Suspension des seuls e-mails de conflit (18/11/2026).
  majEmailsConflits(body: { heures?: number; reactiver?: boolean }): Observable<{ suspendu: boolean; jusqu_a: string | null; conflits_suspendu?: boolean; conflits_jusqu_a?: string | null }> {
    return this.http.put<{ suspendu: boolean; jusqu_a: string | null; conflits_suspendu?: boolean; conflits_jusqu_a?: string | null }>(`${this.base}/api/parametres/emails-conflits`, body);
  }
  // Fonds de tiers — compte CARPA (20/10/2026).
  fondsTiersSoldes(): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/fonds-tiers/soldes`); }
  fondsTiersMouvements(clientId?: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/fonds-tiers/mouvements${clientId ? '?client_id=' + clientId : ''}`);
  }
  fondsTiersComptes(): Observable<{ id: string; intitule: string }[]> { return this.http.get<{ id: string; intitule: string }[]>(`${this.base}/api/fonds-tiers/comptes`); }
  fondsTiersMoyens(sens: 'reception' | 'reversement'): Observable<MoyenPaiement[]> { return this.http.get<MoyenPaiement[]>(`${this.base}/api/fonds-tiers/moyens/${sens}`); }
  enregistrerFondsTiers(type: 'receptions' | 'reversements' | 'imputations', body: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/fonds-tiers/${type}`, body);
  }
  annulerFondsTiers(id: string, motif: string): Observable<any> { return this.http.post<any>(`${this.base}/api/fonds-tiers/${id}/annuler`, { motif }); }
  // Moyens de décaissement des dépenses (20/10/2026).
  moyensDecaissement(): Observable<MoyenPaiement[]> { return this.http.get<MoyenPaiement[]>(`${this.base}/api/depenses/moyens-paiement`); }
  comptesPourDecaissement(code: string): Observable<{ id: string; intitule: string }[]> {
    return this.http.get<{ id: string; intitule: string }[]>(`${this.base}/api/depenses/moyens-paiement/${code}/comptes`);
  }
  especesADeposer(): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/factures/especes-a-deposer`); }
  deposerEspeces(paiementId: string, body: { compte_id: string; date_depot?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/factures/paiements/${paiementId}/depot`, body);
  }
  // Correction d'un paiement déjà enregistré (montant, date, moyen, compte, références, frais).
  modifierPaiement(factureId: string, paiementId: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/factures/${factureId}/paiements/${paiementId}`, payload);
  }
  supprimerPaiement(factureId: string, paiementId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/factures/${factureId}/paiements/${paiementId}`);
  }

  annulerFacture(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/factures/${id}/annuler`, {});
  }
  // Correction d'une facture émise avant tout règlement (05/09/2026,
  // diagnostic Facturation) — voir PUT /api/factures/:id.
  modifierFacture(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/factures/${id}`, payload);
  }
  // Support « papier numérique » de la facture (25/08/2026) — généré à la
  // volée, pas stocké en GED (voir facturePdf.js).
  telechargerFacturePdf(id: string, langue: 'fr' | 'en' = 'fr'): Observable<Blob> {
    return this.http.get(`${this.base}/api/factures/${id}/pdf${langue === 'en' ? '?langue=en' : ''}`, { responseType: 'blob' });
  }
  // Version anglaise (traduction de courtoisie, 23/12/2026) : textes libres à traduire, confirmation par un utilisateur.
  factureTraductionEn(id: string): Observable<any> { return this.http.get(`${this.base}/api/factures/${id}/traduction-en`); }
  brouillonTraductionEn(id: string): Observable<any> { return this.http.post(`${this.base}/api/factures/${id}/traduction-en/brouillon`, {}); }
  confirmerTraductionEn(id: string, champs: Record<string, string>): Observable<any> {
    return this.http.put(`${this.base}/api/factures/${id}/traduction-en`, { champs });
  }

  // Échéancier / délais — dossierId (06/09/2026, navigation inter-modules).
  evenements(dossierId?: string): Observable<any[]> {
    const q = dossierId ? `?dossier_id=${dossierId}` : '';
    return this.http.get<any[]>(`${this.base}/api/evenements${q}`);
  }
  creerEvenement(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/evenements`, payload);
  }
  majEvenement(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/evenements/${id}`, payload);
  }
  statutEvenement(id: string, statut: 'traite' | 'annule'): Observable<any> {
    return this.http.post<any>(`${this.base}/api/evenements/${id}/statut`, { statut });
  }

  // Échéances administratives du cabinet (fiscal/social/ordinal…), sans
  // dossier (11/09/2026 — gap comblé, voir CLAUDE.md/HISTORY.md).
  echeancesAdministratives(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/echeances-administratives`);
  }
  creerEcheanceAdmin(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/echeances-administratives`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonEcheanceAdmin(libelle: string, categorie?: string): Observable<any[]> {
    const params = new URLSearchParams({ libelle });
    if (categorie) params.set('categorie', categorie);
    return this.http.get<any[]>(`${this.base}/api/echeances-administratives/verifier-doublon?${params.toString()}`);
  }
  // montantDecaisse (11/09/2026, optionnel) : si fourni, crée la dépense
  // réellement payée dans Dépenses & caisse et la lie à cette échéance.
  traiterEcheanceAdmin(id: string, montantDecaisse?: number | null): Observable<any> {
    return this.http.post<any>(`${this.base}/api/echeances-administratives/${id}/traiter`, montantDecaisse ? { montant_decaisse: montantDecaisse } : {});
  }
  // Correction manuelle (11/09/2026, gap comblé — voir CLAUDE.md/HISTORY.md).
  modifierEcheanceAdmin(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/echeances-administratives/${id}`, payload);
  }
  supprimerEcheanceAdmin(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/api/echeances-administratives/${id}`);
  }

  // Tâches
  taches(params = ''): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/taches${params}`);
  }
  creerTache(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/taches`, payload);
  }
  majTache(id: string, statut: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/taches/${id}`, { statut });
  }
  majDetailsTache(id: string, payload: { titre?: string; echeance?: string | null; responsable_id?: string; priorite?: string; description?: string | null }): Observable<any> {
    return this.http.put<any>(`${this.base}/api/taches/${id}/details`, payload);
  }

  validerTache(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/taches/${id}/valider`, {});
  }

  // Annuaire interne — par défaut, comptes actifs seulement ; passer
  // explicitement `null` pour tous les comptes (y compris désactivés).
  // ⚠️ Piège corrigé le 04/09/2026 : un paramètre optionnel valant
  // `undefined` déclenche TOUJOURS sa valeur par défaut en JS/TS, même si
  // l'appelant passe `undefined` explicitement — impossible de distinguer
  // « argument omis » de « undefined explicite » avec ce mécanisme. `null`
  // est un sentinel distinct qui ne peut jamais être confondu avec une
  // omission. Bug réel qui en résultait : dans l'écran Accès & permissions,
  // un compte désactivé disparaissait purement et simplement de la liste au
  // moindre rechargement (la liste rechargeait avec le filtre "actifs
  // seulement" au lieu d'aucun filtre), rendant impossible sa réactivation
  // sans passer par l'API directement.
  utilisateurs(actifsSeuls: boolean | null = true): Observable<any[]> {
    const q = actifsSeuls === null ? '' : `?actif=${actifsSeuls}`;
    return this.http.get<any[]>(`${this.base}/api/utilisateurs${q}`);
  }

  // Fil du dossier (communications)
  dossierCommunications(dossierId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/communications?dossier_id=${dossierId}`);
  }
  creerCommunication(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/communications`, payload);
  }

  // Rôle d'audience
  roleAudience(semaine?: string): Observable<any> {
    const q = semaine ? `?semaine=${semaine}` : '';
    return this.http.get<any>(`${this.base}/api/roles-audience${q}`);
  }
  ajouterLigneRole(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/roles-audience/lignes`, payload);
  }
  // 26/09/2026 — audit doublons : signale (sans jamais bloquer) une
  // audience déjà programmée pour ce dossier ce jour-là, même patron que
  // verifierDoublonClient.
  verifierDoublonAudience(dossierId: string, datePrevue: string): Observable<{ audience_id: string; juridiction: string | null; type: string; heure: string | null }[]> {
    return this.http.get<any[]>(`${this.base}/api/roles-audience/verifier-doublon?dossier_id=${dossierId}&date_prevue=${datePrevue}`);
  }
  validerRole(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/roles-audience/${id}/valider`, {});
  }
  diffuserRole(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/roles-audience/${id}/diffuser`, {});
  }
  renvoyerRole(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/roles-audience/${id}/renvoyer`, {});
  }
  // 23/09/2026 — remplace l'impression HTML/navigateur par un vrai PDF
  // généré côté serveur (rolePdf.js), même patron que telechargerFacturePdf.
  telechargerRolePdf(id: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/roles-audience/${id}/pdf`, { responseType: 'blob' });
  }
  // 24/10/2026 — État mensuel des charges (préparé par l'admin/comptable, décidé par les associés).
  modelesCharges(inactifs = false): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/charges/modeles${inactifs ? '?inactifs=true' : ''}`); }
  enregistrerModeleCharge(payload: any, id?: string): Observable<any> {
    return id ? this.http.put<any>(`${this.base}/api/charges/modeles/${id}`, payload) : this.http.post<any>(`${this.base}/api/charges/modeles`, payload);
  }
  retirerModeleCharge(id: string): Observable<any> { return this.http.delete(`${this.base}/api/charges/modeles/${id}`); }
  etatsCharges(): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/charges/etats`); }
  etatCharges(id: string): Observable<any> { return this.http.get<any>(`${this.base}/api/charges/etats/${id}`); }
  creerEtatCharges(mois: string): Observable<any> { return this.http.post<any>(`${this.base}/api/charges/etats`, { mois }); }
  ajouterLigneCharge(etatId: string, payload: any): Observable<any> { return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/lignes`, payload); }
  modifierLigneCharge(etatId: string, ligneId: string, payload: any): Observable<any> { return this.http.put<any>(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}`, payload); }
  corrigerLigneCharge(etatId: string, ligneId: string, payload: any): Observable<any> { return this.http.put<any>(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/correction`, payload); }
  annulerDecisionLigneCharge(etatId: string, ligneId: string, motif: string): Observable<any> { return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/annuler-decision`, { motif }); }
  supprimerLigneCharge(etatId: string, ligneId: string): Observable<any> { return this.http.delete(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}`); }
  // Justificatifs d'une ligne de l'état (28/10/2026) et décision groupée.
  piecesLigneCharge(etatId: string, ligneId: string): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/pieces`); }
  ajouterPieceLigneCharge(etatId: string, ligneId: string, type: string, fichier: File): Observable<any> {
    const fd = new FormData(); fd.append('type', type); fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/pieces`, fd);
  }
  telechargerPieceLigneCharge(etatId: string, ligneId: string, pieceId: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/pieces/${pieceId}/fichier`, { responseType: 'blob' });
  }
  retirerPieceLigneCharge(etatId: string, ligneId: string, pieceId: string): Observable<any> {
    return this.http.delete(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/pieces/${pieceId}`);
  }
  approuverToutEtatCharges(etatId: string, payload: { mode_paiement?: string | null; compte_id?: string | null }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/approuver-tout`, payload);
  }
  completerEtatCharges(etatId: string): Observable<any> { return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/completer`, {}); }
  actionEtatCharges(etatId: string, action: 'soumettre' | 'rouvrir' | 'cloturer'): Observable<any> { return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/${action}`, {}); }
  decisionLigneCharge(etatId: string, ligneId: string, payload: any): Observable<any> { return this.http.post<any>(`${this.base}/api/charges/etats/${etatId}/lignes/${ligneId}/decision`, payload); }
  telechargerEtatChargesPdf(etatId: string): Observable<Blob> { return this.http.get(`${this.base}/api/charges/etats/${etatId}/pdf`, { responseType: 'blob' }); }
  motifsRenvoi(): Observable<{ id: string; libelle: string }[]> {
    return this.http.get<{ id: string; libelle: string }[]>(`${this.base}/api/roles-audience/motifs-renvoi`);
  }
  retourAudience(audienceId: string, payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/roles-audience/audiences/${audienceId}/retour`, payload);
  }
  // 24/09/2026 — corrige un retour déjà saisi (date de renvoi/motif erronés).
  // Distincte de retourAudience() ci-dessus (1re saisie uniquement, refusée
  // en double par le serveur) — voir CLAUDE.md pour le détail.
  corrigerRetourAudience(audienceId: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/roles-audience/audiences/${audienceId}/retour`, payload);
  }
  // 21/09/2026 — gap comblé : corrige une audience (date/heure/juridiction/
  // type/avocat), jamais le résultat (réservé à retourAudience ci-dessus).
  // Appelable depuis le Rôle d'audience ET depuis le panneau Audiences de
  // la fiche dossier — même audience_id des deux côtés.
  majAudience(audienceId: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/roles-audience/audiences/${audienceId}`, payload);
  }
  // 26/09/2026 — retire une ligne en doublon/erronée du rôle (bloqué côté
  // serveur si un retour est déjà saisi ou si une suite a déjà été chaînée).
  retirerAudience(audienceId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/roles-audience/audiences/${audienceId}`);
  }
  // 26/09/2026 — joint le document de la décision (jugement/arrêt/
  // ordonnance) à l'audience où elle a été rendue (categorie GED "decision").
  joindreDecisionAudience(audienceId: string, fichier: File): Observable<{ decision_document_id: string; nom: string; type_mime: string }> {
    const form = new FormData();
    form.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/roles-audience/audiences/${audienceId}/decision-document`, form);
  }

  // Diligences (11/09/2026) — planning des rendez-vous/démarches de
  // terrain, distinct du rôle hebdomadaire d'audience.
  diligences(filtres: { dossier_id?: string; statut?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, v); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/diligences${q}`);
  }
  creerDiligence(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/diligences`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonDiligence(payload: { dossier_id?: string; date_diligence: string; type_diligence?: string }): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(payload).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    return this.http.get<any[]>(`${this.base}/api/diligences/verifier-doublon?${params.toString()}`);
  }
  majStatutDiligence(id: string, statut: string, observations?: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/diligences/${id}/statut`, { statut, observations });
  }

  // Bouton « Relancer » (07/11/2026) : notifie la personne chargée de l'action (centre de notifications)
  relancerTache(id: string, mot?: string, email = false): Observable<any> {
    return this.http.post<any>(`${this.base}/api/taches/${id}/relancer`, { mot, email });
  }
  relancerDiligence(id: string, mot?: string, email = false): Observable<any> {
    return this.http.post<any>(`${this.base}/api/diligences/${id}/relancer`, { mot, email });
  }
  // « Relancer les associés » (revue du 12/11/2026) : le créateur seul ; une relance remplace la ligne ; case e-mail décochée par défaut.
  relancerAssociesConflit(id: string, email = false): Observable<any> {
    return this.http.post<any>(`${this.base}/api/conflict-checks/${id}/relancer-associes`, { email });
  }
  // Réglages personnels de notification (12/11/2026) : l'e-mail en plus seulement, jamais la cloche.
  preferencesNotifications(): Observable<any> { return this.http.get<any>(`${this.base}/api/notifications/preferences`); }
  enregistrerPreferencesNotifications(v: { recap_lundi?: boolean; recap_quotidien?: boolean; email_urgence?: boolean }): Observable<any> {
    return this.http.put<any>(`${this.base}/api/notifications/preferences`, v);
  }
  relancerAssociesDepense(id: string, email = false): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/${id}/relancer-associes`, { email });
  }

  // Registre du courrier
  courriers(filtres: { sens?: string; type?: string; dossier_id?: string; statut?: string; q?: string; en_attente_numerisation?: string; mes?: string; orientation?: string; numeros_reserves?: string; etat?: string; moi?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, v); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/courriers${q}`);
  }
  courrier(id: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/courriers/${id}`);
  }
  // Parcours « Acte reçu avec audience », étape 1 (06/11/2026) : dépôt de l'acte + avocat désigné, en une seule requête.
  deposerActeAudience(fd: FormData): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/acte-audience`, fd);
  }
  habitudesActe(client?: string): Observable<any> { return this.http.get<any>(`${this.base}/api/courriers/acte-audience/habitudes`, { params: client ? { client } : {} }); }
  corrigerActe(id: string, payload: any): Observable<any> { return this.http.put<any>(`${this.base}/api/courriers/${id}/acte-audience`, payload); }
  remplacerFichierActe(id: string, fichier: File): Observable<any> { const fd = new FormData(); fd.append('fichier', fichier); return this.http.post<any>(`${this.base}/api/courriers/${id}/acte-fichier`, fd); }
  retirerFichierActe(id: string): Observable<any> { return this.http.delete<any>(`${this.base}/api/courriers/${id}/acte-fichier`); }
  annulerActe(id: string, motif: string): Observable<any> { return this.http.post<any>(`${this.base}/api/courriers/${id}/annuler-acte`, { motif }); }
  dossiersSugeresActe(id: string): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/courriers/${id}/dossiers-suggeres`); }
  programmerAudienceActe(id: string, payload: any): Observable<any> { return this.http.post<any>(`${this.base}/api/courriers/${id}/programmer-audience`, payload); }
  creerCourrier(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers`, payload);
  }
  // Réservation d'un numéro de courrier départ avant la rédaction de la lettre (04/11/2026).
  reserverNumeroCourrier(payload: { dossier_id?: string | null; correspondant?: string; objet?: string; type?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/reserver-numero`, payload);
  }
  annulerNumeroCourrier(id: string, motif: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/annuler-numero`, { motif });
  }
  // Acte reçu sans dossier : orientation puis imputation avec instructions (17/10/2026).
  orienterCourrier(id: string, payload: { decision: string; dossier_id?: string; motif?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/orienter`, payload);
  }
  imputerCourrier(id: string, payload: { imputation_id: string; instructions: string; echeance?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/imputer`, payload);
  }
  majStatutCourrier(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/courriers/${id}/statut`, payload);
  }
  // Correction des champs de base d'un courrier déjà enregistré (28/09/2026).
  majCourrier(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/courriers/${id}`, payload);
  }
  // Joindre le scan du courrier à la GED (11/09/2026, gap comblé — le
  // courrier doit déjà être rattaché à un dossier, voir courriers.js).
  joindreDocumentCourrier(id: string, fichier: File): Observable<any> {
    const fd = new FormData();
    fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/courriers/${id}/document`, fd);
  }
  // 15/10/2026 — Q1 de la réflexion "Registre courrier" : visa de l'avocat.
  viserCourrier(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/viser`, {});
  }

  // Atelier d'actes
  modelesActes(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/actes/modeles`);
  }
  genererActe(payload: { dossier_id: string; mode: 'modele' | 'ia'; modele_code?: string; instructions_ia?: string; pieces?: string[]; reponses?: any; numeroter?: boolean }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/actes/generer`, payload);
  }

  // Cycle brouillon/édition/validation (13/09/2026).
  modifierActe(id: string, texte: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/actes/${id}`, { texte });
  }
  changerStatutActe(id: string, statut: 'brouillon' | 'valide'): Observable<any> {
    return this.http.post<any>(`${this.base}/api/actes/${id}/statut`, { statut });
  }
  telechargerActePdf(id: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/actes/${id}/pdf`, { responseType: 'blob' });
  }
  // Version Word du texte enregistré (28/10/2026).
  telechargerActeDocx(id: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/actes/${id}/docx`, { responseType: 'blob' });
  }

  // Mémoire des réponses d'un dossier, d'un acte à l'autre (28/10/2026).
  memoireActes(dossierId: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/actes/memoire/${dossierId}`);
  }
  oublierMemoireActes(dossierId: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/actes/memoire/${dossierId}`);
  }
  // Validation d'un modèle par un avocat (28/10/2026).
  validerModeleActe(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/actes/modeles/${id}/valider`, {});
  }
  // Balises disponibles dans les modèles (27/10/2026).
  balisesActes(): Observable<{ cle: string; groupe: string; description: string }[]> {
    return this.http.get<{ cle: string; groupe: string; description: string }[]>(`${this.base}/api/actes/balises`);
  }
  // Gestion du catalogue de modèles (13/09/2026, actes.modeles.gerer).
  modelesActesTous(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/actes/modeles/tous`);
  }
  creerModeleActe(payload: { code: string; nom: string; categorie?: string; corps: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/actes/modeles`, payload);
  }
  modifierModeleActe(id: string, payload: { nom?: string; categorie?: string; corps?: string; actif?: boolean }): Observable<any> {
    return this.http.put<any>(`${this.base}/api/actes/modeles/${id}`, payload);
  }
  desactiverModeleActe(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/api/actes/modeles/${id}`);
  }

  // Bibliothèque
  biblio(filtres: { type?: string; matiere?: string; q?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, v); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/biblio${q}`);
  }
  creerRessourceBiblio(payload: any, fichier: File | null): Observable<any> {
    const fd = new FormData();
    Object.entries(payload).forEach(([k, v]) => { if (v) fd.append(k, v as string); });
    if (fichier) fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/biblio`, fd);
  }
  majRessourceBiblio(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/biblio/${id}`, payload);
  }
  supprimerRessourceBiblio(id: string): Observable<any> {
    return this.http.delete(`${this.base}/api/biblio/${id}`);
  }
  telechargerFichierBiblio(id: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/biblio/${id}/fichier`, { responseType: 'blob' });
  }

  // Dépenses & caisse
  depenses(filtres: { type?: string; statut?: string; dossier_id?: string; a_refacturer?: boolean; categorie?: string; nature?: string; petite_caisse?: string; caisse?: string; q?: string; du?: string; au?: string; masquer_annulees?: boolean; apres_coup?: string; ordre?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/depenses${q}`);
  }
  // Liste paginée (19/12/2026) : 100 par page, totaux calculés sur toute la sélection.
  depensesPagine(filtres: Record<string, string | boolean | number | undefined>, decalage = 0): Observable<{ lignes: any[]; total: number; nb_compte: number; total_montant: number }> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    params.set('avec_total', '1');
    if (decalage) params.set('decalage', String(decalage));
    return this.http.get<{ lignes: any[]; total: number; nb_compte: number; total_montant: number }>(`${this.base}/api/depenses?${params.toString()}`);
  }
  // Compteurs des onglets de Dépenses & caisse (lot E, 11/11/2026).
  syntheseDepenses(): Observable<any> { return this.http.get<any>(`${this.base}/api/depenses/synthese`); }
  // Débours décaissés, refacturables au client, pas encore rattachés à une
  // facture (voir "Facturer un dossier" dans l'écran Facturation).
  restreindreFacture(id: string, restreinte: boolean, motif?: string): Observable<any> {
    return this.http.post(`${this.base}/api/factures/${id}/restriction`, { restreinte, motif });
  }
  depensesARefacturer(dossierId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/factures/debours?dossier_id=${dossierId}`);
  }
  creerDepense(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonDepense(payload: { libelle: string; montant: number; date_depense?: string; dossier_id?: string }): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(payload).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    return this.http.get<any[]>(`${this.base}/api/depenses/verifier-doublon?${params.toString()}`);
  }
  // 21/12/2026 — garde-fous de l'état mensuel des charges.
  chargeHabituelle(payload: { libelle?: string; beneficiaire?: string; date_depense?: string }): Observable<{ modeles: { id: string; libelle: string; periodicite: string }[]; etat: { statut: string; mois: string } | null }> {
    const params = new URLSearchParams();
    Object.entries(payload).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    return this.http.get<any>(`${this.base}/api/depenses/charge-habituelle?${params.toString()}`);
  }
  etatsChargesManquants(): Observable<{ mois: string; apres_fin: boolean }[]> { return this.http.get<any[]>(`${this.base}/api/charges/etats-manquants`); }
  decisionDepense(id: string, payload: { statut: 'validee' | 'rejetee'; motif_rejet?: string; mode_paiement?: string; compte_id?: string | null; references?: any }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/${id}/decision`, payload);
  }
  // 11/11/2026 (lot A) : ordre de paiement (associés) et signalement d'un blocage (exécutants).
  ordrePaiementDepense(id: string, body: { mode_paiement: string; compte_id?: string | null; references?: any }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/${id}/ordre-paiement`, body);
  }
  blocageDepense(id: string, motif: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/${id}/blocage`, { motif });
  }
  decaisserDepense(id: string, body: any = {}): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/${id}/decaisser`, body);
  }
  // 06/11/2026 : correction d'une dépense engagée sur la petite caisse, par son engageur, avant validation après coup.
  majDepenseEngagee(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/depenses/${id}/engagee`, payload);
  }
  majDepense(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/depenses/${id}`, payload);
  }
  // Pièces d'une dépense (16/10/2026) : devis (plusieurs, un retenu par le valideur), facture, preuve.
  piecesDepense(id: string): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/depenses/${id}/pieces`); }
  ajouterPieceDepense(id: string, type: string, fichier: File): Observable<any> {
    const fd = new FormData(); fd.append('type', type); fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/depenses/${id}/pieces`, fd);
  }
  telechargerPieceDepense(id: string, pieceId: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/depenses/${id}/pieces/${pieceId}/fichier`, { responseType: 'blob' });
  }
  retenirDevisDepense(id: string, pieceId: string): Observable<any> { return this.http.post<any>(`${this.base}/api/depenses/${id}/pieces/${pieceId}/retenir`, {}); }
  retirerPieceDepense(id: string, pieceId: string): Observable<any> { return this.http.delete(`${this.base}/api/depenses/${id}/pieces/${pieceId}`); }
  retirerDepense(id: string): Observable<any> {
    return this.http.delete(`${this.base}/api/depenses/${id}`);
  }

  comptesBancaires(): Observable<{ id: string; intitule: string; type: string }[]> {
    return this.http.get<{ id: string; intitule: string; type: string }[]>(`${this.base}/api/depenses/comptes`);
  }
  // Annulation avec motif, historique des dotations, achats de vignettes (17/10/2026)
  annulerDepense(id: string, motif: string): Observable<any> { return this.http.post<any>(`${this.base}/api/depenses/${id}/annuler`, { motif }); }
  // Stock de chemises à rabat (20/10/2026)
  stockChemises(): Observable<any> { return this.http.get<any>(`${this.base}/api/stock-chemises`); }
  mouvementsChemises(): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/stock-chemises/mouvements`); }
  initialiserStockChemises(quantites: Record<string, number>): Observable<any> { return this.http.post<any>(`${this.base}/api/stock-chemises/initialiser`, { quantites }); }
  mouvementChemises(body: { couleur: string; type: string; quantite: number; motif?: string }): Observable<any> { return this.http.post<any>(`${this.base}/api/stock-chemises/mouvement`, body); }
  seuilsChemises(seuils: Record<string, number>): Observable<any> { return this.http.put<any>(`${this.base}/api/stock-chemises/seuils`, seuils); }
  apercuRegularisationChemises(): Observable<any> { return this.http.get<any>(`${this.base}/api/stock-chemises/regularisation`); }
  appliquerRegularisationChemises(exclure: string[]): Observable<any> { return this.http.post<any>(`${this.base}/api/stock-chemises/regularisation`, { exclure }); }
  dotationsPetiteCaisse(caisse = 'petite_caisse'): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/depenses/petite-caisse/dotations?caisse=${caisse}`); }
  achatsVignettes(): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/depenses/vignettes/achats`); }
  utilisationsVignettes(): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/depenses/vignettes/utilisations`); }
  annulerUtilisationVignette(id: string): Observable<any> { return this.http.delete(`${this.base}/api/depenses/vignettes/utilisations/${id}`); }
  supprimerAchatVignettes(id: string): Observable<any> { return this.http.delete(`${this.base}/api/depenses/vignettes/achats/${id}`); }

  // Petite caisse renforcée (17/10/2026)
  engagerDepense(payload: any): Observable<any> { return this.http.post<any>(`${this.base}/api/depenses/engager`, payload); }
  // 11/11/2026 (lot B) : dépenses rapprochées d'une dépense engagée sur la petite caisse (validation après coup).
  voisinesDepense(id: string): Observable<any> { return this.http.get<any>(`${this.base}/api/depenses/${id}/voisines`); }
  validerDepenseApresCoup(id: string, decision: 'validee' | 'contestee', motif?: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/${id}/valider-apres-coup`, { decision, motif });
  }
  rapprocherPetiteCaisse(payload: { solde_reel: number; note?: string; mois?: string; caisse?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/petite-caisse/rapprochement`, payload);
  }
  rapprochementsPetiteCaisse(caisse = 'petite_caisse'): Observable<any[]> { return this.http.get<any[]>(`${this.base}/api/depenses/petite-caisse/rapprochements?caisse=${caisse}`); }
  // 11/11/2026 (lot D) : « caisse » = 'petite_caisse' (défaut) ou 'procedure' (frais de justice & débours).
  petiteCaisse(mois?: string, caisse = 'petite_caisse'): Observable<any> {
    return this.http.get<any>(`${this.base}/api/depenses/petite-caisse?caisse=${caisse}${mois ? '&mois=' + mois : ''}`);
  }
  definirDotationCaisse(mois: string, montant_alloue: number, caisse = 'petite_caisse'): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/petite-caisse`, { mois, montant_alloue, caisse });
  }
  stockVignettes(): Observable<{ stock: number; seuil: number }> {
    return this.http.get<{ stock: number; seuil: number }>(`${this.base}/api/depenses/vignettes/stock`);
  }
  // 08/10/2026 — "utilisation" retiré : la consommation passe désormais par
  // enregistrerVignetteInstance() (liée à une instance précise).
  approvisionnerVignettes(payload: { quantite?: number; numeros?: string; numero_debut?: number; numero_fin?: number }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/depenses/vignettes`, payload);
  }
  numerosVignettesDisponibles(): Observable<number[]> {
    return this.http.get<number[]>(`${this.base}/api/depenses/vignettes/numeros-disponibles`);
  }
  // 11/11/2026 (lot F) : instances en attente de vignette (avec le prochain numéro proposé) ; dispense.
  vignettesAAffecter(): Observable<any> { return this.http.get<any>(`${this.base}/api/depenses/vignettes/a-affecter`); }
  dispenserVignetteInstance(dossierId: string, instanceId: string, dispensee: boolean): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${dossierId}/instances/${instanceId}/vignette-dispensee`, { dispensee });
  }
  enregistrerVignetteInstance(dossierId: string, instanceId: string, numero_vignette: number, refacturee = false): Observable<any> {
    return this.http.post<any>(`${this.base}/api/dossiers/${dossierId}/instances/${instanceId}/vignette`, { numero_vignette, refacturee });
  }

  // Rétrocessions d'honoraires
  qualitesRetro(): Observable<{ code: string; libelle: string; taux: number }[]> {
    return this.http.get<{ code: string; libelle: string; taux: number }[]>(`${this.base}/api/retrocessions/qualites`);
  }
  retrocessions(filtres: { beneficiaire_id?: string; statut?: string; dossier_id?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, v); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/retrocessions${q}`);
  }
  creerRetrocession(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/retrocessions`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonRetrocession(payload: { beneficiaire_id: string; base_ht: number; dossier_id?: string; facture_id?: string }): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(payload).forEach(([k, v]) => { if (v) params.set(k, String(v)); });
    return this.http.get<any[]>(`${this.base}/api/retrocessions/verifier-doublon?${params.toString()}`);
  }
  decaisserRetrocession(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/retrocessions/${id}/decaisser`, {});
  }
  majRetrocession(id: string, payload: any): Observable<any> {
    return this.http.put<any>(`${this.base}/api/retrocessions/${id}`, payload);
  }
  retirerRetrocession(id: string): Observable<any> {
    return this.http.delete(`${this.base}/api/retrocessions/${id}`);
  }
  // Avocats apporteurs (13/11/2026)
  apporteurs(f: { dossier_id?: string; client_id?: string }): Observable<any> {
    const params = new URLSearchParams();
    Object.entries(f).forEach(([k, v]) => { if (v) params.set(k, v); });
    return this.http.get<any>(`${this.base}/api/apporteurs?${params.toString()}`);
  }
  definirApporteursDossier(dossierId: string, apporteurs: { utilisateur_id: string; part_pct: number | null }[]): Observable<any> {
    return this.http.put<any>(`${this.base}/api/apporteurs/dossier/${dossierId}`, { apporteurs });
  }
  definirApporteursClient(clientId: string, apporteurs: { utilisateur_id: string; part_pct: number | null }[]): Observable<any> {
    return this.http.put<any>(`${this.base}/api/apporteurs/client/${clientId}`, { apporteurs });
  }
  definirConventionRetro(clientId: string, retro_abonnement: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/apporteurs/client/${clientId}/convention`, { retro_abonnement });
  }
  exclureFactureRetro(factureId: string, exclue: boolean, motif?: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/apporteurs/facture/${factureId}/exclusion`, { exclue, motif });
  }
  proBono(mois?: string): Observable<any[]> {
    const q = mois ? `?mois=${mois}` : '';
    return this.http.get<any[]>(`${this.base}/api/retrocessions/pro-bono${q}`);
  }

  // Profil personnel (tout utilisateur authentifié)
  monProfil(): Observable<any> {
    return this.http.get<any>(`${this.base}/api/profil`);
  }
  majMonTitre(titre_avocat: string): Observable<{ titre_avocat: string | null }> {
    return this.http.put<{ titre_avocat: string | null }>(`${this.base}/api/profil`, { titre_avocat });
  }
  changerMotDePasse(ancien_mot_de_passe: string, nouveau_mot_de_passe: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/profil/mot-de-passe`, { ancien_mot_de_passe, nouveau_mot_de_passe });
  }

  // Accès & permissions (réservé associé/admin)
  creerCompte(payload: { code: string; prenom: string; nom: string; email: string; role: string; pole?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/acces/utilisateurs`, payload);
  }
  validerCompte(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/acces/utilisateurs/${id}/valider`, {});
  }
  reinitialiserMotDePasse(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/acces/utilisateurs/${id}/reinitialiser-mot-de-passe`, {});
  }
  majRoleUtilisateur(id: string, role: string): Observable<any> {
    return this.http.put<any>(`${this.base}/api/acces/utilisateurs/${id}/role`, { role });
  }
  majActifUtilisateur(id: string, actif: boolean): Observable<any> {
    return this.http.put<any>(`${this.base}/api/acces/utilisateurs/${id}/actif`, { actif });
  }
  majIdentiteUtilisateur(id: string, payload: { code?: string; prenom?: string; nom?: string; email?: string; pole?: string; taux_horaire?: number }): Observable<any> {
    return this.http.put<any>(`${this.base}/api/acces/utilisateurs/${id}`, payload);
  }
  // 09/10/2026 — catalogue des 80 actions (code/module/label) pour le
  // sélecteur "Action déléguée", distinct de GET /api/acces/permissions
  // (réservé associe+admin_it, expose en plus l'état TRUE/FAUX par rôle).
  catalogueActionsDelegation(): Observable<{ code: string; module: string; label: string; restreinte?: boolean }[]> {
    return this.http.get<any[]>(`${this.base}/api/acces/delegations/catalogue-actions`);
  }
  delegations(filtres: { utilisateur_id?: string; actif?: boolean } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    if (filtres.utilisateur_id) params.set('utilisateur_id', filtres.utilisateur_id);
    if (filtres.actif !== undefined) params.set('actif', String(filtres.actif));
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/acces/delegations${q}`);
  }
  creerDelegation(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/acces/delegations`, payload);
  }
  revoquerDelegation(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/acces/delegations/${id}/revoquer`, {});
  }
  // Filtres étendus le 09/10/2026 (identifier au besoin, par le code d'un
  // profil — mda/mdj/bco… — telle ou telle action effectuée) — voir
  // CLAUDE.md. `utilisateur_id`/`entite` existaient déjà côté API sans
  // jamais être transmis depuis l'écran.
  journalAudit(filtres: { utilisateur_id?: string; entite?: string; action?: string; depuis?: string; jusqu_au?: string; limit?: number } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    if (filtres.utilisateur_id) params.set('utilisateur_id', filtres.utilisateur_id);
    if (filtres.entite) params.set('entite', filtres.entite);
    if (filtres.action) params.set('action', filtres.action);
    if (filtres.depuis) params.set('depuis', filtres.depuis);
    if (filtres.jusqu_au) params.set('jusqu_au', filtres.jusqu_au);
    params.set('limit', String(filtres.limit || 100));
    return this.http.get<any[]>(`${this.base}/api/acces/audit?${params.toString()}`);
  }
  permissionsMatrice(): Observable<{ catalogue: any[]; roles: string[]; valeurs: Record<string, boolean> }> {
    return this.http.get<any>(`${this.base}/api/acces/permissions`);
  }
  majPermission(role: string, action_code: string, autorise: boolean): Observable<any> {
    return this.http.put<any>(`${this.base}/api/acces/permissions`, { role, action_code, autorise });
  }

  // Seuils d'honoraires minimum + quota pro bono (anti-dissimulation)
  tauxChange(): Observable<TauxChange[]> {
    return this.http.get<TauxChange[]>(`${this.base}/api/parametres/taux-change`);
  }
  saisirTauxChange(payload: { devise_code: string; taux: number; date?: string }): Observable<any> {
    return this.http.post(`${this.base}/api/parametres/taux-change`, payload);
  }
  parametresHonoraires(): Observable<ParametresHonoraires> {
    return this.http.get<ParametresHonoraires>(`${this.base}/api/parametres/honoraires`);
  }
  majParametresHonoraires(payload: Partial<ParametresHonoraires>): Observable<ParametresHonoraires> {
    return this.http.put<ParametresHonoraires>(`${this.base}/api/parametres/honoraires`, payload);
  }

  // Identité du cabinet + comptes bancaires (28/08/2026, facture PDF enrichie)
  parametresCabinet(): Observable<ParametresCabinet> {
    return this.http.get<ParametresCabinet>(`${this.base}/api/parametres/cabinet`);
  }
  majParametresCabinet(payload: Partial<ParametresCabinet>): Observable<ParametresCabinet> {
    return this.http.put<ParametresCabinet>(`${this.base}/api/parametres/cabinet`, payload);
  }
  // Générateur de courriers (lot 1, 05/11/2026) : réglages du papier à en-tête, cachet, signatures des signataires.
  // Les images ne sont jamais renvoyées par le serveur : seulement leur présence.
  courrierReglages(): Observable<any> {
    return this.http.get<any>(`${this.base}/api/courrier-reglages`);
  }
  majCourrierReglages(payload: Record<string, unknown>): Observable<any> {
    return this.http.put<any>(`${this.base}/api/courrier-reglages`, payload);
  }
  deposerCachetCourrier(fichier: File): Observable<any> {
    const fd = new FormData(); fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/courrier-reglages/cachet`, fd);
  }
  retirerCachetCourrier(): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/courrier-reglages/cachet`);
  }
  majSignataireCourrier(id: string, payload: { qualite_signature?: string; nom_signature?: string }): Observable<any> {
    return this.http.put<any>(`${this.base}/api/courrier-reglages/signataires/${id}`, payload);
  }
  deposerSignatureCourrier(id: string, fichier: File): Observable<any> {
    const fd = new FormData(); fd.append('fichier', fichier);
    return this.http.post<any>(`${this.base}/api/courrier-reglages/signataires/${id}/signature`, fd);
  }
  retirerSignatureCourrier(id: string): Observable<any> {
    return this.http.delete<any>(`${this.base}/api/courrier-reglages/signataires/${id}/signature`);
  }
  // Rédaction de courriers départ (lots 3 et 4, 05/11/2026) : gabarits, brouillons, versions, états.
  gabaritsCourrier(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/courriers/gabarits`);
  }
  redigerCourrier(payload: Record<string, unknown>): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/rediger`, payload);
  }
  redactionCourrier(id: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/courriers/${id}/redaction`);
  }
  majContenuCourrier(id: string, payload: Record<string, unknown>): Observable<any> {
    return this.http.put<any>(`${this.base}/api/courriers/${id}/contenu`, payload);
  }
  versionCourrier(id: string, numero: number, format: 'pdf' | 'docx'): Observable<Blob> {
    return this.http.get(`${this.base}/api/courriers/${id}/versions/${numero}/${format}`, { responseType: 'blob' });
  }
  soumettreSignatureCourrier(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/soumettre-signature`, {});
  }
  retourBrouillonCourrier(id: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/retour-brouillon`, {});
  }
  // Rappels personnels (lot 6) : mes lettres à signer, mes brouillons (dont anciens), mes numéros réservés sans lettre.
  rappelsCourrier(): Observable<RappelsCourrier> {
    return this.http.get<RappelsCourrier>(`${this.base}/api/courriers/mes-rappels`);
  }
  // Signature des courriers rédigés (lot 5, 05/11/2026)
  infoAppositionCourrier(id: string): Observable<any> {
    return this.http.get<any>(`${this.base}/api/courriers/${id}/apposition`);
  }
  apercuAppositionCourrier(id: string, payload: Record<string, number>): Observable<Blob> {
    return this.http.post(`${this.base}/api/courriers/${id}/apposition/apercu`, payload, { responseType: 'blob' });
  }
  signerCourrier(id: string, payload: Record<string, unknown>): Observable<any> {
    return this.http.post<any>(`${this.base}/api/courriers/${id}/signer`, payload);
  }
  pdfSigneCourrier(id: string): Observable<Blob> {
    return this.http.get(`${this.base}/api/courriers/${id}/pdf-signe`, { responseType: 'blob' });
  }
  // Liste complète (actifs + inactifs, RIB inclus) pour la gestion — à
  // distinguer de comptesBancaires() ci-dessous (liste allégée, actifs
  // seulement, pour les sélecteurs de règlement).
  comptesBancairesGestion(): Observable<CompteBancaire[]> {
    return this.http.get<CompteBancaire[]>(`${this.base}/api/parametres/comptes-bancaires`);
  }
  creerCompteBancaire(payload: Partial<CompteBancaire>): Observable<{ id: string }> {
    return this.http.post<{ id: string }>(`${this.base}/api/parametres/comptes-bancaires`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonCompteBancaire(intitule: string, numero?: string | null): Observable<any[]> {
    const params = new URLSearchParams();
    if (intitule) params.set('intitule', intitule);
    if (numero) params.set('numero', numero);
    return this.http.get<any[]>(`${this.base}/api/parametres/comptes-bancaires/verifier-doublon?${params.toString()}`);
  }
  majCompteBancaire(id: string, payload: Partial<CompteBancaire>): Observable<{ id: string }> {
    return this.http.put<{ id: string }>(`${this.base}/api/parametres/comptes-bancaires/${id}`, payload);
  }
  // 01/10/2026 — gap comblé, seule la désactivation existait.
  supprimerCompteBancaire(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/api/parametres/comptes-bancaires/${id}`);
  }

  // Cabinet (RH)
  equipeCabinet(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/cabinet/equipe`);
  }
  echeancesRh(): Observable<any[]> {
    return this.http.get<any[]>(`${this.base}/api/cabinet/echeances`);
  }
  conges(filtres: { utilisateur_id?: string; statut?: string } = {}): Observable<any[]> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, v); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any[]>(`${this.base}/api/cabinet/conges${q}`);
  }
  demanderConge(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/cabinet/conges`, payload);
  }
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  verifierDoublonConge(dateDebut: string, dateFin: string, utilisateurId?: string): Observable<any[]> {
    const pour = utilisateurId ? `&utilisateur_id=${utilisateurId}` : '';
    return this.http.get<any[]>(`${this.base}/api/cabinet/conges/verifier-doublon?date_debut=${dateDebut}&date_fin=${dateFin}${pour}`);
  }
  soldesConges(): Observable<{ peut_regler: boolean; soldes: any[] }> {
    return this.http.get<{ peut_regler: boolean; soldes: any[] }>(`${this.base}/api/cabinet/conges/soldes`);
  }
  reglerCompteurConges(utilisateurId: string, payload: any): Observable<any> {
    return this.http.put(`${this.base}/api/cabinet/conges/soldes/${utilisateurId}`, payload);
  }
  decisionConge(id: string, statut: 'approuve' | 'refuse', motif?: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/cabinet/conges/${id}/decision`, { statut, motif });
  }
  relancerConge(id: string): Observable<{ destinataires: number; echecs: number }> {
    return this.http.post<{ destinataires: number; echecs: number }>(`${this.base}/api/cabinet/conges/${id}/relancer`, {});
  }
  retirerConge(id: string): Observable<any> {
    return this.http.delete(`${this.base}/api/cabinet/conges/${id}`);
  }
  annulerConge(id: string, motif?: string): Observable<any> {
    return this.http.post<any>(`${this.base}/api/cabinet/conges/${id}/annuler`, { motif });
  }

  // 27/09/2026 — audit Cabinet (RH) : accepte désormais utilisateur_id
  // (consultation du pointage d'un membre de l'équipe, cabinet.consulter
  // côté serveur) et une plage explicite debut/fin (vue par semaine), en
  // plus de mois (comportement historique, inchangé par défaut).
  presencesMois(filtres: { mois?: string; debut?: string; fin?: string; utilisateur_id?: string } = {}): Observable<any> {
    const params = new URLSearchParams();
    Object.entries(filtres).forEach(([k, v]) => { if (v) params.set(k, v); });
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.http.get<any>(`${this.base}/api/cabinet/presences${q}`);
  }
  pointer(payload: { date_jour?: string; heure_arrivee?: string; heure_depart?: string; heures?: number; remplacer?: boolean }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/cabinet/presences`, payload);
  }
  retirerPointage(date: string): Observable<any> {
    return this.http.delete(`${this.base}/api/cabinet/presences/${date}`);
  }

  bulletinsPaie(utilisateurId?: string): Observable<any[]> {
    const q = utilisateurId ? `?utilisateur_id=${utilisateurId}` : '';
    return this.http.get<any[]>(`${this.base}/api/cabinet/bulletins${q}`);
  }
  creerBulletinPaie(payload: any): Observable<any> {
    return this.http.post<any>(`${this.base}/api/cabinet/bulletins`, payload);
  }

  // Assistant IA (résultat toujours « projet à valider »)
  iaResume(payload: { texte?: string; document_id?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/ia/resume`, payload);
  }
  iaChronologie(payload: { texte?: string; dossier_id?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/ia/chronologie`, payload);
  }
  iaExtractionFaits(payload: { texte?: string; document_id?: string; dossier_id?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/ia/extraction-faits`, payload);
  }
  iaAnalyseContrat(payload: { texte?: string; document_id?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/ia/analyse-contrat`, payload);
  }
  iaTraduction(payload: { texte?: string; document_id?: string; langue_cible?: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/ia/traduction`, payload);
  }
  iaComparaison(payload: { texte_a: string; texte_b: string }): Observable<any> {
    return this.http.post<any>(`${this.base}/api/ia/comparaison`, payload);
  }
}
