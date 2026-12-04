// JURIA — confidentialité des honoraires, lot A (04/12/2026) : droits « Voir » et « Modifier » les honoraires.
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
  for (const r of [...AVEC, ...SANS]) await creer(r);
  clientId = (await request(app).post("/api/clients").set(auth("associe")).send({ type: "morale", denomination: `Honoraires ${Date.now()}` })).body.id;
  const d = await ouvrir("associe", { montant_convenu: 6666000 });
  dossierId = d.body.id;
  lettreId = d.body.lettre_mission_document_id;
  await request(app).post("/api/factures").set(auth("associe"))
    .send({ dossier_id: dossierId, client_id: clientId, montant_ht: 1000000, avec_tva: true, devise: "XOF", mode: "forfait" });
});
afterAll(async () => { spy.mockRestore(); await pool.end(); });

test("total facturé et montant convenu : visibles avec le droit seulement, le statut reste pour tous", async () => {
  expect(lettreId).toBeTruthy();
  for (const role of [...AVEC, ...SANS]) {
    const voit = AVEC.includes(role);
    const fiche = (await request(app).get(`/api/dossiers/${dossierId}`).set(auth(role))).body;
    expect([role, fiche.montant_convenu_xof && Number(fiche.montant_convenu_xof)]).toEqual([role, voit ? 6666000 : null]);
    expect([role, fiche.cumul_xof && Number(fiche.cumul_xof), fiche.a_facture]).toEqual([role, voit ? 1180000 : null, true]);
    const liste = (await request(app).get(`/api/dossiers?client_id=${clientId}`).set(auth(role))).body;
    expect([role, liste[0].a_facture, liste[0].cumul_xof === null]).toEqual([role, true, !voit]);
  }
});

test("lettre de mission : absente de la liste et refusée au téléchargement sans le droit", async () => {
  for (const role of [...AVEC, ...SANS]) {
    const voit = AVEC.includes(role);
    const docs = (await request(app).get(`/api/dossiers/${dossierId}/documents`).set(auth(role))).body;
    expect([role, docs.some((x) => x.id === lettreId)]).toEqual([role, voit]);
    const dl = await request(app).get(`/api/documents/${lettreId}/download`).set(auth(role));
    expect([role, dl.status === 403]).toEqual([role, !voit]);
  }
  for (const u of [`/api/actes/${lettreId}/pdf`, `/api/actes/${lettreId}/docx`]) {
    expect((await request(app).get(u).set(auth("juriste"))).status).toBe(403);
  }
  expect((await request(app).post("/api/actes/generer").set(auth("juriste")).send({ dossier_id: dossierId, mode: "modele", modele_code: "lettre_mission" })).status).toBe(403);
});

test("un dépôt nommé « lettre de mission » est protégé de la même façon", async () => {
  const r = await request(app).post("/api/documents").set(auth("associe"))
    .field("dossier_id", dossierId).field("nom", "Lettre de mission signée").attach("fichier", Buffer.from("x"), "signee.txt");
  expect(r.status).toBe(201);
  expect((await request(app).get(`/api/documents/${r.body.id}/download`).set(auth("assistante"))).status).toBe(403);
});

test("montant convenu : modifié par les associés et l'administration générale seulement", async () => {
  for (const role of ["collaborateur", "assistante", "juriste", "admin_it", "archiviste"]) {
    const r = await request(app).put(`/api/dossiers/${dossierId}`).set(auth(role)).send({ montant_convenu: 1 });
    expect([role, r.status]).toEqual([role, 403]);
  }
  // le montant inchangé, renvoyé par le formulaire, ne bloque pas une autre modification
  expect((await request(app).put(`/api/dossiers/${dossierId}`).set(auth("collaborateur")).send({ montant_convenu: 6666000, objet: "Mise à jour" })).status).toBe(200);
  expect((await request(app).put(`/api/dossiers/${dossierId}`).set(auth("admin_general")).send({ montant_convenu: 7000000 })).status).toBe(200);
  expect((await ouvrir("collaborateur", { montant_convenu: 5 })).status).toBe(403);
  expect((await ouvrir("collaborateur", {})).status).toBe(201);
});

test("abonnement : montant masqué sans le droit de voir, réservé pour la saisie et le retrait", async () => {
  const conv = { abonnement_periodicite: "mensuelle", abonnement_prochaine_facturation: "2027-01-05" };
  const put = (role, corps) => request(app).put(`/api/clients/${clientId}/abonnement`).set(auth(role)).send(corps);
  expect((await put("assistante", { ...conv, montant_convenu: 900000 })).status).toBe(403);
  expect((await put("associe_fondateur", { ...conv, montant_convenu: 900000 })).status).toBe(200);
  expect((await put("stagiaire", { ...conv, montant_convenu: 1 })).status).toBe(403);
  expect((await put("collaborateur", {})).status).toBe(403);
  const r = await put("assistante", conv); // périodicité sans toucher au montant
  expect([r.status, r.body.abonnement_montant_convenu_xof]).toEqual([200, null]);
  for (const role of [...AVEC, ...SANS]) {
    const fiche = (await request(app).get(`/api/clients/${clientId}`).set(auth(role))).body;
    expect([role, fiche.abonnement_montant_convenu_xof && Number(fiche.abonnement_montant_convenu_xof)])
      .toEqual([role, AVEC.includes(role) ? 900000 : null]);
  }
});
