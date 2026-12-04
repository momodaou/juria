// JURIA — confidentialité des honoraires (lot A, 04/12/2026, décisions de l'utilisateur).
// « Voir les honoraires » : montants convenus, abonnements, total facturé par dossier, précision libre du mode
// d'honoraires et lettre de mission. « Modifier » : montant convenu et montant d'abonnement. Réglable dans la Matrice.
// Plus aucune exception liée à l'affectation au dossier : seul le droit compte (délégations comprises).
const { estAutorise } = require("./permissions");

const voitHonoraires = (user) => estAutorise(user.role, "honoraires.consulter", user.sub);
const modifieHonoraires = (user) => estAutorise(user.role, "honoraires.modifier", user.sub);

// Document qui porte des honoraires : lettre de mission (par son nom, quel que soit le dépôt) ou acte produit par
// un modèle contenant la balise du montant convenu.
const NOM_LETTRE_MISSION = /lettre.{0,3}de.{0,3}mission/i;
const documentHonoraires = ({ nom, code, corps }) =>
  code === "lettre_mission" || NOM_LETTRE_MISSION.test(nom || "") || /dossier_montant_convenu/.test(corps || "");

// Un montant saisi diffère-t-il de celui déjà enregistré ? (absent ou vide = pas de changement demandé)
const montantChange = (saisi, actuel) =>
  saisi !== undefined && saisi !== null && saisi !== "" && (actuel === null || actuel === undefined || Number(saisi) !== Number(actuel));

// Facture à diffusion restreinte (lot C) : visible des personnes habilitées et de son auteur ; pour les autres, ni
// montant ni détail, et son montant sort des totaux qu'ils voient.
const voitRestreintes = (user) => estAutorise(user.role, "factures.voir_restreintes", user.sub);

module.exports = { voitHonoraires, modifieHonoraires, documentHonoraires, montantChange, voitRestreintes };
