// JURIA — confidentialité des honoraires, lot B (04/12/2026) : factures par dossier, droits d'émission, journal masqué.
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

const U = {};
let clientId; let autreClient; let dossierId; let autreDossier; let factureId; let spy;
const auth = (r) => ({ Authorization: `Bearer ${U[r].token}` });
async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','LotB',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`B${s.slice(0, 7)}`, `lotb.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestLotB123!", 4), role]);
  U[role] = { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test" }, SECRET, { expiresIn: "1h" }) };
}
const emettre = (role, corps) => request(app).post("/api/factures").set(auth(role))
  .send({ dossier_id: dossierId, client_id: clientId, montant_ht: 500000, avec_tva: true, devise: "XOF", mode: "forfait", ...corps });
const client = async () => (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `LotB ${Math.random()}` })).body.id;
const dossier = async (cl) => (await request(app).post("/api/dossiers").set(auth("associe")).send({
  numero: `LB-${Math.random().toString(36).slice(2, 9)}`, intitule: "Dossier lot B", client_id: cl, pole: "contentieux", responsable_id: U.associe.id, mode_honoraires: "forfait" })).body.id;

beforeAll(async () => {
  spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true });
  for (const r of ["associe", "associe_fondateur", "collaborateur", "avocat_stagiaire", "of_counsel", "juriste", "assistante", "stagiaire", "admin_it", "admin_general"]) await creer(r);
  clientId = await client(); autreClient = await client();
  dossierId = await dossier(clientId); autreDossier = await dossier(autreClient);
  factureId = (await emettre("associe")).body.id;
});
afterAll(async () => { spy.mockRestore(); await pool.end(); });

test("avocats : les factures d'un dossier, jamais la liste ni les chiffres du cabinet", async () => {
  for (const role of ["collaborateur", "avocat_stagiaire"]) {
    const r = await request(app).get(`/api/factures?dossier_id=${dossierId}`).set(auth(role));
    expect([role, r.status, r.body.map((f) => f.id)]).toEqual([role, 200, [factureId]]);
    expect((await request(app).get(`/api/factures/${factureId}/pdf`).set(auth(role))).status).toBe(200);
    expect((await request(app).get(`/api/factures/${factureId}/paiements`).set(auth(role))).status).toBe(200);
    for (const u of ["/api/factures", `/api/factures?client_id=${clientId}`, "/api/factures?dossier_id=x", "/api/factures/impayees", "/api/factures/encaissements", "/api/clients/meta/abonnements"]) {
      expect([role, u, (await request(app).get(u).set(auth(role))).status]).toEqual([role, u, 403]);
    }
    expect((await request(app).get(`/api/factures?dossier_id=${autreDossier}&client_id=${clientId}`).set(auth(role))).body).toEqual([]);
  }
  for (const role of ["of_counsel", "juriste", "assistante", "stagiaire", "admin_it"]) {
    expect([role, (await request(app).get(`/api/factures?dossier_id=${dossierId}`).set(auth(role))).status]).toEqual([role, 403]);
  }
});

test("émission : associés, fondateur, collaborateur, administration ; sans encaissement pour qui n'en a pas le droit", async () => {
  for (const role of ["associe_fondateur", "collaborateur", "admin_general"]) expect([role, (await emettre(role)).status]).toEqual([role, 201]);
  for (const role of ["juriste", "assistante", "avocat_stagiaire", "stagiaire", "of_counsel"]) expect([role, (await emettre(role)).status]).toEqual([role, 403]);
  expect((await emettre("collaborateur", { acompte: { integral: true, mode: "especes" } })).status).toBe(403);
  expect((await request(app).post(`/api/factures/${factureId}/paiements`).set(auth("collaborateur")).send({ montant: 1000, mode: "especes" })).status).toBe(403);
  expect((await request(app).get("/api/factures").set(auth("associe_fondateur"))).status).toBe(200);
  expect((await request(app).post(`/api/factures/${factureId}/annuler`).set(auth("associe_fondateur"))).status).toBe(403);
});

test("taux horaires des collègues : réservés à qui peut facturer", async () => {
  await request(app).post("/api/temps").set(auth("associe")).send({ dossier_id: dossierId, duree_minutes: 60, taux_horaire: 44000, description: "x" });
  for (const [role, vu] of [["collaborateur", true], ["juriste", false], ["assistante", false], ["avocat_stagiaire", false]]) {
    const r = await request(app).get(`/api/temps?dossier_id=${dossierId}`).set(auth(role));
    expect([role, r.body[0].taux_horaire !== null]).toEqual([role, vu]);
  }
});

test("journal d'audit : montants masqués pour l'administrateur informatique", async () => {
  const url = "/api/acces/audit?entite=factures&action=creer_facture&limit=5";
  const it = await request(app).get(url).set(auth("admin_it"));
  const as = await request(app).get(url).set(auth("associe"));
  expect(it.status).toBe(200);
  expect(it.body[0].details.montant_ttc).toBe("masqué");
  expect(it.body[0].details.numero).toBeTruthy();
  expect(typeof as.body[0].details.montant_ttc).toBe("number");
});

test("débours à refacturer : visibles de qui facture, pour le dossier seulement et sans détail de règlement", async () => {
  const { rows: [dep] } = await pool.query(
    `INSERT INTO depenses (type, categorie, libelle, montant, date_depense, statut, refacturable_client, dossier_id, soumis_par)
     SELECT 'ponctuelle'::type_depense, (enum_range(NULL::categorie_depense))[1], 'Frais avancés', 25000, current_date, 'decaissee', TRUE, $1::uuid, $2::uuid
     RETURNING id`, [dossierId, U.associe.id]);
  const url = `/api/factures/debours?dossier_id=${dossierId}`;
  const r = await request(app).get(url).set(auth("collaborateur"));
  expect(r.status).toBe(200);
  expect(r.body.map((x) => x.id)).toEqual([dep.id]);
  expect(Object.keys(r.body[0]).sort()).toEqual(["date_depense", "id", "libelle", "montant"]);
  expect((await request(app).get(`/api/factures/debours?dossier_id=${autreDossier}`).set(auth("collaborateur"))).body).toEqual([]);
  expect((await request(app).get("/api/factures/debours").set(auth("collaborateur"))).status).toBe(400);
  for (const role of ["juriste", "assistante", "avocat_stagiaire"]) expect([role, (await request(app).get(url).set(auth(role))).status]).toEqual([role, 403]);
  expect((await request(app).get("/api/depenses").set(auth("collaborateur"))).status).toBe(403);
  const f = await emettre("collaborateur", { depense_ids: [dep.id] });
  expect(f.status).toBe(201);
  expect((await request(app).get(url).set(auth("collaborateur"))).body).toEqual([]);
});
