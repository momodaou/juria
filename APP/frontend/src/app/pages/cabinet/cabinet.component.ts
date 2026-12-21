import { Component, inject, signal, OnInit } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../core/api.service';
import { optionsMois } from '../../core/mois';
import { AuthService } from '../../core/auth.service';
import { MenuActionsComponent, ActionMenuItem } from '../../core/menu-actions.component';
import { libelleRole } from '../../core/roles';
import { Router } from '@angular/router';

@Component({
  selector: 'app-cabinet',
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, MenuActionsComponent],
  template: `
    <header class="page-head">
      <div>
        <h1>Administratif &amp; RH</h1>
        <p>{{ auth.limite ? 'Mes congés et mon pointage.' : 'Équipe, charge de travail, congés, pointage, échéances RH, obligations administratives.' }}</p>
      </div>
    </header>

    @if (echeances().length) {
      <section class="panel alerte">
        <h3>⚠ Échéances RH à venir</h3>
        <table>
          <tr><th>Membre</th><th>Type</th><th>Échéance</th><th>Jours</th></tr>
          @for (e of echeances(); track e.utilisateur_id + e.type_echeance) {
            <tr>
              <td>{{ e.prenom }} {{ e.nom }}</td>
              <td>{{ libelleEcheance(e.type_echeance) }}</td>
              <td>{{ e.echeance | date:'dd/MM/yyyy' }}</td>
              <td><span class="tag" [class.haute]="e.jours_restants <= 7">{{ e.jours_restants < 0 ? 'dépassé' : 'J-' + e.jours_restants }}</span></td>
            </tr>
          }
        </table>
      </section>
    }

    @if (auth.peut('cabinet.consulter')) {
      <section class="panel">
        <h3>Équipe</h3>
        <table>
          <!-- 10/10/2026 — "Tâches en cours"/"Diligences en cours" (Bloc C
               du diagnostic instruction avocat -> collaborateur) : la
               charge de travail n'agrégeait jusqu'ici que dossiers actifs
               et heures saisies, jamais le Plan d'action ni le Rôle
               d'audience. -->
          <tr><th>Membre</th><th>Rôle</th><th>Dossiers actifs</th><th>Tâches en cours</th><th>Diligences en cours</th><th>Heures ce mois</th></tr>
          @for (m of equipe(); track m.id) {
            <tr>
              <td>{{ m.prenom }} {{ m.nom }}</td>
              <td>{{ libelleRole(m.role) }}</td>
              <td>{{ m.dossiers_actifs }}</td>
              <td>{{ m.taches_en_cours }}</td>
              <td>{{ m.diligences_en_cours }}</td>
              <td>{{ m.heures_mois | number }} h</td>
            </tr>
          }
        </table>
      </section>
    }

    <section class="panel">
      <h3>{{ estSoiMemeVue() ? 'Mon pointage' : 'Pointage — ' + nomMembre(pointageMembreId()) }}
        — {{ presences()?.total_heures ?? 0 }} h ({{ presences()?.jours_pointes ?? 0 }} jour(s) pointé(s))</h3>
      <div class="upload">
        @if (auth.peut('cabinet.consulter')) {
          <select class="sel" [ngModel]="pointageMembreId()" (ngModelChange)="changerMembrePointage($event)" name="pointMembre" title="Voir le pointage de…">
            <option value="">Moi-même</option>
            @for (m of membres(); track m.id) { <option [value]="m.id">{{ m.prenom }} {{ m.nom }}</option> }
          </select>
        }
        <select class="sel" [ngModel]="periodeType()" (ngModelChange)="changerPeriodeType($event)" name="periodeType" title="Période">
          <option value="mois">Par mois</option>
          <option value="semaine">Par semaine</option>
        </select>
        @if (periodeType() === 'mois') {
          <select class="sel" [ngModel]="periodeMois" (ngModelChange)="changerPeriodeMois($event)" name="periodeMoisSel">
            @for (m of optionsMois(periodeMois); track m.code) { <option [value]="m.code">{{ m.libelle }}</option> }
          </select>
        } @else {
          <input class="sel" type="week" [ngModel]="periodeSemaine" (ngModelChange)="changerPeriodeSemaine($event)" name="periodeSemaineSel" />
        }
      </div>
      @if (presences()?.debut) {
        <p class="muted">Période affichée : du {{ presences().debut | date:'dd/MM/yyyy' }} au {{ presences().fin | date:'dd/MM/yyyy' }}.</p>
      }
      @if (!estSoiMemeVue()) {
        <p class="muted">Lecture seule — seul le titulaire peut pointer ou corriger son propre pointage.</p>
      } @else if (auth.peut('cabinet.presence.pointer')) {
        <div class="upload">
          <input class="sel" type="date" [(ngModel)]="pointageDate" name="pdate" [max]="aujourdhui" title="Jour pointé" />
          <input class="sel" type="time" [(ngModel)]="pointageArrivee" name="arr" placeholder="Arrivée" />
          <input class="sel" type="time" [(ngModel)]="pointageDepart" name="dep" placeholder="Départ" />
          <button class="btn sm" (click)="enregistrerPointage()">{{ pointageCorrection ? 'Enregistrer la correction' : 'Enregistrer' }}</button>
          @if (pointageCorrection) { <button class="lien" (click)="reinitialiserPointage()">Annuler</button> }
        </div>
        @if (pointageCorrection) { <p class="muted">Correction du {{ pointageDate | date:'dd/MM/yyyy' }} : les heures saisies remplacent celles du jour.</p> }
        @if (erreurPointage()) { <p class="err">{{ erreurPointage() }}</p> }
      }
      @if (presences()?.jours?.length) {
        <table>
          <tr><th>Date</th><th>Arrivée</th><th>Départ</th><th>Heures</th><th></th></tr>
          @for (j of presences().jours; track j.date_jour) {
            <tr>
              <td>{{ j.date_jour | date:'dd/MM/yyyy' }}</td><td>{{ heure(j.heure_arrivee) }}</td><td>{{ heure(j.heure_depart) }}</td><td>{{ j.heures || '—' }}</td>
              <td><app-menu-actions [actions]="actionsPourPointage(j)" /></td>
            </tr>
          }
        </table>
      } @else { <p class="muted">Aucun pointage sur cette période.</p> }
    </section>

    <section class="panel">
      <h3>Congés</h3>
      @if (monSolde(); as m) {
        @if (m.regle) {
          <p class="solde">Mon solde de congés {{ m.annee }} : <b [class.neg-txt]="m.disponible < 0">{{ m.disponible }} jour{{ pluriel(m.disponible) }} disponible{{ pluriel(m.disponible) }}</b>
            <span class="muted">(report {{ m.report }} + droit {{ m.acquis - m.report }} − approuvés {{ m.approuves }}@if (m.en_attente) { ; {{ m.en_attente }} en attente de décision })</span></p>
        } @else { <p class="muted">Votre compteur de congés n'est pas encore réglé.</p> }
      }
      @if (auth.peut('cabinet.conge.demander')) {
        <div class="upload">
          @if (auth.peut('cabinet.conge.saisir_pour_autrui')) {
            <select class="sel" [(ngModel)]="nouveauConge.utilisateur_id" name="congePour" title="Congé demandé pour…" (ngModelChange)="doublonsConge.set([])">
              <option [ngValue]="undefined">Pour moi-même</option>
              @for (m of membresPourConge(); track m.id) { <option [ngValue]="m.id">Pour {{ m.prenom }} {{ m.nom }}</option> }
            </select>
          }
          <select class="sel" [(ngModel)]="nouveauConge.type" name="typeConge">
            <option value="annuel">Annuel</option><option value="maladie">Maladie</option>
            <option value="maternite">Maternité</option><option value="paternite">Paternité</option>
            <option value="sans_solde">Sans solde</option><option value="autre">Autre</option>
          </select>
          <input class="sel" type="date" [(ngModel)]="nouveauConge.date_debut" name="debut" title="Premier jour de congé" />
          <input class="sel" type="date" [(ngModel)]="nouveauConge.date_reprise" name="reprise" title="Reprise du travail : premier jour travaillé après le congé" [min]="lendemain(nouveauConge.date_debut)" />
          <button class="btn sm" (click)="demander()" [disabled]="joursSaisis() < 1 || ajoutCongeEnCours()">{{ ajoutCongeEnCours() ? 'Envoi…' : 'Demander' }}</button>
        </div>
        @if (joursSaisis() > 0) {
          <p class="muted">Durée : <b>{{ joursSaisis() }} jour{{ joursSaisis() > 1 ? 's' : '' }} calendaire{{ joursSaisis() > 1 ? 's' : '' }}</b>, du jour du départ à la veille de la reprise, week-ends et jours fériés compris.</p>
          @if (apresDemande(); as a) {
            <p [class.muted]="a.reste >= 0" [class.err]="a.reste < 0">Solde après cette demande (demandes en attente comprises) : <b>{{ a.reste }} jour{{ pluriel(a.reste) }}</b>.@if (a.reste < 0) { La demande dépasse le solde ; elle reste possible et sera à apprécier par la personne qui décide. }</p>
          }
        } @else if (nouveauConge.date_debut && nouveauConge.date_reprise) {
          <p class="err">La date de reprise doit être après la date de départ.</p>
        }
        @if (doublonsConge().length) {
          <div class="doublon">
            <b>⚠ Une demande refusée ou annulée existe déjà pour ces dates :</b>
            @for (d of doublonsConge(); track d.id) { <p>{{ libelleTypeConge(d.type) }} — {{ d.date_debut | date:'dd/MM/yyyy' }}, reprise le {{ reprise(d) | date:'dd/MM/yyyy' }} ({{ libelleStatutConge(d.statut) }})</p> }
            <div class="btns">
              <button class="btn ghost" (click)="doublonsConge.set([])">Annuler, je vérifie</button>
              <button class="btn" (click)="demanderQuandMeme()" [disabled]="ajoutCongeEnCours()">Demander quand même</button>
            </div>
          </div>
        }
      }
      @if (voitLesCompteurs()) {
        <details class="compteurs">
          <summary>Compteurs de congés du personnel ({{ soldes().length }})</summary>
          <p class="muted">Seuls les congés annuels sont décomptés, à partir de la date indiquée pour chaque personne.</p>
          <table>
            <tr><th>Membre</th><th>Report</th><th>Droit annuel</th><th>Approuvés</th><th>En attente</th><th>Disponible</th><th>Compté depuis</th>@if (peutReglerCompteurs()) { <th></th> }</tr>
            @for (s of soldes(); track s.utilisateur_id) {
              <tr>
                <td>{{ s.membre }}@if (s.note) { <br /><small class="muted">{{ s.note }}</small> }</td>
                @if (s.regle) {
                  <td>{{ s.report }}</td><td>{{ s.droit }}</td><td>{{ s.approuves }}</td><td>{{ s.en_attente }}</td>
                  <td [class.neg]="s.disponible < 0"><b>{{ s.disponible }}</b> <small class="muted">({{ s.annee }})</small></td><td>{{ s.compter_depuis | date:'dd/MM/yyyy' }}</td>
                } @else { <td colspan="6" class="muted">Non réglé</td> }
                @if (peutReglerCompteurs()) { <td><button class="btn ghost sm" (click)="ouvrirReglage(s)">Régler</button></td> }
              </tr>
              @if (reglage()?.utilisateur_id === s.utilisateur_id) {
                <tr><td colspan="8">
                  <div class="upload reglage">
                    <label>Report (jours)<input class="in" type="number" min="0" step="0.5" name="report" [(ngModel)]="formReglage.report_jours" /></label>
                    <label>Droit annuel (jours)<input class="in" type="number" min="0" step="0.5" name="droit" [(ngModel)]="formReglage.droit_annuel" /></label>
                    <label>Compter les départs à partir du<input class="in" type="date" name="depuis" [(ngModel)]="formReglage.compter_depuis" /></label>
                    <label>Remarque<input class="in" name="noteCompteur" maxlength="300" [(ngModel)]="formReglage.note" /></label>
                    <button class="btn sm" (click)="enregistrerReglage()">Enregistrer</button>
                    <button class="btn ghost sm" (click)="reglage.set(null)">Annuler</button>
                  </div>
                  <p class="muted">Report : jours restant des années précédentes. Le droit annuel s'ajoute pour chaque année à partir de celle de la date indiquée.</p>
                  @if (erreurReglage()) { <p class="err">{{ erreurReglage() }}</p> }
                </td></tr>
              }
            }
          </table>
        </details>
      }
      @if (conges().length) {
        <table>
          <tr><th>Membre</th><th>Type</th><th>Départ</th><th>Reprise</th><th>Jours</th><th>Statut</th><th></th></tr>
          @for (c of conges(); track c.id) {
            <tr>
              <td>{{ c.membre }}@if (c.saisi_par_nom) { <br /><small class="muted">saisi par {{ c.saisi_par_nom }}</small> }</td><td>{{ libelleTypeConge(c.type) }}</td>
              <td>{{ c.date_debut | date:'dd/MM/yyyy' }}</td><td>{{ reprise(c) | date:'dd/MM/yyyy' }}</td><td>{{ c.nb_jours }}</td>
              <td><span class="tag" [class.ok]="c.statut==='approuve'" [class.haute]="c.statut==='refuse'">{{ libelleStatutConge(c.statut) }}</span></td>
              <td><app-menu-actions [actions]="actionsPourConge(c)" /></td>
            </tr>
          }
        </table>
      } @else { <p class="muted">Aucune demande.</p> }
      @if (maDemandeADecider()) { <p class="muted">Votre propre demande doit être décidée par un autre associé.</p> }
      @if (infoConge()) { <p class="ok-msg">{{ infoConge() }}</p> }
      @if (erreurConge()) { <p class="err">{{ erreurConge() }}</p> }
    </section>

    @if (auth.peut('echeances_admin.consulter')) {
      <section class="panel">
        <h3>Obligations administratives du cabinet</h3>
        <p class="muted" style="margin-bottom:12px">Échéances fiscales, sociales et ordinales récurrentes (TVA, INPS, ITS, IS, patente, Ordre, assurance…), sans rattachement à un dossier ni un client — distinct des « Échéances RH » ci-dessus, qui concernent chaque membre individuellement.</p>
        @if (auth.peut('echeances_admin.gerer')) {
          <div class="upload">
            @if (eaEnEditionId()) { <span class="tag">Modification en cours</span> }
            <select class="sel" [(ngModel)]="eaCategorie" name="eac">
              @for (c of categoriesEcheanceAdmin(); track c.code) { <option [value]="c.code">{{ c.libelle }}</option> }
            </select>
            <input class="sel" [(ngModel)]="eaLibelle" name="eal" placeholder="Libellé (ex. Renouvellement assurance RC pro)" style="flex:1;min-width:200px" />
            <select class="sel" [(ngModel)]="eaPeriodicite" name="eap">
              @for (p of periodicitesEcheanceAdmin(); track p.code) { <option [value]="p.code">{{ p.libelle }}</option> }
            </select>
            <input class="sel" type="date" [(ngModel)]="eaDate" name="ead" />
            @if (eaEnEditionId()) {
              <button class="btn sm" (click)="enregistrerModificationEcheanceAdmin()" [disabled]="!eaLibelle || !eaDate">Enregistrer</button>
              <button class="lien" (click)="annulerEditionEcheanceAdmin()">Annuler</button>
            } @else {
              <button class="btn sm" (click)="ajouterEcheanceAdmin()" [disabled]="!eaLibelle || !eaDate || ajoutEcheanceAdminEnCours()">{{ ajoutEcheanceAdminEnCours() ? 'Ajout…' : 'Ajouter' }}</button>
            }
          </div>
          @if (doublonsEcheanceAdmin().length) {
            <div class="doublon">
              <b>⚠ Une échéance très proche existe déjà :</b>
              @for (d of doublonsEcheanceAdmin(); track d.id) { <p>{{ d.libelle }} — {{ d.categorie }} — prochaine le {{ d.prochaine_date | date:'dd/MM/yyyy' }}</p> }
              <div class="btns">
                <button class="btn ghost" (click)="doublonsEcheanceAdmin.set([])">Annuler, je vérifie</button>
                <button class="btn" (click)="ajouterEcheanceAdminQuandMeme()" [disabled]="ajoutEcheanceAdminEnCours()">Ajouter quand même</button>
              </div>
            </div>
          }
          @if (erreurEcheanceAdmin()) { <p class="err">{{ erreurEcheanceAdmin() }}</p> }
        }
        @if (echeancesAdmin().length) {
          <table>
            <tr><th>Échéance</th><th>Catégorie</th><th>Libellé</th><th>Périodicité</th><th>Payé</th><th>Alerte</th><th></th></tr>
            @for (e of echeancesAdmin(); track e.id) {
              <tr>
                <td>{{ e.prochaine_date | date:'dd/MM/yyyy' }}</td>
                <td>{{ libelleCategorieEcheanceAdmin(e.categorie) }}</td>
                <td>{{ e.libelle }}</td>
                <td>{{ libellePeriodiciteEcheanceAdmin(e.periodicite) }}</td>
                <td>@if (e.depense_montant) { {{ e.depense_montant | number }} FCFA } @else { — }</td>
                <td><span class="tag" [class.haute]="e.jours_restants <= 7">{{ e.jours_restants < 0 ? 'dépassé' : 'J-' + e.jours_restants }}</span></td>
                <td><app-menu-actions [actions]="actionsPourEcheanceAdmin(e)" /></td>
              </tr>
            }
          </table>
        } @else { <p class="muted">Aucune échéance administrative enregistrée.</p> }
      </section>
    }

    @if (auth.peut('stock.chemises.consulter')) {
      <section class="panel">
        <h3>Stock de chemises à rabat</h3>
        <p class="muted" style="margin-bottom:12px">Une chemise sort du stock à chaque création de dossier (couleur déduite de la matière). Le gris (Conseil et divers) n'a pas de chemise physique.</p>
        @if (!chemisesInitialise()) {
          @if (auth.peut('stock.chemises.gerer')) {
            <p>Le stock n'est pas encore initialisé. Saisissez le comptage physique actuel de chaque couleur :</p>
            <div class="upload">
              @for (c of couleursChemises; track c) {
                <label class="chem-champ"><span class="pastille" [style.background]="hexChemise(c)"></span>{{ libelleChemise(c) }}
                  <input class="sel" type="number" min="0" [(ngModel)]="initChemises[c]" [name]="'init' + c" style="width:90px" /></label>
              }
              <button class="btn sm" (click)="initialiserChemises()">Initialiser le stock</button>
            </div>
          } @else { <p class="muted">Le stock n'est pas encore initialisé.</p> }
        } @else {
          <table>
            <tr><th>Couleur</th><th>En stock</th><th>Seuil d'alerte</th><th></th></tr>
            @for (l of chemisesStock(); track l.couleur) {
              <tr>
                <td><span class="pastille" [style.background]="hexChemise(l.couleur)"></span>{{ libelleChemise(l.couleur) }}</td>
                <td><b>{{ l.quantite }}</b> @if (l.bas) { <span class="tag haute">stock bas</span> }</td>
                <td>{{ l.seuil }}</td>
                <td>@if (auth.peut('stock.chemises.gerer')) { <app-menu-actions [actions]="actionsPourChemise(l)" /> }</td>
              </tr>
            }
          </table>
          @if (chemisesMouvementForm(); as f) {
            <div class="upload" style="margin-top:12px" data-defiler>
              <b>{{ f.type === 'entree' ? 'Entrée' : f.type === 'ajustement' ? 'Ajustement' : 'Seuil' }} — {{ libelleChemise(f.couleur) }}</b>
              <input class="sel" type="number" [(ngModel)]="chemisesValeur" name="chv" style="width:110px"
                     [placeholder]="f.type === 'ajustement' ? '+/− quantité' : f.type === 'seuil' ? 'Seuil' : 'Quantité'" />
              @if (f.type !== 'seuil') {
                <input class="sel" [(ngModel)]="chemisesMotif" name="chm" [placeholder]="f.type === 'ajustement' ? 'Motif (obligatoire)' : 'Motif (ex. achat)'" style="flex:1;min-width:180px" />
              }
              <button class="btn sm" (click)="validerMouvementChemise()" [disabled]="chemisesValeur === null || chemisesValeur === ''">Valider</button>
              <button class="lien" (click)="chemisesMouvementForm.set(null)">Annuler</button>
            </div>
          }
          @if (auth.peut('stock.chemises.gerer')) {
            <div style="margin-top:14px">
              <button class="lien" (click)="ouvrirRegularisation()">Régulariser les dossiers déjà créés</button>
              <button class="lien" (click)="afficherMouvementsChemises.set(!afficherMouvementsChemises()); chargerMouvementsChemises()">{{ afficherMouvementsChemises() ? 'Masquer le journal' : 'Voir le journal des mouvements' }}</button>
            </div>
          }
          @if (regularisation(); as r) {
            <div class="doublon" style="margin-top:12px" data-defiler>
              <b>Dossiers existants dont la chemise n'est pas encore décomptée</b>
              <table>
                <tr><th>Couleur</th><th>Stock actuel</th><th>Dossiers</th><th>Stock après</th></tr>
                @for (l of r.resume; track l.couleur) {
                  <tr><td><span class="pastille" [style.background]="hexChemise(l.couleur)"></span>{{ libelleChemise(l.couleur) }}</td>
                    <td>{{ l.stock_actuel }}</td><td>{{ compteRegularisation(l.couleur) }}</td>
                    <td [class.neg]="l.stock_actuel - compteRegularisation(l.couleur) < 0">{{ l.stock_actuel - compteRegularisation(l.couleur) }}</td></tr>
                }
              </table>
              <p class="muted">Décochez les dossiers qui n'auront pas de chemise (dossiers de test, clos, annulés…).</p>
              <div class="liste-reg">
                @for (d of r.dossiers; track d.id) {
                  <label class="ligne-reg"><input type="checkbox" [checked]="!chemisesExclus().has(d.id)" (change)="basculerExclusion(d.id)" />
                    <span class="pastille" [style.background]="hexChemise(d.couleur)"></span>{{ d.numero }} — {{ d.intitule }} <span class="muted">({{ d.statut }})</span></label>
                } @empty { <p class="muted">Aucun dossier à régulariser.</p> }
              </div>
              <div class="btns">
                <button class="lien" (click)="regularisation.set(null)">Fermer</button>
                <button class="btn sm" (click)="appliquerRegularisation()" [disabled]="regularisationEnCours()">Appliquer la régularisation</button>
              </div>
            </div>
          }
          @if (afficherMouvementsChemises()) {
            <table style="margin-top:12px">
              <tr><th>Date</th><th>Couleur</th><th>Mouvement</th><th>Motif</th><th>Dossier</th><th>Par</th></tr>
              @for (m of mouvementsChemises(); track m.id) {
                <tr><td>{{ m.cree_le | date:'dd/MM/yyyy HH:mm' }}</td><td>{{ libelleChemise(m.couleur) }}</td>
                  <td>{{ m.quantite > 0 ? '+' : '' }}{{ m.quantite }}</td><td>{{ m.motif || '—' }}</td><td>{{ m.dossier_numero || '—' }}</td><td>{{ m.auteur || '—' }}</td></tr>
              } @empty { <tr><td colspan="6" class="muted">Aucun mouvement.</td></tr> }
            </table>
          }
        }
        @if (erreurChemises()) { <p class="err">{{ erreurChemises() }}</p> }
      </section>
    }

    @if (!auth.limite) {
    <section class="panel">
      <h3>Bulletins de paie (option légère — archivage indicatif)
        — {{ bulletinMembreId() ? nomMembre(bulletinMembreId()) : 'les miens' }}</h3>
      @if (auth.peut('cabinet.bulletins.consulter')) {
        <div class="upload">
          <select class="sel" [ngModel]="bulletinMembreId()" (ngModelChange)="changerMembreBulletin($event)" name="bulVoir" title="Voir les bulletins de…">
            <option value="">Moi-même</option>
            @for (m of membres(); track m.id) { <option [value]="m.id">{{ m.prenom }} {{ m.nom }}</option> }
          </select>
        </div>
      }
      @if (bulletins().length) {
        <table>
          <tr><th>Mois</th><th>Brut</th><th>Net</th><th>Primes</th><th>Versé le</th></tr>
          @for (b of bulletins(); track b.id) {
            <tr>
              <td>{{ b.mois | date:'MM/yyyy' }}</td>
              <td>@if (b.salaire_brut) { {{ b.salaire_brut | number }} FCFA } @else { — }</td>
              <td>@if (b.salaire_net) { {{ b.salaire_net | number }} FCFA } @else { — }</td>
              <td>@if (b.primes) { {{ b.primes | number }} FCFA } @else { — }</td>
              <td>{{ b.verse_le ? (b.verse_le | date:'dd/MM/yyyy') : '—' }}</td>
            </tr>
          }
        </table>
      } @else { <p class="muted">Aucun bulletin archivé.</p> }

      @if (auth.peut('cabinet.bulletin.generer')) {
        <h4 style="margin:18px 0 10px">Archiver un bulletin</h4>
        <div class="upload">
          <select class="sel" [(ngModel)]="nouveauBulletin.utilisateur_id" name="bulUser">
            <option value="">Membre…</option>
            @for (m of membres(); track m.id) { <option [value]="m.id">{{ m.prenom }} {{ m.nom }}</option> }
          </select>
          <input class="sel" type="date" [(ngModel)]="nouveauBulletin.mois" name="bulMois" />
          <input class="sel" type="number" [(ngModel)]="nouveauBulletin.salaire_brut" name="bulBrut" placeholder="Brut" />
          <input class="sel" type="number" [(ngModel)]="nouveauBulletin.salaire_net" name="bulNet" placeholder="Net" />
          <button class="btn sm" (click)="archiverBulletin()" [disabled]="!nouveauBulletin.utilisateur_id || ajoutBulletinEnCours()">{{ ajoutBulletinEnCours() ? 'Archivage…' : 'Archiver' }}</button>
        </div>
        @if (erreurBulletin()) { <p class="err">{{ erreurBulletin() }}</p> }
      }
    </section>
    }
  `,
  styles: [`
    .ok-msg{color:var(--green);font-size:var(--fs-base);margin:8px 0 0}
    /* 26/09/2026 — audit doublons, même style que clients.component.ts. */
    .doublon{background:#fffaf0;border:1px solid #f0dcae;border-radius:10px;padding:14px 16px;margin-bottom:14px}
    .doublon p{margin:4px 0;font-size:var(--fs-base)}
    .doublon .btns{display:flex;gap:8px;margin-top:10px}
    .upload{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
    .tag.ok{background:#e3f5ec;color:#157a4f}
    .tag.haute{background:#fbe6e5;color:#b13a36}
    .panel.alerte{border-left:4px solid var(--amber)}
    .pastille{display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:8px;vertical-align:middle}
    .chem-champ{display:flex;align-items:center;gap:6px;font-size:var(--fs-base)}
    .liste-reg{max-height:240px;overflow-y:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px;margin:8px 0}
    .ligne-reg{display:flex;align-items:center;gap:6px;padding:3px 0;font-size:var(--fs-sm)}
    td.neg{color:#b13a36;font-weight:700}
    .neg-txt{color:#b13a36}
    .solde{font-size:var(--fs-base);margin:0 0 10px}
    .compteurs{margin:0 0 14px}
    .compteurs summary{cursor:pointer;font-weight:600;font-size:var(--fs-base)}
    .reglage{margin:6px 0;align-items:flex-end}
  `],
})
export class CabinetComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  readonly auth = inject(AuthService);
  readonly libelleRole = libelleRole;
  readonly equipe = signal<any[]>([]);
  // Annuaire complet (GET /api/utilisateurs, ouvert à tout le monde) — pour
  // les sélecteurs "voir/attribuer à un membre" ci-dessous (27/09/2026).
  // Volontairement DISTINCT de `equipe` (gardée par cabinet.consulter,
  // expose le taux horaire) : un rôle qui peut générer un bulletin ou voir
  // le pointage d'autrui n'a pas forcément aussi la vue de supervision
  // d'équipe — bug trouvé en auditant ce module (admin_it, par exemple, a
  // cabinet.bulletin.generer mais pas cabinet.consulter : le sélecteur
  // "Membre…" du formulaire d'archivage était silencieusement vide).
  readonly membres = signal<any[]>([]);
  readonly echeances = signal<any[]>([]);
  readonly conges = signal<any[]>([]);
  readonly presences = signal<any>(null);

  pointageArrivee = '';
  pointageDepart = '';
  // Pointage d'un autre jour / correction (25/09/2026).
  readonly aujourdhui = new Date().toISOString().slice(0, 10);
  pointageDate = this.aujourdhui;
  pointageCorrection = false;
  readonly erreurPointage = signal('');
  readonly erreurConge = signal('');
  // 26/09/2026 — audit doublons : garde anti-double-clic + avertissement de
  // ressaisie (même patron que clients.component.ts).
  readonly ajoutCongeEnCours = signal(false);
  readonly doublonsConge = signal<any[]>([]);
  nouveauConge: any = { type: 'annuel' };
  // Compteur de congés (lot 1, 03/12/2026).
  readonly soldes = signal<any[]>([]);
  readonly peutReglerCompteurs = signal(false);
  readonly reglage = signal<any | null>(null);
  readonly erreurReglage = signal('');
  formReglage: any = {};
  nouveauBulletin: any = { mois: new Date().toISOString().slice(0, 8) + '01' };

  // Consultation du pointage/des bulletins d'un autre membre (27/09/2026,
  // audit Cabinet demandé par l'utilisateur — voir CLAUDE.md/HISTORY.md).
  readonly pointageMembreId = signal('');
  readonly periodeType = signal<'mois' | 'semaine'>('mois');
  readonly optionsMois = optionsMois;
  periodeMois = new Date().toISOString().slice(0, 7);
  periodeSemaine = this.semaineISO(new Date());
  readonly bulletins = signal<any[]>([]);
  readonly bulletinMembreId = signal('');
  readonly erreurBulletin = signal('');
  readonly ajoutBulletinEnCours = signal(false);

  // Obligations administratives du cabinet (12/09/2026, déplacées
  // d'Échéances vers Cabinet — voir CLAUDE.md/HISTORY.md : la consultation
  // était ouverte à quasiment tout le cabinet, ces obligations relèvent de
  // la direction/comptabilité comme le reste de ce module).
  readonly echeancesAdmin = signal<any[]>([]);
  readonly categoriesEcheanceAdmin = signal<{ code: string; libelle: string }[]>([]);
  readonly periodicitesEcheanceAdmin = signal<{ code: string; libelle: string }[]>([]);
  readonly erreurEcheanceAdmin = signal('');
  readonly ajoutEcheanceAdminEnCours = signal(false);
  readonly doublonsEcheanceAdmin = signal<any[]>([]);
  eaCategorie = 'fiscale'; eaLibelle = ''; eaPeriodicite = 'ponctuelle'; eaDate = '';
  // Le même formulaire sert à la création ET à la modification (pas de 2e
  // formulaire dupliqué) : non-null quand une ligne est en cours d'édition.
  readonly eaEnEditionId = signal<string | null>(null);

  private readonly libellesEcheance: Record<string, string> = {
    fin_essai: "Fin de période d'essai", fin_contrat: 'Fin de contrat', visite_medicale: 'Visite médicale',
  };
  libelleEcheance(t: string): string { return this.libellesEcheance[t] ?? t; }

  private readonly libellesTypeConge: Record<string, string> = {
    annuel: 'Annuel', maladie: 'Maladie', maternite: 'Maternité', paternite: 'Paternité',
    sans_solde: 'Sans solde', autre: 'Autre',
  };
  libelleTypeConge(t: string): string { return this.libellesTypeConge[t] ?? t; }
  private readonly libellesStatutConge: Record<string, string> = {
    demande: 'en attente', approuve: 'approuvé', refuse: 'refusé', annule: 'annulé',
  };
  libelleStatutConge(s: string): string { return this.libellesStatutConge[s] ?? s; }

  // Lot 0 des congés (01/12/2026) : durée affichée dès la saisie (0 si incomplète ou incohérente).
  joursSaisis(): number {
    const { date_debut, date_reprise } = this.nouveauConge;
    if (!date_debut || !date_reprise) return 0;
    return Math.max(0, Math.round((Date.parse(date_reprise) - Date.parse(date_debut)) / 86400000));
  }
  // Décompte des congés : du jour du départ à la veille de la reprise (décision du 01/12/2026). La base garde le dernier jour de congé.
  private decaler(d: string | null | undefined, jours: number): string {
    if (!d) return '';
    return new Date(Date.parse(String(d).slice(0, 10)) + jours * 86400000).toISOString().slice(0, 10);
  }
  lendemain(d: string | null | undefined): string { return this.decaler(d, 1); }
  reprise(c: any): Date | null { return c?.date_fin ? new Date(this.decaler(c.date_fin, 1)) : null; }
  // Personnes pour qui l'on peut saisir un congé (le serveur revérifie le statut).
  membresPourConge(): any[] {
    const moi = this.auth.utilisateur()?.id;
    return this.membres().filter((m) => m.actif && m.id !== moi && m.role !== 'stagiaire');
  }
  pluriel(n: number): string { return Math.abs(n) >= 2 ? 's' : ''; }
  monSolde(): any {
    const moi = this.auth.utilisateur()?.id;
    return this.soldes().find((s) => s.utilisateur_id === moi) ?? null;
  }
  voitLesCompteurs(): boolean {
    return this.peutReglerCompteurs() || this.auth.peut('cabinet.conge.decision') || this.auth.peut('cabinet.conge.saisir_pour_autrui');
  }
  // Solde restant si la demande en cours de saisie est accordée (congé annuel d'une personne au compteur réglé).
  apresDemande(): { reste: number } | null {
    const { type, date_debut, utilisateur_id } = this.nouveauConge;
    const s = this.soldes().find((x) => x.utilisateur_id === (utilisateur_id ?? this.auth.utilisateur()?.id));
    if (type !== 'annuel' || !s?.regle || !date_debut || date_debut < s.compter_depuis) return null;
    return { reste: s.disponible - s.en_attente - this.joursSaisis() };
  }
  chargerSoldes(): void {
    this.api.soldesConges().subscribe({
      next: (r) => { this.soldes.set(r.soldes); this.peutReglerCompteurs.set(r.peut_regler); },
      error: () => {},
    });
  }
  ouvrirReglage(s: any): void {
    this.erreurReglage.set('');
    this.formReglage = { report_jours: s.report ?? 0, droit_annuel: s.droit ?? 30, compter_depuis: s.compter_depuis ?? '2027-01-01', note: s.note ?? '' };
    this.reglage.set(s);
  }
  enregistrerReglage(): void {
    const s = this.reglage();
    if (!s) return;
    this.erreurReglage.set('');
    this.api.reglerCompteurConges(s.utilisateur_id, this.formReglage).subscribe({
      next: () => { this.reglage.set(null); this.chargerSoldes(); },
      error: (e) => this.erreurReglage.set(e?.error?.error ?? 'Réglage impossible.'),
    });
  }
  maDemandeADecider(): boolean {
    const moi = this.auth.utilisateur()?.id;
    return this.auth.peut('cabinet.conge.decision') && this.conges().some((c) => c.statut === 'demande' && c.utilisateur_id === moi);
  }

  nomMembre(id: string): string {
    const m = this.membres().find((x) => x.id === id);
    return m ? `${m.prenom} ${m.nom}` : '';
  }


  // Stock de chemises à rabat (20/10/2026)
  readonly couleursChemises = ['bleu', 'dore', 'rouge', 'vert', 'violet'];
  private readonly hexChemises: Record<string, string> = { bleu: '#2E7DC2', dore: '#C89938', rouge: '#5B1B1D', vert: '#1D6434', violet: '#7d3c98' };
  private readonly libellesChemises: Record<string, string> = { bleu: 'Bleu', dore: 'Doré', rouge: 'Rouge', vert: 'Vert', violet: 'Violet' };
  hexChemise(c: string): string { return this.hexChemises[c] ?? '#95a5a6'; }
  libelleChemise(c: string): string { return this.libellesChemises[c] ?? c; }
  readonly chemisesInitialise = signal(false);
  readonly chemisesStock = signal<any[]>([]);
  readonly mouvementsChemises = signal<any[]>([]);
  readonly afficherMouvementsChemises = signal(false);
  readonly erreurChemises = signal('');
  readonly chemisesMouvementForm = signal<{ couleur: string; type: string } | null>(null);
  readonly regularisation = signal<any | null>(null);
  readonly chemisesExclus = signal<Set<string>>(new Set());
  readonly regularisationEnCours = signal(false);
  initChemises: Record<string, number | null> = { bleu: null, dore: null, rouge: null, vert: null, violet: null };
  chemisesValeur: any = null;
  chemisesMotif = '';

  private chargerChemises(): void {
    if (!this.auth.peut('stock.chemises.consulter')) return;
    this.api.stockChemises().subscribe({
      next: (r) => { this.chemisesInitialise.set(r.initialise); this.chemisesStock.set(r.stock); },
      error: () => {},
    });
  }

  chargerMouvementsChemises(): void {
    this.api.mouvementsChemises().subscribe({ next: (m) => this.mouvementsChemises.set(m), error: () => {} });
  }

  initialiserChemises(): void {
    this.erreurChemises.set('');
    const q: Record<string, number> = {};
    for (const c of this.couleursChemises) q[c] = Number(this.initChemises[c] ?? 0);
    this.api.initialiserStockChemises(q).subscribe({
      next: () => this.chargerChemises(),
      error: (e) => this.erreurChemises.set(e?.error?.error ?? 'Initialisation impossible.'),
    });
  }

  actionsPourChemise(l: any): ActionMenuItem[] {
    const ouvrir = (type: string) => () => { this.erreurChemises.set(''); this.chemisesValeur = null; this.chemisesMotif = ''; this.chemisesMouvementForm.set({ couleur: l.couleur, type }); };
    return [
      { label: 'Entrée (réapprovisionnement)', action: ouvrir('entree') },
      { label: 'Ajustement (inventaire, casse)', action: ouvrir('ajustement') },
      { label: "Modifier le seuil d'alerte", action: ouvrir('seuil') },
    ];
  }

  validerMouvementChemise(): void {
    const f = this.chemisesMouvementForm();
    if (!f) return;
    this.erreurChemises.set('');
    const n = Number(this.chemisesValeur);
    const suite = f.type === 'seuil'
      ? this.api.seuilsChemises({ [f.couleur]: n })
      : this.api.mouvementChemises({ couleur: f.couleur, type: f.type, quantite: n, motif: this.chemisesMotif || undefined });
    suite.subscribe({
      next: () => { this.chemisesMouvementForm.set(null); this.chargerChemises(); if (this.afficherMouvementsChemises()) this.chargerMouvementsChemises(); },
      error: (e) => this.erreurChemises.set(e?.error?.error ?? 'Enregistrement impossible.'),
    });
  }

  ouvrirRegularisation(): void {
    this.erreurChemises.set('');
    this.chemisesExclus.set(new Set());
    this.api.apercuRegularisationChemises().subscribe({
      next: (r) => this.regularisation.set(r),
      error: (e) => this.erreurChemises.set(e?.error?.error ?? 'Aperçu impossible.'),
    });
  }

  basculerExclusion(id: string): void {
    this.chemisesExclus.update((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }

  // Dossiers cochés par couleur : le tableau de l'aperçu se recalcule avec les exclusions.
  compteRegularisation(couleur: string): number {
    const r = this.regularisation();
    if (!r) return 0;
    const exclus = this.chemisesExclus();
    return r.dossiers.filter((d: any) => d.couleur === couleur && !exclus.has(d.id)).length;
  }

  appliquerRegularisation(): void {
    this.regularisationEnCours.set(true);
    this.api.appliquerRegularisationChemises([...this.chemisesExclus()]).subscribe({
      next: () => { this.regularisationEnCours.set(false); this.regularisation.set(null); this.chargerChemises(); if (this.afficherMouvementsChemises()) this.chargerMouvementsChemises(); },
      error: (e) => { this.regularisationEnCours.set(false); this.erreurChemises.set(e?.error?.error ?? 'Régularisation impossible.'); },
    });
  }

  ngOnInit(): void {
    // Compte à périmètre fermé : seuls les congés et le pointage lui sont ouverts.
    if (this.auth.limite) {
      this.chargerConges();
      this.rechargerPointage();
      return;
    }
    this.chargerChemises();
    // Ouvert à tout le monde (GET /api/utilisateurs, aucune permission
    // requise) — voir le commentaire sur `membres` ci-dessus.
    this.api.utilisateurs().subscribe({ next: (u) => this.membres.set(u), error: () => {} });
    // error: () => {} (27/09/2026) — ces deux appels sont gardés par
    // cabinet.consulter côté serveur (403 pour la plupart des rôles) ; sans
    // gestionnaire d'erreur, chaque 403 remontait comme une exception non
    // interceptée dans la console (RxJS) pour tout profil sans cette
    // permission — trouvé en auditant ce module, aucun impact visible pour
    // l'utilisateur (les tableaux restent vides comme prévu) mais du bruit
    // silencieux qui aurait pu masquer une vraie erreur.
    this.api.equipeCabinet().subscribe({ next: (e) => this.equipe.set(e), error: () => {} });
    this.api.echeancesRh().subscribe({ next: (e) => this.echeances.set(e), error: () => {} });
    this.chargerConges();
    this.rechargerPointage();
    this.chargerBulletins();
    if (this.auth.peut('echeances_admin.consulter')) {
      this.api.listesValeurs('categorie_echeance').subscribe({ next: (v) => this.categoriesEcheanceAdmin.set(v), error: () => {} });
      this.api.listesValeurs('periodicite').subscribe({ next: (v) => this.periodicitesEcheanceAdmin.set(v), error: () => {} });
      this.chargerEcheancesAdmin();
    }
  }

  chargerEcheancesAdmin(): void {
    this.api.echeancesAdministratives().subscribe({ next: (e) => this.echeancesAdmin.set(e), error: () => {} });
  }

  libelleCategorieEcheanceAdmin(code: string): string {
    return this.categoriesEcheanceAdmin().find((c) => c.code === code)?.libelle ?? code;
  }

  libellePeriodiciteEcheanceAdmin(code: string): string {
    return this.periodicitesEcheanceAdmin().find((p) => p.code === code)?.libelle ?? code;
  }

  ajouterEcheanceAdmin(): void {
    this.erreurEcheanceAdmin.set('');
    this.doublonsEcheanceAdmin.set([]);
    this.api.verifierDoublonEcheanceAdmin(this.eaLibelle, this.eaCategorie).subscribe({
      next: (d) => { if (d.length) this.doublonsEcheanceAdmin.set(d); else this.ajouterEcheanceAdminReellement(); },
      error: () => this.ajouterEcheanceAdminReellement(),
    });
  }

  ajouterEcheanceAdminQuandMeme(): void {
    this.doublonsEcheanceAdmin.set([]);
    this.ajouterEcheanceAdminReellement();
  }

  private ajouterEcheanceAdminReellement(): void {
    this.ajoutEcheanceAdminEnCours.set(true);
    this.api.creerEcheanceAdmin({
      categorie: this.eaCategorie, libelle: this.eaLibelle,
      periodicite: this.eaPeriodicite, prochaine_date: this.eaDate,
    }).subscribe({
      next: () => {
        this.ajoutEcheanceAdminEnCours.set(false);
        this.eaLibelle = ''; this.eaDate = ''; this.doublonsEcheanceAdmin.set([]);
        this.chargerEcheancesAdmin();
      },
      error: (e) => { this.ajoutEcheanceAdminEnCours.set(false); this.erreurEcheanceAdmin.set(e?.error?.error ?? 'Ajout impossible'); },
    });
  }

  // Menu "⋮" (19/09/2026).
  actionsPourEcheanceAdmin(e: any): ActionMenuItem[] {
    if (!this.auth.peut('echeances_admin.gerer')) return [];
    const fiscaleOuSociale = ['fiscale', 'sociale'].includes(e.categorie);
    return [
      // Charge fiscale ou sociale : « Payer » ouvre le formulaire prérempli dans Dépenses & caisse (circuit normal de validation) ;
      // « Marquer traité » ne crée plus de dépense déjà décaissée pour elles (déjà payée ailleurs : clôture simple).
      ...(fiscaleOuSociale && this.auth.peut('depenses.creer') ? [{ label: 'Payer dans Dépenses & caisse', action: () => this.router.navigate(['/depenses'], { queryParams: { onglet: 'cabinet', payer: e.id } }) }] : []),
      { label: fiscaleOuSociale ? 'Marquer traité (déjà payé)' : 'Marquer traité', action: () => this.traiterEcheanceAdmin(e) },
      { label: 'Modifier', action: () => this.modifierEcheanceAdmin(e) },
      { label: 'Supprimer', action: () => this.supprimerEcheanceAdmin(e), danger: true },
    ];
  }

  // Réutilise le même formulaire que la création — pré-rempli avec les
  // valeurs actuelles de la ligne (gap comblé le 11/09/2026 : aucun moyen
  // de corriger une échéance existante, ex. l'INPS seedée « mensuelle »
  // alors que sa propre observation dit « à ajuster selon l'effectif »).
  modifierEcheanceAdmin(e: any): void {
    this.eaEnEditionId.set(e.id);
    this.eaCategorie = e.categorie;
    this.eaLibelle = e.libelle;
    this.eaPeriodicite = e.periodicite;
    this.eaDate = e.prochaine_date?.slice(0, 10) ?? '';
    this.erreurEcheanceAdmin.set('');
  }

  annulerEditionEcheanceAdmin(): void {
    this.eaEnEditionId.set(null);
    this.eaCategorie = 'fiscale'; this.eaLibelle = ''; this.eaPeriodicite = 'ponctuelle'; this.eaDate = '';
  }

  enregistrerModificationEcheanceAdmin(): void {
    const id = this.eaEnEditionId();
    if (!id) return;
    this.api.modifierEcheanceAdmin(id, {
      categorie: this.eaCategorie, libelle: this.eaLibelle,
      periodicite: this.eaPeriodicite, prochaine_date: this.eaDate,
    }).subscribe({
      next: () => { this.annulerEditionEcheanceAdmin(); this.chargerEcheancesAdmin(); },
      error: (err) => this.erreurEcheanceAdmin.set(err?.error?.error ?? 'Modification impossible'),
    });
  }

  supprimerEcheanceAdmin(e: any): void {
    if (!confirm(`Supprimer l'échéance « ${e.libelle} » ? Cette action est réversible uniquement en la recréant à la main.`)) return;
    this.erreurEcheanceAdmin.set('');
    this.api.supprimerEcheanceAdmin(e.id).subscribe({
      next: () => this.chargerEcheancesAdmin(),
      error: (err) => this.erreurEcheanceAdmin.set(err?.error?.error ?? 'Suppression impossible'),
    });
  }

  // Le montant décaissé est demandé au moment du clic (pas un champ
  // affiché en permanence sur la ligne) — corrige un alignement jugé
  // compressé/mal lisible quand il fallait afficher en continu un champ +
  // 3 liens d'action dans une cellule étroite (12/09/2026).
  traiterEcheanceAdmin(e: any): void {
    this.erreurEcheanceAdmin.set('');
    const fiscaleOuSociale = ['fiscale', 'sociale'].includes(e.categorie);
    const saisie = fiscaleOuSociale ? '' : prompt('Montant réellement décaissé (FCFA) — laisser vide si non applicable :', '');
    if (saisie === null) return; // annulé
    const montant = saisie.trim() ? Number(saisie.trim()) : null;
    if (saisie.trim() && (!Number.isFinite(montant) || (montant as number) <= 0)) {
      this.erreurEcheanceAdmin.set('Montant invalide.');
      return;
    }
    this.api.traiterEcheanceAdmin(e.id, montant).subscribe({
      next: () => this.chargerEcheancesAdmin(),
      error: (err) => this.erreurEcheanceAdmin.set(err?.error?.error ?? 'Action impossible'),
    });
  }

  chargerConges(): void {
    this.chargerSoldes();
    this.api.conges().subscribe({ next: (c) => this.conges.set(c) });
  }

  enregistrerPointage(): void {
    this.erreurPointage.set('');
    this.api.pointer({
      date_jour: this.pointageDate || undefined,
      heure_arrivee: this.pointageArrivee || undefined, heure_depart: this.pointageDepart || undefined,
      remplacer: this.pointageCorrection || undefined,
    }).subscribe({
      next: () => { this.reinitialiserPointage(); this.rechargerPointage(); },
      error: (e) => this.erreurPointage.set(e?.error?.error ?? 'Pointage impossible'),
    });
  }

  // Vrai si l'écran affiche le pointage de la personne connectée elle-même
  // (comportement historique) — faux quand un profil autorisé consulte
  // celui d'un autre membre : seul le titulaire peut pointer/corriger le
  // sien (27/09/2026).
  estSoiMemeVue(): boolean {
    const id = this.pointageMembreId();
    return !id || id === this.auth.utilisateur()?.id;
  }

  changerMembrePointage(id: string): void {
    this.pointageMembreId.set(id);
    this.rechargerPointage();
  }

  changerPeriodeType(t: 'mois' | 'semaine'): void {
    this.periodeType.set(t);
    this.rechargerPointage();
  }

  changerPeriodeMois(mois: string): void {
    this.periodeMois = mois;
    this.rechargerPointage();
  }

  changerPeriodeSemaine(semaine: string): void {
    this.periodeSemaine = semaine;
    this.rechargerPointage();
  }

  // Valeur initiale du sélecteur <input type="week"> (format ISO "AAAA-Wnn").
  private semaineISO(d: Date): string {
    const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const jour = (date.getUTCDay() + 6) % 7; // 0 = lundi
    date.setUTCDate(date.getUTCDate() - jour + 3); // jeudi de la semaine ISO
    const jeudiAn1 = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
    const semaine = 1 + Math.round(((date.getTime() - jeudiAn1.getTime()) / 86400000 - 3 + ((jeudiAn1.getUTCDay() + 6) % 7)) / 7);
    return `${date.getUTCFullYear()}-W${String(semaine).padStart(2, '0')}`;
  }

  // Bornes lundi→dimanche d'une semaine ISO "AAAA-Wnn" (input type="week").
  private bornesSemaine(semaineISO: string): { debut: string; fin: string } | null {
    const m = /^(\d{4})-W(\d{2})$/.exec(semaineISO);
    if (!m) return null;
    const annee = Number(m[1]);
    const semaine = Number(m[2]);
    const jan4 = new Date(Date.UTC(annee, 0, 4));
    const lundiSemaine1 = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000);
    const lundi = new Date(lundiSemaine1.getTime() + (semaine - 1) * 7 * 86400000);
    const dimanche = new Date(lundi.getTime() + 6 * 86400000);
    return { debut: lundi.toISOString().slice(0, 10), fin: dimanche.toISOString().slice(0, 10) };
  }

  private rechargerPointage(): void {
    const filtres: { mois?: string; debut?: string; fin?: string; utilisateur_id?: string } = {};
    if (this.pointageMembreId()) filtres.utilisateur_id = this.pointageMembreId();
    if (this.periodeType() === 'semaine') {
      const bornes = this.bornesSemaine(this.periodeSemaine);
      if (bornes) { filtres.debut = bornes.debut; filtres.fin = bornes.fin; }
    } else {
      filtres.mois = `${this.periodeMois}-01`;
    }
    this.api.presencesMois(filtres).subscribe({ next: (p) => this.presences.set(p) });
  }

  reinitialiserPointage(): void {
    this.pointageDate = this.aujourdhui;
    this.pointageArrivee = '';
    this.pointageDepart = '';
    this.pointageCorrection = false;
  }

  heure(h: string | null): string {
    return h ? h.slice(0, 5) : '—';
  }

  actionsPourPointage(j: any): ActionMenuItem[] {
    if (!this.estSoiMemeVue() || !this.auth.peut('cabinet.presence.pointer')) return [];
    return [
      { label: 'Modifier', action: () => {
        this.erreurPointage.set('');
        this.pointageDate = String(j.date_jour).slice(0, 10);
        this.pointageArrivee = j.heure_arrivee ? j.heure_arrivee.slice(0, 5) : '';
        this.pointageDepart = j.heure_depart ? j.heure_depart.slice(0, 5) : '';
        this.pointageCorrection = true;
      } },
      { label: 'Retirer', danger: true, action: () => {
        const d = String(j.date_jour).slice(0, 10);
        if (!confirm(`Retirer le pointage du ${d.split('-').reverse().join('/')} ?`)) return;
        this.erreurPointage.set('');
        this.api.retirerPointage(d).subscribe({
          next: () => this.rechargerPointage(),
          error: (e) => this.erreurPointage.set(e?.error?.error ?? 'Retrait impossible'),
        });
      } },
    ];
  }

  demander(): void {
    this.erreurConge.set('');
    this.doublonsConge.set([]);
    this.api.verifierDoublonConge(this.nouveauConge.date_debut, this.decaler(this.nouveauConge.date_reprise, -1), this.nouveauConge.utilisateur_id).subscribe({
      next: (d) => {
        // Un congé encore actif sur ces dates est refusé par le serveur : seul le cas refusé / annulé se confirme.
        const anciens = d.some((x) => x.statut === 'demande' || x.statut === 'approuve') ? [] : d;
        if (anciens.length) this.doublonsConge.set(anciens); else this.demanderReellement();
      },
      error: () => this.demanderReellement(),
    });
  }

  demanderQuandMeme(): void {
    this.doublonsConge.set([]);
    this.demanderReellement();
  }

  private demanderReellement(): void {
    this.ajoutCongeEnCours.set(true);
    const { date_reprise, ...corps } = this.nouveauConge;
    this.api.demanderConge({ ...corps, date_fin: this.decaler(date_reprise, -1) }).subscribe({
      next: () => {
        this.ajoutCongeEnCours.set(false);
        this.nouveauConge = { type: 'annuel' };
        this.doublonsConge.set([]);
        this.chargerConges();
      },
      error: (e) => { this.ajoutCongeEnCours.set(false); this.erreurConge.set(e?.error?.error ?? 'Demande impossible.'); },
    });
  }

  decider(c: any, statut: 'approuve' | 'refuse'): void {
    this.erreurConge.set('');
    // Refus : motif facultatif, repris dans l'e-mail envoyé au demandeur.
    let motif: string | undefined;
    if (statut === 'refuse') {
      const saisi = window.prompt(`Refuser la demande de ${c.membre} ? Motif (facultatif, transmis au demandeur) :`, '');
      if (saisi === null) return;
      motif = saisi.trim() || undefined;
    }
    this.api.decisionConge(c.id, statut, motif).subscribe({
      next: () => this.chargerConges(),
      error: (e) => this.erreurConge.set(e?.error?.error ?? 'Décision impossible'),
    });
  }

  // Menu "⋮" (19/09/2026).
  actionsPourConge(c: any): ActionMenuItem[] {
    const items: ActionMenuItem[] = [];
    const moi = this.auth.utilisateur()?.id;
    const suivi = c.utilisateur_id === moi || c.saisi_par === moi || this.auth.peut('cabinet.conge.decision');
    // Personne ne décide de sa propre demande.
    if (c.statut === 'demande' && c.utilisateur_id !== moi && this.auth.peut('cabinet.conge.decision')) {
      items.push({ label: 'Approuver', action: () => this.decider(c, 'approuve') });
      items.push({ label: 'Refuser', action: () => this.decider(c, 'refuse'), danger: true });
    }
    if (c.statut === 'demande' && suivi) {
      items.push({ label: 'Retirer', action: () => this.retirerConge(c.id), danger: true });
      items.unshift({ label: 'Relancer les personnes habilitées', action: () => this.relancerConge(c) });
    }
    // Congé déjà approuvé : annulation réservée à qui peut décider (25/09/2026).
    if (c.statut === 'approuve' && this.auth.peut('cabinet.conge.decision')) {
      items.push({ label: 'Annuler le congé', action: () => this.annulerConge(c), danger: true });
    }
    return items;
  }

  annulerConge(c: any): void {
    const motif = window.prompt(`Annuler le congé approuvé de ${c.membre} ? Motif (facultatif) :`, '');
    if (motif === null) return;
    this.erreurConge.set('');
    this.api.annulerConge(c.id, motif || undefined).subscribe({
      next: () => this.chargerConges(),
      error: (e) => this.erreurConge.set(e?.error?.error ?? 'Annulation impossible'),
    });
  }

  readonly infoConge = signal('');
  relancerConge(c: any): void {
    this.erreurConge.set(''); this.infoConge.set('');
    this.api.relancerConge(c.id).subscribe({
      next: (r) => this.infoConge.set(`E-mail envoyé à ${r.destinataires} personne(s) habilitée(s)${r.echecs ? ` (${r.echecs} échec(s) d’envoi)` : ''}.`),
      error: (e) => this.erreurConge.set(e?.error?.error ?? 'Relance impossible'),
    });
  }

  retirerConge(id: string): void {
    if (!window.confirm('Retirer cette demande de congé ?')) return;
    this.erreurConge.set('');
    this.api.retirerConge(id).subscribe({
      next: () => this.chargerConges(),
      error: (e) => this.erreurConge.set(e?.error?.error ?? 'Retrait impossible'),
    });
  }

  // Chacun voit toujours SES PROPRES bulletins sans permission particulière
  // (même règle serveur que les rétrocessions/bulletins depuis le
  // 18/08/2026) — voir ceux d'un autre membre exige cabinet.bulletins.consulter.
  chargerBulletins(): void {
    this.api.bulletinsPaie(this.bulletinMembreId() || undefined).subscribe({
      next: (b) => this.bulletins.set(b),
      error: () => this.bulletins.set([]),
    });
  }

  changerMembreBulletin(id: string): void {
    this.bulletinMembreId.set(id);
    this.chargerBulletins();
  }

  archiverBulletin(): void {
    if (!this.nouveauBulletin.utilisateur_id || this.ajoutBulletinEnCours()) return;
    this.erreurBulletin.set('');
    this.ajoutBulletinEnCours.set(true);
    this.api.creerBulletinPaie(this.nouveauBulletin).subscribe({
      next: () => {
        this.ajoutBulletinEnCours.set(false);
        // Bascule la vue sur le membre qui vient de recevoir son bulletin,
        // pour que le résultat de l'archivage soit visible immédiatement —
        // seulement si l'appelant est autorisé à le consulter (un rôle peut
        // avoir cabinet.bulletin.generer sans cabinet.bulletins.consulter,
        // ex. admin_it : basculer la vue afficherait un 403 pour rien).
        const cible = this.nouveauBulletin.utilisateur_id;
        if (cible === this.auth.utilisateur()?.id || this.auth.peut('cabinet.bulletins.consulter')) {
          this.bulletinMembreId.set(cible);
        }
        this.nouveauBulletin = { mois: new Date().toISOString().slice(0, 8) + '01' };
        this.chargerBulletins();
      },
      error: (e) => { this.ajoutBulletinEnCours.set(false); this.erreurBulletin.set(e?.error?.error ?? 'Archivage impossible'); },
    });
  }
}
