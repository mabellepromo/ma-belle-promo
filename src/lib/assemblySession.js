// Module Assemblées — lots 3 « Tenir » et 4 « Voter en ligne » : libellés,
// heures, modes de vote, file d'attente hors ligne et PV de carence. Fonctions pures (sauf la file, qui lit et écrit le
// stockage passé en paramètre). La base reste seule juge du quorum, des voix et
// des résultats : l'écran ne fait qu'afficher ce qu'elle calcule.

import { TO_COMPLETE, assemblyTitle, escapeHtml, formatDay, printShell } from "./assembly";

export const ROLE_LABELS = {
  chair: "Président·e de séance",
  secretary: "Secrétaire de séance",
  teller: "Scrutateur·rice",
};

export const PRESENCE_LABELS = {
  onsite: "Sur place",
  online: "En ligne",
};

export const PROXY_USAGE_LABELS = {
  usable: "voix comptée",
  neutralized: "neutralisée (mandant venu)",
  pending: "mandataire non pointé",
};

export const SESSION_VOTE_MODES = ["show_of_hands", "secret_paper", "electronic_public", "electronic_secret"];
const SECRET_MODES = ["secret_paper", "electronic_secret"];

// Choix d'un vote électronique
export const VOTE_CHOICE_LABELS = {
  for: "Pour",
  against: "Contre",
  abstention: "Abstention",
};

// Comment une voix a voté (vote électronique)
export const CHANNEL_LABELS = {
  electronic: "téléphone",
  assisted: "saisi par le scrutateur",
  paper: "bulletin papier",
};

export const VOTE_STATUS_LABELS = {
  open: "Vote ouvert",
  closed: "Vote clos",
  voided: "Vote annulé",
};

// Réponses « ok: false » des fonctions de séance
export const SESSION_CODES = {
  QUORUM_NOT_REACHED: "Quorum non atteint.",
  RULES_NOT_VALIDATED: "Les règles doivent d'abord être validées par un admin.",
  RULES_INCOMPLETE: "Les règles sont incomplètes (paramètres non tranchés) : la séance ne peut pas s'ouvrir.",
  PROXY_NOT_CONFIGURED: "Le module Procurations n'est pas configuré pour cette assemblée : la liste des membres en vient.",
  CASTING_VOTE_REQUIRED: "Égalité : indique le sens de la voix prépondérante du Président.",
  USE_SESSION_OPEN: "La séance s'ouvre depuis l'onglet « Tenir » (le quorum y est vérifié).",
  USE_SESSION_CLOSE: "La séance se clôt depuis l'onglet « Tenir ».",
};

export function sessionCodeMessage(code) {
  return SESSION_CODES[code] || code;
}

// ── Heures (Lomé = UTC) ────────────────────────────────────────────────────

export function timeLome(iso) {
  if (!iso) return "";
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Africa/Lome", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}h${m}`;
}

// Valeur d'un champ <input type="datetime-local"> lue comme heure de Lomé (UTC)
export function lomeInputToIso(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  return `${value}:00.000Z`;
}

export function isoToLomeInput(iso) {
  if (!iso) return "";
  return new Date(iso).toISOString().slice(0, 16);
}

// Durée écoulée « mm:ss » ou « h:mm:ss »
export function formatElapsed(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${String(m).padStart(2, "0")}:${sec}`;
}

// Secondes écoulées depuis startIso. offsetMs corrige l'écart entre l'horloge
// du téléphone et celle du serveur (serveur − appareil).
export function elapsedSince(startIso, nowMs, offsetMs = 0) {
  if (!startIso) return 0;
  return (nowMs + offsetMs - new Date(startIso).getTime()) / 1000;
}

// ── Votes ──────────────────────────────────────────────────────────────────

// Vote valable d'une résolution (ouvert ou clos), ou null
export function activeVote(resolution) {
  return (resolution?.votes || []).find((v) => v.status === "open" || v.status === "closed") || null;
}

export function isElectronicMode(mode) {
  return mode === "electronic_public" || mode === "electronic_secret";
}

export function isSecretMode(mode) {
  return SECRET_MODES.includes(mode);
}

// Modes proposés à l'ouverture, le mode prévu en premier. Une résolution
// secrète reste secrète (papier ou électronique secret) ; une résolution
// publique peut se voter dans n'importe quel mode.
export function allowedSessionModes(voteMode) {
  const pool = isSecretMode(voteMode) ? SECRET_MODES : SESSION_VOTE_MODES;
  return pool.includes(voteMode) ? [voteMode, ...pool.filter((m) => m !== voteMode)] : pool;
}

export function defaultSessionMode(voteMode) {
  return SESSION_VOTE_MODES.includes(voteMode) ? voteMode : "show_of_hands";
}

// « 31 voix exprimées sur 47 » (participation d'un vote électronique)
export function participationLine(cast, total) {
  const c = Number(cast) || 0;
  return `${c} voix exprimée${c > 1 ? "s" : ""} sur ${Number(total) || 0}`;
}

export function sumTotals(t) {
  return ["votes_for", "votes_against", "abstentions", "blanks"]
    .reduce((acc, k) => acc + (Number.parseInt(t?.[k], 10) || 0), 0);
}

// ── Émargement ─────────────────────────────────────────────────────────────

export function voicesOf(member) {
  if (!member?.mode) return 0;
  return 1 + (member.held || []).filter((h) => h.usage === "usable").length;
}

export function filterMembers(members, query, filter) {
  const q = (query || "").trim().toLowerCase();
  return (members || []).filter((m) => {
    if (q && !m.name.toLowerCase().includes(q)) return false;
    if (filter === "present") return Boolean(m.mode);
    if (filter === "absent") return !m.mode;
    return true;
  });
}

// ── File d'attente hors ligne ──────────────────────────────────────────────
// Les pointages et les notes saisis pendant une coupure réseau sont gardés
// sur l'appareil, puis renvoyés dans l'ordre. L'heure réelle de l'action est
// envoyée avec (p_at) : le décompte reste exact.

export function queueKey(assemblyId) {
  return `mbp-seance-file-${assemblyId}`;
}

export function readQueue(storage, key) {
  try {
    const list = JSON.parse(storage.getItem(key) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function writeQueue(storage, key, list) {
  try {
    if (list.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(list));
  } catch {
    // stockage plein ou interdit : la file reste en mémoire
  }
}

// Une note n'occupe qu'une place dans la file (la dernière version gagne)
export function enqueue(list, item) {
  if (item.rpc === "assembly_session_save_note") {
    const rest = list.filter((x) => !(x.rpc === item.rpc && x.args?.p_client_key === item.args?.p_client_key));
    return [...rest, item];
  }
  return [...list, item];
}

// Erreur réseau (à réessayer) plutôt que refus de la base (à afficher)
export function isNetworkError(error) {
  const msg = String(error?.message || error || "").toLowerCase();
  return msg.includes("failed to fetch") || msg.includes("networkerror") || msg.includes("network request failed")
    || msg.includes("load failed") || msg.includes("fetch failed");
}

export function newClientKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// ── PV de carence ──────────────────────────────────────────────────────────

const todo = `<mark class="todo">${TO_COMPLETE}</mark>`;
const esc = (v) => escapeHtml(v ?? "");

function personOf(roles, role) {
  return (roles || []).find((r) => r.role === role)?.person_name || null;
}

// Document prérempli depuis la séance : rien n'est inventé ; ce qui manque
// s'affiche « [À compléter] ».
export function buildNoQuorumHtml({ assembly, session, roles, members, agenda, rules, secondAssembly }) {
  const c = session?.no_quorum_counts || {};
  const rule = (rules || []).find((r) => /quorum non atteint/i.test(r.subject || ""));
  // Après le constat, l'assemblée est close : plus aucun pointage ni départ
  // possible. Les membres encore pointés sont donc ceux présents au constat.
  const present = (members || []).filter((m) => m.mode);
  const chair = personOf(roles, "chair");
  const secretary = personOf(roles, "secretary");

  const body = `
<p>L'${esc(assemblyTitle(assembly))} de l'association Ma Belle Promo était convoquée le
${esc(formatDay(assembly.date, true))}${assembly.heure ? ` à ${esc(assembly.heure.replace(":", "h"))} (heure de Lomé)` : ` à ${todo}`}${assembly.lieu ? `, ${esc(assembly.lieu)}` : ""}.</p>
<p>À ${esc(timeLome(session?.no_quorum_at))}, le décompte des présents est le suivant :</p>
<table>
  <tr><th>Membres actifs (base du quorum)</th><td>${esc(c.base)}</td></tr>
  <tr><th>Présents sur place</th><td>${esc(c.onsite)}</td></tr>
  <tr><th>Présents en ligne</th><td>${esc(c.online)}</td></tr>
  <tr><th>Représentés (procurations valables)</th><td>${esc(c.represented)}</td></tr>
  <tr><th>Quorum requis</th><td>${c.required ?? todo}</td></tr>
</table>
<p>${esc(c.explanation)}</p>
<p>Le quorum n'étant pas atteint, l'assemblée ne peut pas délibérer valablement.
${rule ? `Règle applicable (${esc(rule.source)}) : « ${esc(rule.rule)} ».` : ""}</p>
<p>Une deuxième assemblée est convoquée le ${secondAssembly?.date ? esc(formatDay(secondAssembly.date, true)) : todo}${secondAssembly?.heure ? ` à ${esc(secondAssembly.heure.replace(":", "h"))} (heure de Lomé)` : ""}, avec le même ordre du jour :</p>
${(agenda || []).length
    ? `<ol>${agenda.map((a) => `<li>${esc(a.title)}</li>`).join("")}</ol>`
    : `<p>${todo}</p>`}
<h2>Membres présents au moment du constat</h2>
${present.length
    ? `<table><tr><th>Nom</th><th>Présence</th></tr>${present.map((m) =>
      `<tr><td>${esc(m.name)}</td><td>${esc(PRESENCE_LABELS[m.mode] || "")}</td></tr>`).join("")}</table>`
    : "<p>Aucun membre pointé.</p>"}
<div class="sign">
  <div>${chair ? esc(chair) : todo}<br>Président·e de séance</div>
  <div>${secretary ? esc(secretary) : todo}<br>Secrétaire de séance</div>
</div>`;
  return printShell("Procès-verbal de carence", `${assemblyTitle(assembly)} — ${formatDay(assembly.date)}`, body);
}
