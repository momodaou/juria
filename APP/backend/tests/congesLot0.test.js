// JURIA — Congés, lot 0 (01/12/2026, décisions de l'utilisateur) : saisie au nom d'autrui réservée à
// l'administration générale, confidentialité, pas de décision sur sa propre demande, droits d'approbation
// (associés + associé fondateur), journal d'audit, chevauchements bloqués, nombre de jours.
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

let associe; let fondateur; let adminGen; let adminIt; let comptable; let spy;
const auth = (u) => ({ Authorization: `Bearer ${u.token}` });

async function creer(role, { actif = true } = {}) {
  const s = Math.random().toString(36).slice(2, 9);
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Lot','Zéro',$2,$3,$4::role_utilisateur,$5,now()) RETURNING id`,
    [`L${s.slice(0, 7)}`, `lot0.${s}@jfcavocats-mali.com`, await bcrypt.hash("TestLot0123!", 4), role, actif]);
  return { id: rows[0].id, token: jwt.sign({ sub: rows[0].id, role, nom: "Lot Zéro" }, SECRET, { expiresIn: "1h" }) };
}
const demander = (u, corps) => request(app).post("/api/cabinet/conges").set(auth(u)).send({ type: "annuel", ...corps });
const decider = (u, id, statut = "approuve") => request(app).post(`/api/cabinet/conges/${id}/decision`).set(auth(u)).send({ statut });
const liste = async (u) => (await request(app).get("/api/cabinet/conges").set(auth(u))).body;
const journal = async (id) => (await pool.query(
  "SELECT action, utilisateur_id, details FROM journal_audit WHERE entite = 'conges' AND entite_id = $1::uuid AND action <> 'email_conge' ORDER BY horodatage", [id])).rows;

beforeAll(async () => {
  associe = await creer("associe");
  fondateur = await creer("associe_fondateur");
  adminGen = await creer("admin_general");
  adminIt = await creer("admin_it");
  comptable = await creer("comptable");
});
beforeEach(() => { spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true }); });
afterEach(() => spy.mockRestore());
afterAll(async () => { await pool.end(); });

describe("Saisie au nom d'une autre personne", () => {
  test("un associé peut saisir pour autrui (décision du 11/12/2026)", async () => {
    const m = await creer("collaborateur");
    const r = await demander(associe, { utilisateur_id: m.id, date_debut: "2040-01-20", date_fin: "2040-01-21" });
    expect(r.status).toBe(201);
    const { rows: [c] } = await pool.query("SELECT saisi_par FROM conges WHERE id = $1", [r.body.id]);
    expect(c.saisi_par).toBe(associe.id);
  });

  test("un collaborateur ou l'administrateur IT ne peuvent pas ; l'administration générale peut", async () => {
    const a = await creer("collaborateur");
    const b = await creer("collaborateur");
    for (const u of [a, adminIt]) {
      const r = await demander(u, { utilisateur_id: b.id, date_debut: "2040-01-02", date_fin: "2040-01-03" });
      expect(r.status).toBe(403);
    }
    const r = await demander(adminGen, { utilisateur_id: b.id, date_debut: "2040-01-02", date_fin: "2040-01-03" });
    expect(r.status).toBe(201);
    const { rows: [c] } = await pool.query("SELECT utilisateur_id, saisi_par FROM conges WHERE id = $1", [r.body.id]);
    expect(c).toEqual({ utilisateur_id: b.id, saisi_par: adminGen.id });
    const j = await journal(r.body.id);
    expect(j.map((x) => x.action)).toEqual(["creer_conge_pour_autrui"]);
    expect(j[0].utilisateur_id).toBe(adminGen.id);
    expect(j[0].details).toMatchObject({ membre_id: b.id, du: "2040-01-02", au: "2040-01-03" });
  });

  test("envoyer son propre identifiant reste une demande pour soi, sans « saisi par »", async () => {
    const a = await creer("collaborateur");
    const r = await demander(a, { utilisateur_id: a.id.toUpperCase(), date_debut: "2040-01-10", date_fin: "2040-01-11" });
    expect(r.status).toBe(201);
    const { rows: [c] } = await pool.query("SELECT saisi_par FROM conges WHERE id = $1", [r.body.id]);
    expect(c.saisi_par).toBeNull();
  });

  test("refusée pour un stagiaire, un compte inactif ou un identifiant invalide", async () => {
    const stagiaire = await creer("stagiaire");
    const inactif = await creer("collaborateur", { actif: false });
    const dates = { date_debut: "2040-02-02", date_fin: "2040-02-03" };
    expect((await demander(adminGen, { utilisateur_id: stagiaire.id, ...dates })).status).toBe(400);
    expect((await demander(adminGen, { utilisateur_id: inactif.id, ...dates })).status).toBe(404);
    expect((await demander(adminGen, { utilisateur_id: "n-importe-quoi", ...dates })).status).toBe(400);
    expect((await demander(stagiaire, dates)).status).toBe(403);
  });

  test("la personne qui a saisi peut suivre et retirer la demande", async () => {
    const m = await creer("archiviste");
    const id = (await demander(adminGen, { utilisateur_id: m.id, date_debut: "2040-03-02", date_fin: "2040-03-03" })).body.id;
    const vue = await liste(adminGen);
    const ligne = vue.find((c) => c.id === id);
    expect(ligne.saisi_par_nom).toBe("Lot Zéro");
    expect((await liste(m)).some((c) => c.id === id)).toBe(true);
    expect((await request(app).delete(`/api/cabinet/conges/${id}`).set(auth(adminGen))).status).toBe(204);
    expect((await journal(id)).map((x) => x.action)).toEqual(["creer_conge_pour_autrui", "retirer_conge"]);
  });
});

describe("Confidentialité", () => {
  test("ni la liste ni la vérification de doublon ne montrent les congés d'autrui sans le droit de décision", async () => {
    const a = await creer("collaborateur");
    const b = await creer("collaborateur");
    await demander(b, { type: "maladie", date_debut: "2040-04-02", date_fin: "2040-04-03", motif: "Confidentiel" });
    const url = `/api/cabinet/conges/verifier-doublon?date_debut=2040-04-02&date_fin=2040-04-03&utilisateur_id=${b.id}`;
    for (const u of [a, adminGen, adminIt, comptable]) {
      expect((await request(app).get(url).set(auth(u))).body).toEqual([]);
      expect((await liste(u)).some((c) => c.utilisateur_id === b.id)).toBe(false);
    }
    expect((await request(app).get(url).set(auth(associe))).body.length).toBe(1);
    expect((await liste(fondateur)).some((c) => c.utilisateur_id === b.id)).toBe(true);
  });

  test("tableau de bord : le type de congé n'est communiqué qu'à qui décide", async () => {
    const b = await creer("collaborateur");
    await demander(b, { type: "maladie", date_debut: "2000-01-03", date_fin: "2000-01-04" });
    const lire = async (u) => (await request(app).get("/api/dashboard/detail/conges").set(auth(u))).body
      .find((x) => String(x.date_debut).startsWith("2000-01-0"));
    expect((await lire(comptable)).type).toBeNull();
    expect((await lire(adminGen)).type).toBeNull();
    expect((await lire(associe)).type).toBe("maladie");
  });
});

describe("Décision", () => {
  test("personne ne décide de sa propre demande ; un autre associé le peut", async () => {
    const id = (await demander(associe, { date_debut: "2040-05-02", date_fin: "2040-05-03" })).body.id;
    expect((await decider(associe, id)).status).toBe(403);
    expect((await decider(associe, id, "refuse")).status).toBe(403);
    expect((await decider(fondateur, id)).status).toBe(200);
    const j = await journal(id);
    expect(j.map((x) => x.action)).toEqual(["creer_conge", "approuver_conge"]);
    expect(j[1].utilisateur_id).toBe(fondateur.id);
    const id2 = (await demander(fondateur, { date_debut: "2040-05-09", date_fin: "2040-05-10" })).body.id;
    expect((await decider(fondateur, id2)).status).toBe(403);
    expect((await decider(associe, id2, "refuse")).status).toBe(200);
    expect((await journal(id2)).map((x) => x.action)).toEqual(["creer_conge", "refuser_conge"]);
  });

  test("l'administrateur IT et l'administration générale ne décident plus ; le comptable peut demander", async () => {
    const r = await demander(comptable, { date_debut: "2040-06-02", date_fin: "2040-06-03" });
    expect(r.status).toBe(201);
    expect((await decider(adminIt, r.body.id)).status).toBe(403);
    expect((await decider(adminGen, r.body.id)).status).toBe(403);
    expect((await decider(associe, r.body.id)).status).toBe(200);
    expect((await request(app).post(`/api/cabinet/conges/${r.body.id}/annuler`).set(auth(adminIt)).send({})).status).toBe(403);
    expect((await request(app).post(`/api/cabinet/conges/${r.body.id}/annuler`).set(auth(fondateur)).send({})).status).toBe(200);
    expect((await journal(r.body.id)).map((x) => x.action)).toEqual(["creer_conge", "approuver_conge", "annuler_conge"]);
  });

  test("le journal d'audit ne reprend ni le type ni le motif", async () => {
    const a = await creer("collaborateur");
    const id = (await demander(a, { type: "maladie", motif: "Confidentiel", date_debut: "2040-07-02", date_fin: "2040-07-03" })).body.id;
    const texte = JSON.stringify(await journal(id));
    expect(texte).not.toMatch(/maladie|Confidentiel/);
  });
});

describe("Chevauchements, dates et durée", () => {
  test("deux congés actifs ne se recoupent pas ; après refus ou retrait, les dates redeviennent libres", async () => {
    const a = await creer("collaborateur");
    const premier = await demander(a, { date_debut: "2040-08-10", date_fin: "2040-08-14" });
    expect(premier.status).toBe(201);
    for (const [d, f] of [["2040-08-10", "2040-08-14"], ["2040-08-14", "2040-08-20"], ["2040-08-01", "2040-08-10"], ["2040-08-11", "2040-08-12"]]) {
      const r = await demander(a, { date_debut: d, date_fin: f });
      expect(r.status).toBe(409);
      expect(r.body.error).toContain("10/08/2040 au 14/08/2040");
    }
    expect((await demander(a, { date_debut: "2040-08-15", date_fin: "2040-08-16" })).status).toBe(201); // jours voisins
    const b = await creer("collaborateur");
    expect((await demander(b, { date_debut: "2040-08-10", date_fin: "2040-08-14" })).status).toBe(201); // autre personne
    expect((await decider(associe, premier.body.id, "refuse")).status).toBe(200);
    expect((await demander(a, { date_debut: "2040-08-10", date_fin: "2040-08-14" })).status).toBe(201);
  });

  test("deux envois simultanés : un seul passe", async () => {
    const a = await creer("collaborateur");
    const dates = { date_debut: "2040-09-03", date_fin: "2040-09-07" };
    const r = await Promise.all([demander(a, dates), demander(a, dates), demander(a, dates)]);
    expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409]);
  });

  test("un chevauchement ancien ne peut pas être approuvé deux fois", async () => {
    const a = await creer("collaborateur");
    const ids = [];
    for (let i = 0; i < 2; i += 1) {
      const { rows: [c] } = await pool.query(
        "INSERT INTO conges (utilisateur_id, date_debut, date_fin) VALUES ($1,'2040-10-01','2040-10-05') RETURNING id", [a.id]);
      ids.push(c.id);
    }
    expect((await decider(associe, ids[0])).status).toBe(200);
    expect((await decider(associe, ids[1])).status).toBe(409);
    expect((await decider(associe, ids[1], "refuse")).status).toBe(200);
  });

  test("dates invalides ou inversées refusées ; nombre de jours calendaires renvoyé", async () => {
    const a = await creer("collaborateur");
    expect((await demander(a, { date_debut: "2040-11-10", date_fin: "2040-11-09" })).status).toBe(400);
    expect((await demander(a, { date_debut: "2041-02-30", date_fin: "2041-03-02" })).status).toBe(400);
    await demander(a, { date_debut: "2040-11-28", date_fin: "2040-12-04" });
    expect((await liste(a))[0].nb_jours).toBe(7);
  });
});
