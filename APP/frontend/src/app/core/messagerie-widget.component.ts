import { Component, inject, signal, HostListener, OnInit, ViewChild, ElementRef, effect, afterNextRender, Injector, runInInjectionContext } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, NavigationEnd } from '@angular/router';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { MessagerieService, Conversation, Message } from './messagerie.service';
import { ROLES_LIMITES } from './roles';

// Widget flottant de messagerie (19/08/2026) — pour discuter en continu
// sans quitter l'écran en cours, contrairement à l'écran dédié /messagerie
// (plein écran, toujours conservé pour plus de confort si besoin). Rendu
// une seule fois dans app.component.ts (persiste à travers la navigation),
// réutilise MessagerieService tel quel (déjà providedIn: 'root', déjà
// partagé pour toute l'application) — pas de nouvel état à gérer, juste
// une couche d'affichage compacte par-dessus.
@Component({
  selector: 'app-messagerie-widget',
  standalone: true,
  imports: [DatePipe, FormsModule],
  template: `
    @if (visible()) {
      <button type="button" class="mw-bulle" (click)="basculer()" [title]="ouvert() ? 'Fermer la messagerie' : 'Ouvrir la messagerie'">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
        </svg>
        @if (messagerie.nonLus() > 0) { <span class="mw-badge">{{ messagerie.nonLus() }}</span> }
      </button>

      @if (ouvert()) {
        <div class="mw-panneau" [style.width.px]="largeur()" [style.height.px]="hauteur()"
             [style.left.px]="gauche()" [style.top.px]="haut()"
             [style.right]="gauche() === null ? null : 'auto'" [style.bottom]="haut() === null ? null : 'auto'">
          <!-- Zones d'étirement invisibles : 4 côtés + 4 coins, comme une fenêtre macOS. -->
          <div class="mw-bord mw-n" (pointerdown)="debutEtirement($event, 'n')"></div>
          <div class="mw-bord mw-s" (pointerdown)="debutEtirement($event, 's')"></div>
          <div class="mw-bord mw-e" (pointerdown)="debutEtirement($event, 'e')"></div>
          <div class="mw-bord mw-w" (pointerdown)="debutEtirement($event, 'w')"></div>
          <div class="mw-bord mw-nw" (pointerdown)="debutEtirement($event, 'nw')"></div>
          <div class="mw-bord mw-ne" (pointerdown)="debutEtirement($event, 'ne')"></div>
          <div class="mw-bord mw-sw" (pointerdown)="debutEtirement($event, 'sw')"></div>
          <div class="mw-bord mw-se" (pointerdown)="debutEtirement($event, 'se')"></div>
          <div class="mw-entete" (pointerdown)="debutDeplacement($event)">
            @if (vue() === 'fil') {
              <button type="button" class="mw-icon-btn" (click)="retourListe()" title="Retour aux conversations">←</button>
              <!-- 12/10/2026 — avatar type WhatsApp (demande utilisateur). -->
              @if (conversationActive(); as c) {
                <span class="mw-avatar" [class.mw-avatar-groupe]="estGroupe(c)" [style.background]="estGroupe(c) ? null : avatarCouleur(c)">
                  @if (estGroupe(c)) { 👥 } @else { {{ avatarInitiales(c) }} }
                </span>
              }
              @if (enLigneConversationActive(); as enLigne) {
                <span class="mw-point" [class.mw-point-off]="!enLigne" [title]="enLigne ? 'En ligne' : 'Hors ligne'"></span>
              }
              <span class="mw-titre">{{ titreActif() }}</span>
              <!-- 12/10/2026 — modèle WhatsApp (confirmé par l'utilisateur) :
                   seul un groupe peut être renommé, jamais une conversation
                   à 2 (en-tête toujours le nom du contact). -->
              @if (conversationActiveEstGroupe()) {
                <button type="button" class="mw-icon-btn" title="Renommer le groupe" (click)="renommer()">✏️</button>
              }
            } @else {
              <span class="mw-titre">Messagerie</span>
            }
            <div class="mw-entete-actions">
              @if (vue() === 'liste' && auth.peut('messagerie.conversation.masquer')) {
                <button type="button" class="mw-icon-btn" title="Discussions masquées" (click)="basculerMasquees()">🗄</button>
              }
              @if (vue() === 'liste' && auth.peut('messagerie.creer_conversation')) {
                <button type="button" class="mw-icon-btn" title="Nouvelle conversation" (click)="afficherNouvelle.set(!afficherNouvelle())">+</button>
              }
              <button type="button" class="mw-icon-btn" [title]="estAgrandi() ? 'Taille initiale' : 'Agrandir'" (click)="basculerTaille()">{{ estAgrandi() ? '↙' : '↗' }}</button>
              <button type="button" class="mw-icon-btn" title="Ouvrir en plein écran" (click)="ouvrirPageComplete()">⤢</button>
              <button type="button" class="mw-icon-btn" title="Fermer" (click)="fermer()">✕</button>
            </div>
          </div>

          @if (vue() === 'liste') {
            @if (afficherNouvelle()) {
              <div class="mw-nouvelle">
                <select class="mw-input" multiple [(ngModel)]="participantsChoisis" name="mwParticipants" size="4">
                  @for (u of utilisateurs(); track u.id) {
                    @if (u.id !== moi()) { <option [value]="u.id">{{ u.prenom }} {{ u.nom }}</option> }
                  }
                </select>
                <input class="mw-input" [(ngModel)]="titreChoisi" name="mwTitre" placeholder="Titre (facultatif, groupe)" />
                <button type="button" class="mw-btn" (click)="creer()" [disabled]="!participantsChoisis.length || creationEnCours()">{{ creationEnCours() ? 'Création…' : 'Créer' }}</button>
              </div>
            }
            @if (afficherMasquees()) {
              <div class="mw-liste">
                @if (conversationsMasquees().length) {
                  @for (c of conversationsMasquees(); track c.id) {
                    <div class="mw-conv mw-conv-masquee">
                      <span class="mw-avatar" [class.mw-avatar-groupe]="estGroupe(c)" [style.background]="estGroupe(c) ? null : avatarCouleur(c)">
                        @if (estGroupe(c)) { 👥 } @else { {{ avatarInitiales(c) }} }
                      </span>
                      <span class="mw-conv-titre">{{ titreAffiche(c) }}</span>
                      <button type="button" class="mw-lien" (click)="afficherConversation(c)">Afficher</button>
                    </div>
                  }
                } @else { <p class="mw-vide">Aucune conversation masquée.</p> }
              </div>
            } @else {
              <div class="mw-liste">
                @if (messagerie.conversations().length) {
                  @for (c of messagerie.conversations(); track c.id) {
                    <div class="mw-conv">
                      <span class="mw-avatar" [class.mw-avatar-groupe]="estGroupe(c)" [style.background]="estGroupe(c) ? null : avatarCouleur(c)">
                        @if (estGroupe(c)) { 👥 } @else { {{ avatarInitiales(c) }} }
                      </span>
                      <button type="button" class="mw-conv-corps" (click)="ouvrir(c)">
                        <span class="mw-conv-titre">
                          @if (enLigneConversation(c); as enLigne) {
                            <span class="mw-point" [class.mw-point-off]="!enLigne"></span>
                          }
                          {{ titreAffiche(c) }}
                        </span>
                        @if (c.dernier_message) { <span class="mw-conv-apercu">{{ c.dernier_message }}</span> }
                        @if (c.non_lus > 0) { <span class="mw-conv-badge">{{ c.non_lus }}</span> }
                      </button>
                      @if (auth.peut('messagerie.conversation.masquer') || auth.peut('messagerie.conversation.archiver') || auth.peut('messagerie.conversation.supprimer')) {
                        <button type="button" class="mw-conv-menu-btn" title="Actions" (click)="basculerMenu(c.id, $event)">⋮</button>
                      }
                    </div>
                  }
                } @else { <p class="mw-vide">Aucune conversation. Créez-en une pour commencer.</p> }
                <!-- position:fixed, hors de .mw-liste/.mw-panneau (tous deux
                     limitent l'overflow) — même correctif que l'écran plein
                     page, sans quoi le menu se ferait couper net. -->
                @if (menuOuvertId(); as idOuvert) {
                  @if (conversationParId(idOuvert); as c) {
                    <div class="mw-conv-menu" [style.top.px]="menuPos()?.top" [style.left.px]="menuPos()?.left">
                      @if (auth.peut('messagerie.conversation.masquer')) {
                        <button type="button" class="mw-conv-menu-item" (click)="masquer(c)">Masquer</button>
                      }
                      @if (auth.peut('messagerie.conversation.archiver')) {
                        <button type="button" class="mw-conv-menu-item" (click)="archiver(c)">Archiver</button>
                      }
                      @if (auth.peut('messagerie.conversation.supprimer')) {
                        <button type="button" class="mw-conv-menu-item mw-conv-menu-item-danger" (click)="supprimer(c)">Supprimer</button>
                      }
                    </div>
                  }
                }
              </div>
            }
          } @else {
            <div class="mw-messages" #zoneMessages>
              @if (messagerie.plusAnciensDisponibles()) {
                <button type="button" class="mw-plus-anciens" (click)="chargerPlusAnciens()">Charger les messages précédents</button>
              }
              @for (m of messagerie.messagesActifs(); track m.id) {
                <div class="mw-msg" [class.moi]="m.auteur_id === moi()" [class.important]="m.important">
                  <span class="mw-msg-auteur">{{ m.auteur }} @if (m.important) { <span class="mw-tag-important">❗</span> }</span>
                  @if (m.masque) {
                    <span class="mw-msg-contenu mw-msg-supprime">Message supprimé</span>
                  } @else {
                    <span class="mw-msg-contenu">{{ m.contenu }}</span>
                  }
                  <span class="mw-msg-heure">
                    {{ m.cree_le | date: 'HH:mm' }}
                    @if (m.auteur_id === moi() && messagerie.estLuParTous(m)) { · Lu }
                    <!-- 10/10/2026 — "Transformer en tâche" (Bloc C du diagnostic
                         instruction avocat -> collaborateur), même patron que
                         l'écran plein page. -->
                    @if (!m.masque && dossierActif() && auth.peut('taches.creer')) {
                      <button type="button" class="mw-msg-tache" title="Transformer en tâche" (click)="transformerEnTache(m)">📋</button>
                    }
                    @if (!m.masque && auth.peut('messagerie.message.supprimer')) {
                      <button type="button" class="mw-msg-supprimer" title="Supprimer ce message (chez vous uniquement)" (click)="supprimerMessage(m.id)">✕</button>
                    }
                  </span>
                </div>
              }
              @if (messagerie.frappeurs().length) {
                <p class="mw-frappe">{{ messagerie.frappeurs().join(', ') }} {{ messagerie.frappeurs().length > 1 ? 'sont' : 'est' }} en train d'écrire…</p>
              }
            </div>
            @if (auth.peut('messagerie.envoyer_message')) {
              <div class="mw-saisie">
                <textarea class="mw-input mw-zone" rows="1" [(ngModel)]="brouillon" name="mwBrouillon" placeholder="Écrire un message… (Maj+Entrée : nouvelle ligne)"
                       (input)="onSaisie()" (keydown.enter)="surEntree($event)"></textarea>
                <button
                  type="button"
                  class="mw-icon-btn mw-important-btn"
                  [class.actif]="important"
                  title="Marquer comme important : notifie par e-mail même seul si hors ligne"
                  (click)="important = !important"
                >❗</button>
                <button type="button" class="mw-btn" (click)="envoyer()" [disabled]="!brouillon.trim()">Envoyer</button>
              </div>
            }
          }
        </div>
      }
    }
  `,
  styles: [`
    .mw-bulle{
      position:fixed;right:24px;bottom:24px;z-index:1000;
      width:52px;height:52px;border-radius:50%;border:none;cursor:pointer;
      background:var(--navy);color:#fff;display:flex;align-items:center;justify-content:center;
      box-shadow:0 6px 18px rgba(0,0,0,.22);
    }
    .mw-badge{
      position:absolute;top:-4px;right:-4px;background:var(--gold);color:#1b2436;
      font-size:var(--fs-xs);font-weight:700;min-width:20px;height:20px;border-radius:999px;
      display:flex;align-items:center;justify-content:center;padding:0 4px;
    }
    .mw-panneau{
      position:fixed;right:24px;bottom:88px;z-index:1000;
      min-width:300px;min-height:380px;background:#fff;border:1px solid var(--line);
      border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.22);
      display:flex;flex-direction:column;overflow:hidden;
    }
    .mw-bord{position:absolute;z-index:2;touch-action:none}
    .mw-n{top:0;left:10px;right:10px;height:6px;cursor:ns-resize}
    .mw-s{bottom:0;left:10px;right:10px;height:6px;cursor:ns-resize}
    .mw-e{right:0;top:10px;bottom:10px;width:6px;cursor:ew-resize}
    .mw-w{left:0;top:10px;bottom:10px;width:6px;cursor:ew-resize}
    .mw-nw{top:0;left:0;width:12px;height:12px;cursor:nwse-resize}
    .mw-se{bottom:0;right:0;width:12px;height:12px;cursor:nwse-resize}
    .mw-ne{top:0;right:0;width:12px;height:12px;cursor:nesw-resize}
    .mw-sw{bottom:0;left:0;width:12px;height:12px;cursor:nesw-resize}
    .mw-entete{
      display:flex;align-items:center;gap:8px;padding:10px 12px;background:var(--navy);color:#fff;flex-shrink:0;
    }
    .mw-titre{font-weight:700;font-size:var(--fs-md);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .mw-entete-actions{display:flex;gap:2px}
    .mw-icon-btn{
      background:none;border:none;color:#fff;cursor:pointer;font-size:var(--fs-lg);width:26px;height:26px;
      border-radius:6px;display:flex;align-items:center;justify-content:center;
    }
    .mw-icon-btn:hover{background:rgba(255,255,255,.15)}
    .mw-liste{flex:1;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:2px}
    .mw-vide{color:var(--grey);font-size:var(--fs-base);padding:14px;text-align:center}
    /* 12/10/2026 — même constat que l'écran plein page : sans trait, les
       conversations se confondaient les unes avec les autres. */
    .mw-conv{
      display:flex;align-items:center;gap:2px;position:relative;
      background:none;border:none;border-bottom:1px solid var(--line);
      border-radius:8px;padding:4px 4px 6px 10px;width:100%;
    }
    .mw-conv:last-child{border-bottom:none}
    .mw-conv:hover{background:var(--light)}
    .mw-conv-corps{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;background:none;border:none;padding:6px 0;cursor:pointer;flex:1;min-width:0}
    /* 12/10/2026 — avatar type WhatsApp, même principe que l'écran plein
       page (initiales + couleur déterministe, icône générique pour un
       groupe), tailles réduites pour le format compact du widget. */
    .mw-avatar{
      width:30px;height:30px;border-radius:50%;flex-shrink:0;
      display:flex;align-items:center;justify-content:center;
      font-size:9px;font-weight:700;color:#fff;letter-spacing:.2px;
    }
    .mw-avatar-groupe{background:var(--slate);font-size:var(--fs-base);letter-spacing:0}
    .mw-entete .mw-avatar{width:24px;height:24px;font-size:8px}
    .mw-conv-titre{font-weight:600;font-size:var(--fs-base)}
    .mw-conv-apercu{font-size:var(--fs-sm);color:var(--grey);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
    .mw-conv-badge{position:absolute;top:8px;right:34px;background:var(--gold);color:#1b2436;font-size:var(--fs-2xs);font-weight:700;padding:1px 6px;border-radius:999px}
    .mw-conv-masquee{flex-direction:row;align-items:center;justify-content:space-between;padding:8px 10px}
    .mw-lien{background:none;border:none;color:var(--slate);text-decoration:underline;cursor:pointer;padding:0}

    /* Menu "⋮" discret (13/09/2026) — même esprit que l'écran plein page. */
    .mw-conv-menu-btn{background:none;border:none;color:var(--grey);font-size:var(--fs-md);line-height:1;cursor:pointer;padding:4px 6px;border-radius:6px;opacity:.35;flex-shrink:0}
    .mw-conv:hover .mw-conv-menu-btn, .mw-conv-menu-btn:focus-visible{opacity:1}
    .mw-conv-menu-btn:hover{background:rgba(0,0,0,.08)}
    /* position:fixed (pas absolute) : .mw-panneau a overflow:hidden et
       .mw-liste overflow-y:auto — un menu imbriqué s'y ferait couper net,
       même bug/correctif que l'écran plein page (voir messagerie.component.ts). */
    .mw-conv-menu{position:fixed;z-index:1000;min-width:140px;background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:0 6px 18px rgba(0,0,0,.16);padding:4px;display:flex;flex-direction:column}
    .mw-conv-menu-item{background:none;border:none;text-align:left;padding:7px 9px;border-radius:6px;font-size:var(--fs-sm);color:#1b2436;cursor:pointer;white-space:nowrap}
    .mw-conv-menu-item:hover{background:var(--light)}
    .mw-conv-menu-item-danger{color:#b23b3b}
    .mw-nouvelle{display:flex;flex-direction:column;gap:6px;padding:10px;border-bottom:1px solid var(--line);flex-shrink:0}
    .mw-messages{flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:10px}
    .mw-msg{display:flex;flex-direction:column;gap:2px;max-width:80%;background:var(--light);border-radius:10px;padding:6px 10px}
    .mw-msg.moi{align-self:flex-end;background:var(--navy);color:#fff}
    .mw-msg-auteur{font-size:var(--fs-2xs);font-weight:700;color:var(--gold)}
    .mw-msg.moi .mw-msg-auteur{color:#e8c893}
    .mw-msg-contenu{font-size:var(--fs-base);white-space:pre-wrap;word-break:break-word}
    .mw-msg-heure{font-size:var(--fs-2xs);color:var(--grey);align-self:flex-end}
    .mw-msg.moi .mw-msg-heure{color:#cfd6e3}
    .mw-saisie{display:flex;gap:6px;padding:8px;border-top:1px solid var(--line);flex-shrink:0}
    .mw-input{border:1px solid var(--line);border-radius:8px;padding:7px 9px;font-size:var(--fs-base);width:100%}
    .mw-saisie .mw-input{flex:1}
    .mw-zone{resize:none;min-height:34px;max-height:120px;field-sizing:content;font-family:inherit}
    .mw-btn{background:var(--gold);color:#1b2436;border:none;border-radius:8px;padding:7px 12px;font-weight:600;font-size:var(--fs-base);cursor:pointer;white-space:nowrap}
    .mw-btn:disabled{opacity:.6;cursor:not-allowed}
    .mw-point{display:inline-block;width:8px;height:8px;border-radius:50%;background:#4caf7d;margin-right:5px;flex-shrink:0}
    .mw-point-off{background:#9aa5b1}
    .mw-plus-anciens{align-self:center;background:none;border:none;color:var(--slate);text-decoration:underline;font-size:var(--fs-sm);cursor:pointer;padding:4px;margin-bottom:4px}
    .mw-frappe{font-size:var(--fs-xs);color:var(--grey);font-style:italic;margin:0;padding:0 2px}
    .mw-msg.important{border:1px solid #e08a8a}
    .mw-tag-important{color:#b23b3b;margin-left:3px}
    .mw-important-btn{color:var(--grey);opacity:.75}
    .mw-important-btn.actif{color:#ff8a8a;opacity:1}
    .mw-msg-supprime{font-style:italic;color:var(--grey)}
    .mw-msg.moi .mw-msg-supprime{color:#cfd6e3}
    .mw-msg-supprimer{background:none;border:none;cursor:pointer;margin-left:5px;font-size:var(--fs-2xs);color:inherit;opacity:.35;padding:0 2px}
    .mw-msg:hover .mw-msg-supprimer{opacity:.85}
    .mw-msg-supprimer:hover{opacity:1}
    .mw-msg-tache{background:none;border:none;cursor:pointer;margin-left:5px;font-size:var(--fs-2xs);opacity:.35;padding:0 2px}
    .mw-msg:hover .mw-msg-tache{opacity:.85}
    .mw-msg-tache:hover{opacity:1}
    @media (max-width: 420px){
      .mw-panneau{right:12px;left:12px;width:auto;bottom:82px}
      .mw-bulle{right:16px;bottom:16px}
    }
  `],
})
export class MessagerieWidgetComponent implements OnInit {
  private readonly api = inject(ApiService);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly messagerie = inject(MessagerieService);

  readonly ouvert = signal(false);

  // Fenêtre libre (09/11/2026) : déplaçable par l'en-tête, étirable par les 4 côtés
  // et les 4 coins ; taille et position mémorisées dans le navigateur. Tant que
  // gauche/haut sont null, le panneau reste ancré en bas à droite (position d'origine).
  private static readonly TAILLE_ORIGINE = { l: 340, h: 460 };
  private static readonly TAILLE_GRANDE = { l: 520, h: 640 };
  private static readonly MIN = { l: 300, h: 380 };
  private static readonly CLE_TAILLE = 'juria.messagerie.fenetre';
  private readonly memo = this.fenetreMemorisee();
  readonly largeur = signal(this.memo.l);
  readonly hauteur = signal(this.memo.h);
  readonly gauche = signal<number | null>(this.memo.x);
  readonly haut = signal<number | null>(this.memo.y);
  readonly estAgrandi = signal(this.memo.l > 400 || this.memo.h > 520);

  private fenetreMemorisee(): { l: number; h: number; x: number | null; y: number | null } {
    const o = MessagerieWidgetComponent.TAILLE_ORIGINE;
    try {
      const v = JSON.parse(localStorage.getItem(MessagerieWidgetComponent.CLE_TAILLE) || 'null');
      if (v && Number.isFinite(v.l) && Number.isFinite(v.h)) {
        const place = Number.isFinite(v.x) && Number.isFinite(v.y);
        return { l: v.l, h: v.h, x: place ? v.x : null, y: place ? v.y : null };
      }
    } catch { /* stockage indisponible : position d'origine */ }
    return { l: o.l, h: o.h, x: null, y: null };
  }

  private memoriserFenetre(): void {
    try {
      localStorage.setItem(MessagerieWidgetComponent.CLE_TAILLE,
        JSON.stringify({ l: this.largeur(), h: this.hauteur(), x: this.gauche(), y: this.haut() }));
    } catch { /* ignoré */ }
  }

  /** Remet la fenêtre entièrement visible (écran redimensionné, position mémorisée trop loin). */
  @HostListener('window:resize')
  recadrer(): void {
    const m = MessagerieWidgetComponent.MIN;
    const l = Math.min(Math.max(this.largeur(), m.l), Math.max(m.l, window.innerWidth));
    const h = Math.min(Math.max(this.hauteur(), m.h), Math.max(m.h, window.innerHeight));
    this.largeur.set(l); this.hauteur.set(h);
    if (this.gauche() !== null && this.haut() !== null) {
      this.gauche.set(Math.min(Math.max(this.gauche()!, 0), Math.max(0, window.innerWidth - l)));
      this.haut.set(Math.min(Math.max(this.haut()!, 0), Math.max(0, window.innerHeight - h)));
    } else {
      // ancrée en bas à droite : ne doit pas déborder par le haut (bas = 88 px)
      this.hauteur.set(Math.min(h, Math.max(m.h, window.innerHeight - 88 - 8)));
    }
    this.estAgrandi.set(this.largeur() > 400 || this.hauteur() > 520);
  }

  basculerTaille(): void {
    const t = this.estAgrandi() ? MessagerieWidgetComponent.TAILLE_ORIGINE : MessagerieWidgetComponent.TAILLE_GRANDE;
    this.largeur.set(t.l); this.hauteur.set(t.h);
    this.gauche.set(null); this.haut.set(null); // retour à l'ancrage d'origine
    this.recadrer();
    this.memoriserFenetre();
  }

  private rectPanneau(ev: PointerEvent): DOMRect | null {
    const el = (ev.target as HTMLElement).closest('.mw-panneau');
    return el ? el.getBoundingClientRect() : null;
  }

  private suivre(bouger: (e: PointerEvent) => void): void {
    const fin = () => {
      window.removeEventListener('pointermove', bouger);
      window.removeEventListener('pointerup', fin);
      window.removeEventListener('pointercancel', fin);
      this.memoriserFenetre();
    };
    window.addEventListener('pointermove', bouger);
    window.addEventListener('pointerup', fin);
    window.addEventListener('pointercancel', fin);
  }

  /** Déplacement par l'en-tête (hors boutons). */
  debutDeplacement(ev: PointerEvent): void {
    if ((ev.target as HTMLElement).closest('button')) return;
    const r = this.rectPanneau(ev);
    if (!r) return;
    ev.preventDefault();
    const x0 = ev.clientX, y0 = ev.clientY;
    this.suivre((e) => {
      this.gauche.set(Math.round(Math.min(Math.max(r.left + e.clientX - x0, 0), Math.max(0, window.innerWidth - r.width))));
      this.haut.set(Math.round(Math.min(Math.max(r.top + e.clientY - y0, 0), Math.max(0, window.innerHeight - r.height))));
      this.largeur.set(Math.round(r.width)); this.hauteur.set(Math.round(r.height));
    });
  }

  /** Étirement par un côté (n/s/e/w) ou un coin (nw/ne/sw/se). */
  debutEtirement(ev: PointerEvent, cote: string): void {
    const r = this.rectPanneau(ev);
    if (!r) return;
    ev.preventDefault();
    ev.stopPropagation();
    const m = MessagerieWidgetComponent.MIN;
    const x0 = ev.clientX, y0 = ev.clientY;
    this.suivre((e) => {
      const dx = e.clientX - x0, dy = e.clientY - y0;
      let L = r.left, T = r.top, R = r.right, B = r.bottom;
      if (cote.includes('w')) L = Math.max(0, Math.min(r.left + dx, R - m.l));
      if (cote.includes('e')) R = Math.min(window.innerWidth, Math.max(r.right + dx, L + m.l));
      if (cote.includes('n')) T = Math.max(0, Math.min(r.top + dy, B - m.h));
      if (cote.includes('s')) B = Math.min(window.innerHeight, Math.max(r.bottom + dy, T + m.h));
      this.gauche.set(Math.round(L)); this.haut.set(Math.round(T));
      this.largeur.set(Math.round(R - L)); this.hauteur.set(Math.round(B - T));
      this.estAgrandi.set(this.largeur() > 400 || this.hauteur() > 520);
    });
  }

  readonly vue = signal<'liste' | 'fil'>('liste');
  readonly utilisateurs = signal<any[]>([]);
  readonly afficherNouvelle = signal(false);
  // 26/09/2026 — audit doublons : garde anti-double-clic, même correctif
  // que messagerie.component.ts (écran plein page).
  readonly creationEnCours = signal(false);
  readonly afficherMasquees = signal(false);
  readonly conversationsMasquees = signal<Conversation[]>([]);
  readonly menuOuvertId = signal<string | null>(null);
  readonly menuPos = signal<{ top: number; left: number } | null>(null);
  participantsChoisis: string[] = [];
  titreChoisi = '';
  brouillon = '';
  /** Drapeau posé sur le PROCHAIN message envoyé (13/09/2026) — remis à false après envoi. */
  important = false;

  // Masqué sur l'écran /messagerie lui-même — redondant d'afficher la bulle
  // par-dessus la page qui fait déjà la même chose en plus grand.
  readonly visible = signal(!this.router.url.startsWith('/messagerie'));

  // 🐛 12/10/2026 (audit messagerie — « fluidité fenêtre isolée ») : aucun
  // défilement automatique n'existait — ouvrir une conversation ou recevoir
  // un message laissait la vue là où elle était, obligeant à faire défiler
  // manuellement à chaque fois. `#zoneMessages` dans le template n'était
  // jusqu'ici référencé par aucun `@ViewChild`, signe d'une implémentation
  // commencée puis jamais terminée. Comportement visé : toujours défiler
  // tout en bas à la première ouverture, et seulement si on y est déjà
  // (lecture du dernier message) pour un nouveau message — jamais si on
  // est remonté lire l'historique. "Charger les messages précédents"
  // préserve la position de lecture (compense la hauteur ajoutée en haut).
  @ViewChild('zoneMessages') private zoneMessagesRef?: ElementRef<HTMLDivElement>;
  private premierChargement = false;
  private enChargementAnciens = false;
  private hauteurAvantChargementAnciens = 0;

  private readonly injector = inject(Injector);

  constructor() {
    // afterNextRender (pas queueMicrotask) — sans zone.js, un microtask
    // peut s'exécuter avant qu'Angular n'ait fini d'appliquer au DOM le
    // changement déclenché par ce même signal ; `scrollHeight` lu trop tôt
    // était alors encore celui d'AVANT l'ajout des messages (mesuré faux
    // de plusieurs centaines de pixels lors de la vérification). Garantit
    // que le DOM est à jour avant de mesurer/positionner le défilement.
    // ⚠️ `afterNextRender` exige un contexte d'injection — invalide tel
    // quel depuis l'intérieur du callback d'un `effect()` (NG0203, trouvé
    // en vérifiant visuellement) — `runInInjectionContext` le rétablit.
    effect(() => {
      this.messagerie.messagesActifs();
      runInInjectionContext(this.injector, () => afterNextRender(() => this.ajusterDefilement()));
    });
  }

  private ajusterDefilement(): void {
    const el = this.zoneMessagesRef?.nativeElement;
    if (!el) return;
    // Même correctif que l'écran plein page : un fil encore vide ne doit
    // jamais consommer "premierChargement" (voir son commentaire détaillé).
    if (!this.messagerie.messagesActifs().length) return;
    if (this.enChargementAnciens) {
      el.scrollTop += el.scrollHeight - this.hauteurAvantChargementAnciens;
      this.enChargementAnciens = false;
      return;
    }
    const presDuBas = el.scrollHeight - el.scrollTop - el.clientHeight < 150;
    if (this.premierChargement || presDuBas) {
      el.scrollTop = el.scrollHeight;
      this.premierChargement = false;
    }
  }

  chargerPlusAnciens(): void {
    const el = this.zoneMessagesRef?.nativeElement;
    this.enChargementAnciens = true;
    this.hauteurAvantChargementAnciens = el?.scrollHeight ?? 0;
    this.messagerie.chargerMessagesPlusAnciens();
  }

  ngOnInit(): void {
    this.router.events.subscribe((ev) => {
      if (ev instanceof NavigationEnd) {
        this.visible.set(!ev.urlAfterRedirects.startsWith('/messagerie'));
        // 🐛 12/10/2026 (audit messagerie) — masquer directement le panneau
        // ici (`ouvert.set(false)`) sans passer par fermer() oubliait de
        // remettre conversationActiveId à null : un message arrivant par
        // la suite pour cette conversation, désormais invisible, était
        // alors marqué "lu" silencieusement (voir MessagerieService.
        // recevoirMessage) — même bug que celui corrigé le 13/09/2026 pour
        // le clic sur la bulle, réintroduit ici via la navigation.
        if (!this.visible()) this.fermer();
      }
    });
    this.chargerUtilisateurs();
    // Présence (13/09/2026) : `en_ligne` est un champ calculé côté serveur
    // à l'instant de la requête (voir utilisateurs.js) — un seul chargement
    // au démarrage figerait le statut de chacun pour toute la session.
    // Rafraîchi périodiquement plutôt que diffusé en direct par le bus
    // (aurait demandé un nouveau concept de diffusion « à tout le cabinet »
    // dans messagerie-bus.js, disproportionné pour 16 personnes) — ce
    // widget vit aussi longtemps que la session, pas de nettoyage requis.
    setInterval(() => this.chargerUtilisateurs(), 25000);
  }

  private chargerUtilisateurs(): void {
    this.api.utilisateurs(null).subscribe({ next: (u) => this.utilisateurs.set(u.filter((x: any) => !ROLES_LIMITES.includes(x.role))) });
  }

  moi(): string | undefined {
    return this.auth.utilisateur()?.id;
  }

  titreAffiche(c: Conversation): string {
    if (c.titre) return c.titre;
    return c.autres_participants?.join(', ') || 'Conversation';
  }

  titreActif(): string {
    const id = this.messagerie.conversationActiveId();
    const c = this.messagerie.conversations().find((x) => x.id === id);
    return c ? this.titreAffiche(c) : 'Conversation';
  }

  conversationActive(): Conversation | undefined {
    const id = this.messagerie.conversationActiveId();
    return this.messagerie.conversations().find((x) => x.id === id);
  }

  // 12/10/2026 — même règle que l'écran plein page, voir son commentaire.
  estGroupe(c: Conversation): boolean {
    return (c.autres_participants?.length ?? 0) > 1;
  }

  conversationActiveEstGroupe(): boolean {
    const c = this.conversationActive();
    return c ? this.estGroupe(c) : false;
  }

  // Avatar type WhatsApp (12/10/2026, demande utilisateur) — même logique
  // que l'écran plein page, voir son commentaire détaillé.
  private readonly PALETTE_AVATAR = ['#B08D57', '#2E7DC2', '#1D6434', '#5B1B1D', '#6b4fa0', '#c0634a', '#3a7d7d', '#8a6d1f'];

  // 12/10/2026 — code utilisateur plutôt que des initiales calculées, voir
  // le commentaire détaillé dans messagerie.component.ts (collision réelle
  // trouvée sur l'effectif actuel).
  avatarInitiales(c: Conversation): string {
    const code = c.autres_participants_codes?.[0];
    if (code) return code.toUpperCase();
    const nom = (c.autres_participants?.[0] || '').trim();
    const mots = nom.split(/\s+/).filter(Boolean);
    if (!mots.length) return '?';
    if (mots.length === 1) return mots[0][0].toUpperCase();
    return (mots[0][0] + mots[mots.length - 1][0]).toUpperCase();
  }

  avatarCouleur(c: Conversation): string {
    const cle = c.autres_participants_ids?.[0] || c.id;
    let h = 0;
    for (let i = 0; i < cle.length; i++) h = (h * 31 + cle.charCodeAt(i)) >>> 0;
    return this.PALETTE_AVATAR[h % this.PALETTE_AVATAR.length];
  }

  // Présence (13/09/2026) : affichée uniquement pour une conversation à
  // deux (le seul cas où « en ligne » a un sens univoque) — null pour un
  // groupe, pas affiché plutôt que trompeur.
  enLigneConversation(c: Conversation): boolean | null {
    const ids = c.autres_participants_ids;
    if (!ids || ids.length !== 1) return null;
    return this.utilisateurs().find((u) => u.id === ids[0])?.en_ligne ?? null;
  }

  enLigneConversationActive(): boolean | null {
    const id = this.messagerie.conversationActiveId();
    const c = this.messagerie.conversations().find((x) => x.id === id);
    return c ? this.enLigneConversation(c) : null;
  }

  // Indicateur de frappe : prévient l'autre participant à chaque saisie,
  // throttlé côté service (au plus une fois toutes les ~3s).
  onSaisie(): void {
    const id = this.messagerie.conversationActiveId();
    if (id) this.messagerie.signalerFrappe(id);
  }

  // 🐛 Bug trouvé et corrigé le 13/09/2026 (audit demandé par l'utilisateur,
  // « la messagerie réduite en bas semble ne pas opérer ») : cliquer sur la
  // bulle pour FERMER le panneau (le geste le plus naturel — pas la petite
  // croix ✕) ne réinitialisait ni `vue` ni `conversationActiveId`. Résultat
  // silencieux et invisible : tout message reçu ensuite pour cette même
  // conversation était marqué "vu" par erreur (voir le commentaire de
  // MessagerieService.recevoirMessage, déjà correct pour fermer() mais
  // jamais appliqué ici) — aucun badge, aucune pastille, rien à l'écran,
  // exactement ce qui ressemble à « la messagerie ne fonctionne plus ».
  // Reproduit puis corrigé en faisant de la fermeture par la bulle un appel
  // strict à fermer() (même nettoyage dans les deux cas), au lieu d'un
  // simple bascule du booléen `ouvert`.
  basculer(): void {
    if (this.ouvert()) {
      this.fermer();
    } else {
      this.recadrer();
      this.ouvert.set(true);
      this.messagerie.rafraichirConversations();
    }
  }

  fermer(): void {
    this.ouvert.set(false);
    this.vue.set('liste');
    // Sans ce reset, un message qui arrive pour cette conversation pendant
    // que le panneau est fermé serait marqué "vu" par erreur (voir
    // MessagerieService.recevoirMessage — ne compte pas en non-lu tant que
    // conversationActiveId pointe encore dessus).
    this.messagerie.conversationActiveId.set(null);
  }

  ouvrir(c: Conversation): void {
    this.premierChargement = true;
    this.messagerie.ouvrirConversation(c.id);
    this.chargerUtilisateurs();
    this.vue.set('fil');
  }

  retourListe(): void {
    this.vue.set('liste');
    this.messagerie.conversationActiveId.set(null);
  }

  ouvrirPageComplete(): void {
    this.fermer();
    this.router.navigate(['/messagerie']);
  }

  creer(): void {
    this.creationEnCours.set(true);
    this.messagerie.creerConversation(this.participantsChoisis, this.titreChoisi).subscribe({
      next: (c) => {
        this.creationEnCours.set(false);
        this.afficherNouvelle.set(false);
        this.participantsChoisis = [];
        this.titreChoisi = '';
        this.messagerie.rafraichirConversations();
        this.ouvrir(c);
      },
      error: () => this.creationEnCours.set(false),
    });
  }

  // Entrée envoie ; Maj+Entrée insère un retour à la ligne.
  surEntree(ev: Event): void {
    if ((ev as KeyboardEvent).shiftKey) return;
    ev.preventDefault();
    this.envoyer();
  }

  envoyer(): void {
    const contenu = this.brouillon.trim();
    const id = this.messagerie.conversationActiveId();
    if (!contenu || !id) return;
    this.brouillon = '';
    const important = this.important;
    this.important = false;
    this.messagerie.envoyerMessage(id, contenu, important).subscribe({
      next: (m) => this.messagerie.ajouterMessageLocalementSiAbsent(m),
    });
  }

  // Masquer/archiver/supprimer (13/09/2026) : mêmes actions, mêmes règles
  // que l'écran plein page — voir messagerie.component.ts pour le détail.
  basculerMenu(id: string, ev: Event): void {
    ev.stopPropagation();
    if (this.menuOuvertId() === id) { this.menuOuvertId.set(null); return; }
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    this.menuPos.set({ top: rect.bottom + 4, left: Math.max(8, rect.right - 146) });
    this.menuOuvertId.set(id);
  }

  @HostListener('document:click')
  fermerMenu(): void {
    this.menuOuvertId.set(null);
  }

  conversationParId(id: string): Conversation | undefined {
    return this.messagerie.conversations().find((c) => c.id === id);
  }

  basculerMasquees(): void {
    this.afficherMasquees.update((v) => !v);
    if (this.afficherMasquees()) this.chargerMasquees();
  }

  private chargerMasquees(): void {
    this.messagerie.conversationsMasquees().subscribe({ next: (c) => this.conversationsMasquees.set(c) });
  }

  private fermerSiActive(c: Conversation): void {
    if (this.messagerie.conversationActiveId() === c.id) this.retourListe();
  }

  masquer(c: Conversation): void {
    this.messagerie.masquerConversation(c.id).subscribe({
      next: () => { this.fermerSiActive(c); this.messagerie.rafraichirConversations(); },
    });
  }

  archiver(c: Conversation): void {
    this.messagerie.archiverConversation(c.id).subscribe({
      next: () => { this.fermerSiActive(c); this.messagerie.rafraichirConversations(); },
    });
  }

  supprimer(c: Conversation): void {
    if (!confirm(`Supprimer « ${this.titreAffiche(c)} » ? L'historique déjà échangé disparaîtra de votre côté (les autres participants gardent tout).`)) return;
    this.messagerie.supprimerConversation(c.id).subscribe({
      next: () => { this.fermerSiActive(c); this.messagerie.rafraichirConversations(); },
    });
  }

  afficherConversation(c: Conversation): void {
    this.messagerie.afficherConversation(c.id).subscribe({
      next: () => { this.chargerMasquees(); this.messagerie.rafraichirConversations(); },
    });
  }

  supprimerMessage(messageId: string): void {
    const id = this.messagerie.conversationActiveId();
    if (!id) return;
    this.messagerie.supprimerMessage(id, messageId).subscribe({
      next: () => this.messagerie.retirerMessageLocalement(messageId),
    });
  }

  // 12/10/2026 — Renommer (audit messagerie, « titre conversation »).
  renommer(): void {
    const id = this.messagerie.conversationActiveId();
    if (!id) return;
    const nouveau = prompt('Nouveau titre de la conversation (laisser vide pour revenir aux noms des participants) :', this.titreActif());
    if (nouveau === null) return;
    this.messagerie.renommerConversation(id, nouveau.trim() || null).subscribe({
      next: () => this.messagerie.rafraichirConversations(),
    });
  }

  // 10/10/2026 — "Transformer en tâche" (Bloc C du diagnostic instruction
  // avocat -> collaborateur), même patron que messagerie.component.ts.
  dossierActif(): { id: string; numero: string | null } | null {
    const id = this.messagerie.conversationActiveId();
    const c = this.messagerie.conversations().find((x) => x.id === id);
    return c?.dossier_id ? { id: c.dossier_id, numero: c.dossier_numero } : null;
  }

  transformerEnTache(m: Message): void {
    const d = this.dossierActif();
    if (!d) return;
    const titre = (m.contenu || '').length > 80 ? m.contenu!.slice(0, 80) + '…' : (m.contenu || '');
    this.router.navigate(['/plan-action'], { queryParams: { dossier: d.id, dossierLabel: d.numero, titre } });
  }
}
