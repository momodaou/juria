import { Routes } from '@angular/router';
import { authGuard, perimetreGuard } from './core/auth.guard';

export const routes: Routes = [
  {
    path: 'login',
    loadComponent: () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 'mot-de-passe-oublie',
    loadComponent: () =>
      import('./pages/mot-de-passe-oublie/mot-de-passe-oublie.component').then((m) => m.MotDePasseOublieComponent),
  },
  {
    path: 'reinitialiser-mot-de-passe',
    loadComponent: () =>
      import('./pages/reinitialiser-mot-de-passe/reinitialiser-mot-de-passe.component').then(
        (m) => m.ReinitialiserMotDePasseComponent
      ),
  },
  {
    path: '',
    canActivate: [authGuard],
    canActivateChild: [perimetreGuard],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'cockpit' },
      {
        path: 'cockpit',
        loadComponent: () => import('./pages/cockpit/cockpit.component').then((m) => m.CockpitComponent),
      },
      {
        path: 'dossiers',
        loadComponent: () => import('./pages/dossiers/dossiers.component').then((m) => m.DossiersComponent),
      },
      {
        path: 'dossiers/:id',
        loadComponent: () =>
          import('./pages/dossier-detail/dossier-detail.component').then((m) => m.DossierDetailComponent),
      },
      {
        path: 'clients',
        loadComponent: () => import('./pages/clients/clients.component').then((m) => m.ClientsComponent),
      },
      {
        path: 'clients/:id',
        loadComponent: () =>
          import('./pages/client-detail/client-detail.component').then((m) => m.ClientDetailComponent),
      },
      {
        path: 'ouverture',
        loadComponent: () => import('./pages/ouverture/ouverture.component').then((m) => m.OuvertureComponent),
      },
      {
        path: 'notifications',
        loadComponent: () => import('./pages/notifications/notifications.component').then((m) => m.NotificationsComponent),
      },
      {
        path: 'conflits',
        loadComponent: () => import('./pages/conflits/conflits.component').then((m) => m.ConflitsComponent),
      },
      {
        path: 'echeancier',
        loadComponent: () => import('./pages/echeancier/echeancier.component').then((m) => m.EcheancierComponent),
      },
      {
        path: 'role-audience',
        loadComponent: () =>
          import('./pages/role-audience/role-audience.component').then((m) => m.RoleAudienceComponent),
      },
      {
        path: 'courrier',
        loadComponent: () => import('./pages/courrier/courrier.component').then((m) => m.CourrierComponent),
      },
      {
        path: 'courrier/acte-audience',
        loadComponent: () => import('./pages/courrier/acte-audience.component').then((m) => m.ActeAudienceComponent),
      },
      {
        path: 'courrier/acte-audience/:id/corriger',
        loadComponent: () => import('./pages/courrier/acte-audience-corriger.component').then((m) => m.ActeAudienceCorrigerComponent),
      },
      {
        path: 'courrier/acte-audience/:id',
        loadComponent: () => import('./pages/courrier/acte-audience-suite.component').then((m) => m.ActeAudienceSuiteComponent),
      },
      {
        path: 'courrier/rediger',
        loadComponent: () => import('./pages/courrier/redaction.component').then((m) => m.RedactionCourrierComponent),
      },
      {
        path: 'courrier/rediger/:id',
        loadComponent: () => import('./pages/courrier/redaction.component').then((m) => m.RedactionCourrierComponent),
      },
      {
        path: 'actes',
        loadComponent: () => import('./pages/actes/actes.component').then((m) => m.ActesComponent),
      },
      {
        path: 'biblio',
        loadComponent: () => import('./pages/biblio/biblio.component').then((m) => m.BiblioComponent),
      },
      {
        path: 'plan-action',
        loadComponent: () =>
          import('./pages/plan-action/plan-action.component').then((m) => m.PlanActionComponent),
      },
      {
        path: 'depenses',
        loadComponent: () => import('./pages/depenses/depenses.component').then((m) => m.DepensesComponent),
      },
      {
        path: 'depenses/etat-charges',
        loadComponent: () => import('./pages/depenses/etat-charges.component').then((m) => m.EtatChargesComponent),
      },
      {
        path: 'fonds-tiers',
        loadComponent: () => import('./pages/fonds-tiers/fonds-tiers.component').then((m) => m.FondsTiersComponent),
      },
      {
        path: 'retrocessions',
        loadComponent: () =>
          import('./pages/retrocessions/retrocessions.component').then((m) => m.RetrocessionsComponent),
      },
      {
        path: 'acces',
        loadComponent: () => import('./pages/acces/acces.component').then((m) => m.AccesComponent),
      },
      {
        path: 'cabinet',
        loadComponent: () => import('./pages/cabinet/cabinet.component').then((m) => m.CabinetComponent),
      },
      {
        path: 'assistant-ia',
        loadComponent: () =>
          import('./pages/assistant-ia/assistant-ia.component').then((m) => m.AssistantIaComponent),
      },
      {
        path: 'portail-client',
        loadComponent: () =>
          import('./pages/portail-client/portail-client.component').then((m) => m.PortailClientComponent),
      },
      {
        path: 'mon-compte',
        loadComponent: () => import('./pages/mon-compte/mon-compte.component').then((m) => m.MonCompteComponent),
      },
      {
        path: 'facturation',
        loadComponent: () => import('./pages/facturation/facturation.component').then((m) => m.FacturationComponent),
      },
      {
        path: 'messagerie',
        loadComponent: () => import('./pages/messagerie/messagerie.component').then((m) => m.MessagerieComponent),
      },
    ],
  },
  { path: '**', redirectTo: '' },
];
