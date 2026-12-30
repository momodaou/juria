import { Component, EventEmitter, Input, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from './auth.service';
import { ClientPickerComponent } from './client-picker.component';

// Payeur d'une facture (30/12/2026) : celui qui DOIT, quand il n'est pas le client du dossier (cabinet intermédiaire,
// société mère, assureur…). Un client déjà enregistré, ou une fiche minimale créée à l'émission.
// Émet { client_id } ou { nouveau: {...} }, ou null quand le payeur est le client lui-même.
export interface FichePayeur { type: string; denomination?: string; prenom?: string; nom?: string; adresse?: string; ville?: string; pays?: string; rccm?: string; nif?: string }
export type PayeurChoisi = { client_id?: string; nouveau?: FichePayeur } | null;

@Component({
  selector: 'app-payeur-facture',
  standalone: true,
  imports: [FormsModule, ClientPickerComponent],
  template: `
    <div class="payeur">
      <span class="lib">Payeur, si différent du client <span class="muted">(facultatif)</span></span>
      @if (!creation()) {
        <app-client-picker [valeur]="clientId" [nomInitial]="nomInitial" placeholder="Rechercher un client à facturer à la place…"
          (valeurChange)="choisir($event)"></app-client-picker>
        @if (auth.peut('clients.creer')) {
          <button type="button" class="lien" (click)="creation.set(true); choisir(null)">Le payeur n'est pas dans JURIA : le créer</button>
        }
      } @else {
        <div class="grille">
          <select class="in" [(ngModel)]="fiche.type" name="payeurType" (ngModelChange)="emettre()">
            <option value="morale">Société / organisme</option>
            <option value="physique">Personne physique</option>
          </select>
          @if (fiche.type === 'morale') {
            <input class="in" [(ngModel)]="fiche.denomination" name="payeurNom" placeholder="Nom du payeur" (ngModelChange)="emettre()" />
          } @else {
            <input class="in" [(ngModel)]="fiche.prenom" name="payeurPrenom" placeholder="Prénom" (ngModelChange)="emettre()" />
            <input class="in" [(ngModel)]="fiche.nom" name="payeurNomFamille" placeholder="Nom" (ngModelChange)="emettre()" />
          }
          <input class="in" [(ngModel)]="fiche.adresse" name="payeurAdresse" placeholder="Adresse" (ngModelChange)="emettre()" />
          <input class="in" [(ngModel)]="fiche.ville" name="payeurVille" placeholder="Ville" (ngModelChange)="emettre()" />
          <input class="in" [(ngModel)]="fiche.pays" name="payeurPays" placeholder="Pays (Mali par défaut)" (ngModelChange)="emettre()" />
          <input class="in" [(ngModel)]="fiche.rccm" name="payeurRccm" placeholder="RCCM (facultatif)" (ngModelChange)="emettre()" />
          <input class="in" [(ngModel)]="fiche.nif" name="payeurNif" placeholder="NIF (facultatif)" (ngModelChange)="emettre()" />
        </div>
        <p class="muted">Une fiche client minimale sera créée, à compléter ensuite dans « Clients &amp; KYC ».</p>
        <button type="button" class="lien" (click)="creation.set(false); choisirFiche()">Annuler la création</button>
      }
    </div>
  `,
  styles: [`
    .payeur{display:flex;flex-direction:column;gap:6px;min-width:0}
    .lib{font-size:var(--fs-sm);color:var(--muted)}
    .grille{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}
  `],
})
export class PayeurFactureComponent {
  readonly auth = inject(AuthService);
  @Input() clientId: string | null = null;
  @Input() nomInitial: string | null = null;
  @Output() payeurChange = new EventEmitter<PayeurChoisi>();
  readonly creation = signal(false);
  fiche: FichePayeur = { type: 'morale' };

  choisir(id: string | null): void {
    this.clientId = id;
    this.payeurChange.emit(id ? { client_id: id } : null);
  }
  choisirFiche(): void { this.fiche = { type: 'morale' }; this.payeurChange.emit(null); }
  emettre(): void {
    const f = this.fiche;
    const rempli = f.type === 'morale' ? !!f.denomination?.trim() : !!f.nom?.trim();
    this.payeurChange.emit(rempli ? { nouveau: { ...f } } : null);
  }
}
