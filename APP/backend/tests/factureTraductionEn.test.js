// JURIA — version anglaise (traduction de courtoisie) de la facture, 23/12/2026.
const request = require("supertest");
const app = require("../server");
const { EMAIL_TEST, MDP_TEST, assurerUtilisateurTest, pool } = require("./setup");

let token;
let userId;

beforeAll(async () => {
  await assurerUtilisateurTest();
  const login = await request(app).post("/auth/login").send({ email: EMAIL_TEST, mot_de_passe: MDP_TEST });
  token = login.body.token;
  userId = login.body.utilisateur.id;
});

afterAll(async () => {
  await pool.end();
});

// Même patron que finance.test.js : pdfkit encode le texte en runs
// hexadécimaux dans les tableaux TJ — reconstruire dans l'ordre suffit pour
// une assertion sur de l'ASCII pur.
function extraireTexteVisible(pdfBuffer) {
  const brut = pdfBuffer.toString("latin1");
  return [...brut.matchAll(/<([0-9a-fA-F]+)>/g)]
    .map((m) => Buffer.from(m[1], "hex").toString("latin1"))
    .join("");
}

function pdf(id) {
  return request(app)
    .get(`/api/factures/${id}/pdf`)
    .buffer(true)
    .parse((response, cb) => {
      const chunks = [];
      response.on("data", (c) => chunks.push(c));
      response.on("end", () => cb(null, Buffer.concat(chunks)));
    })
    .set("Authorization", `Bearer ${token}`);
}

async function creerClient(overrides = {}) {
  const res = await request(app)
    .post("/api/clients")
    .set("Authorization", `Bearer ${token}`)
    .send({ type: "morale", denomination: `Client test ${Date.now()}-${Math.random()}`, ...overrides });
  return res.body.id;
}

async function creerDossier(clientId, overrides = {}) {
  const res = await request(app)
    .post("/api/dossiers")
    .set("Authorization", `Bearer ${token}`)
    .send({
      numero: `FIN-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
      intitule: "Dossier test facture enrichie",
      client_id: clientId,
      pole: "contentieux",
      responsable_id: userId,
      mode_honoraires: "forfait",
      ...overrides,
    });
  return res.body.id;
}


const traduction = require("../src/traduction");
const { nombreEnLettresEn, montantEnLettresEn } = require("../src/factureTextes");

test("montant en toutes lettres (anglais)", () => {
  expect(nombreEnLettresEn(0)).toBe("zero");
  expect(nombreEnLettresEn(21)).toBe("twenty-one");
  expect(nombreEnLettresEn(105)).toBe("one hundred and five");
  expect(nombreEnLettresEn(1005)).toBe("one thousand and five");
  expect(nombreEnLettresEn(27397306)).toBe("twenty-seven million three hundred and ninety-seven thousand three hundred and six");
  expect(montantEnLettresEn(2000, "EUR")).toBe("Two Thousand euros");
});

test("version anglaise : refusée tant que non confirmée, puis libellés anglais, revue si le français change", async () => {
  const clientId = await creerClient();
  const dossierId = await creerDossier(clientId);
  const f = await request(app).post("/api/factures").set("Authorization", `Bearer ${token}`)
    .send({ dossier_id: dossierId, client_id: clientId, montant_ht: 1000000, avec_tva: true, devise: "XOF", mode: "forfait", objet: "Assistance à la création d'une société", mention: "Règlement sous 30 jours" });
  expect(f.status).toBe(201);
  const id = f.body.id;

  // pas de traduction confirmée : 409, le français reste servi
  expect((await request(app).get(`/api/factures/${id}/pdf?langue=en`).set("Authorization", `Bearer ${token}`)).status).toBe(409);
  const fr = (await pdf(id));
  expect(extraireTexteVisible(fr.body)).toContain("NOTE D'HONORAIRES");
  // une facture courante tient sur UNE page (présentation aérée, repli automatique si besoin)
  expect((fr.body.toString("latin1").match(/\/Type \/Page\n/g) || []).length).toBe(1);

  const t = (await request(app).get(`/api/factures/${id}/traduction-en`).set("Authorization", `Bearer ${token}`)).body;
  expect(t.prete).toBe(false);
  const cles = t.champs.map((c) => c.cle);
  expect(cles).toEqual(expect.arrayContaining(["objet", "mention"]));

  // champ manquant : 400
  const incomplet = await request(app).put(`/api/factures/${id}/traduction-en`).set("Authorization", `Bearer ${token}`).send({ champs: { objet: "Assistance with the incorporation of a company" } });
  expect(incomplet.status).toBe(400);

  const conf = await request(app).put(`/api/factures/${id}/traduction-en`).set("Authorization", `Bearer ${token}`)
    .send({ champs: { objet: "Assistance with the incorporation of a company", mention: "Payment within 30 days" } });
  expect(conf.status).toBe(200);
  expect(conf.body.ok).toBe(true);

  const en = await request(app).get(`/api/factures/${id}/pdf?langue=en`).buffer(true)
    .parse((response, cb) => { const ch = []; response.on("data", (c) => ch.push(c)); response.on("end", () => cb(null, Buffer.concat(ch))); })
    .set("Authorization", `Bearer ${token}`);
  expect(en.status).toBe(200);
  const texte = extraireTexteVisible(en.body);
  expect(texte).toContain("FEE NOTE");
  expect(texte).toContain("courtesy translation");
  expect(texte).toContain("Assistance with the incorporation of a company");
  expect(texte).toContain("Payment within 30 days");
  expect(texte).toContain("TOTAL (incl. VAT)");
  expect(texte).not.toContain("NOTE D'HONORAIRES");
  expect(en.headers["content-disposition"]).toContain("-EN.pdf");

  // le français est inchangé par la confirmation
  expect(extraireTexteVisible((await pdf(id)).body)).toContain("NOTE D'HONORAIRES");

  // le texte français change -> traduction à revoir
  await pool.query("UPDATE factures SET objet = $2 WHERE id = $1", [id, "Autre objet"]);
  const revue = (await request(app).get(`/api/factures/${id}/traduction-en`).set("Authorization", `Bearer ${token}`)).body;
  expect(revue.prete).toBe(false);
  expect(revue.champs.find((c) => c.cle === "objet").a_revoir).toBe(true);
  expect((await request(app).get(`/api/factures/${id}/pdf?langue=en`).set("Authorization", `Bearer ${token}`)).status).toBe(409);
});

test("brouillon de traduction : proposé sans rien enregistrer, plafond de caractères, erreur claire si le service manque", async () => {
  const clientId = await creerClient();
  const dossierId = await creerDossier(clientId);
  const f = await request(app).post("/api/factures").set("Authorization", `Bearer ${token}`)
    .send({ dossier_id: dossierId, client_id: clientId, montant_ht: 500000, avec_tva: true, devise: "XOF", mode: "forfait", objet: "Rédaction d'un contrat" });
  const id = f.body.id;
  const spy = jest.spyOn(traduction, "traduire").mockResolvedValue({ objet: "Drafting of a contract" });
  const r = await request(app).post(`/api/factures/${id}/traduction-en/brouillon`).set("Authorization", `Bearer ${token}`);
  expect(r.status).toBe(200);
  expect(r.body.champs.objet).toBe("Drafting of a contract");
  expect(spy).toHaveBeenCalledWith(expect.objectContaining({ objet: "Rédaction d'un contrat" }));
  // rien n'est enregistré, rien n'est confirmé
  const t = (await request(app).get(`/api/factures/${id}/traduction-en`).set("Authorization", `Bearer ${token}`)).body;
  expect([t.prete, t.validee_le, t.champs.find((c) => c.cle === "objet").en]).toEqual([false, null, ""]);
  spy.mockRestore();
  // sans serveur de métadonnées (hors Cloud Run) : 503 explicite
  const hors = await request(app).post(`/api/factures/${id}/traduction-en/brouillon`).set("Authorization", `Bearer ${token}`);
  expect(hors.status).toBe(503);
  // plafond
  await expect(traduction.traduire({ a: "x".repeat(traduction.PLAFOND_CARACTERES + 1) })).rejects.toMatchObject({ status: 413 });
});
