// JURIA — Messagerie instantanée interne (distincte du « Fil du dossier »
// de communications.js, qui est un journal de traçabilité, pas un canal de
// discussion). Diffusion en direct : voir messagerie-bus.js.
const express = require("express");
const jwt = require("jsonwebtoken");
const { pool } = require("../db");
const { SECRET, authenticate } = require("../auth");
const { horsPerimetre, CODES_ROLES_LIMITES, MESSAGE_PERIMETRE } = require("../rolesLimites");
const { requirePermission } = require("../permissions");
const { logAudit } = require("../audit");
const bus = require("../messagerie-bus");

const router = express.Router();

// Toutes les routes de ce module exigent une authentification, SAUF /stream
// qui ne peut pas passer par le middleware standard (EventSource ne pose
// pas d'en-tête Authorization) — elle vérifie son propre jeton en query,
// voir plus bas.
router.use((req, res, next) => (req.path === "/stream" ? next() : authenticate(req, res, next)));

// Connexion d'écoute LISTEN dédiée, démarrée une fois au chargement du
// module (donc une fois par instance Cloud Run). Mêmes paramètres que le
// pool de db.js. Sautée sous Jest (NODE_ENV=test, positionné automatiquement
// par le runner) : une connexion PG maintenue ouverte indéfiniment empêche
// le process de test de se terminer proprement.
if (process.env.NODE_ENV !== "test") {
  bus.demarrerEcoute({
    host: process.env.DB_HOST || "localhost",
    user: process.env.DB_USER || "juria_app",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "juria",
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 5432,
  });
}

// Vérifie l'appartenance de l'utilisateur à une conversation ; lève une
// erreur 403/404 gérée par l'appelant si absent.
async function estParticipant(conversationId, utilisateurId) {
  const { rows } = await pool.query(
    "SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND utilisateur_id = $2",
    [conversationId, utilisateurId]
  );
  return !!rows[0];
}

// GET /api/messagerie/conversations — mes conversations, dernier message
// et nombre de non-lus (messages postés après dernier_lu_le, ou tous si
// jamais lu).
//
// Masquer/archiver/supprimer (13/09/2026) : purement personnel, filtré ici
// uniquement pour l'appelant — jamais visible dans la liste des autres
// participants. `?masquees=true` bascule vers l'écran de récupération des
// conversations masquées (les seules qui ne reviennent jamais toutes
// seules, contrairement à archivée/supprimée qui réapparaissent dès qu'un
// nouveau message arrive — voir schema.sql pour le détail du calcul).
//
// `dossier_numero` (10/10/2026, Bloc C du diagnostic "instruction avocat
// -> collaborateur" — voir CLAUDE.md) : jusqu'ici seul `dossier_id` était
// exposé, insuffisant pour afficher un libellé lisible côté écran (bouton
// "Transformer en tâche" sur un message, a besoin d'un numéro affichable).
router.get("/conversations", async (req, res) => {
  const listerMasquees = req.query.masquees === "true";
  try {
    const { rows } = await pool.query(
      `WITH base AS (
         SELECT c.id, c.titre, c.dossier_id, d.numero AS dossier_numero, c.cree_le,
                cp.dernier_lu_le, cp.masquee_le, cp.archivee_le, cp.supprimee_le,
                (SELECT array_agg(u.prenom || ' ' || u.nom ORDER BY u.prenom)
                   FROM conversation_participants cp2 JOIN utilisateurs u ON u.id = cp2.utilisateur_id
                   WHERE cp2.conversation_id = c.id AND cp2.utilisateur_id <> $1) AS autres_participants,
                -- Alignés index par index avec autres_participants (même ORDER BY) — 13/09/2026,
                -- présence : permet au client de savoir QUI afficher en ligne/hors ligne
                -- sans dépendre d'une correspondance fragile sur le nom affiché.
                (SELECT array_agg(u.id ORDER BY u.prenom)
                   FROM conversation_participants cp2 JOIN utilisateurs u ON u.id = cp2.utilisateur_id
                   WHERE cp2.conversation_id = c.id AND cp2.utilisateur_id <> $1) AS autres_participants_ids,
                -- 12/10/2026 — avatar (initiales demandées par l'utilisateur,
                -- puis remplacées par le code utilisateur sur sa suggestion :
                -- déjà garanti unique par construction, contrairement à des
                -- initiales calculées sur le nom qui se seraient révélées en
                -- collision réelle sur l'effectif actuel — Mohamed Daou/
                -- Mahamane Djiteye auraient tous deux donné "MD". Même
                -- alignement index par index que les 2 tableaux ci-dessus.
                (SELECT array_agg(u.code ORDER BY u.prenom)
                   FROM conversation_participants cp2 JOIN utilisateurs u ON u.id = cp2.utilisateur_id
                   WHERE cp2.conversation_id = c.id AND cp2.utilisateur_id <> $1) AS autres_participants_codes,
                (SELECT m.contenu FROM messages m WHERE m.conversation_id = c.id ORDER BY m.cree_le DESC LIMIT 1) AS dernier_message,
                (SELECT m.cree_le FROM messages m WHERE m.conversation_id = c.id ORDER BY m.cree_le DESC LIMIT 1) AS dernier_message_le,
                (SELECT COUNT(*) FROM messages m
                   WHERE m.conversation_id = c.id
                     AND m.cree_le > COALESCE(cp.dernier_lu_le, 'epoch'::timestamptz)
                     AND m.auteur_id <> $1) AS non_lus
         FROM conversations c
         LEFT JOIN dossiers d ON d.id = c.dossier_id
         JOIN conversation_participants cp ON cp.conversation_id = c.id AND cp.utilisateur_id = $1
       )
       SELECT id, titre, dossier_id, dossier_numero, cree_le, dernier_lu_le, autres_participants,
              autres_participants_ids, autres_participants_codes, dernier_message, dernier_message_le, non_lus
       FROM base
       WHERE ${listerMasquees
         ? "masquee_le IS NOT NULL"
         : `masquee_le IS NULL
            AND (archivee_le IS NULL OR archivee_le < COALESCE(dernier_message_le, 'epoch'::timestamptz))
            AND (supprimee_le IS NULL OR supprimee_le < COALESCE(dernier_message_le, 'epoch'::timestamptz))`}
       ORDER BY dernier_message_le DESC NULLS LAST, cree_le DESC`,
      [req.user.sub]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// Petite fabrique pour les 5 actions "personnelles" sur une conversation
// (masquer/afficher/archiver/désarchiver/supprimer) : même vérification
// de participation, même colonne à poser à `now()` ou NULL, même
// journalisation d'audit — seul le nom de colonne/action varie.
function actionPersonnelleConversation(colonne, valeur, actionCode, auditAction) {
  return async (req, res) => {
    try {
      if (!(await estParticipant(req.params.id, req.user.sub))) {
        return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
      }
      await pool.query(
        `UPDATE conversation_participants SET ${colonne} = ${valeur}
         WHERE conversation_id = $1 AND utilisateur_id = $2`,
        [req.params.id, req.user.sub]
      );
      await logAudit({ utilisateurId: req.user.sub, action: auditAction, entite: "conversations", entiteId: req.params.id, ip: req.ip });
      res.status(204).send();
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Erreur serveur" });
    }
  };
}

router.post("/conversations/:id/masquer", requirePermission("messagerie.conversation.masquer"),
  actionPersonnelleConversation("masquee_le", "now()", "messagerie.conversation.masquer", "masquer_conversation"));
router.post("/conversations/:id/afficher", requirePermission("messagerie.conversation.masquer"),
  actionPersonnelleConversation("masquee_le", "NULL", "messagerie.conversation.masquer", "afficher_conversation"));
router.post("/conversations/:id/archiver", requirePermission("messagerie.conversation.archiver"),
  actionPersonnelleConversation("archivee_le", "now()", "messagerie.conversation.archiver", "archiver_conversation"));
router.post("/conversations/:id/desarchiver", requirePermission("messagerie.conversation.archiver"),
  actionPersonnelleConversation("archivee_le", "NULL", "messagerie.conversation.archiver", "desarchiver_conversation"));
// Supprimer (soi-même) : pose seulement la barrière temporelle — jamais de
// retour en arrière possible (contrairement à masquer/archiver, symétriques),
// cohérent avec la sémantique "suppression" plutôt que "rangement".
router.post("/conversations/:id/supprimer", requirePermission("messagerie.conversation.supprimer"),
  actionPersonnelleConversation("supprimee_le", "now()", "messagerie.conversation.supprimer", "supprimer_conversation"));

// PUT /api/messagerie/conversations/:id/titre  { titre: string|null }
// 12/10/2026 (audit messagerie demandé par l'utilisateur — « titre
// conversation ») : jusqu'ici le titre ne pouvait être posé qu'à la
// création, jamais corrigé — pour un groupe sans titre explicite, le seul
// affichage possible restait la liste (souvent longue, tronquée à
// l'écran) de tous les autres participants. `titre` est une propriété
// PARTAGÉE de la conversation (pas personnelle comme masquer/archiver/
// supprimer) — réutilise la permission `messagerie.creer_conversation`
// (gérer les métadonnées d'une conversation, même esprit que la créer)
// plutôt qu'une nouvelle entrée de catalogue pour un seul bouton.
// Chaîne vide normalisée en NULL (retour à l'affichage auto par noms).
router.put("/conversations/:id/titre", requirePermission("messagerie.creer_conversation"), async (req, res) => {
  const titre = (req.body?.titre || "").trim() || null;
  try {
    if (!(await estParticipant(req.params.id, req.user.sub))) {
      return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
    }
    const { rows } = await pool.query(
      "UPDATE conversations SET titre = $1 WHERE id = $2 RETURNING id, titre",
      [titre, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: "Conversation introuvable" });

    // Diffusé aux autres participants (titre partagé, pas personnel) pour
    // que leur liste se mette à jour sans attendre un rechargement.
    const autres = await pool.query(
      "SELECT utilisateur_id FROM conversation_participants WHERE conversation_id = $1 AND utilisateur_id <> $2",
      [req.params.id, req.user.sub]
    );
    await bus.publier(pool, autres.rows.map((r) => r.utilisateur_id), {
      type: "titre", conversation_id: req.params.id, titre: rows[0].titre,
    });

    await logAudit({ utilisateurId: req.user.sub, action: "renommer_conversation", entite: "conversations", entiteId: req.params.id, details: { titre }, ip: req.ip });
    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/messagerie/non-lus — total, pour la pastille de la barre latérale.
router.get("/non-lus", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(*) AS total FROM messages m
       JOIN conversation_participants cp ON cp.conversation_id = m.conversation_id AND cp.utilisateur_id = $1
       WHERE m.cree_le > COALESCE(cp.dernier_lu_le, 'epoch'::timestamptz) AND m.auteur_id <> $1
         -- Même visibilité que la liste des conversations : une conversation
         -- masquée, archivée ou supprimée (sans nouveau message depuis) ne
         -- compte pas, sinon la pastille reste allumée sans rien à lire.
         AND cp.masquee_le IS NULL
         AND (cp.supprimee_le IS NULL OR m.cree_le > cp.supprimee_le)
         AND (cp.archivee_le IS NULL
              OR cp.archivee_le < (SELECT MAX(m2.cree_le) FROM messages m2 WHERE m2.conversation_id = m.conversation_id))`,
      [req.user.sub]
    );
    res.json({ total: Number(rows[0].total) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/messagerie/conversations  { participants: [id,...], titre?, dossier_id? }
router.post("/conversations", requirePermission("messagerie.creer_conversation"), async (req, res) => {
  const b = req.body || {};
  const participants = Array.isArray(b.participants) ? b.participants.filter(Boolean) : [];
  if (participants.length === 0) return res.status(400).json({ error: "Au moins un autre participant requis" });
  const tousParticipants = [...new Set([req.user.sub, ...participants])];
  const client = await pool.connect();
  try {
    const { rows: limites } = await client.query(
      "SELECT 1 FROM utilisateurs WHERE id = ANY($1::uuid[]) AND role::text = ANY($2::text[]) LIMIT 1", [participants, CODES_ROLES_LIMITES]);
    if (limites.length) return res.status(400).json({ error: "Une personne choisie n'a pas accès à la messagerie." });
    await client.query("BEGIN");
    const conv = await client.query(
      `INSERT INTO conversations (titre, dossier_id, cree_par) VALUES ($1,$2,$3) RETURNING id, titre, dossier_id, cree_le`,
      [b.titre || null, b.dossier_id || null, req.user.sub]
    );
    for (const uid of tousParticipants) {
      await client.query(
        "INSERT INTO conversation_participants (conversation_id, utilisateur_id) VALUES ($1,$2)",
        [conv.rows[0].id, uid]
      );
    }
    await client.query("COMMIT");
    res.status(201).json(conv.rows[0]);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(e);
    res.status(400).json({ error: e.message });
  } finally {
    client.release();
  }
});

// GET /api/messagerie/conversations/:id/messages?avant=<ISO>  (page de 50)
//
// Deux filtres personnels appliqués ici (13/09/2026), uniquement pour
// l'appelant, jamais visibles chez les autres participants :
//  - `supprimee_le` (suppression de toute la conversation) : barrière
//    définitive, les messages antérieurs ne sont même plus renvoyés.
//  - `messages_masques` (suppression d'UN message précis) : le message
//    reste à sa place dans le fil (pour ne pas casser la chronologie
//    visuellement), mais son contenu est remplacé par `null`/`masque:true`
//    — jamais transmis au client qui l'a supprimé chez lui.
router.get("/conversations/:id/messages", async (req, res) => {
  try {
    if (!(await estParticipant(req.params.id, req.user.sub))) {
      return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
    }
    const params = [req.params.id, req.user.sub];
    let clause = "";
    if (req.query.avant) { params.push(req.query.avant); clause = "AND m.cree_le < $3"; }
    const { rows } = await pool.query(
      `SELECT m.id, CASE WHEN mm.message_id IS NULL THEN m.contenu ELSE NULL END AS contenu,
              (mm.message_id IS NOT NULL) AS masque,
              m.cree_le, m.auteur_id, m.important, u.prenom || ' ' || u.nom AS auteur
       FROM messages m
       JOIN utilisateurs u ON u.id = m.auteur_id
       JOIN conversation_participants cp ON cp.conversation_id = m.conversation_id AND cp.utilisateur_id = $2
       LEFT JOIN messages_masques mm ON mm.message_id = m.id AND mm.utilisateur_id = $2
       WHERE m.conversation_id = $1
         AND (cp.supprimee_le IS NULL OR m.cree_le > cp.supprimee_le)
         ${clause}
       ORDER BY m.cree_le DESC LIMIT 50`,
      params
    );
    res.json(rows.reverse());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// DELETE /api/messagerie/conversations/:id/messages/:messageId — supprime
// UN message, pour soi-même uniquement (les autres participants continuent
// de le voir normalement). Idempotent (ON CONFLICT DO NOTHING).
router.delete("/conversations/:id/messages/:messageId", requirePermission("messagerie.message.supprimer"), async (req, res) => {
  try {
    if (!(await estParticipant(req.params.id, req.user.sub))) {
      return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
    }
    const { rowCount } = await pool.query(
      `INSERT INTO messages_masques (message_id, utilisateur_id)
       SELECT id, $2 FROM messages WHERE id = $1 AND conversation_id = $3
       ON CONFLICT DO NOTHING`,
      [req.params.messageId, req.user.sub, req.params.id]
    );
    if (!rowCount) {
      const existant = await pool.query("SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2", [req.params.messageId, req.params.id]);
      if (!existant.rows[0]) return res.status(404).json({ error: "Message introuvable" });
    }
    await logAudit({ utilisateurId: req.user.sub, action: "supprimer_message", entite: "messages", entiteId: req.params.messageId, ip: req.ip });
    res.status(204).send();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/messagerie/conversations/:id/messages  { contenu, important? }
router.post("/conversations/:id/messages", requirePermission("messagerie.envoyer_message"), async (req, res) => {
  const contenu = (req.body?.contenu || "").trim();
  if (!contenu) return res.status(400).json({ error: "contenu requis" });
  const important = req.body?.important === true;
  try {
    if (!(await estParticipant(req.params.id, req.user.sub))) {
      return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
    }
    const { rows } = await pool.query(
      `INSERT INTO messages (conversation_id, auteur_id, contenu, important) VALUES ($1,$2,$3,$4)
       RETURNING id, contenu, cree_le, auteur_id, important`,
      [req.params.id, req.user.sub, contenu, important]
    );
    const message = { ...rows[0], auteur: req.user.nom, conversation_id: req.params.id };

    const participants = await pool.query(
      "SELECT utilisateur_id FROM conversation_participants WHERE conversation_id = $1",
      [req.params.id]
    );
    const destinataireIds = participants.rows.map((r) => r.utilisateur_id);
    await bus.publier(pool, destinataireIds, { type: "message", message });

    res.status(201).json(message);
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message });
  }
});

// POST /api/messagerie/conversations/:id/lu
router.post("/conversations/:id/lu", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE conversation_participants SET dernier_lu_le = now()
       WHERE conversation_id = $1 AND utilisateur_id = $2 RETURNING dernier_lu_le`,
      [req.params.id, req.user.sub]
    );
    if (!rows[0]) return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });

    // Accusé de lecture (13/09/2026) : diffuse aux AUTRES participants pour
    // qu'ils voient « Lu » se mettre à jour en direct sur leurs propres
    // messages, sans avoir à rouvrir la conversation. Aucune nouvelle table
    // — dernier_lu_le est déjà la source de vérité, seulement rediffusée.
    const autres = await pool.query(
      "SELECT utilisateur_id FROM conversation_participants WHERE conversation_id = $1 AND utilisateur_id <> $2",
      [req.params.id, req.user.sub]
    );
    await bus.publier(pool, autres.rows.map((r) => r.utilisateur_id), {
      type: "lu", conversation_id: req.params.id, utilisateur_id: req.user.sub, lu_le: rows[0].dernier_lu_le,
    });

    res.json(rows[0]);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/messagerie/conversations/:id/lecture — état de lecture des
// AUTRES participants (13/09/2026, accusé de lecture), lu une fois à
// l'ouverture d'une conversation puis tenu à jour côté client via
// l'événement "lu" diffusé ci-dessus. Distinct de la liste des messages
// pour ne pas casser la forme de réponse existante de /messages.
router.get("/conversations/:id/lecture", async (req, res) => {
  try {
    if (!(await estParticipant(req.params.id, req.user.sub))) {
      return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
    }
    const { rows } = await pool.query(
      `SELECT cp.utilisateur_id, cp.dernier_lu_le
       FROM conversation_participants cp
       WHERE cp.conversation_id = $1 AND cp.utilisateur_id <> $2`,
      [req.params.id, req.user.sub]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// POST /api/messagerie/conversations/:id/frappe — indicateur de frappe
// (13/09/2026, « X est en train d'écrire… »). Événement éphémère, jamais
// persisté (contrairement à un message) : réutilise simplement la même
// diffusion LISTEN/NOTIFY/SSE. Le client limite lui-même l'envoi (au plus
// une fois toutes les ~3s pendant la saisie), et l'affichage s'éteint tout
// seul côté récepteur après quelques secondes sans nouvel événement — pas
// besoin d'un événement "a arrêté d'écrire" fiable, cassé si l'onglet se
// ferme brutalement.
router.post("/conversations/:id/frappe", async (req, res) => {
  try {
    if (!(await estParticipant(req.params.id, req.user.sub))) {
      return res.status(403).json({ error: "Vous ne participez pas à cette conversation" });
    }
    const autres = await pool.query(
      "SELECT utilisateur_id FROM conversation_participants WHERE conversation_id = $1 AND utilisateur_id <> $2",
      [req.params.id, req.user.sub]
    );
    await bus.publier(pool, autres.rows.map((r) => r.utilisateur_id), {
      type: "frappe", conversation_id: req.params.id, auteur_id: req.user.sub, auteur: req.user.nom,
    });
    res.status(204).send();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Erreur serveur" });
  }
});

// GET /api/messagerie/stream — flux SSE. EventSource ne pouvant pas poser
// d'en-tête Authorization, le jeton est accepté en paramètre de requête et
// vérifié manuellement (même secret que le middleware authenticate normal).
// Monté SANS le middleware authenticate standard — voir server.js.
router.get("/stream", (req, res) => {
  let utilisateur;
  try {
    utilisateur = jwt.verify(req.query.token, SECRET);
  } catch (e) {
    return res.status(401).json({ error: "Jeton invalide ou expiré" });
  }
  if (horsPerimetre(utilisateur.role, req.originalUrl)) return res.status(403).json({ error: MESSAGE_PERIMETRE });

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connecte\n\n");

  bus.abonner(utilisateur.sub, res);

  // Présence (13/09/2026) : upsert immédiat à la connexion, puis à chaque
  // ping (réutilise le timer existant, pas de nouveau). « En ligne » est
  // calculé à la lecture (utilisateurs.js) à partir de cette seule colonne.
  const marquerPresent = () => {
    pool
      .query(
        `INSERT INTO presence_utilisateurs (utilisateur_id, derniere_activite) VALUES ($1, now())
         ON CONFLICT (utilisateur_id) DO UPDATE SET derniere_activite = now()`,
        [utilisateur.sub]
      )
      .catch((e) => console.error("Présence : échec de mise à jour :", e.message));
  };
  marquerPresent();

  // Ping toutes les 25s pour garder la connexion active à travers d'éventuels
  // proxys intermédiaires (Cloud Run inclus).
  const ping = setInterval(() => {
    res.write(": ping\n\n");
    marquerPresent();
  }, 25000);

  req.on("close", () => {
    clearInterval(ping);
    bus.desabonner(utilisateur.sub, res);
    // Déconnexion propre : hors ligne tout de suite plutôt que d'attendre
    // l'expiration de 45s — seule une coupure sale (crash, réseau) passe
    // par le délai d'expiration calculé côté lecture.
    pool.query("DELETE FROM presence_utilisateurs WHERE utilisateur_id = $1", [utilisateur.sub])
      .catch((e) => console.error("Présence : échec de suppression :", e.message));
  });
});

module.exports = router;
