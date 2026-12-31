import { Component, inject, signal, computed, OnInit } from '@angular/core';
import { skip } from 'rxjs';
import { DecimalPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ApiService, Dossier, MoyenPaiement } from '../../core/api.service';
import { ReglementFormComponent } from '../../core/reglement-form.component';
import { AuthService } from '../../core/auth.service';
import { DocumentPreviewService } from '../../core/document-preview.service';
import { ClientPickerComponent } from '../../core/client-picker.component';
import { PayeurFactureComponent, PayeurChoisi } from '../../core/payeur-facture.component';
import { TauxChange } from '../../core/devises';
import { DossierPickerComponent } from '../../core/dossier-picker.component';
import { MenuActionsComponent, ActionMenuItem } from '../../core/menu-actions.component';
import { mentionProcedure, mentionProcedureUtile, optionProcedure } from '../../core/procedures';

@Component({
  selector: 'app-facturation',
  standalone: true,
  imports: [DecimalPipe, DatePipe, FormsModule, ClientPickerComponent, PayeurFactureComponent, DossierPickerComponent, RouterLink, MenuActionsComponent, ReglementFormComponent],
  template: `
    <header class="page-head"><h1>Facturation</h1></header>

    @if (filtreDossierNumero()) {
      <p class="filtre">Filtré sur le dossier <b>{{ filtreDossierNumero() }}</b>@if (auth.peut('factures.consulter')) { — <a class="lien" routerLink="." [queryParams]="{}">voir toutes les factures</a> }</p>
    }

    <section class="panel">
      <h3>Nouvelle facture</h3>
      <div class="form">
        @if (dossierId !== '__autre__') {
          <label class="large">Dossier
            <app-dossier-picker [valeur]="dossierId || null" [nomInitial]="nomDossierInitial()" (valeurChange)="dossierId = $event ?? ''" (dossierChoisi)="onDossierChoisi($event)"></app-dossier-picker>
            @if (proceduresDossier().length > 1) {
              <span class="hint" style="display:block;margin-top:6px">
                Procédure concernée (facultatif)
                <select class="in" style="margin:4px 0 0" [(ngModel)]="procedureFacture" name="procedureFacture">
                  <option value="">— le dossier en général —</option>
                  @for (p of proceduresDossier(); track p.id) { <option [value]="p.id">{{ optionProcedure(p) }}</option> }
                </select>
              </span>
            }
            <span class="hint"><button type="button" class="lien" (click)="facturerSansDossier()">Facturer un client sans dossier</button>
              @if (abonnements().length) { · <button type="button" class="lien" (click)="choixAbonnementOuvert.set(!choixAbonnementOuvert())">Facturer un abonnement</button> }</span>
          </label>
          @if (choixAbonnementOuvert()) {
            <label class="large">Client sous abonnement
              <select class="in" (change)="choisirAbonnement($any($event.target).value)">
                <option value="">— choisir un client sous convention —</option>
                @for (a of abonnements(); track a.client_id) { <option [value]="a.client_id">{{ a.client }}</option> }
              </select>
            </label>
          }
        } @else {
          <label class="large">Client (facture sans dossier)
            <app-client-picker [valeur]="factureClientId" [nomInitial]="factureClientNom" (valeurChange)="onClientFactureChoisi($event)" />
            @if (clientSousAbonnement()) { <span class="hint"><b>Client sous convention-cadre :</b> mode « Abonnement » proposé et montant convenu repris (modifiables ci-dessous).</span> }
            <span class="hint">Une facture d'abonnement (convention-cadre) se facture au nom du client, pas d'un dossier. <button type="button" class="lien" (click)="choisirUnDossier()">← Choisir un dossier</button></span>
          </label>
        }
        <label>Mode
          <select [(ngModel)]="mode" name="mode">
            <option value="temps_passe">Temps passé</option>
            <option value="forfait">Forfait</option>
            <option value="success_fee">Success fee</option>
            <option value="abonnement">Abonnement</option>
            <option value="consultation">Consultation</option>
          </select>
        </label>
        <label>Montant HT
          <input type="number" [(ngModel)]="montantHt" name="ht" />
        </label>
        <label class="large">Objet (facultatif)
          <input [(ngModel)]="objet" name="objet" placeholder="Pré-rempli depuis l'objet du dossier — modifiable" />
        </label>
        <label>Devise
          <select [(ngModel)]="devise" name="devise">
            <option value="XOF">FCFA (XOF)</option>
            <option value="EUR">Euro (EUR) — parité fixe 655,957</option>
            <option value="USD">Dollar (USD) — taux à saisir</option>
            <option value="GBP">Livre (GBP) — taux à saisir</option>
          </select>
        </label>
        @if (devise === 'USD' || devise === 'GBP') {
          <label>Taux vers XOF
            <input type="number" step="0.0001" [(ngModel)]="tauxApplique" name="taux" placeholder="ex. 610" />
            @if (dernierTaux(); as t) { <span class="hint">Dernier taux connu : {{ t.taux }} du {{ t.date }}</span> }
          </label>
        }
        <label>TVA %
          <input type="number" [(ngModel)]="tva" name="tva" [disabled]="sansTva" />
          <span class="hint">Par défaut : 18 % (client Mali) / 0 % (client hors Mali) — laisser vide pour appliquer ce défaut.</span>
          <span class="case-integrale"><input type="checkbox" [(ngModel)]="sansTva" name="sansTva" /> TVA non applicable</span>
        </label>
        @if (sansTva) {
          <label>Motif (facultatif, imprimé sur la facture)
            <input [(ngModel)]="motifExoneration" name="motifExo" maxlength="200" placeholder="ex. Prestation hors champ de la TVA" />
          </label>
        }
        <label>Compte à créditer
          <select [(ngModel)]="compteReglementId" name="compte">
            <option value="">— non précisé —</option>
            @for (c of comptes(); track c.id) {
              <option [value]="c.id">{{ c.intitule }}{{ c.banque ? ' — ' + c.banque : '' }}</option>
            }
          </select>
        </label>
        <label>Date d'émission
          <input type="date" [(ngModel)]="dateEmission" name="dateEmission" [max]="aujourdhui" />
          <span class="hint">Par défaut : aujourd'hui. À modifier pour une facture émise avant JURIA.</span>
        </label>
        <label>N° d'origine (facultatif)
          <input [(ngModel)]="numeroOrigine" name="numeroOrigine" maxlength="60" placeholder="Ancien numéro, si facture émise avant JURIA" />
        </label>
        <label class="large">Mention (facultatif)
          <input [(ngModel)]="mention" name="mention" placeholder="ex. Frais de virement à la charge du client" />
        </label>
        <label class="large">Informations de paiement imprimées
          <select [(ngModel)]="affichagePaiement" name="affichagePaiement">
            <option value="compte_et_mobile">Compte choisi et portefeuilles mobile money</option>
            <option value="compte">Compte choisi seulement</option>
            <option value="aucun">Aucune coordonnée de paiement</option>
          </select>
          <span class="hint">Les portefeuilles mobile money se règlent par défaut dans Accès &amp; permissions ; ce choix ne vaut que pour cette facture.</span>
        </label>
        <div class="large">
          @for (k of [clePayeur()]; track k) { <app-payeur-facture (payeurChange)="payeurNouvelle = $event" /> }
        </div>
        @if (auth.peut('factures.paiement.ajouter')) {
          <label class="case-integrale"><input type="checkbox" [ngModel]="acompteIntegral" (ngModelChange)="choisirIntegral($event)" name="acInt" /> Payée intégralement à l'émission <span class="muted">(le total TTC est repris automatiquement)</span></label>
          @if (!acompteIntegral) {
            <label>Ou acompte reçu à l'émission (facultatif)
              <input type="number" [(ngModel)]="acompteMontant" name="acMnt" placeholder="Montant déjà payé" style="max-width:170px" />
            </label>
          }
          @if (acompteIntegral || acompteMontant) {
            <app-reglement-form [modele]="acompte" [catalogue]="catalogue()" [compteParDefaut]="compteReglementId || null" [fraisParDefaut]="fraisParDefaut(mention)" (validite)="acompteValide.set($event)"></app-reglement-form>
          }
        }
      </div>
      @if (auth.peut('factures.creer')) {
        <button class="btn" style="margin-top:14px" (click)="creer()" [disabled]="(dossierId === '__autre__' ? !factureClientId : !dossierId) || !montantHt || creationFactureEnCours() || ((acompteIntegral || acompteMontant) && !acompteValide())">{{ creationFactureEnCours() ? 'Émission…' : 'Émettre' }}</button>
      }
      @if (message()) { <p class="ok-msg">{{ message() }}</p> }
      @if (erreur()) { <p class="err">{{ erreur() }}</p> }
    </section>

    <section class="panel">
      <h3>Facturer un dossier (temps + débours)</h3>
      <p class="desc">Sélectionne un dossier pour lister les temps facturables et les débours décaissés/refacturables pas encore rattachés à une facture, puis coche ce qui doit y figurer. Le montant est calculé automatiquement — uniquement en FCFA (temps et débours sont toujours enregistrés en XOF).</p>
      <div class="form">
        <label class="large">Dossier
          <app-dossier-picker [valeur]="dossierTempsId || null" (valeurChange)="choisirDossierTemps($event ?? '')"></app-dossier-picker>
        </label>
        <label>Mode
          <select [(ngModel)]="modeTemps" name="modeTemps">
            <option value="temps_passe">Temps passé</option>
            <option value="forfait">Forfait</option>
          </select>
        </label>
        <label>Compte à créditer
          <select [(ngModel)]="compteReglementIdTemps" name="compteTemps">
            <option value="">— non précisé —</option>
            @for (c of comptes(); track c.id) {
              <option [value]="c.id">{{ c.intitule }}{{ c.banque ? ' — ' + c.banque : '' }}</option>
            }
          </select>
        </label>
        <label>Date d'émission
          <input type="date" [(ngModel)]="dateEmissionTemps" name="dateEmissionTemps" [max]="aujourdhui" />
          <span class="hint">Par défaut : aujourd'hui. À modifier pour une facture émise avant JURIA.</span>
        </label>
        <label>N° d'origine (facultatif)
          <input [(ngModel)]="numeroOrigineTemps" name="numeroOrigineTemps" maxlength="60" placeholder="Ancien numéro, si facture émise avant JURIA" />
        </label>
        <label class="large">Mention (facultatif)
          <input [(ngModel)]="mentionTemps" name="mentionTemps" placeholder="ex. Frais de virement à la charge du client" />
        </label>
        <label class="large">Informations de paiement imprimées
          <select [(ngModel)]="affichagePaiementTemps" name="affichagePaiementTemps">
            <option value="compte_et_mobile">Compte choisi et portefeuilles mobile money</option>
            <option value="compte">Compte choisi seulement</option>
            <option value="aucun">Aucune coordonnée de paiement</option>
          </select>
          <span class="hint">Les portefeuilles mobile money se règlent par défaut dans Accès &amp; permissions ; ce choix ne vaut que pour cette facture.</span>
        </label>
        <div class="large">
          @for (k of [clePayeur()]; track k) { <app-payeur-facture (payeurChange)="payeurTemps = $event" /> }
        </div>
        @if (auth.peut('factures.paiement.ajouter')) {
          <label class="case-integrale"><input type="checkbox" [ngModel]="acompteIntegralTemps" (ngModelChange)="choisirIntegralTemps($event)" name="acIntT" /> Payée intégralement à l'émission <span class="muted">(le total TTC est repris automatiquement)</span></label>
          @if (!acompteIntegralTemps) {
            <label>Ou acompte reçu à l'émission (facultatif)
              <input type="number" [(ngModel)]="acompteMontantTemps" name="acMntT" placeholder="Montant déjà payé" style="max-width:170px" />
            </label>
          }
          @if (acompteIntegralTemps || acompteMontantTemps) {
            <app-reglement-form [modele]="acompteTemps" [catalogue]="catalogue()" [compteParDefaut]="compteReglementIdTemps || null" [fraisParDefaut]="fraisParDefaut(mentionTemps)" (validite)="acompteValideTemps.set($event)"></app-reglement-form>
          }
        }
      </div>
      @if (tempsNonFactures().length) {
        <h4>Temps facturables</h4>
        <table>
          <tr><th></th><th>Date</th><th>Auteur</th><th>Durée</th><th>Taux horaire</th><th>Montant HT</th><th>Description</th></tr>
          @for (t of tempsNonFactures(); track t.id) {
            <tr>
              <td><input type="checkbox" [checked]="tempsSelectionnes().has(t.id)" (change)="basculerTemps(t.id)" /></td>
              <td>{{ t.date_saisie | date:'dd/MM/yyyy' }}</td>
              <td>{{ t.auteur }}</td>
              <td>{{ t.duree_minutes }} min</td>
              <td>{{ t.taux_horaire | number }} FCFA/h</td>
              <td>{{ montantTemps(t) | number }} FCFA</td>
              <td>{{ t.description || '—' }}</td>
            </tr>
          }
        </table>
      }
      @if (deboursARefacturer().length) {
        <h4>Débours décaissés à refacturer</h4>
        <table>
          <tr><th></th><th>Date</th><th>Libellé</th><th>Montant</th></tr>
          @for (d of deboursARefacturer(); track d.id) {
            <tr>
              <td><input type="checkbox" [checked]="deboursSelectionnes().has(d.id)" (change)="basculerDebours(d.id)" /></td>
              <td>{{ d.date_depense | date:'dd/MM/yyyy' }}</td>
              <td>{{ d.libelle }}</td>
              <td>{{ d.montant | number }} FCFA</td>
            </tr>
          }
        </table>
      }
      @if (tempsNonFactures().length || deboursARefacturer().length) {
        <p>
          <strong>Honoraires sélectionnés : {{ totalTempsSelectionnes() | number }} FCFA</strong>
          @if (deboursARefacturer().length) { <strong> — Débours sélectionnés : {{ totalDeboursSelectionnes() | number }} FCFA</strong> }
        </p>
        @if (auth.peut('factures.creer')) {
          <button class="btn" (click)="facturerTemps()" [disabled]="(!tempsSelectionnes().size && !deboursSelectionnes().size) || creationFactureEnCours() || ((acompteIntegralTemps || acompteMontantTemps) && !acompteValideTemps())">{{ creationFactureEnCours() ? 'Émission…' : 'Émettre la facture' }}</button>
        }
      } @else if (dossierTempsId) {
        <p class="muted">Rien en attente de facturation pour ce dossier (ni temps facturable, ni débours décaissé refacturable).</p>
      }
    </section>

    @if (auth.peut('factures.consulter')) {
    <section class="panel">
      <h3>Factures impayées</h3>
      @if (filtreRetard()) {
        <p class="filtre">Filtre actif : impayées depuis plus de 60 jours après l'échéance ({{ impayeesAffichees().length }} sur {{ impayees().length }}) — <a class="lien" routerLink="." [queryParams]="{}" (click)="filtreRetard.set(false)">voir toutes les impayées</a></p>
      }
      @if (impayeesAffichees().length) {
        <table>
          <tr><th>N°</th><th>Client</th><th>Reste dû</th><th>Échéance</th><th>Encaisser</th></tr>
          @for (f of impayeesAffichees(); track f.id) {
            <tr>
              <td>{{ f.numero }}</td><td><a class="lien" [routerLink]="['/clients', f.client_id]">{{ f.client }}</a></td>
              <td>{{ f.reste | number }} {{ dev(f.devise) }}</td>
              <td>{{ f.date_echeance ? (f.date_echeance | date:'dd/MM/yyyy') : '—' }}</td>
              <td>
                @if (auth.peut('factures.paiement.ajouter')) {
                  <button class="lien" (click)="encaisser(f)">Encaisser un paiement…</button>
                }
              </td>
            </tr>
          }
        </table>
      } @else { <p class="muted">Aucun impayé.</p> }
    </section>

    <section class="panel">
      <h3>Clients sous convention (abonnement)</h3>
      <p class="desc">Registre des clients facturés de façon périodique (mensuelle/trimestrielle/semestrielle/annuelle) — une seule facture couvre tous les dossiers du client (contentieux, conseil, diligences…), pas de convention distincte par dossier. Statut dérivé automatiquement de la dernière facture réellement émise pour ce client (liée ou non à l'un de ses dossiers), jamais une case à cocher.</p>
      @if (abonnements().length) {
        <table>
          <tr><th>Client</th><th>Périodicité</th><th>Montant convenu</th><th>Dernière facture</th><th>Prochaine échéance</th><th>Statut</th><th></th></tr>
          @for (a of abonnements(); track a.client_id) {
            <tr>
              <td><a class="lien" [routerLink]="['/clients', a.client_id]">{{ a.client }}</a></td>
              <td>{{ a.abonnement_periodicite ? libellePeriodicite(a.abonnement_periodicite) : 'à configurer' }}</td>
              <td>{{ a.montant_convenu_xof ? (a.montant_convenu_xof | number) + ' FCFA' : '—' }}</td>
              <td>{{ a.abonnement_derniere_facture_le ? (a.abonnement_derniere_facture_le | date:'dd/MM/yyyy') : '—' }}</td>
              <td>{{ a.abonnement_prochaine_echeance ? (a.abonnement_prochaine_echeance | date:'dd/MM/yyyy') : '—' }}</td>
              <td>
                @if (a.abonnement_statut) {
                  <span class="tag" [class.haute]="a.abonnement_statut === 'en_retard'">{{ a.abonnement_statut === 'en_retard' ? 'En retard' : 'À jour' }}</span>
                } @else { — }
              </td>
              <td><app-menu-actions [actions]="actionsPourAbonnement(a)" /></td>
            </tr>
            @if (editionAbonnementId() === a.client_id) {
              <tr class="edition">
                <td colspan="7">
                  <div class="form">
                    <label>Périodicité
                      <select class="in" [(ngModel)]="editAbonnement.abonnement_periodicite" [name]="'edPeriod' + a.client_id">
                        <option value="">— non configurée —</option>
                        @for (p of periodicitesAbonnement(); track p.code) {
                          <option [value]="p.code">{{ p.libelle }}</option>
                        }
                      </select>
                    </label>
                    @if (editAbonnement.abonnement_periodicite && editAbonnement.abonnement_periodicite !== 'mensuelle') {
                      <label>Mois d'ancrage
                        <select class="in" [(ngModel)]="editAbonnement.mois_ancrage" [name]="'edMois' + a.client_id" (ngModelChange)="onMoisAncrageChange()">
                          <option [value]="null">—</option>
                          @for (m of MOIS_NOMS; track m; let i = $index) { <option [value]="i + 1">{{ m }}</option> }
                        </select>
                      </label>
                    }
                    <label>Jour de facturation
                      <select class="in" [(ngModel)]="editAbonnement.jour_ancrage" [name]="'edJour' + a.client_id">
                        <option [value]="null">—</option>
                        @for (j of joursDisponibles(editAbonnement.abonnement_periodicite === 'mensuelle' ? null : editAbonnement.mois_ancrage); track j) { <option [value]="j">{{ j }}</option> }
                      </select>
                    </label>
                    <label>Montant convenu (FCFA, facultatif)
                      <input class="in" type="number" min="0" [(ngModel)]="editAbonnement.montant_convenu" [name]="'edMontant' + a.client_id" [disabled]="!auth.peut('honoraires.modifier')" />
                    </label>
                  </div>
                  <p class="hint">Ce repère se répète indéfiniment (pas d'année à choisir). Périodicité et jour de facturation doivent être renseignés ensemble (ou tous les deux laissés vides pour retirer la convention).</p>
                  @if (erreur()) { <p class="err">{{ erreur() }}</p> }
                  <button class="lien" (click)="enregistrerEditionAbonnement(a)">Enregistrer</button>
                  <button class="lien" (click)="annulerEditionAbonnement()">Annuler</button>
                </td>
              </tr>
            }
          }
        </table>
      } @else { <p class="muted">Aucun client sous convention-cadre pour l'instant.</p> }
    </section>

    <section class="panel">
      <h3>Encaissements — moyens de paiement</h3>
      @if (especesADeposer().length) {
        <div class="alerte-especes">
          <b>Espèces à déposer en banque ({{ especesADeposer().length }})</b>
          @for (p of especesADeposer(); track p.id) {
            <div class="ligne-depot">
              <span>{{ p.date_paiement | date:'dd/MM/yyyy' }} — {{ p.client }} — facture {{ p.facture_numero }} — <b>{{ p.montant | number }} {{ dev(p.devise) }}</b>@if (p.numero_recu) { — reçu {{ p.numero_recu }} }</span>
              @if (auth.peut('factures.paiement.ajouter')) {
                <select class="sel" [ngModel]="depotChoix[p.id] ?? ''" (ngModelChange)="depotChoix[p.id] = $event" [name]="'depE' + p.id"><option value="">— compte de dépôt —</option>@for (c of comptesDepot(); track c.id) { <option [value]="c.id">{{ c.intitule }}</option> }</select>
                <button class="btn sm" (click)="deposer(p)">Enregistrer le dépôt</button>
              }
            </div>
          }
          @if (erreurDepot()) { <p class="err">{{ erreurDepot() }}</p> }
        </div>
      }
      <div class="form" style="margin-bottom:8px">
        <label>Moyen
          <select [ngModel]="encMode" (ngModelChange)="encMode = $event; chargerEncaissements()" name="encMode">
            <option value="">Tous les moyens</option>
            @for (m of moyensFiltre(); track m.code) { <option [value]="m.code">{{ m.libelle }}</option> }
          </select>
        </label>
        <label>Du <input type="date" [ngModel]="encDebut" (ngModelChange)="encDebut = $event; chargerEncaissements()" name="encDebut" /></label>
        <label>Au <input type="date" [ngModel]="encFin" (ngModelChange)="encFin = $event; chargerEncaissements()" name="encFin" /></label>
      </div>
      @if (encaissements(); as e) {
        @if (e.lignes.length) {
          <p class="total-encaisse"><strong>Total encaissé : {{ e.total_xof | number }} FCFA</strong>
            @for (t of e.totaux; track t.mode) { <span class="moyen-total">{{ libelleMoyen(t.mode) }} : {{ t.montant_xof | number }} ({{ t.nb }})</span> }
          </p>
          <div class="table-scroll">
          <table>
            <tr><th class="nowrap">Date</th><th>Client</th><th class="nowrap">Facture</th><th class="nowrap">Dossier</th><th>Moyen</th><th>Compte</th><th>Montant</th><th>Référence</th></tr>
            @for (p of e.lignes; track p.id) {
              <tr>
                <td class="nowrap">{{ p.date_paiement | date:'dd/MM/yyyy' }}</td>
                <td><a class="lien" [routerLink]="['/clients', p.client_id]">{{ p.client }}</a></td>
                <td class="nowrap">{{ p.facture_numero }}</td>
                <td class="nowrap">@if (p.dossier_id) { <a class="lien" [routerLink]="['/dossiers', p.dossier_id]">{{ p.dossier_numero }}</a> } @else { — }</td>
                <td>{{ libelleMoyen(p.mode) }}</td>
                <td>{{ p.compte_intitule || (p.depot_statut === 'en_attente' ? 'à déposer' : '—') }}</td>
                <td>{{ p.montant | number }} {{ dev(p.devise) }}@if (p.frais_retenus > 0) { <br /><span class="muted">frais {{ p.frais_retenus | number }}</span> }</td>
                <td>{{ p.reference || '—' }}</td>
              </tr>
            }
          </table>
          </div>
          @if (e.tronque) { <p class="hint">Liste limitée aux 500 derniers paiements — affinez par période.</p> }
        } @else { <p class="hint">Aucun encaissement pour ces critères.</p> }
      }
    </section>
    }

    <section class="panel">
      <h3>{{ auth.peut('factures.consulter') ? 'Toutes les factures' : 'Factures du dossier' }}</h3>
      @if (!auth.peut('factures.consulter')) { <p class="muted">Seules les factures du dossier choisi s'affichent, avec les factures d'abonnement de son client : vérifiez-les avant d'en émettre une.</p> }
      <div class="form" style="margin-bottom:8px">
        <label>Afficher
          <select [ngModel]="etatFiltre()" (ngModelChange)="changerEtat($event)" name="etatFiltre">
            <option value="">Toutes</option>
            <option value="payee">Payées (soldées)</option>
            <option value="non_soldee">Non soldées (reste à payer)</option>
            <option value="partielle">Partiellement payées</option>
            <option value="en_retard">En retard (échéance dépassée)</option>
            <option value="annulee">Annulées</option>
          </select>
        </label>
      </div>
      @if (factures().length) {
        <div class="table-scroll">
        <table>
          <tr><th class="nowrap">N°</th><th class="nowrap">Émise le</th><th>Client</th><th class="nowrap">Dossier</th><th>Mode</th><th>HT</th><th>TTC</th><th>Encaissé</th><th>Reliquat</th>@if (afficherContreValeur()) { <th>Contre-valeur FCFA</th> }<th>Statut</th><th></th></tr>
          @for (f of factures(); track f.id) {
            @if (f.restreinte) {
              <tr>
                <td class="nowrap">{{ f.numero }}</td><td class="nowrap">{{ f.date_emission | date:'dd/MM/yyyy' }}</td><td>{{ f.client }}</td><td class="nowrap">{{ f.dossier_numero || '—' }}</td>
                <td [attr.colspan]="afficherContreValeur() ? 8 : 7" class="muted">Facture à diffusion restreinte</td>
              </tr>
            } @else {
            <tr>
              <td class="nowrap">{{ f.numero }}@if (f.numero_origine) { <div class="origine" [title]="titreOrigine(f.numero_origine)">Orig. {{ f.numero_origine }}</div> }</td>
              <td class="nowrap">{{ f.date_emission ? (f.date_emission | date:'dd/MM/yyyy') : '—' }}
                @if (f.emise_par_nom) { <div class="muted trace">par {{ f.emise_par_nom }}</div> }
                @if (f.modifiee_par_nom) { <div class="muted trace" [title]="'Dernière modification le ' + (f.modifiee_le | date:'dd/MM/yyyy HH:mm')">modifiée par {{ f.modifiee_par_nom }}</div> }
                @if (f.diffusion_restreinte) { <div><span class="tag haute" [title]="f.restriction_motif || ''">Diffusion restreinte</span></div> }
              </td>
              <td><a class="lien" [routerLink]="['/clients', f.client_id]">{{ f.client }}</a>
                @if (f.payeur_nom) { <div class="muted trace">Payeur : <a class="lien" [routerLink]="['/clients', f.payeur_client_id]">{{ f.payeur_nom }}</a></div> }
              </td>
              <td class="nowrap">@if (f.dossier_id) { <a class="lien" [routerLink]="['/dossiers', f.dossier_id]">{{ f.dossier_numero }}</a> } @else { — }
                @if (mentionProcedureUtile(f.procedure_rang, f.procedure_nature)) {
                  <div class="muted" style="font-size:var(--fs-xs)">{{ mentionProcedure(f.procedure_rang, f.procedure_nature, f.procedure_type) }}</div>
                }
              </td>
              <td class="nowrap-n">{{ libelleMode(f.mode) }}</td>
              <td class="nowrap-n">{{ f.montant_ht | number }} {{ dev(f.devise) }}</td>
              <td class="nowrap-n">{{ f.montant_ttc | number }} {{ dev(f.devise) }}</td>
              <td class="nowrap-n">{{ f.encaisse | number }} {{ dev(f.devise) }}</td>
              <td class="nowrap-n" [style.fontWeight]="f.reliquat > 0 ? '700' : '400'">{{ f.reliquat | number }} {{ dev(f.devise) }}</td>
              @if (afficherContreValeur()) { <td class="nowrap-n">{{ f.devise !== 'XOF' ? (f.montant_ttc_xof | number) + ' FCFA' : '—' }}</td> }
              <td class="nowrap-n"><span class="tag" [class.ok]="f.statut === 'payee'" [class.attente]="f.statut === 'emise' || f.statut === 'partielle'">{{ libelleStatut(f.statut) }}</span>@if (enRetard(f)) { {{ ' ' }}<span class="tag haute" style="margin-left:4px">En retard</span> }</td>
              <td><app-menu-actions [actions]="actionsPourFacture(f)" /></td>
            </tr>
            @if (payeurEditId() === f.id) {
              <tr class="edition">
                <td [attr.colspan]="nbColonnes()">
                  <b>Payeur de la facture {{ f.numero }}</b>
                  <div style="max-width:560px;margin:8px 0">
                    @for (k of [clePayeur()]; track k) { <app-payeur-facture [clientId]="f.payeur_client_id" [nomInitial]="f.payeur_nom" (payeurChange)="payeurEdit = $event" /> }
                  </div>
                  <p class="hint">Aucun montant ne change. Le PDF affichera le nouveau payeur sous « DOIT » ; une facture déjà remise doit être renvoyée. La correction est tracée dans le journal.</p>
                  @if (erreur()) { <p class="err">{{ erreur() }}</p> }
                  <button class="lien" (click)="enregistrerPayeur(f)" [disabled]="!payeurEdit?.client_id && !payeurEdit?.nouveau">Enregistrer</button>
                  @if (f.payeur_client_id) { <button class="lien" (click)="enregistrerPayeur(f, true)">Retirer le payeur (le client paie)</button> }
                  <button class="lien" (click)="payeurEditId.set(null)">Annuler</button>
                </td>
              </tr>
            }
            @if (editionId() === f.id) {
              <tr class="edition">
                <td [attr.colspan]="nbColonnes()">
                  <div class="form">
                    <label>Objet
                      <input [(ngModel)]="edit.objet" [name]="'edObjet' + f.id" [disabled]="!auth.peut('factures.annuler')" />
                    </label>
                    <label>Mode d'honoraires
                      <select [(ngModel)]="edit.mode" [name]="'edMode' + f.id" [disabled]="!auth.peut('factures.annuler')">
                        <option value="forfait">Forfait</option>
                        <option value="temps_passe">Temps passé</option>
                        <option value="success_fee">Success fee</option>
                        <option value="abonnement">Abonnement</option>
                        <option value="consultation">Consultation</option>
                        <option value="autre">Autre</option>
                      </select>
                    </label>
                    <label>Montant HT
                      <input type="number" [(ngModel)]="edit.montant_ht" [name]="'edHt' + f.id" min="0" [disabled]="!auth.peut('factures.corriger_montant')" />
                    </label>
                    <label>TVA %
                      <input type="number" [(ngModel)]="edit.taux_tva" [name]="'edTva' + f.id" min="0" [disabled]="!auth.peut('factures.corriger_tva') || edit.sans_tva" />
                      <span class="case-integrale"><input type="checkbox" [(ngModel)]="edit.sans_tva" [name]="'edSansTva' + f.id" [disabled]="!auth.peut('factures.corriger_tva')" /> TVA non applicable</span>
                    </label>
                    @if (edit.sans_tva) {
                      <label>Motif (facultatif, imprimé sur la facture)
                        <input [(ngModel)]="edit.motif_exoneration" [name]="'edMotifExo' + f.id" maxlength="200" placeholder="ex. Prestation hors champ de la TVA" [disabled]="!auth.peut('factures.corriger_tva')" />
                      </label>
                    }
                    <label>Frais
                      <input type="number" [(ngModel)]="edit.montant_frais" [name]="'edFrais' + f.id" min="0" [disabled]="!auth.peut('factures.corriger_montant')" />
                    </label>
                    <label>Date d'émission
                      <input type="date" [(ngModel)]="edit.date_emission" [name]="'edEmis' + f.id" [max]="aujourdhui" [disabled]="!auth.peut('factures.annuler')" />
                    </label>
                    <label>N° d'origine
                      <input [(ngModel)]="edit.numero_origine" [name]="'edOrig' + f.id" maxlength="60" placeholder="Ancien numéro (facultatif)" [disabled]="!auth.peut('factures.annuler')" />
                    </label>
                    <label>Échéance
                      <input type="date" [(ngModel)]="edit.date_echeance" [name]="'edEch' + f.id" [disabled]="!auth.peut('factures.annuler')" />
                    </label>
                    <label>Moyen de règlement
                      <select [(ngModel)]="edit.mode_reglement" [name]="'edMoyen' + f.id" [disabled]="!auth.peut('factures.annuler')">
                        <option value="">— non précisé —</option>
                        @for (m of catalogue(); track m.code) { <option [value]="m.code">{{ m.libelle }}</option> }
                      </select>
                    </label>
                    <label>Compte à créditer
                      <select [(ngModel)]="edit.compte_reglement_id" [name]="'edCompte' + f.id" [disabled]="!auth.peut('factures.annuler')">
                        <option value="">— non précisé —</option>
                        @for (c of comptes(); track c.id) {
                          <option [value]="c.id">{{ c.intitule }}{{ c.banque ? ' — ' + c.banque : '' }}</option>
                        }
                      </select>
                    </label>
                    <label class="large">Informations de paiement imprimées
                      <select [(ngModel)]="edit.affichage_paiement" [name]="'edAffichage' + f.id" [disabled]="!auth.peut('factures.annuler')">
                        <option value="compte_et_mobile">Compte choisi et portefeuilles mobile money</option>
                        <option value="compte">Compte choisi seulement</option>
                        <option value="aucun">Aucune coordonnée de paiement</option>
                      </select>
                    </label>
                    <label class="large">Mention
                      <input [(ngModel)]="edit.mention" [name]="'edMention' + f.id" [disabled]="!auth.peut('factures.annuler')" />
                    </label>
                  </div>
                  @if (f.statut !== 'emise') {
                    <p class="hint">Un paiement est déjà enregistré sur cette facture : la correction reste possible, mais le nouveau total TTC ne peut pas descendre sous le montant déjà encaissé ; le statut (partielle / payée) est recalculé. Si le HT change, la rétrocession de l'apporteur non encore décaissée est recalculée.</p>
                  }
                  @if (!auth.peut('factures.annuler')) {
                    <p class="hint">Vous pouvez corriger la TVA de cette facture ; les autres champs sont réservés aux associés.</p>
                  }
                  @if (erreur()) { <p class="err">{{ erreur() }}</p> }
                  <button class="lien" (click)="enregistrerEdition(f)">Enregistrer</button>
                  <button class="lien" (click)="annulerEdition()">Annuler</button>
                </td>
              </tr>
            }
            @if (traductionId() === f.id) {
              <tr class="edition">
                <td [attr.colspan]="nbColonnes()">
                  <b>Version anglaise de la facture {{ f.numero }}</b>
                  <p class="aide">Traduction de courtoisie, à la demande du client : seule la version française fait foi. Relisez et corrigez chaque texte, puis confirmez. Les libellés fixes (« TOTAL », « TVA »…) sont traduits automatiquement.</p>
                  @if (traduction(); as t) {
                    @if (!t.champs.length) { <p class="aide">Aucun texte libre à traduire sur cette facture.</p> }
                    @for (c of t.champs; track c.cle) {
                      <div style="margin:8px 0">
                        <label>{{ c.libelle }}@if (c.a_revoir) { <span class="err"> — le texte français a changé : à revoir</span> }</label>
                        <div class="aide" style="font-style:italic">{{ c.fr }}</div>
                        <textarea class="in" rows="2" style="width:100%" [value]="saisieTrad()[c.cle] ?? ''" [disabled]="!t.peut_modifier"
                                  (input)="majSaisieTrad(c.cle, $any($event.target).value)"></textarea>
                      </div>
                    }
                    @if (t.peut_modifier && t.champs.length) { <p class="aide">« Proposer une traduction » envoie les textes français ci-dessus à Google Cloud Translation (service du cabinet) et remplit les champs encore vides. C'est un brouillon : relisez avant de confirmer.</p> }
                    @if (t.validee_le) { <p class="aide">Confirmée le {{ t.validee_le | date:'dd/MM/yyyy HH:mm' }}@if (t.validee_par) { par {{ t.validee_par }} }.</p> }
                    <div class="btns-ligne">
                      @if (t.peut_modifier && t.champs.length) {
                        <button class="btn ghost" (click)="proposerTraduction(f)" [disabled]="traductionBrouillon()" title="Envoie les textes français à Google Cloud Translation ; le résultat n'est qu'un brouillon.">{{ traductionBrouillon() ? 'Traduction en cours…' : 'Proposer une traduction' }}</button>
                      }
                      @if (t.peut_modifier) {
                        <button class="btn" (click)="confirmerTraduction(f)" [disabled]="traductionEnvoi() || !traductionComplete()">{{ traductionEnvoi() ? 'Enregistrement…' : 'Confirmer la traduction' }}</button>
                      }
                      <button class="btn ghost" (click)="apercuPdfEn(f)" [disabled]="!t.prete">Aperçu anglais</button>
                      <button class="btn ghost" (click)="ouvrirPdfEn(f)" [disabled]="!t.prete">Télécharger</button>
                      <button class="lien" (click)="traductionId.set(null)">Fermer</button>
                    </div>
                  } @else { <p class="aide">Chargement…</p> }
                  @if (erreur()) { <p class="err">{{ erreur() }}</p> }
                </td>
              </tr>
            }
            @if (paiementsOuvertsId() === f.id) {
              <tr class="edition">
                <td [attr.colspan]="nbColonnes()">
                  <b>Paiements enregistrés</b>
                  @if (paiements().length) {
                    <table class="paiements">
                      @for (p of paiements(); track p.id) {
                        <tr>
                          <td>{{ p.date_paiement | date:'dd/MM/yyyy' }}</td>
                          <td>{{ p.montant | number }} {{ dev(p.devise) }}</td>
                          <td>{{ libelleMoyen(p.mode) }}@if (p.compte_intitule) { <br /><span class="muted">{{ p.compte_intitule }}</span> }</td>
                          <td class="muted">reste {{ p.reste_apres | number }} {{ dev(p.devise) }}</td>
                          <td>{{ resumeReferences(p) }}
                            @if (p.frais_retenus > 0) { <br /><span class="muted">payé {{ (p.montant_verse ?? p.montant) | number }} · frais retenus {{ p.frais_retenus | number }} (à la charge {{ p.frais_a_charge === 'client' ? 'du client' : 'du cabinet' }}) · reçu net {{ p.montant_recu_net | number }} {{ dev(p.devise) }}</span> }
                            @if (p.depot_statut === 'en_attente') {
                              <br /><span class="tag">à déposer</span>
                              @if (auth.peut('factures.paiement.ajouter')) {
                                <select class="sel" [ngModel]="depotChoix[p.id] ?? ''" (ngModelChange)="depotChoix[p.id] = $event" [name]="'dep' + p.id"><option value="">— compte de dépôt —</option>@for (c of comptesDepot(); track c.id) { <option [value]="c.id">{{ c.intitule }}</option> }</select>
                                <button class="lien" (click)="deposer(p)">Déposer</button>
                              }
                            } @else if (p.depot_statut === 'depose') { <br /><span class="muted">déposé le {{ p.date_depot | date:'dd/MM/yyyy' }}</span> }
                          </td>
                          <td>@if (auth.peut('factures.annuler')) { <button class="lien" (click)="commencerEditionPaiement(p)">Corriger</button> <button class="lien" (click)="supprimerPaiement(f, p)">Supprimer</button> }</td>
                        </tr>
                        @if (paiementEditId() === p.id) {
                          <tr>
                            <td colspan="6">
                              <h4 class="titre-paiement">Corriger ce paiement</h4>
                              <div class="form">
                                <label>Montant payé par le client <input type="number" min="1" [(ngModel)]="pEdit.montant" [name]="'pEdMnt' + p.id" /></label>
                                <label>Date du paiement <input type="date" [(ngModel)]="pEdit.date_paiement" [name]="'pEdDate' + p.id" /></label>
                                <app-reglement-form [modele]="pEdit" [catalogue]="catalogue()" (validite)="pEditValide.set($event)"></app-reglement-form>
                              </div>
                              <p class="hint">Corrige le montant, la date, le moyen, le compte et les références. Le total des paiements ne peut pas dépasser celui de la facture ; son statut est recalculé. Si elle n'est plus entièrement réglée, les rétrocessions non décaissées sont retirées. Pour un paiement saisi sur la mauvaise facture, utilisez « Supprimer ». Action tracée dans le journal d'audit.</p>
                              <button class="btn" (click)="enregistrerEditionPaiement(f, p)" [disabled]="!pEditValide() || !(pEdit.montant > 0)">Enregistrer la correction</button>
                              <button class="lien" (click)="paiementEditId.set(null); erreurCorrection.set('')">Annuler</button>
                              @if (erreurCorrection()) { <p class="err">{{ erreurCorrection() }}</p> }
                            </td>
                          </tr>
                        }
                      }
                    </table>
                    <p class="hint">Supprimer un paiement saisi par erreur recalcule le statut de la facture. Action tracée dans le journal d'audit.</p>
                  } @else { <p class="muted">Aucun paiement.</p> }
                  <p class="recap"><b>Reste à payer : {{ f.reliquat | number }} {{ dev(f.devise) }}</b> sur {{ f.montant_ttc | number }} {{ dev(f.devise) }}</p>
                  @if (auth.peut('factures.paiement.ajouter') && f.statut !== 'annulee' && f.reliquat > 0) {
                    <h4 class="titre-paiement">Nouveau paiement</h4>
                    <div class="form">
                      <label>Montant reçu <input type="number" [(ngModel)]="pMontant" [name]="'pMnt' + f.id" style="max-width:150px" /></label>
                      <label>Date <input type="date" [(ngModel)]="pDate" [name]="'pDate' + f.id" /></label>
                      <app-reglement-form [modele]="pModele" [catalogue]="catalogue()" [compteParDefaut]="f.compte_reglement_id || null" [fraisParDefaut]="fraisParDefaut(f.mention)" (validite)="pValide.set($event)"></app-reglement-form>
                    </div>
                    <p class="hint">Le montant est prérempli au reste dû : modifiez-le pour enregistrer un paiement partiel.</p>
                    <div class="btns-ligne">
                      <button class="btn" (click)="enregistrerPaiement(f)" [disabled]="!pMontant || paiementEnCours() || !pValide()">{{ paiementEnCours() ? 'Enregistrement…' : 'Enregistrer le paiement' }}</button>
                      <button class="btn" (click)="encaisserTotalite(f)" [disabled]="paiementEnCours() || !pValide()">Encaisser la totalité ({{ f.reliquat | number }} {{ dev(f.devise) }})</button>
                      <button class="lien" (click)="paiementsOuvertsId.set(null)">Fermer</button>
                    </div>
                  } @else {
                    <div class="btns-ligne"><button class="lien" (click)="paiementsOuvertsId.set(null)">Fermer</button></div>
                  }
                  @if (erreur()) { <p class="err">{{ erreur() }}</p> }
                </td>
              </tr>
            }
            }
          }
        </table>
        </div>
      } @else { <p class="muted">Aucune facture.</p> }
    </section>
  `,
  styles: [`
    .trace{font-size:var(--fs-xs);white-space:nowrap}
    .form label.case-integrale{flex-direction:row;align-items:center;gap:8px;flex-wrap:wrap;grid-column:1 / -1;margin-top:6px}
    span.case-integrale{display:flex;align-items:center;gap:6px;margin-top:4px;font-weight:400}
    .alerte-especes{background:#fffaf0;border:1px solid #f0dcae;border-radius:10px;padding:12px 16px;margin-bottom:14px}
    /* Trois colonnes fixes : les menus et les boutons restent alignés quelle que soit la longueur du libellé. */
    .ligne-depot{display:grid;grid-template-columns:minmax(0,1fr) 260px auto;gap:8px 12px;align-items:center;padding:6px 0;border-top:1px solid #f0dcae;font-size:var(--fs-base)}
    .filtre{background:var(--light);border-radius:8px;padding:9px 14px;font-size:var(--fs-base);color:var(--slate);margin-bottom:14px}
    .form{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px 16px;align-items:start}
    .form .large{grid-column:span 2}
    @media (max-width:760px){.form .large{grid-column:span 1}}
    .form label{display:flex;flex-direction:column;font-size:var(--fs-sm);color:var(--slate);font-weight:600;gap:4px}
    .form input,.form select{border:1px solid var(--line);border-radius:8px;padding:0 10px;height:36px;box-sizing:border-box;width:100%;min-width:0;font-size:var(--fs-base);font-family:inherit}
    .form input[type=checkbox]{width:16px;height:16px;padding:0;margin:0;flex:none}
    .nowrap-n{white-space:nowrap}
    .titre-paiement{margin:14px 0 6px;font-size:var(--fs-md);color:var(--navy)}
    .origine{max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-xs);color:var(--grey);margin-top:2px}
    .total-encaisse{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 18px;font-size:var(--fs-base);margin:12px 0}
    .moyen-total{color:var(--slate)}
    .btns-ligne{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:12px}
    .recap{font-size:var(--fs-base);margin:10px 0}
    .paiements{margin:8px 0;width:auto}
    .paiements td{padding:4px 18px 4px 0;white-space:nowrap}
    .ok-msg{color:var(--green);font-size:var(--fs-base);margin-top:10px}
    .hint{font-weight:400;color:var(--slate);font-size:var(--fs-xs);white-space:normal;max-width:none;line-height:1.35}
    .desc{font-size:var(--fs-sm);color:var(--slate);max-width:640px;margin:0 0 10px}
    h4{margin:14px 0 6px;font-size:var(--fs-base)}
    .actions{display:flex;gap:10px;flex-wrap:nowrap;white-space:nowrap}
    .edition td{background:var(--light);padding:12px 14px}
  `],
})
export class FacturationComponent implements OnInit {
  private readonly api = inject(ApiService);
  readonly auth = inject(AuthService);
  private readonly preview = inject(DocumentPreviewService);
  private readonly route = inject(ActivatedRoute);

  // Navigation inter-modules (06/09/2026) : arrivée depuis "Voir les
  // factures" sur la fiche dossier (?dossier=<id>&dossierLabel=<numero>) —
  // filtre la liste "Toutes les factures" sur ce dossier. Les 2 paramètres
  // sont fournis ensemble par le lien d'origine pour éviter un aller-retour
  // réseau supplémentaire juste pour résoudre le numéro à afficher.
  readonly filtreDossierId = signal<string | null>(null);
  readonly filtreDossierNumero = signal<string | null>(null);

  readonly factures = signal<any[]>([]);
  readonly impayees = signal<any[]>([]);
  // Lien de la notification « factures impayées » : ?statut=impayees = plus de 60 jours après l'échéance (même règle que l'alerte).
  readonly filtreRetard = signal(false);
  readonly impayeesAffichees = computed(() => {
    const l = this.impayees();
    if (!this.filtreRetard()) return l;
    return l.filter((f) => f.date_echeance && (Date.now() - new Date(f.date_echeance).getTime()) / 86400000 > 60);
  });
  readonly comptes = signal<{ id: string; intitule: string; type: string; banque?: string }[]>([]);
  // Clients contractuels / abonnement (05/10/2026) — voir CLAUDE.md/HISTORY.md.
  readonly abonnements = signal<any[]>([]);
  readonly periodicitesAbonnement = signal<{ code: string; libelle: string }[]>([]);
  libellePeriodicite(code: string): string {
    return this.periodicitesAbonnement().find((p) => p.code === code)?.libelle ?? code;
  }
  // Modification de la périodicité/échéance directement depuis le registre
  // (07/10/2026) — jusqu'ici seule la fiche dossier le permettait.
  readonly editionAbonnementId = signal<string | null>(null);
  editAbonnement: any = {};
  readonly message = signal('');
  readonly erreur = signal('');
  // 26/09/2026 — audit doublons : "Émettre" restait cliquable pendant
  // l'envoi, un double-clic (ou un réseau lent) pouvait émettre deux
  // factures identiques avec deux numéros différents. Même patron déjà
  // utilisé ailleurs dans l'appli (ex. creationClientEnCours). Un seul
  // signal partagé par les 2 formulaires de création de facture (`creer()`
  // et `facturerTemps()`, jamais actifs en même temps).
  readonly creationFactureEnCours = signal(false);

  dossierId = '';
  // Choisi quand dossierId === '__autre__' (facturer un client sans dossier,
  // 05/09/2026 — POST /api/factures acceptait déjà client_id seul, cette
  // option manquait côté écran).
  factureClientId: string | null = null;
  // Nom affiché dans le sélecteur de client quand il est pré-rempli (depuis le registre des abonnements) ; sans lui, le sélecteur affichait « (client sélectionné) ».
  factureClientNom: string | null = null;
  readonly choixAbonnementOuvert = signal(false);
  mode = 'temps_passe';
  montantHt: number | null = null;
  // Objet propre à la facture (05/09/2026, diagnostic Facturation) — distinct
  // de l'objet du dossier lié, pré-rempli à sa sélection mais éditable.
  objet = '';
  devise = 'XOF';
  tauxApplique: number | null = null;
  // Laissé vide par défaut : le backend applique alors 18% (client Mali) ou
  // 0% (client hors Mali) selon la localisation — voir factures.js.
  tva: number | null = null;
  sansTva = false;
  motifExoneration = '';
  // Réglage/informations de paiement (28/08/2026, facture PDF enrichie) —
  // mode_reglement/compte_reglement_id/mention existaient déjà au schéma
  // depuis le 17/08/2026 mais n'étaient acceptés par aucune route avant ce
  // jour ; chaque formulaire d'émission a son propre état (voir *Temps ci-dessous).
  compteReglementId = '';
  // Acompte / provision reçu à l'émission (16/10/2026) — premier paiement partiel
  // enregistré avec la facture ; les suivants via le panneau « Paiements ».
  acompteMontant: number | null = null;
  acompteIntegral = false;           // formulaire « Nouvelle facture »
  acompteIntegralTemps = false;      // formulaire « Facturer un dossier (temps + débours) » : état propre, pour ne jamais cocher l'un en cochant l'autre
  choisirIntegral(v: boolean): void { this.acompteIntegral = v; if (v) this.acompteMontant = null; }
  choisirIntegralTemps(v: boolean): void { this.acompteIntegralTemps = v; if (v) this.acompteMontantTemps = null; }
  acompte: any = this.modeleReglement();
  readonly acompteValide = signal(true);
  // Formulaire « Facturer un dossier (temps + débours) » : état ENTIÈREMENT propre (15/11/2026). Jusqu'ici les deux formulaires
  // partageaient compte, date, n° d'origine, mention et acompte : ce qui était saisi dans l'un apparaissait dans l'autre et partait
  // avec lui à l'émission.
  compteReglementIdTemps = '';
  mentionTemps = '';
  dateEmissionTemps = '';
  numeroOrigineTemps = '';
  acompteMontantTemps: number | null = null;
  acompteTemps: any = this.modeleReglement();
  readonly acompteValideTemps = signal(true);
  // Catalogue des moyens d'encaissement (20/10/2026) : une seule liste, servie par le serveur.
  readonly catalogue = signal<MoyenPaiement[]>([]);
  // Frais retenus : à la charge du client par défaut si la facture le mentionne.
  fraisParDefaut(mention: string | null | undefined): 'client' | 'cabinet' { return /charge du client/i.test(mention ?? '') ? 'client' : 'cabinet'; }
  modeleReglement(): any { return { mode: 'virement', references: {}, compte_id: '', frais_retenus: null }; }
  private reglementPourEnvoi(m: any): any {
    return { mode: m.mode, references: m.references, compte_id: m.compte_id || undefined, frais_retenus: m.frais_retenus || undefined,
      frais_a_charge: m.frais_retenus > 0 ? m.frais_a_charge : undefined };
  }
  // Panneau « Paiements » : saisie d'un paiement partiel après l'émission.
  pMontant: number | null = null;
  pModele: any = this.modeleReglement();
  readonly pValide = signal(true);
  pDate = '';
  readonly paiementEnCours = signal(false);
  mention = '';
  // Facture émise avant JURIA (07/11/2026) : date d'émission indiquée (vide = aujourd'hui) et ancien numéro.
  dateEmission = '';
  numeroOrigine = '';
  readonly aujourdhui = new Date().toISOString().slice(0, 10);

  // Facturer un dossier (temps + débours)
  readonly tempsNonFactures = signal<any[]>([]);
  readonly tempsSelectionnes = signal<Set<string>>(new Set());
  readonly deboursARefacturer = signal<any[]>([]);
  readonly deboursSelectionnes = signal<Set<string>>(new Set());
  dossierTempsId = '';
  modeTemps = 'temps_passe';

  // Correction d'une facture émise avant tout règlement (05/09/2026).
  readonly editionId = signal<string | null>(null);
  // Historique / suppression des paiements (25/09/2026).
  readonly paiementsOuvertsId = signal<string | null>(null);
  // Version anglaise (traduction de courtoisie, 23/12/2026)
  readonly traductionId = signal<string | null>(null);
  readonly traduction = signal<any | null>(null);
  readonly saisieTrad = signal<Record<string, string>>({});
  readonly traductionEnvoi = signal(false);
  readonly traductionBrouillon = signal(false);
  proposerTraduction(f: any): void {
    this.erreur.set('');
    this.traductionBrouillon.set(true);
    this.api.brouillonTraductionEn(f.id).subscribe({
      next: (r) => {
        // Ne remplace jamais ce que l'utilisateur a déjà saisi : seulement les champs encore vides.
        const actuel = this.saisieTrad();
        const suite: Record<string, string> = { ...actuel };
        for (const [cle, en] of Object.entries<string>(r.champs ?? {})) if (!(actuel[cle] ?? '').trim()) suite[cle] = en;
        this.saisieTrad.set(suite);
        this.traductionBrouillon.set(false);
      },
      error: (e) => { this.traductionBrouillon.set(false); this.erreur.set(e?.error?.error ?? 'Traduction automatique impossible.'); },
    });
  }
  traductionComplete(): boolean {
    const t = this.traduction();
    return !!t && t.champs.every((c: any) => (this.saisieTrad()[c.cle] ?? '').trim());
  }
  majSaisieTrad(cle: string, valeur: string): void { this.saisieTrad.update((s) => ({ ...s, [cle]: valeur })); }
  ouvrirTraduction(f: any): void {
    this.erreur.set('');
    this.traduction.set(null);
    this.traductionId.set(f.id);
    this.api.factureTraductionEn(f.id).subscribe({
      next: (t) => {
        const saisie: Record<string, string> = {};
        for (const c of t.champs) saisie[c.cle] = c.en || '';
        this.saisieTrad.set(saisie);
        this.traduction.set(t);
      },
      error: (e) => this.erreur.set(e?.error?.error ?? 'Chargement de la traduction impossible.'),
    });
  }
  confirmerTraduction(f: any): void {
    this.erreur.set('');
    this.traductionEnvoi.set(true);
    this.api.confirmerTraductionEn(f.id, this.saisieTrad()).subscribe({
      next: () => { this.traductionEnvoi.set(false); this.ouvrirTraduction(f); },
      error: (e) => { this.traductionEnvoi.set(false); this.erreur.set(e?.error?.error ?? 'Enregistrement impossible.'); },
    });
  }
  apercuPdfEn(f: any): void { this.preview.ouvrir(`${f.numero}-EN.pdf`, this.api.telechargerFacturePdf(f.id, 'en')); }
  ouvrirPdfEn(f: any): void {
    this.api.telechargerFacturePdf(f.id, 'en').subscribe({
      next: (blob) => { const url = URL.createObjectURL(blob); window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000); },
      error: () => this.erreur.set('Version anglaise indisponible : confirmez d\'abord la traduction.'),
    });
  }
  readonly paiements = signal<any[]>([]);
  edit: any = {};

  ngOnInit(): void {
    // Comptes qui reçoivent un règlement : banque et mobile money (ni caisse ni anciens types).
    this.api.comptesBancaires().subscribe({ next: (c) => this.comptes.set(c.filter((x) => ['fonctionnement', 'carpa', 'mobile_money'].includes(x.type))), error: () => {} });
    this.api.tauxChange().subscribe({ next: (t) => this.tauxConnus.set(t), error: () => {} });
    if (this.auth.peut('factures.consulter')) {
      this.api.moyensPaiement().subscribe({ next: (m) => this.catalogue.set(m), error: () => {} });
      this.api.comptesPourMoyen('especes').subscribe({ next: (c) => this.comptesDepot.set(c), error: () => {} });
      this.chargerEspeces();
      this.api.clientsAbonnements().subscribe({ next: (a) => this.abonnements.set(a), error: () => {} });
    }
    this.api.listesValeurs('periodicite').subscribe({ next: (l) => this.periodicitesAbonnement.set(l) });
    const params = this.route.snapshot.queryParamMap;
    this.filtreDossierId.set(params.get('dossier'));
    this.filtreDossierNumero.set(params.get('dossierLabel'));
    this.filtreRetard.set(params.get('statut') === 'impayees');
    this.preparerFacture(params.get('facturer'));
    this.rafraichir();
    // Les liens « voir tout… » mènent à la même page sans filtre : la page est réutilisée et seule l'adresse change. On suit donc
    // l'adresse (hors première émission, déjà lue ci-dessus) au lieu de ne la lire qu'une fois (15/11/2026).
    this.route.queryParamMap.pipe(skip(1)).subscribe((p) => {
      this.filtreDossierId.set(p.get('dossier'));
      this.filtreDossierNumero.set(p.get('dossierLabel'));
      this.filtreRetard.set(p.get('statut') === 'impayees');
      this.preparerFacture(p.get('facturer'));
      this.rafraichir();
    });
  }

  // 19/12/2026 — arrivée depuis la pastille « Honoraires » de la liste des dossiers (?facturer=<id>) : le dossier est présélectionné et
  // l'objet prérempli, comme après un choix manuel dans le sélecteur ; le montant reste à saisir.
  readonly nomDossierInitial = signal<string | null>(null);
  private preparerFacture(id: string | null): void {
    if (!id || !this.auth.peut('factures.creer')) return;
    this.api.dossier(id).subscribe({
      next: (x: any) => {
        this.dossierId = id;
        this.objet = x.objet || '';
        this.procedureFacture = '';
        this.proceduresDossier.set(x.instances ?? []);
        this.nomDossierInitial.set(`${x.numero} — ${x.intitule}`); // signal en dernier : c'est lui qui déclenche l'affichage (sans zone.js)
      },
      error: () => {},
    });
  }

  // Vue Encaissements (16/10/2026) : une ligne par paiement + total par moyen.
  readonly encaissements = signal<any | null>(null);
  encMode = ''; encDebut = ''; encFin = '';
  // Filtre des encaissements : le catalogue, plus les anciens moyens encore présents dans l'historique.
  moyensFiltre(): { code: string; libelle: string }[] {
    return [...this.catalogue(), { code: 'mobile_money', libelle: 'Mobile money (ancien)' }, { code: 'autre', libelle: 'Autre (ancien)' }];
  }
  libelleMoyen(code: string): string { return this.moyensFiltre().find((m) => m.code === code)?.libelle ?? code; }
  // « Libellé : valeur · … » d'après les champs du catalogue pour ce moyen.
  resumeReferences(p: any): string {
    const champs = this.catalogue().find((m) => m.code === p.mode)?.champs ?? [];
    const refs = p.references_paiement ?? {};
    const lignes = champs.filter((c) => refs[c.cle]).map((c) => c.libelle + ' : ' + refs[c.cle]);
    return lignes.length ? lignes.join(' · ') : (p.reference || '—');
  }
  // Espèces encaissées, pas encore déposées en banque.
  readonly especesADeposer = signal<any[]>([]);
  readonly comptesDepot = signal<{ id: string; intitule: string }[]>([]);
  depotChoix: Record<string, string> = {};
  readonly erreurDepot = signal('');
  chargerEspeces(): void {
    this.api.especesADeposer().subscribe({ next: (l) => this.especesADeposer.set(l), error: () => {} });
  }
  deposer(p: any): void {
    const compte = this.depotChoix[p.id];
    if (!compte) { this.erreurDepot.set('Choisissez le compte de dépôt.'); return; }
    this.erreurDepot.set('');
    this.api.deposerEspeces(p.id, { compte_id: compte }).subscribe({
      next: () => { this.chargerEspeces(); this.chargerEncaissements(); const ouvert = this.paiementsOuvertsId(); if (ouvert) this.api.paiementsFacture(ouvert).subscribe({ next: (l) => this.paiements.set(l), error: () => {} }); },
      error: (e) => this.erreurDepot.set(e?.error?.error ?? 'Dépôt impossible.'),
    });
  }
  chargerEncaissements(): void {
    this.api.encaissements({ mode: this.encMode, debut: this.encDebut, fin: this.encFin })
      .subscribe({ next: (e) => this.encaissements.set(e), error: () => this.encaissements.set(null) });
  }

  readonly etatFiltre = signal('');
  changerEtat(v: string): void { this.etatFiltre.set(v); this.rafraichir(); }

  choisirDossierTemps(id: string): void {
    this.dossierTempsId = id;
    if (this.auth.peut('factures.consulter')) this.chargerTempsNonFactures();
    else this.rafraichir();
  }

  rafraichir(): void {
    // Sans la consultation d'ensemble : les factures du seul dossier choisi, ni impayés ni encaissements ni registre.
    if (!this.auth.peut('factures.consulter')) {
      const choisi = (this.dossierId && this.dossierId !== '__autre__' ? this.dossierId : '') || this.dossierTempsId || this.filtreDossierId();
      if (choisi) this.api.factures('', { dossier_id: choisi }).subscribe({ next: (f) => this.factures.set(f), error: () => this.factures.set([]) });
      else this.factures.set([]);
      if (this.dossierTempsId) this.chargerTempsNonFactures();
      return;
    }
    const dossierId = this.filtreDossierId();
    this.api.factures('', { ...(dossierId ? { dossier_id: dossierId } : {}), ...(this.etatFiltre() ? { etat: this.etatFiltre() } : {}) }).subscribe({ next: (f) => this.factures.set(f), error: () => {} });
    this.api.facturesImpayees().subscribe({ next: (f) => this.impayees.set(f), error: () => {} });
    this.chargerEncaissements();
    // 🐛 Trouvé en vérifiant visuellement le cycle complet (09/10/2026) :
    // émettre une facture (ex. depuis "Facturer" sur le registre
    // abonnement) ne rafraîchissait que les factures/impayées — le statut
    // "à jour/en retard" du registre restait affiché tel qu'avant
    // l'émission jusqu'à un rechargement manuel de la page.
    this.api.clientsAbonnements().subscribe({ next: (a) => this.abonnements.set(a), error: () => {} });
    if (this.dossierTempsId) this.chargerTempsNonFactures();
  }

  chargerTempsNonFactures(): void {
    this.tempsSelectionnes.set(new Set());
    this.deboursSelectionnes.set(new Set());
    if (!this.dossierTempsId) { this.tempsNonFactures.set([]); this.deboursARefacturer.set([]); return; }
    this.api.tempsNonFactures(this.dossierTempsId).subscribe({
      next: (t) => this.tempsNonFactures.set(t),
      error: () => this.tempsNonFactures.set([]),
    });
    this.api.depensesARefacturer(this.dossierTempsId).subscribe({
      next: (d) => this.deboursARefacturer.set(d),
      error: () => this.deboursARefacturer.set([]),
    });
  }

  montantTemps(t: any): number {
    return Math.round((Number(t.duree_minutes) / 60) * Number(t.taux_horaire));
  }

  basculerTemps(id: string): void {
    const s = new Set(this.tempsSelectionnes());
    if (s.has(id)) s.delete(id); else s.add(id);
    this.tempsSelectionnes.set(s);
  }

  basculerDebours(id: string): void {
    const s = new Set(this.deboursSelectionnes());
    if (s.has(id)) s.delete(id); else s.add(id);
    this.deboursSelectionnes.set(s);
  }

  totalTempsSelectionnes(): number {
    return this.tempsNonFactures()
      .filter((t) => this.tempsSelectionnes().has(t.id))
      .reduce((somme, t) => somme + this.montantTemps(t), 0);
  }

  totalDeboursSelectionnes(): number {
    return this.deboursARefacturer()
      .filter((d) => this.deboursSelectionnes().has(d.id))
      .reduce((somme, d) => somme + Number(d.montant), 0);
  }

  // Valeurs saisies dans l'un ou l'autre formulaire d'émission (chacun a son propre état).
  private etatNouvelle() {
    return { compte: this.compteReglementId, mention: this.mention, date: this.dateEmission, numero: this.numeroOrigine,
      integral: this.acompteIntegral, montant: this.acompteMontant, acompte: this.acompte };
  }
  private etatTemps() {
    return { compte: this.compteReglementIdTemps, mention: this.mentionTemps, date: this.dateEmissionTemps, numero: this.numeroOrigineTemps,
      integral: this.acompteIntegralTemps, montant: this.acompteMontantTemps, acompte: this.acompteTemps };
  }
  // Injecte compte à créditer / mode de règlement / mention / paiement à l'émission dans un payload de création de facture.
  private ajouterInfosReglement(payload: any, e: { compte: string; mention: string; date: string; numero: string; integral: boolean; montant: number | null; acompte: any }): void {
    if (e.compte) { payload.compte_reglement_id = e.compte; payload.mode_reglement = 'virement'; }
    if (e.mention) payload.mention = e.mention;
    if (e.date) payload.date_emission = e.date;
    if (e.numero.trim()) payload.numero_origine = e.numero.trim();
    if (e.integral) {
      payload.acompte = { integral: true, ...this.reglementPourEnvoi(e.acompte) };
    } else if (e.montant && e.montant > 0) {
      payload.acompte = { montant: e.montant, ...this.reglementPourEnvoi(e.acompte) };
    }
  }
  private reinitialiserAcompte(): void { this.acompteMontant = null; this.acompteIntegral = false; this.acompte = this.modeleReglement(); this.dateEmission = ''; this.numeroOrigine = ''; }
  private reinitialiserAcompteTemps(): void { this.acompteMontantTemps = null; this.acompteIntegralTemps = false; this.acompteTemps = this.modeleReglement(); this.dateEmissionTemps = ''; this.numeroOrigineTemps = ''; }

  // Payeur (30/12/2026) : celui qui doit, quand ce n'est pas le client du dossier.
  readonly tauxConnus = signal<TauxChange[]>([]);
  dernierTaux(): { taux: number; date: string } | null {
    const t = this.tauxConnus().find((y) => y.devise_code === this.devise && !y.fixe);
    return t ? { taux: t.taux, date: (t.date || '').slice(0, 10).split('-').reverse().join('/') } : null;
  }
  affichagePaiement = 'compte_et_mobile';
  affichagePaiementTemps = 'compte_et_mobile';
  payeurNouvelle: PayeurChoisi = null;
  payeurTemps: PayeurChoisi = null;
  readonly clePayeur = signal(0);
  private ajouterPayeur(payload: any, p: PayeurChoisi): void {
    if (p?.client_id) payload.payeur_client_id = p.client_id;
    else if (p?.nouveau) payload.payeur_nouveau = p.nouveau;
  }
  // Correction du payeur d'une facture déjà émise.
  readonly payeurEditId = signal<string | null>(null);
  payeurEdit: PayeurChoisi = null;
  ouvrirCorrectionPayeur(f: any): void { this.erreur.set(''); this.payeurEdit = f.payeur_client_id ? { client_id: f.payeur_client_id } : null; this.clePayeur.update((k) => k + 1); this.payeurEditId.set(f.id); }
  enregistrerPayeur(f: any, retirer = false): void {
    this.erreur.set('');
    const p = retirer ? null : this.payeurEdit;
    const corps = p?.nouveau ? { payeur_nouveau: p.nouveau } : { payeur_client_id: p?.client_id ?? null };
    this.api.modifierFacture(f.id, corps).subscribe({
      next: () => { this.payeurEditId.set(null); this.message.set(`Payeur de la facture ${f.numero} mis à jour. Si elle a déjà été remise, renvoyez-la au nouveau payeur.`); this.rafraichir(); },
      error: (e) => this.erreur.set(e?.error?.error ?? 'Correction impossible.'),
    });
  }

  facturerTemps(): void {
    this.message.set(''); this.erreur.set('');
    const payload: any = { dossier_id: this.dossierTempsId, mode: this.modeTemps };
    if (this.tempsSelectionnes().size) payload.temps_ids = Array.from(this.tempsSelectionnes());
    if (this.deboursSelectionnes().size) payload.depense_ids = Array.from(this.deboursSelectionnes());
    this.ajouterInfosReglement(payload, this.etatTemps());
    this.ajouterPayeur(payload, this.payeurTemps);
    if (this.affichagePaiementTemps !== 'compte_et_mobile') payload.affichage_paiement = this.affichagePaiementTemps;
    this.creationFactureEnCours.set(true);
    this.api.creerFacture(payload).subscribe({
      next: (f) => { this.creationFactureEnCours.set(false); this.message.set(`Facture ${f.numero} émise (TTC ${f.montant_ttc} ${f.devise}).`); this.reinitialiserAcompteTemps(); this.payeurTemps = null; this.affichagePaiementTemps = 'compte_et_mobile'; this.clePayeur.update((k) => k + 1); this.rafraichir(); },
      error: (e) => { this.creationFactureEnCours.set(false); this.erreur.set(e?.error?.error ?? 'Émission impossible'); },
    });
  }

  // Menu "⋮" (19/09/2026).
  dev(code: string): string { return code === 'XOF' ? 'FCFA' : code; }
  titreOrigine(numero: string): string { return `Numéro d'origine (avant JURIA) : ${numero}`; }
  libelleMode(m: string): string {
    return ({ temps_passe: 'Temps passé', forfait: 'Forfait', success_fee: 'Success fee', abonnement: 'Abonnement', consultation: 'Consultation', autre: 'Autre' } as any)[m] ?? m;
  }
  libelleStatut(st: string): string {
    return ({ emise: 'Émise', partielle: 'Partielle', payee: 'Payée', annulee: 'Annulée', brouillon: 'Brouillon', impayee: 'Impayée' } as any)[st] ?? st;
  }
  // « En retard » : dérivé (échéance dépassée avec un reliquat), jamais stocké.
  enRetard(f: any): boolean {
    return (f.statut === 'emise' || f.statut === 'partielle') && !!f.date_echeance && new Date(f.date_echeance) < new Date(new Date().toDateString()) && f.reliquat > 0;
  }
  readonly afficherContreValeur = computed(() => this.factures().some((f) => !f.restreinte && f.devise !== 'XOF'));
  nbColonnes(): number { return this.afficherContreValeur() ? 12 : 11; }

  // Paiement du reste dû en une fois (avec le moyen choisi dans le panneau).
  encaisserTotalite(f: any): void {
    this.pMontant = Number(f.reliquat);
    this.enregistrerPaiement(f);
  }


  // Paiement partiel (ou solde) après l'émission — avec le reste à chaque fois.
  enregistrerPaiement(f: any): void {
    if (!this.pMontant || this.paiementEnCours()) return;
    this.erreur.set('');
    this.paiementEnCours.set(true);
    this.api.ajouterPaiement(f.id, { montant: this.pMontant, date_paiement: this.pDate || undefined, ...this.reglementPourEnvoi(this.pModele) }).subscribe({
      next: (r) => {
        this.paiementEnCours.set(false);
        this.pMontant = null; this.pDate = ''; this.pModele = this.modeleReglement(); this.chargerEspeces();
        this.message.set(r.reliquat > 0 ? `Paiement enregistré — reste ${Number(r.reliquat).toLocaleString('fr-FR')} ${f.devise}.` : 'Paiement enregistré — facture soldée.');
        this.api.paiementsFacture(f.id).subscribe({ next: (p) => this.paiements.set(p), error: () => {} });
        this.rafraichir();
      },
      error: (e) => { this.paiementEnCours.set(false); this.erreur.set(e?.error?.error ?? 'Paiement impossible'); },
    });
  }

  ouvrirPaiements(f: any): void {
    this.pMontant = f.reliquat > 0 ? Number(f.reliquat) : null; this.pDate = ''; this.pModele = this.modeleReglement();
    this.erreur.set('');
    this.paiements.set([]);
    this.paiementsOuvertsId.set(f.id);
    this.api.paiementsFacture(f.id).subscribe({ next: (p) => this.paiements.set(p), error: () => {} });
  }

  // Correction d'un paiement déjà enregistré (moyen : 29/10/2026 ; montant : 29/11/2026).
  readonly paiementEditId = signal<string | null>(null);
  pEdit: any = {};
  readonly pEditValide = signal(true);
  // Message de la correction d'un paiement : affiché sous le bouton « Enregistrer la correction » (et non en bas du panneau).
  readonly erreurCorrection = signal('');
  commencerEditionPaiement(p: any): void {
    this.erreur.set(''); this.erreurCorrection.set('');
    const frais = Number(p.frais_retenus) || 0;
    this.pEdit = { mode: p.mode, references: { ...(p.references_paiement ?? {}) }, compte_id: p.compte_id ?? '',
      montant: Number(p.montant_verse ?? p.montant), frais_retenus: frais || null, frais_a_charge: p.frais_a_charge ?? 'cabinet',
      date_paiement: String(p.date_paiement).slice(0, 10) };
    this.paiementEditId.set(p.id);
  }
  enregistrerEditionPaiement(f: any, p: any): void {
    this.erreur.set(''); this.erreurCorrection.set('');
    this.api.modifierPaiement(f.id, p.id, {
      montant: this.pEdit.montant, mode: this.pEdit.mode, references: this.pEdit.references, compte_id: this.pEdit.compte_id || null,
      frais_retenus: this.pEdit.frais_retenus || 0, frais_a_charge: this.pEdit.frais_a_charge,
      date_paiement: this.pEdit.date_paiement || undefined,
    }).subscribe({
      next: () => { this.paiementEditId.set(null); this.ouvrirPaiements(f); this.rafraichir(); },
      error: (e) => this.erreurCorrection.set(e?.error?.error ?? 'Correction impossible'),
    });
  }

  supprimerPaiement(f: any, p: any): void {
    if (!confirm(`Supprimer le paiement de ${Number(p.montant).toLocaleString('fr-FR')} ${p.devise} sur la facture ${f.numero} ?`)) return;
    this.erreur.set('');
    this.api.supprimerPaiement(f.id, p.id).subscribe({
      next: () => { this.ouvrirPaiements(f); this.rafraichir(); },
      error: (e) => this.erreur.set(e?.error?.error ?? 'Suppression impossible'),
    });
  }

  // Diffusion restreinte (lot C, 04/12/2026) : motif obligatoire pour restreindre ; action tracée au journal d'audit.
  basculerRestriction(f: any): void {
    let motif = '';
    if (!f.diffusion_restreinte) {
      motif = (window.prompt(`Restreindre la diffusion de la facture ${f.numero}. Motif (obligatoire) :`) ?? '').trim();
      if (!motif) return;
    } else if (!window.confirm(`Rendre de nouveau la facture ${f.numero} visible comme les autres ?`)) return;
    this.erreur.set('');
    this.api.restreindreFacture(f.id, !f.diffusion_restreinte, motif).subscribe({
      next: () => this.rafraichir(),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Action impossible.'),
    });
  }

  actionsPourFacture(f: any): ActionMenuItem[] {
    const items: ActionMenuItem[] = [
      { label: 'Aperçu', action: () => this.apercuPdf(f) },
      { label: 'Télécharger', action: () => this.ouvrirPdf(f) },
      { label: 'Version anglaise (traduction)…', action: () => this.ouvrirTraduction(f) },
    ];
    if (f.statut !== 'annulee' && (f.statut !== 'emise' || this.auth.peut('factures.paiement.ajouter'))) {
      items.push({ label: f.statut === 'emise' ? 'Encaisser un paiement' : (f.statut === 'partielle' ? `Paiements (reste ${Number(f.reliquat).toLocaleString('fr-FR')})` : 'Historique des paiements'), action: () => this.ouvrirPaiements(f) });
    }
    // 10/10/2026 — Modifier/Annuler/Supprimer restent désormais TOUJOURS
    // visibles (quand la permission factures.annuler est présente — le
    // masquage par permission, lui, reste un masquage pur), même quand la
    // facture ne s'y prête pas : grisées + expliquées via `title`, plutôt
    // que silencieusement absentes du menu. Avant ce correctif, l'absence
    // de bouton ne distinguait pas "pas le droit" de "facture déjà payée"
    // de "déjà annulée" — remonté comme confus par l'utilisateur.
    // Rétrocessions des avocats apporteurs (13/11/2026) : une facture d'incident postérieur à une procédure préalable s'exclut ici.
    if (f.statut !== 'annulee' && this.auth.peut('retrocessions.creer')) {
      items.push({ label: f.retro_exclue ? 'Réintégrer dans la rétrocession' : 'Exclure de la rétrocession', action: () => this.basculerExclusionRetro(f) });
    }
    if (this.auth.peut('factures.corriger_payeur') && f.statut !== 'annulee') {
      items.push({ label: 'Corriger le payeur', action: () => this.ouvrirCorrectionPayeur(f) });
    }
    if (this.auth.peut('factures.restreindre')) {
      items.push({ label: f.diffusion_restreinte ? 'Lever la diffusion restreinte' : 'Restreindre la diffusion', action: () => this.basculerRestriction(f) });
    }
    // 28/11/2026 — « Modifier » aussi pour qui ne peut corriger que la TVA (admin générale) ou le montant.
    if (this.peutModifierFacture()) {
      const libelle = this.auth.peut('factures.annuler') ? 'Modifier' : 'Corriger la TVA';
      if (f.statut === 'annulee') {
        items.push({ label: libelle, action: () => {}, disabled: true, title: 'Facture annulée — plus aucune modification possible.' });
      } else {
        items.push({ label: libelle, action: () => this.commencerEdition(f) });
      }
    }
    if (this.auth.peut('factures.annuler')) {

      if (f.statut === 'emise') {
        items.push({ label: 'Annuler', action: () => this.annuler(f), danger: true });
      } else if (f.statut === 'annulee') {
        items.push({ label: 'Annuler', action: () => {}, disabled: true, title: 'Déjà annulée.' });
      } else {
        items.push({
          label: 'Annuler', action: () => {}, disabled: true,
          title: 'Impossible : un ou plusieurs paiements sont déjà enregistrés sur cette facture. Retirez-les d’abord (menu « Paiements ») pour pouvoir l’annuler.',
        });
      }

      // La suppression définitive d'une facture n'existe pas dans JURIA, par
      // choix délibéré : la numérotation séquentielle (F-26-001, 002…) doit
      // rester continue pour la traçabilité fiscale — un trou dans la
      // numérotation est lui-même suspect pour un contrôle. "Annuler"
      // (ci-dessus) est la seule voie, et seulement avant tout paiement.
      items.push({
        label: 'Supprimer', action: () => {}, disabled: true,
        title: 'La suppression définitive n’existe pas dans JURIA (numérotation fiscale séquentielle, jamais trouée). Utilisez « Annuler » sur une facture non réglée.',
      });
    }
    return items;
  }

  basculerExclusionRetro(f: any): void {
    const exclure = !f.retro_exclue;
    let motif: string | undefined;
    if (exclure) {
      const saisi = prompt(`Exclure la facture ${f.numero} de la rétrocession ? Motif (ex. incident postérieur à une procédure préalable) :`);
      if (saisi === null) return;
      motif = saisi;
    }
    this.api.exclureFactureRetro(f.id, exclure, motif).subscribe({
      next: () => this.rafraichir(),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Opération impossible.'),
    });
  }

  annuler(f: any): void {
    if (!confirm(`Annuler la facture ${f.numero} ? Cette action est irréversible.`)) return;
    this.erreur.set('');
    this.api.annulerFacture(f.id).subscribe({
      next: () => this.rafraichir(),
      error: (e) => this.erreur.set(e?.error?.error ?? 'Annulation impossible'),
    });
  }

  // Pré-remplit l'objet de la nouvelle facture depuis celui du dossier
  // choisi — reste un champ libre ensuite (jamais recalculé après ce choix).
  // 02/11/2026 — sélecteur à recherche (app-dossier-picker) à la place de la
  // liste déroulante : celle-ci ne contenait que les 200 dossiers les plus
  // récemment modifiés (LIMIT 200 de GET /api/dossiers), un dossier plus
  // ancien devenait introuvable pour facturer.
  onDossierChoisi(d: Dossier | null): void {
    this.objet = d?.objet || '';
    // Procédure concernée (lot 3, 13/11/2026) : proposée seulement si le dossier choisi compte plusieurs procédures.
    this.procedureFacture = '';
    this.proceduresDossier.set([]);
    if (d?.id) this.api.dossier(d.id).subscribe({
      next: (x) => {
        this.proceduresDossier.set(x.instances ?? []);
        // Devise convenue du dossier (visible seulement avec le droit « Voir les honoraires ») : proposée, jamais imposée ;
        // pour le dollar et la livre, le dernier taux connu est repris (modifiable). Le montant, lui, n'est pas pré-rempli.
        const convenue = x.montant_convenu_devise as string | null;
        if (convenue && convenue !== 'XOF' && ['EUR', 'USD', 'GBP'].includes(convenue)) {
          this.devise = convenue;
          const t = this.tauxConnus().find((y) => y.devise_code === convenue && !y.fixe);
          this.tauxApplique = t ? t.taux : null;
        }
      },
      error: () => {},
    });
    if (!this.auth.peut('factures.consulter')) { this.dossierId = d?.id ?? ''; this.rafraichir(); }
  }
  readonly mentionProcedure = mentionProcedure;
  readonly mentionProcedureUtile = mentionProcedureUtile;
  readonly optionProcedure = optionProcedure;
  procedureFacture = '';
  readonly proceduresDossier = signal<any[]>([]);
  facturerSansDossier(): void { this.dossierId = '__autre__'; this.objet = ''; this.factureClientId = null; this.factureClientNom = null; this.choixAbonnementOuvert.set(false); }

  // 03/11/2026 — client choisi dans une facture sans dossier : s'il est sous
  // convention-cadre, le mode « Abonnement » est proposé et le montant convenu
  // repris (jamais imposé : tout reste modifiable). Évite de facturer par erreur
  // un forfait ou du temps passé à un client en abonnement.
  onClientFactureChoisi(id: string | null): void {
    this.factureClientId = id;
    const a = id ? this.abonnements().find((x) => x.client_id === id) : null;
    if (!a) return;
    this.mode = 'abonnement';
    if (!this.montantHt && a.montant_convenu_xof) this.montantHt = a.montant_convenu_xof;
  }
  clientSousAbonnement(): boolean {
    return !!this.factureClientId && this.abonnements().some((x) => x.client_id === this.factureClientId);
  }
  choisirAbonnement(clientId: string): void {
    const a = this.abonnements().find((x) => x.client_id === clientId);
    if (!a) return;
    this.preparerFacturationAbonnement(a, false);
    this.choixAbonnementOuvert.set(false);
  }
  choisirUnDossier(): void { this.dossierId = ''; this.objet = ''; this.factureClientId = null; this.factureClientNom = null; }

  // Raccourci depuis le registre "Clients sous convention" (07/10/2026,
  // bascule sur une facture CLIENT — pas dossier — le 09/10/2026 : une
  // seule facture couvre tous les dossiers du client, jamais un dossier
  // précis). Pré-remplit ce même formulaire (option "Autre", mode
  // abonnement, montant convenu s'il existe) plutôt que de dupliquer un
  // mécanisme d'émission — le registre reste un affichage dérivé,
  // l'émission reste le seul formulaire existant.
  preparerFacturationAbonnement(a: any, defiler = true): void {
    this.message.set('');
    this.erreur.set('');
    this.dossierId = '__autre__';
    this.factureClientId = a.client_id;
    this.factureClientNom = a.client;
    this.mode = 'abonnement';
    this.objet = '';
    this.montantHt = a.montant_convenu_xof ?? null;
    if (defiler) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  actionsPourAbonnement(a: any): ActionMenuItem[] {
    const items: ActionMenuItem[] = [];
    if (this.auth.peut('factures.creer')) {
      items.push({ label: 'Facturer', action: () => this.preparerFacturationAbonnement(a) });
    }
    if (this.auth.peut('clients.modifier')) {
      items.push({ label: 'Modifier', action: () => this.commencerEditionAbonnement(a) });
    }
    return items;
  }

  // Repère jour/mois sans année (10/10/2026) — même correctif que
  // client-detail.component.ts : l'ancien input type="date" reconstruisait
  // systématiquement l'année courante à chaque réouverture, donnant
  // l'illusion trompeuse qu'on pouvait choisir une année alors que le
  // serveur ne retient jamais que jour/mois (periodicite.js).
  readonly MOIS_NOMS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

  joursDisponibles(mois: number | string | null): number[] {
    const m = Number(mois) || null;
    const total = m ? new Date(2024, m, 0).getDate() : 31;
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  onMoisAncrageChange(): void {
    const max = this.joursDisponibles(this.editAbonnement.mois_ancrage).length;
    if (this.editAbonnement.jour_ancrage && Number(this.editAbonnement.jour_ancrage) > max) {
      this.editAbonnement.jour_ancrage = max;
    }
  }

  commencerEditionAbonnement(a: any): void {
    this.erreur.set('');
    this.editionAbonnementId.set(a.client_id);
    this.editAbonnement = {
      abonnement_periodicite: a.abonnement_periodicite || '',
      jour_ancrage: a.abonnement_jour_facturation ?? null,
      mois_ancrage: a.abonnement_mois_facturation ?? null,
      montant_convenu: a.montant_convenu_xof ?? null,
    };
  }

  annulerEditionAbonnement(): void {
    this.editionAbonnementId.set(null);
  }

  enregistrerEditionAbonnement(a: any): void {
    this.erreur.set('');
    const periodicite = this.editAbonnement.abonnement_periodicite || '';
    const jour = this.editAbonnement.jour_ancrage;
    if (!!periodicite !== !!jour) {
      this.erreur.set('Périodicité et jour de facturation doivent être renseignés ensemble.');
      return;
    }
    if (periodicite && periodicite !== 'mensuelle' && !this.editAbonnement.mois_ancrage) {
      this.erreur.set("Le mois d'ancrage est requis pour cette périodicité (au-delà de la mensuelle).");
      return;
    }
    let prochaineFacturation: string | null = null;
    if (periodicite) {
      const mois = periodicite === 'mensuelle' ? new Date().getMonth() + 1 : Number(this.editAbonnement.mois_ancrage);
      prochaineFacturation = `2024-${String(mois).padStart(2, '0')}-${String(jour).padStart(2, '0')}`;
    }
    this.api.majAbonnementClient(a.client_id, {
      abonnement_periodicite: periodicite || null,
      abonnement_prochaine_facturation: prochaineFacturation,
      montant_convenu: this.editAbonnement.montant_convenu,
    }).subscribe({
      next: () => {
        this.editionAbonnementId.set(null);
        this.api.clientsAbonnements().subscribe({ next: (ab) => this.abonnements.set(ab) });
      },
      error: (e) => this.erreur.set(e?.error?.error ?? "Modification impossible."),
    });
  }

  commencerEdition(f: any): void {
    this.erreur.set('');
    this.editionId.set(f.id);
    this.edit = {
      objet: f.objet || '',
      mode: f.mode || 'forfait',
      montant_ht: f.montant_ht,
      taux_tva: f.taux_tva,
      sans_tva: f.avec_tva === false,
      motif_exoneration: f.motif_exoneration || '',
      montant_frais: f.montant_frais,
      date_emission: f.date_emission ? String(f.date_emission).slice(0, 10) : '',
      numero_origine: f.numero_origine || '',
      date_echeance: f.date_echeance ? String(f.date_echeance).slice(0, 10) : '',
      compte_reglement_id: f.compte_reglement_id || '',
      mode_reglement: f.mode_reglement || '',
      affichage_paiement: f.affichage_paiement || 'compte_et_mobile',
      mention: f.mention || '',
    };
  }

  peutModifierFacture(): boolean {
    return this.auth.peut('factures.annuler') || this.auth.peut('factures.corriger_montant') || this.auth.peut('factures.corriger_tva');
  }

  annulerEdition(): void {
    this.editionId.set(null);
  }

  // 09/10/2026 — le montant (HT/TVA/frais) n'est envoyé QUE si la facture
  // est encore 'emise' (champs désactivés sinon côté formulaire) : sans
  // cette garde, renvoyer la valeur affichée mais inchangée aurait quand
  // même déclenché le verrou "financeTouchee" côté serveur pour une simple
  // correction de mention/échéance/compte sur une facture déjà réglée.
  enregistrerEdition(f: any): void {
    this.erreur.set('');
    // 28/11/2026 : chaque famille de champs n'est envoyée que si l'utilisateur a le droit correspondant (le serveur
    // refuse en 403 un champ non autorisé) ; HT, frais et TVA seulement s'ils ont changé (corrigibles même après paiement).
    const payload: any = {};
    if (this.auth.peut('factures.annuler')) {
      Object.assign(payload, {
        objet: this.edit.objet,
        mode: this.edit.mode || undefined,
        date_echeance: this.edit.date_echeance || null,
        mention: this.edit.mention,
        numero_origine: (this.edit.numero_origine || '').trim(),
      });
      if (this.edit.date_emission) payload.date_emission = this.edit.date_emission;
      // Moyen de règlement choisi explicitement (29/10/2026) ; à défaut, « virement » seulement si un compte est indiqué
      // et qu'aucun moyen n'était encore enregistré (comportement historique).
      if (this.edit.mode_reglement) payload.mode_reglement = this.edit.mode_reglement;
      if (this.edit.affichage_paiement && this.edit.affichage_paiement !== (f.affichage_paiement || 'compte_et_mobile')) payload.affichage_paiement = this.edit.affichage_paiement;
      if (this.edit.compte_reglement_id) {
        payload.compte_reglement_id = this.edit.compte_reglement_id;
        if (!payload.mode_reglement && !f.mode_reglement) payload.mode_reglement = 'virement';
      }
    }
    const change = (v: any, actuel: any) => v !== null && v !== undefined && v !== '' && Number(v) !== Number(actuel);
    if (this.auth.peut('factures.corriger_montant')) {
      if (change(this.edit.montant_ht, f.montant_ht)) payload.montant_ht = Number(this.edit.montant_ht);
      if (change(this.edit.montant_frais, f.montant_frais)) payload.montant_frais = Number(this.edit.montant_frais);
    }
    // 28/11/2026 — « TVA non applicable » (case) : avec_tva = false, taux forcé à 0 côté serveur, motif facultatif.
    if (this.auth.peut('factures.corriger_tva')) {
      const etaitSansTva = f.avec_tva === false;
      if (this.edit.sans_tva) {
        if (!etaitSansTva) payload.avec_tva = false;
        if ((this.edit.motif_exoneration || '').trim() !== (f.motif_exoneration || '')) payload.motif_exoneration = (this.edit.motif_exoneration || '').trim();
      } else {
        const taux = this.edit.taux_tva;
        if (taux === null || taux === undefined || taux === '') {
          this.erreur.set('Indiquez le taux de TVA (ex. 18) ou cochez « TVA non applicable ».');
          return;
        }
        if (etaitSansTva) { payload.avec_tva = true; payload.taux_tva = Number(taux); }
        else if (change(taux, f.taux_tva)) payload.taux_tva = Number(taux);
      }
    }
    if (!Object.keys(payload).length) { this.editionId.set(null); return; }
    this.api.modifierFacture(f.id, payload).subscribe({
      next: () => { this.editionId.set(null); this.rafraichir(); },
      error: (e) => this.erreur.set(e?.error?.error ?? 'Modification impossible (facture annulée ?)'),
    });
  }

  // Support « papier numérique » (25/08/2026) — même patron que l'aperçu de
  // fichier du 21/08 : réutilise le même téléchargement authentifié pour
  // l'aperçu et le téléchargement direct.
  apercuPdf(f: any): void {
    this.preview.ouvrir(`${f.numero}.pdf`, this.api.telechargerFacturePdf(f.id));
  }

  ouvrirPdf(f: any): void {
    this.api.telechargerFacturePdf(f.id).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      },
      error: () => this.erreur.set('Téléchargement du PDF impossible'),
    });
  }

  creer(): void {
    this.message.set(''); this.erreur.set('');
    const payload: any = {
      mode: this.mode,
      montant_ht: this.montantHt,
      devise: this.devise,
    };
    if (this.dossierId === '__autre__') payload.client_id = this.factureClientId;
    else payload.dossier_id = this.dossierId;
    if (this.procedureFacture && this.dossierId !== '__autre__') payload.instance_id = this.procedureFacture;
    if (this.objet) payload.objet = this.objet;
    if (this.sansTva) {
      payload.avec_tva = false;
      if (this.motifExoneration.trim()) payload.motif_exoneration = this.motifExoneration.trim();
    } else if (this.tva !== null) payload.taux_tva = this.tva;
    if ((this.devise === 'USD' || this.devise === 'GBP') && this.tauxApplique) payload.taux_applique = this.tauxApplique;
    this.ajouterInfosReglement(payload, this.etatNouvelle());
    this.ajouterPayeur(payload, this.payeurNouvelle);
    if (this.affichagePaiement !== 'compte_et_mobile') payload.affichage_paiement = this.affichagePaiement;
    this.creationFactureEnCours.set(true);
    this.api.creerFacture(payload).subscribe({
      next: (f) => {
        this.creationFactureEnCours.set(false);
        this.message.set(`Facture ${f.numero} émise (TTC ${f.montant_ttc} ${f.devise})${f.acompte ? ' — acompte de ' + f.acompte + ' enregistré, statut : ' + f.statut : ''}.`);
        this.montantHt = null; this.tauxApplique = null; this.objet = ''; this.factureClientId = null; this.factureClientNom = null; this.reinitialiserAcompte();
        this.procedureFacture = '';
        this.sansTva = false; this.motifExoneration = '';
        this.payeurNouvelle = null; this.affichagePaiement = 'compte_et_mobile'; this.clePayeur.update((k) => k + 1);
        this.rafraichir();
      },
      error: (e) => { this.creationFactureEnCours.set(false); this.erreur.set(e?.error?.error ?? 'Émission impossible'); },
    });
  }

  // Ouvre le panneau « Paiements » de la facture (montant, moyen, date, référence)
  // au lieu d'un paiement intégral en virement imposé (16/10/2026).
  encaisser(f: any): void {
    const complete = this.factures().find((x) => x.id === f.id);
    if (!complete) { this.erreur.set('Facture introuvable dans la liste affichée — retirez les filtres.'); return; }
    this.ouvrirPaiements(complete);
    // le défilement vers le panneau des paiements est assuré par core/defilement-auto.ts (tr.edition)
  }
}
