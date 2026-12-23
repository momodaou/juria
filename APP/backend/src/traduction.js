// JURIA — Brouillon de traduction français → anglais (Google Cloud Translation, API v3), 23/12/2026.
// Authentification par le compte technique de Cloud Run (serveur de métadonnées) : aucune clé à stocker.
// GARDE-FOU : le résultat est un BROUILLON, jamais enregistré ni imprimé sans confirmation d'un utilisateur.
// Coût : 500 000 caractères par mois gratuits (projet), puis 20 $ par million — d'où le plafond ci-dessous.

const PLAFOND_CARACTERES = 5000; // par demande (une facture en représente quelques centaines)
const META = "http://metadata.google.internal/computeMetadata/v1";

async function meta(chemin) {
  const r = await fetch(`${META}/${chemin}`, { headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`metadata ${r.status}`);
  return r;
}

// textes : { cle: "texte français" } → { cle: "texte anglais" }. Lève une erreur de statut 413/503.
async function traduire(textes) {
  const cles = Object.keys(textes).filter((k) => String(textes[k] || "").trim());
  if (!cles.length) return {};
  const total = cles.reduce((s, k) => s + String(textes[k]).length, 0);
  if (total > PLAFOND_CARACTERES) {
    const e = new Error(`Textes trop longs pour une traduction automatique (${total} caractères, maximum ${PLAFOND_CARACTERES}).`);
    e.status = 413;
    throw e;
  }
  let jeton, projet;
  try {
    jeton = (await (await meta("instance/service-accounts/default/token")).json()).access_token;
    projet = await (await meta("project/project-id")).text();
  } catch {
    const e = new Error("Service de traduction automatique indisponible ici : saisissez l'anglais à la main.");
    e.status = 503;
    throw e;
  }
  const r = await fetch(`https://translation.googleapis.com/v3/projects/${projet}:translateText`, {
    method: "POST",
    headers: { Authorization: `Bearer ${jeton}`, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: cles.map((k) => String(textes[k])), sourceLanguageCode: "fr", targetLanguageCode: "en", mimeType: "text/plain" }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) {
    const e = new Error("La traduction automatique a échoué : saisissez l'anglais à la main.");
    e.status = 503;
    throw e;
  }
  const { translations = [] } = await r.json();
  const sortie = {};
  cles.forEach((k, i) => { if (translations[i] && translations[i].translatedText) sortie[k] = translations[i].translatedText; });
  return sortie;
}

module.exports = { traduire, PLAFOND_CARACTERES };
