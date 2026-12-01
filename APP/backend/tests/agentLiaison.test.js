// JURIA — rôle « Agent de liaison » (01/12/2026, décision de l'utilisateur) : ses congés et son pointage, rien d'autre ;
// écarté de la messagerie, des notifications internes et de la diffusion du rôle d'audience.
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const app = require("../server");
const mailer = require("../src/mailer");
const { notifier, CATALOGUE } = require("../src/notifications");
const { CATALOGUE: ACTIONS } = require("../src/permissions");
const { SECRET } = require("../src/auth");
const { pool } = require("./setup");

let agent; let associe; let collab; let spy;
const auth = (u) => ({ Authorization: `Bearer ${u.token}` });

async function creer(role) {
  const s = Math.random().toString(36).slice(2, 9);
  const email = `liaison.${s}@jfcavocats-mali.com`;
  const { rows } = await pool.query(
    `INSERT INTO utilisateurs (code, prenom, nom, email, mot_de_passe, role, actif, valide_le)
     VALUES ($1,'Test','Liaison',$2,$3,$4::role_utilisateur,TRUE,now()) RETURNING id`,
    [`G${s.slice(0, 7)}`, email, await bcrypt.hash("TestLiaison123!", 4), role]);
  return { id: rows[0].id, email, token: jwt.sign({ sub: rows[0].id, role, nom: "Test Liaison" }, SECRET, { expiresIn: "1h" }) };
}

beforeAll(async () => {
  agent = await creer("agent_liaison");
  associe = await creer("associe");
  collab = await creer("collaborateur");
});
beforeEach(() => { spy = jest.spyOn(mailer, "envoyerEmail").mockResolvedValue({ envoye: true }); });
afterEach(() => spy.mockRestore());
afterAll(async () => { await pool.end(); });

describe("Ce que l'agent de liaison peut faire", () => {
  test("se connecter, lire son profil : deux droits seulement", async () => {
    const l = await request(app).post("/auth/login").send({ email: agent.email, mot_de_passe: "TestLiaison123!" });
    expect(l.status).toBe(200);
    const p = await request(app).get("/api/profil").set(auth(agent));
    expect(p.status).toBe(200);
    expect(p.body.permissions.sort()).toEqual(["cabinet.conge.demander", "cabinet.presence.pointer"]);
  });

  test("demander, voir et retirer son congé", async () => {
    const r = await request(app).post("/api/cabinet/conges").set(auth(agent)).send({ date_debut: "2042-01-06", date_fin: "2042-01-10" });
    expect(r.status).toBe(201);
    const liste = await request(app).get("/api/cabinet/conges").set(auth(agent));
    expect(liste.body.map((c) => c.id)).toEqual([r.body.id]);
    expect((await request(app).get("/api/cabinet/conges/verifier-doublon?date_debut=2042-01-06&date_fin=2042-01-10").set(auth(agent))).status).toBe(200);
    expect((await request(app).delete(`/api/cabinet/conges/${r.body.id}`).set(auth(agent))).status).toBe(204);
  });

  test("pointer et lire son pointage, pas celui d'un autre", async () => {
    const r = await request(app).post("/api/cabinet/presences").set(auth(agent)).send({ date_jour: "2026-09-21", heure_arrivee: "08:00", heure_depart: "16:00" });
    expect(r.status).toBeLessThan(300);
    expect((await request(app).get("/api/cabinet/presences?mois=2026-09-01").set(auth(agent))).status).toBe(200);
    expect((await request(app).get(`/api/cabinet/presences?utilisateur_id=${collab.id}`).set(auth(agent))).status).toBe(403);
  });
});

describe("Tout le reste est fermé", () => {
  // Toutes les routes déclarées par le serveur, lues dans server.js : une rubrique ajoutée plus tard est testée d'office.
  const montages = [...fs.readFileSync(path.join(__dirname, "../server.js"), "utf8")
    .matchAll(/app\.use\("(\/api\/[a-z-]+)"/g)].map((m) => m[1]);
  const routes = [...new Set(montages)].flatMap((m) => {
    const src = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
    const fichiers = [...src.matchAll(new RegExp(`app\\.use\\("${m}",[^\\n]*require\\("(\\./src/routes/[A-Za-z-]+)"\\)`, "g"))].map((x) => x[1]);
    return fichiers.flatMap((f) => require(path.join("..", f)).stack
      .filter((c) => c.route)
      .flatMap((c) => Object.keys(c.route.methods).map((v) => [v, m + c.route.path.replace(/:[A-Za-z_]+/g, "00000000-0000-0000-0000-000000000000")])));
  });
  const permis = (u) => /^\/api\/(profil|cabinet\/conges|cabinet\/presences)(\/|$)/.test(u);

  test("chaque autre adresse de l'application répond 403", async () => {
    const fermees = routes.filter(([, u]) => !permis(u) && u !== "/api/messagerie/stream");
    expect(fermees.length).toBeGreaterThan(200);
    const ouvertes = [];
    for (const [verbe, url] of fermees) {
      const r = await request(app)[verbe](url).set(auth(agent)).send({});
      if (r.status !== 403) ouvertes.push(`${verbe.toUpperCase()} ${url} → ${r.status}`);
    }
    expect(ouvertes).toEqual([]);
  }, 60000);

  test("flux de la messagerie fermé ; variantes d'écriture des adresses fermées", async () => {
    expect((await request(app).get(`/api/messagerie/stream?token=${agent.token}`)).status).toBe(403);
    for (const u of ["/API/Dossiers", "/api/profil-x", "/api/cabinet/equipe", "/api/cabinet/bulletins", "/api/cabinet/congesx", "/api/dossiers?x=/api/profil"]) {
      expect([403, 404]).toContain((await request(app).get(u).set(auth(agent))).status);
    }
  });

  test("il ne décide pas des congés", async () => {
    const c = await request(app).post("/api/cabinet/conges").set(auth(collab)).send({ date_debut: "2042-02-03", date_fin: "2042-02-04" });
    expect((await request(app).post(`/api/cabinet/conges/${c.body.id}/decision`).set(auth(agent)).send({ statut: "approuve" })).status).toBe(403);
  });
});

describe("Matrice, délégations et envois", () => {
  test("la Matrice et les délégations refusent de lui ouvrir une autre action", async () => {
    const refus = await request(app).put("/api/acces/permissions").set(auth(associe)).send({ role: "agent_liaison", action_code: "cabinet.consulter", autorise: true });
    expect(refus.status).toBe(400);
    expect((await request(app).put("/api/acces/permissions").set(auth(associe)).send({ role: "agent_liaison", action_code: "cabinet.consulter", autorise: false })).status).toBe(200);
    expect((await request(app).put("/api/acces/permissions").set(auth(associe)).send({ role: "agent_liaison", action_code: "cabinet.presence.pointer", autorise: true })).status).toBe(200);
    const d = await request(app).post("/api/acces/delegations").set(auth(associe))
      .send({ utilisateur_id: agent.id, description: "essai", action_code: "cabinet.consulter" });
    expect(d.status).toBe(400);
    const m = await request(app).get("/api/acces/permissions").set(auth(associe));
    expect(m.body.roles).toContain("agent_liaison");
    for (const a of ACTIONS) {
      const attendu = ["cabinet.conge.demander", "cabinet.presence.pointer"].includes(a.code);
      expect([a.code, !!m.body.valeurs[`agent_liaison::${a.code}`]]).toEqual([a.code, attendu]);
    }
  });

  test("pas de conversation avec lui, pas de notification interne", async () => {
    const r = await request(app).post("/api/messagerie/conversations").set(auth(associe)).send({ participants: [agent.id] });
    expect(r.status).toBe(400);
    const crees = await notifier({ type: Object.keys(CATALOGUE)[0], destinataires: [agent.id] });
    expect(crees).toEqual([]);
  });

  test("l'administration générale peut saisir son congé, et l'agent le voit", async () => {
    const admin = await creer("admin_general");
    const r = await request(app).post("/api/cabinet/conges").set(auth(admin)).send({ utilisateur_id: agent.id, date_debut: "2042-03-03", date_fin: "2042-03-04" });
    expect(r.status).toBe(201);
    expect((await request(app).get("/api/cabinet/conges").set(auth(agent))).body.some((c) => c.id === r.body.id)).toBe(true);
  });
});
