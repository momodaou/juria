// JURIA — confidentialité des honoraires, lot C (04/12/2026) : auteur de la facture et diffusion restreinte.
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

const U = {};
let clientId; let dossierId; let ouverte; let secrete; let spy;
const auth = (r) => ({ Authorization: `Bearer ${U[r].token}` });
async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','LotC',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`C${s.slice(0, 7)}`, `lotc.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestLotC123!", 4), role]);
  U[role] = { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test" }, SECRET, { expiresIn: "1h" }) };
}
const emettre = async (role, ht) => (await request(app).post("/api/factures").set(auth(role))
  .send({ dossier_id: dossierId, client_id: clientId, montant_ht: ht, avec_tva: true, devise: "XOF", mode: "forfait" })).body.id;
const liste = async (role, q = `dossier_id=${dossierId}`) => (await request(app).get(`/api/factures?${q}`).set(auth(role))).body;
const restreindre = (role, id, corps) => request(app).post(`/api/factures/${id}/restriction`).set(auth(role)).send(corps);
const cumul = async (role) => Number((await request(app).get(`/api/dossiers/${dossierId}`).set(auth(role))).body.cumul_xof);

beforeAll(async () => {
  spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true });
  for (const r of ["associe", "associe_fondateur", "collaborateur", "avocat_stagiaire", "admin_general", "comptable", "assistant_comptable"]) await creer(r);
  clientId = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `LotC ${Date.now()}` })).body.id;
  dossierId = (await request(app).post("/api/dossiers").set(auth("associe")).send({
    numero: `LC-${Date.now()}`, intitule: "Dossier lot C", client_id: clientId, pole: "contentieux", responsable_id: U.associe.id, mode_honoraires: "forfait" })).body.id;
  ouverte = await emettre("collaborateur", 100000);
  secrete = await emettre("associe", 900000);
});
afterAll(async () => { spy.mockRestore(); await pool.end(); });

test("l'auteur est enregistré et affiché, puis le dernier modificateur", async () => {
  const f = (await liste("associe")).find((x) => x.id === ouverte);
  expect(f.emise_par_nom).toBe("Test LotC");
  expect(f.emise_par).toBe(U.collaborateur.id);
  expect(f.modifiee_par_nom).toBeNull();
  await request(app).put(`/api/factures/${ouverte}`).set(auth("associe")).send({ objet: "Précision" });
  expect((await liste("associe")).find((x) => x.id === ouverte).modifiee_par_nom).toBe("Test LotC");
});

test("restreindre : associés et fondateur seulement, motif obligatoire, tracé", async () => {
  for (const role of ["collaborateur", "admin_general", "comptable"]) expect([role, (await restreindre(role, secrete, { restreinte: true, motif: "x" })).status]).toEqual([role, 403]);
  expect((await restreindre("associe", secrete, { restreinte: true, motif: "  " })).status).toBe(400);
  expect((await restreindre("associe_fondateur", secrete, { restreinte: true, motif: "Sensible" })).status).toBe(200);
  expect((await pool.query("SELECT 1 FROM journal_audit WHERE action='restreindre_facture' AND entite_id=$1", [secrete])).rowCount).toBe(1);
});

test("habilités : la facture entière ; les autres : une mention sans montant, ni PDF, ni paiements, ni total", async () => {
  for (const role of ["associe", "associe_fondateur", "admin_general", "comptable", "assistant_comptable"]) {
    const f = (await liste(role)).find((x) => x.id === secrete);
    expect([role, Number(f.montant_ht), f.diffusion_restreinte]).toEqual([role, 900000, true]);
  }
  for (const role of ["collaborateur", "avocat_stagiaire"]) {
    const f = (await liste(role)).find((x) => x.id === secrete);
    expect([role, f.restreinte]).toEqual([role, true]);
    expect(Object.keys(f).sort()).toEqual(["client", "client_id", "date_emission", "dossier_id", "dossier_numero", "id", "numero", "restreinte"]);
    expect((await liste(role, `dossier_id=${dossierId}&etat=non_soldee`)).some((x) => x.id === secrete)).toBe(false);
    expect((await request(app).get(`/api/factures/${secrete}/pdf`).set(auth(role))).status).toBe(403);
    expect((await request(app).get(`/api/factures/${secrete}/paiements`).set(auth(role))).status).toBe(403);
    expect([role, await cumul(role)]).toEqual([role, 118000]);
    const ligne = (await request(app).get(`/api/dossiers?client_id=${clientId}`).set(auth(role))).body[0];
    expect([Number(ligne.cumul_xof), ligne.a_facture]).toEqual([118000, true]);
  }
  expect(await cumul("associe")).toBe(1180000);
});

test("l'auteur garde l'accès ; lever la restriction rétablit tout", async () => {
  await restreindre("associe", ouverte, { restreinte: true, motif: "Essai" });
  expect(Number((await liste("collaborateur")).find((x) => x.id === ouverte).montant_ht)).toBe(100000);
  expect((await liste("avocat_stagiaire")).find((x) => x.id === ouverte).restreinte).toBe(true);
  await restreindre("associe", secrete, { restreinte: false });
  expect(Number((await liste("collaborateur")).find((x) => x.id === secrete).montant_ht)).toBe(900000);
});
