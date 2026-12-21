// JURIA — garde-fous de l'état mensuel (21/12/2026) : avertissement à la création d'une dépense qui ressemble à une charge habituelle,
// indicateur « état non établi ».
const request = require("supertest");
const app = require("../server");
const { EMAIL_TEST, MDP_TEST, assurerUtilisateurTest, pool } = require("./setup");

let token;
const auth = () => ({ Authorization: `Bearer ${token}` });
const post = (url, corps = {}) => request(app).post(url).set(auth()).send(corps);
const get = (url) => request(app).get(url).set(auth());

beforeAll(async () => {
  await assurerUtilisateurTest();
  token = (await request(app).post("/auth/login").send({ email: EMAIL_TEST, mot_de_passe: MDP_TEST })).body.token;
  await pool.query("DELETE FROM etats_charges; DELETE FROM charges_modeles;");
});
afterAll(async () => { await pool.end(); });

describe("Garde-fous de l'état mensuel", () => {
  test("sans catalogue : aucun avertissement et aucun état manquant", async () => {
    expect((await get("/api/depenses/charge-habituelle?libelle=Loyer%20decembre")).body.modeles).toEqual([]);
    expect((await get("/api/charges/etats-manquants")).body).toEqual([]);
  });

  test("une dépense qui ressemble à une charge habituelle est signalée, avec l'état du mois", async () => {
    await post("/api/charges/modeles", { libelle: "Loyer bureaux", categorie: "loyer", montant_habituel: 450000, beneficiaire: "SCI Niaréla" });
    const parLibelle = (await get("/api/depenses/charge-habituelle?libelle=Paiement%20loyer%20bureaux%20d%C3%A9cembre&date_depense=2037-12-05")).body;
    expect(parLibelle.modeles.map((m) => m.libelle)).toEqual(["Loyer bureaux"]);
    expect(parLibelle.etat).toEqual({ statut: "absent", mois: "2037-12" });
    // Même bénéficiaire (casse ignorée) : signalé ; sans l'accent, pas de correspondance floue.
    const parBenef = (await get("/api/depenses/charge-habituelle?libelle=Versement&beneficiaire=sci%20niar%C3%A9la")).body;
    expect(parBenef.modeles.map((m) => m.libelle)).toEqual(["Loyer bureaux"]);
    expect((await get("/api/depenses/charge-habituelle?libelle=Versement&beneficiaire=SCI%20Niarela")).body.modeles).toEqual([]);
    await post("/api/charges/etats", { mois: "2037-12" });
    expect((await get("/api/depenses/charge-habituelle?libelle=Loyer%20bureaux&date_depense=2037-12-05")).body.etat.statut).toBe("en_preparation");
    expect((await get("/api/depenses/charge-habituelle?libelle=Fournitures%20diverses")).body.modeles).toEqual([]);
    expect((await get("/api/depenses/charge-habituelle?libelle=ab")).body.modeles).toEqual([]);
  });

  test("« état non établi » : le mois courant à partir du 20, le précédent jusqu'au 15 ; jamais si l'état existe", async () => {
    const auj = new Date();
    const jour = auj.getUTCDate();
    const ym = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const attendu = [];
    if (jour >= 20) attendu.push(ym(auj));
    if (jour <= 15) attendu.push(ym(new Date(Date.UTC(auj.getUTCFullYear(), auj.getUTCMonth() - 1, 1))));
    await pool.query("DELETE FROM etats_charges");
    expect((await get("/api/charges/etats-manquants")).body.map((m) => m.mois)).toEqual(attendu);
    for (const m of attendu) await post("/api/charges/etats", { mois: m });
    expect((await get("/api/charges/etats-manquants")).body).toEqual([]);
  });
});
