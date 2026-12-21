// Devises proposées pour le montant d'honoraires convenu (table `devises` du schéma). FCFA par défaut.
export const DEVISES_HONORAIRES: { code: string; libelle: string }[] = [
  { code: 'XOF', libelle: 'FCFA' },
  { code: 'EUR', libelle: 'EUR (euro)' },
  { code: 'USD', libelle: 'USD (dollar)' },
  { code: 'GBP', libelle: 'GBP (livre sterling)' },
];

export const libelleDevise = (code?: string | null): string => (!code || code === 'XOF' ? 'FCFA' : code);

// Équivalent indicatif en FCFA, seulement pour l'euro (parité fixe 655,957) ; les autres devises flottent.
export const equivalentFcfa = (montant: number | null | undefined, code?: string | null): number | null =>
  code === 'EUR' && montant ? Math.round(Number(montant) * 655.957) : null;
