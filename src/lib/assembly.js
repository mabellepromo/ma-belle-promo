// Module Assemblées — constantes, calculs de dates et modèles de documents.
// Fonctions pures (aucun appel réseau) : l'écran les utilise pour afficher,
// la base reste seule juge des règles (statuts, validations, verrous).
// Heure de Lomé = UTC+0 ; l'heure en Suisse (Europe/Zurich) est affichée à côté.

export const TO_COMPLETE = "[À compléter]";

export const STATUS_ORDER = ["draft", "validated", "convened", "open", "closed", "minutes_signed", "archived"];

export const STATUS_LABELS = {
  draft: "Brouillon",
  validated: "Validée",
  convened: "Convoquée",
  open: "Séance ouverte",
  closed: "Séance close",
  minutes_signed: "PV signé",
  archived: "Archivée",
};

export const PHASE_TABS = [
  { key: "prepare", label: "Préparer", lot: 1 },
  { key: "convene", label: "Convoquer", lot: 2 },
  { key: "hold", label: "Tenir", lot: 3 },
  { key: "write", label: "Rédiger", lot: 5 },
  { key: "restore", label: "Restituer", lot: 5 },
];

export const CATEGORY_LABELS = {
  ordinary: "Décision ordinaire",
  election: "Élection",
  agenda_change: "Modification de l'ordre du jour",
  exclusion: "Exclusion d'un membre",
  statutes: "Modification des statuts",
  dissolution: "Dissolution",
  merger_property: "Fusion, affiliation, achat ou cession de biens",
};

export const VOTE_MODE_LABELS = {
  show_of_hands: "Main levée",
  secret_paper: "Bulletin secret papier",
  electronic_public: "Électronique (public)",
  electronic_secret: "Électronique secret",
};

export const DOC_KIND_LABELS = {
  framing: "Note de cadrage et rétroplanning",
  moral_report: "Rapport moral (trame)",
  activity_report: "Rapport d'activité",
  financial_report: "Rapport financier et budget prévisionnel",
  consultation_results: "Résultats de la consultation",
  resolutions_text: "Texte des résolutions",
  statutes_comparison: "Tableau comparatif des statuts",
  call_for_candidates: "Appel à candidatures",
  other: "Autre document",
  // lot 5 — créés depuis les onglets « Rédiger » et « Restituer »
  minutes: "Procès-verbal",
  members_report: "Compte rendu aux membres",
  public_report: "Compte rendu — version publique",
  internal_report: "Rapport interne",
};

// Types proposés dans « Préparer → Documents » (les autres naissent de la séance)
export const PREPARE_DOC_KINDS = [
  "framing", "moral_report", "activity_report", "financial_report", "consultation_results",
  "resolutions_text", "statutes_comparison", "call_for_candidates", "other",
];

// Circuit d'un document : brouillon → relecture → validé → signé (PV)
export const DOC_STATUS_LABELS = {
  draft: "brouillon",
  review: "en relecture",
  validated: "validé",
  signed: "signé",
};

// Les 5 points non tranchés + la définition des membres actifs
export const RULE_PARAMS = [
  {
    key: "represented_in_quorum", type: "bool",
    label: "Les membres représentés comptent-ils dans le quorum ?",
  },
  {
    key: "abstentions_in_base", type: "bool",
    label: "Les abstentions et les votes blancs comptent-ils dans la base de calcul ?",
  },
  {
    key: "represented_in_two_thirds", type: "bool",
    label: "« 2/3 des présents » : les représentés sont-ils inclus ?",
  },
  {
    key: "secret_casting_vote", type: "text",
    label: "Comment appliquer la voix prépondérante lors d'un vote secret ?",
    hint: "Écris la règle retenue par le Bureau, en une phrase.",
  },
  {
    key: "texts_version", type: "text",
    label: "Version des textes qui régit cette assemblée",
    hint: "Ex. : statuts et RI de décembre 2018, ou textes révisés de décembre 2026 s'ils sont adoptés.",
  },
  {
    key: "active_members_definition", type: "text",
    label: "Qui sont les « membres actifs » (base du quorum et de la dissolution) ?",
    hint: "Ex. : les membres validés dans le module Membres.",
  },
];

export const RULE_PARAM_LABELS = Object.fromEntries(RULE_PARAMS.map((p) => [p.key, p.label]));
RULE_PARAM_LABELS.rules = "Le tableau des règles est vide";

export const WARNING_LABELS = {
  TEXT_MISSING: "Texte exact mis au vote manquant.",
  CATEGORY_MISSING: "Type de décision non choisi.",
  VOTE_MODE_MISSING: "Mode de vote non choisi.",
  AGE_REQUIRED: "Cette décision n'est possible qu'en Assemblée Générale Extraordinaire.",
  SPECIAL_CONVOCATION_REQUIRED: "Une dissolution exige une AGE convoquée spécialement (case à cocher dans le cadre).",
  MEMBER_NOTICE_REQUIRED: "Le membre concerné doit être averti 15 jours avant et entendu.",
  MAJORITY_UNDEFINED: "Les textes ne précisent pas la majorité requise : à compléter dans les règles.",
  SECRET_ELECTRONIC_UNAVAILABLE: "Le vote électronique secret n'est pas disponible : prévoir le bulletin papier.",
};

export const SET_STATUS_MESSAGES = {
  ONE_STEP_AT_A_TIME: "On avance d'une étape à la fois.",
  RULES_NOT_VALIDATED: "Les règles doivent d'abord être validées par un admin.",
  RULES_INCOMPLETE: "Les règles sont incomplètes : la séance ne peut pas s'ouvrir.",
  CONVOCATION_TOO_LATE: "Convocation à moins de 15 jours : un motif de dérogation est obligatoire.",
  USE_SESSION_OPEN: "La séance s'ouvre depuis l'onglet « Tenir » : le quorum y est vérifié.",
  USE_SESSION_CLOSE: "La séance se clôt depuis l'onglet « Tenir » (aucun vote ne doit rester ouvert).",
  MINUTES_NOT_SIGNED: "Le statut « PV signé » s'obtient en enregistrant la signature du PV (onglet « Rédiger »).",
};

// ── Dates ──────────────────────────────────────────────────────────────────

// Date du jour à Lomé (UTC), au format AAAA-MM-JJ
export function todayLome(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function dayNumber(isoDate) {
  const [y, m, d] = String(isoDate).slice(0, 10).split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

// Nombre de jours pleins entre deux dates AAAA-MM-JJ (b − a)
export function daysBetween(a, b) {
  return dayNumber(b) - dayNumber(a);
}

export function addDays(isoDate, days) {
  const n = dayNumber(isoDate) + days;
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

export function formatDay(isoDate, withWeekday = false) {
  if (!isoDate) return TO_COMPLETE;
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "UTC", day: "numeric", month: "long", year: "numeric",
    ...(withWeekday ? { weekday: "long" } : {}),
  }).format(new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`));
}

export function formatShortDay(isoDate) {
  if (!isoDate) return "—";
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" })
    .format(new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`));
}

// « 09:00 » (heure de Lomé) → instant ISO ; null si l'heure manque
export function startsAtIso(isoDate, heure) {
  if (!isoDate || !/^\d{1,2}:\d{2}/.test(heure || "")) return null;
  const [h, m] = heure.split(":").map(Number);
  return `${String(isoDate).slice(0, 10)}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
}

function clock(iso, timeZone) {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  return `${parts.find((p) => p.type === "hour")?.value ?? "00"}h${parts.find((p) => p.type === "minute")?.value ?? "00"}`;
}

// { lome: "09h00", zurich: "10h00" } — null si l'heure manque
export function lomeAndZurich(isoDate, heure) {
  const iso = startsAtIso(isoDate, heure);
  if (!iso) return null;
  return { lome: clock(iso, "UTC"), zurich: clock(iso, "Europe/Zurich") };
}

// ── Rétroplanning ──────────────────────────────────────────────────────────

export function nextDeadline(tasks, today = todayLome()) {
  return [...(tasks || [])]
    .filter((t) => t.status !== "done" && t.due_date >= today)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.sort - b.sort)[0] || null;
}

export function overdueTasks(tasks, today = todayLome()) {
  return (tasks || []).filter((t) => t.status !== "done" && t.due_date < today);
}

export function progressOf(tasks) {
  const total = (tasks || []).length;
  const done = (tasks || []).filter((t) => t.status === "done").length;
  return { total, done, percent: total ? Math.round((done / total) * 100) : 0 };
}

// Calendrier resserré : les tâches en retard d'avant la convocation sont
// réparties entre aujourd'hui et le dernier jour légal (J − minDays),
// dans leur ordre. Les tâches de J − minDays et après ne bougent pas.
// Renvoie { impossible: true } si le dernier jour légal est déjà passé.
export function compressPlan(tasks, assemblyDate, minDays = 15, today = todayLome()) {
  const legalDay = addDays(assemblyDate, -minDays);
  if (today > legalDay) return { impossible: true, legalDay, changes: [] };
  const late = [...(tasks || [])]
    .filter((t) => t.status !== "done" && t.due_date < today && (t.offset_days ?? 0) < -minDays)
    .sort((a, b) => (a.offset_days ?? 0) - (b.offset_days ?? 0) || a.sort - b.sort);
  const span = daysBetween(today, legalDay);
  const changes = late.map((t, i) => {
    const step = late.length > 1 ? Math.floor((span * i) / (late.length - 1)) : 0;
    return { id: t.id, title: t.title, from: t.due_date, to: addDays(today, Math.min(step, span)) };
  });
  return { impossible: false, legalDay, changes };
}

// ── Alertes de l'en-tête ───────────────────────────────────────────────────

export function buildAlerts({ assembly, meta, rules, tasks, warnings, proxySettings, today = todayLome() }) {
  const alerts = [];
  const minDays = Number(rules?.thresholds?.convocation_min_days ?? 15);
  const daysLeft = daysBetween(today, assembly.date);
  const legalDay = addDays(assembly.date, -minDays);
  const notConvened = ["draft", "validated"].includes(meta?.status);

  if (notConvened && daysLeft < minDays) {
    alerts.push({ level: "red", text: `Le dernier jour légal pour convoquer (${formatDay(legalDay)}) est dépassé.` });
  } else if (notConvened && daysLeft - minDays <= 7) {
    alerts.push({ level: "red", text: `Dernier jour légal pour convoquer : ${formatDay(legalDay)} (dans ${daysLeft - minDays} jour(s)).` });
  }
  if (!rules?.validated_at) alerts.push({ level: "amber", text: "Règles de l'assemblée pas encore validées." });
  if (!assembly.heure) alerts.push({ level: "amber", text: "Heure de début non renseignée (fiche de l'assemblée)." });
  const late = overdueTasks(tasks, today).length;
  if (late) alerts.push({ level: "amber", text: `${late} tâche(s) du rétroplanning en retard.` });
  if ((warnings || []).length) alerts.push({ level: "amber", text: `${warnings.length} alerte(s) sur les résolutions.` });
  if (proxySettings?.starts_at) {
    const iso = startsAtIso(assembly.date, assembly.heure);
    if (iso && new Date(iso).getTime() !== new Date(proxySettings.starts_at).getTime()) {
      alerts.push({ level: "amber", text: "La date ou l'heure diffère de celle des Procurations : à harmoniser." });
    }
  }
  return alerts;
}

// ── Mise en page Markdown minimale (titres, listes, gras, tableaux) ────────
// Le HTML est échappé AVANT toute transformation : aucun code ne passe.

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

function inline(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\[À compléter\]/g, '<mark class="todo">[À compléter]</mark>');
}

export function markdownToHtml(md) {
  const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (/^\s*\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      const [head, ...rest] = body;
      out.push(`<table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
        rest.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s+/, "")); i++; }
      out.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join("")}</ul>`);
      continue;
    }
    const para = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,3})\s|^\s*\||^\s*[-*]\s+/.test(lines[i])) {
      para.push(lines[i]); i++;
    }
    out.push(`<p>${para.map(inline).join("<br>")}</p>`);
  }
  return out.join("\n");
}

export function countToComplete(text) {
  return (String(text || "").match(/\[À compléter\]/g) || []).length;
}

// ── Gabarit d'impression A4 (charte MBP) ───────────────────────────────────

export function printShell(title, subtitle, bodyHtml) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700&family=DM+Serif+Display&display=swap">
<style>
  @page { size: A4; margin: 20mm 15mm;
    @bottom-right { content: "Page " counter(page) " sur " counter(pages); font: 9pt 'DM Sans', Arial, sans-serif; color: #2a6040; } }
  body { font-family: 'DM Sans', Arial, sans-serif; color: #0a1f12; font-size: 10.5pt; line-height: 1.5; margin: 0; }
  header { display: flex; align-items: center; gap: 12px; border-bottom: 2px solid #2a6040; padding-bottom: 8px; margin-bottom: 14px; }
  header img { width: 46px; height: 46px; }
  header .org { font-size: 9pt; color: #2a6040; }
  h1 { font-family: 'DM Serif Display', Georgia, serif; font-weight: 400; font-size: 19pt; margin: 0; }
  h2 { font-family: 'DM Serif Display', Georgia, serif; font-weight: 400; font-size: 14pt; margin: 16px 0 6px; color: #2a6040; }
  h3 { font-size: 11pt; margin: 12px 0 4px; }
  p { text-align: justify; margin: 0 0 8px; }
  p.sub { color: #444; font-size: 9.5pt; text-align: left; }
  table { width: 100%; border-collapse: collapse; margin: 6px 0 10px; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #9aa59d; padding: 4px 6px; text-align: left; vertical-align: top; font-size: 9.5pt; }
  th { background: #f8f5ef; }
  mark.todo { background: #fde7c2; color: #7a4a00; padding: 0 2px; }
  .break { page-break-before: always; }
  .sign { margin-top: 28px; display: flex; gap: 40px; }
  .sign div { flex: 1; border-top: 1px solid #9aa59d; padding-top: 4px; font-size: 9pt; }
  .box { border: 1px solid #9aa59d; border-radius: 6px; padding: 10px 12px; margin: 8px 0; }
  .note { font-size: 8.5pt; color: #555; margin-top: 14px; }
</style></head><body>
<header><img src="${origin}/logo-mbp.png" alt="Logo MBP">
<div><div class="org">Association Ma Belle Promo (MBP) — FDD, Université de Lomé, promotion 1994-2000</div>
<h1>${escapeHtml(title)}</h1></div></header>
${subtitle ? `<p class="sub">${escapeHtml(subtitle)}</p>` : ""}
${bodyHtml}
<p class="note">Document généré le ${escapeHtml(formatDay(todayLome()))}. Pour la numérotation « Page X sur Y », imprimer depuis Chrome ou Edge.</p>
</body></html>`;
}

export function assemblyTitle(assembly) {
  return assembly.type === "extraordinaire" ? "Assemblée Générale Extraordinaire" : "Assemblée Générale Ordinaire";
}

export function assemblySubtitle(assembly) {
  const clocks = lomeAndZurich(assembly.date, assembly.heure);
  return `${assemblyTitle(assembly)} du ${formatDay(assembly.date, true)}` +
    (clocks ? ` à ${clocks.lome} (heure de Lomé ; ${clocks.zurich} en Suisse)` : ` — heure ${TO_COMPLETE}`) +
    (assembly.lieu ? ` — ${assembly.lieu}` : ` — lieu ${TO_COMPLETE}`);
}

// ── Modèles de documents ───────────────────────────────────────────────────
// Chaque modèle renvoie { content (Markdown), sources: [{label, value, source, extracted_at}] }.
// Règle : un chiffre n'apparaît que s'il vient de la base ; sinon « [À compléter] ».

function money(n) {
  return `${new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n)} F CFA`;
}

// « la Présidente » d'après le module Mandats (mandat actif) ; sinon à compléter
export function presidentLabel(mandates, members) {
  const m = (mandates || []).find((x) => x.actif && /^pr[ée]sident/i.test(x.poste || ""));
  if (!m) return { title: `la Présidente ou le Président ${TO_COMPLETE}`, name: TO_COMPLETE };
  const name = (members || []).find((mb) => mb.id === m.member_id)?.nom || TO_COMPLETE;
  const feminine = /pr[ée]sidente/i.test(m.poste);
  return { title: feminine ? "la Présidente" : "le Président", name };
}

export function buildDocumentDraft(kind, ctx) {
  const now = new Date().toISOString();
  const sources = [];
  const src = (label, value, source) => { sources.push({ label, value: String(value), source, extracted_at: now }); return value; };
  const a = ctx.assembly;
  const header = `**${assemblySubtitle(a)}**`;
  const president = presidentLabel(ctx.mandates, ctx.members);

  switch (kind) {
    case "framing": {
      const rows = (ctx.tasks || []).map((t) =>
        `| ${formatShortDay(t.due_date)} | ${t.title}${t.is_legal_deadline ? " (**échéance légale**)" : ""} | ${t.owner || TO_COMPLETE} |`);
      return {
        sources,
        content: [
          `# Note de cadrage`, header,
          `## Objet`, TO_COMPLETE,
          `## Format`, `Lieu : ${a.lieu || TO_COMPLETE}. Visioconférence : ${ctx.meta?.visio_url || TO_COMPLETE}. ` +
            `Date de repli pour une 2e convocation : ${ctx.meta?.fallback_date ? formatDay(ctx.meta.fallback_date) : TO_COMPLETE}.`,
          `## Règles applicables`, `Version des textes : ${ctx.rules?.texts_version || TO_COMPLETE}.`,
          ...(ctx.rules?.rules || []).map((r) => `- **${r.subject}** : ${r.rule} (${r.source})`),
          `## Rétroplanning`, `| Échéance | Tâche | Responsable |`, `|---|---|---|`, ...rows,
          `## Responsables`, TO_COMPLETE,
        ].join("\n\n").replace(/\n\n\|/g, "\n|"),
      };
    }
    case "moral_report":
      return {
        sources,
        content: [
          `# Rapport moral`, header,
          `Présenté par ${president.title} (${president.name}).`,
          `## Le mot de ${president.title.replace(/^la |^le /, "")}`, TO_COMPLETE,
          `## Faits marquants de la période`, TO_COMPLETE,
          `## Vie de l'association et des membres`, TO_COMPLETE,
          `## Difficultés rencontrées`, TO_COMPLETE,
          `## Perspectives`, TO_COMPLETE,
        ].join("\n\n"),
      };
    case "activity_report": {
      const events = ctx.events || [];
      const articles = ctx.articles || [];
      const galleries = ctx.galleries || [];
      src("Événements enregistrés", events.length, "Table evenements");
      src("Articles publiés", articles.filter((x) => x.statut === "publie").length, "Table articles");
      src("Galeries photos", galleries.length, "Table galeries");
      return {
        sources,
        content: [
          `# Rapport d'activité`, header,
          `Période couverte : ${TO_COMPLETE}.`,
          `## Événements`,
          events.length
            ? [`| Date (telle que saisie) | Événement | Lieu |`, `|---|---|---|`,
               ...events.map((e) => `| ${e.date || TO_COMPLETE} | ${e.titre} | ${e.lieu || TO_COMPLETE} |`)].join("\n")
            : TO_COMPLETE,
          `Nombre d'événements enregistrés sur le site : **${events.length}**.`,
          `## Communication`,
          `Articles publiés sur le site : **${articles.filter((x) => x.statut === "publie").length}**. Galeries photos : **${galleries.length}**.`,
          `## Autres actions`, TO_COMPLETE,
          `## Participation des membres`, TO_COMPLETE,
        ].join("\n\n"),
      };
    }
    case "financial_report": {
      const tx = ctx.transactions || [];
      const byYear = {};
      for (const t of tx) {
        const y = t.annee || String(t.date).slice(0, 4);
        byYear[y] = byYear[y] || { recette: 0, depense: 0, n: 0 };
        byYear[y][t.type === "recette" ? "recette" : "depense"] += Number(t.montant) || 0;
        byYear[y].n += 1;
      }
      const years = Object.keys(byYear).sort();
      for (const y of years) {
        // Une recette à 0 signifie « non saisie » : pas de source, le document affiche « [À compléter] »
        if (byYear[y].recette) src(`Recettes ${y}`, money(byYear[y].recette), `Table tresorerie_transactions (${byYear[y].n} écriture(s))`);
        src(`Dépenses ${y}`, money(byYear[y].depense), `Table tresorerie_transactions (${byYear[y].n} écriture(s))`);
      }
      return {
        sources,
        content: [
          `# Rapport financier`, header,
          `Période couverte : ${TO_COMPLETE}.`,
          `## Recettes et dépenses enregistrées dans la Trésorerie du site`,
          years.length
            ? [`| Année | Recettes | Dépenses | Solde de l'année |`, `|---|---|---|---|`,
               ...years.map((y) => `| ${y} | ${byYear[y].recette ? money(byYear[y].recette) : TO_COMPLETE} | ${money(byYear[y].depense)} | ${
                 byYear[y].recette ? money(byYear[y].recette - byYear[y].depense) : TO_COMPLETE} |`)].join("\n")
            : TO_COMPLETE,
          `Attention : la Trésorerie du site ne contient que ${tx.length} écriture(s). Les chiffres complets viennent des comptes tenus par la Trésorière Générale.`,
          `## Solde des comptes à la clôture`, TO_COMPLETE,
          `## Cotisations`, TO_COMPLETE,
          `## Budget prévisionnel`, `| Poste | Montant prévu |`, `|---|---|`, `| ${TO_COMPLETE} | ${TO_COMPLETE} |`,
          `## Avis du commissaire aux comptes ou des vérificateurs`, TO_COMPLETE,
        ].join("\n\n").replace(/\n\n\|/g, "\n|"),
      };
    }
    case "consultation_results":
      return {
        sources,
        content: [
          `# Résultats de la consultation de janvier 2027`, header,
          `Les résultats seront repris de la consultation (totaux seulement, sans aucun nom) après sa clôture le 17 janvier 2027.`,
          `## Participation`, TO_COMPLETE, `## Date préférée`, TO_COMPLETE,
          `## Avenir de l'association`, TO_COMPLETE, `## Contributions proposées`, TO_COMPLETE,
        ].join("\n\n"),
      };
    case "resolutions_text": {
      const res = ctx.resolutions || [];
      return {
        sources,
        content: [
          `# Texte des résolutions`, header,
          ...(res.length ? res.flatMap((r) => [
            `## Résolution n° ${r.numero} — ${r.libelle}`,
            `Type de décision : ${CATEGORY_LABELS[r.category] || TO_COMPLETE}. Mode de vote : ${VOTE_MODE_LABELS[r.vote_mode] || TO_COMPLETE}.`,
            r.text_exact || TO_COMPLETE,
          ]) : [TO_COMPLETE]),
        ].join("\n\n"),
      };
    }
    case "statutes_comparison":
      return {
        sources,
        content: [
          `# Tableau comparatif des statuts`, header,
          `Ancien texte : ${TO_COMPLETE}. Nouveau texte : ${TO_COMPLETE}.`,
          `| Article | Texte actuel | Texte proposé | Motif |`, `|---|---|---|---|`,
          `| ${TO_COMPLETE} | ${TO_COMPLETE} | ${TO_COMPLETE} | ${TO_COMPLETE} |`,
        ].join("\n\n").replace(/\n\n\|/g, "\n|"),
      };
    case "call_for_candidates":
      return {
        sources,
        content: [
          `# Appel à candidatures`, header,
          `Le Bureau Exécutif lance un appel à candidatures pour ${TO_COMPLETE}.`,
          `## Conditions`, `- Être membre depuis au moins un an (RI, art. 10).`, `- Un seul poste par candidat (pas de cumul).`,
          `## Postes à pourvoir`, TO_COMPLETE,
          `## Comment candidater`, `Date limite : ${TO_COMPLETE}. Contact : contact@mabellepromo.org.`,
          `## Fiche de candidature`, `Nom et prénom : ${TO_COMPLETE}. Poste visé : ${TO_COMPLETE}. Présentation : ${TO_COMPLETE}.`,
        ].join("\n\n"),
      };
    default:
      return { sources, content: [`# ${DOC_KIND_LABELS[kind] || "Document"}`, header, TO_COMPLETE].join("\n\n") };
  }
}

// ── Dossier de secours (tenir toute la séance sur papier) ──────────────────

export function buildRescueKitHtml({ assembly, agenda, resolutions, members, proxies }) {
  const memberRows = (members || []).map((m, i) =>
    `<tr><td>${i + 1}</td><td>${escapeHtml(m.nom)}</td><td></td><td></td><td></td><td></td></tr>`).join("");
  const agendaRows = (agenda || []).map((p, i) =>
    `<tr><td>${i + 1}</td><td>${escapeHtml(p.title)}</td><td>${p.duration_min ?? ""}</td><td>${escapeHtml(p.speaker || "")}</td></tr>`).join("");
  const proxyRows = (proxies || []).map((p) =>
    `<tr><td>${escapeHtml(p.grantor_name)}</td><td>${escapeHtml(p.holder_name)}</td><td>${escapeHtml(p.reference || "")}</td><td></td></tr>`).join("");
  const resolutionBlocks = (resolutions || []).map((r) => `
    <h3>Résolution n° ${r.numero} — ${escapeHtml(r.libelle)}</h3>
    <p>${escapeHtml(r.text_exact || TO_COMPLETE)}</p>
    <p class="sub">Type : ${escapeHtml(CATEGORY_LABELS[r.category] || TO_COMPLETE)} — Mode de vote : ${escapeHtml(VOTE_MODE_LABELS[r.vote_mode] || TO_COMPLETE)}</p>`).join("");
  const ballots = (resolutions || []).map((r) => `
    <div class="box"><strong>Bulletin — Résolution n° ${r.numero}</strong><br>${escapeHtml(r.libelle)}<br><br>
    ☐ Pour &nbsp;&nbsp;&nbsp; ☐ Contre &nbsp;&nbsp;&nbsp; ☐ Abstention</div>`).join("");
  const tally = (resolutions || []).map((r) =>
    `<tr><td>n° ${r.numero}</td><td>${escapeHtml(r.libelle)}</td><td></td><td></td><td></td><td></td><td></td></tr>`).join("");

  const body = `
  <h2>1. Ordre du jour</h2>
  <table><thead><tr><th>#</th><th>Point</th><th>Durée (min)</th><th>Intervenant</th></tr></thead><tbody>${agendaRows || `<tr><td colspan="4">${TO_COMPLETE}</td></tr>`}</tbody></table>
  <h2>2. Résolutions</h2>${resolutionBlocks || `<p>${TO_COMPLETE}</p>`}
  <div class="break"></div>
  <h2>3. Feuille d'émargement</h2>
  <p class="sub">P = sur place, L = en ligne (identité confirmée à l'appel par le secrétaire).</p>
  <table><thead><tr><th>#</th><th>Membre</th><th>P / L</th><th>Arrivée</th><th>Départ</th><th>Signature</th></tr></thead><tbody>${memberRows}</tbody></table>
  <div class="break"></div>
  <h2>4. Procurations enregistrées</h2>
  <table><thead><tr><th>Mandant</th><th>Mandataire</th><th>Référence</th><th>Mandataire présent ? (oui/non)</th></tr></thead><tbody>${proxyRows || `<tr><td colspan="4">Aucune procuration enregistrée à la date d'impression.</td></tr>`}</tbody></table>
  <h2>5. Pouvoir vierge</h2>
  <div class="box">Je soussigné(e) ______________________________, membre de l'association Ma Belle Promo,
  donne pouvoir à ______________________________, membre de l'association, pour me représenter et voter en mon nom
  lors de l'${escapeHtml(assemblyTitle(assembly))} du ${escapeHtml(formatDay(assembly.date))}.<br><br>
  Fait à ____________________, le ____________________ &nbsp;&nbsp; Signature : ____________________</div>
  <div class="break"></div>
  <h2>6. Bulletins de vote</h2>${ballots || `<p>${TO_COMPLETE}</p>`}
  <div class="break"></div>
  <h2>7. Feuille de dépouillement</h2>
  <table><thead><tr><th>Résolution</th><th>Libellé</th><th>Pour</th><th>Contre</th><th>Abstentions</th><th>Base de calcul</th><th>Adoptée ?</th></tr></thead><tbody>${tally || `<tr><td colspan="7">${TO_COMPLETE}</td></tr>`}</tbody></table>
  <div class="sign"><div>Président(e) de séance</div><div>Secrétaire de séance</div><div>Scrutateurs</div></div>`;
  return printShell("Dossier de secours de la séance", assemblySubtitle(assembly), body);
}
