// Devises proposées pour le montant d'honoraires convenu (table `devises` du schéma). FCFA par défaut.
export const DEVISES_HONORAIRES: { code: string; libelle: string }[] = [
  { code: 'XOF', libelle: 'FCFA' },
  { code: 'EUR', libelle: 'EUR (euro)' },
  { code: 'USD', libelle: 'USD (dollar)' },
  { code: 'GBP', libelle: 'GBP (livre sterling)' },
];

export const libelleDevise = (code?: string | null): string => (!code || code === 'XOF' ? 'FCFA' : code);

export interface TauxChange { devise_code: string; taux: number; date: string | null; fixe?: boolean; source?: string }

const JOUR = 86400000;
export const SEUIL_TAUX_ANCIEN_JOURS = 30;
export const ancienneteJours = (date: string | null | undefined): number | null =>
  date ? Math.floor((Date.now() - Date.parse(String(date).slice(0, 10) + 'T00:00:00Z')) / JOUR) : null;
const dateFr = (d: string): string => d.slice(0, 10).split('-').reverse().join('/');

// Équivalent indicatif en FCFA : l'euro à parité fixe ; le dollar et la livre d'après le dernier taux connu (avec sa date).
// Le résultat accompagne toujours son origine, jamais un chiffre sans source.
export interface EquivalentFcfa { fcfa: number | null; texte: string; ancien: boolean }
export const equivalentIndicatif = (montant: number | null | undefined, code: string | null | undefined, taux: TauxChange[]): EquivalentFcfa | null => {
  if (!montant || !code || code === 'XOF') return null;
  const t = taux.find((x) => x.devise_code === code);
  if (!t) return { fcfa: null, texte: 'aucun taux enregistré', ancien: false };
  const fcfa = Math.round(Number(montant) * t.taux);
  const montrer = fcfa.toLocaleString('fr-FR');
  if (t.fixe) return { fcfa, texte: `≈ ${montrer} FCFA, parité fixe`, ancien: false };
  const age = ancienneteJours(t.date);
  return { fcfa, texte: `≈ ${montrer} FCFA, taux ${t.taux.toLocaleString('fr-FR')} du ${t.date ? dateFr(t.date) : '—'}`, ancien: age !== null && age > SEUIL_TAUX_ANCIEN_JOURS };
};

// Équivalent indicatif en FCFA, seulement pour l'euro (parité fixe 655,957) ; conservé pour les écrans sans liste de taux.
export const equivalentFcfa = (montant: number | null | undefined, code?: string | null): number | null =>
  code === 'EUR' && montant ? Math.round(Number(montant) * 655.957) : null;
