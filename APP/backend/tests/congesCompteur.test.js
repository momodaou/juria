// JURIA — compteur de congés (lot 1, 03/12/2026) : report + droit annuel − congés annuels, à partir de la date réglée.
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

let associe; let collab; let autre; let admin; let agent; let spy;
const auth = (u) => ({ Authorization: `Bearer ${u.token}` });

async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','Compteur',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`K${s.slice(0, 7)}`, `compteur.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestCompteur123!", 4), role]);
  return { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test Compteur" }, SECRET, { expiresIn: "1h" }) };
}
const soldes = async (u) => (await request(app).get("/api/cabinet/conges/soldes").set(auth(u))).body;
const de = async (u, cible) => (await soldes(u)).soldes.find((s) => s.utilisateur_id === cible.id);
const regler = (u, cible, corps) => request(app).put(`/api/cabinet/conges/soldes/${cible.id}`).set(auth(u)).send(corps);
const demander = (u, corps) => request(app).post("/api/cabinet/conges").set(auth(u)).send(corps);
const BASE = { report_jours: 7, droit_annuel: 30, compter_depuis: "2043-01-01" };

beforeAll(async () => {
  associe = await creer("associe");
  collab = await creer("collaborateur");
  autre = await creer("assistante");
  admin = await creer("admin_general");
  agent = await creer("agent_liaison");
});
beforeEach(() => { spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true }); });
afterEach(() => spy.mockRestore());
afterAll(async () => { await pool.end(); });

test("avant réglage : chacun ne voit que sa ligne, non réglée", async () => {
  const r = await soldes(collab);
  expect(r.peut_regler).toBe(false);
  expect(r.soldes.map((s) => [s.utilisateur_id, s.regle, s.disponible])).toEqual([[collab.id, false, null]]);
});

test("seuls les associés règlent ; saisies invalides et statuts sans compteur refusés", async () => {
  expect((await regler(admin, collab, BASE)).status).toBe(403);
  expect((await regler(collab, collab, BASE)).status).toBe(403);
  expect((await regler(agent, agent, BASE)).status).toBe(403);
  for (const faux of [{ report_jours: -1 }, { report_jours: "" }, { droit_annuel: 2.3 }, { compter_depuis: "2043-02-30" }]) {
    expect((await regler(associe, collab, { ...BASE, ...faux })).status).toBe(400);
  }
  expect((await regler(associe, associe, BASE)).status).toBe(400);
  expect((await regler(associe, collab, BASE)).status).toBe(204);
  expect((await pool.query("SELECT 1 FROM journal_audit WHERE action='regler_compteur_conges' AND entite_id=$1", [collab.id])).rowCount).toBe(1);
});

test("report + droit − congés annuels approuvés ; attente à part ; autres types et départs antérieurs ignorés", async () => {
  const avant = await demander(collab, { date_debut: "2042-12-20", date_fin: "2043-01-05" });
  const annuel = await demander(collab, { date_debut: "2043-03-02", date_fin: "2043-03-11" });
  const maladie = await demander(collab, { type: "maladie", date_debut: "2043-04-06", date_fin: "2043-04-10" });
  await demander(collab, { date_debut: "2043-06-01", date_fin: "2043-06-04" });
  for (const c of [avant, annuel, maladie]) {
    expect((await request(app).post(`/api/cabinet/conges/${c.body.id}/decision`).set(auth(associe)).send({ statut: "approuve" })).status).toBe(200);
  }
  expect(await de(collab, collab)).toMatchObject({ annee: 2043, acquis: 37, approuves: 10, en_attente: 4, disponible: 27, regle: true });
});

test("le droit s'ajoute chaque année à partir de celle du départ du compteur", async () => {
  expect((await regler(associe, autre, { report_jours: 5, droit_annuel: 30, compter_depuis: "2024-01-01" })).status).toBe(204);
  const s = await de(autre, autre);
  const annees = new Date().getFullYear() - 2024 + 1;
  expect(s.acquis).toBe(5 + 30 * annees);
});

test("visibilité : l'administration générale voit tout sans pouvoir régler ; l'agent de liaison ne voit que lui", async () => {
  const a = await soldes(admin);
  expect(a.peut_regler).toBe(false);
  expect(a.soldes.some((s) => s.utilisateur_id === collab.id)).toBe(true);
  expect(a.soldes.some((s) => s.utilisateur_id === associe.id)).toBe(false);
  expect((await soldes(agent)).soldes.map((s) => s.utilisateur_id)).toEqual([agent.id]);
  expect((await soldes(autre)).soldes.map((s) => s.utilisateur_id)).toEqual([autre.id]);
});
