// Procurations en ligne — constantes et textes partagés entre la page
// publique (/procuration#token) et l'espace admin du dashboard.
// ⚠️ Les textes des e-mails sont dupliqués dans l'Edge Function
// supabase/functions/proxy-mail/index.ts : modifier les deux.
// ⚠️ Les règles (plafond, délai, chaînes…) sont appliquées côté serveur dans
// proxy_core_set : l'écran ne fait qu'afficher ce que la base renvoie.

export const PROXY_SITE_ORIGIN = "https://www.mabellepromo.org";
export const PROXY_PATH = "/procuration";
export const PROXY_CONTACT_EMAIL = "contact@mabellepromo.org";
export const PROXY_SIGNATURE = "Le Bureau Exécutif";

// Charte graphique demandée pour la page publique
export const PROXY_COLORS = {
  ink: "#0a1f12",
  green: "#2a6040",
  amber: "#f0a030",
  paper: "#f8f5ef",
};

export const PROXY_FONT_TEXT = "'DM Sans', system-ui, -apple-system, 'Segoe UI', sans-serif";
export const PROXY_FONT_TITLE = "'DM Serif Display', Georgia, 'Times New Roman', serif";

// Réponse identique de « Recevoir mon lien », que l'adresse soit connue ou non
export const LINK_REQUEST_ANSWER = "Si cette adresse est celle d'un membre, le lien vient d'être envoyé.";

// ── Dates (heure de Lomé = UTC+0) ──────────────────────────────────────────
const LOME = "Africa/Lome";

export function formatDate(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, day: "numeric", month: "long", year: "numeric" })
    .format(new Date(iso));
}

export function formatLongDate(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: LOME, weekday: "long", day: "numeric", month: "long", year: "numeric",
  }).format(new Date(iso));
}

export function formatTime(iso) {
  if (!iso) return "";
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}h${m}`;
}

export function formatDateTime(iso) {
  if (!iso) return "";
  return `${formatDate(iso)} à ${formatTime(iso)}`;
}

// Valeur pour <input type="datetime-local"> en heure de Lomé (UTC), et retour.
export function toLomeInput(iso) {
  if (!iso) return "";
  return new Date(iso).toISOString().slice(0, 16);
}

export function fromLomeInput(value) {
  if (!value) return null;
  return new Date(`${value}:00Z`).toISOString();
}

export function assemblyLong(type) {
  return type === "extraordinaire" ? "Assemblée Générale Extraordinaire" : "Assemblée Générale Ordinaire";
}

export function assemblyShort(type) {
  return type === "extraordinaire" ? "AGE" : "AG";
}

// ── Liens ──────────────────────────────────────────────────────────────────

// Le token est placé après « # » : il n'est jamais envoyé au serveur web.
export function buildProxyUrl(token) {
  return `${PROXY_SITE_ORIGIN}${PROXY_PATH}#${token}`;
}

// Token valide : base64url, 43 à 64 caractères (32 octets minimum)
export function isWellFormedToken(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43,64}$/.test(token);
}

// Numéro pour wa.me : chiffres seulement, sans « + » ni « 00 »
export function toWhatsAppNumber(phone) {
  if (!phone) return null;
  let digits = String(phone).replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  return digits.length >= 8 ? digits : null;
}

export function buildWhatsAppUrl(phone, text) {
  const n = toWhatsAppNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}

// ── Messages ───────────────────────────────────────────────────────────────

// Invitation (texte fourni par le Bureau, mot pour mot)
export function buildInvitationText({ firstName, type, startsAt, deadline, url }) {
  return (
    `Bonjour ${firstName}. L'${assemblyLong(type)} de MBP a lieu le ${formatDate(startsAt)} ` +
    `à ${formatTime(startsAt)} (heure de Lomé). Si tu ne peux pas y participer, ni sur place ni en ligne, ` +
    `tu peux confier ta voix à un autre membre avant le ${formatDateTime(deadline)} : ${url}. ` +
    "Ce lien est personnel, ne le transfère pas."
  );
}

// Information au mandataire par WhatsApp (quand l'e-mail n'a pas pu partir)
export function buildHolderWhatsAppText({ firstName, grantorName, type, startsAt, deadline }) {
  return (
    `Bonjour ${firstName}. ${grantorName} t'a confié sa procuration pour l'${assemblyLong(type)} ` +
    `de MBP du ${formatDate(startsAt)}. Si tu ne peux pas y être, sur place ou en ligne, ` +
    `refuse-la avant le ${formatDateTime(deadline)} sur www.mabellepromo.org/procuration. ${PROXY_SIGNATURE}`
  );
}

// Texte affiché à l'écran « Signer » : le modèle vient du serveur, avec {holder}
export function fillSignature(template, holderName) {
  return (template || "").replace("{holder}", holderName || "");
}

// ── Codes renvoyés par la base → messages pour le membre ──────────────────
export const PROXY_ERROR_MESSAGES = {
  INVALID_LINK: "Ce lien n'est pas valide ou n'est plus actif.",
  NOT_OPEN: "Les procurations ne sont pas encore ouvertes.",
  DEADLINE_PASSED: "La date limite est passée : la procuration ne peut plus être modifiée.",
  CANCELLED: "Cette assemblée est annulée.",
  GRANTOR_NOT_ELIGIBLE: "Ta situation doit être vérifiée, contacte le Bureau.",
  GRANTOR_HOLDS_PROXIES:
    "Des membres t'ont confié leur procuration. Refuse-les d'abord pour pouvoir donner la tienne.",
  HOLDER_UNAVAILABLE: "Ce membre n'est pas disponible. Choisis-en un autre.",
  HOLDER_FULL: "Ce membre a déjà reçu le nombre maximal de procurations.",
  SELF: "Tu ne peux pas te donner procuration à toi-même.",
  INVALID_NAME: "Écris ton nom complet (3 caractères minimum).",
  NO_ACTIVE_PROXY: "Cette procuration n'est plus active.",
  PAPER_DATE_INVALID: "La date de réception est invalide.",
};

export function proxyErrorMessage(code) {
  return PROXY_ERROR_MESSAGES[code] || "Une erreur est survenue. Réessaie dans un instant.";
}

// Libellés pour l'espace admin
export const PROXY_STATUS_LABELS = {
  active: "Active",
  cancelled: "Annulée",
  declined: "Refusée",
  replaced: "Remplacée",
};

export const PROXY_STATE_LABELS = {
  not_open: "Pas encore ouverte",
  open: "Ouverte",
  closed: "Délai dépassé",
  cancelled: "Assemblée annulée",
};

export const ATTENDANCE_LABELS = {
  onsite: "Sur place",
  online: "En ligne",
  absent: "Absent(e)",
};

export const USAGE_LABELS = {
  usable: "Utilisable",
  neutralized: "Neutralisée (mandant présent)",
  holder_absent: "Inutilisable (mandataire absent)",
  pending: "Mandataire pas encore pointé",
};
