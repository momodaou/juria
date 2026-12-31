// JURIA — Génération du PDF d'une facture (support « papier numérique »).
//
// Contexte (25/08/2026, demande utilisateur) : une facture émise n'avait
// jusqu'ici aucune représentation fichier — juste une ligne dans la table
// `factures`, jamais de document déposé en GED, aucun bouton Voir/
// Télécharger côté écran. Contrairement à l'Atelier d'actes (texte brut
// `.txt`), une facture a besoin d'une vraie mise en page (montants alignés,
// tableau, TVA) — d'où pdfkit (dessin direct, pas de navigateur headless :
// cohérent avec le choix du projet d'éviter les dépendances lourdes, et bien
// plus adapté à un démarrage à froid Cloud Run que Puppeteer/Chromium).
//
// Enrichi le 28/08/2026 (demande utilisateur : « informations manquantes »,
// à partir du modèle de note d'honoraires papier fourni en référence —
// DOC/CLAUDE CODE - JURIA/Modèle - Note d'honoraires...) : logo + couleurs
// du cabinet, bloc « DOIT » client, dossier suivi par (responsable +
// intervenants), objet, montant en toutes lettres, coordonnées bancaires du
// cabinet pour le règlement, mention libre, signature. Le contenu et la
// mise en page reprennent l'esprit du modèle, pas son gabarit exact (pas de
// nouvelle numérotation) — voir CLAUDE.md.
//
// Générée à la volée à chaque téléchargement (GET /api/factures/:id/pdf),
// PAS enregistrée dans la GED : une facture n'a pas de PUT après création
// (seule `annuler` change son statut), donc le PDF est toujours reconstruit
// à l'identique depuis les données figées en base — pas besoin de la
// persister comme fichier séparé pour cette passe.
//
// Portée retenue (option « honoraires + frais/débours en totaux distincts »,
// pas de vraie ligne par ligne façon `lignes_facture`, qui reste non
// câblée) : le détail des temps/débours effectivement rattachés à CETTE
// facture (via temps.facture_id / depenses.facture_id) est listé nommément
// quand il existe — sans passer par lignes_facture — sinon repli sur une
// ligne globale « Honoraires ».
const path = require("path");
const PDFDocument = require("pdfkit");
const { montantEnLettres } = require("./nombreEnLettres");
const { FR, EN, dateLettresEn, montantEnLettresEn } = require("./factureTextes");

const LOGO_PATH = path.join(__dirname, "../assets/logo-jfc.png");

// Palette du cabinet (extraite du logo — orange #DB8B2D / bleu #005DAC des
// deux anneaux entrelacés) : utilisée avec parcimonie (titre, filet
// d'accent, encadré du total), jamais sur de longs blocs de texte.
const STYLE = {
  bleu: "#005DAC",
  orange: "#DB8B2D",
  texte: "#1a1a1a",
  gris: "#555555",
  grisClair: "#888888",
  ligne: "#cccccc",
  rouge: "#b00020",
  fondTotal: "#eef5fb",
};

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet",
  "août", "septembre", "octobre", "novembre", "décembre"];

function fmt(n, locale = "fr-FR") {
  // toLocaleString("fr-FR") sépare les milliers par une espace insécable
  // (U+00A0) ou fine (U+202F) selon l'ICU du runtime — absente de la police
  // standard Helvetica de pdfkit, elle s'affichait comme un caractère
  // fautif (« / ») plutôt qu'un espace. Toujours normaliser vers une
  // espace ASCII simple.
  return Math.round(Number(n) || 0).toLocaleString(locale).replace(/\s/g, " ");
}
function fmtDate(d, locale = "fr-FR") {
  return d ? new Date(d).toLocaleDateString(locale) : "—";
}
// Date en toutes lettres (pas de dépendance à l'ICU du runtime, écrite à la
// main pour un document à valeur légale) — ex. « 13 août 2026 ».
function fmtDateLettres(d) {
  if (!d) return "—";
  const dt = new Date(d);
  return `${dt.getDate()} ${MOIS[dt.getMonth()]} ${dt.getFullYear()}`;
}
function nomComplet(u) {
  return `${u.prenom} ${(u.nom || "").toUpperCase()}`;
}

// ---------------------------------------------------------------------
// Chargement des données depuis la base — séparé du dessin (dessinerFacture
// ci-dessous) pour pouvoir prévisualiser des variantes de mise en page sur
// des données fictives sans toucher à la base (scripts/preview-facture).
// ---------------------------------------------------------------------
async function chargerDonnees(pool, factureId) {
  const f = await pool.query(
    `SELECT f.*,
            COALESCE(NULLIF(c.denomination, ''), c.prenom || ' ' || c.nom) AS client_nom,
            c.adresse AS client_adresse, c.ville AS client_ville, c.pays AS client_pays,
            c.rccm AS client_rccm, c.nif AS client_nif,
            COALESCE(NULLIF(py.denomination, ''), py.prenom || ' ' || py.nom) AS payeur_nom,
            py.adresse AS payeur_adresse, py.ville AS payeur_ville, py.pays AS payeur_pays,
            py.rccm AS payeur_rccm, py.nif AS payeur_nif,
            d.numero AS dossier_numero, d.intitule AS dossier_intitule, d.objet AS dossier_objet
     FROM factures f
     JOIN clients c ON c.id = f.client_id
     LEFT JOIN clients py ON py.id = f.payeur_client_id
     LEFT JOIN dossiers d ON d.id = f.dossier_id
     WHERE f.id = $1`,
    [factureId]
  );
  if (!f.rows[0]) return null;
  const fac = f.rows[0];

  const [cabinet, temps, debours, paiements] = await Promise.all([
    pool.query("SELECT * FROM parametres_cabinet WHERE id = 1"),
    pool.query(
      `SELECT t.date_saisie, t.duree_minutes, t.taux_horaire, t.description, u.prenom || ' ' || u.nom AS auteur
       FROM temps t JOIN utilisateurs u ON u.id = t.utilisateur_id
       WHERE t.facture_id = $1 ORDER BY t.date_saisie`,
      [factureId]
    ),
    pool.query(
      "SELECT libelle, montant, date_depense FROM depenses WHERE facture_id = $1 ORDER BY date_depense",
      [factureId]
    ),
    pool.query("SELECT montant, mode, date_paiement FROM paiements WHERE facture_id = $1 ORDER BY date_paiement", [factureId]),
  ]);
  const cab = cabinet.rows[0] || {};

  // Équipe du dossier (« Dossier suivi par ») : responsable en premier, puis
  // intervenants, dédoublonnés — dossier_intervenants prévue au schéma dès
  // le premier commit mais jamais lue par facturePdf.js avant ce jour.
  let equipe = [];
  if (fac.dossier_id) {
    const [resp, interv] = await Promise.all([
      pool.query(
        `SELECT u.id, u.prenom, u.nom FROM dossiers d JOIN utilisateurs u ON u.id = d.responsable_id WHERE d.id = $1`,
        [fac.dossier_id]
      ),
      pool.query(
        `SELECT u.id, u.prenom, u.nom FROM dossier_intervenants di JOIN utilisateurs u ON u.id = di.utilisateur_id WHERE di.dossier_id = $1`,
        [fac.dossier_id]
      ),
    ]);
    const vus = new Set();
    for (const u of [...resp.rows, ...interv.rows]) {
      if (vus.has(u.id)) continue;
      vus.add(u.id);
      equipe.push(u);
    }
  }

  // Compte à créditer : celui choisi explicitement à l'émission, sinon le
  // premier compte actif de fonctionnement du cabinet, jamais la CARPA (fonds de
  // tiers, pas des honoraires) — repli : pas de
  // RIB inventé si aucun compte n'existe en base).
  let compte = null;
  if (fac.compte_reglement_id) {
    const r = await pool.query("SELECT * FROM comptes_bancaires WHERE id = $1", [fac.compte_reglement_id]);
    compte = r.rows[0] || null;
  } else {
    const r = await pool.query(
      "SELECT * FROM comptes_bancaires WHERE actif = TRUE AND type = 'fonctionnement' ORDER BY intitule LIMIT 1"
    );
    compte = r.rows[0] || null;
  }

  // Choix de la facture (31/12/2026) : « aucun » = aucune coordonnée de paiement ; « compte » = le compte choisi sans les portefeuilles.
  const affichage = fac.affichage_paiement || "compte_et_mobile";
  if (affichage === "aucun") compte = null;

  // Portefeuilles mobile money à afficher sur les factures (hors compte déjà choisi).
  const mm = affichage !== "compte_et_mobile" ? { rows: [] } : await pool.query(
    `SELECT * FROM comptes_bancaires WHERE actif = TRUE AND type = 'mobile_money' AND afficher_sur_factures = TRUE
       AND id IS DISTINCT FROM $1::uuid ORDER BY intitule`, [compte ? compte.id : null]);

  return { fac, cab, temps: temps.rows, debours: debours.rows, paiements: paiements.rows, equipe, compte, comptesMobile: mm.rows };
}

// ---------------------------------------------------------------------
// Dessin — pure fonction de (doc, données) -> contenu PDF. Ne fait aucun
// accès base ni réseau : réutilisable telle quelle pour une prévisualisation
// hors ligne.
// ---------------------------------------------------------------------
// Textes libres de la facture susceptibles d'être traduits (cle → texte français exactement tel qu'imprimé).
// Utilisé par le dessin (version anglaise) et par l'écran de traduction (routes/factures.js).
function champsTraduisibles({ fac, cab, temps, debours }) {
  const champs = [];
  const objet = fac.objet || fac.dossier_objet || fac.dossier_intitule;
  if (objet) champs.push({ cle: "objet", libelle: "Objet", fr: objet });
  temps.forEach((t, i) => { if (t.description) champs.push({ cle: `temps:${i}`, libelle: `Prestation du ${fmtDate(t.date_saisie)}`, fr: t.description }); });
  debours.forEach((d, i) => { if (d.libelle) champs.push({ cle: `debours:${i}`, libelle: `Débours du ${fmtDate(d.date_depense)}`, fr: d.libelle }); });
  if (fac.avec_tva === false && fac.motif_exoneration) champs.push({ cle: "motif", libelle: "Motif de non-application de la TVA", fr: fac.motif_exoneration });
  if (fac.mention) champs.push({ cle: "mention", libelle: "Mention", fr: fac.mention });
  if (cab.mentions_legales) champs.push({ cle: "mentions_legales", libelle: "Mentions légales (pied de page)", fr: cab.mentions_legales });
  return champs;
}

// Une traduction enregistrée ne vaut que si le texte français n'a pas changé depuis (sinon : « à revoir »).
function traductionAJour(pair, fr) { return !!(pair && pair.en && String(pair.fr) === String(fr)); }

function dessinerFacture(doc, { fac, cab, temps, debours, paiements, equipe, compte, comptesMobile = [], langue = "fr", densite = 1 }) {
  const k = densite; // 1 = présentation aérée ; < 1 : espaces resserrés pour tenir sur une page
  const en = langue === "en";
  const TX = en ? EN : FR;
  doc.lineGap(2.5); // interligne aéré (23-27/12/2026)
  const fm = (n) => fmt(n, TX.fmtLocale);
  const trad = (fac.traduction_en && fac.traduction_en.champs) || {};
  const tr = (cle, fr) => (en && traductionAJour(trad[cle], fr) ? trad[cle].en : fr);
  // xMontant à 470 (colonne de 75pt) faisait déborder les gros montants
  // (« 27 397 306 XOF » en gras 12pt) hors du cadre TOTAL TTC — élargi à
  // 400 (colonne de 145pt) pour que le montant tienne sur une seule ligne.
  const xLabel = 50, xMontant = 400, largeurPage = 495;

  // --- En-tête : logo + identité minimale ---
  // Positions explicites (pas de dépendance à doc.y, peu fiable ici : ce
  // bloc mélange une image, du texte aligné à droite et du texte aligné à
  // gauche sur les mêmes lignes).
  const yHeader = 42;
  try {
    doc.image(LOGO_PATH, xLabel, yHeader, { width: 95 });
  } catch (e) {
    // Pas de logo trouvé (environnement de test, etc.) : on continue sans —
    // jamais bloquant pour l'émission d'une facture.
  }
  // 02/11/2026 — bloc d'identité sous le logo : forme, adresse et coordonnées
  // en gris ; la hauteur de chaque ligne est mesurée (une adresse longue
  // passait sur plusieurs lignes et recouvrait la suivante avec un pas fixe de
  // 11 pt — écritures entremêlées signalées). La raison sociale n'est PAS
  // répétée en texte : le logo porte déjà « jfc AVOCATS » (un « JFC AVOCATS
  // MALI » en gras dessous faisait doublon, retiré le jour même).
  const largeurDetails = 260;
  const detailsCabinet = [cab.forme, cab.adresse, [cab.telephone, cab.email].filter(Boolean).join(" — ")]
    .filter(Boolean).map((texte) => ({ texte }));
  // 27/12/2026 : coordonnées à DROITE du logo (et non dessous) pour gagner de la hauteur.
  let yDetail = yHeader + 10;
  for (const { texte, gras } of detailsCabinet) {
    if (gras) doc.fontSize(9).font("Helvetica-Bold").fillColor(STYLE.texte);
    else doc.fontSize(8.5).font("Helvetica").fillColor(STYLE.grisClair);
    doc.text(texte, xLabel + largeurPage - largeurDetails, yDetail, { width: largeurDetails, align: "right" });
    yDetail += doc.heightOfString(texte, { width: largeurDetails }) + 2;
  }
  doc.fillColor(STYLE.texte);

  // Filet d'accent bicolore (clin d'œil aux deux anneaux du logo), sous le
  // plus bas des deux blocs (logo / détails cabinet).
  const yFilet = Math.max(yHeader + 62, yDetail) + 6;
  doc.rect(xLabel, yFilet, largeurPage * 0.62, 2.5).fill(STYLE.bleu);
  doc.rect(xLabel + largeurPage * 0.62, yFilet, largeurPage * 0.38, 2.5).fill(STYLE.orange);
  doc.fillColor(STYLE.texte);
  // Date d'émission : à droite, sous le filet et au-dessus du titre (place
  // habituelle de « Lieu, le … » dans un courrier), non plus à la hauteur du logo.
  doc.fontSize(9).font("Helvetica").fillColor(STYLE.gris)
    .text(TX.lieuLe(en ? dateLettresEn(fac.date_emission) : fmtDateLettres(fac.date_emission)), xLabel, yFilet + 12, { width: largeurPage, align: "right" });
  doc.fillColor(STYLE.texte);
  doc.y = yFilet + 34;

  // --- Titre + référence ---
  const titre = fac.type_document === "note_de_frais" ? TX.titre.note_de_frais : fac.type_document === "avoir" ? TX.titre.avoir : TX.titre.facture;
  doc.fontSize(18).font("Helvetica-Bold").fillColor(STYLE.bleu).text(titre, xLabel, doc.y, { width: largeurPage, align: "center" });
  doc.fillColor(STYLE.texte);
  doc.fontSize(11).font("Helvetica-Bold").text(TX.numero(fac.numero), xLabel, doc.y + 2, { width: largeurPage, align: "center" });
  if (fac.numero_origine) {
    doc.fontSize(8).font("Helvetica").fillColor(STYLE.gris)
      .text(TX.refOrigine(fac.numero_origine), xLabel, doc.y + 1, { width: largeurPage, align: "center" });
    doc.fillColor(STYLE.texte);
  }
  // Le statut n'est imprimé que s'il apporte une information au client (annulée ou réglée).
  if (fac.statut === "annulee" || fac.statut === "payee") {
    doc.fontSize(9).font("Helvetica").fillColor(fac.statut === "annulee" ? STYLE.rouge : STYLE.gris)
      .text(TX.statut(TX.statuts[fac.statut] || fac.statut), xLabel, doc.y + 4, { width: largeurPage, align: "center" });
    doc.fillColor(STYLE.texte);
  }
  if (en) {
    doc.fontSize(8).font("Helvetica-Oblique").fillColor(STYLE.grisClair)
      .text(TX.courtoisie, xLabel, doc.y + 4, { width: largeurPage, align: "center" });
    doc.fillColor(STYLE.texte);
  }
  doc.moveDown(k * 1.1);

  // --- Bloc « DOIT » (client) ---
  doc.fontSize(9).font("Helvetica-Bold").fillColor(STYLE.bleu).text(TX.doit, xLabel);
  // 30/12/2026 — le payeur (s'il y en a un) est le débiteur : c'est lui qui figure sous « DOIT », le client du dossier est rappelé.
  const p = fac.payeur_client_id
    ? { nom: fac.payeur_nom, adresse: fac.payeur_adresse, ville: fac.payeur_ville, pays: fac.payeur_pays, rccm: fac.payeur_rccm, nif: fac.payeur_nif }
    : { nom: fac.client_nom, adresse: fac.client_adresse, ville: fac.client_ville, pays: fac.client_pays, rccm: fac.client_rccm, nif: fac.client_nif };
  doc.fillColor(STYLE.texte).font("Helvetica-Bold").fontSize(11).text(p.nom || "—");
  doc.font("Helvetica").fontSize(10);
  const adresseFacturation = fac.adresse_facturation || p.adresse;
  if (adresseFacturation) doc.text(adresseFacturation);
  const villePays = [p.ville, p.pays].filter(Boolean).join(", ");
  if (villePays) doc.text(villePays);
  const idClient = [p.rccm && `RCCM ${p.rccm}`, p.nif && `NIF ${p.nif}`].filter(Boolean).join(" · ");
  if (idClient) doc.text(idClient);
  if (fac.payeur_client_id && fac.client_nom) {
    doc.font("Helvetica-Oblique").fontSize(9.5).fillColor(STYLE.grisClair).text(TX.pourLeCompteDe(fac.client_nom));
    doc.fillColor(STYLE.texte).font("Helvetica").fontSize(10);
  }

  // --- Dossier suivi par / Objet ---
  doc.moveDown(k * 0.9);
  if (equipe && equipe.length) {
    doc.font("Helvetica-Bold").fontSize(10).text(TX.suiviPar, xLabel, doc.y, { continued: true });
    doc.font("Helvetica").text(equipe.map(nomComplet).join(" – "));
  }
  const objet = fac.objet || fac.dossier_objet || fac.dossier_intitule;
  if (objet) {
    doc.moveDown(k * 0.3);
    doc.font("Helvetica-Bold").fontSize(10).text(TX.objet, xLabel, doc.y, { continued: true });
    doc.font("Helvetica-Oblique").text(tr("objet", objet));
  }
  if (fac.dossier_numero) {
    doc.moveDown(k * 0.3);
    doc.font("Helvetica").fontSize(8.5).fillColor(STYLE.grisClair).text(TX.refDossier(fac.dossier_numero), xLabel, doc.y);
    doc.fillColor(STYLE.texte);
  }

  // --- Détail honoraires ---
  doc.moveDown(k * 1.2);
  // Une ligne de tableau : libellé à gauche, montant à droite, filet gris léger dessous.
  function ligneTableau(label, montant, opts = {}) {
    const y = doc.y;
    doc.font(opts.gras ? "Helvetica-Bold" : "Helvetica").fontSize(opts.petit ? 9 : 10).fillColor(STYLE.texte);
    doc.text(label, xLabel, y, { width: xMontant - xLabel - 10 });
    const yFin = doc.y;
    doc.text(`${fm(montant)} ${fac.devise}`, xMontant, y, { width: largeurPage - xMontant + xLabel, align: "right" });
    const yLigne = Math.max(yFin, doc.y) + 3 * k;
    doc.lineWidth(0.4).moveTo(xLabel, yLigne).lineTo(xLabel + largeurPage, yLigne).strokeColor(STYLE.ligne).stroke();
    doc.y = yLigne + 6 * k;
  }

  doc.font("Helvetica-Bold").fontSize(11).fillColor(STYLE.bleu).text(TX.honoraires, xLabel);
  doc.fillColor(STYLE.texte);
  doc.lineWidth(0.8).moveTo(xLabel, doc.y + 3).lineTo(xLabel + largeurPage, doc.y + 3).strokeColor(STYLE.bleu).stroke();
  doc.y += 10;

  if (temps.length) {
    temps.forEach((t, i) => {
      const montant = Math.round((Number(t.duree_minutes) / 60) * Number(t.taux_horaire));
      const heures = (Number(t.duree_minutes) / 60).toFixed(2).replace(".", en ? "." : ",");
      const label = `${fmtDate(t.date_saisie, TX.fmtLocale)} — ${t.auteur} — ${heures} h${t.description ? " — " + tr(`temps:${i}`, t.description) : ""}`;
      ligneTableau(label, montant, { petit: true });
    });
  } else {
    ligneTableau(`${TX.modes[fac.mode] || fac.mode}`, fac.montant_ht);
  }
  doc.moveDown(k * 0.2);
  ligneTableau(TX.totalHonoraires, fac.montant_ht, { gras: true });

  // --- Frais (montant global, pas de détail nommé dans cette passe) ---
  if (Number(fac.montant_frais) > 0) {
    doc.moveDown(k * 0.8);
    ligneTableau(TX.frais, fac.montant_frais, { gras: true });
  }

  // --- Débours (avancés pour le compte du client, hors TVA) ---
  if (debours.length || Number(fac.montant_debours) > 0) {
    doc.moveDown(k * 0.9);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(STYLE.bleu).text(TX.debours, xLabel);
    doc.fillColor(STYLE.texte);
    doc.lineWidth(0.8).moveTo(xLabel, doc.y + 3).lineTo(xLabel + largeurPage, doc.y + 3).strokeColor(STYLE.bleu).stroke();
    doc.y += 10;
    debours.forEach((d, i) => {
      ligneTableau(`${fmtDate(d.date_depense, TX.fmtLocale)} — ${tr(`debours:${i}`, d.libelle)}`, d.montant, { petit: true });
    });
    ligneTableau(TX.totalDebours, fac.montant_debours, { gras: true });
  }

  // --- Récapitulatif (encadré) --- fond peint AVANT le texte (pdfkit ne
  // supporte pas de rect semi-transparent sous du texte déjà écrit).
  // 27/12/2026 : plus aéré ; en devise étrangère, l'équivalent en FCFA est donné EN CHIFFRES dans
  // l'encadré (comme sur les anciennes notes du cabinet), avec le taux appliqué.
  doc.moveDown(k * 1);
  const yBox = doc.y;
  const enDevise = fac.devise !== "XOF";
  const hauteurBox = enDevise ? 90 : 62;
  doc.rect(xLabel - 8, yBox - 8, largeurPage + 16, hauteurBox).fill(STYLE.fondTotal);
  doc.fillColor(STYLE.texte);
  doc.font("Helvetica").fontSize(10);
  // 28/11/2026 — facture non soumise à la TVA : « TVA non applicable » au lieu de « TVA (0 %) ».
  const sansTva = fac.avec_tva === false;
  doc.text(sansTva ? TX.tvaNa : TX.tva(Number(fac.taux_tva)), xLabel, yBox, { width: xMontant - xLabel - 10 });
  doc.text(sansTva ? "—" : `${fm(fac.montant_tva)} ${fac.devise}`, xMontant, yBox, { width: largeurPage - xMontant + xLabel, align: "right" });
  doc.font("Helvetica-Bold").fontSize(13);
  doc.text(TX.totalTtc, xLabel, yBox + 26, { width: xMontant - xLabel - 10 });
  doc.text(`${fm(fac.montant_ttc)} ${fac.devise}`, xMontant, yBox + 26, { width: largeurPage - xMontant + xLabel, align: "right" });
  if (enDevise) {
    doc.font("Helvetica").fontSize(10).fillColor(STYLE.texte);
    doc.text(TX.equivalentLibelle, xLabel, yBox + 52, { width: xMontant - xLabel - 10 });
    doc.font("Helvetica-Bold").text(`${fm(fac.montant_ttc_xof)} XOF`, xMontant, yBox + 52, { width: largeurPage - xMontant + xLabel, align: "right" });
    doc.font("Helvetica").fontSize(8.5).fillColor(STYLE.gris);
    doc.text(TX.tauxApplique(fac.devise, Number(fac.taux_applique)), xLabel, yBox + 67, { width: largeurPage });
    doc.fillColor(STYLE.texte);
  }
  doc.lineWidth(1);
  doc.rect(xLabel - 8, yBox - 8, largeurPage + 16, hauteurBox).strokeColor(STYLE.bleu).stroke();
  doc.y = yBox + hauteurBox + 6;
  if (sansTva && fac.motif_exoneration) {
    doc.font("Helvetica-Oblique").fontSize(9).fillColor(STYLE.texte);
    doc.text(TX.tvaNaMotif(tr("motif", fac.motif_exoneration)), xLabel, doc.y, { width: largeurPage });
  }

  // --- Montant en toutes lettres ---
  doc.moveDown(k * 1);
  // libelle_principal (« xof » ou « devise ») décide quel montant est
  // énoncé en premier quand la facture est en devise étrangère — champ
  // prévu au schéma depuis le 17/08/2026, jamais lu par aucun code avant
  // ce jour.
  const enLettres = en ? montantEnLettresEn : montantEnLettres;
  let phrase, parenthese = null;
  if (fac.devise === "XOF") {
    phrase = enLettres(fac.montant_ttc, "XOF");
  } else if (fac.libelle_principal === "xof") {
    phrase = enLettres(fac.montant_ttc_xof, "XOF");
    parenthese = TX.soitEquivalent(enLettres(fac.montant_ttc, fac.devise));
  } else {
    phrase = enLettres(fac.montant_ttc, fac.devise);
    parenthese = TX.soitEquivalentCfa(enLettres(fac.montant_ttc_xof, "XOF"));
  }
  doc.font("Helvetica-Bold").fontSize(9).text(
    TX.arretee(titre, phrase, !parenthese),
    xLabel, doc.y, { width: largeurPage }
  );
  if (parenthese) {
    doc.font("Helvetica-Oblique").fontSize(8).fillColor(STYLE.gris).text(`(${parenthese}).`, xLabel, doc.y, { width: largeurPage });
    doc.fillColor(STYLE.texte);
  }

  // --- Mention libre + formule de politesse ---
  doc.moveDown(k * 0.8);
  const yReglement = doc.y;
  if (fac.statut !== "annulee") {
    doc.font("Helvetica").fontSize(9).text(TX.reglement, xLabel, yReglement);
  }
  // Signature (raison sociale) sur la même ligne, à droite.
  const yApres = doc.y;
  doc.font("Helvetica-Bold").fontSize(10).text(cab.raison_sociale || "", xLabel, yReglement, { width: largeurPage, align: "right" });
  doc.y = Math.max(yApres, doc.y);
  if (fac.mention) {
    doc.moveDown(k * 0.3);
    doc.font("Helvetica-Bold").fontSize(9).text(TX.mention(tr("mention", fac.mention)), xLabel, doc.y, { width: largeurPage });
  }

  // --- Règlement (paiements déjà reçus) ---
  const regle = paiements.reduce((s, p) => s + Number(p.montant), 0);
  doc.moveDown(k * 1);
  if (paiements.length) {
    doc.font("Helvetica-Bold").fontSize(9).text(TX.regle(fm(regle), fac.devise) + (regle < Number(fac.montant_ttc) ? TX.resteDu(fm(Number(fac.montant_ttc) - regle), fac.devise) : ""));
  }

  // --- Informations de paiement (NIF + RIB) ---
  if (fac.statut !== "annulee" && (cab.nif || compte || comptesMobile.length)) {
    doc.moveDown(k * 1);
    doc.font("Helvetica-Bold").fontSize(9).fillColor(STYLE.bleu).text(TX.infosPaiement, xLabel);
    doc.fillColor(STYLE.texte).font("Helvetica").fontSize(8);
    if (compte || comptesMobile.length) doc.text(TX.referencesVirement);
    if (cab.nif) doc.text(TX.nif(cab.raison_sociale || TX.cabinet, cab.nif));
    const libellesOperateur = { orange_money: "Orange Money", moov_money: "Moov Money", wave: "Wave", sama_money: "Sama Money", autre: "Mobile money" };
    const ecrireCompte = (c) => {
      doc.moveDown(k * 0.3);
      if (c.type === "mobile_money") {
        doc.font("Helvetica-Bold").text(`${libellesOperateur[c.operateur] || "Mobile money"} — ${c.telephone || ""}`);
        doc.font("Helvetica").text(c.intitule);
        return;
      }
      doc.font("Helvetica-Bold").text(`${c.intitule}${c.banque ? " — " + c.banque : ""}`);
      doc.font("Helvetica");
      if (c.code_banque || c.code_guichet || c.numero || c.cle_rib) {
        doc.text(TX.codes(c.code_banque || "—", c.code_guichet || "—", c.numero || "—", c.cle_rib || "—"));
      }
      // IBAN et BIC sur une même ligne (gain de hauteur).
      const ibanBic = [c.iban && (TX.iban + c.iban), c.bic && (TX.bic + c.bic)].filter(Boolean).join("      ");
      if (ibanBic) doc.text(ibanBic);
    };
    if (compte) ecrireCompte(compte);
    if (comptesMobile.length) {
      doc.moveDown(k * 0.3);
      doc.font("Helvetica-Bold").text(TX.paiementMobile);
      for (const m of comptesMobile) doc.font("Helvetica").text(`${libellesOperateur[m.operateur] || "Mobile money"} : ${m.telephone || ""}`);
    }
  }

  // --- Pied de page ---
  if (cab.mentions_legales) {
    doc.moveDown(k * 1.5);
    doc.font("Helvetica").fontSize(7).fillColor(STYLE.grisClair).text(tr("mentions_legales", cab.mentions_legales), xLabel, doc.y, { width: largeurPage });
    doc.fillColor(STYLE.texte);
  }
}

// Renvoie true si la facture existe et a été streamée dans `res`, false si
// introuvable (laisse l'appelant renvoyer 404 sans avoir touché à `res`).
// `langue` = "en" : version anglaise (traduction de courtoisie) ; exige une traduction confirmée et à jour,
// sinon lève une erreur avec `status` 409 AVANT d'écrire quoi que ce soit dans `res`.
async function envoyerFacturePdf(pool, factureId, res, langue = "fr") {
  const donnees = await chargerDonnees(pool, factureId);
  if (!donnees) return false;
  if (langue === "en") {
    const manque = traductionIncomplete(donnees);
    if (manque) { const e = new Error(manque); e.status = 409; throw e; }
    donnees.langue = "en";
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${donnees.fac.numero}${langue === "en" ? "-EN" : ""}.pdf"`);

  // compress:false — fichier texte-only d'une page, différence de taille
  // négligeable ; en échange le flux reste lisible tel quel (débogage,
  // tests de non-régression sur le contenu sans dépendre d'un parseur PDF).
  res.end(await rendreSurUnePageSiPossible(donnees));
  return true;
}

// Rend le PDF dans un Buffer. Présentation aérée d'abord ; si elle déborde sur une 2e page, les espaces sont
// resserrés par paliers pour que la facture tienne sur UNE page (27/12/2026). Si même le palier le plus serré
// ne suffit pas (longue liste de prestations), on garde la version aérée sur plusieurs pages.
function rendrePdf(donnees, densite) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50, compress: false, bufferPages: true });
    const morceaux = [];
    doc.on("data", (c) => morceaux.push(c));
    doc.on("error", reject);
    doc.on("end", () => resolve({ buf: Buffer.concat(morceaux), pages: pages }));
    let pages = 1;
    try {
      dessinerFacture(doc, { ...donnees, densite });
      pages = doc.bufferedPageRange().count;
      doc.end();
    } catch (e) { reject(e); }
  });
}
async function rendreSurUnePageSiPossible(donnees) {
  const premier = await rendrePdf(donnees, 1);
  if (premier.pages === 1) return premier.buf;
  for (const densite of [0.8, 0.65, 0.5]) {
    const essai = await rendrePdf(donnees, densite);
    if (essai.pages === 1) return essai.buf;
  }
  return premier.buf;
}

// null si la traduction est confirmée et à jour, sinon le message à renvoyer à l'utilisateur.
function traductionIncomplete(donnees) {
  const t = donnees.fac.traduction_en;
  if (!t || !donnees.fac.traduction_en_validee_le) return "La traduction anglaise n'a pas été confirmée pour cette facture.";
  const aRevoir = champsTraduisibles(donnees).filter((c) => !traductionAJour(t.champs && t.champs[c.cle], c.fr));
  return aRevoir.length ? "La traduction anglaise est à revoir : un texte français a changé depuis la confirmation." : null;
}

module.exports = { envoyerFacturePdf, rendreSurUnePageSiPossible, chargerDonnees, dessinerFacture, champsTraduisibles, traductionAJour, traductionIncomplete, STYLE };
