import { CanActivateChildFn, CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { AuthService } from './auth.service';
import { ECRANS_ROLES_LIMITES } from './roles';

export const authGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (auth.estConnecte) return true;
  router.navigate(['/login']);
  return false;
};

// Un compte à périmètre fermé est ramené sur Administratif & RH depuis tout autre écran.
export const perimetreGuard: CanActivateChildFn = (_route, etat) => {
  const auth = inject(AuthService);
  const chemin = etat.url.split(/[?#]/)[0];
  if (!auth.limite || ECRANS_ROLES_LIMITES.includes(chemin)) return true;
  return inject(Router).createUrlTree(['/cabinet']);
};
