// 21/12/2026 — liste de mois pour les listes déroulantes. Safari n'affiche pas <input type="month"> comme un sélecteur (zone de texte à
// saisir à la main) : on propose donc les 18 derniers mois en clair (« décembre 2026 »), le mois en cours en premier.
export interface OptionMois { code: string; libelle: string }

export function libelleMois(ym: string): string {
  const [a, m] = ym.split('-').map(Number);
  if (!a || !m) return ym;
  const t = new Date(a, m - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** `courant` : valeur déjà choisie, ajoutée si elle sort de la plage ; `suivant` : propose aussi le mois prochain (dotation à l'avance). */
export function optionsMois(courant = '', suivant = false, nb = 18): OptionMois[] {
  const auj = new Date();
  const codes: string[] = [];
  for (let i = suivant ? -1 : 0; i < nb; i++) {
    const d = new Date(auj.getFullYear(), auj.getMonth() - i, 1);
    codes.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  if (courant && /^\d{4}-\d{2}$/.test(courant) && !codes.includes(courant)) codes.push(courant);
  return codes.map((code) => ({ code, libelle: libelleMois(code) }));
}
