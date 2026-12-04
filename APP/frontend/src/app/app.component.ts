import { Component, inject, signal, OnInit } from '@angular/core';
import { RouterOutlet, RouterLink, RouterLinkActive, Router } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { AuthService } from './core/auth.service';
import { ECRANS_ROLES_LIMITES } from './core/roles';
import { MessagerieService } from './core/messagerie.service';
import { MessagerieWidgetComponent } from './core/messagerie-widget.component';
import { NotificationsService } from './core/notifications.service';
import { NotificationsClocheComponent, NotificationsToastsComponent, NotificationsBanniereComponent } from './core/notifications-cloche.component';
import { DocumentPreviewComponent } from './core/document-preview.component';
import { ExportPrintComponent } from './core/export-print.component';
import { activerDefilementAuto } from './core/defilement-auto';

const SIDEBAR_KEY = 'juria.sidebar.dock';

interface NavItem {
  path: string;
  label: string;
  /** Icône trait (24x24, style Feather-like), un seul path/groupe par entrée. */
  icon: SafeHtml;
  /** Action de consultation requise (permissions_role) pour voir cette entrée
   * dans le menu — absent = visible par tous, comme avant (18/08/2026). */
  requiert?: string;
  // Permissions alternatives : l'entrée s'affiche aussi si l'utilisateur en a UNE (ex. pointage / congés personnels).
  ouvrePar?: string[];
  /** Rôles autorisés à voir cette entrée, pour un module gardé par un
   * requireRole() codé en dur côté serveur (pas une action permissions_role
   * — ex. Accès & permissions) — absent = visible par tous (29/08/2026). */
  rolesAutorises?: string[];
  /** Étiquette de regroupement visuel dans la sidebar (30/08/2026) — absent
   * = entrée non regroupée (Cockpit/Messagerie en haut, Mon compte en bas),
   * comme conçu lors de la discussion antérieure sur le regroupement des 19
   * entrées, jamais implémentée jusqu'ici. */
  groupe?: string;
}

interface NavBloc {
  groupe: string | null;
  items: NavItem[];
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, NotificationsClocheComponent, NotificationsToastsComponent, NotificationsBanniereComponent, MessagerieWidgetComponent, DocumentPreviewComponent, ExportPrintComponent],
  template: `
    @if (auth.estConnecte) {
      <div class="app" [class.collapsed]="collapsed()">
        <aside class="side">
          <div class="side-head">
            <div class="brand">
              <span class="brand-full">JURIA<small>by JFC Avocats</small></span>
              <span class="brand-mark">J</span>
            </div>
            <button
              type="button"
              class="dock-toggle"
              [title]="collapsed() ? 'Déplier le menu' : 'Réduire le menu'"
              [attr.aria-label]="collapsed() ? 'Déplier le menu' : 'Réduire le menu'"
              (click)="toggleDock()"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                @if (collapsed()) {
                  <polyline points="9 6 15 12 9 18"></polyline>
                } @else {
                  <polyline points="15 6 9 12 15 18"></polyline>
                }
              </svg>
            </button>
          </div>

          @if (!auth.limite) { <app-notifications-cloche /> }

          <nav>
            @for (bloc of blocsNav(); track $index) {
              @if (bloc.groupe && blocVisible(bloc)) {
                <span class="nav-groupe">{{ bloc.groupe }}</span>
              }
              @for (item of bloc.items; track item.path) {
                @if (estVisible(item)) {
                  <a [routerLink]="item.path" routerLinkActive="active" [title]="item.label">
                    <span class="ico" [innerHTML]="item.icon"></span>
                    <span class="lbl">{{ item.label }}</span>
                    @if (item.path === '/messagerie' && messagerie.nonLus() > 0) {
                      <span class="badge-nonlus">{{ messagerie.nonLus() }}</span>
                    }
                  </a>
                }
              }
            }
          </nav>

          <button class="logout" type="button" title="Se déconnecter" (click)="deconnexion()">
            <span class="ico" [innerHTML]="icons.logout"></span>
            <span class="lbl">Se déconnecter</span>
          </button>
        </aside>
        <main class="main">
          @if (!auth.limite) {
            <app-notifications-banniere />
            <app-export-print />
          }
          <div id="vue-active"><router-outlet /></div>
        </main>
      </div>
      @if (!auth.limite) {
        <app-notifications-toasts />
        <app-messagerie-widget />
      }
      <app-document-preview />
    } @else {
      <router-outlet />
    }
  `,
})
export class AppComponent implements OnInit {
  readonly auth = inject(AuthService);
  readonly messagerie = inject(MessagerieService);
  private readonly notifications = inject(NotificationsService);
  private readonly router = inject(Router);

  peutVoirRole(item: NavItem): boolean {
    if (!item.rolesAutorises) return true;
    return item.rolesAutorises.includes(this.auth.utilisateur()?.role ?? '');
  }

  estVisible(item: NavItem): boolean {
    if (this.auth.limite && !ECRANS_ROLES_LIMITES.includes(item.path)) return false;
    const permis = !item.requiert || this.auth.peut(item.requiert) || !!item.ouvrePar?.some((c) => this.auth.peut(c));
    return permis && this.peutVoirRole(item);
  }

  // Un en-tête de groupe ne s'affiche que s'il reste au moins une entrée
  // visible dans le bloc pour le rôle courant — sinon un groupe entièrement
  // masqué (ex. Finance pour un rôle sans aucune permission .consulter
  // financière) laisserait un intitulé de section flottant sans rien dessous.
  blocVisible(bloc: NavBloc): boolean {
    return bloc.items.some((item) => this.estVisible(item));
  }

  ngOnInit(): void {
    activerDefilementAuto(); // défilement vers les panneaux qui s'ouvrent (data-defiler, tr.edition)
    if (this.auth.estConnecte) {
      if (!this.auth.limite) {
        this.messagerie.demarrer();
        this.notifications.demarrer();
      }
      this.auth.chargerProfil(); // permissions à jour après un rechargement de page
    }
  }
  private readonly sanitizer = inject(DomSanitizer);

  private icon(svg: string): SafeHtml {
    return this.sanitizer.bypassSecurityTrustHtml(svg);
  }

  readonly icons = {
    cockpit: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
    ),
    dossiers: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
    ),
    ouverture: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>',
    ),
    conflits: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20L12 3Z"/><line x1="12" y1="9" x2="12" y2="14"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    ),
    clients: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10.5" r="2.25"/><path d="M5.5 17c.6-2.1 2.2-3.2 3.5-3.2s2.9 1.1 3.5 3.2"/><line x1="14.5" y1="9" x2="18.5" y2="9"/><line x1="14.5" y1="12.5" x2="18.5" y2="12.5"/></svg>',
    ),
    echeancier: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="16" rx="2"/><line x1="3" y1="9.5" x2="21" y2="9.5"/><line x1="7.5" y1="2.5" x2="7.5" y2="6.5"/><line x1="16.5" y1="2.5" x2="16.5" y2="6.5"/></svg>',
    ),
    facturation: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.5h9l3 3V21a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z"/><line x1="8.5" y1="8" x2="15.5" y2="8"/><line x1="8.5" y1="12" x2="15.5" y2="12"/><line x1="8.5" y1="16" x2="12.5" y2="16"/></svg>',
    ),
    roleAudience: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21c4-2.4 7-5.2 7-9.5V5.5L12 3 5 5.5v6c0 4.3 3 7.1 7 9.5Z"/><path d="M9 12l2 2 4-4"/></svg>',
    ),
    courrier: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5 12 13l8.5-6.5"/></svg>',
    ),
    actes: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><line x1="8.5" y1="12" x2="15.5" y2="12"/><line x1="8.5" y1="15.5" x2="15.5" y2="15.5"/><line x1="8.5" y1="19" x2="12.5" y2="19"/></svg>',
    ),
    biblio: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H10v18H5.5A1.5 1.5 0 0 1 4 19.5Z"/><path d="M20 4.5A1.5 1.5 0 0 0 18.5 3H14v18h4.5a1.5 1.5 0 0 0 1.5-1.5Z"/><line x1="10" y1="3" x2="10" y2="21"/><line x1="14" y1="3" x2="14" y2="21"/></svg>',
    ),
    planAction: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="5" height="16" rx="1"/><rect x="9.5" y="4" width="5" height="10" rx="1"/><rect x="16" y="4" width="5" height="13" rx="1"/></svg>',
    ),
    depenses: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.5c0-1.4 1.2-2.2 2.5-2.2s2.5.8 2.5 2c0 1.6-2 2-2.5 2.7-.5.6-.5 1.5-.5 1.5m0 2.5h.01"/></svg>',
    ),
    retrocessions: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8h10M7 8a3 3 0 1 1 0-6h7v6M7 8a3 3 0 1 0 0 6h10v-6"/><path d="M7 14a3 3 0 1 0 0 6h10v-6"/></svg>',
    ),
    acces: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10.5" width="16" height="10" rx="2"/><path d="M7.5 10.5V7a4.5 4.5 0 0 1 9 0v3.5"/></svg>',
    ),
    cabinet: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="3"/><path d="M2.5 20c0-3.3 2.9-5.5 6.5-5.5s6.5 2.2 6.5 5.5"/><circle cx="17" cy="8" r="2.4"/><path d="M15.5 14.3c2.6.5 4 2.2 4 4.7"/></svg>',
    ),
    assistantIa: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a5 5 0 0 1 5 5c0 2-1 3-2 4v2H9v-2c-1-1-2-2-2-4a5 5 0 0 1 5-5Z"/><line x1="9.5" y1="17.5" x2="14.5" y2="17.5"/><line x1="10.5" y1="20.5" x2="13.5" y2="20.5"/></svg>',
    ),
    portailClient: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><line x1="3" y1="12" x2="21" y2="12"/></svg>',
    ),
    monCompte: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6"/></svg>',
    ),
    logout: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
    ),
    messagerie: this.icon(
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    ),
  };

  // Regroupement visuel de la sidebar (30/08/2026) — structure reprise telle
  // quelle de la discussion antérieure (jamais implémentée jusqu'ici, voir
  // HISTORY.md) : Cockpit/Messagerie en tête et Mon compte en pied restent
  // sans étiquette, les 15 autres entrées réparties en 4 groupes.
  readonly navItems: NavItem[] = [
    { path: '/cockpit', label: 'Tableau de bord', icon: this.icons.cockpit },
    { path: '/messagerie', label: 'Messagerie', icon: this.icons.messagerie },

    { path: '/dossiers', label: 'Dossiers', icon: this.icons.dossiers, groupe: 'Dossiers & clients' },
    // Pas de nouvelle action .consulter : l'écran n'a aucune autre utilité
    // que créer un dossier — la garde dossiers.creer suffit (aucune raison
    // de le voir sans pouvoir créer).
    { path: '/ouverture', label: 'Nouveau dossier', icon: this.icons.ouverture, requiert: 'dossiers.creer', groupe: 'Dossiers & clients' },
    // Conflits en attente de décision (13/10/2026) : masqué pour qui n'a
    // pas conflits.decision — même garde que la route GET côté serveur,
    // pas un nouveau concept de permission.
    { path: '/conflits', label: 'Conflits en attente', icon: this.icons.conflits, requiert: 'conflits.decision', groupe: 'Dossiers & clients' },
    // clients.consulter : masque uniquement le menu — GET /api/clients
    // reste volontairement non gardé côté serveur, partagé avec le
    // sélecteur de client (<app-client-picker>) utilisé sur les écrans
    // Dossiers, hors périmètre d'un blocage sûr sans le scinder en deux
    // routes distinctes (29/08/2026, pas fait dans cette passe).
    { path: '/clients', label: 'Clients & KYC', icon: this.icons.clients, requiert: 'clients.consulter', groupe: 'Dossiers & clients' },
    { path: '/echeancier', label: 'Échéances', icon: this.icons.echeancier, requiert: 'echeancier.consulter', groupe: 'Dossiers & clients' },
    { path: '/role-audience', label: "Rôle d'audience", icon: this.icons.roleAudience, requiert: 'audiences.consulter', groupe: 'Dossiers & clients' },
    { path: '/courrier', label: 'Registre du courrier', icon: this.icons.courrier, requiert: 'courriers.consulter', groupe: 'Dossiers & clients' },

    { path: '/actes', label: "Atelier d'actes", icon: this.icons.actes, requiert: 'actes.consulter', groupe: 'Production' },
    { path: '/biblio', label: 'Bibliothèque', icon: this.icons.biblio, groupe: 'Production' },
    // 14/10/2026 — libellé renommé "Tâches" pour plus de clarté auprès du
    // personnel (demande explicite de l'utilisateur, voir CLAUDE.md) ;
    // route/nom de composant/fichier inchangés (même convention que le
    // renommage Cockpit -> Tableau de bord du 04/09/2026).
    { path: '/plan-action', label: 'Tâches', icon: this.icons.planAction, requiert: 'taches.consulter', groupe: 'Production' },
    { path: '/assistant-ia', label: 'Assistant IA', icon: this.icons.assistantIa, requiert: 'ia.consulter', groupe: 'Production' },

    { path: '/facturation', label: 'Facturation', icon: this.icons.facturation, requiert: 'factures.consulter', ouvrePar: ['factures.consulter_dossiers', 'factures.creer'], groupe: 'Finance' },
    { path: '/depenses', label: 'Dépenses & caisse', icon: this.icons.depenses, requiert: 'depenses.consulter', groupe: 'Finance' },
    { path: '/fonds-tiers', label: 'Fonds de tiers', icon: this.icons.depenses, requiert: 'fonds_tiers.consulter', groupe: 'Finance' },
    { path: '/retrocessions', label: 'Rétrocessions', icon: this.icons.retrocessions, requiert: 'retrocessions.consulter', groupe: 'Finance' },

    // rolesAutorises reflète exactement la garde requireRole() côté serveur
    // (backend/src/routes/acces.js) — associe_fondateur exclu depuis le
    // 29/08/2026 (correction explicite de l'utilisateur : le module entier,
    // pas seulement la matrice interne).
    { path: '/acces', label: 'Accès & permissions', icon: this.icons.acces, rolesAutorises: ['associe', 'admin_it'], groupe: 'Cabinet' },
    { path: '/cabinet', label: 'Administratif & RH', icon: this.icons.cabinet, requiert: 'cabinet.consulter', ouvrePar: ['cabinet.conge.demander', 'cabinet.presence.pointer', 'cabinet.bulletins.consulter'], groupe: 'Cabinet' },
    { path: '/portail-client', label: 'Portail client', icon: this.icons.portailClient, groupe: 'Cabinet' },

    { path: '/mon-compte', label: 'Mon compte', icon: this.icons.monCompte },
  ];

  // Regroupe navItems en blocs contigus par étiquette (groupe), en ne créant
  // un nouveau bloc que là où le groupe change réellement entre deux entrées
  // — les entrées sans groupe (Cockpit/Messagerie, Mon compte) restent seules
  // dans des blocs sans étiquette (groupe: null), jamais affublées d'un
  // en-tête. Recalculé à chaque exécution du template (Angular la relance à
  // chaque cycle de détection de changement) plutôt qu'un computed() figé,
  // pour rester trivialement correct si navItems changeait un jour de façon
  // dynamique — coût négligeable (19 entrées).
  blocsNav(): NavBloc[] {
    const blocs: NavBloc[] = [];
    for (const item of this.navItems) {
      const groupe = item.groupe ?? null;
      const dernier = blocs[blocs.length - 1];
      if (dernier && dernier.groupe === groupe) {
        dernier.items.push(item);
      } else {
        blocs.push({ groupe, items: [item] });
      }
    }
    return blocs;
  }

  readonly collapsed = signal(localStorage.getItem(SIDEBAR_KEY) === '1');

  toggleDock(): void {
    const next = !this.collapsed();
    this.collapsed.set(next);
    localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0');
  }

  deconnexion(): void {
    this.messagerie.arreter();
    this.notifications.arreter();
    this.auth.logout();
    this.router.navigate(['/login']);
  }
}
