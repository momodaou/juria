// JURIA — payeur d'une facture (30/12/2026) : le débiteur peut différer du client du dossier.
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { chargerDonnees } = require("../src/facturePdf");
const { pool } = require("./setup");

const U = {};
let clientId; let intermediaire; let dossierId; let spy;
const auth = (r) => ({ Authorization: `Bearer ${U[r].token}` });
async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','Payeur',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`P${s.slice(0, 7)}`, `payeur.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestPayeur123!", 4), role]);
  U[role] = { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test" }, SECRET, { expiresIn: "1h" }) };
}
const emettre = (role, extra = {}) => request(app).post("/api/factures").set(auth(role))
  .send({ dossier_id: dossierId, montant_ht: 200000, avec_tva: true, devise: "XOF", mode: "forfait", ...extra });
const liste = async (q) => (await request(app).get(`/api/factures?${q}`).set(auth("associe"))).body;

beforeAll(async () => {
  spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true });
  for (const r of ["associe", "collaborateur", "admin_general", "comptable"]) await creer(r);
  clientId = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `Client final ${Date.now()}` })).body.id;
  intermediaire = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `Cabinet intermédiaire ${Date.now()}`, adresse: "12 rue du Palais", ville: "Paris", pays: "France" })).body.id;
  dossierId = (await request(app).post("/api/dossiers").set(auth("associe")).send({
    numero: `PY-${Date.now()}`, intitule: "Dossier payeur", client_id: clientId, pole: "contentieux", responsable_id: U.associe.id, mode_honoraires: "forfait" })).body.id;
});
afterAll(async () => { spy.mockRestore(); await pool.end(); });

test("sans payeur, rien ne change : le client est le débiteur", async () => {
  const f = await emettre("associe");
  expect(f.status).toBe(201);
  const l = (await liste(`dossier_id=${dossierId}`)).find((x) => x.id === f.body.id);
  expect([l.payeur_client_id, l.payeur_nom]).toEqual([null, null]);
});

test("payeur existant : sur la facture, dans les impayés, les encaissements, la fiche et le PDF", async () => {
  const f = await emettre("associe", { payeur_client_id: intermediaire });
  expect(f.status).toBe(201);
  const l = (await liste(`dossier_id=${dossierId}`)).find((x) => x.id === f.body.id);
  expect(l.payeur_client_id).toBe(intermediaire);
  expect(l.payeur_nom).toMatch(/Cabinet intermédiaire/);
  expect(l.client).toMatch(/Client final/);
  const imp = (await request(app).get("/api/factures/impayees").set(auth("associe"))).body.find((x) => x.id === f.body.id);
  expect([imp.client_id, imp.client.startsWith("Cabinet intermédiaire")]).toEqual([intermediaire, true]);
  expect((await liste(`client_id=${intermediaire}`)).map((x) => x.id)).toContain(f.body.id);
  expect((await liste(`client_id=${clientId}`)).map((x) => x.id)).toContain(f.body.id);
  const d = await chargerDonnees(pool, f.body.id);
  expect([d.fac.payeur_nom.startsWith("Cabinet intermédiaire"), d.fac.payeur_ville, d.fac.client_nom.startsWith("Client final")]).toEqual([true, "Paris", true]);
  const pdf = await request(app).get(`/api/factures/${f.body.id}/pdf`).set(auth("associe"));
  expect([pdf.status, pdf.headers["content-type"]]).toEqual([200, "application/pdf"]);
  expect((await request(app).delete(`/api/clients/${intermediaire}`).set(auth("associe"))).status).toBe(409);
});

test("payeur créé à l'émission ; refusé sans droit de créer un client ; le client lui-même = pas de payeur", async () => {
  const f = await emettre("associe", { payeur_nouveau: { type: "physique", prenom: "Awa", nom: "Diallo", ville: "Bamako" } });
  expect(f.status).toBe(201);
  const l = (await liste(`dossier_id=${dossierId}`)).find((x) => x.id === f.body.id);
  expect(l.payeur_nom).toBe("Awa Diallo");
  expect((await emettre("associe", { payeur_nouveau: { type: "morale", denomination: "  " } })).status).toBe(400);
  expect((await emettre("comptable", { payeur_nouveau: { type: "morale", denomination: "Société X" } })).status).toBe(403);
  expect((await emettre("comptable", { payeur_client_id: intermediaire })).status).toBe(201);
  const soi = await emettre("associe", { payeur_client_id: clientId });
  expect((await liste(`dossier_id=${dossierId}`)).find((x) => x.id === soi.body.id).payeur_client_id).toBeNull();
  expect((await emettre("associe", { payeur_client_id: "00000000-0000-0000-0000-000000000000" })).status).toBe(400);
});

test("correction du payeur d'une facture émise : associés et administration générale, même après paiement, tracée", async () => {
  const f = await emettre("associe");
  const id = f.body.id;
  const corriger = (role, v) => request(app).put(`/api/factures/${id}`).set(auth(role)).send({ payeur_client_id: v });
  expect((await corriger("collaborateur", intermediaire)).status).toBe(403);
  expect((await corriger("comptable", intermediaire)).status).toBe(403);
  expect((await corriger("admin_general", intermediaire)).status).toBe(200);
  expect((await liste(`dossier_id=${dossierId}`)).find((x) => x.id === id).payeur_client_id).toBe(intermediaire);
  await request(app).post(`/api/factures/${id}/paiements`).set(auth("associe")).send({ montant: 1000, mode: "especes" });
  expect((await corriger("associe", null)).status).toBe(200);
  expect((await liste(`dossier_id=${dossierId}`)).find((x) => x.id === id).payeur_client_id).toBeNull();
  const j = await pool.query("SELECT details FROM journal_audit WHERE action = 'corriger_payeur_facture' AND entite_id = $1 ORDER BY horodatage", [id]);
  expect(j.rows.map((r) => [!!r.details.payeur_avant, !!r.details.payeur_apres])).toEqual([[false, true], [true, false]]);
  expect((await corriger("associe", "00000000-0000-0000-0000-000000000000")).status).toBe(400);
  // payeur non enregistré : fiche créée à la correction (refusé sans droit de créer un client ; contrôle des champs)
  const nv = (role, payeur) => request(app).put(`/api/factures/${id}`).set(auth(role)).send({ payeur_nouveau: payeur });
  expect((await nv("associe", { type: "morale", denomination: " " })).status).toBe(400);
  expect((await nv("comptable", { type: "morale", denomination: "Refusé SA" })).status).toBe(403);
  expect((await nv("associe", { type: "morale", denomination: "Cabinet créé à la correction", ville: "Lyon", pays: "France" })).status).toBe(200);
  const l = (await liste(`dossier_id=${dossierId}`)).find((x) => x.id === id);
  expect(l.payeur_nom).toBe("Cabinet créé à la correction");
  const j2 = await pool.query("SELECT 1 FROM clients WHERE denomination = 'Cabinet créé à la correction' AND ville = 'Lyon'");
  expect(j2.rowCount).toBe(1);
  await request(app).post(`/api/factures/${id}/annuler`).set(auth("associe"));
  const f2 = await emettre("associe");
  await request(app).post(`/api/factures/${f2.body.id}/annuler`).set(auth("associe"));
  expect((await request(app).put(`/api/factures/${f2.body.id}`).set(auth("associe")).send({ payeur_client_id: intermediaire })).status).toBe(409);
});
