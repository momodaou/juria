// JURIA — taux de change connus et saisie d'un taux sans facturer (31/12/2026).
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

const U = {};
const auth = (r) => ({ Authorization: `Bearer ${U[r].token}` });
async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','Taux',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`T${s.slice(0, 7)}`, `taux.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestTaux123!", 4), role]);
  U[role] = { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test" }, SECRET, { expiresIn: "1h" }) };
}
const lire = async (role = "collaborateur") => (await request(app).get("/api/parametres/taux-change").set(auth(role))).body;
const saisir = (role, corps) => request(app).post("/api/parametres/taux-change").set(auth(role)).send(corps);
const jour = (decalage) => new Date(Date.now() + decalage * 86400000).toISOString().slice(0, 10);

beforeAll(async () => {
  for (const r of ["associe", "associe_fondateur", "collaborateur", "admin_general"]) await creer(r);
  await pool.query("DELETE FROM taux_change WHERE devise_code IN ('USD','GBP')");
});
afterAll(async () => { await pool.end(); });

test("lecture ouverte : l'euro à parité fixe, aucun taux inventé pour le dollar", async () => {
  const t = await lire();
  expect(t.find((x) => x.devise_code === "EUR")).toMatchObject({ taux: 655.957, fixe: true, date: null });
  expect(t.find((x) => x.devise_code === "USD")).toBeUndefined();
});

test("saisie : associés et fondateur ; dernier taux par date ; même jour remplacé ; tracé", async () => {
  expect((await saisir("collaborateur", { devise_code: "USD", taux: 600 })).status).toBe(403);
  expect((await saisir("admin_general", { devise_code: "USD", taux: 600 })).status).toBe(403);
  expect((await saisir("associe", { devise_code: "USD", taux: 600, date: jour(-40) })).status).toBe(201);
  expect((await saisir("associe_fondateur", { devise_code: "USD", taux: 610 })).status).toBe(201);
  let usd = (await lire()).find((x) => x.devise_code === "USD");
  expect([usd.taux, usd.date]).toEqual([610, jour(0)]);
  expect((await saisir("associe", { devise_code: "USD", taux: 615 })).status).toBe(201);
  usd = (await lire()).find((x) => x.devise_code === "USD");
  expect(usd.taux).toBe(615);
  expect((await pool.query("SELECT 1 FROM journal_audit WHERE action = 'saisir_taux_change'")).rowCount).toBeGreaterThanOrEqual(3);
});

test("saisie : contrôles (taux, date, devise à parité fixe ou inconnue)", async () => {
  expect((await saisir("associe", { devise_code: "USD", taux: 0 })).status).toBe(400);
  expect((await saisir("associe", { devise_code: "USD", taux: "abc" })).status).toBe(400);
  expect((await saisir("associe", { devise_code: "USD", taux: 600, date: jour(2) })).status).toBe(400);
  expect((await saisir("associe", { devise_code: "USD", taux: 600, date: "2026-02-30" })).status).toBe(400);
  expect((await saisir("associe", { devise_code: "EUR", taux: 600 })).status).toBe(400);
  expect((await saisir("associe", { devise_code: "XXX", taux: 600 })).status).toBe(400);
});

test("une facture en dollar sans taux saisi reprend le dernier taux connu", async () => {
  await saisir("associe", { devise_code: "GBP", taux: 780 });
  const cl = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `Taux ${Date.now()}` })).body.id;
  const f = await request(app).post("/api/factures").set(auth("associe")).send({ client_id: cl, montant_ht: 1000, avec_tva: false, devise: "GBP", mode: "forfait" });
  expect(f.status).toBe(201);
  expect(Number(f.body.taux_applique)).toBe(780);
});
