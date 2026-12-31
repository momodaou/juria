// JURIA — informations de paiement imprimées sur une facture, au choix de la facture (31/12/2026).
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { chargerDonnees } = require("../src/facturePdf");
const { pool } = require("./setup");

const U = {};
let dossierId; let spy;
const auth = (r) => ({ Authorization: `Bearer ${U[r].token}` });
async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','Paiement',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`Q${s.slice(0, 7)}`, `paiement.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestPaiement123!", 4), role]);
  U[role] = { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Test" }, SECRET, { expiresIn: "1h" }) };
}
const emettre = (extra = {}) => request(app).post("/api/factures").set(auth("associe"))
  .send({ dossier_id: dossierId, montant_ht: 100000, avec_tva: true, devise: "XOF", mode: "forfait", ...extra });
const donnees = async (id) => { const d = await chargerDonnees(pool, id); return [!!d.compte, d.comptesMobile.length]; };

beforeAll(async () => {
  spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true });
  for (const r of ["associe", "collaborateur", "admin_general"]) await creer(r);
  await pool.query("UPDATE comptes_bancaires SET actif = FALSE WHERE type = 'mobile_money'");
  await pool.query(`INSERT INTO comptes_bancaires (intitule, type, operateur, telephone, afficher_sur_factures, actif)
                    VALUES ('Portefeuille test', 'mobile_money', 'orange_money', '70000001', TRUE, TRUE)`);
  await pool.query(`INSERT INTO comptes_bancaires (intitule, type, banque, numero, actif)
                    SELECT 'Compte test', 'fonctionnement', 'Banque test', '123', TRUE WHERE NOT EXISTS (SELECT 1 FROM comptes_bancaires WHERE type = 'fonctionnement' AND actif)`);
  const cl = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `Paiement ${Date.now()}` })).body.id;
  dossierId = (await request(app).post("/api/dossiers").set(auth("associe")).send({
    numero: `AP-${Date.now()}`, intitule: "Dossier paiement", client_id: cl, pole: "contentieux", responsable_id: U.associe.id, mode_honoraires: "forfait" })).body.id;
});
afterAll(async () => { spy.mockRestore(); await pool.end(); });

test("par défaut : compte choisi et portefeuilles mobile money (comportement historique)", async () => {
  const f = await emettre();
  expect(f.status).toBe(201);
  expect(await donnees(f.body.id)).toEqual([true, 1]);
});

test("à l'émission : compte seul, ou aucune coordonnée ; valeur inconnue refusée", async () => {
  const seul = await emettre({ affichage_paiement: "compte" });
  expect(await donnees(seul.body.id)).toEqual([true, 0]);
  const aucun = await emettre({ affichage_paiement: "aucun" });
  expect(await donnees(aucun.body.id)).toEqual([false, 0]);
  expect((await emettre({ affichage_paiement: "tout" })).status).toBe(400);
  const l = (await request(app).get(`/api/factures?dossier_id=${dossierId}`).set(auth("associe"))).body;
  expect(l.find((x) => x.id === aucun.body.id).affichage_paiement).toBe("aucun");
});

test("après émission : modifiable par les associés, même payée, tracé", async () => {
  const f = await emettre();
  const id = f.body.id;
  const corriger = (role, v) => request(app).put(`/api/factures/${id}`).set(auth(role)).send({ affichage_paiement: v });
  expect((await corriger("collaborateur", "aucun")).status).toBe(403);
  expect((await corriger("admin_general", "aucun")).status).toBe(403);
  expect((await corriger("associe", "tout")).status).toBe(400);
  await request(app).post(`/api/factures/${id}/paiements`).set(auth("associe")).send({ montant: 1000, mode: "especes" });
  expect((await corriger("associe", "compte")).status).toBe(200);
  expect(await donnees(id)).toEqual([true, 0]);
  expect((await corriger("associe", "compte_et_mobile")).status).toBe(200);
  expect(await donnees(id)).toEqual([true, 1]);
  const j = await pool.query("SELECT details FROM journal_audit WHERE action = 'modifier_facture' AND entite_id = $1 ORDER BY horodatage", [id]);
  expect(j.rows.map((r) => r.details.changements.affichage_paiement.apres)).toEqual(["compte", "compte_et_mobile"]);
});
