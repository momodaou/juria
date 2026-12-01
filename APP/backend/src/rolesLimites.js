// JURIA — rôles à périmètre fermé (01/12/2026, décision de l'utilisateur).
// « Agent de liaison » : ses congés et son pointage, rien d'autre. Beaucoup de consultations de JURIA sont ouvertes
// à toute personne connectée : la Matrice ne suffit donc pas à enfermer un rôle. Ces rôles n'accèdent qu'aux adresses
// listées ici (contrôle dans authenticate), ne peuvent recevoir que les actions listées, et sont écartés des envois
// à tout le cabinet, des conversations et des notifications internes.
const ROLES_LIMITES = {
  agent_liaison: {
    libelle: "Agent de liaison",
    adresses: [/^\/api\/profil(\/|$)/, /^\/api\/cabinet\/conges(\/|$)/, /^\/api\/cabinet\/presences(\/|$)/],
    actions: ["cabinet.conge.demander", "cabinet.presence.pointer"],
  },
};
const CODES_ROLES_LIMITES = Object.keys(ROLES_LIMITES);

const horsPerimetre = (role, url) =>
  !!ROLES_LIMITES[role] && !ROLES_LIMITES[role].adresses.some((re) => re.test(String(url).split("?")[0]));

// Message de refus si l'on tente d'ouvrir à un rôle limité une action hors de son périmètre, sinon null.
const refusAction = (role, action) =>
  ROLES_LIMITES[role] && !ROLES_LIMITES[role].actions.includes(action)
    ? `Le rôle « ${ROLES_LIMITES[role].libelle} » est limité à ses congés et à son pointage : aucune autre action ne peut lui être ouverte.`
    : null;

const MESSAGE_PERIMETRE = "Accès refusé : ce compte est limité à ses congés et à son pointage.";

module.exports = { ROLES_LIMITES, CODES_ROLES_LIMITES, horsPerimetre, refusAction, MESSAGE_PERIMETRE };
