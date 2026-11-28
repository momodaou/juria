// JURIA — 28/11/2026 : la TVA d'une facture déjà réglée (partiellement ou intégralement) se corrige ;
// le HT et les frais restent verrouillés ; le TTC ne peut pas descendre sous l'encaissé ; statut recalculé.
const request = require("supertest");
const app = require("../server");
const { EMAIL_TEST, MDP_TEST, assurerUtilisateurTest, pool } = require("./setup");

let token;
let clientId;

beforeAll(async () => {
  await assurerUtilisateurTest();
  const login = await request(app).post("/auth/login").send({ email: EMAIL_TEST, mot_de_passe: MDP_TEST });
  token = login.body.token;
  const c = await request(app).post("/api/clients").set("Authorization", `Bearer ${token}`)
    .send({ type: "morale", denomination: `Client correction TVA ${Date.now()}` });
  clientId = c.body.id;
});

afterAll(async () => {
  await pool.end();
});

const auth = (r) => r.set("Authorization", `Bearer ${token}`);
const creer = (extra = {}) => auth(request(app).post("/api/factures")).send({ client_id: clientId, mode: "forfait", montant_ht: 100000, taux_tva: 18, ...extra });
const payer = (id, montant) => auth(request(app).post(`/api/factures/${id}/paiements`)).send({ montant, mode: "virement" });
const corriger = (id, corps) => auth(request(app).put(`/api/factures/${id}`)).send(corps);

describe("Correction de la TVA d'une facture déjà réglée", () => {
  test("facture partiellement payée : TVA corrigée, TTC recalculé, statut conservé", async () => {
    const f = await creer();
    expect(Number(f.body.montant_ttc)).toBe(118000);
    await payer(f.body.id, 50000);
    const r = await corriger(f.body.id, { taux_tva: 0 });
    expect(r.status).toBe(200);
    expect(Number(r.body.taux_tva)).toBe(0);
    expect(Number(r.body.montant_tva)).toBe(0);
    expect(Number(r.body.montant_ttc)).toBe(100000);
    expect(r.body.statut).toBe("partielle");
  });

  test("baisse de TVA qui couvre l'encaissé : la facture passe à « payée »", async () => {
    const f = await creer();
    await payer(f.body.id, 100000);
    const r = await corriger(f.body.id, { taux_tva: 0 });
    expect(r.status).toBe(200);
    expect(r.body.statut).toBe("payee");
  });

  test("hausse de TVA sur une facture payée : repasse à « partielle »", async () => {
    const f = await creer({ taux_tva: 0 });
    await payer(f.body.id, 100000);
    const r = await corriger(f.body.id, { taux_tva: 18 });
    expect(r.status).toBe(200);
    expect(Number(r.body.montant_ttc)).toBe(118000);
    expect(r.body.statut).toBe("partielle");
  });

  test("TTC qui descendrait sous l'encaissé : refusé, facture inchangée", async () => {
    const f = await creer();
    await payer(f.body.id, 118000);
    const r = await corriger(f.body.id, { taux_tva: 0 });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/encaissé/);
    const { rows: [fac] } = await pool.query("SELECT taux_tva, montant_ttc, statut FROM factures WHERE id = $1", [f.body.id]);
    expect(Number(fac.taux_tva)).toBe(18);
    expect(Number(fac.montant_ttc)).toBe(118000);
    expect(fac.statut).toBe("payee");
  });

  test("HT et frais restent verrouillés après un paiement", async () => {
    const f = await creer();
    await payer(f.body.id, 10000);
    expect((await corriger(f.body.id, { montant_ht: 90000 })).status).toBe(409);
    expect((await corriger(f.body.id, { montant_frais: 5000 })).status).toBe(409);
  });

  test("la correction est tracée au journal d'audit", async () => {
    const f = await creer();
    await payer(f.body.id, 10000);
    await corriger(f.body.id, { taux_tva: 5 });
    const { rows } = await pool.query("SELECT details FROM journal_audit WHERE entite_id = $1 AND action = 'modifier_facture'", [f.body.id]);
    expect(rows.length).toBe(1);
    expect(rows[0].details.changements.taux_tva).toBeDefined();
  });
});
