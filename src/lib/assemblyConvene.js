// Module Assemblées — lot 2 « Convoquer » : textes et outils partagés entre
// la page du membre (/assemblee#token) et l'onglet « Convoquer » du dashboard.
// ⚠️ Les textes des e-mails sont dupliqués dans l'Edge Function
// supabase/functions/assembly-mail/index.ts : modifier les deux.
// ⚠️ Toutes les règles (délais, statut, limites) sont appliquées par la base ;
// l'écran ne fait qu'afficher ce qu'elle renvoie.

import { PROXY_SITE_ORIGIN, assemblyLong, assemblyShort } from "./proxy";
import { escapeHtml, printShell } from "./assembly";

export const MEMBER_PATH = "/assemblee";

// Le token est placé après « # » : il n'est jamais envoyé au serveur web.
export function buildMemberPageUrl(token) {
  return `${PROXY_SITE_ORIGIN}${MEMBER_PATH}#${token}`;
}

export function buildProxyPageUrl(token) {
  return `${PROXY_SITE_ORIGIN}/procuration#${token}`;
}

// ── Dates (heure de Lomé = UTC+0, heure suisse à côté) ─────────────────────
function timeIn(iso, timeZone) {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}h${m}`;
}

export function longDay(iso) {
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Africa/Lome", weekday: "long", day: "numeric", month: "long", year: "numeric",
  }).format(new Date(iso));
}

export function shortDay(iso) {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "Africa/Lome", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(iso));
}

export function lomeTime(iso) {
  return timeIn(iso, "Africa/Lome");
}

export function zurichTime(iso) {
  return timeIn(iso, "Europe/Zurich");
}

export function whenLine(iso) {
  return `le ${longDay(iso)} à ${lomeTime(iso)} (heure de Lomé ; ${zurichTime(iso)} en Suisse)`;
}

export function dateTimeShort(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Africa/Lome", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(iso));
}

// ── Messages WhatsApp (mêmes textes que les e-mails, en une ligne) ─────────
// Types d'envoi de l'onglet « Convoquer » (le compte rendu part de « Restituer »)
export const SEND_KINDS = ["convocation", "reminder", "last_reminder"];

export const SEND_KIND_LABELS = {
  convocation: "Convocation",
  reminder: "Relance",
  last_reminder: "Dernier rappel",
  report: "Compte rendu",
};

function whereText({ place, visio }) {
  if (place && visio) return `Lieu : ${place}, ou en ligne (le lien de connexion est sur ta page personnelle).`;
  if (place) return `Lieu : ${place}.`;
  return "En ligne : le lien de connexion est sur ta page personnelle.";
}

// Titulaire de la présidence d'après Mandats ({ title, name }) ou null.
// Jamais deviné : sans mandat actif, la convocation ne peut pas partir.
export function presidentFromMandates(mandates, members) {
  const m = (mandates || []).find((x) => x.actif && /^pr[ée]sident/i.test(x.poste || ""));
  const name = m && (members || []).find((mb) => mb.id === m.member_id)?.nom;
  if (!name) return null;
  return { title: /pr[ée]sidente/i.test(m.poste) ? "Présidente" : "Président", name };
}

// ctx = { firstName, type, startsAt, deadline, place, visio, agenda: [titres], token, president }
export function buildWhatsAppMessage(kind, ctx) {
  const ag = assemblyLong(ctx.type);
  const when = whenLine(ctx.startsAt);
  // Compte rendu : pas de date limite de procuration
  const deadline = ctx.deadline ? `${longDay(ctx.deadline)} à ${lomeTime(ctx.deadline)}` : "";
  const page = buildMemberPageUrl(ctx.token);
  if (kind === "convocation") {
    const agenda = ctx.agenda.map((t, i) => `${i + 1}. ${t}`).join("\n");
    return [
      `Bonjour ${ctx.firstName}. ${ctx.president?.title === "Président" ? "Le Président" : "La Présidente"} ` +
        `de l'association Ma Belle Promo te convoque à l'${ag}, ${when}.`,
      whereText(ctx),
      `Ordre du jour :\n${agenda}`,
      `Ta page personnelle : ${page}. Tu y trouveras l'ordre du jour et les documents. ` +
        "Tu pourras indiquer si tu viens sur place ou en ligne, et poser une question écrite au Bureau. " +
        `Si tu ne peux participer ni sur place ni en ligne, tu pourras y donner procuration à un autre membre avant le ${deadline}.`,
      "Ce lien est personnel : ne le transfère pas.",
      `${ctx.president?.name ?? "[À compléter]"}\n${ctx.president?.title ?? "Présidente"} de l'association Ma Belle Promo`,
    ].join("\n\n");
  }
  if (kind === "report") {
    return [
      `Bonjour ${ctx.firstName}. Le compte rendu de l'${ag} du ${longDay(ctx.startsAt)} est disponible sur ta page personnelle : ${page}.`,
      "Tu y trouveras les décisions prises, les résultats des votes et les prochaines étapes.",
      "Ce lien est personnel : ne le transfère pas.",
      "Le Bureau Exécutif",
    ].join("\n\n");
  }
  if (kind === "reminder") {
    return [
      `Bonjour ${ctx.firstName}. L'${ag} de MBP a lieu ${when}. Tu ne nous as pas encore dit si tu participes.`,
      `Réponds en un clic sur ta page personnelle : ${page} (sur place, en ligne, ou procuration si tu ne peux pas venir).`,
      "Ce lien est personnel : ne le transfère pas.",
      "Le Bureau Exécutif",
    ].join("\n\n");
  }
  return [
    `Bonjour ${ctx.firstName}. Dernier rappel : l'${ag} de MBP a lieu ${when}.`,
    `Indique si tu viens sur place ou en ligne : ${page}.`,
    `Si tu ne peux pas participer, donne ta procuration avant le ${deadline} : ${buildProxyPageUrl(ctx.token)}.`,
    "Ces liens sont personnels : ne les transfère pas.",
    "Le Bureau Exécutif",
  ].join("\n\n");
}

export function assemblyShortLabel(type) {
  return assemblyShort(type);
}

// ── Réponses des membres ───────────────────────────────────────────────────
export const RESPONSE_LABELS = {
  onsite: "Sur place",
  online: "En ligne",
  absent: "Ne peut pas participer",
};

export const SEND_RESULT_LABELS = {
  sent: "E-mail accepté par Brevo",
  failed: "Échec",
  declared: "WhatsApp déclaré envoyé",
};

// Codes renvoyés par la base → messages pour le membre
export const MEMBER_ERROR_MESSAGES = {
  INVALID_LINK: "Ce lien n'est pas valide ou n'est plus actif.",
  NOT_CONVENED: "L'assemblée n'est pas encore convoquée.",
  CLOSED: "L'assemblée a commencé : les réponses sont closes.",
  CANCELLED: "Cette assemblée est annulée.",
  INVALID_CHOICE: "Choix invalide.",
  QUESTION_TOO_SHORT: "Écris ta question (3 caractères minimum).",
  QUESTION_TOO_LONG: "Ta question est trop longue (2000 caractères maximum).",
  QUESTION_LIMIT: "Tu as atteint la limite de 5 questions.",
  // lot 4 — vote en ligne
  VOTE_NOT_OPEN: "Ce vote est clos : ton vote n'a pas pu être enregistré.",
  NOT_PRESENT: "Tu n'es pas pointé présent : demande au secrétaire de séance de te pointer, puis réessaie.",
  NOT_YOUR_VOICE: "Cette voix ne t'est pas confiée pour ce vote.",
  ALREADY_VOTED: "Cette voix a déjà voté : ton vote est bien enregistré.",
};

export const MEMBER_VOTE_CHOICES = [
  ["for", "Pour"],
  ["against", "Contre"],
  ["abstention", "Abstention"],
];

export function memberErrorMessage(code) {
  return MEMBER_ERROR_MESSAGES[code] || "Une erreur est survenue. Réessaie dans un instant.";
}

// ── Preuve de convocation ──────────────────────────────────────────────────

function csvCell(value) {
  const s = String(value ?? "");
  // Neutralise les formules dans un tableur (=, +, -, @) et échappe les guillemets
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function resultText(row) {
  if (row.result === "declared") return `déclaré envoyé par ${row.actor_name || row.actor_email || "[inconnu]"}`;
  if (row.result === "failed") return `échec${row.error ? ` : ${row.error}` : ""}`;
  return "e-mail accepté par Brevo";
}

// CSV (séparateur « ; » pour Excel en français, BOM UTF-8)
export function buildSendProofCsv(proof) {
  const header = ["Membre", "Envoi", "Canal", "Résultat", "Date et heure (Lomé)", "Par"];
  const lines = (proof.rows || []).map((r) => [
    r.member_name, SEND_KIND_LABELS[r.kind] || r.kind, r.channel === "email" ? "E-mail" : "WhatsApp",
    resultText(r), dateTimeShort(r.at), r.actor_name || r.actor_email || "",
  ].map(csvCell).join(";"));
  return `\uFEFF${[header.map(csvCell).join(";"), ...lines].join("\r\n")}`;
}

// Version imprimable (A4) pour le dossier de l'assemblée
export function buildSendProofHtml({ assembly, proof }) {
  const rows = (proof.rows || []).map((r) => `
    <tr>
      <td>${escapeHtml(r.member_name || "[inconnu]")}</td>
      <td>${escapeHtml(SEND_KIND_LABELS[r.kind] || r.kind)}</td>
      <td>${r.channel === "email" ? "E-mail" : "WhatsApp"}</td>
      <td>${escapeHtml(resultText(r))}</td>
      <td>${escapeHtml(dateTimeShort(r.at))}</td>
    </tr>`).join("");
  const missing = (proof.not_convened || []).map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  const body = `
    <p class="note">Un e-mail « accepté par Brevo » a été remis au service d'envoi ; sa lecture n'est pas vérifiable.
      Un envoi WhatsApp est « déclaré envoyé » par la personne nommée : le site ne peut pas le vérifier.</p>
    <table>
      <thead><tr><th>Membre</th><th>Envoi</th><th>Canal</th><th>Résultat</th><th>Date et heure</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5">Aucun envoi enregistré.</td></tr>'}</tbody>
    </table>
    <h2>Membres sans convocation réussie ou déclarée</h2>
    ${missing ? `<ul>${missing}</ul>` : "<p>Aucun.</p>"}`;
  return printShell("Preuve de convocation",
    `${assembly.titre} — état au ${dateTimeShort(proof.generated_at)} (heure de Lomé)`, body);
}
