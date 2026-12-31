import { Component, inject, signal, OnInit } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ClientPickerComponent } from '../../core/client-picker.component';
import { libelleRole } from '../../core/roles';
import { LibellePipe } from '../../core/libelles';
import { DEVISES_HONORAIRES, equivalentIndicatif, TauxChange } from '../../core/devises';

@Component({
  selector: 'app-ouverture',
  standalone: true,
  imports: [LibellePipe, FormsModule, RouterLink, ClientPickerComponent, DatePipe],
  template: `
    <header class="page-head"><h1>Ouverture de dossier</h1></header>
    @if (courrierSource()) {
      <p class="bandeau-courrier">Dossier créé <b>depuis le courrier {{ courrierSource() }}</b> : une fois le dossier ouvert, ce courrier lui sera rattaché automatiquement (et ses rappels créés). Saisissez le client et les parties à partir de l'acte.</p>
    }

    @if (mesControles().length) {
      <section class="panel mes-controles">
        <h3>Vos contrôles de conflit</h3>
        <p class="hint">Vos propres contrôles encore en attente ou tout juste décidés — reprenez-en un ci-dessous, ou masquez-le si vous l'avez déjà traité autrement.</p>
        @if (infoRelanceControle()) { <p class="hint">{{ infoRelanceControle() }}</p> }
        @for (c of mesControles(); track c.id) {
          <div class="mc-ligne">
            <div class="mc-info">
              <b>{{ c.intitule_projet || c.noms_recherches }}</b>
              <span class="mc-statut" [class.mc-attente]="c.decision === 'en_attente'" [class.mc-accepte]="c.decision === 'accepte'" [class.mc-refuse]="c.decision === 'refuse' || c.decision === 'oriente'">
                {{ c.decision === 'en_attente' ? 'En attente de décision' : c.decision === 'accepte' ? 'Accepté — reprenez l’ouverture' : c.decision === 'refuse' ? 'Refusé' : 'Orienté vers un confrère' }}
              </span>
              <span class="muted"> · {{ c.cree_le | date: 'dd/MM/yyyy à HH:mm' }}</span>
            </div>
            <div class="mc-actions">
              <button class="lien" (click)="reprendreControle(c)">Reprendre</button>
              @if (c.decision === 'en_attente') { <button class="lien" (click)="relancerAssocies(c)">Relancer les associés</button> }
              <button class="lien mc-masquer" (click)="masquerControle(c)">Masquer</button>
            </div>
          </div>
        }
      </section>
    }

    <section class="panel" id="etape-conflit">
      <h3>Étape 1 — Contrôle des conflits d'intérêts (obligatoire)</h3>

      <label>Client</label>
      <input class="in" [(ngModel)]="clientNom" name="clientNom" placeholder="Ex. Bâtir-SA" />

      <label>Parties adverses / tiers liés (séparés par des virgules, facultatif)</label>
      <input class="in" [(ngModel)]="partiesAdverses" name="partiesAdverses" placeholder="Ex. SODIMA Sarl, M. Traoré" />

      @if (auth.peut('conflits.soumettre')) {
        <button class="btn" (click)="verifier()" [disabled]="chargement() || !clientNom">
          {{ chargement() ? 'Vérification…' : 'Lancer le contrôle' }}
        </button>
      } @else {
        <p class="err">Vous n'êtes pas autorisé à soumettre un contrôle de conflit.</p>
      }

      @if (resultat(); as r) {
        <div class="result" [class.ok]="r.resultat === 'absence'" [class.warn]="r.resultat === 'potentiel'">
          <b>{{ r.resultat === 'absence' ? '✓ Absence de conflit' : '⚠ Conflit potentiel détecté' }}</b>
          <p>{{ r.message }}</p>

          <div class="verifies">
            <span class="terme">Client vérifié :</span> <span class="chip">{{ clientNom }}</span>
            @if (partiesAdversesListe().length) {
              <span class="terme">Parties adverses vérifiées :</span>
              @for (p of partiesAdversesListe(); track p) { <span class="chip">{{ p }}</span> }
            }
          </div>

          @for (d of r.details; track d.terme) {
            <div class="match">
              <span class="terme">{{ d.terme }}</span> :
              @for (c of d.correspondances; track c.id) {
                <span class="chip">{{ c.nom }} ({{ c.source }}{{ c.dossier ? ' · ' + c.dossier : '' }})</span>
              }
            </div>
          }

          @if (r.resultat === 'potentiel' && !decisionPrise() && auth.peut('conflits.decision')) {
            <div class="decision">
              <label>Décision de l'associé</label>
              <input class="in" [(ngModel)]="motif" name="motif" placeholder="Motif (obligatoire)" />
              <div class="btns">
                <button class="btn ghost" (click)="decider(r.id, 'refuse')">Refuser</button>
                <button class="btn ghost" (click)="decider(r.id, 'oriente')">Orienter vers un confrère</button>
                <button class="btn" (click)="decider(r.id, 'accepte')">Accepter (motivé)</button>
              </div>
            </div>
          }

          @if (decisionPrise(); as dec) {
            <p class="decision-finale">Décision enregistrée : <b>{{ dec }}</b>.
              @if (dec === 'accepte' || r.resultat === 'absence') { L'ouverture peut se poursuivre. }
            </p>
          }
        </div>
      }

      @if (erreur()) { <p class="err">{{ erreur() }}</p> }
    </section>

    @if (peutCreer()) {
      <section class="panel">
        <h3>Étape 2 — Création du dossier</h3>

        <label>Client</label>
        <app-client-picker [valeur]="dossier.client_id" [nomInitial]="nomClientPreselectionne"
                            (valeurChange)="dossier.client_id = $event; chercherDossiersExistants()"
                            (clientChoisi)="onClientPrincipalChoisi($event)"
                            placeholder="Rechercher le client (nom, RCCM, NIF, email…)"></app-client-picker>
        @if (!dossier.client_id && clientNom && creationClientCible() !== 'principal') {
          <p class="hint">
            Aucun client existant ne correspond exactement à « {{ clientNom }} » — vérifiez l'orthographe ci-dessus,
            @if (auth.peut('clients.creer')) {
              <button class="lien" type="button" (click)="ouvrirCreationClient('principal')">créez-le maintenant</button>,
            }
            ou <a routerLink="/clients" class="lien">complétez son KYC dans Clients &amp; KYC</a> plus tard.
          </p>
        }

        @if (creationClientCible(); as cible) {
          <div class="inline-client">
            <label>Nouveau client — {{ cible === 'principal' ? 'client principal' : 'client additionnel' }}</label>
            <select class="in" [(ngModel)]="nouveauClient.type" name="ncType">
              <option value="morale">Personne morale</option>
              <option value="physique">Personne physique</option>
              <option value="entrepreneur_individuel">Entrepreneur individuel</option>
            </select>
            @if (nouveauClient.type === 'morale') {
              <input class="in" [(ngModel)]="nouveauClient.denomination" name="ncDenomination" placeholder="Dénomination" />
            } @else {
              <div class="grid2">
                <input class="in" [(ngModel)]="nouveauClient.prenom" name="ncPrenom" placeholder="Prénom" />
                <input class="in" [(ngModel)]="nouveauClient.nom" name="ncNom" placeholder="Nom" />
              </div>
            }
            <div class="grid2">
              <input class="in" [(ngModel)]="nouveauClient.email" name="ncEmail" placeholder="Email (facultatif)" />
              <input class="in" [(ngModel)]="nouveauClient.telephone" name="ncTelephone" placeholder="Téléphone (facultatif)" />
            </div>
            <p class="muted" style="margin:-6px 0 10px">KYC laissé « à faire » — à compléter dans Clients &amp; KYC quand vous aurez les pièces.</p>

            @if (doublonsClient().length) {
              <div class="doublon">
                <b>⚠ Client(s) déjà en base ressemblant à celui-ci :</b>
                @for (d of doublonsClient(); track d.id) {
                  <p><a class="lien" [routerLink]="['/clients', d.id]" target="_blank">{{ d.denomination || (d.prenom + ' ' + d.nom) }}</a> — {{ d.motifs.join(', ') }}</p>
                }
                <div class="upload">
                  <button class="btn ghost" type="button" (click)="doublonsClient.set([])" [disabled]="creationClientEnCours()">Annuler, je vérifie</button>
                  <button class="btn" type="button" (click)="creerClientInline(true)" [disabled]="creationClientEnCours()">{{ creationClientEnCours() ? 'Création…' : 'Créer quand même' }}</button>
                </div>
              </div>
            } @else {
              <div class="upload">
                <button class="btn" type="button" (click)="creerClientInline()"
                        [disabled]="creationClientEnCours() || (nouveauClient.type === 'morale' ? !nouveauClient.denomination : !nouveauClient.nom)">
                  {{ creationClientEnCours() ? 'Création…' : 'Créer et sélectionner' }}
                </button>
                <button class="btn ghost" type="button" (click)="fermerCreationClient()">Annuler</button>
              </div>
            }
            @if (erreurNouveauClient()) { <p class="err">{{ erreurNouveauClient() }}</p> }
          </div>
        }

        @if (dossiersExistants().length) {
          <div class="doublon" id="bandeau-dossiers-existants" style="margin-bottom:14px">
            <b>⚠ Ce client a déjà un dossier contre cette partie adverse :</b>
            @for (d of dossiersExistants(); track d.id) {
              <p>
                <a class="lien" [routerLink]="['/dossiers', d.id]" target="_blank">{{ d.numero }} — {{ d.intitule }}</a>
                ({{ d.statut | libelle:'statutDossier' }}, ouvert le {{ d.date_ouverture | date:'dd/MM/yyyy' }})
                <span class="tag haute">même partie adverse</span>
                @if (d.pole === 'contentieux') {
                  <a class="btn ghost sm" style="margin-left:8px" [routerLink]="['/dossiers', d.id]" [queryParams]="paramsNouvelleProcedure()">Ajouter une procédure à ce dossier</a>
                }
              </p>
            }
            <p class="hint">S'il s'agit de la même affaire (appel, défense à exécution, opposition…), ajoutez une procédure au dossier existant plutôt que d'ouvrir un nouveau dossier. Vous pouvez aussi continuer ici si c'est une affaire distincte.</p>
          </div>
        }

        <label>Autres clients sur ce dossier (facultatif — personnes physiques ou morales additionnelles)</label>
        <app-client-picker [exclureIds]="exclureAdditionnels()" [reinitialiserApresChoix]="true"
                            placeholder="Rechercher un client à ajouter…"
                            (clientChoisi)="ajouterClientAdditionnel($event)"></app-client-picker>
        @if (auth.peut('clients.creer') && creationClientCible() !== 'additionnel') {
          <button class="btn ghost" type="button" style="margin:-4px 0 12px" (click)="ouvrirCreationClient('additionnel')">+ Nouveau client</button>
        }
        @if (clientsAdditionnels().length) {
          <div class="verifies" style="margin-bottom:12px">
            @for (c of clientsAdditionnels(); track c.id) {
              <span class="chip">{{ c.nom }} <button class="lien-x" type="button" (click)="retirerClientAdditionnel(c.id)">✕</button></span>
            }
          </div>
        }

        <label>Parties adverses (séparées par des virgules, facultatif)</label>
        <input class="in" [(ngModel)]="partiesAdversesEdit" name="partiesAdversesEdit"
               (ngModelChange)="suggererIntitule(); planifierRechercheExistants()" placeholder="Ex. SODIMA Sarl, M. Traoré" />
        <p class="muted" style="margin:-8px 0 12px">Dès que vous saisissez une partie adverse, JURIA vérifie si ce client a déjà un dossier contre elle.</p>

        <label>Intitulé du dossier</label>
        <input class="in" [(ngModel)]="intituleDossier" name="intituleDossier"
               placeholder="Ex. Bâtir-SA c/ SODIMA Sarl" />
        <p class="muted" style="margin:-8px 0 12px">
          Suggéré automatiquement (« Client c/ Partie adverse » en contentieux, nom du client en conseil) — modifiable librement.
        </p>

        <label class="pb">
          <input type="checkbox" [(ngModel)]="dossierAnterieur" name="dossierAnterieur" (ngModelChange)="onDossierAnterieurChange($event)" />
          Dossier déjà ouvert au cabinet avant JURIA (repris ici pour son suivi)
        </label>
        @if (dossierAnterieur) {
          <label>Date d'ouverture d'origine (au cabinet, avant sa saisie dans JURIA)</label>
          <input class="in" type="date" [(ngModel)]="dossier.date_ouverture_origine" name="dateOuvertureOrigine" />
          <p class="muted" style="margin:-8px 0 12px">
            Purement informatif (affiché sur la fiche) — la référence et la date d'ouverture JURIA restent générées normalement, comme pour tout nouveau dossier.
          </p>
        }

        <div class="grid2">
          <div>
            <label>Pôle</label>
            <select class="in" [(ngModel)]="dossier.pole" name="pole" (ngModelChange)="onPoleChange()">
              <option value="contentieux">Contentieux</option>
              <option value="conseil">Conseil</option>
            </select>
          </div>
          <div>
            <label>Matière — discipline (facultatif, IND par défaut si non renseignée)</label>
            <select class="in" [(ngModel)]="dossier.code_matiere" name="matiere" (ngModelChange)="onMatiereChange()">
              <option value="">— Sélectionner (IND par défaut) —</option>
              @for (m of matieres(); track m.code) { <option [value]="m.code">{{ m.code }} — {{ m.libelle }}</option> }
            </select>
          </div>

          @if (dossier.pole === 'contentieux') {
            <div>
              <label>Statut procédure</label>
              <select class="in" [(ngModel)]="dossier.statut_procedure" name="statutProcedure">
                <option value="">— Sélectionner —</option>
                @for (s of statutsProcedure(); track s.code) { <option [value]="s.code">{{ s.libelle }}</option> }
              </select>
              @if (dossier.statut_procedure === 'autre') {
                <input class="in" [(ngModel)]="dossier.statut_procedure_precision" name="statutProcedurePrecision" placeholder="Préciser" />
              }
            </div>
            <div>
              <label>Juridiction</label>
              <select class="in" [(ngModel)]="juridictionChoisie" name="juridiction" (ngModelChange)="onJuridictionChange()">
                <option value="">— Sélectionner —</option>
                @for (j of juridictions(); track j.code) { <option [value]="j.code">{{ j.libelle }}</option> }
              </select>
              @if (juridictionChoisie === 'autre') {
                <input class="in" [(ngModel)]="dossier.juridiction" name="juridictionAutre" placeholder="Préciser la juridiction" />
              }
            </div>
            <div>
              <label>Instance (degré)</label>
              <select class="in" [(ngModel)]="dossier.instance_degre" name="instanceDegre">
                <option value="premiere_instance">Première instance</option>
                <option value="appel">Appel</option>
                <option value="cassation">Cassation (dont CCJA)</option>
                <option value="opposition">Opposition</option>
                <option value="refere">Référé</option>
                <option value="execution">Exécution</option>
                <option value="autre">Autre</option>
              </select>
            </div>
            <div>
              <label>Montant du litige (FCFA, facultatif)</label>
              <input class="in" type="number" [(ngModel)]="dossier.montant_litige" name="montantLitige" />
            </div>
            <div>
              <label>Réclamé par (facultatif)</label>
              <select class="in" [(ngModel)]="dossier.montant_litige_sens" name="montantLitigeSens">
                <option value="indetermine">Indéterminé</option>
                <option value="reclame_par_client">Réclamation client</option>
                <option value="reclame_par_partie_adverse">Réclamation adverse</option>
                <option value="autre">Autre</option>
              </select>
              @if (dossier.montant_litige_sens === 'autre') {
                <input class="in" [(ngModel)]="dossier.montant_litige_sens_precision" name="montantLitigeSensPrecision" placeholder="Préciser" />
              }
            </div>
          } @else {
            <div class="col2">
              <label>Cabinet ou avocat partenaire (intermédiaire, facultatif)</label>
              <input class="in" [(ngModel)]="dossier.intermediaire" name="intermediaire" placeholder="Ex. Cabinet correspondant ou confrère qui fait le tampon" />
            </div>
          }

          <div class="col2">
            <label>Nature / objet du dossier (facultatif)</label>
            <textarea class="in" [(ngModel)]="dossier.objet" name="objet" rows="2"
                      placeholder="Ex. Recouvrement d'une créance commerciale impayée"></textarea>
          </div>

          @if (clientPrincipalSousConvention()) {
            <div class="col2">
              <p class="hint">Ce client est sous convention-cadre (abonnement) — ce dossier y sera automatiquement rattaché, sans configuration supplémentaire. Voir la fiche client pour le détail de la facturation périodique.</p>
            </div>
          }
          <div>
            <label>Mode d'honoraires *</label>
            <select class="in" [(ngModel)]="dossier.mode_honoraires" name="modeHonoraires" [disabled]="clientPrincipalSousConvention()" required>
              <option value="">— Sélectionner —</option>
              <!-- 25/10/2026 — sans cette option, le champ verrouillé s'affichait VIDE (aucune valeur « abonnement » à montrer) : le blocage fonctionnait mais l'utilisateur voyait un champ grisé sans mention. -->
              @if (clientPrincipalSousConvention()) { <option value="abonnement">Abonnement (convention-cadre du client)</option> }
              <option value="forfait">Forfait</option>
              <option value="temps_passe">Temps passé</option>
              <option value="success_fee">Success fee</option>
              <option value="consultation">Consultation</option>
              <option value="autre">Autre — à préciser</option>
            </select>
            @if (clientPrincipalSousConvention()) { <span class="hint">Automatiquement « Abonnement » pour ce client.</span> }
          </div>
          @if (dossier.mode_honoraires === 'autre') {
            <div>
              <label>Précision *</label>
              <input class="in" [(ngModel)]="dossier.mode_honoraires_precision" name="modeHonorairesPrecision"
                     placeholder="Ex. Urgence — honoraires à convenir avec le client sous 48h">
            </div>
          }
          @if (MODES_MONTANT_CONVENU.includes(dossier.mode_honoraires)) {
            <div>
              <label>Montant convenu avec le client (facultatif)</label>
              @if (auth.peut('honoraires.modifier')) {
                <div style="display:flex;gap:8px">
                  <input class="in" type="number" min="0" [(ngModel)]="dossier.montant_convenu" name="montantConvenu"
                         placeholder="Ex. 500000" style="flex:1;min-width:0">
                  <select class="in" [(ngModel)]="dossier.montant_convenu_devise" name="montantConvenuDevise" style="width:150px">
                    @for (dv of devisesHonoraires; track dv.code) { <option [value]="dv.code">{{ dv.libelle }}</option> }
                  </select>
                </div>
                @if (equivalentConvenu(); as eq) { <div class="montant-sens" [style.color]="eq.ancien ? '#b7791f' : ''">{{ eq.texte }} — à titre indicatif</div> }
              } @else { <input class="in" disabled name="montantVerrouille" placeholder="À déterminer par un associé"> }
            </div>
          }
          <div>
            <label>Urgence</label>
            <select class="in" [(ngModel)]="dossier.urgence" name="urgence">
              <option value="moyenne">Moyenne</option>
              <option value="basse">Basse</option>
              <option value="haute">Haute</option>
            </select>
          </div>
          <div>
            <label>Responsable</label>
            <select class="in" [(ngModel)]="dossier.responsable_id" name="responsableId">
              <option value="">— Sélectionner —</option>
              @for (u of responsablesDisponibles(); track u.id) {
                <option [value]="u.id">{{ u.prenom }} {{ u.nom }}</option>
              }
            </select>
            <span class="hint">Le responsable doit toujours être un avocat (Associé, Associé-fondateur, Of Counsel, Avocat stagiaire, Collaborateur) — un juriste ou un stagiaire non-avocat peut être ajouté ci-dessous en tant qu'Intervenant.</span>
            @if (dossier.pro_bono) {
              <span class="hint">Un dossier pro bono ne peut être attribué qu'à un avocat associé — liste filtrée.</span>
            } @else if (!estAssocie()) {
              <span class="hint">Seul un avocat associé peut désigner un Of Counsel/collaborateur/avocat stagiaire comme responsable — liste filtrée aux associés.</span>
            }
          </div>
        </div>

        <label>Intervenant(s) associés au dossier (facultatif — n'importe quel statut, ex. juriste collaborateur en soutien)</label>
        <div class="upload">
          <select class="in" style="margin:0;max-width:220px" [(ngModel)]="nouvelIntervenantId" name="nouvelIntervenantId">
            <option value="">Choisir une personne…</option>
            @for (u of intervenantsDisponibles(); track u.id) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }} ({{ libelleRole(u.role, 'court') }})</option> }
          </select>
          <input class="in" style="margin:0;max-width:200px" [(ngModel)]="nouvelIntervenantRole" name="nouvelIntervenantRole" placeholder="Rôle (ex. collaborateur)" />
          <button class="btn ghost" type="button" (click)="ajouterIntervenantInitial()" [disabled]="!nouvelIntervenantId">+ Ajouter</button>
        </div>
        @if (intervenantsInitiaux().length) {
          <div class="verifies" style="margin-bottom:12px">
            @for (i of intervenantsInitiaux(); track i.id) {
              <span class="chip">{{ i.nom }} ({{ i.role_dossier }}) <button class="lien-x" type="button" (click)="retirerIntervenantInitial(i.id)">✕</button></span>
            }
          </div>
        }
        <p class="muted" style="margin:-8px 0 12px">Modifiable après création, depuis la fiche dossier.</p>

        @if (auth.peut('dossiers.pro_bono.declarer')) {
          <label class="pb">
            <input type="checkbox" [(ngModel)]="dossier.pro_bono" (ngModelChange)="proBonoChange()" name="proBono" />
            Dossier pro bono (soumis au quota mensuel, frais de procédure minimum plutôt que le seuil d'honoraires classique — réservé aux dossiers attribués à un associé, y compris sur saisie déléguée à un collaborateur)
          </label>
        }

        @if (doublonsDossier().length) {
          <div class="doublon">
            <b>⚠ Dossier(s) déjà ouvert(s) pour ce client{{ dossier.code_matiere ? ' dans la même matière' : '' }} :</b>
            @for (d of doublonsDossier(); track d.id) {
              <p>
                <a class="lien" [routerLink]="['/dossiers', d.id]" target="_blank">{{ d.numero }} — {{ d.intitule }}</a>
                ({{ d.statut | libelle:'statutDossier' }}, ouvert le {{ d.date_ouverture | date:'dd/MM/yyyy' }})
                @if (!d.meme_client) {
                  <span class="hint"> — pour « {{ d.client_nom }} », une fiche client au nom quasi identique : vérifiez qu'il ne s'agit pas de deux fiches pour le même client (Clients & KYC).</span>
                }
                @if (d.meme_adverse) { <span class="tag haute">même partie adverse</span> }
                @if (d.pole === 'contentieux') {
                  <a class="btn ghost sm" style="margin-left:8px" [routerLink]="['/dossiers', d.id]" [queryParams]="paramsNouvelleProcedure()">Ajouter une procédure à ce dossier</a>
                }
              </p>
            }
            <div class="upload">
              <button class="btn ghost" type="button" (click)="doublonsDossier.set([])" [disabled]="creation()">Annuler, je vérifie</button>
              <button class="btn" type="button" (click)="creerDossier(true)" [disabled]="creation()">{{ creation() ? 'Création…' : 'Créer quand même' }}</button>
            </div>
          </div>
        } @else {
          <button class="btn" (click)="creerDossier()" [disabled]="creation() || !formValide()">
            {{ creation() ? 'Création…' : 'Créer le dossier' }}
          </button>
        }
        @if (erreurCreation()) { <p class="err">{{ erreurCreation() }}</p> }
      </section>
    }
  `,
  styles: [`
    .bandeau-courrier{background:var(--light);border-left:3px solid var(--gold);border-radius:8px;padding:10px 14px;font-size:var(--fs-base);color:var(--slate);margin-bottom:14px}
    .in{display:block;width:100%;max-width:520px;border:1px solid var(--line);border-radius:8px;padding:9px 12px;margin:4px 0 12px;font-size:var(--fs-md)}
    label{font-size:var(--fs-sm);color:var(--slate);font-weight:600}
    .result{margin-top:16px;border-radius:10px;padding:14px 16px}
    .result.ok{background:#e3f5ec;border:1px solid #9ed9bd}
    .result.warn{background:#fffaf0;border:1px solid #f0dcae}
    .match{margin-top:8px;font-size:var(--fs-base)}
    .terme{font-weight:600}
    .chip{display:inline-block;background:#fff;border:1px solid var(--line);border-radius:12px;padding:2px 9px;margin:2px;font-size:var(--fs-sm)}
    .lien-x{background:none;border:none;color:var(--slate);cursor:pointer;font-size:var(--fs-xs);padding:0 0 0 4px}
    .mc-ligne{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}
    .mc-ligne:last-child{border-bottom:none}
    .mc-info{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:var(--fs-base)}
    .mc-statut{font-size:var(--fs-xs);font-weight:600;border-radius:10px;padding:2px 9px}
    .mc-statut.mc-attente{background:#fffaf0;color:#9a6c12}
    .mc-statut.mc-accepte{background:#e3f5ec;color:#1e7a4c}
    .mc-statut.mc-refuse{background:#fdeeee;color:#a13b3b}
    .mc-actions{display:flex;gap:10px;flex-shrink:0}
    .mc-masquer{color:var(--grey)}
    button.lien{background:none;border:none;font:inherit;padding:0}
    .upload{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
    .upload select{border:1px solid var(--line);border-radius:8px;padding:8px 10px;font-size:var(--fs-base)}
    .decision{margin-top:14px}
    .decision .btns{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
    .decision-finale{margin-top:12px;font-size:var(--fs-md)}
    .grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}
    .col2{grid-column:1 / -1}
    textarea.in{font-family:inherit;resize:vertical}
    .pb{display:flex;align-items:center;gap:8px;font-size:var(--fs-base);color:var(--slate);margin:6px 0 14px;cursor:pointer}
    .pb input{width:auto}
    .verifies{margin-top:10px;font-size:var(--fs-base)}
    .verifies .terme{display:block;margin-top:6px}
    .hint{font-size:var(--fs-sm);color:#9a6c12;margin:-6px 0 12px}
    .hint .lien{color:#9a6c12;text-decoration:underline}
    .lien{background:none;border:none;color:var(--gold);cursor:pointer;font-size:inherit;padding:0;text-decoration:underline}
    .muted{color:var(--grey);font-size:var(--fs-sm)}
    .inline-client{background:var(--light);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:16px}
    .doublon{background:#fff;border:1px solid #f0dcae;border-radius:8px;padding:12px 14px;margin-top:4px}
    .doublon p{margin:4px 0;font-size:var(--fs-base)}
    .doublon .lien{color:var(--gold);text-decoration:underline}
  `],
})
export class OuvertureComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly auth = inject(AuthService);
  readonly libelleRole = libelleRole;

  clientNom = '';
  partiesAdverses = '';
  motif = '';
  readonly resultat = signal<any | null>(null);
  readonly decisionPrise = signal<string | null>(null);
  readonly chargement = signal(false);
  readonly erreur = signal('');

  // Étape 2 — création du dossier une fois l'absence de conflit confirmée
  // (ou le conflit potentiel accepté par un associé). numero généré
  // automatiquement côté serveur (référencement automatique, AFF-AA-XXX),
  // pas demandé ici. Les parties adverses saisies à l'étape 1 sont reprises
  // ici (éditables) plutôt que de disparaître après le contrôle des
  // conflits — corrige un gap signalé par l'utilisateur : le client et les
  // parties adverses vérifiés n'apparaissaient nulle part ensuite.
  // Sélecteur client principal/additionnel (21/08/2026, diagnostic
  // utilisateur) — ne précharge plus la liste complète des clients (capée
  // à 200, sans recherche) : <app-client-picker> interroge GET /api/clients
  // ?q= à la demande (voir client-picker.component.ts).
  readonly utilisateurs = signal<any[]>([]);
  readonly creation = signal(false);
  readonly erreurCreation = signal('');
  partiesAdversesEdit = '';
  // mode_honoraires démarre volontairement vide (18/09/2026, discipline de
  // facturation Bloc A) — un ancien défaut silencieux sur 'forfait'
  // permettait de créer un dossier sans jamais vraiment choisir un mode,
  // sans que rien ne le signale. Le placeholder vide du <select> force un
  // choix actif, y compris « Autre » en cas d'urgence.
  dossier: any = { pole: 'contentieux', mode_honoraires: '', urgence: 'moyenne', pro_bono: false, instance_degre: 'premiere_instance', code_matiere: '', montant_litige_sens: 'indetermine', montant_convenu_devise: 'XOF' };
  // 'abonnement' retiré le 09/10/2026 : le montant convenu d'une
  // convention-cadre vit désormais sur la fiche client (une seule somme
  // pour tous les dossiers du client), plus par dossier.
  readonly MODES_MONTANT_CONVENU = ['forfait', 'consultation'];
  readonly devisesHonoraires = DEVISES_HONORAIRES;
  readonly tauxChange = signal<TauxChange[]>([]);
  equivalentConvenu() { return equivalentIndicatif(this.dossier.montant_convenu, this.dossier.montant_convenu_devise, this.tauxChange()); }

  // Intitulé du dossier (30/08/2026, demande utilisateur) — suggéré
  // automatiquement (« Client c/ Partie adverse » en contentieux, client
  // seul en conseil) dès que client/pôle/parties adverses sont connus, mais
  // reste un champ texte libre ordinaire : dernière valeur suggérée gardée
  // en mémoire (intituleAutoGenere) pour ne re-suggérer que tant que
  // l'utilisateur n'a pas lui-même modifié le champ — même garde
  // anti-écrasement que <app-client-picker> (21/08/2026). Ne s'applique
  // qu'à la création : une fois le dossier créé, `intitule` redevient un
  // champ texte ordinaire, sans re-suggestion (voir dossier-detail).
  intituleDossier = '';
  private intituleAutoGenere: string | null = null;
  nomClientPrincipal: string | null = null;

  // Dossier antérieur à JURIA (10/09/2026, idée de l'utilisateur) — la
  // référence et date_ouverture restent générées normalement (comme un
  // dossier neuf, décision actée pour ne pas alourdir le processus) ;
  // seule date_ouverture_origine (purement informative) est saisissable ici.
  dossierAnterieur = false;

  private joindre(items: string[]): string {
    const liste = items.filter(Boolean);
    if (liste.length <= 1) return liste[0] ?? '';
    return `${liste.slice(0, -1).join(', ')} et ${liste[liste.length - 1]}`;
  }

  private composerIntitule(): string {
    const clients = this.joindre([this.nomClientPrincipal ?? '', ...this.clientsAdditionnels().map((c) => c.nom)]);
    if (!clients) return '';
    if (this.dossier.pole !== 'contentieux') return clients;
    const parties = this.joindre(this.partiesAdversesEdit.split(',').map((s) => s.trim()));
    return parties ? `${clients} c/ ${parties}` : clients;
  }

  suggererIntitule(): void {
    const suggestion = this.composerIntitule();
    if (!suggestion) return;
    // Ne remplace le champ que s'il est vide ou encore égal à la dernière
    // suggestion — jamais si l'utilisateur l'a personnalisé entre-temps.
    if (!this.intituleDossier || this.intituleDossier === this.intituleAutoGenere) {
      this.intituleDossier = suggestion;
    }
    this.intituleAutoGenere = suggestion;
  }

  // Clients contractuels / abonnement — ancrage par CLIENT (09/10/2026) :
  // dès qu'un client déjà sous convention-cadre est choisi comme client
  // principal, le mode d'honoraires n'est plus un choix — il sera de
  // toute façon forcé à "abonnement" côté serveur (voir
  // resoudreModeHonorairesEffectif, dossiers.js) ; fixé ici aussi côté
  // écran pour que la validation avant soumission n'exige pas un choix
  // devenu sans objet.
  readonly clientPrincipalSousConvention = signal(false);

  onClientPrincipalChoisi(c: any): void {
    this.nomClientPrincipal = c ? (c.denomination || `${c.prenom ?? ''} ${c.nom ?? ''}`.trim()) : null;
    this.suggererIntitule();
    this.clientPrincipalSousConvention.set(false);
    if (c?.id) this.verifierConventionClient(c.id);
  }

  // 22/10/2026 — le blocage « Abonnement » n'était posé que lorsque le client
  // était choisi à la main dans la liste (onClientPrincipalChoisi) ; la
  // présélection automatique par le nom saisi à l'étape 1
  // (preselectionnerClient) posait client_id sans jamais vérifier la
  // convention-cadre : d'où des écrans bloqués chez certains utilisateurs et
  // pas chez d'autres, selon la façon dont le client avait été retenu. Les
  // deux chemins passent maintenant par cette méthode. Le serveur imposait
  // déjà « abonnement » à la création : seul l'affichage divergeait.
  private verifierConventionClient(id: string): void {
    this.api.client(id).subscribe({
      next: (full) => {
        if (this.dossier.client_id !== id) return; // le client a changé entre-temps
        const sousConvention = !!full.abonnement_periodicite;
        this.clientPrincipalSousConvention.set(sousConvention);
        if (sousConvention) this.dossier.mode_honoraires = 'abonnement';
      },
    });
  }

  // Champs conditionnels par pôle (19/08/2026) — matière suit désormais le
  // Guide de référencement des dossiers (table codes_matiere, déjà en base
  // mais jamais branchée jusqu'ici — remplace le domaine listes_valeurs
  // ad hoc créé la veille avant la découverte de ce référentiel officiel).
  // statut procédure/juridiction restent sur listes_valeurs, non concernés
  // par le guide. L'instance (degré) branche la table `instances`.
  readonly matieres = signal<{ code: string; libelle: string; couleur: string }[]>([]);
  readonly statutsProcedure = signal<{ code: string; libelle: string }[]>([]);
  readonly juridictions = signal<{ code: string; libelle: string }[]>([]);
  juridictionChoisie = '';

  chargerMatieres(): void {
    this.api.codesMatiere(this.dossier.pole).subscribe({ next: (l) => this.matieres.set(l) });
  }

  onDossierAnterieurChange(coche: boolean): void {
    if (!coche) this.dossier.date_ouverture_origine = null;
  }

  onPoleChange(): void {
    this.dossier.code_matiere = '';
    this.dossier.matiere = '';
    this.chargerMatieres();
    this.suggererIntitule();
  }

  onMatiereChange(): void {
    const m = this.matieres().find((x) => x.code === this.dossier.code_matiere);
    this.dossier.matiere = m ? m.libelle : '';
  }

  onJuridictionChange(): void {
    if (this.juridictionChoisie === 'autre') { this.dossier.juridiction = ''; return; }
    const j = this.juridictions().find((x) => x.code === this.juridictionChoisie);
    this.dossier.juridiction = j ? j.libelle : '';
  }

  formValide(): boolean {
    return !!(this.dossier.client_id && this.dossier.responsable_id && this.intituleDossier.trim());
  }

  // Trois règles, filtrées ensemble ici — indicatif côté écran, la vraie
  // garde est dans POST/PUT /api/dossiers :
  //  - le responsable doit toujours être un avocat (12/09/2026, demande
  //    explicite de l'utilisateur — voir verifierResponsableEstAvocat côté
  //    serveur) : un juriste ou un stagiaire non-avocat ne peut plus être
  //    désigné, quel que soit qui fait le choix. Il peut en revanche être
  //    ajouté comme Intervenant une fois le dossier créé (fiche dossier) ;
  //  - un dossier pro bono ne peut être attribué qu'à un associé
  //    (30/08/2026) ;
  //  - sur tout dossier, seul un associé peut imputer la responsabilité à
  //    un profil d'avocat subordonné (Of Counsel, collaborateur, avocat
  //    stagiaire) — un compte non-associé ne peut donc désigner qu'un
  //    associé comme responsable, jamais lui-même ni un collègue.
  estAssocie(): boolean {
    return ['associe', 'associe_fondateur'].includes(this.auth.utilisateur()?.role ?? '');
  }

  private readonly rolesAvocat = ['associe', 'associe_fondateur', 'of_counsel', 'avocat_stagiaire', 'collaborateur'];

  responsablesDisponibles(): any[] {
    const base = this.utilisateurs().filter((u) => this.rolesAvocat.includes(u.role));
    if (this.dossier.pro_bono || !this.estAssocie()) {
      return base.filter((u) => u.role === 'associe' || u.role === 'associe_fondateur');
    }
    return base;
  }

  proBonoChange(): void {
    if (this.dossier.pro_bono && !this.responsablesDisponibles().some((u: any) => u.id === this.dossier.responsable_id)) {
      this.dossier.responsable_id = '';
    }
  }

  // Clients additionnels (18/08/2026) — un même dossier peut comporter
  // plusieurs identités clientes (personnes physiques ou morales). Stocke
  // désormais {id, nom} directement (fourni par le picker au choix) plutôt
  // que de simples ids à résoudre dans une liste préchargée (supprimée).
  readonly clientsAdditionnels = signal<{ id: string; nom: string }[]>([]);

  exclureAdditionnels(): string[] {
    return [this.dossier.client_id, ...this.clientsAdditionnels().map((c) => c.id)].filter(Boolean);
  }

  // Intervenant(s) dès la création (12/09/2026, alignement sur le patron
  // déjà suivi par clients_additionnels/parties_adverses ci-dessus —
  // demande explicite de l'utilisateur : la désignation à la création est
  // tout aussi légitime que la gestion après coup depuis la fiche dossier
  // (qui reste possible, ce champ est purement facultatif). N'importe quel
  // statut, contrairement au Responsable.
  readonly intervenantsInitiaux = signal<{ id: string; nom: string; role_dossier: string }[]>([]);
  nouvelIntervenantId = '';
  nouvelIntervenantRole = '';

  intervenantsDisponibles(): any[] {
    const dejaChoisis = this.intervenantsInitiaux().map((i) => i.id);
    return this.utilisateurs().filter((u) => !dejaChoisis.includes(u.id));
  }

  ajouterIntervenantInitial(): void {
    if (!this.nouvelIntervenantId) return;
    const u = this.utilisateurs().find((x) => x.id === this.nouvelIntervenantId);
    if (!u) return;
    this.intervenantsInitiaux.update((liste) => [
      ...liste,
      { id: u.id, nom: `${u.prenom} ${u.nom}`, role_dossier: this.nouvelIntervenantRole || 'collaborateur' },
    ]);
    this.nouvelIntervenantId = '';
    this.nouvelIntervenantRole = '';
  }

  retirerIntervenantInitial(id: string): void {
    this.intervenantsInitiaux.update((liste) => liste.filter((x) => x.id !== id));
  }

  // Création de client à la volée (19/08/2026) — pour ne pas obliger à
  // quitter l'écran d'ouverture pour créer un client manquant, tout en
  // gardant Clients & KYC comme registre maître (le KYC complet se fait
  // là-bas, cette création inline reste minimale, statut "à faire").
  readonly creationClientCible = signal<'principal' | 'additionnel' | null>(null);
  readonly creationClientEnCours = signal(false);
  readonly erreurNouveauClient = signal('');
  // Contrôle de doublon avant création (20/08/2026) — voir clients.js.
  readonly doublonsClient = signal<any[]>([]);
  nouveauClient: any = { type: 'morale' };

  ouvrirCreationClient(cible: 'principal' | 'additionnel'): void {
    this.nouveauClient = { type: 'morale', denomination: cible === 'principal' ? this.clientNom : '' };
    this.erreurNouveauClient.set('');
    this.doublonsClient.set([]);
    this.creationClientCible.set(cible);
  }

  fermerCreationClient(): void {
    this.creationClientCible.set(null);
    this.doublonsClient.set([]);
  }

  creerClientInline(ignorerDoublon = false): void {
    const cible = this.creationClientCible();
    if (!cible) return;
    this.erreurNouveauClient.set('');
    if (!ignorerDoublon) {
      this.api.verifierDoublonClient(this.nouveauClient).subscribe({
        next: (d) => { if (d.length) this.doublonsClient.set(d); else this.creerClientInlineReellement(cible); },
        error: () => this.creerClientInlineReellement(cible),
      });
      return;
    }
    this.doublonsClient.set([]);
    this.creerClientInlineReellement(cible, true);
  }

  // `ignorerDoublon` (12/10/2026) : trace dans le journal d'audit que la
  // création a eu lieu malgré un doublon déjà signalé, voir routes/clients.js.
  private creerClientInlineReellement(cible: 'principal' | 'additionnel', ignorerDoublon = false): void {
    this.creationClientEnCours.set(true);
    this.api.creerClient(ignorerDoublon ? { ...this.nouveauClient, ignorer_doublon: true } : this.nouveauClient).subscribe({
      next: (r) => {
        this.creationClientEnCours.set(false);
        const nom = this.nouveauClient.denomination || `${this.nouveauClient.prenom ?? ''} ${this.nouveauClient.nom ?? ''}`.trim();
        if (cible === 'principal') {
          this.dossier.client_id = r.id;
          this.chercherDossiersExistants();
          this.nomClientPreselectionne = nom;
          this.nomClientPrincipal = nom;
        } else {
          this.clientsAdditionnels.update((liste) => [...liste, { id: r.id, nom }]);
        }
        this.suggererIntitule();
        this.creationClientCible.set(null);
      },
      error: (e) => { this.creationClientEnCours.set(false); this.erreurNouveauClient.set(e?.error?.error ?? 'Création impossible.'); },
    });
  }

  // Création du dossier depuis un courrier reçu sans dossier (17/10/2026).
  readonly courrierSource = signal<string | null>(null);
  private courrierSourceId: string | null = null;

  ngOnInit(): void {
    this.api.tauxChange().subscribe({ next: (t) => this.tauxChange.set(t), error: () => {} });
    const pc = this.route.snapshot.queryParamMap;
    this.courrierSourceId = pc.get('courrier');
    this.courrierSource.set(pc.get('courrierRef'));
    this.api.utilisateurs().subscribe({ next: (u) => this.utilisateurs.set(u) });
    this.chargerMatieres();
    this.api.listesValeurs('statut_procedure').subscribe({ next: (l) => this.statutsProcedure.set(l) });
    this.api.listesValeurs('juridiction').subscribe({ next: (l) => this.juridictions.set(l) });
    // Lien du mail de décision (?conflit=id, 13/10/2026) — prioritaire sur
    // le localStorage : même si le collaborateur a lancé un autre contrôle
    // entre-temps (localStorage écrasé), cliquer le lien ramène toujours
    // au BON contrôle, celui que le mail concerne précisément.
    const idLien = this.route.snapshot.queryParamMap.get('conflit');
    if (idLien) { this.restaurerControle(idLien); } else { this.restaurerConflitEnCours(); }
    this.chargerMesControles();
  }

  // Bug signalé (13/10/2026) : un rafraîchissement de page pendant l'attente
  // d'une décision de conflit perdait toute trace du contrôle lancé — le
  // collaborateur relançait alors un second contrôle (doublon + 2e e-mail).
  // Patch minimal retenu (option 2) : mémoriser juste l'id du dernier
  // contrôle dans localStorage, le relire au chargement, reconstituer
  // l'écran depuis l'état RÉEL du contrôle côté serveur (pas depuis une
  // copie figée) — il a pu être décidé entre-temps.
  //
  // Limite de ce patch, signalée par l'utilisateur et comblée le même jour
  // par le panneau « Vos contrôles de conflit » ci-dessous : localStorage
  // ne retient qu'UN SEUL contrôle, écrasé dès qu'un nouveau est lancé — si
  // le collaborateur est passé à un autre dossier entre-temps, il perd
  // toute trace du précédent. Le panneau (GET /mes-controles, par
  // créateur, pas par localStorage) retrouve TOUS ses contrôles encore
  // pertinents, quel que soit leur nombre.
  private static readonly CLE_CONFLIT = 'juria.conflit.enattente';

  private memoriserConflitEnCours(id: string): void {
    try { localStorage.setItem(OuvertureComponent.CLE_CONFLIT, id); } catch { /* localStorage indisponible, tant pis */ }
  }

  private oublierConflitEnCours(): void {
    try { localStorage.removeItem(OuvertureComponent.CLE_CONFLIT); } catch { /* idem */ }
  }

  private restaurerConflitEnCours(): void {
    let id: string | null = null;
    try { id = localStorage.getItem(OuvertureComponent.CLE_CONFLIT); } catch { /* idem */ }
    if (id) this.restaurerControle(id);
  }

  // Factorisé (13/10/2026) : utilisé à la fois par le localStorage
  // (restaurerConflitEnCours), le lien du mail (?conflit=, ngOnInit) et
  // « Reprendre » depuis le panneau « Vos contrôles de conflit ».
  private restaurerControle(id: string): void {
    this.api.conflitCheckEtat(id).subscribe({
      next: (c) => this.appliquerControle(c),
      error: () => this.oublierConflitEnCours(), // contrôle introuvable/inaccessible : rien à restaurer
    });
  }

  private appliquerControle(c: any): void {
    this.resultat.set(c);
    this.decisionPrise.set(c.resultat === 'potentiel' && c.decision !== 'en_attente' ? c.decision : null);
    // noms_recherches = "client, partie1, partie2" — 1er élément =
    // client, le reste = parties adverses (même format que verifier()).
    const noms = String(c.noms_recherches || '').split(',').map((s: string) => s.trim()).filter(Boolean);
    this.clientNom = noms[0] || '';
    this.partiesAdverses = noms.slice(1).join(', ');
    this.preselectionnerClient();
    this.memoriserConflitEnCours(c.id);
  }

  // Panneau « Vos contrôles de conflit » (13/10/2026, demande explicite de
  // l'utilisateur) — tous MES contrôles encore pertinents, indépendamment
  // du localStorage. « Reprendre » restaure le contrôle choisi dans le
  // formulaire ; « Masquer » l'acquitte sans toucher à sa décision.
  readonly mesControles = signal<any[]>([]);

  private chargerMesControles(): void {
    this.api.mesControlesConflit().subscribe({ next: (l) => this.mesControles.set(l) });
  }

  reprendreControle(c: any): void {
    this.appliquerControle(c);
    document.getElementById('etape-conflit')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // « Relancer les associés » : créateur seul, tant que le contrôle est en attente ; une relance toutes les 4 h ; e-mail décoché par défaut.
  readonly infoRelanceControle = signal('');
  relancerAssocies(c: any): void {
    const email = confirm('Envoyer aussi la relance par e-mail ?\n\nOK : oui. Annuler : non (cloche seulement).');
    this.api.relancerAssociesConflit(c.id, email).subscribe({
      next: () => this.infoRelanceControle.set('Les associés ont été relancés.'),
      error: (e) => this.infoRelanceControle.set(e?.error?.error ?? 'Relance impossible.'),
    });
  }

  masquerControle(c: any): void {
    this.api.marquerConflitVu(c.id).subscribe({
      next: () => this.mesControles.update((l) => l.filter((x) => x.id !== c.id)),
    });
  }

  partiesAdversesListe(): string[] {
    return this.partiesAdverses.split(',').map((s) => s.trim()).filter(Boolean);
  }

  ajouterClientAdditionnel(c: any): void {
    if (!c) return;
    const nom = c.denomination || `${c.prenom ?? ''} ${c.nom ?? ''}`.trim();
    this.clientsAdditionnels.update((liste) => [...liste, { id: c.id, nom }]);
    this.suggererIntitule();
  }

  retirerClientAdditionnel(id: string): void {
    this.clientsAdditionnels.update((liste) => liste.filter((x) => x.id !== id));
    this.suggererIntitule();
  }

  peutCreer(): boolean {
    const r = this.resultat();
    return !!r && (r.resultat === 'absence' || this.decisionPrise() === 'accepte');
  }

  // Nom affiché par <app-client-picker> pour le client principal quand une
  // sélection est déjà connue (pré-sélection ci-dessous, ou création à la
  // volée) — le picker n'a plus de liste préchargée dans laquelle chercher
  // ce nom lui-même.
  nomClientPreselectionne: string | null = null;

  // Pré-sélectionne le client si son nom (saisi à l'étape 1) correspond
  // exactement, à la casse près, à un client existant — recherché via
  // l'API (21/08/2026 : ne dépend plus d'une liste complète préchargée)
  // ; sinon laisse le champ vide avec l'indice affiché dans le template
  // plutôt que de deviner.
  private preselectionnerClient(): void {
    this.partiesAdversesEdit = this.partiesAdverses;
    if (this.dossier.client_id) return;
    const cible = this.clientNom.trim().toLowerCase();
    if (!cible) return;
    this.api.clients(this.clientNom.trim()).subscribe({
      next: (liste) => {
        const trouve = liste.find((c: any) => {
          const nom = (c.denomination || `${c.prenom} ${c.nom}`).trim().toLowerCase();
          return nom === cible;
        });
        if (trouve) {
          this.dossier.client_id = trouve.id;
          this.chercherDossiersExistants();
          this.nomClientPreselectionne = trouve.denomination || `${trouve.prenom} ${trouve.nom}`;
          this.nomClientPrincipal = this.nomClientPreselectionne;
          this.suggererIntitule();
          this.verifierConventionClient(trouve.id);
        }
      },
    });
  }

  // Contrôle de doublon avant création (09/10/2026, voir dossiers.js
  // verifier-doublon) — comble un gap trouvé en pratique (CX-SOC-2026-0002/
  // 0003, même affaire ouverte deux fois pour le même client), que l'audit
  // doublons du 26/09/2026 n'avait jamais couvert pour la création d'un
  // dossier lui-même. Même principe que creerClientInline : on prévient,
  // sans jamais bloquer, l'utilisateur décide.
  readonly doublonsDossier = signal<any[]>([]);
  // Alerte précoce (13-14/11/2026) : dès que le client est choisi et qu'une partie adverse est saisie, les dossiers du même
  // client contre la même partie sont signalés en haut de l'étape 2, sans attendre le clic sur « Créer le dossier ».
  readonly dossiersExistants = signal<any[]>([]);
  private minuteurExistants: ReturnType<typeof setTimeout> | null = null;
  planifierRechercheExistants(): void {
    if (this.minuteurExistants) clearTimeout(this.minuteurExistants);
    this.minuteurExistants = setTimeout(() => this.chercherDossiersExistants(), 450);
  }
  chercherDossiersExistants(): void {
    const clientId = this.dossier.client_id;
    const adverses = (this.partiesAdversesEdit || '').split(',').map((x: string) => x.trim()).filter(Boolean).join(',');
    if (!clientId || !adverses) { this.dossiersExistants.set([]); return; }
    this.api.verifierDoublonDossier(clientId, undefined, adverses).subscribe({
      next: (liste) => {
        // le client ou les parties ont pu changer pendant l'appel
        if (this.dossier.client_id !== clientId) return;
        this.dossiersExistants.set(liste.filter((d: any) => d.meme_adverse));
      },
      error: () => this.dossiersExistants.set([]),
    });
  }
  // Ouverture guidée (lot 3, 13/11/2026) : au lieu d'ouvrir un second dossier pour la même affaire, on ouvre la fiche du dossier
  // existant avec le formulaire d'ajout de procédure prérempli (juridiction et degré saisis ici). Rien n'est créé automatiquement.
  paramsNouvelleProcedure(): Record<string, string> {
    const p: Record<string, string> = { procedure: 'nouvelle' };
    if (this.dossier.juridiction) p['juridiction'] = this.dossier.juridiction;
    if (this.dossier.instance_degre) p['degre'] = this.dossier.instance_degre;
    return p;
  }

  creerDossier(ignorerDoublon = false): void {
    this.erreurCreation.set('');
    // Discipline de facturation — Bloc A : même garde que côté serveur,
    // pour un retour immédiat plutôt qu'un aller-retour réseau.
    if (!this.dossier.mode_honoraires) {
      this.erreurCreation.set("Mode d'honoraires requis (choisir « Autre » et préciser si non déterminé à ce stade).");
      return;
    }
    if (this.dossier.mode_honoraires === 'autre' && !this.dossier.mode_honoraires_precision?.trim()) {
      this.erreurCreation.set('Précision requise pour le mode d\'honoraires « Autre ».');
      return;
    }
    if (!ignorerDoublon) {
      this.api.verifierDoublonDossier(this.dossier.client_id, this.dossier.code_matiere, this.partiesAdversesEdit).subscribe({
        next: (d) => { if (d.length) this.doublonsDossier.set(d); else this.creerDossierReellement(); },
        error: () => this.creerDossierReellement(),
      });
      return;
    }
    this.doublonsDossier.set([]);
    this.creerDossierReellement(true);
  }

  // `ignorerDoublon` (12/10/2026) : trace dans le journal d'audit que la
  // création a eu lieu malgré un doublon déjà signalé, voir routes/dossiers.js.
  private creerDossierReellement(ignorerDoublon = false): void {
    this.creation.set(true);
    const partiesAdverses = this.partiesAdversesEdit.split(',').map((s) => s.trim()).filter(Boolean);
    // Instance initiale : seulement pertinent en contentieux, et seulement
    // si un degré ou une juridiction a effectivement été renseigné.
    const instanceInitiale = this.dossier.pole === 'contentieux' && (this.dossier.instance_degre || this.dossier.juridiction)
      ? { degre: this.dossier.instance_degre, juridiction: this.dossier.juridiction || null }
      : undefined;
    this.api.creerDossier({
      intitule: this.intituleDossier, ...this.dossier,
      parties_adverses: partiesAdverses,
      clients_additionnels: this.clientsAdditionnels().map((c) => c.id),
      intervenants: this.intervenantsInitiaux().map((i) => ({ utilisateur_id: i.id, role_dossier: i.role_dossier })),
      instance_initiale: instanceInitiale,
      ...(ignorerDoublon ? { ignorer_doublon: true } : {}),
    }).subscribe({
      next: (r) => {
        this.creation.set(false);
        // Acquitte aussi côté serveur (panneau « Vos contrôles ») — pas
        // seulement le localStorage, qui ne couvrait qu'un seul appareil.
        const idControle = this.resultat()?.id;
        if (idControle) this.api.marquerConflitVu(idControle).subscribe();
        this.oublierConflitEnCours();
        // Dossier ouvert depuis un courrier : on lui rattache l'acte (rappels inclus).
        if (this.courrierSourceId) {
          // Venu du parcours « Acte reçu avec audience » : retour à l'écran qui programme l'audience.
          const retourActe = this.route.snapshot.queryParamMap.get('retour') === 'acte-audience';
          const suite = () => this.router.navigate(retourActe ? ['/courrier/acte-audience', this.courrierSourceId] : ['/dossiers', r.id]);
          this.api.orienterCourrier(this.courrierSourceId, { decision: 'cree', dossier_id: r.id }).subscribe({
            next: suite,
            error: suite,
          });
          return;
        }
        this.router.navigate(['/dossiers', r.id]);
      },
      error: (e) => { this.creation.set(false); this.erreurCreation.set(e?.error?.error ?? 'Création impossible.'); },
    });
  }

  verifier(): void {
    this.chargement.set(true);
    this.erreur.set('');
    this.resultat.set(null);
    this.decisionPrise.set(null);
    const noms = [this.clientNom, ...this.partiesAdversesListe()].filter(Boolean).join(', ');
    // intitule_projet n'est qu'un repère archivé dans conflict_checks (audit,
    // non utilisé par la recherche de conflit elle-même) — l'intitulé final
    // du dossier est désormais composé à l'Étape 2 (voir suggererIntitule()).
    this.api.conflictCheck({ intitule_projet: this.clientNom, noms }).subscribe({
      next: (r) => { this.resultat.set(r); this.chargement.set(false); this.preselectionnerClient(); this.memoriserConflitEnCours(r.id); },
      error: (e) => { this.chargement.set(false); this.erreur.set(e?.error?.error ?? 'Erreur lors du contrôle'); },
    });
  }

  decider(id: string, decision: string): void {
    if (!this.motif) { this.erreur.set('Le motif est obligatoire.'); return; }
    this.erreur.set('');
    this.api.decisionConflit(id, { decision, motif: this.motif }).subscribe({
      next: (r) => this.decisionPrise.set(r.decision),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Décision impossible (rôle associé requis).'),
    });
  }
}
