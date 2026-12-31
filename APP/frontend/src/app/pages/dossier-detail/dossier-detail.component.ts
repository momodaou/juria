import { Component, inject, signal, computed, OnInit } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { ClientPickerComponent } from '../../core/client-picker.component';
import { DocumentPreviewService } from '../../core/document-preview.service';
import { MenuActionsComponent, ActionMenuItem } from '../../core/menu-actions.component';
import { viserElement } from '../../core/cible-notification';
import { libelleRole } from '../../core/roles';
import { LibellePipe } from '../../core/libelles';
import { ApporteursPanelComponent } from '../../core/apporteurs-panel.component';
import { DossierPickerComponent } from '../../core/dossier-picker.component';
import { DEVISES_HONORAIRES, libelleDevise, equivalentIndicatif, TauxChange } from '../../core/devises';
import { LIBELLES_DEGRE, numProcedure, mentionProcedure, mentionProcedureUtile, optionProcedure } from '../../core/procedures';

@Component({
  selector: 'app-dossier-detail',
  standalone: true,
  imports: [LibellePipe, DatePipe, DecimalPipe, RouterLink, FormsModule, ClientPickerComponent, MenuActionsComponent, ApporteursPanelComponent, DossierPickerComponent],
  template: `
    <a routerLink="/dossiers" class="back">← Retour aux dossiers</a>

    @if (dossier(); as d) {
      <div class="dcard">
        <div class="dcard-top">
          <div>
            <h1>{{ d.intitule }}</h1>
            @if (d.objet) { <p class="nature">{{ d.objet }}</p> }
            <div class="sub">
              @if (d.couleur_chemise) { <span class="pastille" [style.background]="couleurCss(d.couleur_chemise)" [title]="'Chemise ' + d.couleur_chemise"></span> }
              <b class="ref">{{ d.numero }}</b> · {{ d.matiere || d.pole }} · {{ d.juridiction_actuelle || d.juridiction }}
            </div>
            @if (d.code_matiere === 'IND') {
              <p class="hint-ind">Référencé provisoirement (matière indéterminée) — choisissez la matière définitive dans « Modifier la fiche » dès qu'elle est connue ; la référence sera alors reconstruite automatiquement.</p>
            }
          </div>
          <div style="display:flex;gap:10px;align-items:center">
            <span class="tag" [class.haute]="d.urgence === 'haute'">Urgence {{ d.urgence }}</span>
            @if (modeEdition() || auth.peut('dossiers.modifier')) {
              <button class="btn ghost" (click)="modeEdition() ? annulerEdition() : activerEdition(d)">
                {{ modeEdition() ? 'Annuler' : 'Modifier' }}
              </button>
            }
            @if (auth.peut('dossiers.archiver') && d.statut !== 'archive') {
              <button class="btn ghost" (click)="archiverDossier()">Archiver</button>
            }
            @if (auth.peut('dossiers.supprimer')) {
              <button class="btn ghost danger" (click)="supprimerDossier()">Supprimer</button>
            }
          </div>
        </div>
        <div class="meta">
          <div>
            <span>Client</span><b>{{ d.client_nom }}</b>
            @if (instanceActuelle(d); as ia) {
              @if (libelleStatutPartie(ia.statut_partie, ia.degre, ia.statut_partie_precision); as sp) {
                <div class="montant-sens">({{ sp }})</div>
              }
            }
          </div>
          <div><span>Responsable</span><b>{{ d.responsable_nom }}</b></div>
          <div>
            <span>Ouvert le</span><b>{{ d.date_ouverture ? (d.date_ouverture | date:'dd/MM/yyyy') : '—' }}</b>
            @if (d.date_ouverture_origine) {
              <div class="montant-sens">(dossier antérieur — ouvert au cabinet le {{ d.date_ouverture_origine | date:'dd/MM/yyyy' }})</div>
            }
          </div>
          <!-- 26/10/2026 — réservé au contentieux : un dossier de conseil n'a pas de
               litige. Un éventuel montant déjà saisi reste visible, sous un
               libellé neutre. -->
          @if (d.pole === 'contentieux' || d.montant_litige) {
            <div>
              <span>{{ d.pole === 'contentieux' ? 'Montant du litige' : 'Montant concerné' }}</span>
              <b>{{ d.montant_litige ? (d.montant_litige | number) + ' FCFA' : '—' }}</b>
              @if (libelleSensMontant(d.montant_litige_sens, d.montant_litige_sens_precision); as sens) {
                <div class="montant-sens">({{ sens }})</div>
              }
            </div>
          }
          <div><span>État du dossier</span><b>{{ d.statut | libelle:'statutDossier' }}</b></div>
          <div><span>Phase</span><b>{{ d.phase | libelle:'phase' }}</b></div>
          <div>
            <span>Mode d'honoraires</span>
            <b>{{ sousConvention(d) ? 'abonnement' : (d.mode_honoraires || '—') }}{{ d.pro_bono ? ' (Pro bono)' : '' }}</b>
            @if (auth.peut('dossiers.pro_bono.declarer')) {
              <div class="montant-sens"><button class="lien" (click)="basculerProBono()">{{ d.pro_bono ? 'Retirer le statut pro bono' : 'Marquer pro bono' }}</button></div>
            }
            @if (d.mode_honoraires === 'autre' && d.mode_honoraires_precision) {
              <div class="montant-sens">({{ d.mode_honoraires_precision }})</div>
            }
            @if (d.montant_convenu_xof) {
              <div class="montant-sens">Montant convenu : {{ d.montant_convenu_xof | number }} {{ libelleDevise(d.montant_convenu_devise) }}@if (equivalent(d); as eq) { <span [class.taux-ancien]="eq.ancien" [title]="eq.ancien ? 'Taux ancien (plus de 30 jours) : à mettre à jour' : ''">({{ eq.texte }})</span> }</div>
            }
            @if (d.mode_honoraires === 'abonnement') {
              <div class="montant-sens">
                Ce dossier relève de la convention-cadre du client —
                <a class="lien" [routerLink]="['/clients', d.client_id]">voir le détail de la facturation sur la fiche client</a>.
              </div>
            }
            @if (d.lettre_mission_document_id && d.voit_honoraires) {
              <div class="montant-sens">
                Lettre de mission —
                <button type="button" class="lien" (click)="apercuLettreMission(d)">Aperçu</button> ·
                <button type="button" class="lien" (click)="ouvrirLettreMission(d)">Ouvrir</button> —
                @if (d.lettre_mission_retour_le) {
                  retour signé le {{ d.lettre_mission_retour_le | date:'dd/MM/yyyy' }}
                } @else if (auth.peut('courriers.creer')) {
                  <button class="lien" (click)="marquerRetourLettreMission()">Marquer le retour signé</button>
                } @else {
                  retour non encore signé
                }
              </div>
            }
          </div>
          <!-- 09/10/2026, repositionné le 09/10/2026 (2e passe, retour utilisateur :
               « entre-mêlées avec les sous-rubriques ») — rattaché au pied de l'en-tête
               plutôt que laissé en texte libre entre la carte et les panneaux suivants,
               où « Créé par »/« Dernière modification » se confondaient visuellement
               avec les liens rapides et les sections du dessous. -->
          <div class="dcard-foot">
            <span>
              Créé par <b>{{ d.cree_par_code || d.cree_par_nom || '—' }}</b>
              @if (d.cree_le) { le {{ d.cree_le | date:'dd/MM/yyyy à HH:mm' }} }
            </span>
            @if (d.derniere_modification; as dm) {
              <span class="dcard-foot-sep">
                Dernière modification par <b>{{ dm.utilisateur_code || dm.utilisateur_nom || '—' }}</b>
                — {{ libelleActionAudit(dm.action) }} — {{ dm.horodatage | date:'dd/MM/yyyy à HH:mm' }}
              </span>
            }
          </div>
        </div>
      </div>

      @if (erreur()) { <p class="err" style="margin:12px 0 0">{{ erreur() }}</p> }

      <app-apporteurs-panel [dossierId]="d.id" />

      <div class="liens-rapides">
        @if (compteursLiens().factures !== null) {
          <a class="lien" [routerLink]="['/facturation']" [queryParams]="{ dossier: d.id, dossierLabel: d.numero }">Factures ({{ compteursLiens().factures }})</a>
        }
        @if (compteursLiens().depenses !== null) {
          <a class="lien" [routerLink]="['/depenses']" [queryParams]="{ dossier: d.id, dossierLabel: d.numero }">Dépenses ({{ compteursLiens().depenses }})</a>
        }
        @if (compteursLiens().retrocessions !== null) {
          <a class="lien" [routerLink]="['/retrocessions']" [queryParams]="{ dossier: d.id, dossierLabel: d.numero }">Rétrocessions ({{ compteursLiens().retrocessions }})</a>
        }
        @if (compteursLiens().courriers !== null) {
          <a class="lien" [routerLink]="['/courrier']" [queryParams]="{ dossier: d.id, dossierLabel: d.numero }">Courrier ({{ compteursLiens().courriers }})</a>
        }
        @if (compteursLiens().taches !== null) {
          <a class="lien" [routerLink]="['/plan-action']" [queryParams]="{ dossier: d.id, dossierLabel: d.numero }">Tâches ({{ compteursLiens().taches }})</a>
        }
      </div>

      <!-- 10/10/2026 — Dossiers connexes (même partie adverse), calculé à
           la volée — voir CLAUDE.md/HISTORY.md. « Même client » retiré le
           13/10/2026 (signal trop faible, déjà couvert par « Voir N
           dossiers » sur la fiche client). -->
      @if (connexes().length) {
        <div class="liens-rapides dossiers-connexes">
          <span class="dc-titre">Dossiers connexes (même partie adverse) :</span>
          @for (c of connexes(); track c.id) {
            <a class="lien" [routerLink]="['/dossiers', c.id]" [title]="c.intitule">{{ c.numero }}</a>
          }
        </div>
      }

      <section class="panel" id="dossiers-lies">
        <h3>Dossiers liés</h3>
        <p class="muted">Reliez ce dossier à un autre dossier de la même affaire (par exemple un appel et une défense à exécution ouverts séparément). Rien n'est déplacé : chaque dossier garde son numéro, son étiquette, ses audiences et ses factures. Le lien se retire à tout moment.</p>
        @if (liens().length) {
          <table>
            <tr><th>Ce dossier…</th><th>Dossier</th><th>Statut</th><th></th></tr>
            @for (l of liens(); track l.id) {
              <tr>
                <td>{{ l.libelle }}</td>
                <td><a class="lien" [routerLink]="['/dossiers', l.autre_id]">{{ l.numero }}</a> — {{ l.intitule }}</td>
                <td>{{ l.statut | libelle:'statutDossier' }}</td>
                <td>@if (auth.peut('dossiers.modifier')) { <button class="lien" (click)="delierDossier(l)">Retirer le lien</button> }</td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucun dossier lié.</p> }
        @if (auth.peut('dossiers.modifier')) {
          <div class="grid2" style="margin-top:12px">
            <div>
              <label>Ce dossier…</label>
              <select class="in" [(ngModel)]="nouveauLien.relation" name="lienRelation">
                <option value="lie_a">est lié à</option>
                <option value="incident_de">est l'incident de</option>
                <option value="a_pour_incident">a pour incident</option>
                <option value="suite_de">est la suite de</option>
                <option value="a_pour_suite">a pour suite</option>
              </select>
            </div>
            <div>
              <label>Dossier</label>
              <app-dossier-picker [valeur]="nouveauLien.dossier_id || null" (valeurChange)="nouveauLien.dossier_id = $event ?? ''"></app-dossier-picker>
            </div>
          </div>
          <button class="btn" (click)="lierDossier()" [disabled]="!nouveauLien.dossier_id || lienEnCours()">{{ lienEnCours() ? 'Enregistrement…' : 'Lier les deux dossiers' }}</button>
          @if (erreurLien()) { <p class="err">{{ erreurLien() }}</p> }
        }
      </section>

      <section class="panel">
        <h3>Référencement & étiquette</h3>
        <div class="etq-row">
          <div class="etq-ref">Référence JURIA : <b class="ref">{{ d.numero }}</b></div>
          <button class="btn ghost" (click)="genererEtiquette(d)">Générer l'étiquette</button>
        </div>
        @if ((d.instances?.length ?? 0) > 1) {
          <div class="etq-row">
            <label for="etqProcedure" style="margin:0">Étiquette pour :</label>
            <select id="etqProcedure" class="in" style="margin:0;max-width:420px" [ngModel]="etiquetteProcedureId()" (ngModelChange)="etiquetteProcedureId.set($event)" name="etqProcedure">
              <option value="">Le dossier (juridiction actuelle)</option>
              @for (p of arbreProcedures(d.instances); track p.id) { <option [value]="p.id">{{ ligneProcedureEtiquette(p) }}</option> }
            </select>
          </div>
        }
        @if (etiquette(); as etq) {
          <div class="etiquette-apercu">
            <div class="etiquette-bande" [style.background]="etq.couleurHex"></div>
            <div class="etiquette-corps">
              <img [src]="etq.qr" alt="QR code — ouvre la fiche du dossier" width="70" height="70" />
              <div>
                <div class="etiquette-num">{{ d.numero }}</div>
                <div class="etiquette-intitule">{{ d.intitule }}</div>
                <div class="etiquette-client"><span class="etiquette-lbl">Client :</span> <b>{{ d.client_nom }}</b></div>
                @if (procedureEtiquette(d); as pe) { <div class="etiquette-sub"><b>{{ ligneProcedureEtiquette(pe) }}</b></div> }
                @if (juridictionEtiquette(d, procedureEtiquette(d))) { <div class="etiquette-sub"><span class="etiquette-lbl">Juridiction :</span> {{ abregeJuridiction(juridictionEtiquette(d, procedureEtiquette(d))) }}</div> }
                <div class="etiquette-chemise">Chemise : <b [style.color]="etq.couleurHex">{{ libelleCouleur(d.couleur_chemise) }}</b></div>
              </div>
            </div>
          </div>
          <div class="etq-row">
            <button class="btn ghost" (click)="imprimerEtiquette(d, etq, [procedureEtiquette(d)])">🖶 Imprimer l'étiquette</button>
            @if ((d.instances?.length ?? 0) > 1) {
              <button class="btn ghost" (click)="imprimerEtiquette(d, etq, arbreProcedures(d.instances))">🖶 Une étiquette par procédure</button>
            }
            <p class="hint" style="margin:0">Bandeau de la couleur de la matière + QR scannable vers la fiche du dossier.</p>
          </div>
        }
      </section>

      @if (modeEdition()) {
        <section class="panel" data-defiler>
          <h3>Modifier la fiche</h3>
          <div class="grid2">
            <div><label>Intitulé</label><input class="in" [(ngModel)]="edit.intitule" name="editIntitule" /></div>
            <div>
              <label>Client</label>
              <app-client-picker [valeur]="edit.client_id" [nomInitial]="nomClientPreselectionne || d.client_nom"
                                  (valeurChange)="edit.client_id = $event"
                                  placeholder="Rechercher le client (nom, RCCM, NIF, email…)"></app-client-picker>
              @if (auth.peut('clients.creer') && creationClientCible() !== 'principal') {
                <button class="btn ghost" type="button" (click)="ouvrirCreationClient('principal')">+ Nouveau client</button>
              }
              @if (creationClientCible() === 'principal') {
                <div class="inline-client" data-defiler>
                  <label>Nouveau client — client principal</label>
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
                      @for (dbl of doublonsClient(); track dbl.id) {
                        <p><a class="lien" [routerLink]="['/clients', dbl.id]" target="_blank">{{ dbl.denomination || (dbl.prenom + ' ' + dbl.nom) }}</a> — {{ dbl.motifs.join(', ') }}</p>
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
            </div>
            <div>
              <label>Pôle</label>
              <select class="in" [(ngModel)]="edit.pole" name="editPole" (ngModelChange)="onEditPoleChange()">
                <option value="contentieux">Contentieux</option>
                <option value="conseil">Conseil</option>
              </select>
            </div>
            <div>
              <label>Matière — discipline</label>
              <select class="in" [(ngModel)]="edit.code_matiere" name="editCodeMatiere" (ngModelChange)="onEditMatiereChange()">
                <option value="">— Sélectionner —</option>
                @for (m of matieres(); track m.code) { <option [value]="m.code">{{ m.code }} — {{ m.libelle }}</option> }
              </select>
              @if (dossier()?.code_matiere === 'IND' && edit.code_matiere && edit.code_matiere !== 'IND') {
                <p class="muted" style="margin:-6px 0 12px">La référence sera reconstruite (sortie du provisoire IND).</p>
              }
            </div>
            <div><label>Juridiction</label><input class="in" [(ngModel)]="edit.juridiction" name="editJuridiction" /></div>

            @if (edit.pole === 'contentieux') {
              <div>
                <label>Statut procédure</label>
                <select class="in" [(ngModel)]="edit.statut_procedure" name="editStatutProcedure">
                  <option value="">— Sélectionner —</option>
                  @for (s of statutsProcedure(); track s.code) { <option [value]="s.code">{{ s.libelle }}</option> }
                </select>
                @if (edit.statut_procedure === 'autre') {
                  <input class="in" [(ngModel)]="edit.statut_procedure_precision" name="editStatutProcedurePrecision" placeholder="Préciser" />
                }
              </div>
              <div><label>Montant du litige (FCFA, facultatif)</label><input class="in" type="number" [(ngModel)]="edit.montant_litige" name="editMontant" /></div>
              <div>
                <label>Réclamé par (facultatif)</label>
                <select class="in" [(ngModel)]="edit.montant_litige_sens" name="editMontantLitigeSens">
                  <option value="indetermine">Indéterminé</option>
                  <option value="reclame_par_client">Réclamation client</option>
                  <option value="reclame_par_partie_adverse">Réclamation adverse</option>
                  <option value="autre">Autre</option>
                </select>
                @if (edit.montant_litige_sens === 'autre') {
                  <input class="in" [(ngModel)]="edit.montant_litige_sens_precision" name="editMontantLitigeSensPrecision" placeholder="Préciser" />
                }
              </div>
            } @else {
              <div class="col2"><label>Cabinet ou avocat partenaire (intermédiaire, facultatif)</label><input class="in" [(ngModel)]="edit.intermediaire" name="editIntermediaire" /></div>
            }

            <div class="col2">
              <label>Nature / objet du dossier</label>
              <textarea class="in" [(ngModel)]="edit.objet" name="editObjet" rows="2"></textarea>
            </div>
            <div>
              <label>Date d'ouverture d'origine (dossier antérieur à JURIA, facultatif)</label>
              <input class="in" type="date" [(ngModel)]="edit.date_ouverture_origine" name="editDateOuvertureOrigine" />
              <p class="muted" style="margin:-6px 0 12px">Purement informatif — sans effet sur la référence ni les alertes.</p>
            </div>

            <div>
              <label>Mode d'honoraires</label>
              <select class="in" [(ngModel)]="edit.mode_honoraires" name="editModeHonoraires" [disabled]="sousConvention(d)">
                <option value="forfait">Forfait</option>
                <option value="temps_passe">Temps passé</option>
                <option value="success_fee">Success fee</option>
                @if (sousConvention(d)) { <option value="abonnement">Abonnement (convention-cadre du client)</option> }
                <option value="consultation">Consultation</option>
                <option value="autre">Autre — à préciser</option>
              </select>
              @if (sousConvention(d)) {
                <span class="hint">Déterminé par la convention-cadre du client — <a class="lien" [routerLink]="['/clients', d.client_id]">voir/modifier sur la fiche client</a>.</span>
              }
              @if (auth.peut('dossiers.pro_bono.declarer')) {
                <span class="hint">
                  <button type="button" class="lien" (click)="basculerProBono()">{{ d.pro_bono ? 'Retirer le statut pro bono' : 'Marquer pro bono' }}</button>
                  — action séparée, soumise au quota mensuel du responsable, sans rapport avec « Enregistrer » ci-dessous.
                </span>
              }
            </div>
            @if (edit.mode_honoraires === 'autre') {
              <div>
                <label>Précision</label>
                <input class="in" [(ngModel)]="edit.mode_honoraires_precision" name="editModeHonorairesPrecision" />
              </div>
            }
            @if (['forfait','consultation'].includes(edit.mode_honoraires)) {
              <div>
                <label>Montant convenu avec le client</label>
                @if (auth.peut('honoraires.modifier')) {
                  <div style="display:flex;gap:8px">
                    <input class="in" type="number" min="0" [(ngModel)]="edit.montant_convenu" name="editMontantConvenu" style="flex:1;min-width:0" />
                    <select class="in" [(ngModel)]="edit.montant_convenu_devise" name="editMontantConvenuDevise" style="width:150px">
                      @for (dv of devisesHonoraires; track dv.code) { <option [value]="dv.code">{{ dv.libelle }}</option> }
                    </select>
                  </div>
                } @else { <input class="in" disabled name="editMontantVerrouille" placeholder="Réservé aux associés" /> }
              </div>
            }
            <div>
              <label>Urgence</label>
              <select class="in" [(ngModel)]="edit.urgence" name="editUrgence">
                <option value="basse">Basse</option>
                <option value="moyenne">Moyenne</option>
                <option value="haute">Haute</option>
              </select>
            </div>
            <div>
              <label>Phase</label>
              <select class="in" [(ngModel)]="edit.phase" name="editPhase">
                @for (p of phases; track p) { <option [value]="p">{{ p }}</option> }
              </select>
            </div>
            <div>
              <label>État du dossier</label>
              <select class="in" [(ngModel)]="edit.statut" name="editStatut">
                <option value="ouvert">Ouvert</option>
                <option value="en_cours">En cours</option>
                <option value="suspendu">Suspendu</option>
                <option value="clos">Clos</option>
                <option value="archive">Archivé</option>
              </select>
            </div>
            <div>
              <label>Responsable</label>
              <select class="in" [(ngModel)]="edit.responsable_id" name="editResponsable">
                @for (u of responsablesDisponibles(); track u.id) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }}</option> }
              </select>
              <span class="hint">Le responsable doit toujours être un avocat (Associé, Associé-fondateur, Of Counsel, Avocat stagiaire, Collaborateur) — un juriste ou un stagiaire non-avocat peut être ajouté en tant qu'Intervenant ci-dessous.</span>
              @if (!estAssocie()) {
                <span class="hint">Seul un avocat associé peut désigner un Of Counsel/collaborateur/avocat stagiaire comme responsable — liste filtrée aux associés.</span>
              }
            </div>
          </div>
          <button class="btn" (click)="enregistrerDossier()" [disabled]="enregistrement()">
            {{ enregistrement() ? 'Enregistrement…' : 'Enregistrer' }}
          </button>
          @if (erreurEdition()) { <p class="err">{{ erreurEdition() }}</p> }
        </section>
      }

      @if (d.pro_bono) {
      <section class="panel">
        <h3>Honoraires — pro bono</h3>
          <div class="meta">
            @if (d.voit_honoraires) { <div><span>Cumul facturé</span><b>{{ d.cumul_xof | number }} FCFA</b></div> }
            <div><span>Seuil applicable</span><b>{{ d.honoraires_seuil_xof | number }} FCFA (frais de procédure pro bono)</b></div>
            <div>
              <span>Statut</span>
              <b>
                <span class="tag"
                      [class.ok]="d.statut_honoraires === 'atteint'"
                      [class.attente]="d.statut_honoraires === 'sous_seuil'"
                      [class.haute]="d.statut_honoraires === 'sans_honoraires'">
                  {{ d.statut_honoraires === 'atteint' ? 'Seuil atteint' : d.statut_honoraires === 'sous_seuil' ? 'Sous le seuil' : 'Sans honoraires' }}
                </span>
              </b>
            </div>
          </div>
          @if (d.alerte_honoraires_j3 || d.alerte_honoraires_j7 || d.alerte_honoraires_j15) {
            <p class="muted" style="margin-top:8px">
              Alertes déjà déclenchées : {{ alertesDeclenchees(d) }}
            </p>
          }
      </section>
      }

      <section class="panel">
        <h3>Clients associés au dossier</h3>
        <p class="muted">
          Client principal : <a class="lien" [routerLink]="['/clients', d.client_id]"><b>{{ d.client_nom }}</b></a>
          (cliquez pour corriger son nom depuis Clients &amp; KYC en cas d'erreur de saisie — sans effet sur son statut KYC).
          D'autres identités clientes (personnes physiques ou morales) peuvent être associées au même dossier ; leur nom
          ci-dessous est également un lien vers leur fiche pour rectification.
        </p>
        @if (d.clients_additionnels?.length) {
          <table>
            <tr><th>Nom</th><th>Type</th><th></th></tr>
            @for (c of d.clients_additionnels; track c.id) {
              <tr>
                <td><a class="lien" [routerLink]="['/clients', c.id]">{{ c.nom }}</a></td>
                <td>{{ libelleTypeClient(c.type) }}</td>
                <td>
                  @if (auth.peut('dossiers.clients_additionnels.gerer')) {
                    <button class="lien" (click)="retirerClient(c.id)">Retirer</button>
                  }
                </td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucun client supplémentaire.</p> }

        @if (auth.peut('dossiers.clients_additionnels.gerer')) {
          <app-client-picker [exclureIds]="exclureAdditionnels(d)" [reinitialiserApresChoix]="true"
                              placeholder="Rechercher un client à ajouter…"
                              (clientChoisi)="ajouterClient($event)"></app-client-picker>
          @if (auth.peut('clients.creer') && creationClientCible() !== 'additionnel') {
            <button class="btn ghost" type="button" style="margin:-4px 0 12px" (click)="ouvrirCreationClient('additionnel')">+ Nouveau client</button>
          }
          @if (creationClientCible() === 'additionnel') {
            <div class="inline-client" data-defiler>
              <label>Nouveau client — client additionnel</label>
              <select class="in" [(ngModel)]="nouveauClient.type" name="ncTypeAdd">
                <option value="morale">Personne morale</option>
                <option value="physique">Personne physique</option>
                <option value="entrepreneur_individuel">Entrepreneur individuel</option>
              </select>
              @if (nouveauClient.type === 'morale') {
                <input class="in" [(ngModel)]="nouveauClient.denomination" name="ncDenominationAdd" placeholder="Dénomination" />
              } @else {
                <div class="grid2">
                  <input class="in" [(ngModel)]="nouveauClient.prenom" name="ncPrenomAdd" placeholder="Prénom" />
                  <input class="in" [(ngModel)]="nouveauClient.nom" name="ncNomAdd" placeholder="Nom" />
                </div>
              }
              <div class="grid2">
                <input class="in" [(ngModel)]="nouveauClient.email" name="ncEmailAdd" placeholder="Email (facultatif)" />
                <input class="in" [(ngModel)]="nouveauClient.telephone" name="ncTelephoneAdd" placeholder="Téléphone (facultatif)" />
              </div>
              <p class="muted" style="margin:-6px 0 10px">KYC laissé « à faire » — à compléter dans Clients &amp; KYC quand vous aurez les pièces.</p>

              @if (doublonsClient().length) {
                <div class="doublon">
                  <b>⚠ Client(s) déjà en base ressemblant à celui-ci :</b>
                  @for (dbl of doublonsClient(); track dbl.id) {
                    <p><a class="lien" [routerLink]="['/clients', dbl.id]" target="_blank">{{ dbl.denomination || (dbl.prenom + ' ' + dbl.nom) }}</a> — {{ dbl.motifs.join(', ') }}</p>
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
                    {{ creationClientEnCours() ? 'Création…' : 'Créer et ajouter' }}
                  </button>
                  <button class="btn ghost" type="button" (click)="fermerCreationClient()">Annuler</button>
                </div>
              }
              @if (erreurNouveauClient()) { <p class="err">{{ erreurNouveauClient() }}</p> }
            </div>
          }
        }
      </section>

      @if (d.pole === 'contentieux') {
        <section class="panel" id="procedures-dossier">
          <h3>Procédures du dossier</h3>
          <p class="muted">Un seul dossier pour toute l'affaire : 1re instance, appel, cassation, et les procédures incidentes (défense à exécution, sursis, opposition…) rattachées à la procédure qu'elles visent. Chaque procédure garde sa juridiction et son n° de rôle.</p>
          @if (d.instances?.length) {
            <div class="defile">
            <table class="procedures">
              <tr><th>Procédure</th><th>Degré</th><th>Juridiction</th><th>N° de rôle</th><th>Statut</th><th>Facturation</th><th>Décision</th><th>Vignette</th><th></th></tr>
              @for (i of arbreProcedures(d.instances); track i.id) {
                <tr>
                  <td class="c-proc" [style.padding-left.px]="10 + i._niveau * 22">
                    <div class="proc-num">@if (i._niveau > 0) { <span class="proc-fleche" aria-hidden="true">↳</span> }{{ numProcedure(i.rang) }}</div>
                    @if (i.nature === 'incidente') {
                      @if (i.type_procedure) { <div class="proc-type">{{ i.type_procedure }}</div> }
                      <div class="proc-sous">Incident de la {{ numProcedure(rangDe(i.parent_instance_id)) }}</div>
                    }
                  </td>
                  <td>
                    {{ libelleDegre(i.degre) }}
                    @if (libelleStatutPartie(i.statut_partie, i.degre, i.statut_partie_precision); as sp) { <div class="proc-sous">{{ d.client_nom }} : {{ sp }}</div> }
                  </td>
                  <td>{{ i.juridiction || '—' }}</td>
                  <td class="sans-coupure">{{ i.numero_role || '—' }}</td>
                  <td>
                    <div class="pile">
                      <span class="tag" [class.ok]="i.statut_procedure === 'terminee'">{{ i.statut_procedure === 'terminee' ? 'Terminée' : 'En cours' }}</span>
                      @if (i.statut_procedure === 'terminee' && i.date_fin) { <span class="proc-sous">le {{ i.date_fin | date:'dd/MM/yyyy' }}</span> }
                    </div>
                  </td>
                  <td>
                    <div class="pile">
                      @if (i.facturation === 'a_part') { <span class="tag">À part</span> } @else { <span class="proc-sous">Incluse</span> }
                      @if (i.pas_facturee) { <span class="tag haute" title="Procédure facturée à part, en cours, sans facture depuis plus de 30 jours">Pas encore facturée</span> }
                    </div>
                  </td>
                  <td>{{ i.decision || '—' }}</td>
                  <td>
                    @if (i.numero_vignette) { <span class="sans-coupure">N°{{ pad7(i.numero_vignette) }}</span> }
                    @else if (i.vignette_dispensee) { <span class="muted">Sans vignette</span> }
                    @else if (d.pole === 'contentieux') {
                      <div class="pile">
                        <span class="tag attente">À affecter</span>
                        @if (auth.peut('depenses.vignettes.mouvement')) {
                          @if (prochainNumeroVignette() !== null) { <button class="lien" (click)="affecterProchaineVignette(i)">Affecter la N°{{ pad7(prochainNumeroVignette() ?? 0) }}</button> }
                          @else { <button class="lien" (click)="commencerVignetteInstance(i)">Saisir le N°</button> }
                        }
                      </div>
                    } @else { — }
                  </td>
                  <td><app-menu-actions [actions]="actionsPourInstance(i)" /></td>
                </tr>
                @if (instanceVignetteEnEdition() === i.id) {
                  <tr class="edition">
                    <td colspan="9">
                      <div class="upload">
                        <input class="in" style="width:160px;margin:0" type="number" [(ngModel)]="vignetteNumeroSaisi" [name]="'vNum' + i.id" placeholder="N° de vignette" list="numerosVignettesDispo" />
                        <button class="lien" (click)="enregistrerVignetteInstance(i)">Enregistrer</button>
                        <button class="lien" (click)="annulerVignetteInstance()">Annuler</button>
                      </div>
                      @if (!d.pro_bono) {
                        <label class="muted" style="display:block;margin-top:6px"><input type="checkbox" [(ngModel)]="vignetteRefacturee" [name]="'vRef' + i.id" /> À refacturer au client en plus des honoraires (décoché : vignette incluse dans les honoraires)</label>
                      }
                      @if (numerosVignettesDisponibles().length) {
                        <p class="muted">Numéros connus disponibles (achat avec plage renseignée) : {{ numerosVignettesAffiches() }}</p>
                      }
                      @if (erreurInstance()) { <p class="err">{{ erreurInstance() }}</p> }
                    </td>
                  </tr>
                }
                @if (instanceEnEdition() === i.id) {
                  <tr class="edition">
                    <td colspan="9">
                      <div class="grid2">
                        <div>
                          <label>Juridiction</label>
                          <select class="in" [(ngModel)]="editInstance.juridiction" name="eiJuridiction">
                            <option value="">— Sélectionner —</option>
                            @for (j of juridictions(); track j.code) { <option [value]="j.libelle">{{ j.libelle }}</option> }
                          </select>
                        </div>
                        <div><label>N° de rôle</label><input class="in" [(ngModel)]="editInstance.numero_role" name="eiNumeroRole" /></div>
                        <div>
                          <label>Statut de {{ d.client_nom }}</label>
                          <select class="in" [(ngModel)]="editInstance.statut_partie" name="eiStatutPartie">
                            <option value="">— Non précisé —</option>
                            @if (d.code_matiere === 'PEN') {
                              <option value="prevenu">Prévenu</option>
                              <option value="partie_civile">Partie civile</option>
                            } @else {
                              <option value="demandeur">{{ libelleStatutPartie('demandeur', i.degre) }}</option>
                              <option value="defendeur">{{ libelleStatutPartie('defendeur', i.degre) }}</option>
                            }
                            <option value="intervenant_volontaire">Intervenant volontaire</option>
                            <option value="intervenant_force">Intervenant forcé</option>
                            <option value="autre">Autre</option>
                          </select>
                        </div>
                        @if (editInstance.statut_partie === 'autre') {
                          <div><label>Préciser le statut</label><input class="in" [(ngModel)]="editInstance.statut_partie_precision" name="eiStatutPartiePrecision" /></div>
                        }
                        <div>
                          <label>Statut de la procédure</label>
                          <select class="in" [(ngModel)]="editInstance.statut_procedure" name="eiStatutProcedure">
                            <option value="en_cours">En cours</option>
                            <option value="terminee">Terminée</option>
                          </select>
                        </div>
                        @if (editInstance.statut_procedure === 'terminee') {
                          <div><label>Date de fin</label><input class="in" type="date" [(ngModel)]="editInstance.date_fin" name="eiDateFin" /></div>
                        }
                        @if (i.nature === 'incidente') {
                          <div><label>Nature de l'incident</label><input class="in" list="typesIncident" [(ngModel)]="editInstance.type_procedure" name="eiTypeProcedure" /></div>
                        }
                        <div>
                          <label>Facturation</label>
                          <select class="in" [(ngModel)]="editInstance.facturation" name="eiFacturation">
                            <option value="incluse">Incluse dans les honoraires du dossier</option>
                            <option value="a_part">Facturée à part</option>
                          </select>
                        </div>
                        <div>
                          <label>Responsable de cette procédure</label>
                          <select class="in" [(ngModel)]="editInstance.responsable_id" name="eiResponsable">
                            <option value="">— celui du dossier —</option>
                            @for (u of avocatsProcedure(); track u.id) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }}</option> }
                          </select>
                        </div>
                        <div class="col2"><label>Décision</label><textarea class="in" rows="2" [(ngModel)]="editInstance.decision" name="eiDecision"></textarea></div>
                      </div>
                      <button class="lien" (click)="enregistrerEditionInstance()">Enregistrer</button>
                      <button class="lien" (click)="annulerEditionInstance()">Annuler</button>
                      @if (erreurInstance()) { <p class="err">{{ erreurInstance() }}</p> }
                    </td>
                  </tr>
                }
              }
            </table>
            </div>
            <datalist id="typesIncident">
              @for (t of typesIncident(); track t.code) { <option [value]="t.libelle"></option> }
            </datalist>
            <datalist id="numerosVignettesDispo">
              @for (n of numerosVignettesDisponibles(); track n) { <option [value]="n"></option> }
            </datalist>
          } @else { <p class="muted">Aucune procédure enregistrée.</p> }

          @if (auth.peut('dossiers.instances.gerer')) {
            <div class="grid2" style="margin-top:12px">
              <div>
                <label>Nature de la procédure</label>
                <select class="in" [(ngModel)]="nouvelleInstance.nature" name="niNature">
                  <option value="principale">Principale (1re instance, appel, cassation…)</option>
                  <option value="incidente">Incidente (défense à exécution, sursis, opposition…)</option>
                </select>
              </div>
              @if (nouvelleInstance.nature === 'incidente') {
                <div>
                  <label>Procédure visée par l'incident</label>
                  <select class="in" [(ngModel)]="nouvelleInstance.parent_instance_id" name="niParent">
                    <option value="">— choisir —</option>
                    @for (p of d.instances; track p.id) { <option [value]="p.id">{{ optionProcedure(p) }}</option> }
                  </select>
                </div>
                <div><label>Nature de l'incident</label><input class="in" list="typesIncident" [(ngModel)]="nouvelleInstance.type_procedure" name="niTypeProcedure" placeholder="Ex. défense à exécution" /></div>
              }
              <div>
                <label>Degré</label>
                <select class="in" [(ngModel)]="nouvelleInstance.degre" name="niDegre">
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
                <label>Juridiction</label>
                <select class="in" [(ngModel)]="nouvelleInstance.juridiction" name="niJuridiction">
                  <option value="">— Sélectionner —</option>
                  @for (j of juridictions(); track j.code) { <option [value]="j.libelle">{{ j.libelle }}</option> }
                </select>
              </div>
              <div><label>N° de rôle (facultatif)</label><input class="in" [(ngModel)]="nouvelleInstance.numero_role" name="niNumeroRole" /></div>
              <div>
                <label>Statut de {{ d.client_nom }}</label>
                <select class="in" [(ngModel)]="nouvelleInstance.statut_partie" name="niStatutPartie">
                  <option value="">— Non précisé —</option>
                  @if (d.code_matiere === 'PEN') {
                    <option value="prevenu">Prévenu</option>
                    <option value="partie_civile">Partie civile</option>
                  } @else {
                    <option value="demandeur">{{ libelleStatutPartie('demandeur', nouvelleInstance.degre) }}</option>
                    <option value="defendeur">{{ libelleStatutPartie('defendeur', nouvelleInstance.degre) }}</option>
                  }
                  <option value="intervenant_volontaire">Intervenant volontaire</option>
                  <option value="intervenant_force">Intervenant forcé</option>
                  <option value="autre">Autre</option>
                </select>
              </div>
              @if (nouvelleInstance.statut_partie === 'autre') {
                <div><label>Préciser le statut</label><input class="in" [(ngModel)]="nouvelleInstance.statut_partie_precision" name="niStatutPartiePrecision" /></div>
              }
            </div>
            <button class="btn" (click)="ajouterInstance()" [disabled]="ajoutInstanceEnCours()">
              {{ ajoutInstanceEnCours() ? 'Ajout…' : '+ Ajouter cette procédure' }}
            </button>
            @if (doublonsInstance().length) {
              <div class="doublon">
                <b>⚠ Une procédure existe déjà à ce degré pour ce dossier :</b>
                @for (d of doublonsInstance(); track d.id) { <p>{{ libelleDegre(d.degre) }} — {{ d.juridiction || '—' }}</p> }
                <div class="upload">
                  <button class="btn ghost" (click)="doublonsInstance.set([])">Annuler, je vérifie</button>
                  <button class="btn" (click)="ajouterInstanceQuandMeme()" [disabled]="ajoutInstanceEnCours()">Ajouter quand même</button>
                </div>
              </div>
            }
            @if (erreurInstance()) { <p class="err">{{ erreurInstance() }}</p> }
          }
        </section>
      }

      <section class="panel">
        <h3>Parties au dossier</h3>
        <p class="muted">Corrigez ici une partie mal saisie à l'ouverture, ou précisez son rôle réel (tiers, co-défendeur…) — cette table n'a aucun lien avec les fiches clients ni leur KYC.</p>
        @if (d.parties?.length) {
          <table>
            <tr><th>Rôle</th><th>Dénomination</th><th>Conseil</th><th></th></tr>
            @for (p of d.parties; track p.id) {
              @if (partieEnEdition() === p.id) {
                <tr>
                  <td>
                    <select class="in" style="margin:0" [(ngModel)]="partieEdit.role" name="peRole">
                      @for (r of rolesPartie; track r.code) { <option [value]="r.code">{{ r.libelle }}</option> }
                    </select>
                  </td>
                  <td><input class="in" style="margin:0" [(ngModel)]="partieEdit.denomination" name="peDenomination" /></td>
                  <td><input class="in" style="margin:0" [(ngModel)]="partieEdit.conseil" name="peConseil" placeholder="Conseil (facultatif)" /></td>
                  <td>
                    <button class="lien" (click)="enregistrerPartie(p.id)" [disabled]="!partieEdit.denomination">Enregistrer</button>
                    <button class="lien" (click)="annulerEditionPartie()">Annuler</button>
                  </td>
                </tr>
              } @else {
                <tr>
                  <td>{{ libelleRolePartie(p.role) }}</td>
                  <td>{{ p.denomination }}</td>
                  <td>{{ p.conseil || '—' }}</td>
                  <td><app-menu-actions [actions]="actionsPourPartie(p)" /></td>
                </tr>
              }
            }
          </table>
        } @else { <p class="muted">Aucune partie enregistrée.</p> }

        @if (partieIdentiteId()) {
          <div class="identite-partie">
            <h4>Identité pour les actes — {{ partieIdentiteNom() }}</h4>
            <p class="muted">Facultatif : repris dans l'Atelier d'actes (une rubrique vide apparaît « [à compléter] »).</p>
            <div class="grille-identite">
              <div>
                <label>Nature</label>
                <select class="in" [(ngModel)]="partieIdent.type_partie" name="piType">
                  <option value="">Non précisée</option>
                  <option value="physique">Personne physique</option>
                  <option value="morale">Personne morale</option>
                </select>
              </div>
              @if (partieIdent.type_partie === 'morale') {
                <div><label>Forme juridique</label><input class="in" [(ngModel)]="partieIdent.forme_juridique" name="piForme" /></div>
                <div><label>RCCM</label><input class="in" [(ngModel)]="partieIdent.rccm" name="piRccm" /></div>
                <div><label>Date d'immatriculation</label><input class="in" type="date" [(ngModel)]="partieIdent.rccm_date" name="piRccmDate" /></div>
                <div><label>Capital social</label><input class="in" [(ngModel)]="partieIdent.capital_social" name="piCapital" /></div>
                <div><label>Représentant légal</label><input class="in" [(ngModel)]="partieIdent.representant_nom" name="piRepNom" /></div>
                <div><label>Qualité du représentant</label><input class="in" [(ngModel)]="partieIdent.representant_qualite" name="piRepQualite" /></div>
                <div><label>Droit applicable (société étrangère)</label><input class="in" [(ngModel)]="partieIdent.droit_applicable" name="piDroit" /></div>
              } @else if (partieIdent.type_partie === 'physique') {
                <div>
                  <label>Civilité</label>
                  <select class="in" [(ngModel)]="partieIdent.civilite" name="piCivilite">
                    <option value="">—</option>
                    <option value="M">Monsieur</option>
                    <option value="Mme">Madame</option>
                    <option value="Mlle">Mademoiselle</option>
                  </select>
                </div>
                <div><label>Profession</label><input class="in" [(ngModel)]="partieIdent.profession" name="piProfession" /></div>
                <div><label>Date de naissance</label><input class="in" type="date" [(ngModel)]="partieIdent.date_naissance" name="piNaissance" /></div>
                <div><label>Lieu de naissance</label><input class="in" [(ngModel)]="partieIdent.lieu_naissance" name="piLieuNaissance" /></div>
                <div><label>Père</label><input class="in" [(ngModel)]="partieIdent.pere" name="piPere" /></div>
                <div><label>Mère</label><input class="in" [(ngModel)]="partieIdent.mere" name="piMere" /></div>
                <div><label>Nationalité</label><input class="in" [(ngModel)]="partieIdent.nationalite" name="piNationalite" /></div>
              }
              <div><label>Adresse (siège ou domicile)</label><input class="in" [(ngModel)]="partieIdent.adresse" name="piAdresse" /></div>
              <div><label>Boîte postale</label><input class="in" [(ngModel)]="partieIdent.boite_postale" name="piBp" /></div>
              <div><label>Adresse du conseil</label><input class="in" [(ngModel)]="partieIdent.conseil_adresse" name="piConseilAdresse" /></div>
            </div>
            <div class="upload">
              <button class="btn" (click)="enregistrerIdentitePartie()" [disabled]="identitePartieEnCours()">
                {{ identitePartieEnCours() ? 'Enregistrement…' : 'Enregistrer' }}
              </button>
              <button class="btn ghost" (click)="fermerIdentitePartie()">Annuler</button>
            </div>
          </div>
        }

        @if (auth.peut('dossiers.parties.gerer')) {
          <div class="upload">
            <select class="in" style="margin:0;max-width:180px" [(ngModel)]="nouvellePartie.role" name="npRole">
              @for (r of rolesPartie; track r.code) { <option [value]="r.code">{{ r.libelle }}</option> }
            </select>
            <input class="in" style="margin:0;max-width:240px" [(ngModel)]="nouvellePartie.denomination" name="npDenomination" placeholder="Nom de la partie" />
            <input class="in" style="margin:0;max-width:220px" [(ngModel)]="nouvellePartie.conseil" name="npConseil" placeholder="Conseil (facultatif)" />
            <button class="btn" (click)="ajouterPartie()" [disabled]="!nouvellePartie.denomination || ajoutPartieEnCours()">
              {{ ajoutPartieEnCours() ? 'Ajout…' : '+ Ajouter une partie' }}
            </button>
          </div>
          @if (doublonsPartie().length) {
            <div class="doublon">
              <b>⚠ Une partie très proche existe déjà sur ce dossier :</b>
              @for (d of doublonsPartie(); track d.id) { <p>{{ libelleRolePartie(d.role) }} — {{ d.denomination }}</p> }
              <div class="upload">
                <button class="btn ghost" (click)="doublonsPartie.set([])">Annuler, je vérifie</button>
                <button class="btn" (click)="ajouterPartieQuandMeme()" [disabled]="ajoutPartieEnCours()">Ajouter quand même</button>
              </div>
            </div>
          }
          @if (erreurPartie()) { <p class="err">{{ erreurPartie() }}</p> }
        }
      </section>

      <section class="panel">
        <h3>Intervenant(s)</h3>
        <p class="muted">Personnes qui travaillent sur le dossier sans en être responsables (juriste collaborateur, avocat en soutien…) — n'importe quel statut, pluralité libre. Distinct du Responsable ci-dessus.</p>
        @if (d.intervenants?.length) {
          <table>
            <tr><th>Nom</th><th>Statut</th><th>Rôle sur le dossier</th><th></th></tr>
            @for (i of d.intervenants; track i.utilisateur_id) {
              <tr>
                <td>{{ i.nom }}</td>
                <td>{{ libelleRole(i.statut) }}</td>
                <td>{{ i.role_dossier }}</td>
                <td>
                  @if (auth.peut('dossiers.intervenants.gerer')) {
                    <button class="lien" (click)="retirerIntervenant(i.utilisateur_id)">Retirer</button>
                  }
                </td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucun intervenant enregistré.</p> }

        @if (auth.peut('dossiers.intervenants.gerer')) {
          <div class="upload">
            <select class="in" style="margin:0;max-width:220px" [(ngModel)]="nouvelIntervenant.utilisateur_id" name="niUtilisateur">
              <option value="">Choisir une personne…</option>
              @for (u of utilisateurs(); track u.id) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }} ({{ libelleRole(u.role, 'court') }})</option> }
            </select>
            <input class="in" style="margin:0;max-width:220px" [(ngModel)]="nouvelIntervenant.role_dossier" name="niRole" placeholder="Rôle (ex. collaborateur)" />
            <button class="btn" (click)="ajouterIntervenant()" [disabled]="!nouvelIntervenant.utilisateur_id || ajoutIntervenantEnCours()">
              {{ ajoutIntervenantEnCours() ? 'Ajout…' : '+ Ajouter un intervenant' }}
            </button>
          </div>
          @if (erreurIntervenant()) { <p class="err">{{ erreurIntervenant() }}</p> }
        }
      </section>

      <section class="panel">
        <h3>Délais & échéances</h3>
        <p class="muted" style="margin-bottom:12px">Dates légales ou contractuelles à surveiller (recours, prescription, dépôt…). Les audiences se saisissent dans Rôle d'audience et figurent dans la tuile Audiences.</p>
        @if (auth.peut('evenements.creer')) {
          <div class="upload">
            <select [(ngModel)]="dType" name="dtype" style="border:1px solid var(--line);border-radius:8px;padding:8px 10px">
              @for (t of typesEvenementSaisie; track t.code) { <option [value]="t.code">{{ t.libelle }}</option> }
            </select>
            @if (dType === 'autre') {
              <input [(ngModel)]="dPrecision" name="dprecision" placeholder="Préciser…" style="min-width:120px">
            }
            <input [(ngModel)]="dTitre" name="dtitre" placeholder="Intitulé" style="flex:1;min-width:150px">
            <input type="date" [(ngModel)]="dDate" name="ddate">
            <button class="btn" (click)="ajouterDelai()" [disabled]="!dDate || ajoutDelaiEnCours()">{{ ajoutDelaiEnCours() ? 'Ajout…' : 'Ajouter' }}</button>
          </div>
        }
        @if (evenements().length) {
          <table>
            <tr><th>Type</th><th>Intitulé</th><th>Échéance</th><th>Jours</th><th></th></tr>
            @for (e of evenements(); track e.id) {
              <tr [id]="'evenement-' + e.id">
                <td>{{ libelleType(e.type) }}@if (e.type === 'autre' && e.precision) { : {{ e.precision }} }</td><td>{{ e.titre }}</td>
                <td>{{ e.date_echeance | date:'dd/MM/yyyy' }}</td>
                <td>
                  @if (e.statut === 'a_venir') {
                    <span class="tag" [class.haute]="e.jours_restants <= 7">{{ e.jours_restants < 0 ? 'dépassé' : 'J-' + e.jours_restants }}</span>
                  } @else {
                    <span class="tag">{{ e.statut === 'traite' ? 'traité' : 'annulé' }}</span>
                  }
                </td>
                <td><app-menu-actions [actions]="actionsPourDelai(e)" /></td>
              </tr>
              @if (editionDelaiId() === e.id) {
                <tr class="edition">
                  <td colspan="5">
                    <div class="upload">
                      <select [(ngModel)]="delaiForm.type" name="edDType" style="border:1px solid var(--line);border-radius:8px;padding:8px 10px">
                        @if (delaiForm.type === 'audience') { <option value="audience">Audience (ancien)</option> }
                        @for (t of typesEvenementSaisie; track t.code) { <option [value]="t.code">{{ t.libelle }}</option> }
                      </select>
                      @if (delaiForm.type === 'autre') { <input [(ngModel)]="delaiForm.precision" name="edDPrec" placeholder="Préciser…" style="min-width:120px"> }
                      <input [(ngModel)]="delaiForm.titre" name="edDTitre" placeholder="Intitulé" style="flex:1;min-width:150px">
                      <input type="date" [(ngModel)]="delaiForm.date_echeance" name="edDDate">
                    </div>
                    <span class="hint">Changer la date vaut report : les alertes repartent sur la nouvelle date.</span>
                    <button class="lien" (click)="enregistrerDelai()" [disabled]="!delaiForm.date_echeance">Enregistrer</button>
                    <button class="lien" (click)="editionDelaiId.set(null)">Annuler</button>
                  </td>
                </tr>
              }
            }
          </table>
        } @else { <p class="muted">Aucun délai enregistré.</p> }
      </section>

      <!-- 26/10/2026 — pas d'audience en conseil, sauf si le dossier en a déjà. -->
      @if (d.pole === 'contentieux' || audiences().length) {
        <section class="panel">
          <h3>Audiences</h3>
          <p class="muted" style="margin-bottom:12px">La saisie d'une nouvelle audience se fait dans Rôle d'audience (agenda hebdomadaire) — cliquez sur la date d'une audience, ou sur la date d'un renvoi, pour ouvrir la bonne semaine du rôle avec la ligne surlignée. Une audience déjà inscrite peut être corrigée ici comme là-bas (même donnée, mise à jour immédiate dans les deux écrans).</p>
          @if (audiences().length) {
            <table>
              <tr><th>Date</th><th>Type</th><th>Juridiction</th><th>Audiencier</th><th>Résultat</th><th></th></tr>
              @for (a of audiences(); track a.id) {
                <tr [class.urgent]="a.urgente">
                  <td>
                    @if (auth.peut('audiences.consulter')) {
                      <a class="lien" [routerLink]="['/role-audience']" [queryParams]="paramsRoleAudience(a.date_audience, a.id)" title="Voir cette audience au Rôle d’audience">{{ a.date_audience | date:'dd/MM/yyyy' }}@if (a.heure) { {{ ' ' + a.heure }} }</a>
                    } @else { {{ a.date_audience | date:'dd/MM/yyyy' }}@if (a.heure) { {{ ' ' + a.heure }} } }
                  </td>
                  <td>{{ libelleTypeAudience(a.type, a.type_precision) }}</td>
                  <td>
                    {{ a.juridiction || '—' }}
                    @if (mentionProcedureUtile(a.procedure_rang, a.procedure_nature) && (d.instances?.length ?? 0) > 1) {
                      <div class="proc-sous">{{ mentionProcedure(a.procedure_rang, a.procedure_nature, a.procedure_type) }}</div>
                    }
                  </td>
                  <td>{{ a.avocat_nom || '—' }}</td>
                  <td>
                    @if (a.resultat) {
                      {{ libelleResultat(a.resultat, a.resultat_precision) }}@if (a.motif_renvoi) { ({{ a.motif_renvoi }}) }
                      @if (a.prochaine_date) { — renvoyée au @if (auth.peut('audiences.consulter')) { <a class="lien" [routerLink]="['/role-audience']" [queryParams]="paramsRoleAudience(a.prochaine_date)" title="Voir la semaine du renvoi au Rôle d’audience">{{ a.prochaine_date | date:'dd/MM/yyyy' }}</a> } @else { {{ a.prochaine_date | date:'dd/MM/yyyy' }} }@if (a.prochaine_heure) { à {{ a.prochaine_heure.slice(0, 5) }} } }
                      @if (a.resultat === 'decision_rendue' && a.decision_document_id) {
                        <br><button type="button" class="lien" (click)="ouvrirDecision(a)">📄 Décision</button>
                      }
                    } @else { <span class="muted">à venir</span> }
                  </td>
                  <td><app-menu-actions [actions]="actionsPourAudience(a)" /></td>
                </tr>
                @if (editionAudienceId() === a.id) {
                  <tr class="edition">
                    <td colspan="6">
                      <div class="grid2">
                        <div><label>Date</label><input class="in" type="date" [(ngModel)]="editAudience.date_audience" name="eaDate" /></div>
                        <div><label>Heure</label><input class="in" type="time" [(ngModel)]="editAudience.heure" name="eaHeure" /></div>
                        <div><label>Juridiction</label><input class="in" [(ngModel)]="editAudience.juridiction" name="eaJuridiction" /></div>
                        <div>
                          <label>Type</label>
                          <select class="in" [(ngModel)]="editAudience.type" name="eaType">
                            <option value="mise_en_etat">Mise en état</option>
                            <option value="plaidoirie">Plaidoirie</option>
                            <option value="conciliation">Conciliation</option>
                            <option value="refere">Référé</option>
                            <option value="prononce">Prononcé</option>
                            <option value="autre">Autre</option>
                          </select>
                        </div>
                        <div>
                          <label>Audiencier</label>
                          <select class="in" [(ngModel)]="editAudience.avocat_id" name="eaAvocat">
                            <option value="">—</option>
                            @for (u of utilisateursAudiencier(); track u.id) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }}</option> }
                          </select>
                        </div>
                        @if ((d.instances?.length ?? 0) > 1) {
                          <div class="col2">
                            <label>Procédure concernée</label>
                            <select class="in" [(ngModel)]="editAudience.instance_id" name="eaInstance">
                              <option value="">— le dossier en général —</option>
                              @for (p of d.instances; track p.id) { <option [value]="p.id">{{ optionProcedure(p) }}</option> }
                            </select>
                          </div>
                        }
                        <div class="col2"><label>Instructions</label><input class="in" [(ngModel)]="editAudience.instructions" name="eaInstructions" /></div>
                      </div>
                      <div class="actions">
                        <button class="btn" (click)="enregistrerEditionAudience(a)">Enregistrer</button>
                        <button class="btn ghost" (click)="editionAudienceId.set(null)">Annuler</button>
                      </div>
                      @if (erreurEditionAudience()) { <p class="err">{{ erreurEditionAudience() }}</p> }
                    </td>
                  </tr>
                }
                @if (correctionRetourId() === a.id) {
                  <!-- 24/09/2026 — même formulaire que "Saisir/Corriger le
                       retour" du Rôle d'audience, réutilise la même route
                       POST/PUT (corrigerRetourAudience appelle toujours PUT
                       — le serveur distingue lui-même 1re saisie/correction
                       via /retour d'un côté, l'existence préalable d'un
                       resultat de l'autre ; voir CLAUDE.md). -->
                  <tr class="edition">
                    <td colspan="6">
                      <div class="grid2">
                        <div>
                          <label>Résultat</label>
                          <select class="in" [(ngModel)]="retourCorrection.resultat" name="rcResultat">
                            @for (r of resultats(); track r.code) { <option [value]="r.code">{{ r.libelle }}</option> }
                          </select>
                        </div>
                        <!-- 14/10/2026 — même gap que le Rôle d'audience, même
                             jour : libellé libre si "Autre". -->
                        @if (retourCorrection.resultat === 'autre') {
                          <div><label>Préciser</label><input class="in" [(ngModel)]="retourCorrection.resultat_precision" name="rcResultatPrecision" /></div>
                        }
                        @if (retourCorrection.resultat === 'avant_dire_droit') {
                          <div class="col2"><p class="muted">Décision intermédiaire — aucune audience suivante n'est programmée automatiquement. Le dossier apparaît dans la tuile « En attente de réenrôlement » du Tableau de bord jusqu'à la demande de réenrôlement auprès du tribunal.</p></div>
                        }
                        @if (retourCorrection.resultat === 'decision_rendue') {
                          <div class="col2">
                            <label>Document de la décision (jugement/arrêt/ordonnance)</label>
                            @if (a.decision_document_id) {
                              <p class="muted">
                                Déjà joint : <button type="button" class="lien" (click)="ouvrirDecision(a)">{{ a.decision_document_nom }}</button>
                                (<button type="button" class="lien" (click)="telechargerDecision(a)">Télécharger</button>)
                                — en joindre un nouveau remplace cette référence (l'ancien document reste dans les Pièces GED).
                              </p>
                            }
                            <input class="in" type="file" (change)="selectionnerDecisionFichier($event)" />
                            <button type="button" class="btn ghost" [disabled]="!decisionFichier" (click)="televerserDecision(a)">Joindre le document</button>
                            @if (erreurDecision) { <p class="err">{{ erreurDecision }}</p> }
                          </div>
                        }
                        @if (retourCorrection.resultat === 'renvoi') {
                          <div>
                            <label>Motif du renvoi</label>
                            <select class="in" [(ngModel)]="retourCorrection.motif_renvoi_id" name="rcMotif">
                              <option value="">—</option>
                              @for (m of motifsRenvoi(); track m.id) { <option [value]="m.id">{{ m.libelle }}</option> }
                            </select>
                          </div>
                          @if (motifEstAutre(retourCorrection.motif_renvoi_id)) {
                            <div><label>Préciser</label><input class="in" [(ngModel)]="retourCorrection.motif_renvoi_precision" name="rcMotifPrecision" /></div>
                          }
                        }
                        @if (retourCorrection.resultat === 'renvoi' || retourCorrection.resultat === 'delibere') {
                          <!-- 24/09/2026 — étendue à "Mise en délibéré" (date de
                               prononcé, facultative), même règle que le Rôle
                               d'audience — voir CLAUDE.md. -->
                          <div>
                            <label>{{ retourCorrection.resultat === 'renvoi' ? 'Prochaine date' : 'Date de prononcé' }}
                              <span class="muted">{{ retourCorrection.resultat === 'renvoi' ? '(obligatoire pour un renvoi)' : '(facultatif)' }}</span></label>
                            <input class="in" type="date" [(ngModel)]="retourCorrection.prochaine_date" name="rcProchaine" />
                          </div>
                          <!-- 10/10/2026 — heure de la prochaine audience
                               (facultative, toujours), même patron que le Rôle
                               d'audience. -->
                          <div>
                            <label>Heure <span class="muted">(facultatif)</span></label>
                            <input class="in" type="time" [(ngModel)]="retourCorrection.prochaine_heure" name="rcProchaineHeure" />
                          </div>
                        }
                        <div class="col2"><label>Observations</label><input class="in" [(ngModel)]="retourCorrection.observations" name="rcObs" /></div>
                      </div>
                      <div class="actions">
                        <button class="btn" (click)="enregistrerCorrectionRetour(a)">Enregistrer</button>
                        <button class="btn ghost" (click)="correctionRetourId.set(null)">Annuler</button>
                      </div>
                      @if (erreurCorrectionRetour()) { <p class="err">{{ erreurCorrectionRetour() }}</p> }
                    </td>
                  </tr>
                }
              }
            </table>
          } @else { <p class="muted">Aucune audience enregistrée pour ce dossier.</p> }
        </section>
      }

      @if (auth.peut('audiences.consulter')) {
        <section class="panel">
          <h3>Diligences</h3>
          <p class="muted" style="margin-bottom:12px">Rendez-vous, formalités et démarches liés à ce dossier, saisis dans Rôle d'audience (lecture seule ici).</p>
          @if (diligences().length) {
            <table>
              <tr><th>Date</th><th>Type</th><th>Objet</th><th>Lieu</th><th>Responsable</th><th>Statut</th></tr>
              @for (dl of diligences(); track dl.id) {
                <tr>
                  <td>
                    <a class="lien" [routerLink]="['/role-audience']" [queryParams]="paramsRoleDiligence(dl)" title="Voir cette diligence au Rôle d’audience">{{ dl.date_diligence | date:'dd/MM/yyyy' }}@if (dl.heure) { {{ ' ' + dl.heure.slice(0, 5) }} }</a>
                  </td>
                  <td>{{ libelleTypeDiligence(dl.type_diligence, dl.type_precision) }}</td>
                  <td>{{ dl.objet || '—' }}</td>
                  <td>{{ dl.lieu || '—' }}</td>
                  <td>{{ dl.membre_nom || '—' }}</td>
                  <td><span class="tag" [class.haute]="dl.statut === 'a_faire' && estPasseeDiligence(dl)">{{ libelleStatutDiligence(dl.statut) }}</span></td>
                </tr>
              }
            </table>
          } @else { <p class="muted">Aucune diligence enregistrée pour ce dossier.</p> }
          <a class="lien" [routerLink]="['/role-audience']">Ouvrir le Rôle d'audience →</a>
        </section>
      }

      @if (auth.peut('taches.consulter')) {
        <section class="panel">
          <h3>Tâches du dossier</h3>
          <p class="muted" style="margin-bottom:12px">Travail interne à accomplir sur ce dossier (terminées/annulées depuis plus de 30 jours masquées). Création et suivi détaillé dans Tâches.</p>
          @if (tachesDossier().length) {
            <table>
              <tr><th>Tâche</th><th>Responsable</th><th>Échéance</th><th>Priorité</th><th>Statut</th></tr>
              @for (t of tachesDossier(); track t.id) {
                <tr>
                  <td>{{ t.titre }}</td>
                  <td>{{ t.responsable || '—' }}</td>
                  <td>{{ t.echeance ? (t.echeance | date:'dd/MM/yyyy') : '—' }}</td>
                  <td><span class="tag" [class.haute]="t.priorite === 'haute' || t.priorite === 'urgente'">{{ libellePrioriteTache(t.priorite) }}</span></td>
                  <td>{{ libelleStatutTache(t.statut) }}</td>
                </tr>
              }
            </table>
          } @else { <p class="muted">Aucune tâche liée à ce dossier.</p> }
          @if (auth.peut('taches.creer')) {
            @if (afficherFormTache()) {
              <div class="grid2" style="margin:12px 0" data-defiler>
                <div class="col2"><label>Titre</label><input class="in" [(ngModel)]="formTache.titre" name="ftTitre" /></div>
                <div>
                  <label>Type</label>
                  <select class="in" [(ngModel)]="formTache.type" name="ftType">
                    <optgroup label="Travail juridique (technique)">
                      <option value="recherche">Recherche</option>
                      <option value="redaction">Rédaction</option>
                      <option value="revue">Revue</option>
                      <option value="appel_client">Appel client</option>
                      <option value="depot">Dépôt</option>
                    </optgroup>
                    <optgroup label="Administratif / gestion">
                      <option value="facturation">Facturation</option>
                      <option value="relance">Relance</option>
                      <option value="collecte_pieces">Collecte de pièces</option>
                      <option value="autre">Autre</option>
                    </optgroup>
                  </select>
                </div>
                <div>
                  <label>Priorité</label>
                  <select class="in" [(ngModel)]="formTache.priorite" name="ftPriorite">
                    <option value="basse">Basse</option>
                    <option value="normale">Normale</option>
                    <option value="haute">Haute</option>
                    <option value="urgente">Urgente</option>
                  </select>
                </div>
                <div><label>Échéance</label><input class="in" type="date" [(ngModel)]="formTache.echeance" name="ftEcheance" /></div>
                <div>
                  <label>Responsable</label>
                  <select class="in" [(ngModel)]="formTache.responsable_id" name="ftResp">
                    <option value="">Moi-même</option>
                    @for (u of responsablesTache(); track u.id) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }}</option> }
                  </select>
                  @if (!estAvocatTache()) { <span class="hint">Seuls les avocats peuvent confier une tâche à quelqu'un d'autre (règles précises dans Tâches).</span> }
                </div>
                <div class="col2"><label>Instructions <span class="muted">(facultatif)</span></label><input class="in" [(ngModel)]="formTache.description" name="ftDesc" /></div>
              </div>
              <button class="btn" (click)="creerTacheDossier()" [disabled]="!formTache.titre || creationTacheEnCours()">{{ creationTacheEnCours() ? 'Ajout…' : 'Ajouter la tâche' }}</button>
              <button class="lien" (click)="afficherFormTache.set(false)">Annuler</button>
              @if (erreurTache()) { <p class="err">{{ erreurTache() }}</p> }
            }
          }
          <div class="actions-tuile">
            @if (auth.peut('taches.creer') && !afficherFormTache()) {
              <button class="btn" (click)="afficherFormTache.set(true)">+ Nouvelle tâche</button>
            }
            <button type="button" class="btn ghost" [routerLink]="['/plan-action']" [queryParams]="{ dossier: d.id, dossierLabel: d.numero }">Ouvrir les tâches du dossier →</button>
          </div>
        </section>
      }

      <section class="panel">
        <h3>Pièces (GED)</h3>

        @if (auth.peut('documents.creer')) {
          <div class="upload">
            <input type="file" (change)="fichierChoisi($event)" />
            @if (fichier()) {
              <input class="in" [(ngModel)]="nomDocument" name="nomDocument" placeholder="Nom du document (facultatif — l'extension est conservée)" title="Nom sous lequel la pièce sera classée" style="min-width:260px" />
            }
            <select [(ngModel)]="categorie" name="categorie">
              <option value="piece_client">Pièce client</option>
              <option value="correspondance">Correspondance</option>
              <option value="contrat">Contrat</option>
              <option value="conclusions">Conclusions</option>
              <option value="decision">Décision</option>
              <option value="note_interne">Note interne</option>
              <option value="autre">Autre</option>
            </select>
            <select [(ngModel)]="confidentialiteDoc" name="confidentialiteDoc" title="Confidentialité">
              <option value="dossier">Confidentialité : dossier (défaut — tout le cabinet, partageable au client)</option>
              <option value="interne">Confidentialité : interne (tout le cabinet, jamais au client)</option>
              <option value="equipe">Confidentialité : équipe (responsable + intervenants + direction)</option>
              <option value="restreint">Confidentialité : restreint (responsable + direction uniquement)</option>
            </select>
            <button class="btn" (click)="televerser()" [disabled]="!fichier() || envoi()">
              {{ envoi() ? 'Envoi…' : 'Téléverser' }}
            </button>
          </div>
          @if (erreurDepot()) { <p class="err" style="margin:6px 0 12px">{{ erreurDepot() }}</p> }
        }

        @if (documents().length) {
          <table>
            <tr><th>Nom</th><th>Catégorie</th><th>Version</th><th>Statut</th><th>Confidentialité</th><th></th></tr>
            @for (doc of documents(); track doc.id) {
              <tr>
                <td>
                  @if (renommageId() === doc.id) {
                    <input class="in" [(ngModel)]="nomEdit" [name]="'nomEdit'+doc.id" style="min-width:220px" (keydown.enter)="enregistrerNom(doc)" (keydown.escape)="renommageId.set(null)" />
                    <span class="muted">{{ extensionDe(doc.nom) }}</span>
                    <button class="lien" (click)="enregistrerNom(doc)">Enregistrer</button>
                    <button class="lien" (click)="renommageId.set(null)">Annuler</button>
                  } @else { {{ doc.nom }} }
                </td><td>{{ doc.categorie | libelle:'categorieDocument' }}</td>
                <td>v{{ doc.version }}</td><td>{{ doc.statut | libelle:'statutDocument' }}</td>
                <td>
                  @if (confidentialiteEditId() === doc.id) {
                    <select [(ngModel)]="confidentialiteEdit" [name]="'confEdit'+doc.id">
                      <option value="dossier">Dossier (défaut)</option>
                      <option value="interne">Interne</option>
                      <option value="equipe">Équipe</option>
                      <option value="restreint">Restreint</option>
                    </select>
                    <button class="lien" (click)="enregistrerConfidentialite(doc)">Enregistrer</button>
                    <button class="lien" (click)="confidentialiteEditId.set(null)">Annuler</button>
                  } @else {
                    @if (doc.confidentialite && doc.confidentialite !== 'dossier') { <span class="tag haute">{{ libelleConfidentialite(doc.confidentialite) }}</span> } @else { — }
                  }
                </td>
                <td><app-menu-actions [actions]="actionsPourDocument(doc)" /></td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucune pièce.</p> }
      </section>

      <section class="panel">
        <h3>Temps passé</h3>
        @if (auth.peut('temps.creer')) {
          <div class="upload">
            <input type="number" placeholder="Durée (min)" [(ngModel)]="dureeMin" name="duree" style="width:130px" />
            <input type="text" placeholder="Description" [(ngModel)]="descTemps" name="desc" style="flex:1;min-width:180px" />
            @if ((d.instances?.length ?? 0) > 1) {
              <select class="in" style="margin:0;max-width:260px" [(ngModel)]="procedureTemps" name="procTemps">
                <option value="">Procédure : le dossier</option>
                @for (p of arbreProcedures(d.instances); track p.id) { <option [value]="p.id">{{ ligneProcedureEtiquette(p) }}</option> }
              </select>
            }
            <button class="btn" (click)="ajouterTemps()" [disabled]="!dureeMin || ajoutTempsEnCours()">{{ ajoutTempsEnCours() ? 'Ajout…' : 'Ajouter' }}</button>
          </div>
        }
        @if (temps().length) {
          <table>
            <tr><th>Date</th><th>Durée</th><th>Facturable</th><th>Description</th><th>Procédure</th></tr>
            @for (t of temps(); track t.id) {
              <tr>
                <td>{{ t.date_saisie | date:'dd/MM/yyyy' }}</td>
                <td>{{ (t.duree_minutes / 60) | number:'1.1-1' }} h</td>
                <td>{{ t.facturable ? 'Oui' : 'Non' }}</td>
                <td>{{ t.description || '—' }}</td>
                <td>@if (t.procedure_rang) { {{ mentionProcedure(t.procedure_rang, t.procedure_nature, t.procedure_type) }} } @else { — }</td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucun temps saisi.</p> }
      </section>

      <section class="panel">
        <h3>Fil du dossier — communications</h3>
        @if (auth.peut('communications.creer')) {
          <div class="upload">
            <select [(ngModel)]="cType" name="ctype" style="border:1px solid var(--line);border-radius:8px;padding:8px 10px">
              <option value="email">E-mail</option>
              <option value="courrier">Courrier</option>
              <option value="appel">Appel</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="reunion">Réunion / CR d'audience</option>
              <option value="note">Note</option>
            </select>
            <input [(ngModel)]="cSujet" name="csujet" placeholder="Sujet" style="min-width:150px">
            <input [(ngModel)]="cResume" name="cresume" placeholder="Résumé" style="flex:1;min-width:180px">
            <button class="btn" (click)="ajouterComm()" [disabled]="!cSujet || ajoutCommEnCours()">{{ ajoutCommEnCours() ? 'Enregistrement…' : 'Enregistrer' }}</button>
          </div>
        }
        @if (communications().length) {
          <table>
            <tr><th>Date</th><th>Type</th><th>Sujet</th><th>Résumé</th></tr>
            @for (c of communications(); track c.id) {
              <tr>
                <td>{{ c.date_comm | date:'dd/MM/yyyy' }}</td>
                <td>{{ c.type | libelle:'typeCommunication' }}</td><td>{{ c.sujet }}</td><td>{{ c.resume || '—' }}</td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucune communication enregistrée.</p> }
      </section>

      @if (auth.peut('ia.resume') || auth.peut('ia.chronologie')) {
        <section class="panel">
          <h3>Assistant IA <span class="ia-tag">projet à valider</span></h3>
          <p class="muted" style="margin-bottom:8px">Un appui, jamais une décision : toute production doit être validée par l'avocat.</p>
          <textarea [(ngModel)]="iaTexte" name="iatexte" rows="4"
            placeholder="Collez ici le texte d'une pièce à résumer…"
            style="width:100%;border:1px solid var(--line);border-radius:8px;padding:10px;font-size:var(--fs-base);font-family:inherit"></textarea>
          <div class="upload" style="margin-top:8px">
            @if (auth.peut('ia.resume')) {
              <button class="btn" (click)="iaResumer()" [disabled]="iaEnCours() || !iaTexte">Résumer (IA)</button>
            }
            @if (auth.peut('ia.chronologie')) {
              <button class="btn" style="background:#fff;border:1px solid var(--line);color:var(--slate)" (click)="iaChrono()" [disabled]="iaEnCours()">Chronologie du dossier (IA)</button>
            }
          </div>
          @if (iaEnCours()) { <p class="muted" style="margin-top:10px">Génération en cours…</p> }
          @if (iaOut()) {
            <div style="margin-top:12px;background:#fffaf0;border:1px solid #f0dcae;border-radius:10px;padding:14px 16px">
              <b style="color:#8a6412">Assistant IA — projet à valider</b>
              <p style="white-space:pre-wrap;font-size:var(--fs-base);margin-top:6px">{{ iaOut() }}</p>
            </div>
          }
        </section>
      }
    } @else if (erreur()) {
      <p class="err">{{ erreur() }}</p>
    } @else {
      <p class="muted">Chargement…</p>
    }
  `,
  styles: [`
    .taux-ancien{color:var(--amber, #b7791f)}
    /* 09/10/2026 — traçabilité procédurale, intégrée au pied de l'en-tête bleu
       (repositionnée le 09/10/2026, 2e passe) plutôt que laissée en texte libre
       entre la carte et les sous-rubriques du dessous. */
    .dcard-foot{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:14px;padding-top:10px;border-top:1px solid rgba(255,255,255,.14);font-size:var(--fs-xs);color:#9aa7bd}
    .dcard-foot-sep::before{content:'·';margin-right:14px;opacity:.6}
    .dcard-foot b{color:#d7dde8}
    .edition td{background:var(--light);padding:12px 14px}
    .hint{display:block;font-size:var(--fs-sm);color:#9a6c12;margin:4px 0 0}
    .upload{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
    .identite-partie{border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:14px 0}
    .identite-partie h4{margin:0 0 4px}
    .grille-identite{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:4px 16px;margin:10px 0}
    .grille-identite label{display:block;font-size:var(--fs-sm);color:var(--slate);font-weight:600}
    .upload select{border:1px solid var(--line);border-radius:8px;padding:8px 10px;font-size:var(--fs-base)}
    .actions-tuile{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}
    .ia-tag{background:#eef;border:1px solid #d5d9f5;color:#43489a;border-radius:12px;padding:2px 9px;font-size:var(--fs-xs);font-weight:600;margin-left:8px}
    .tag.ok{background:#e3f5ec;color:#157a4f}
    .tag.attente{background:#fbf1dc;color:#9a6c12}
    .in{display:block;width:100%;border:1px solid var(--line);border-radius:8px;padding:9px 12px;margin:4px 0 12px;font-size:var(--fs-md)}
    label{font-size:var(--fs-sm);color:var(--slate);font-weight:600}
    .grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}
    .pastille{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
    .ref{font-family:ui-monospace,monospace;letter-spacing:.02em}
    .hint-ind{font-size:var(--fs-sm);color:#9a6c12;margin-top:4px}
    .nature{color:#c3cdde;font-size:var(--fs-base);margin:2px 0 0}
    .liens-rapides{display:flex;flex-wrap:wrap;margin:-6px 0 18px;font-size:var(--fs-base)}
    .dossiers-connexes{align-items:center;gap:8px}
    .dc-titre{color:var(--grey);font-size:var(--fs-sm)}
    .col2{grid-column:1 / -1}
    textarea.in{font-family:inherit;resize:vertical}
    .inline-client{background:var(--light);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:10px 0 14px}
    .doublon{background:#fff;border:1px solid #f0dcae;border-radius:8px;padding:12px 14px;margin-top:4px}
    .doublon p{margin:4px 0;font-size:var(--fs-base)}
    .doublon .lien{color:var(--gold);text-decoration:underline}
    .etq-row{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}
    .etq-ref{font-size:var(--fs-base)}
    .etiquette-apercu{display:inline-flex;border:2px dashed var(--gold);border-radius:8px;overflow:hidden;background:#fff;margin-top:12px}
    .etiquette-bande{width:14px}
    .etiquette-corps{display:inline-flex;gap:14px;align-items:center;padding:12px 16px}
    .etiquette-num{font-size:var(--fs-xl);font-weight:700;color:#1F2A44;letter-spacing:1px;font-family:ui-monospace,monospace}
    .etiquette-intitule{font-size:var(--fs-base);font-weight:600;margin-top:2px}
    .etiquette-client{font-size:var(--fs-base);margin-top:3px;line-height:1.25}
    .etiquette-lbl{color:var(--slate);font-weight:400;margin-right:4px}
    .defile{overflow-x:auto}
    .procedures td{vertical-align:top}
    .procedures .tag{white-space:nowrap}
    .proc-num{font-weight:700;white-space:nowrap}
    .procedures .proc-sous{font-size:var(--fs-base)}
    .procedures .lien{white-space:nowrap}
    .pile .proc-sous{white-space:nowrap}
    .proc-fleche{color:var(--gold);margin-right:5px;font-weight:400}
    .proc-type{font-weight:600;margin-top:2px}
    .proc-sous{font-size:var(--fs-xs);color:var(--grey);margin-top:2px}
    .pile{display:flex;flex-direction:column;align-items:flex-start;gap:5px}
    .sans-coupure{white-space:nowrap}
    .etiquette-sub{font-size:var(--fs-sm);color:var(--slate);margin-top:1px}
    .etiquette-chemise{font-size:var(--fs-xs);margin-top:4px}
    tr.urgent td{background:#fff5f4}
  `],
})
export class DossierDetailComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly auth = inject(AuthService);
  readonly devisesHonoraires = DEVISES_HONORAIRES;
  readonly libelleDevise = libelleDevise;
  readonly tauxChange = signal<TauxChange[]>([]);
  equivalent(d: any) { return equivalentIndicatif(d?.montant_convenu_xof, d?.montant_convenu_devise, this.tauxChange()); }
  private readonly preview = inject(DocumentPreviewService);
  readonly libelleRole = libelleRole;

  private id = '';
  readonly dossier = signal<any | null>(null);
  // Référencement & étiquette (03/09/2026) — gap comblé : la démo HTML de
  // spécification (référence) prévoyait une étiquette imprimable (bandeau
  // couleur de la matière + QR scannable) jamais retranscrite dans
  // l'application réelle jusqu'ici. Entièrement client (comme l'aperçu de
  // document du 21/08/2026) : le QR encode l'URL de la fiche dossier,
  // aucun appel serveur dédié.
  readonly etiquette = signal<{ qr: string; couleurHex: string } | null>(null);
  readonly evenements = signal<any[]>([]);
  // Historique des audiences (11/09/2026, gap comblé — voir CLAUDE.md/HISTORY.md).
  // Liens profonds vers le Rôle d'audience (30/10/2026) : semaine concernée + ligne surlignée ; « retour » ramène à ce dossier.
  paramsRoleAudience(date: string, audienceId?: string): Record<string, string> {
    return { semaine: String(date).slice(0, 10), dossier: this.id, retour: this.id, ...(audienceId ? { audience: audienceId } : {}) };
  }
  paramsRoleDiligence(dl: any): Record<string, string> {
    return { semaine: String(dl.date_diligence).slice(0, 10), diligence: dl.id, dossier: this.id, retour: this.id };
  }
  readonly audiences = signal<any[]>([]);
  readonly diligences = signal<any[]>([]);
  readonly tachesDossier = signal<any[]>([]);
  // Création de tâche depuis la fiche (25/10/2026) : même table, mêmes règles
  // serveur (permission + délégation) que l'écran Tâches.
  readonly afficherFormTache = signal(false);
  readonly creationTacheEnCours = signal(false);
  readonly erreurTache = signal('');
  formTache: any = { type: 'autre', priorite: 'normale', responsable_id: '' };
  // 21/09/2026 — gap comblé : correction d'une audience directement depuis
  // la fiche dossier (même route/donnée que Rôle d'audience, voir
  // CLAUDE.md/HISTORY.md).
  readonly editionAudienceId = signal<string | null>(null);
  readonly erreurEditionAudience = signal('');
  editAudience: any = {};
  // 24/09/2026 — gap signalé par l'utilisateur (« aucune constatation de
  // report ») : correction du RETOUR déjà saisi (résultat/motif/prochaine
  // date/observations) depuis la fiche dossier aussi, pas seulement les
  // champs de planification ci-dessus (editAudience, qui ne touche jamais
  // le résultat). Même route/formulaire que Rôle d'audience.
  readonly correctionRetourId = signal<string | null>(null);
  readonly erreurCorrectionRetour = signal('');
  readonly motifsRenvoi = signal<{ id: string; libelle: string }[]>([]);
  // 26/09/2026 — même catalogue que Rôle d'audience (listes_valeurs
  // domaine=resultat_audience), pour le même menu Résultat.
  readonly resultats = signal<{ code: string; libelle: string }[]>([]);
  decisionFichier: File | null = null;
  erreurDecision = '';
  retourCorrection: any = {};
  readonly documents = signal<any[]>([]);
  readonly erreur = signal('');
  // 26/09/2026 — audit doublons : garde anti-double-clic sur les 3
  // formulaires de la fiche dossier (priorité basse, pas d'avertissement
  // de doublon métier ici — titres/durées/objets souvent légitimement
  // répétés, voir CLAUDE.md).
  readonly ajoutDelaiEnCours = signal(false);
  readonly ajoutTempsEnCours = signal(false);
  readonly ajoutCommEnCours = signal(false);

  // Liens rapides inter-modules (06/09/2026) — la fiche dossier n'affichait
  // jusqu'ici aucune visibilité sur sa Facturation/Dépenses/Rétrocessions/
  // Courrier/Plan d'action, malgré ces 5 modules déjà filtrables par
  // dossier_id côté serveur. `null` tant que non chargé (ou permission
  // absente) : le lien ne s'affiche pas plutôt que d'afficher "0" à tort.
  readonly compteursLiens = signal<{
    factures: number | null; depenses: number | null; retrocessions: number | null;
    courriers: number | null; taches: number | null;
  }>({ factures: null, depenses: null, retrocessions: null, courriers: null, taches: null });

  private chargerLiensRapides(dossierId: string): void {
    if (this.auth.peut('factures.consulter') || this.auth.peut('factures.consulter_dossiers')) {
      this.api.factures('', { dossier_id: dossierId }).subscribe({
        next: (f) => this.compteursLiens.update((c) => ({ ...c, factures: f.length })),
        error: () => {},
      });
    }
    if (this.auth.peut('depenses.consulter')) {
      this.api.depenses({ dossier_id: dossierId }).subscribe({
        next: (d) => this.compteursLiens.update((c) => ({ ...c, depenses: d.length })),
        error: () => {},
      });
    }
    if (this.auth.peut('retrocessions.consulter')) {
      this.api.retrocessions({ dossier_id: dossierId }).subscribe({
        next: (r) => this.compteursLiens.update((c) => ({ ...c, retrocessions: r.length })),
        error: () => {},
      });
    }
    if (this.auth.peut('courriers.consulter')) {
      this.api.courriers({ dossier_id: dossierId }).subscribe({
        next: (c2) => this.compteursLiens.update((c) => ({ ...c, courriers: c2.length })),
        error: () => {},
      });
    }
    if (this.auth.peut('taches.consulter')) {
      this.api.taches(`?dossier_id=${dossierId}`).subscribe({
        next: (t) => { this.tachesDossier.set(t); this.compteursLiens.update((c) => ({ ...c, taches: t.length })); },
        error: () => {},
      });
    }
  }

  // Dossiers connexes (10/10/2026) — même client ou même partie adverse,
  // calculé à la volée côté serveur. Aucune permission dédiée (lecture
  // seule, même dossiers déjà visibles un par un ailleurs dans l'appli).
  readonly connexes = signal<any[]>([]);

  private chargerConnexes(dossierId: string): void {
    this.api.dossierConnexes(dossierId).subscribe({ next: (c) => this.connexes.set(c), error: () => {} });
  }

  // Dossiers liés (14/11/2026) : lien enregistré une fois, lu des deux côtés, réversible, sans rien déplacer.
  readonly liens = signal<any[]>([]);
  readonly lienEnCours = signal(false);
  readonly erreurLien = signal('');
  nouveauLien: { relation: string; dossier_id: string } = { relation: 'lie_a', dossier_id: '' };
  private chargerLiens(dossierId: string): void {
    this.api.dossierLiens(dossierId).subscribe({ next: (l) => this.liens.set(l), error: () => {} });
  }
  lierDossier(): void {
    if (!this.nouveauLien.dossier_id) return;
    this.erreurLien.set('');
    this.lienEnCours.set(true);
    this.api.lierDossier(this.id, this.nouveauLien).subscribe({
      next: () => {
        this.lienEnCours.set(false);
        this.nouveauLien = { relation: 'lie_a', dossier_id: '' };
        this.chargerLiens(this.id);
        this.chargerConnexes(this.id);
      },
      error: (e) => { this.lienEnCours.set(false); this.erreurLien.set(e?.error?.error ?? 'Lien impossible.'); },
    });
  }
  delierDossier(l: any): void {
    if (!window.confirm(`Retirer le lien avec ${l.numero} ? Les deux dossiers restent inchangés.`)) return;
    this.erreurLien.set('');
    this.api.delierDossier(this.id, l.id).subscribe({
      next: () => { this.chargerLiens(this.id); this.chargerConnexes(this.id); },
      error: (e) => this.erreurLien.set(e?.error?.error ?? 'Retrait impossible.'),
    });
  }

  readonly fichier = signal<File | null>(null);
  readonly envoi = signal(false);
  readonly erreurDepot = signal('');
  categorie = 'piece_client';
  // Confidentialité du document GED (28/09/2026) — voir confidentialiteDocuments.js.
  confidentialiteDoc = 'dossier';

  readonly temps = signal<any[]>([]);
  dureeMin: number | null = null;
  procedureTemps = '';
  descTemps = '';

  readonly communications = signal<any[]>([]);
  dType = 'delai_procedure'; dTitre = ''; dDate = ''; dPrecision = '';
  // 10 types (11/09/2026, même liste harmonisée que echeancier.component.ts
  // — les 2 formulaires divergaient avant ce jour) : les 8 déjà prévus par
  // l'ENUM type_evenement plus « Diligence / démarche » et « Autre ».
  // 25/10/2026 — « Audience » n'est plus proposé à la saisie (Rôle d'audience
  // = source unique) ; conservé dans typesEvenement pour libeller l'existant.
  get typesEvenementSaisie() { return this.typesEvenement.filter((t) => t.code !== 'audience'); }

  readonly typesEvenement = [
    { code: 'audience', libelle: 'Audience' },
    { code: 'rendez_vous', libelle: 'Rendez-vous' },
    { code: 'delai_procedure', libelle: 'Délai de procédure' },
    { code: 'delai_recours', libelle: 'Délai de recours' },
    { code: 'echeance_contractuelle', libelle: 'Échéance contractuelle' },
    { code: 'depot', libelle: 'Dépôt' },
    { code: 'relance_client', libelle: 'Relance client' },
    { code: 'prescription', libelle: 'Prescription' },
    { code: 'diligence', libelle: 'Diligence / démarche' },
    { code: 'autre', libelle: 'Autre' },
  ];
  cType = 'email'; cSujet = ''; cResume = '';

  iaTexte = '';
  readonly iaOut = signal('');
  readonly iaEnCours = signal(false);

  // Édition de la fiche (ajout 18/08/2026) — PUT /api/dossiers/:id
  // n'existait pas du tout jusqu'ici (gap signalé par l'utilisateur).
  // Même patron que le verrou optimiste déjà utilisé côté clients
  // (maj_le_attendu), pour rester cohérent entre les deux écrans.
  readonly modeEdition = signal(false);
  readonly enregistrement = signal(false);
  readonly erreurEdition = signal('');
  readonly utilisateurs = signal<any[]>([]);
  // 12/10/2026 — correction de la règle du 21/09/2026 (« tout le monde peut
  // être audiencier ») : administrateur général, administrateur IT et
  // assistante ne peuvent plus être désignés audiencier (restent
  // normalement destinataires de la diffusion du rôle, règle indépendante).
  // Purement indicatif côté écran — la vraie garde est serveur
  // (verifierAudiencierAutorise(), audiences.js).
  readonly utilisateursAudiencier = computed(() =>
    this.utilisateurs().filter((u) => !['admin_general', 'admin_it', 'assistante'].includes(u.role))
  );
  edit: any = {};

  // Seul un associé peut imputer un dossier à un profil d'avocat
  // subordonné (30/08/2026, précision de l'utilisateur) — indicatif côté
  // écran, la vraie garde est dans PUT /api/dossiers/:id.
  estAssocie(): boolean {
    return ['associe', 'associe_fondateur'].includes(this.auth.utilisateur()?.role ?? '');
  }

  // Responsable dossier réservé aux avocats (12/09/2026, demande explicite
  // de l'utilisateur — voir verifierResponsableEstAvocat côté serveur,
  // dossiers.js) : un juriste ou un stagiaire non-avocat ne peut plus être
  // désigné, quel que soit qui fait le choix. Distinct des Intervenant(s)
  // ci-dessous, ouverts à n'importe quel statut. Contrôle NON rétroactif :
  // un dossier déjà en base avec un responsable non-avocat n'est pas
  // touché tant qu'il n'est pas réattribué.
  private readonly rolesAvocat = ['associe', 'associe_fondateur', 'of_counsel', 'avocat_stagiaire', 'collaborateur'];

  responsablesDisponibles(): any[] {
    const base = this.utilisateurs().filter((u) => this.rolesAvocat.includes(u.role));
    if (!this.estAssocie()) {
      return base.filter((u) => u.role === 'associe' || u.role === 'associe_fondateur');
    }
    return base;
  }
  readonly phases = ['consultation', 'ouverture', 'mise_en_etat', 'plaidoirie', 'decision', 'execution', 'recours', 'cloture'];
  // Statut procédure (19/08/2026) — liste_valeurs déjà utilisée à la
  // création (ouverture.component.ts), reprise ici pour l'édition.
  readonly statutsProcedure = signal<{ code: string; libelle: string }[]>([]);
  // Codes matière (Guide de référencement des dossiers, 19/08/2026) —
  // table codes_matiere, pilote la référence et la couleur de chemise.
  readonly matieres = signal<{ code: string; libelle: string; couleur: string }[]>([]);

  // 09/10/2026 — nouvelle maquette de chemises à rabat (4 couleurs
  // physiques réelles, DOC/CLAUDE CODE - JURIA/JFC - 4 CHEMISES A
  // RABAT.pdf) : "dore" fusionne Civil/Foncier/Famille/Immobilier (ni
  // jaune ni orange) — hex extrait par décodage pixel de la maquette,
  // même méthode que le logo du cabinet. "jaune"/"orange" restent dans
  // la table (valeurs mortes, plus aucun code n'y pointe) par prudence.
  private readonly couleursCss: Record<string, string> = {
    rouge: '#c0392b', jaune: '#d4ac0d', bleu: '#2874a6', vert: '#229954',
    orange: '#d35400', violet: '#7d3c98', gris: '#95a5a6', dore: '#C89938',
  };
  couleurCss(couleur: string): string { return this.couleursCss[couleur] ?? '#ccc'; }
  // Nom de la couleur à afficher (le code `dore` s'écrit « Doré »).
  libelleCouleur(couleur: string | null | undefined): string {
    const noms: Record<string, string> = { bleu: 'Bleu', dore: 'Doré', rouge: 'Rouge', vert: 'Vert', violet: 'Violet', gris: 'Gris', jaune: 'Jaune', orange: 'Orange' };
    return couleur ? (noms[couleur] ?? couleur) : '—';
  }

  // 05/10/2026 — étiquette : la juridiction remplace l'avocat responsable
  // sur la ligne « Client · ... » (demande explicite de l'utilisateur,
  // « enlever le nom de l'avocat et faire mentionner la juridiction »).
  // Même règle d'abréviation que role-audience.component.ts (affichage
  // uniquement, jamais écrite en base) — dupliquée ici plutôt que
  // partagée, cohérent avec le reste de ces petits helpers d'affichage.
  abregeJuridiction(j: string | null | undefined): string {
    if (!j) return '—';
    let m = j.match(/^Tribunal de Grande Instance de la Commune\s+([IVXLCDM]+)$/i);
    if (m) return `TGI C${m[1].toUpperCase()}`;
    m = j.match(/^Tribunal de Grande Instance de\s+(.+)$/i);
    if (m) return `TGI ${m[1]}`;
    return j;
  }

  // Étiquettes par procédure (lot 2, 13/11/2026) : même numéro JURIA, même couleur, même QR ; une ligne indique la procédure.
  readonly etiquetteProcedureId = signal<string>('');
  procedureEtiquette(d: any): any | null {
    const id = this.etiquetteProcedureId();
    return id ? (this.arbreProcedures(d.instances).find((x: any) => x.id === id) ?? null) : null;
  }
  ligneProcedureEtiquette(p: any): string {
    return p.nature === 'incidente'
      ? `Incident ${numProcedure(p.rang)} de la ${numProcedure(this.rangDe(p.parent_instance_id))}${p.type_procedure ? ' · ' + p.type_procedure : ''}`
      : `Procédure ${numProcedure(p.rang)} · ${this.libelleDegre(p.degre)}`;
  }
  juridictionEtiquette(d: any, p: any | null): string {
    return (p && p.juridiction) || d.juridiction_actuelle || d.juridiction || '';
  }

  private urlDossier(d: any): string {
    return `${window.location.origin}/dossiers/${d.id}`;
  }

  async genererEtiquette(d: any): Promise<void> {
    try {
      // L'interop CommonJS/ESM du bundler expose les fonctions de 'qrcode'
      // sous .default plutôt que directement sur le module importé — repli
      // sur le module lui-même si .default est absent (robuste aux deux cas).
      const mod: any = await import('qrcode');
      const QRCode = mod.default?.toDataURL ? mod.default : mod;
      const qr = await QRCode.toDataURL(this.urlDossier(d), { width: 170, margin: 1 });
      this.etiquette.set({ qr, couleurHex: this.couleurCss(d.couleur_chemise) });
    } catch (e) {
      console.error('[étiquette] génération échouée', e);
      alert("Impossible de générer l'étiquette (erreur technique). Réessayez ou signalez le problème.");
    }
  }

  private echapperHtml(texte: string): string {
    return (texte ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  }

  imprimerEtiquette(d: any, etq: { qr: string; couleurHex: string }, procedures: (any | null)[] = [null]): void {
    const w = window.open('', '_print_etiquette', 'width=420,height=260');
    if (!w) { alert("Impression bloquée par le navigateur (pop-up) — autorisez les fenêtres pop-up pour JURIA."); return; }
    // 20/10/2026 — le client a sa propre ligne « Client : nom » (le nom peut passer
    // sur deux lignes au lieu d'être tronqué), la juridiction (abrégée) la sienne.
    const client = this.echapperHtml(d.client_nom ?? '—');
    // Une étiquette par entrée de `procedures` (null = étiquette du dossier). En mode procédure, la ligne « Procédure n° … » est
    // ajoutée et l'intitulé ramené à 2 lignes pour que l'étiquette de 100 x 60 mm ne déborde pas.
    const blocs = (procedures.length ? procedures : [null]).map((pr) => {
      const jur = this.juridictionEtiquette(d, pr);
      const juridiction = this.abregeJuridiction(jur) !== '—' ? this.echapperHtml(this.abregeJuridiction(jur)) : '';
      return `<div class="etq"><div class="bande"></div><div class="corps">
        <img class="qr" src="${etq.qr}" alt="QR" />
        <div class="texte">
          <div class="num">${this.echapperHtml(d.numero)}</div>
          <div class="intitule${pr ? ' court' : ''}">${this.echapperHtml(d.intitule)}</div>
          ${pr ? `<div class="proc">${this.echapperHtml(this.ligneProcedureEtiquette(pr))}</div>` : ''}
          <div class="client"><span class="lbl">Client :</span> <b>${client}</b></div>
          ${juridiction ? `<div class="sub"><span class="lbl">Juridiction :</span> ${juridiction}</div>` : ''}
          <div class="chemise">Chemise : <b style="color:${etq.couleurHex}">${this.echapperHtml(this.libelleCouleur(d.couleur_chemise))}</b></div>
        </div>
      </div></div>`;
    }).join('');
    w.document.write(`<html><head><title>Étiquette — ${this.echapperHtml(d.numero)}</title><style>
      /* 29/09/2026 — @page en taille personnalisée (108x59mm) abandonné :
         constaté en réel que la plupart des imprimantes de bureau chargées
         en A4 ignorent cette taille et forcent la mise en page sur une
         feuille A4, ce qui déforme/agrandit tout le contenu (débordement
         du cadre au tirage papier, alors qu'un "Enregistrer en PDF" restait
         correct). Solution robuste : imprimer sur une vraie page A4 (taille
         universellement gérée par tout pilote) et dessiner l'étiquette à
         l'intérieur à sa taille physique fixe et exacte.
         30/09/2026 — ramenée de 108x59mm à 88x49mm (retour utilisateur :
         "un peu grande, elle déborde un peu" à l'usage réel) : largeur
         réduite de 5mm de chaque côté (59→49mm), longueur de 1cm de chaque
         côté (108→88mm). Contenu interne redimensionné en proportion.
         30/09/2026 (suite) — essai à 100x60mm ("Essayons 10 cm sur 6 cm"),
         après un test papier réel encore jugé non concluant sur le format
         88x49mm. Contenu redimensionné en proportion.
         20/10/2026 — cadre de 100x60mm sous-occupé (le texte ne remplissait
         qu'environ les 2/3 de la hauteur disponible) : tailles de police
         augmentées de 2-3px sur chaque ligne, QR inchangé (86px) pour ne
         pas réduire la largeur réservée au texte.
         21/10/2026 — intitulé autorisé sur 3 lignes (au lieu de 2) : mesuré au
         pire cas (intitulé, client et juridiction très longs), le texte occupe
         162 px sur ~199 utiles ; 3 lignes d'intitulé tiennent encore (~183 px). */
      @page { size: A4; margin: 15mm; }
      body{font-family:Arial,Helvetica,sans-serif;margin:0;padding:0;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:calc(297mm - 30mm)}
      .etq{display:flex;border:2px dashed #B08D57;border-radius:8px;overflow:hidden;box-sizing:border-box;width:100mm;height:60mm;flex:none;margin-bottom:8mm;break-inside:avoid}
      .intitule.court{-webkit-line-clamp:2}
      .proc{font-size:13px;font-weight:700;color:#1F2A44;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .bande{width:9px;flex:none;background:${etq.couleurHex}}
      .corps{display:flex;gap:14px;align-items:center;padding:12px 16px;min-width:0;flex:1}
      .qr{width:86px;height:86px;flex:none}
      .texte{min-width:0;overflow:hidden}
      .num{font-size:22px;font-weight:700;letter-spacing:.3px;color:#1F2A44;font-family:ui-monospace,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .intitule{font-size:17px;font-weight:600;margin-top:5px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;line-height:1.25}
      .client{font-size:15px;margin-top:6px;line-height:1.25;color:#1F2A44;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .lbl{color:#6B7280;font-weight:400}
      .sub{font-size:14px;color:#1F2A44;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .chemise{font-size:13px;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .note{margin-top:10px;font-size:11px;color:#6B7280}
      @media print{ .note{ display:none } }
    </style></head><body>
      ${blocs}
      <div class="note">Découper le long du pointillé (100 x 60mm) et coller dans la zone réservée de la chemise.</div>
    </body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  }

  chargerMatieres(pole: string): void {
    this.api.codesMatiere(pole).subscribe({ next: (l) => this.matieres.set(l) });
  }

  onEditPoleChange(): void {
    this.edit.code_matiere = '';
    this.chargerMatieres(this.edit.pole);
  }

  onEditMatiereChange(): void {
    const m = this.matieres().find((x) => x.code === this.edit.code_matiere);
    this.edit.matiere = m ? m.libelle : '';
  }

  // Instances (19/08/2026) — 1re instance/appel/cassation… Table déjà en
  // base mais jamais branchée avant ce jour (voir plan de la session).
  readonly juridictions = signal<{ code: string; libelle: string }[]>([]);
  readonly ajoutInstanceEnCours = signal(false);
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  readonly doublonsInstance = signal<any[]>([]);
  readonly erreurInstance = signal('');
  nouvelleInstance: any = { degre: 'premiere_instance', juridiction: '', nature: 'principale' };
  // Modifier une instance déjà créée (19/09/2026, gap comblé — la route PUT
  // existait déjà côté API mais rien ne l'exposait à l'écran). Le degré
  // n'est volontairement pas modifiable ici : le backend ne l'accepte pas
  // en PUT (changer le degré change le sens des libellés Demandeur/
  // Appelant/etc.) — en cas d'erreur de degré, retirer puis recréer.
  readonly instanceEnEdition = signal<string | null>(null);
  editInstance: any = {};
  // Vignette de plaidoirie ancrée sur l'instance (08/10/2026, voir
  // CLAUDE.md/HISTORY.md) — une seule par instance, numéro obligatoire.
  readonly instanceVignetteEnEdition = signal<string | null>(null);
  readonly numerosVignettesDisponibles = signal<number[]>([]);
  vignetteNumeroSaisi: number | null = null;
  vignetteRefacturee = false;

  // Clients additionnels (ajout 18/08/2026) — un dossier peut désormais
  // comporter plusieurs identités clientes. Sélecteur avec recherche
  // (21/08/2026, diagnostic utilisateur) — ne précharge plus la liste
  // complète des clients, voir client-picker.component.ts.
  exclureAdditionnels(d: any): string[] {
    return [d.client_id, ...(d.clients_additionnels || []).map((c: any) => c.id)].filter(Boolean);
  }

  ajouterClient(c: any): void {
    if (!c) return;
    this.erreur.set('');
    this.api.ajouterClientDossier(this.id, c.id).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Ajout impossible.'),
    });
  }

  // Renseigner/créer un client à la volée depuis la fiche dossier (20/08/2026,
  // demande utilisateur) — même patron que ouverture.component.ts, pour ne
  // pas obliger à quitter l'écran vers Clients & KYC. Un seul signal
  // `creationClientCible` distingue les deux usages : 'principal' (change
  // edit.client_id, appliqué à l'enregistrement de la fiche) ou
  // 'additionnel' (rattaché immédiatement au dossier via
  // ajouterClientDossier, sans attendre l'enregistrement).
  readonly creationClientCible = signal<'principal' | 'additionnel' | null>(null);
  readonly creationClientEnCours = signal(false);
  readonly erreurNouveauClient = signal('');
  // Contrôle de doublon avant création (20/08/2026) — voir clients.js.
  readonly doublonsClient = signal<any[]>([]);
  nouveauClient: any = { type: 'morale' };
  // Nom affiché par <app-client-picker> pour le client principal après une
  // création à la volée (21/08/2026) — le picker n'a plus de liste
  // préchargée dans laquelle chercher ce nom lui-même ; sans ce champ le
  // sélecteur retomberait sur `d.client_nom` (l'ANCIEN client), périmé dès
  // qu'on vient d'en choisir/créer un autre.
  nomClientPreselectionne: string | null = null;

  ouvrirCreationClient(cible: 'principal' | 'additionnel'): void {
    this.nouveauClient = { type: 'morale' };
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
        if (cible === 'principal') {
          this.edit.client_id = r.id;
          this.nomClientPreselectionne = this.nouveauClient.denomination
            || `${this.nouveauClient.prenom ?? ''} ${this.nouveauClient.nom ?? ''}`.trim();
          this.creationClientCible.set(null);
        } else {
          this.api.ajouterClientDossier(this.id, r.id).subscribe({
            next: () => {
              this.creationClientCible.set(null);
              this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
            },
            error: (e) => this.erreurNouveauClient.set(e?.error?.error ?? 'Client créé mais rattachement au dossier impossible.'),
          });
        }
      },
      error: (e) => { this.creationClientEnCours.set(false); this.erreurNouveauClient.set(e?.error?.error ?? 'Création impossible.'); },
    });
  }

  private readonly libellesDegre: Record<string, string> = LIBELLES_DEGRE;
  readonly numProcedure = numProcedure;
  readonly mentionProcedure = mentionProcedure;
  readonly mentionProcedureUtile = mentionProcedureUtile;
  readonly optionProcedure = optionProcedure;
  libelleDegre(degre: string): string { return this.libellesDegre[degre] ?? degre; }

  // Procédures du dossier (lot 1, 13/11/2026) : arbre à plat (chaque incident sous la procédure visée), n° d'ordre, suggestions.
  readonly typesIncident = signal<{ code: string; libelle: string }[]>([]);
  avocatsProcedure(): any[] { return this.utilisateurs().filter((u) => this.rolesAvocat.includes(u.role)); }
  rangDe(instanceId: string | null): string {
    const p = (this.dossier()?.instances ?? []).find((x: any) => x.id === instanceId);
    return p ? String(p.rang) : '?';
  }
  arbreProcedures(instances: any[] | undefined): any[] {
    const liste = instances ?? [];
    const sortie: any[] = [];
    const vus = new Set<string>();
    const ajouter = (i: any, niveau: number) => {
      if (vus.has(i.id)) return;
      vus.add(i.id);
      sortie.push({ ...i, _niveau: niveau });
      liste.filter((x) => x.parent_instance_id === i.id).forEach((x) => ajouter(x, niveau + 1));
    };
    liste.filter((i) => !i.parent_instance_id).forEach((i) => ajouter(i, 0));
    liste.forEach((i) => ajouter(i, 0));   // incident orphelin (rattachement perdu) : affiché quand même
    return sortie;
  }

  // 28/09/2026 — documents.confidentialite enfin câblée pour de vrai (voir
  // backend/src/confidentialiteDocuments.js) ; 'dossier' (défaut) n'affiche
  // rien dans le tableau (comportement historique, rien de particulier à
  // signaler), les 3 autres niveaux sont signalés explicitement.
  private readonly libellesConfidentialite: Record<string, string> = {
    interne: 'Interne (jamais au client)', equipe: 'Équipe du dossier', restreint: 'Restreint',
  };
  libelleConfidentialite(code: string): string { return this.libellesConfidentialite[code] ?? code; }

  // 26/09/2026 — le tableau Audiences affichait le code ENUM brut du
  // résultat, gap trouvé en câblant la distinction délibéré/délibéré vidé.
  // 14/10/2026 — libellé libre pour "Autre" (gap signalé par l'utilisateur),
  // même patron que côté Rôle d'audience.
  // 25/10/2026 — la tuile Audiences affichait le code d'ENUM brut
  // (« mise_en_etat ») ; même table que l'écran Rôle d'audience.
  // 25/10/2026 — diligences du dossier (lecture seule) ; saisie et statut
  // restent dans Rôle d'audience.
  libelleTypeDiligence(code: string, precision?: string | null): string {
    if (code === 'autre') return precision || 'Autre';
    return ({
      audition_juridiction: 'Audition / assistance en juridiction', enquete: 'Assistance en unité d\'enquête',
      formalite: 'Formalité', diligence: 'Diligence / démarche', rendez_vous: 'Rendez-vous',
      expertise: 'Assistance à expertise',
    } as Record<string, string>)[code] ?? code;
  }

  libelleStatutDiligence(statut: string): string {
    return ({ a_faire: 'À faire', fait: 'Fait', reporte: 'Reportée', annule: 'Annulée' } as Record<string, string>)[statut] ?? statut;
  }

  private readonly rolesAvocatTache = ['associe', 'associe_fondateur', 'of_counsel', 'avocat_stagiaire', 'collaborateur'];

  estAvocatTache(): boolean {
    return this.rolesAvocatTache.includes(this.auth.utilisateur()?.role ?? '');
  }

  // Indicatif (la vraie garde est serveur, taches.js) — même filtre que Tâches.
  responsablesTache(): any[] {
    const moi = this.auth.utilisateur();
    if (!moi || this.estAvocatTache()) return this.utilisateurs();
    if (moi.role === 'juriste') {
      return this.utilisateurs().filter((u: any) => u.id === moi.id || ['stagiaire', 'assistante'].includes(u.role));
    }
    return this.utilisateurs().filter((u: any) => u.id === moi.id);
  }

  creerTacheDossier(): void {
    this.erreurTache.set('');
    this.creationTacheEnCours.set(true);
    this.api.creerTache({ ...this.formTache, dossier_id: this.id, responsable_id: this.formTache.responsable_id || undefined, echeance: this.formTache.echeance || undefined }).subscribe({
      next: () => {
        this.creationTacheEnCours.set(false);
        this.afficherFormTache.set(false);
        this.formTache = { type: 'autre', priorite: 'normale', responsable_id: '' };
        this.api.taches(`?dossier_id=${this.id}`).subscribe({
          next: (t) => { this.tachesDossier.set(t); this.compteursLiens.update((c) => ({ ...c, taches: t.length })); },
        });
      },
      error: (e) => { this.creationTacheEnCours.set(false); this.erreurTache.set(e?.error?.error ?? 'Ajout impossible.'); },
    });
  }

  libellePrioriteTache(p: string): string {
    return ({ basse: 'Basse', normale: 'Normale', haute: 'Haute', urgente: 'Urgente' } as Record<string, string>)[p] ?? p;
  }

  libelleStatutTache(s: string): string {
    return ({ a_faire: 'À faire', en_cours: 'En cours', a_valider: 'À valider', termine: 'Terminée', annule: 'Annulée' } as Record<string, string>)[s] ?? s;
  }

  estPasseeDiligence(dl: any): boolean {
    return String(dl.date_diligence).slice(0, 10) < new Date().toISOString().slice(0, 10);
  }

  libelleTypeAudience(code: string, precision?: string | null): string {
    if (code === 'autre') return precision || 'Autre';
    return ({
      mise_en_etat: 'Mise en état', plaidoirie: 'Plaidoirie', conciliation: 'Conciliation',
      refere: 'Référé', prononce: 'Prononcé', autre: 'Autre',
    } as Record<string, string>)[code] ?? code;
  }

  libelleResultat(code: string | null | undefined, precision?: string | null): string {
    if (!code) return '—';
    if (code === 'autre') return precision || 'Autre';
    return this.resultats().find((r) => r.code === code)?.libelle ?? code;
  }

  // Instance la plus récente (19/09/2026) — même tri que le backend
  // (date_debut croissant, nulls en dernier), donc le dernier élément du
  // tableau est le plus récent. Utilisé pour l'en-tête (statut de la
  // partie affiché sous "Client") ; l'historique complet reste visible
  // dans le panneau "Instances" plus bas.
  instanceActuelle(d: any): any {
    return d.instances?.length ? d.instances[d.instances.length - 1] : null;
  }

  // Statut de la partie sur une instance (19/09/2026, demande utilisateur)
  // — demandeur/défendeur se relabellisent selon le degré (Appelant/Intimé
  // en appel, Demandeur/Défendeur au pourvoi en cassation, "en opposition"
  // pour l'opposition) ; intervenant/pénal restent invariants quel que
  // soit le degré. Voir CLAUDE.md pour la conception complète.
  private readonly libellesStatutPartie: Record<string, Record<string, string>> = {
    demandeur: { appel: 'Appelant', cassation: 'Demandeur au pourvoi', opposition: 'Demandeur en opposition', default: 'Demandeur' },
    defendeur: { appel: 'Intimé', cassation: 'Défendeur au pourvoi', opposition: 'Défendeur en opposition', default: 'Défendeur' },
    intervenant_volontaire: { default: 'Intervenant volontaire' },
    intervenant_force: { default: 'Intervenant forcé' },
    prevenu: { default: 'Prévenu' },
    partie_civile: { default: 'Partie civile' },
  };
  libelleStatutPartie(statut?: string | null, degre?: string | null, precision?: string | null): string {
    if (!statut) return '';
    if (statut === 'autre') return precision?.trim() ? precision.trim() : 'Autre';
    const table = this.libellesStatutPartie[statut];
    if (!table) return statut;
    return table[degre || ''] || table['default'];
  }

  // Qui réclame le montant du litige (31/08/2026, demande utilisateur) —
  // affiché entre parenthèses sous le montant, en petit et en italique
  // (ajusté le même jour : accolé au montant, ça étirait la rangée d'en-
  // tête) ; chaîne vide pour "indetermine" ou absent, pour ne pas alourdir
  // l'affichage quand l'info n'est pas renseignée. Libellés raccourcis au
  // maximum (même jour, second retour utilisateur) ; "autre" affiche la
  // précision libre si renseignée, sinon juste "autre".
  libelleSensMontant(sens: string | null | undefined, precision?: string | null): string {
    if (sens === 'reclame_par_client') return 'réclamation client';
    if (sens === 'reclame_par_partie_adverse') return 'réclamation adverse';
    if (sens === 'autre') return precision?.trim() ? precision.trim() : 'autre';
    return '';
  }

  // 09/10/2026 — bandeau "dernière modification" (traçabilité procédurale,
  // voir CLAUDE.md) : traduit les codes d'action posés par logAudit() sur
  // dossiers.js/audiences.js/evenements.js — repli sur le code brut pour
  // ne jamais afficher un bandeau vide si une action future est ajoutée
  // sans être traduite ici.
  private readonly LIBELLES_ACTIONS_AUDIT: Record<string, string> = {
    modifier_dossier: 'fiche du dossier modifiée',
    modifier_identite_actes: 'identité détaillée d\'une partie modifiée',
    basculer_pro_bono: 'statut pro bono modifié',
    creer_instance: 'procédure ajoutée',
    lier_dossier: 'dossier lié',
    delier_dossier: 'lien avec un dossier retiré',
    modifier_instance: 'procédure modifiée',
    supprimer_instance: 'procédure retirée',
    creer_partie: 'partie ajoutée',
    modifier_partie: 'partie modifiée',
    supprimer_partie: 'partie retirée',
    creer_audience: 'audience programmée',
    modifier_audience: 'audience corrigée',
    saisir_retour_audience: 'retour d’audience saisi',
    corriger_retour_audience: 'retour d’audience corrigé',
    supprimer_audience: 'audience retirée du rôle',
    creer_echeance: 'échéance ajoutée',
    modifier_echeance: 'échéance modifiée',
    traiter_echeance: 'échéance marquée traitée',
    annuler_echeance: 'échéance annulée',
  };

  libelleActionAudit(action: string): string {
    return this.LIBELLES_ACTIONS_AUDIT[action] || action;
  }

  ajouterInstance(): void {
    this.erreurInstance.set('');
    this.doublonsInstance.set([]);
    this.api.verifierDoublonInstance(this.id, this.nouvelleInstance.degre, this.nouvelleInstance.juridiction).subscribe({
      next: (d) => { if (d.length) this.doublonsInstance.set(d); else this.ajouterInstanceReellement(); },
      error: () => this.ajouterInstanceReellement(),
    });
  }

  ajouterInstanceQuandMeme(): void {
    this.doublonsInstance.set([]);
    this.ajouterInstanceReellement();
  }

  private ajouterInstanceReellement(): void {
    this.ajoutInstanceEnCours.set(true);
    const nouvelle = this.nouvelleInstance;
    // La procédure principale précédente encore « en cours » : on demande si elle est terminée (jamais clôturée d'office).
    const precedente = nouvelle.nature !== 'incidente'
      ? [...(this.dossier()?.instances ?? [])].filter((x: any) => x.nature === 'principale' && x.statut_procedure === 'en_cours').slice(-1)[0]
      : null;
    this.api.ajouterInstance(this.id, nouvelle).subscribe({
      next: () => {
        this.ajoutInstanceEnCours.set(false);
        this.nouvelleInstance = { degre: 'premiere_instance', juridiction: '', nature: 'principale' };
        this.doublonsInstance.set([]);
        const rafraichir = () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
        if (precedente && window.confirm(`La procédure ${numProcedure(precedente.rang)} (${this.libelleDegre(precedente.degre)}${precedente.juridiction ? ' — ' + precedente.juridiction : ''}) est-elle terminée ?`)) {
          this.api.majInstance(this.id, precedente.id, { statut_procedure: 'terminee' }).subscribe({ next: rafraichir, error: rafraichir });
        } else rafraichir();
      },
      error: (e) => { this.ajoutInstanceEnCours.set(false); this.erreurInstance.set(e?.error?.error ?? 'Ajout impossible.'); },
    });
  }

  retirerClient(clientId: string): void {
    if (!window.confirm('Retirer ce client du dossier ?')) return;
    this.erreur.set('');
    this.api.retirerClientDossier(this.id, clientId).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Retrait impossible.'),
    });
  }

  // Parties adverses — rectification après la création (20/08/2026,
  // demande utilisateur : seule l'ouverture permettait de les saisir).
  // Édition en ligne (une seule partie à la fois), même esprit que le
  // mode édition de la fiche mais localisé à la ligne concernée.
  readonly partieEnEdition = signal<string | null>(null);
  partieEdit: any = {};
  nouvellePartie: any = { role: 'adverse', denomination: '', conseil: '' };
  readonly ajoutPartieEnCours = signal(false);
  readonly erreurPartie = signal('');
  // 26/09/2026 — audit doublons, même patron que verifierDoublonClient.
  readonly doublonsPartie = signal<any[]>([]);

  // Rôles de partie (20/08/2026, diagnostic utilisateur) — les 5 valeurs
  // réellement utilisées de l'enum role_partie ; ministere_public/
  // partie_civile existent en base (migration non réversible du 20/08) mais
  // restent délibérément absentes ici, cf. l'hypothèse pénale abandonnée le
  // même jour (voir CLAUDE.md).
  readonly rolesPartie = [
    { code: 'adverse', libelle: 'Partie adverse' },
    { code: 'tiers', libelle: 'Tiers' },
    { code: 'conseil_adverse', libelle: 'Conseil adverse' },
    { code: 'co_demandeur', libelle: 'Co-demandeur' },
    { code: 'co_defendeur', libelle: 'Co-défendeur' },
  ];
  libelleRolePartie(code: string): string {
    return this.rolesPartie.find((r) => r.code === code)?.libelle ?? code;
  }

  // Identité détaillée pour les actes (27/10/2026) : panneau sous le tableau, une partie à la fois.
  private readonly champsIdentitePartie = [
    'type_partie', 'civilite', 'date_naissance', 'lieu_naissance', 'pere', 'mere', 'profession', 'nationalite', 'adresse',
    'boite_postale', 'forme_juridique', 'rccm', 'rccm_date', 'capital_social', 'representant_nom', 'representant_qualite',
    'droit_applicable', 'conseil_adresse',
  ];
  readonly partieIdentiteId = signal<string | null>(null);
  readonly partieIdentiteNom = signal('');
  readonly identitePartieEnCours = signal(false);
  partieIdent: any = {};

  ouvrirIdentitePartie(p: any): void {
    this.partieIdent = Object.fromEntries(this.champsIdentitePartie.map((c) => [c, p[c] ?? '']));
    this.partieIdentiteNom.set(p.denomination);
    this.erreurPartie.set('');
    this.partieIdentiteId.set(p.id);
  }

  fermerIdentitePartie(): void {
    this.partieIdentiteId.set(null);
  }

  enregistrerIdentitePartie(): void {
    const id = this.partieIdentiteId();
    if (!id) return;
    this.identitePartieEnCours.set(true);
    this.erreurPartie.set('');
    this.api.majPartieDossier(this.id, id, this.partieIdent).subscribe({
      next: () => {
        this.identitePartieEnCours.set(false);
        this.partieIdentiteId.set(null);
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
      },
      error: (e) => { this.identitePartieEnCours.set(false); this.erreurPartie.set(e?.error?.error ?? 'Enregistrement impossible.'); },
    });
  }

  demarrerEditionPartie(p: any): void {
    this.partieEdit = { role: p.role, denomination: p.denomination, conseil: p.conseil };
    this.erreurPartie.set('');
    this.partieEnEdition.set(p.id);
  }

  annulerEditionPartie(): void {
    this.partieEnEdition.set(null);
  }

  enregistrerPartie(partieId: string): void {
    this.erreurPartie.set('');
    this.api.majPartieDossier(this.id, partieId, this.partieEdit).subscribe({
      next: () => {
        this.partieEnEdition.set(null);
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
      },
      error: (e) => this.erreurPartie.set(e?.error?.error ?? 'Enregistrement impossible.'),
    });
  }

  ajouterPartie(): void {
    if (!this.nouvellePartie.denomination) return;
    this.erreurPartie.set('');
    this.doublonsPartie.set([]);
    this.api.verifierDoublonPartie(this.id, this.nouvellePartie.role, this.nouvellePartie.denomination).subscribe({
      next: (d) => { if (d.length) this.doublonsPartie.set(d); else this.ajouterPartieReellement(); },
      error: () => this.ajouterPartieReellement(),
    });
  }

  ajouterPartieQuandMeme(): void {
    this.doublonsPartie.set([]);
    this.ajouterPartieReellement();
  }

  private ajouterPartieReellement(): void {
    this.ajoutPartieEnCours.set(true);
    this.api.ajouterPartieDossier(this.id, this.nouvellePartie).subscribe({
      next: () => {
        this.ajoutPartieEnCours.set(false);
        this.nouvellePartie = { role: 'adverse', denomination: '', conseil: '' };
        this.doublonsPartie.set([]);
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
      },
      error: (e) => { this.ajoutPartieEnCours.set(false); this.erreurPartie.set(e?.error?.error ?? 'Ajout impossible.'); },
    });
  }

  // Menu "⋮" (19/09/2026).
  actionsPourPartie(p: any): ActionMenuItem[] {
    if (!this.auth.peut('dossiers.parties.gerer')) return [];
    return [
      { label: 'Modifier', action: () => this.demarrerEditionPartie(p) },
      { label: 'Identité pour les actes', action: () => this.ouvrirIdentitePartie(p) },
      { label: 'Retirer', action: () => this.retirerPartie(p.id), danger: true },
    ];
  }

  retirerPartie(partieId: string): void {
    if (!window.confirm('Retirer cette partie du dossier ?')) return;
    this.api.retirerPartieDossier(this.id, partieId).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreurPartie.set(e?.error?.error ?? 'Retrait impossible.'),
    });
  }

  // Menu "⋮" (19/09/2026 ; vignette ajoutée le 08/10/2026).
  actionsPourInstance(i: any): ActionMenuItem[] {
    const items: ActionMenuItem[] = [];
    if (!i.numero_vignette && !i.vignette_dispensee && this.auth.peut('depenses.vignettes.mouvement')) {
      items.push({ label: 'Enregistrer la vignette', action: () => this.commencerVignetteInstance(i) });
      if (this.dossier()?.pole === 'contentieux') items.push({ label: 'Pas de vignette nécessaire', action: () => this.dispenserVignette(i, true) });
    }
    if (i.vignette_dispensee && !i.numero_vignette && this.auth.peut('depenses.vignettes.mouvement')) {
      items.push({ label: 'Rétablir : vignette à affecter', action: () => this.dispenserVignette(i, false) });
    }
    if (this.auth.peut('dossiers.instances.gerer')) {
      items.push({ label: 'Modifier', action: () => this.commencerEditionInstance(i) });
      items.push({ label: 'Retirer', action: () => this.retirerInstance(i.id), danger: true });
    }
    return items;
  }

  // Lot F (11/11/2026) : la prochaine vignette du stock est PROPOSÉE (jamais décomptée toute seule) ; on la confirme ou on saisit le n° collé.
  prochainNumeroVignette(): number | null {
    const l = this.numerosVignettesDisponibles();
    return l.length ? Math.min(...l) : null;
  }
  affecterProchaineVignette(i: any): void {
    const n = this.prochainNumeroVignette();
    if (n === null) return;
    // Le numéro proposé est pré-rempli : on vérifie que c'est bien celui de la vignette collée, on choisit la refacturation, on enregistre.
    this.erreurInstance.set('');
    this.vignetteNumeroSaisi = n;
    this.vignetteRefacturee = false;
    this.instanceVignetteEnEdition.set(i.id);
  }
  dispenserVignette(i: any, dispensee: boolean): void {
    this.erreurInstance.set('');
    this.api.dispenserVignetteInstance(this.id, i.id, dispensee).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreurInstance.set(e?.error?.error ?? 'Opération impossible.'),
    });
  }
  numerosVignettesAffiches(): string { return this.numerosVignettesDisponibles().map((n) => this.pad7(n)).join(', '); }
  pad7(n: number): string { return String(n).padStart(7, '0'); }

  commencerVignetteInstance(i: any): void {
    this.erreurInstance.set('');
    this.vignetteNumeroSaisi = null;
    this.vignetteRefacturee = false;
    this.instanceVignetteEnEdition.set(i.id);
  }

  annulerVignetteInstance(): void {
    this.instanceVignetteEnEdition.set(null);
    this.vignetteNumeroSaisi = null;
  }

  enregistrerVignetteInstance(i: any): void {
    if (!this.vignetteNumeroSaisi) { this.erreurInstance.set('Numéro de vignette requis.'); return; }
    this.erreurInstance.set('');
    this.api.enregistrerVignetteInstance(this.id, i.id, this.vignetteNumeroSaisi, this.vignetteRefacturee).subscribe({
      next: () => {
        this.instanceVignetteEnEdition.set(null);
        this.vignetteNumeroSaisi = null;
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
        this.api.numerosVignettesDisponibles().subscribe({ next: (n) => this.numerosVignettesDisponibles.set(n), error: () => {} });
      },
      error: (e) => this.erreurInstance.set(e?.error?.error ?? 'Enregistrement impossible.'),
    });
  }

  retirerInstance(instanceId: string): void {
    if (!window.confirm('Retirer cette procédure (ajoutée par erreur) ?')) return;
    this.api.retirerInstanceDossier(this.id, instanceId).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreurInstance.set(e?.error?.error ?? 'Retrait impossible.'),
    });
  }

  commencerEditionInstance(i: any): void {
    this.erreurInstance.set('');
    this.editInstance = {
      juridiction: i.juridiction || '', numero_role: i.numero_role || '', decision: i.decision || '',
      statut_partie: i.statut_partie || '', statut_partie_precision: i.statut_partie_precision || '',
      statut_procedure: i.statut_procedure || 'en_cours', date_fin: i.date_fin ? String(i.date_fin).slice(0, 10) : '',
      type_procedure: i.type_procedure || '', facturation: i.facturation || 'incluse', responsable_id: i.responsable_id || '',
    };
    this.instanceEnEdition.set(i.id);
  }

  annulerEditionInstance(): void {
    this.instanceEnEdition.set(null);
    this.editInstance = {};
  }

  enregistrerEditionInstance(): void {
    const instanceId = this.instanceEnEdition();
    if (!instanceId) return;
    this.erreurInstance.set('');
    this.api.majInstance(this.id, instanceId, this.editInstance).subscribe({
      next: () => {
        this.instanceEnEdition.set(null);
        this.editInstance = {};
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
      },
      error: (e) => this.erreurInstance.set(e?.error?.error ?? 'Modification impossible.'),
    });
  }

  // Intervenant(s) sur un dossier (12/09/2026) — table dossier_intervenants
  // présente depuis l'origine du schéma, jamais exposée à l'écran avant
  // cette passe. Distinct du Responsable (avocat uniquement) — n'importe
  // quel statut, pluralité libre.
  nouvelIntervenant: any = { utilisateur_id: '', role_dossier: '' };
  readonly ajoutIntervenantEnCours = signal(false);
  readonly erreurIntervenant = signal('');

  ajouterIntervenant(): void {
    if (!this.nouvelIntervenant.utilisateur_id) return;
    this.erreurIntervenant.set('');
    this.ajoutIntervenantEnCours.set(true);
    this.api.ajouterIntervenant(this.id, {
      utilisateur_id: this.nouvelIntervenant.utilisateur_id,
      role_dossier: this.nouvelIntervenant.role_dossier || undefined,
    }).subscribe({
      next: () => {
        this.ajoutIntervenantEnCours.set(false);
        this.nouvelIntervenant = { utilisateur_id: '', role_dossier: '' };
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
      },
      error: (e) => { this.ajoutIntervenantEnCours.set(false); this.erreurIntervenant.set(e?.error?.error ?? 'Ajout impossible.'); },
    });
  }

  retirerIntervenant(utilisateurId: string): void {
    if (!window.confirm('Retirer cet intervenant du dossier ?')) return;
    this.erreurIntervenant.set('');
    this.api.supprimerIntervenant(this.id, utilisateurId).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreurIntervenant.set(e?.error?.error ?? 'Retrait impossible.'),
    });
  }

  archiverDossier(): void {
    if (!window.confirm('Archiver ce dossier ?')) return;
    this.erreur.set('');
    this.api.majDossier(this.id, { statut: 'archive', maj_le_attendu: this.dossier()?.maj_le }).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Archivage impossible.'),
    });
  }

  // Discipline de facturation — Bloc A : purement informatif, ne
  // conditionne jamais rien d'autre dans l'écran.
  marquerRetourLettreMission(): void {
    this.erreur.set('');
    this.api.marquerRetourLettreMission(this.id).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) }),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Impossible d\'enregistrer le retour.'),
    });
  }

  // 21/09/2026 — gap comblé (constat de l'utilisateur : pro_bono non
  // modifiable après création). Confirmation demandée car ça déclenche le
  // contrôle du quota mensuel/responsable côté serveur (route dédiée, pas
  // un simple champ du formulaire d'édition générale).
  basculerProBono(): void {
    const d = this.dossier();
    if (!d) return;
    const activer = !d.pro_bono;
    const msg = activer
      ? 'Marquer ce dossier comme pro bono ? Soumis au quota mensuel du responsable.'
      : 'Retirer le statut pro bono de ce dossier ?';
    if (!window.confirm(msg)) return;
    this.erreur.set('');
    this.api.basculerProBono(this.id, activer).subscribe({
      next: () => this.api.dossier(this.id).subscribe({ next: (nd) => this.dossier.set(nd) }),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Modification impossible.'),
    });
  }

  // 26/09/2026 — menu "⋮" (aligné sur role-audience.component.ts) : gap
  // comblé, aucun moyen de retirer une audience en doublon/erronée (le bug
  // corrigé le 24/09/2026 — un second POST /retour dupliquait l'audience
  // suivante — avait pu en laisser en production avant le correctif).
  actionsPourAudience(a: any): ActionMenuItem[] {
    const items: ActionMenuItem[] = [];
    if (this.auth.peut('audiences.ligne.creer')) items.push({ label: 'Modifier', action: () => this.commencerEditionAudience(a) });
    if (this.auth.peut('audiences.retour.saisir')) {
      items.push({ label: a.resultat ? 'Corriger le retour' : 'Saisir le retour', action: () => this.commencerCorrectionRetour(a) });
    }
    if (this.auth.peut('audiences.ligne.creer')) items.push({ label: 'Retirer du rôle', action: () => this.retirerAudience(a), danger: true });
    return items;
  }

  retirerAudience(a: any): void {
    this.erreur.set('');
    if (!window.confirm('Retirer cette audience du rôle ? Cette audience programmée sera définitivement supprimée.')) return;
    this.api.retirerAudience(a.id).subscribe({
      next: () => this.api.dossierAudiences(this.id).subscribe({ next: (aud) => this.audiences.set(aud), error: () => {} }),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Suppression impossible.'),
    });
  }

  commencerEditionAudience(a: any): void {
    this.erreurEditionAudience.set('');
    this.editAudience = {
      date_audience: a.date_audience ? new Date(a.date_audience).toISOString().slice(0, 10) : '',
      heure: a.heure || '',
      juridiction: a.juridiction || '',
      type: a.type || 'mise_en_etat',
      avocat_id: a.avocat_id || '',
      instructions: a.instructions || '',
      instance_id: a.instance_id || '',
    };
    this.editionAudienceId.set(a.id);
  }

  enregistrerEditionAudience(a: any): void {
    this.erreurEditionAudience.set('');
    const payload = { ...this.editAudience, avocat_id: this.editAudience.avocat_id || null, instance_id: this.editAudience.instance_id || null };
    this.api.majAudience(a.id, payload).subscribe({
      next: () => {
        this.editionAudienceId.set(null);
        this.api.dossierAudiences(this.id).subscribe({ next: (aud) => this.audiences.set(aud), error: () => {} });
      },
      error: (e) => this.erreurEditionAudience.set(e?.error?.error ?? 'Modification impossible.'),
    });
  }

  // 24/09/2026 — motif "Autre (préciser)" du catalogue motifs_renvoi, même
  // logique que role-audience.component.ts (aucun code stable, repérage
  // par libellé exact).
  motifEstAutre(id: string | null | undefined): boolean {
    return !!id && this.motifsRenvoi().find((m) => m.id === id)?.libelle === 'Autre (préciser)';
  }

  commencerCorrectionRetour(a: any): void {
    this.erreurCorrectionRetour.set('');
    this.retourCorrection = {
      resultat: a.resultat || 'renvoi',
      resultat_precision: a.resultat_precision || '',
      motif_renvoi_id: a.motif_renvoi_id || '',
      motif_renvoi_precision: a.motif_renvoi_precision || '',
      prochaine_date: a.prochaine_date ? new Date(a.prochaine_date).toISOString().slice(0, 10) : '',
      prochaine_heure: a.prochaine_heure ? a.prochaine_heure.slice(0, 5) : '',
      observations: a.observations || '',
    };
    this.correctionRetourId.set(a.id);
  }

  enregistrerCorrectionRetour(a: any): void {
    this.erreurCorrectionRetour.set('');
    if (this.retourCorrection.resultat === 'renvoi' && !this.retourCorrection.prochaine_date) {
      this.erreurCorrectionRetour.set('La prochaine date est obligatoire pour un renvoi.');
      return;
    }
    const precisionValide = this.motifEstAutre(this.retourCorrection.motif_renvoi_id);
    const payload = {
      ...this.retourCorrection,
      prochaine_date: this.retourCorrection.prochaine_date || null,
      // 10/10/2026 — jamais une chaîne vide (Postgres TIME la refuserait).
      prochaine_heure: this.retourCorrection.prochaine_heure || null,
      motif_renvoi_id: this.retourCorrection.motif_renvoi_id || null,
      motif_renvoi_precision: precisionValide ? (this.retourCorrection.motif_renvoi_precision || null) : null,
      resultat_precision: this.retourCorrection.resultat === 'autre' ? (this.retourCorrection.resultat_precision || null) : null,
    };
    // 24/09/2026 — a.resultat (état AU MOMENT DE L'OUVERTURE du formulaire,
    // non muté entre-temps) distingue la 1re saisie (POST, refusée en
    // double par le serveur) de la correction (PUT, refusée si aucun
    // retour n'est encore saisi) — même règle que role-audience.component.ts.
    const appel = a.resultat ? this.api.corrigerRetourAudience(a.id, payload) : this.api.retourAudience(a.id, payload);
    appel.subscribe({
      next: () => {
        this.correctionRetourId.set(null);
        this.api.dossierAudiences(this.id).subscribe({ next: (aud) => this.audiences.set(aud), error: () => {} });
      },
      error: (e) => this.erreurCorrectionRetour.set(e?.error?.error ?? 'Correction impossible.'),
    });
  }

  // 26/09/2026 — même mécanique que role-audience.component.ts (voir
  // CLAUDE.md) : joindre le document de la décision (jugement/arrêt/
  // ordonnance) directement depuis le retour, ici via `a.id` (l'audience
  // elle-même, contrairement au Rôle d'audience qui manipule `l.audience_id`).
  selectionnerDecisionFichier(ev: Event): void {
    this.decisionFichier = (ev.target as HTMLInputElement).files?.[0] ?? null;
  }

  televerserDecision(a: any): void {
    if (!this.decisionFichier) return;
    this.erreurDecision = '';
    this.api.joindreDecisionAudience(a.id, this.decisionFichier).subscribe({
      next: () => { this.decisionFichier = null; this.api.dossierAudiences(this.id).subscribe({ next: (aud) => this.audiences.set(aud), error: () => {} }); },
      error: (e) => this.erreurDecision = e?.error?.error ?? 'Téléversement impossible.',
    });
  }

  ouvrirDecision(a: any): void {
    if (!a.decision_document_id) return;
    this.preview.ouvrir(a.decision_document_nom || 'Décision', this.api.telechargerDocument(a.decision_document_id));
  }

  // 09/10/2026 — même repli téléchargement direct que role-audience.component.ts.
  telechargerDecision(a: any): void {
    if (!a.decision_document_id) return;
    this.erreur.set('');
    this.api.telechargerDocument(a.decision_document_id).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      },
      error: () => this.erreur.set('Téléchargement impossible (fichier introuvable dans le stockage ?).'),
    });
  }

  // 09/10/2026 — gap signalé par l'utilisateur (« impossible de supprimer,
  // c'est lourd et déconfortant ») : le blocage lui-même reste volontaire
  // (protège contre la perte silencieuse de parties/instances/documents
  // réels — voir TABLES_ACTIVITE_DOSSIER côté backend, inchangé), mais rien
  // ne proposait la suite logique une fois bloqué. Le message d'erreur est
  // désormais lisible (libellés français, plus de noms de table bruts —
  // voir dossiers.js) et, sur un 409, une bascule directe vers l'archivage
  // est proposée en un clic plutôt que de laisser l'utilisateur dans une
  // impasse.
  supprimerDossier(): void {
    if (!window.confirm('Supprimer définitivement ce dossier ? Impossible si une activité (facture, document, temps, partie, instance…) est déjà enregistrée — l’archivage sera alors proposé à la place.')) return;
    this.erreur.set('');
    this.api.supprimerDossier(this.id).subscribe({
      next: () => this.router.navigate(['/dossiers']),
      error: (e) => {
        const msg = e?.error?.error ?? 'Suppression impossible.';
        if (e?.status === 409 && e?.error?.blocages?.length) {
          if (window.confirm(`${msg}\n\nArchiver ce dossier à la place ?`)) { this.archiverDossier(); return; }
        }
        this.erreur.set(msg);
      },
    });
  }

  ngOnInit(): void {
    this.api.tauxChange().subscribe({ next: (t) => this.tauxChange.set(t), error: () => {} });
    // La fiche d'un dossier est la même route pour tous les dossiers : cliquer sur un dossier connexe ou lié depuis la fiche d'un
    // autre dossier réutilise ce composant, seul le paramètre change (l'adresse change mais rien ne se rechargeait). On suit donc
    // le paramètre au lieu de ne le lire qu'une fois (14/11/2026).
    this.route.paramMap.subscribe((p) => {
      const id = p.get('id');
      if (!id || id === this.id) return;
      const changement = !!this.id;
      this.id = id;
      if (changement) this.reinitialiserVue();
      this.chargerDossier(id);
    });
  }

  // Remet à zéro tout ce qui appartenait au dossier précédent (données et états d'édition) avant de charger le suivant.
  private reinitialiserVue(): void {
    this.dossier.set(null);
    this.audiences.set([]);
    this.diligences.set([]);
    this.documents.set([]);
    this.temps.set([]);
    this.connexes.set([]);
    this.liens.set([]);
    this.erreur.set('');
    this.modeEdition.set(false);
    this.editionAudienceId.set(null);
    this.instanceEnEdition.set(null);
    this.instanceVignetteEnEdition.set(null);
    this.etiquetteProcedureId.set('');
    this.nouvelleInstance = { degre: 'premiere_instance', juridiction: '', nature: 'principale' };
    this.procedureTemps = '';
    this.nouveauLien = { relation: 'lie_a', dossier_id: '' };
    this.erreurLien.set('');
    this.erreurInstance.set('');
    window.scrollTo({ top: 0 });
  }

  private chargerDossier(id: string): void {
    this.etiquette.set(null);
    this.api.dossier(id).subscribe({
      next: (d) => {
        this.dossier.set(d);
        this.preparerNouvelleProcedure();
      },
      error: () => this.erreur.set('Dossier introuvable.'),
    });
    this.chargerLiensRapides(id);
    this.chargerConnexes(id);
    this.chargerLiens(id);
    this.api.utilisateurs().subscribe({ next: (u) => this.utilisateurs.set(u) });
    this.api.listesValeurs('statut_procedure').subscribe({ next: (l) => this.statutsProcedure.set(l) });
    this.api.listesValeurs('juridiction').subscribe({ next: (l) => this.juridictions.set(l) });
    this.api.listesValeurs('type_procedure_incidente').subscribe({ next: (l) => this.typesIncident.set(l), error: () => {} });
    this.rafraichirDelais();
    this.api.dossierAudiences(id).subscribe({ next: (a) => this.audiences.set(a), error: () => {} });
    if (this.auth.peut('audiences.consulter')) {
      this.api.diligences({ dossier_id: id }).subscribe({ next: (dl) => this.diligences.set(dl), error: () => {} });
    }
    this.api.motifsRenvoi().subscribe({ next: (m) => this.motifsRenvoi.set(m) });
    this.api.listesValeurs('resultat_audience').subscribe({ next: (v) => this.resultats.set(v) });
    this.rafraichirDocuments();
    this.rafraichirTemps();
    this.rafraichirComms();
    // 08/10/2026 — numéros déjà connus (achats avec plage renseignée) pour
    // suggestion à la saisie d'une vignette ; vide si personne n'en a
    // jamais pré-enregistré, repli silencieux (saisie libre).
    this.api.numerosVignettesDisponibles().subscribe({ next: (n) => this.numerosVignettesDisponibles.set(n), error: () => {} });
  }

  // Ouverture guidée (lot 3) : ?procedure=nouvelle[&juridiction=…&degre=…] préremplit le formulaire d'ajout de procédure et y mène.
  private preparerNouvelleProcedure(): void {
    const q = this.route.snapshot.queryParamMap;
    if (q.get('procedure') !== 'nouvelle') return;
    const degre = q.get('degre');
    this.nouvelleInstance = {
      ...this.nouvelleInstance,
      ...(degre ? { degre } : {}),
      ...(q.get('juridiction') ? { juridiction: q.get('juridiction') } : {}),
    };
    setTimeout(() => document.getElementById('procedures-dossier')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
  }

  // 25/10/2026 — le mode « Abonnement » est dérivé du CLIENT (convention-cadre) : on se fie à
  // l'état actuel du client, pas au mode stocké sur le dossier (un dossier ouvert avant la
  // convention gardait son ancien mode et n'offrait pas « Abonnement » à la modification).
  sousConvention(d: any): boolean { return !!d?.client_sous_convention || d?.mode_honoraires === 'abonnement'; }

  activerEdition(d: any): void {
    this.edit = {
      intitule: d.intitule, client_id: d.client_id, pole: d.pole, matiere: d.matiere, juridiction: d.juridiction,
      montant_litige: d.montant_litige, montant_litige_sens: d.montant_litige_sens || 'indetermine',
      montant_litige_sens_precision: d.montant_litige_sens_precision, mode_honoraires: this.sousConvention(d) ? 'abonnement' : d.mode_honoraires,
      mode_honoraires_precision: d.mode_honoraires_precision, montant_convenu: d.montant_convenu_xof, montant_convenu_devise: d.montant_convenu_devise || 'XOF',
      urgence: d.urgence, phase: d.phase, statut: d.statut, responsable_id: d.responsable_id,
      objet: d.objet, statut_procedure: d.statut_procedure, statut_procedure_precision: d.statut_procedure_precision,
      intermediaire: d.intermediaire, code_matiere: d.code_matiere,
      // Normalisation "YYYY-MM-DD" attendue par <input type="date"> — même
      // patron que edit.date_echeance en Facturation.
      date_ouverture_origine: d.date_ouverture_origine ? String(d.date_ouverture_origine).slice(0, 10) : '',
    };
    this.chargerMatieres(d.pole);
    this.erreurEdition.set('');
    this.creationClientCible.set(null);
    this.nomClientPreselectionne = null;
    this.modeEdition.set(true);
  }

  annulerEdition(): void {
    this.modeEdition.set(false);
    if (this.creationClientCible() === 'principal') this.creationClientCible.set(null);
  }

  enregistrerDossier(): void {
    this.erreurEdition.set('');
    this.enregistrement.set(true);
    this.api.majDossier(this.id, { ...this.edit, maj_le_attendu: this.dossier()?.maj_le }).subscribe({
      next: () => {
        this.enregistrement.set(false);
        this.modeEdition.set(false);
        this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
      },
      error: (e) => {
        this.enregistrement.set(false);
        if (e?.status === 409) {
          this.erreurEdition.set('Ce dossier a été modifié entre-temps — rechargement...');
          this.api.dossier(this.id).subscribe({ next: (d) => this.dossier.set(d) });
        } else {
          this.erreurEdition.set(e?.error?.error ?? 'Enregistrement impossible.');
        }
      },
    });
  }

  alertesDeclenchees(d: any): string {
    return [d.alerte_honoraires_j3 && 'J+3', d.alerte_honoraires_j7 && 'J+7', d.alerte_honoraires_j15 && 'J+15']
      .filter((x) => x)
      .join(', ');
  }

  // Arrivée depuis une notification de délai (?evenement=<id>) : l'échéance visée défile au centre et se surligne.
  private evenementCible: string | null = null;
  private viserEvenement(): void {
    if (this.evenementCible === null) this.evenementCible = this.route.snapshot.queryParamMap.get('evenement') ?? '';
    const id = this.evenementCible;
    if (!id) return;
    this.evenementCible = '';
    setTimeout(() => viserElement('evenement-' + id), 300);
  }

  private rafraichirDelais(): void {
    this.api.dossierEvenements(this.id).subscribe({ next: (e) => { this.evenements.set(e); this.viserEvenement(); }, error: () => {} });
  }
  // Échéances : traiter / modifier-reporter / annuler (25/09/2026) — voir
  // echeancier.component.ts, même logique.
  readonly editionDelaiId = signal<string | null>(null);
  delaiForm: any = {};
  actionsPourDelai(e: any): ActionMenuItem[] {
    if (e.statut !== 'a_venir' || !this.auth.peut('evenements.creer')) return [];
    return [
      { label: 'Marquer traité', action: () => this.statutDelai(e, 'traite') },
      { label: 'Modifier / reporter', action: () => {
        this.erreur.set('');
        this.delaiForm = { type: e.type, titre: e.titre, precision: e.precision ?? '', date_echeance: String(e.date_echeance).slice(0, 10) };
        this.editionDelaiId.set(e.id);
      } },
      { label: 'Annuler', action: () => this.statutDelai(e, 'annule'), danger: true },
    ];
  }
  enregistrerDelai(): void {
    const id = this.editionDelaiId();
    if (!id) return;
    const f = this.delaiForm;
    this.api.majEvenement(id, { ...f, precision: f.type === 'autre' ? f.precision : null }).subscribe({
      next: () => { this.editionDelaiId.set(null); this.rafraichirDelais(); },
      error: (err) => this.erreur.set(err?.error?.error ?? 'Modification impossible'),
    });
  }
  statutDelai(e: any, statut: 'traite' | 'annule'): void {
    if (statut === 'annule' && !confirm(`Annuler le délai « ${e.titre} » ? Il ne déclenchera plus d'alerte.`)) return;
    this.erreur.set('');
    this.api.statutEvenement(e.id, statut).subscribe({
      next: () => this.rafraichirDelais(),
      error: (err) => this.erreur.set(err?.error?.error ?? 'Action impossible'),
    });
  }
  ajouterDelai(): void {
    if (!this.dDate) return;
    this.erreur.set('');
    this.ajoutDelaiEnCours.set(true);
    this.api.creerEvenement({
      dossier_id: this.id, type: this.dType, titre: this.dTitre, date_echeance: this.dDate,
      precision: this.dType === 'autre' ? this.dPrecision : null,
    }).subscribe({
      next: () => { this.ajoutDelaiEnCours.set(false); this.dTitre = ''; this.dDate = ''; this.dPrecision = ''; this.rafraichirDelais(); },
      error: (e) => { this.ajoutDelaiEnCours.set(false); this.erreur.set(e?.error?.error ?? 'Ajout impossible'); },
    });
  }
  libelleType(code: string): string {
    return this.typesEvenement.find((t) => t.code === code)?.libelle ?? code;
  }

  // 10/10/2026 — même règle que clients.component.ts/client-detail.component.ts
  // (entrepreneur individuel = identité en prénom/nom comme "physique").
  libelleTypeClient(type: string): string {
    if (type === 'morale') return 'Personne morale';
    if (type === 'entrepreneur_individuel') return 'Entrepreneur individuel';
    return 'Personne physique';
  }

  private rafraichirComms(): void {
    this.api.dossierCommunications(this.id).subscribe({ next: (c) => this.communications.set(c), error: () => {} });
  }
  ajouterComm(): void {
    if (!this.cSujet) return;
    this.erreur.set('');
    this.ajoutCommEnCours.set(true);
    this.api.creerCommunication({ dossier_id: this.id, type: this.cType, sujet: this.cSujet, resume: this.cResume }).subscribe({
      next: () => { this.ajoutCommEnCours.set(false); this.cSujet = ''; this.cResume = ''; this.rafraichirComms(); },
      error: (e) => { this.ajoutCommEnCours.set(false); this.erreur.set(e?.error?.error ?? 'Enregistrement impossible'); },
    });
  }

  iaResumer(): void {
    if (!this.iaTexte) return;
    this.iaEnCours.set(true); this.iaOut.set('');
    this.api.iaResume({ texte: this.iaTexte }).subscribe({
      next: (r) => { this.iaOut.set(r.resume); this.iaEnCours.set(false); },
      error: (e) => { this.iaEnCours.set(false); this.iaOut.set(e?.error?.error ?? 'Service IA indisponible.'); },
    });
  }

  iaChrono(): void {
    this.iaEnCours.set(true); this.iaOut.set('');
    const payload = this.iaTexte ? { texte: this.iaTexte } : { dossier_id: this.id };
    this.api.iaChronologie(payload).subscribe({
      next: (r) => { this.iaOut.set(r.chronologie); this.iaEnCours.set(false); },
      error: (e) => { this.iaEnCours.set(false); this.iaOut.set(e?.error?.error ?? 'Service IA indisponible.'); },
    });
  }

  private rafraichirTemps(): void {
    this.api.tempsDossier(this.id).subscribe({ next: (t) => this.temps.set(t), error: () => {} });
  }

  ajouterTemps(): void {
    if (!this.dureeMin) return;
    this.erreur.set('');
    this.ajoutTempsEnCours.set(true);
    this.api.creerTemps({ dossier_id: this.id, duree_minutes: this.dureeMin, description: this.descTemps, ...(this.procedureTemps ? { instance_id: this.procedureTemps } : {}) }).subscribe({
      next: () => { this.ajoutTempsEnCours.set(false); this.dureeMin = null; this.descTemps = ''; this.rafraichirTemps(); },
      error: (e) => { this.ajoutTempsEnCours.set(false); this.erreur.set(e?.error?.error ?? 'Saisie impossible'); },
    });
  }

  private rafraichirDocuments(): void {
    this.api.dossierDocuments(this.id).subscribe({ next: (d) => this.documents.set(d), error: () => {} });
  }

  fichierChoisi(event: Event): void {
    const input = event.target as HTMLInputElement;
    const f = input.files && input.files.length ? input.files[0] : null;
    this.fichier.set(f);
    this.nomDocument = f ? this.sansExtension(f.name) : '';
  }

  // Renommage des pièces (28/10/2026) : nom saisi sans l'extension, qui reste celle du fichier.
  nomDocument = '';
  nomEdit = '';
  readonly renommageId = signal<string | null>(null);

  extensionDe(nom: string): string {
    const m = /\.[A-Za-z0-9]{1,8}$/.exec(nom || '');
    return m ? m[0] : '';
  }
  sansExtension(nom: string): string {
    const ext = this.extensionDe(nom);
    return ext ? nom.slice(0, -ext.length) : nom;
  }
  ouvrirRenommage(doc: any): void {
    this.renommageId.set(doc.id);
    this.nomEdit = this.sansExtension(doc.nom);
  }
  enregistrerNom(doc: any): void {
    this.erreur.set('');
    this.api.renommerDocument(doc.id, this.nomEdit).subscribe({
      next: () => { this.renommageId.set(null); this.rafraichirDocuments(); },
      error: (e) => this.erreur.set(e?.error?.error ?? 'Renommage impossible.'),
    });
  }

  televerser(): void {
    const f = this.fichier();
    if (!f) return;
    this.envoi.set(true);
    this.erreurDepot.set('');
    this.api.televerserDocument(this.id, f, { categorie: this.categorie, confidentialite: this.confidentialiteDoc, nom: this.nomDocument ? this.nomDocument + this.extensionDe(f.name) : undefined }).subscribe({
      next: () => { this.envoi.set(false); this.fichier.set(null); this.nomDocument = ''; this.rafraichirDocuments(); },
      error: (e) => { this.envoi.set(false); this.erreurDepot.set(e?.status === 413 ? (e?.error?.error ?? 'Fichier trop volumineux (30 Mo au maximum).') : (e?.error?.error ?? 'Téléversement impossible')); },
    });
  }

  // Aperçu sans ouverture classique (21/08/2026, demande utilisateur) —
  // réutilise le même téléchargement authentifié que "Ouvrir", juste passé
  // au composant partagé plutôt qu'ouvert dans un nouvel onglet.
  apercu(doc: any): void {
    this.preview.ouvrir(doc.nom, this.api.telechargerDocument(doc.id));
  }

  // 09/10/2026 — gap signalé par l'utilisateur (« lettre d'engagement n'est
  // pas visible ni en aperçu ni n'a l'action télécharger ») : la ligne
  // d'en-tête sur la lettre de mission (Bloc A, 18/09/2026) n'affichait
  // jusqu'ici qu'un statut de retour signé, sans aucun moyen d'ouvrir le
  // document lui-même depuis là — il fallait descendre jusqu'au tableau
  // « Pièces (GED) » plus bas pour le retrouver. Réutilise apercu()/ouvrir()
  // sur un objet document minimal (id + nom), sans dupliquer leur logique.
  apercuLettreMission(d: any): void {
    this.apercu({ id: d.lettre_mission_document_id, nom: `Lettre de mission — ${d.numero}` });
  }
  ouvrirLettreMission(d: any): void {
    this.ouvrir({ id: d.lettre_mission_document_id });
  }

  // Menu "⋮" (19/09/2026).
  actionsPourDocument(doc: any): ActionMenuItem[] {
    const items: ActionMenuItem[] = [
      { label: 'Aperçu', action: () => this.apercu(doc) },
      { label: 'Ouvrir', action: () => this.ouvrir(doc) },
    ];
    if (this.auth.peut('documents.creer')) items.push({ label: 'Renommer', action: () => this.ouvrirRenommage(doc) });
    if (this.auth.peut('documents.creer')) items.push({ label: 'Confidentialité', action: () => this.ouvrirEditionConfidentialite(doc) });
    if (this.auth.peut('documents.supprimer')) items.push({ label: 'Supprimer', action: () => this.supprimerDocument(doc), danger: true });
    return items;
  }

  // Modification de la confidentialité après coup (03/10/2026, gap comblé —
  // voir CLAUDE.md « audit Atelier d'actes ») : même permission que le
  // téléversement (documents.creer), pas une restriction nouvelle.
  readonly confidentialiteEditId = signal<string | null>(null);
  confidentialiteEdit = 'dossier';

  ouvrirEditionConfidentialite(doc: any): void {
    this.confidentialiteEditId.set(doc.id);
    this.confidentialiteEdit = doc.confidentialite || 'dossier';
  }

  enregistrerConfidentialite(doc: any): void {
    this.erreur.set('');
    this.api.changerConfidentialiteDocument(doc.id, this.confidentialiteEdit).subscribe({
      next: () => { this.confidentialiteEditId.set(null); this.rafraichirDocuments(); },
      error: (e) => this.erreur.set(e?.error?.error ?? 'Modification de la confidentialité impossible.'),
    });
  }

  ouvrir(doc: any): void {
    this.erreur.set('');
    this.api.telechargerDocument(doc.id).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      },
      error: (e) => this.erreur.set(
        e?.status === 404
          ? "Fichier introuvable dans le stockage — probablement déposé avant le 21/08/2026 (perdu lors d'un redéploiement) ; à retéléverser."
          : 'Téléchargement impossible'
      ),
    });
  }

  // Gap comblé le 28/08/2026 : aucune route de suppression n'existait pour
  // un document GED (constat utilisateur).
  supprimerDocument(doc: any): void {
    if (!window.confirm(`Supprimer définitivement « ${doc.nom} » ?`)) return;
    this.erreur.set('');
    this.api.supprimerDocument(doc.id).subscribe({
      next: () => this.rafraichirDocuments(),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Suppression impossible.'),
    });
  }
}
