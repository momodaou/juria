// JURIA — Libellés fixes de la facture en français et en anglais (21-23/12/2026).
// La version française est la seule valable ; la version anglaise est une « traduction de courtoisie »
// éditée à la demande du client, après confirmation par un utilisateur (voir facturePdf.js, routes/factures.js).

const MOIS_EN = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];

const FR = {
  titre: { facture: "NOTE D'HONORAIRES", note_de_frais: "NOTE DE FRAIS", avoir: "AVOIR" },
  courtoisie: null,
  numero: (n) => `N° ${n}`,
  lieuLe: (d) => `Bamako, le ${d}`,
  refOrigine: (n) => `Réf. d'origine : ${n}`,
  statut: (s) => `Statut : ${s}`,
  statuts: { brouillon: "Brouillon", emise: "Émise", partielle: "Partiellement réglée", payee: "Réglée", impayee: "Impayée", annulee: "ANNULÉE" },
  doit: "DOIT :",
  pourLeCompteDe: (n) => `Pour le compte de : ${n}`,
  suiviPar: "Dossier suivi par : ",
  objet: "Objet : ",
  refDossier: (n) => `Réf. dossier : ${n}`,
  honoraires: "Honoraires",
  modes: { forfait: "Forfait", temps_passe: "Temps passé", success_fee: "Success fee", abonnement: "Abonnement", consultation: "Consultation", autre: "Honoraires" },
  totalHonoraires: "Total honoraires HT",
  frais: "Frais",
  debours: "Débours avancés pour le client (hors TVA)",
  totalDebours: "Total débours",
  tvaNa: "TVA non applicable",
  tva: (t) => `TVA (${t} %)`,
  totalTtc: "TOTAL TTC",
  tvaNaMotif: (m) => `TVA non applicable : ${m}`,
  contrevaleur: (montant, devise, taux) => `Contre-valeur FCFA : ${montant} XOF (taux verrouillé à l'émission : 1 ${devise} = ${taux} XOF)`,
  equivalentLibelle: "Équivalent en FCFA",
  tauxApplique: (devise, taux) => `Taux appliqué, verrouillé à l'émission : 1 ${devise} = ${taux} XOF`,
  arretee: (titre, phrase, point) => `Arrêtée la présente ${titre.toLowerCase()} à la somme de ${phrase}${point ? "." : ""}`,
  soitEquivalent: (phrase) => `soit l'équivalent de ${phrase}`,
  soitEquivalentCfa: (phrase) => `soit l'équivalent en Francs CFA de ${phrase}`,
  reglement: "Pour votre aimable règlement.",
  mention: (m) => `Mention : ${m}`,
  regle: (a, devise) => `Réglé à ce jour : ${a} ${devise}`,
  resteDu: (a, devise) => ` — Reste dû : ${a} ${devise}`,
  infosPaiement: "Informations de paiement",
  referencesVirement: "Prière d'indiquer les références de la facture sur l'ordre de virement.",
  nif: (nom, nif) => `NIF ${nom} : ${nif}`,
  cabinet: "cabinet",
  mobileMoney: "Mobile money",
  paiementMobile: "Paiement par mobile money :",
  codes: (b, g, n, c) => `Code banque : ${b}    Code guichet : ${g}    N° de compte : ${n}    Clé RIB : ${c}`,
  iban: "IBAN : ",
  bic: "BIC (SWIFT) : ",
  fmtLocale: "fr-FR",
};

const EN = {
  titre: { facture: "FEE NOTE", note_de_frais: "EXPENSE NOTE", avoir: "CREDIT NOTE" },
  courtoisie: "This is a courtesy translation. The French original prevails.",
  numero: (n) => `No. ${n}`,
  lieuLe: (d) => `Bamako, ${d}`,
  refOrigine: (n) => `Original ref.: ${n}`,
  statut: (s) => `Status: ${s}`,
  statuts: { brouillon: "Draft", emise: "Issued", partielle: "Partially paid", payee: "Paid", impayee: "Unpaid", annulee: "CANCELLED" },
  doit: "BILLED TO:",
  pourLeCompteDe: (n) => `On behalf of: ${n}`,
  suiviPar: "File handled by: ",
  objet: "Subject: ",
  refDossier: (n) => `File ref.: ${n}`,
  honoraires: "Fees",
  modes: { forfait: "Fixed fee", temps_passe: "Time spent", success_fee: "Success fee", abonnement: "Retainer", consultation: "Consultation", autre: "Fees" },
  totalHonoraires: "Total fees (excl. VAT)",
  frais: "Costs",
  debours: "Disbursements advanced on behalf of the client (VAT excluded)",
  totalDebours: "Total disbursements",
  tvaNa: "VAT not applicable",
  tva: (t) => `VAT (${t}%)`,
  totalTtc: "TOTAL (incl. VAT)",
  tvaNaMotif: (m) => `VAT not applicable: ${m}`,
  contrevaleur: (montant, devise, taux) => `FCFA equivalent: ${montant} XOF (rate locked at issue: 1 ${devise} = ${taux} XOF)`,
  equivalentLibelle: "Equivalent in CFA francs",
  tauxApplique: (devise, taux) => `Rate applied, locked at issue: 1 ${devise} = ${taux} XOF`,
  arretee: (titre, phrase, point) => `This ${titre.toLowerCase()} is closed at the sum of ${phrase}${point ? "." : ""}`,
  soitEquivalent: (phrase) => `i.e. the equivalent of ${phrase}`,
  soitEquivalentCfa: (phrase) => `i.e. the equivalent in CFA francs of ${phrase}`,
  reglement: "We kindly request your payment.",
  mention: (m) => `Note: ${m}`,
  regle: (a, devise) => `Paid to date: ${a} ${devise}`,
  resteDu: (a, devise) => ` — Balance due: ${a} ${devise}`,
  infosPaiement: "Payment information",
  referencesVirement: "Please quote the invoice reference on the transfer order.",
  nif: (nom, nif) => `Tax ID (NIF) ${nom}: ${nif}`,
  cabinet: "firm",
  mobileMoney: "Mobile money",
  paiementMobile: "Payment by mobile money:",
  codes: (b, g, n, c) => `Bank code: ${b}    Branch code: ${g}    Account no.: ${n}    RIB key: ${c}`,
  iban: "IBAN: ",
  bic: "BIC (SWIFT): ",
  fmtLocale: "en-GB",
};

// Date en toutes lettres à l'anglaise : « 21 December 2026 ».
function dateLettresEn(d) {
  if (!d) return "—";
  const dt = new Date(d);
  return `${dt.getDate()} ${MOIS_EN[dt.getMonth()]} ${dt.getFullYear()}`;
}

// --- Montant en toutes lettres (anglais) ---
const PETITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const DIZ = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function sousMille(n) {
  const out = [];
  if (n >= 100) { out.push(`${PETITS[Math.floor(n / 100)]} hundred`); n %= 100; if (n) out.push("and"); }
  if (n >= 20) { const u = n % 10; out.push(DIZ[Math.floor(n / 10)] + (u ? `-${PETITS[u]}` : "")); }
  else if (n > 0 || !out.length) out.push(PETITS[n]);
  return out.join(" ");
}
function nombreEnLettresEn(nb) {
  let n = Math.round(Number(nb) || 0);
  if (n === 0) return "zero";
  const tranches = [[1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];
  const mots = [];
  for (const [v, nom] of tranches) {
    if (n >= v) { mots.push(`${sousMille(Math.floor(n / v))} ${nom}`); n %= v; }
  }
  if (n > 0) {
    // « and » entre les tranches et un reste inférieur à 100 : « one thousand and five ».
    if (mots.length && n < 100) mots.push("and");
    mots.push(sousMille(n));
  }
  return mots.join(" ");
}
const LIBELLES_DEVISE_EN = { XOF: "CFA francs", EUR: "euros", USD: "US dollars", GBP: "pounds sterling" };
const capitaliserEn = (s) => s.replace(/(^|[\s-])(?!and\b)([a-z])/g, (m, sep, c) => sep + c.toUpperCase());
function montantEnLettresEn(montant, devise) {
  return `${capitaliserEn(nombreEnLettresEn(montant))} ${LIBELLES_DEVISE_EN[devise] || devise}`;
}

module.exports = { FR, EN, dateLettresEn, nombreEnLettresEn, montantEnLettresEn };
