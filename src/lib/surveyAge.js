// Consultation « AGE 2027 : ta date, ton avis » — constantes partagées entre
// la page publique (/consultation#token) et l'espace admin du dashboard.
// ⚠️ Les valeurs (feb_27, relaunch…) sont aussi validées côté serveur dans
// submit_survey et dans les contraintes CHECK : les garder synchronisées.
// ⚠️ Les messages d'invitation et de relance sont dupliqués dans l'Edge
// Function supabase/functions/survey-send/index.ts : modifier les deux.

// Adresse publique utilisée dans les liens copiés et envoyés
export const SURVEY_SITE_ORIGIN = "https://www.mabellepromo.org";
export const SURVEY_PATH = "/consultation";
export const SURVEY_CONTACT_EMAIL = "contact@mabellepromo.org";

export const SURVEY_TITLE = "AGE 2027 : ta date, ton avis";

// Charte graphique demandée pour la page publique
export const SURVEY_COLORS = {
  ink: "#0a1f12",
  green: "#2a6040",
  amber: "#f0a030",
  paper: "#f8f5ef",
};

export const Q1_OPTIONS = [
  { value: "feb_27", label: "Samedi 27 février 2027" },
  { value: "mar_06", label: "Samedi 6 mars 2027" },
  { value: "both", label: "Les deux me conviennent" },
  { value: "none", label: "Aucune des deux" },
];

export const Q2_OPTIONS = [
  { value: "relaunch", label: "Continuer, avec un nouvel élan et de nouveaux projets" },
  { value: "lighter", label: "Continuer en plus léger, avec une ou deux activités par an" },
  { value: "pause", label: "Mettre l'association en pause, puis refaire le point" },
  { value: "stop", label: "Arrêter l'association dans de bonnes conditions" },
  { value: "unsure", label: "Je n'ai pas encore d'avis" },
];

export const Q3_OPTIONS = [
  { value: "dues", label: "Être à jour de ma cotisation" },
  { value: "help", label: "Donner un coup de main sur une activité" },
  { value: "board", label: "Prendre une responsabilité au bureau" },
  { value: "attend", label: "Participer aux rencontres" },
  { value: "nothing_now", label: "Rien pour le moment" },
];

export const Q3_EXCLUSIVE = "nothing_now";
export const Q3_CONTACT_TRIGGERS = ["help", "board"];
export const Q4_MAX_LENGTH = 500;

export const SURVEY_TEXTS = {
  q1: "Quelle date te convient pour l'AGE ?",
  q2: "Quel avenir souhaites-tu pour MBP ?",
  q3: "Si MBP continue, que peux-tu apporter concrètement ?",
  q3Hint: "Plusieurs choix possibles.",
  contactOk: "Le bureau peut voir mon nom pour cette question et me recontacter.",
  q4: "Quel sujet l'AGE doit-elle absolument aborder ?",
  q4Hint: "Évite de citer des noms.",
  privacy:
    "Tes réponses sont confidentielles, mais pas anonymes : ton lien est personnel. " +
    "Le bureau voit qui a répondu et les disponibilités. Les réponses sur l'avenir de MBP " +
    "lui sont présentées sans les noms, sauf ta contribution si tu acceptes d'être recontacté(e).",
};

// Introduction : {prénom} et date de clôture insérés à l'affichage
export function buildIntro(firstName) {
  return (
    `Bonjour ${firstName}. Quatre questions, deux minutes. C'est une consultation pour ` +
    "préparer l'Assemblée Générale Extraordinaire : les décisions seront prises en assemblée. " +
    "Tu peux modifier ta réponse jusqu'au 17 janvier 2027."
  );
}

// Lien personnel : le token est placé après « # », il n'est donc jamais
// envoyé au serveur web (ni journaux d'accès, ni en-tête Referer).
export function buildSurveyUrl(token) {
  return `${SURVEY_SITE_ORIGIN}${SURVEY_PATH}#${token}`;
}

export function buildInvitationText(firstName, url) {
  return (
    `Bonjour ${firstName}, MBP prépare une Assemblée Générale Extraordinaire sur son avenir. ` +
    "Deux dates sont possibles : le samedi 27 février ou le samedi 6 mars 2027. " +
    `Donne-nous ta préférence et ton avis en deux minutes, sans créer de compte : ${url}. ` +
    "Ce lien est personnel, merci de ne pas le transférer. " +
    "Tu peux modifier ta réponse jusqu'au 17 janvier."
  );
}

export function buildReminderText(firstName, url) {
  return (
    `Bonjour ${firstName}, il nous manque ta réponse pour fixer la date de l'AGE. ` +
    `Deux minutes suffisent, avant le 17 janvier : ${url}. Merci !`
  );
}

// Un token valide : base64url, au moins 43 caractères (32 octets)
export function isWellFormedToken(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43,}$/.test(token);
}

export function labelOf(options, value) {
  return options.find((o) => o.value === value)?.label ?? value;
}

// Normalise la sélection Q3 : « Rien pour le moment » est exclusif
export function toggleQ3(current, value) {
  const has = current.includes(value);
  if (has) return current.filter((v) => v !== value);
  if (value === Q3_EXCLUSIVE) return [Q3_EXCLUSIVE];
  return [...current.filter((v) => v !== Q3_EXCLUSIVE), value];
}

export function contactAllowed(q3) {
  return q3.some((v) => Q3_CONTACT_TRIGGERS.includes(v));
}
