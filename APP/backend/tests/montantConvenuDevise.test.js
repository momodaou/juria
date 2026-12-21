// JURIA — devise du montant d'honoraires convenu (21/12/2026).
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

const AVEC = ["associe", "associe_fondateur", "collaborateur", "avocat_stagiaire", "admin_general", "comptable", "assistant_comptable"];
const SANS = ["of_counsel", "stagiaire", "juriste", "assistante", "admin_it", "archiviste"];
const U = {};
let clientId; let dossierId; let lettreId; let spy;
const auth = (r) => ({ Authorization: `Bearer ${U[r].token}` });

async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','Honoraires',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`H${s.slice(0, 7)}`, `honoraires.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestHono123!", 4), role]);
  U[role] = { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test" }, SECRET, { expiresIn: "1h" }) };
}
const ouvrir = (role, corps) => request(app).post("/api/dossiers").set(auth(role)).send({
  numero: `HON-${Math.random().toString(36).slice(2, 9)}`, intitule: "Dossier honoraires", client_id: clientId,
  pole: "contentieux", responsable_id: U.associe.id, mode_honoraires: "forfait", ...corps,
});

beforeAll(async () => {
  spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true });
  for (const r of ["associe", "collaborateur", "admin_general"]) await creer(r);
  clientId = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `Devise ${Date.now()}` })).body.id;
});
afterAll(async () => { spy.mockRestore(); await pool.end(); });

test("devise du montant convenu : FCFA par défaut, EUR acceptée, inconnue refusée, réservée à qui modifie les honoraires", async () => {
  const d1 = await ouvrir("associe", { montant_convenu: 500000 });
  expect(d1.status).toBe(201);
  expect((await request(app).get(`/api/dossiers/${d1.body.id}`).set(auth("associe"))).body.montant_convenu_devise).toBe("XOF");

  const d2 = await ouvrir("associe", { montant_convenu: 2000, montant_convenu_devise: "EUR" });
  expect(d2.status).toBe(201);
  const f2 = (await request(app).get(`/api/dossiers/${d2.body.id}`).set(auth("associe"))).body;
  expect([Number(f2.montant_convenu_xof), f2.montant_convenu_devise]).toEqual([2000, "EUR"]);

  expect((await ouvrir("associe", { montant_convenu: 10, montant_convenu_devise: "ZZZ" })).status).toBe(400);
  expect((await ouvrir("collaborateur", { montant_convenu_devise: "EUR" })).status).toBe(403);

  const put = (role, corps) => request(app).put(`/api/dossiers/${d1.body.id}`).set(auth(role)).send(corps);
  expect((await put("associe", { montant_convenu: 1500, montant_convenu_devise: "USD" })).status).toBe(200);
  const f1 = (await request(app).get(`/api/dossiers/${d1.body.id}`).set(auth("associe"))).body;
  expect([Number(f1.montant_convenu_xof), f1.montant_convenu_devise]).toEqual([1500, "USD"]);
  // renvoyer la devise déjà enregistrée n'exige pas le droit ; en changer, si
  expect((await put("collaborateur", { objet: "maj", montant_convenu_devise: "USD" })).status).toBe(200);
  expect((await put("collaborateur", { montant_convenu_devise: "EUR" })).status).toBe(403);
  expect((await put("associe", { montant_convenu_devise: "ZZZ" })).status).toBe(400);
});
