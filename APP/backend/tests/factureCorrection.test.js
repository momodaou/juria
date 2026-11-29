// JURIA — 28/11/2026 : correction d'une facture déjà réglée (partiellement ou intégralement). HT/frais : associés
// (factures.corriger_montant) ; TVA : associés + admin générale (factures.corriger_tva) ; fondateur exclu. Le TTC ne
// descend jamais sous l'encaissé ; statut recalculé ; rétrocessions d'apporteurs recalculées (bloqué si déjà décaissée).
const request = require("supertest");
const bcrypt = require("bcryptjs");
const app = require("../server");
const { EMAIL_TEST, MDP_TEST, assurerUtilisateurTest, pool } = require("./setup");

let token;
let clientId;
let moiId;

beforeAll(async () => {
  await assurerUtilisateurTest();
  const login = await request(app).post("/auth/login").send({ email: EMAIL_TEST, mot_de_passe: MDP_TEST });
  token = login.body.token;
  moiId = login.body.utilisateur.id;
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

  test("HT et frais corrigibles par un associé après un paiement", async () => {
    const f = await creer();
    await payer(f.body.id, 50000);
    const r = await corriger(f.body.id, { montant_ht: 90000, montant_frais: 5000 });
    expect(r.status).toBe(200);
    expect(Number(r.body.montant_ht)).toBe(90000);
    expect(Number(r.body.montant_ttc)).toBe(90000 + 16200 + 5000);
    expect(r.body.statut).toBe("partielle");
    // jamais sous l'encaissé
    expect((await corriger(f.body.id, { montant_ht: 30000 })).status).toBe(409);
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

// ---------- Droits par rôle ----------
async function connecter(role) {
  const sfx = Math.random().toString(36).slice(2, 8);
  const email = `test.corr.${role}.${sfx}@jfcavocats-mali.com`;
  await pool.query(
    "INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le) VALUES ($1,'Test','Correction',$2,$3,$4,TRUE,now())",
    ["C" + sfx, email, await bcrypt.hash("x-Corr-123!", 4), role]);
  const l = await request(app).post("/auth/login").send({ email, mot_de_passe: "x-Corr-123!" });
  return l.body.token;
}
const corrigerEn = (jeton, id, corps) => request(app).put(`/api/factures/${id}`).set("Authorization", `Bearer ${jeton}`).send(corps);

describe("Droits de correction", () => {
  test("admin générale : TVA seule (même après paiement), ni HT, ni frais, ni autres champs", async () => {
    const jeton = await connecter("admin_general");
    const f = await creer();
    await payer(f.body.id, 10000);
    const ok = await corrigerEn(jeton, f.body.id, { taux_tva: 0 });
    expect(ok.status).toBe(200);
    expect(Number(ok.body.montant_ttc)).toBe(100000);
    expect((await corrigerEn(jeton, f.body.id, { montant_ht: 90000 })).status).toBe(403);
    expect((await corrigerEn(jeton, f.body.id, { montant_frais: 1000 })).status).toBe(403);
    expect((await corrigerEn(jeton, f.body.id, { objet: "Autre objet" })).status).toBe(403);
    expect((await corrigerEn(jeton, f.body.id, { taux_tva: 18, objet: "Autre" })).status).toBe(403);
  });

  test("associé-fondateur : aucune correction", async () => {
    const jeton = await connecter("associe_fondateur");
    const f = await creer();
    expect((await corrigerEn(jeton, f.body.id, { taux_tva: 0 })).status).toBe(403);
    expect((await corrigerEn(jeton, f.body.id, { montant_ht: 90000 })).status).toBe(403);
  });

  test("collaborateur : aucune correction", async () => {
    const jeton = await connecter("collaborateur");
    const f = await creer();
    expect((await corrigerEn(jeton, f.body.id, { taux_tva: 0 })).status).toBe(403);
  });
});

// ---------- Rétrocessions des apporteurs ----------
describe("Correction du HT et rétrocessions", () => {
  let collabId;
  const retros = async (id) => (await pool.query("SELECT * FROM retrocessions WHERE facture_id = $1 AND origine = 'apport'", [id])).rows;
  async function factureAvecApporteur() {
    const d = await auth(request(app).post("/api/dossiers")).send({
      numero: `CORR-${Date.now()}-${Math.floor(Math.random() * 100000)}`, intitule: "Dossier correction", pole: "contentieux",
      client_id: clientId, responsable_id: moiId, mode_honoraires: "forfait",
    });
    expect(d.status).toBe(201);
    await pool.query("UPDATE dossiers SET date_ouverture = '2027-02-01' WHERE id = $1", [d.body.id]);
    if (!collabId) {
      const sfx = Math.random().toString(36).slice(2, 8);
      collabId = (await pool.query(
        "INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le) VALUES ($1,'Test','Apport',$2,'x','collaborateur',TRUE,now()) RETURNING id",
        ["A" + sfx, `test.corr.apport.${sfx}@jfcavocats-mali.com`])).rows[0].id;
    }
    await auth(request(app).put(`/api/apporteurs/dossier/${d.body.id}`)).send({ apporteurs: [{ utilisateur_id: collabId }] });
    const f = await auth(request(app).post("/api/factures")).send({ client_id: clientId, dossier_id: d.body.id, mode: "forfait", montant_ht: 1000000, taux_tva: 0 });
    await payer(f.body.id, 1000000);
    return f.body.id;
  }

  test("HT corrigé (TVA oubliée : même TTC, facture toujours payée) : rétrocession non décaissée recalculée", async () => {
    const id = await factureAvecApporteur();
    expect(Number((await retros(id))[0].montant)).toBe(250000);
    // 1 000 000 encaissés : en réalité 847 458 HT + 18 % de TVA (152 542) = 1 000 000 TTC
    const r = await corriger(id, { montant_ht: 847458, taux_tva: 18 });
    expect(r.status).toBe(200);
    expect(Number(r.body.montant_ttc)).toBe(1000000);
    expect(r.body.statut).toBe("payee");
    const l = await retros(id);
    expect(l).toHaveLength(1);
    expect(Number(l[0].base_ht)).toBe(847458);
    expect(Number(l[0].montant)).toBe(211865);
  });

  test("HT baissé sous l'encaissé : refusé, rétrocession intacte", async () => {
    const id = await factureAvecApporteur();
    expect((await corriger(id, { montant_ht: 800000 })).status).toBe(409);
    expect(Number((await retros(id))[0].montant)).toBe(250000);
  });

  test("hausse qui rend la facture partielle : rétrocession retirée (recréée à l'encaissement intégral)", async () => {
    const id = await factureAvecApporteur();
    const r = await corriger(id, { montant_ht: 1200000 });
    expect(r.body.statut).toBe("partielle");
    expect(await retros(id)).toHaveLength(0);
    await payer(id, 200000);
    const l = await retros(id);
    expect(l).toHaveLength(1);
    expect(Number(l[0].montant)).toBe(300000);
  });

  test("rétrocession déjà décaissée : correction du HT refusée", async () => {
    const id = await factureAvecApporteur();
    await pool.query("UPDATE retrocessions SET statut = 'decaissee', decaisse_le = now() WHERE facture_id = $1", [id]);
    const r = await corriger(id, { montant_ht: 1200000 });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/décaissée/);
    // la TVA (sans effet sur la base) reste corrigible si la facture reste réglée
    expect((await corriger(id, { taux_tva: 0 })).status).toBe(200);
  });

  test("facture qui n'est plus réglée : rétrocession non décaissée retirée, puis recréée à l'encaissement intégral", async () => {
    const id = await factureAvecApporteur();
    const [p] = await paiementsDe(id);
    const r = await corrigerPaiement(id, p.id, { montant: 800000 });
    expect(r.status).toBe(200);
    expect(r.body.statut).toBe("partielle");
    expect(await retros(id)).toHaveLength(0);
    await corrigerPaiement(id, p.id, { montant: 1000000 });
    expect(await retros(id)).toHaveLength(1);
  });

  test("rétrocession déjà décaissée : baisse refusée, date corrigeable", async () => {
    const id = await factureAvecApporteur();
    await pool.query("UPDATE retrocessions SET statut = 'decaissee', decaisse_le = now() WHERE facture_id = $1", [id]);
    const [p] = await paiementsDe(id);
    const r = await corrigerPaiement(id, p.id, { montant: 800000 });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/décaissée/);
    expect(Number((await paiementsDe(id))[0].montant)).toBe(1000000);
    expect((await corrigerPaiement(id, p.id, { date_paiement: "2026-11-01" })).status).toBe(200);
  });
});

// ---------- « TVA non applicable » (28/11/2026) ----------
function texteDuPdf(id) {
  return auth(request(app).get(`/api/factures/${id}/pdf`)).buffer(true).parse((response, cb) => {
    const chunks = [];
    response.on("data", (c) => chunks.push(c));
    response.on("end", () => cb(null, Buffer.concat(chunks)));
  }).then((r) => [...r.body.toString("latin1").matchAll(/<([0-9a-fA-F]+)>/g)].map((m) => Buffer.from(m[1], "hex").toString("latin1")).join(""));
}

describe("TVA non applicable", () => {
  test("correction d'une facture payée : TVA exclue, TTC = HT, motif imprimé sur le PDF", async () => {
    const f = await creer();
    await payer(f.body.id, 100000);
    const r = await corriger(f.body.id, { avec_tva: false, motif_exoneration: "Prestation hors champ de la TVA" });
    expect(r.status).toBe(200);
    expect(r.body.avec_tva).toBe(false);
    expect(Number(r.body.taux_tva)).toBe(0);
    expect(Number(r.body.montant_ttc)).toBe(100000);
    expect(r.body.statut).toBe("payee");
    const texte = await texteDuPdf(f.body.id);
    expect(texte).toMatch(/TVA non applicable/);
    expect(texte).toMatch(/Prestation hors champ de la TVA/);
    expect(texte).not.toMatch(/TVA \(0 %\)/);
  });

  test("réactiver la TVA exige un taux positif", async () => {
    const f = await creer({ avec_tva: false });
    expect(Number(f.body.montant_ttc)).toBe(100000);
    expect((await corriger(f.body.id, { avec_tva: true })).status).toBe(400);
    const r = await corriger(f.body.id, { avec_tva: true, taux_tva: 18 });
    expect(r.status).toBe(200);
    expect(r.body.avec_tva).toBe(true);
    expect(Number(r.body.montant_ttc)).toBe(118000);
  });

  test("admin générale peut exclure la TVA ; refus si l'encaissé dépasse le nouveau TTC", async () => {
    const jeton = await connecter("admin_general");
    const f = await creer();
    await payer(f.body.id, 50000);
    const ok = await corrigerEn(jeton, f.body.id, { avec_tva: false });
    expect(ok.status).toBe(200);
    expect(ok.body.statut).toBe("partielle");
    const g = await creer();
    await payer(g.body.id, 118000);
    expect((await corrigerEn(jeton, g.body.id, { avec_tva: false })).status).toBe(409);
  });
});

// ---------- « Corriger » un paiement, montant compris (29/11/2026) ----------
const paiementsDe = async (id) => (await auth(request(app).get(`/api/factures/${id}/paiements`))).body;
const corrigerPaiement = (id, pid, corps) => auth(request(app).put(`/api/factures/${id}/paiements/${pid}`)).send(corps);

describe("Correction du montant d'un paiement", () => {
  test("cas réel : 354 000 saisi au lieu de 300 000, puis « TVA non applicable » possible", async () => {
    const f = await creer({ montant_ht: 300000, montant_frais: 1000 });
    await payer(f.body.id, 354000);
    expect((await corriger(f.body.id, { avec_tva: false })).status).toBe(409);
    const [p] = await paiementsDe(f.body.id);
    const r = await corrigerPaiement(f.body.id, p.id, { montant: 300000 });
    expect(r.status).toBe(200);
    expect(r.body.statut).toBe("partielle");
    const [q] = await paiementsDe(f.body.id);
    expect(q.id).toBe(p.id); // corrigé en place, pas recréé
    expect(Number(q.montant)).toBe(300000);
    expect(Number(q.montant_verse)).toBe(300000);
    const tva = await corriger(f.body.id, { avec_tva: false });
    expect(tva.status).toBe(200);
    expect(Number(tva.body.montant_ttc)).toBe(301000);
    const { rows } = await pool.query(
      "SELECT details FROM journal_audit WHERE action = 'corriger_paiement' AND entite_id = $1", [f.body.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].details.avant.montant).toBe(354000);
    expect(rows[0].details.apres.montant).toBe(300000);
  });

  test("le total des paiements ne dépasse jamais le TTC ; montant nul refusé ; paiement inchangé", async () => {
    const f = await creer({ taux_tva: 0 });
    await payer(f.body.id, 60000);
    await payer(f.body.id, 30000);
    const p = (await paiementsDe(f.body.id)).find((x) => Number(x.montant) === 30000);
    const trop = await corrigerPaiement(f.body.id, p.id, { montant: 40001 });
    expect(trop.status).toBe(409);
    expect(trop.body.error).toMatch(/Maximum/);
    expect((await corrigerPaiement(f.body.id, p.id, { montant: 0 })).status).toBe(400);
    const ok = await corrigerPaiement(f.body.id, p.id, { montant: 40000 });
    expect(ok.status).toBe(200);
    expect(ok.body.statut).toBe("payee");
  });

  test("référence libre ancienne conservée quand seul le montant change", async () => {
    const f = await creer({ taux_tva: 0 });
    await payer(f.body.id, 50000);
    const [p] = await paiementsDe(f.body.id);
    await pool.query("UPDATE paiements SET reference = 'Ancienne référence', references_paiement = '{}' WHERE id = $1", [p.id]);
    await corrigerPaiement(f.body.id, p.id, { montant: 45000 });
    expect((await paiementsDe(f.body.id))[0].reference).toBe("Ancienne référence");
  });

  test("frais à la charge du client : la somme imputée est recalculée", async () => {
    const f = await creer({ taux_tva: 0 });
    await auth(request(app).post(`/api/factures/${f.body.id}/paiements`)).send({ montant: 50000, mode: "virement_etranger",
      references: { pays_emetteur: "France", banque_emettrice: "BNP" }, frais_retenus: 2000, frais_a_charge: "client" });
    const [p] = await paiementsDe(f.body.id);
    expect(Number(p.montant)).toBe(48000);
    await corrigerPaiement(f.body.id, p.id, { montant: 60000 });
    const [q] = await paiementsDe(f.body.id);
    expect(Number(q.montant)).toBe(58000);
    expect(Number(q.montant_verse)).toBe(60000);
    // date seule : le montant imputé ne bouge pas
    await corrigerPaiement(f.body.id, p.id, { date_paiement: "2026-11-01" });
    expect(Number((await paiementsDe(f.body.id))[0].montant)).toBe(58000);
  });

  test("droit inchangé : l'administrateur général ne corrige pas un paiement", async () => {
    const jeton = await connecter("admin_general");
    const f = await creer();
    await payer(f.body.id, 50000);
    const [p] = await paiementsDe(f.body.id);
    const r = await request(app).put(`/api/factures/${f.body.id}/paiements/${p.id}`).set("Authorization", `Bearer ${jeton}`).send({ montant: 40000 });
    expect(r.status).toBe(403);
  });
});
