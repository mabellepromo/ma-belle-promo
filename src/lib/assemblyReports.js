// Module Assemblées — lot 5 « Rédiger et restituer » : brouillons du PV, du
// compte rendu, de la version publique et du rapport interne, extrait de PV
// et diaporama de restitution. Fonctions pures : elles ne lisent que ce
// qu'on leur passe (l'état de séance calculé par la base, la preuve de
// convocation, les tâches). Règle : rien n'est inventé ; une donnée absente
// s'écrit « [À compléter] » et chaque chiffre a sa source.

import {
  CATEGORY_LABELS, TO_COMPLETE, VOTE_MODE_LABELS, assemblySubtitle, assemblyTitle, escapeHtml, formatDay,
  formatShortDay, markdownToHtml, presidentLabel, printShell,
} from "./assembly";
import { PRESENCE_LABELS, ROLE_LABELS, timeLome } from "./assemblySession";

const SESSION_SOURCE = "Séance — calculé par la base";
const OPENING_SOURCE = "Séance — décompte à l'ouverture, calculé par la base";
const PROOF_SOURCE = "Preuve de convocation (journal des envois)";

// Catégories dont l'intitulé peut contenir un nom : jamais dans la version publique
const PERSONAL_CATEGORIES = ["election", "exclusion"];

function sourcesCollector(now) {
  const list = [];
  const src = (label, value, source) => {
    list.push({ label, value: String(value ?? ""), source, extracted_at: now });
    return value;
  };
  return { list, src };
}

function namesOf(roles, role) {
  return (roles || []).filter((r) => r.role === role).map((r) => r.person_name);
}

function n(value) {
  return value == null ? TO_COMPLETE : value;
}

// Dernier vote clos (non annulé) d'une résolution, sinon null
export function finalVote(resolution) {
  const closed = (resolution?.votes || []).filter((v) => v.status === "closed");
  return closed.length ? closed[closed.length - 1] : null;
}

export function voidedVotes(resolution) {
  return (resolution?.votes || []).filter((v) => v.status === "voided");
}

// Présents (venus au moins une fois), représentés (procuration, jamais venus), absents
export function attendanceOf(state) {
  const members = state?.members || [];
  const present = members.filter((m) => (m.periods || 0) > 0);
  const represented = members.filter((m) => !(m.periods > 0) && m.gave_proxy_to);
  const absent = members.filter((m) => !(m.periods > 0) && !m.gave_proxy_to);
  return { present, represented, absent };
}

// Synthèse de la preuve de convocation : membres convoqués, premier envoi
export function convocationSummary(proof) {
  const ok = (proof?.rows || []).filter((r) => r.kind === "convocation" && ["sent", "declared"].includes(r.result));
  const members = new Set(ok.map((r) => r.member_name));
  const first = ok.map((r) => r.at).sort()[0] || null;
  const channels = new Set(ok.map((r) => r.channel));
  return {
    convened: members.size,
    notConvened: (proof?.not_convened || []).length,
    firstAt: first,
    channels: [...channels].map((c) => (c === "email" ? "e-mail" : "WhatsApp")),
    failed: (proof?.rows || []).filter((r) => r.result === "failed").length,
  };
}

function resultWord(vote) {
  if (!vote) return null;
  return vote.adopted ? "adoptée" : "rejetée";
}

function voteLine(vote) {
  const parts = [`Pour : ${n(vote.votes_for)}`, `Contre : ${n(vote.votes_against)}`, `Abstentions : ${n(vote.abstentions)}`];
  if (vote.blanks != null) parts.push(`Blancs ou nuls : ${vote.blanks}`);
  return parts.join(" · ");
}

// ── Procès-verbal (ou PV de carence) ───────────────────────────────────────
// ctx = { assembly, state (assembly_session_state), proof (preuve de
//         convocation), mandates, members (id, nom), now? }
export function buildMinutesDraft(ctx) {
  const now = ctx.now || new Date().toISOString();
  const { list: sources, src } = sourcesCollector(now);
  const a = ctx.assembly;
  const s = ctx.state || {};
  const session = s.session || {};
  const president = presidentLabel(ctx.mandates, ctx.members);
  const conv = convocationSummary(ctx.proof);
  const chair = namesOf(s.roles, "chair");
  const secretary = namesOf(s.roles, "secretary");
  const tellers = namesOf(s.roles, "teller");

  const convocationText = conv.convened
    ? `Les membres ont été convoqués par ${president.title} de l'association, ${president.name}, ` +
      `à partir du ${formatDay(conv.firstAt.slice(0, 10))}, par ${conv.channels.join(" et ")} : ` +
      `${src("Membres convoqués", conv.convened, PROOF_SOURCE)} membre(s) convoqué(s)` +
      (conv.notConvened ? `, ${src("Membres de la liste sans convocation", conv.notConvened, PROOF_SOURCE)} sans convocation enregistrée.` : ".")
    : `Convocation : ${TO_COMPLETE} (aucun envoi enregistré dans la preuve de convocation).`;

  const signatures = [
    "| Président·e de séance | Secrétaire de séance |",
    "|---|---|",
    `| ${chair[0] || TO_COMPLETE} | ${secretary[0] || TO_COMPLETE} |`,
    "| Signature : | Signature : |",
  ].join("\n");

  // PV de carence : quorum non atteint
  if (session.outcome === "no_quorum") {
    const c = session.no_quorum_counts || {};
    return {
      sources,
      content: [
        "# Procès-verbal de carence",
        `**${assemblySubtitle(a)}**`,
        "## Convocation", convocationText,
        "## Constat",
        `À ${timeLome(session.no_quorum_at)} (heure de Lomé), le décompte calculé par la base est le suivant :`,
        [
          "| Donnée | Valeur |", "|---|---|",
          `| Membres actifs (base du quorum) | ${src("Base du quorum", n(c.base), SESSION_SOURCE)} |`,
          `| Présents sur place | ${src("Présents sur place", n(c.onsite), SESSION_SOURCE)} |`,
          `| Présents en ligne | ${src("Présents en ligne", n(c.online), SESSION_SOURCE)} |`,
          `| Représentés | ${src("Représentés", n(c.represented), SESSION_SOURCE)} |`,
          `| Quorum requis | ${src("Quorum requis", n(c.required), SESSION_SOURCE)} |`,
        ].join("\n"),
        c.explanation || TO_COMPLETE,
        "Le quorum n'étant pas atteint, l'assemblée ne peut pas délibérer valablement.",
        "## Deuxième convocation",
        `Une deuxième assemblée est convoquée le ${TO_COMPLETE}, avec le même ordre du jour :`,
        (s.agenda || []).map((it) => `- **${it.position}.** ${it.title}`).join("\n") || TO_COMPLETE,
        signatures,
      ].join("\n\n"),
    };
  }

  const o = session.opening_counts || {};
  const att = attendanceOf(s);
  const notesByItem = new Map();
  for (const note of s.notes || []) {
    const key = note.agenda_item_id || "general";
    if (!notesByItem.has(key)) notesByItem.set(key, []);
    notesByItem.get(key).push(note.body);
  }

  const debates = [];
  for (const it of s.agenda || []) {
    debates.push(`### ${it.position}. ${it.title}`);
    const notes = notesByItem.get(it.id) || [];
    debates.push(notes.length
      ? `Notes de séance (à résumer) :\n${notes.map((b) => `- ${b.replace(/\n+/g, " ")}`).join("\n")}\n\nRésumé des débats : ${TO_COMPLETE}`
      : `Résumé des débats : ${TO_COMPLETE}`);
  }
  if ((notesByItem.get("general") || []).length) {
    debates.push("### Notes générales");
    debates.push(notesByItem.get("general").map((b) => `- ${b.replace(/\n+/g, " ")}`).join("\n"));
  }

  const resolutions = [];
  for (const r of s.resolutions || []) {
    resolutions.push(`### Résolution n° ${r.numero} — ${r.libelle}`);
    resolutions.push(`Texte soumis au vote : « ${r.text_exact || TO_COMPLETE} »`);
    const v = finalVote(r);
    for (const x of voidedVotes(r)) {
      resolutions.push(`Un vote a été annulé à ${timeLome(x.voided_at)} (motif : ${x.void_reason || TO_COMPLETE}) puis repris.`);
    }
    if (!v) {
      resolutions.push(`Aucun vote enregistré pour cette résolution. ${TO_COMPLETE}`);
      continue;
    }
    src(`Résolution n° ${r.numero} — pour / contre / abstentions`,
      `${n(v.votes_for)} / ${n(v.votes_against)} / ${n(v.abstentions)}`, SESSION_SOURCE);
    resolutions.push(`Mode de vote : ${VOTE_MODE_LABELS[v.mode] || v.mode}. Voix exprimables : ${n(v.voices_total)}.`);
    resolutions.push(voteLine(v));
    if (v.casting_vote) resolutions.push(`Voix prépondérante du Président·e de séance : ${v.casting_vote === "for" ? "pour" : "contre"}.`);
    resolutions.push(`${v.result?.explanation || ""} **La résolution est ${resultWord(v)}.**`.trim());
  }

  return {
    sources,
    content: [
      "# Procès-verbal",
      `**${assemblySubtitle(a)}**`,
      "## Convocation", convocationText,
      "## Bureau de séance",
      [
        `- ${ROLE_LABELS.chair} : ${chair.join(", ") || TO_COMPLETE}`,
        `- ${ROLE_LABELS.secretary} : ${secretary.join(", ") || TO_COMPLETE}`,
        `- Scrutateur·rice(s) : ${tellers.join(", ") || TO_COMPLETE}`,
      ].join("\n"),
      "## Ouverture et quorum",
      session.opened_at ? `La séance est ouverte à ${timeLome(session.opened_at)} (heure de Lomé).` : `Ouverture : ${TO_COMPLETE}.`,
      [
        "| Donnée | Valeur |", "|---|---|",
        `| Membres actifs (base du quorum) | ${src("Base du quorum", n(o.base), OPENING_SOURCE)} |`,
        `| Présents sur place | ${src("Présents sur place à l'ouverture", n(o.onsite), OPENING_SOURCE)} |`,
        `| Présents en ligne | ${src("Présents en ligne à l'ouverture", n(o.online), OPENING_SOURCE)} |`,
        `| Représentés | ${src("Représentés à l'ouverture", n(o.represented), OPENING_SOURCE)} |`,
        `| Quorum requis | ${src("Quorum requis", n(o.required), OPENING_SOURCE)} |`,
      ].join("\n"),
      o.explanation || TO_COMPLETE,
      `## Présents (${src("Membres venus pendant la séance", att.present.length, SESSION_SOURCE)})`,
      att.present.length
        ? ["| Nom | Présence |", "|---|---|", ...att.present.map((m) =>
          `| ${m.name} | ${m.mode ? PRESENCE_LABELS[m.mode] : `parti(e) à ${timeLome(m.last_departed_at)}`} |`)].join("\n")
        : "Aucun membre pointé.",
      `## Représentés (${src("Membres représentés", att.represented.length, SESSION_SOURCE)})`,
      att.represented.length
        ? ["| Mandant | Mandataire |", "|---|---|", ...att.represented.map((m) => `| ${m.name} | ${m.gave_proxy_to} |`)].join("\n")
        : "Aucun.",
      `## Absents (${src("Membres absents et non représentés", att.absent.length, SESSION_SOURCE)})`,
      att.absent.length ? att.absent.map((m) => m.name).join(", ") + "." : "Aucun.",
      "## Ordre du jour",
      (s.agenda || []).length ? s.agenda.map((it) => `- **${it.position}.** ${it.title}`).join("\n") : TO_COMPLETE,
      "## Débats",
      ...(debates.length ? debates : [TO_COMPLETE]),
      "## Résolutions",
      ...(resolutions.length ? resolutions : ["Aucune résolution."]),
      "## Clôture",
      session.closed_at
        ? `L'ordre du jour étant épuisé, la séance est levée à ${timeLome(session.closed_at)} (heure de Lomé).`
        : `Clôture : ${TO_COMPLETE}.`,
      signatures,
    ].join("\n\n"),
  };
}

// ── Compte rendu aux membres et version publique ──────────────────────────
// ctx = { assembly, state, decisions (tâches du registre), now? }
function decisionLines(state, { anonymous }) {
  const lines = [];
  for (const r of state?.resolutions || []) {
    const v = finalVote(r);
    const label = anonymous && PERSONAL_CATEGORIES.includes(r.category)
      ? CATEGORY_LABELS[r.category]
      : r.libelle;
    lines.push(v
      ? `- **Résolution n° ${r.numero} — ${label}** : ${resultWord(v)} (pour ${n(v.votes_for)}, contre ${n(v.votes_against)}, abstentions ${n(v.abstentions)}).`
      : `- **Résolution n° ${r.numero} — ${label}** : aucun vote enregistré. ${TO_COMPLETE}`);
  }
  return lines;
}

function participationText(state, src) {
  const o = state?.session?.opening_counts || {};
  return `${src("Présents à l'ouverture", n(o.present), OPENING_SOURCE)} membre(s) présent(s) à l'ouverture ` +
    `(${n(o.onsite)} sur place, ${n(o.online)} en ligne) et ${src("Représentés à l'ouverture", n(o.represented), OPENING_SOURCE)} ` +
    `représenté(s), sur ${src("Membres actifs", n(o.base), OPENING_SOURCE)} membres actifs.`;
}

export function buildMembersReportDraft(ctx) {
  const now = ctx.now || new Date().toISOString();
  const { list: sources, src } = sourcesCollector(now);
  const s = ctx.state || {};
  const steps = (ctx.decisions || []).map((t) =>
    `- ${t.title} — responsable : ${t.owner || TO_COMPLETE} — échéance : ${t.due_date ? formatShortDay(t.due_date) : TO_COMPLETE}`);
  return {
    sources,
    content: [
      "# Compte rendu aux membres",
      `**${assemblySubtitle(ctx.assembly)}**`,
      "## En bref",
      `- Participation : ${participationText(s, src)}\n- Quorum : ${s.session?.opening_counts?.explanation || TO_COMPLETE}`,
      "## Les décisions",
      ...(decisionLines(s, { anonymous: false }).length ? [decisionLines(s, { anonymous: false }).join("\n")] : ["Aucune résolution."]),
      "## Les prochaines étapes",
      steps.length ? steps.join("\n") : TO_COMPLETE,
      "## Pour aller plus loin",
      "Le procès-verbal signé fait foi. Pour toute question, écris au Bureau Exécutif.",
      "Le Bureau Exécutif",
    ].join("\n\n"),
  };
}

// Version publique : aucune donnée personnelle (aucun nom, aucune liste de
// présence ; l'intitulé des élections et exclusions est remplacé par sa catégorie).
export function buildPublicReportDraft(ctx) {
  const now = ctx.now || new Date().toISOString();
  const { list: sources, src } = sourcesCollector(now);
  const s = ctx.state || {};
  return {
    sources,
    content: [
      `# ${assemblyTitle(ctx.assembly)} du ${formatDay(ctx.assembly.date)}`,
      `L'association Ma Belle Promo a tenu son ${assemblyTitle(ctx.assembly).toLowerCase()} le ${formatDay(ctx.assembly.date, true)}.`,
      "## Participation", participationText(s, src),
      "## Les décisions",
      ...(decisionLines(s, { anonymous: true }).length ? [decisionLines(s, { anonymous: true }).join("\n")] : ["Aucune résolution."]),
      "## Et maintenant", TO_COMPLETE,
      "Le Bureau Exécutif",
    ].join("\n\n"),
  };
}

// ── Rapport interne ────────────────────────────────────────────────────────
// ctx = { assembly, state, proof, rules (assembly_rules), budget (lignes), now? }
export function buildInternalReportDraft(ctx) {
  const now = ctx.now || new Date().toISOString();
  const { list: sources, src } = sourcesCollector(now);
  const s = ctx.state || {};
  const o = s.session?.opening_counts || {};
  const conv = convocationSummary(ctx.proof);
  const minDays = ctx.rules?.thresholds?.convocation_min_days ?? null;
  const daysBefore = conv.firstAt
    ? Math.round((Date.parse(`${ctx.assembly.date}T00:00:00Z`) - Date.parse(`${conv.firstAt.slice(0, 10)}T00:00:00Z`)) / 86400000)
    : null;
  const rate = o.base ? Math.round(((o.present || 0) * 1000) / o.base) / 10 : null;
  const planned = (ctx.budget || []).reduce((t, l) => t + (Number(l.planned_amount) || 0), 0);
  const actualLines = (ctx.budget || []).filter((l) => l.actual_amount != null);
  const actual = actualLines.reduce((t, l) => t + Number(l.actual_amount), 0);
  const money = (x) => `${new Intl.NumberFormat("fr-FR").format(x)} F CFA`;
  const voided = (s.resolutions || []).flatMap((r) => voidedVotes(r).map((v) => ({ r, v })));

  return {
    sources,
    content: [
      "# Rapport interne",
      `**${assemblySubtitle(ctx.assembly)}**`,
      "Document interne au Bureau : il n'est pas destiné aux membres.",
      "## Participation",
      [
        "| Indicateur | Valeur |", "|---|---|",
        `| Membres actifs | ${src("Membres actifs", n(o.base), OPENING_SOURCE)} |`,
        `| Présents à l'ouverture | ${src("Présents à l'ouverture", n(o.present), OPENING_SOURCE)} |`,
        `| dont en ligne | ${src("En ligne à l'ouverture", n(o.online), OPENING_SOURCE)} |`,
        `| Représentés | ${src("Représentés à l'ouverture", n(o.represented), OPENING_SOURCE)} |`,
        `| Taux de présence | ${rate == null ? TO_COMPLETE : `${src("Taux de présence (présents / membres actifs)", rate, OPENING_SOURCE)} %`} |`,
      ].join("\n"),
      "## Délais",
      conv.firstAt
        ? `Première convocation envoyée ${src("Jours entre la première convocation et l'assemblée", daysBefore, PROOF_SOURCE)} jour(s) avant l'assemblée` +
          (minDays != null ? ` (minimum prévu par les règles : ${minDays} jours).` : ".")
        : `Délai de convocation : ${TO_COMPLETE}.`,
      `Envois en échec : ${src("Envois en échec", conv.failed, PROOF_SOURCE)}. Membres sans convocation enregistrée : ${conv.notConvened}.`,
      "## Coût",
      (ctx.budget || []).length
        ? `Budget prévu : ${src("Budget prévu (total des lignes)", money(planned), "Budget de l'assemblée")}. ` +
          (actualLines.length
            ? `Dépenses réelles saisies : ${src("Dépenses réelles (lignes renseignées)", money(actual), "Budget de l'assemblée")} (${actualLines.length} ligne(s) sur ${(ctx.budget || []).length}).`
            : `Dépenses réelles : ${TO_COMPLETE}.`)
        : `Coût : ${TO_COMPLETE} (aucune ligne de budget).`,
      "## Incidents",
      voided.length
        ? voided.map(({ r, v }) => `- Vote annulé sur la résolution n° ${r.numero} à ${timeLome(v.voided_at)} : ${v.void_reason || TO_COMPLETE}`).join("\n")
        : "Aucun vote annulé.",
      `Autres incidents : ${TO_COMPLETE}`,
      "## Leçons pour la prochaine assemblée", TO_COMPLETE,
    ].join("\n\n"),
  };
}

// ── Extrait de PV (une résolution), à partir du PV signé ──────────────────
// ctx = { assembly, state, resolution, signature }
export function buildMinutesExtractHtml({ assembly, state, resolution, signature }) {
  const esc = (v) => escapeHtml(v ?? "");
  const o = state?.session?.opening_counts || {};
  const v = finalVote(resolution);
  const body = `
<p>L'${esc(assemblyTitle(assembly))} de l'association Ma Belle Promo s'est réunie le ${esc(formatDay(assembly.date, true))}.
${esc(o.explanation || "")}</p>
<h2>Résolution n° ${esc(resolution.numero)} — ${esc(resolution.libelle)}</h2>
<p>« ${esc(resolution.text_exact || TO_COMPLETE)} »</p>
${v ? `<p>${esc(voteLine(v))}.</p><p><strong>La résolution est ${esc(resultWord(v))}.</strong></p>` : `<p>${TO_COMPLETE}</p>`}
<p>Extrait certifié conforme au procès-verbal signé le ${esc(formatDay(signature.signed_on))}
par ${esc(signature.signer_name)}, ${esc(signature.signer_title)} (version ${esc(signature.version)}).</p>
<div class="sign"><div>${esc(signature.signer_name)}<br>${esc(signature.signer_title)}</div><div>Date et signature</div></div>`;
  return printShell(`Extrait du procès-verbal — résolution n° ${resolution.numero}`, assemblySubtitle(assembly), body);
}

// ── Diaporama de restitution (A4 paysage, une diapositive par page) ───────
export function buildRestitutionSlidesHtml({ assembly, state, decisions }) {
  const esc = (v) => escapeHtml(v ?? "");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const o = state?.session?.opening_counts || {};
  const resolutions = state?.resolutions || [];
  const slides = [];
  slides.push(`<section class="cover"><img src="${origin}/logo-mbp.png" alt="Logo MBP">
    <h1>${esc(assemblyTitle(assembly))}</h1><p>${esc(formatDay(assembly.date, true))}${assembly.lieu ? ` — ${esc(assembly.lieu)}` : ""}</p>
    <p class="kicker">Restitution aux membres</p></section>`);
  slides.push(`<section><h2>La participation</h2><div class="figures">
    <div><strong>${esc(n(o.present))}</strong><span>présents</span></div>
    <div><strong>${esc(n(o.online))}</strong><span>dont en ligne</span></div>
    <div><strong>${esc(n(o.represented))}</strong><span>représentés</span></div>
    <div><strong>${esc(n(o.base))}</strong><span>membres actifs</span></div></div>
    <p class="src">Source : décompte à l'ouverture, calculé par la base. ${esc(o.explanation || "")}</p></section>`);
  for (let i = 0; i < resolutions.length; i += 3) {
    const chunk = resolutions.slice(i, i + 3);
    slides.push(`<section><h2>Les décisions${resolutions.length > 3 ? ` (${i / 3 + 1}/${Math.ceil(resolutions.length / 3)})` : ""}</h2>
      ${chunk.map((r) => {
        const v = finalVote(r);
        return `<div class="decision ${v?.adopted ? "ok" : "ko"}"><h3>n° ${esc(r.numero)} — ${esc(r.libelle)}</h3>
          <p>${v ? `${esc(resultWord(v)).toUpperCase()} · pour ${esc(n(v.votes_for))} · contre ${esc(n(v.votes_against))} · abstentions ${esc(n(v.abstentions))}` : TO_COMPLETE}</p></div>`;
      }).join("")}</section>`);
  }
  slides.push(`<section><h2>Les prochaines étapes</h2>${(decisions || []).length
    ? `<ul>${decisions.map((t) => `<li>${esc(t.title)} — ${esc(t.owner || TO_COMPLETE)} — ${esc(t.due_date ? formatShortDay(t.due_date) : TO_COMPLETE)}</li>`).join("")}</ul>`
    : `<p>${TO_COMPLETE}</p>`}</section>`);
  slides.push(`<section class="cover"><h1>Merci</h1><p>Le Bureau Exécutif — Ma Belle Promo</p></section>`);

  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Restitution — ${esc(assemblyTitle(assembly))}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700&family=DM+Serif+Display&display=swap">
<style>
  @page { size: A4 landscape; margin: 0; }
  body { margin: 0; font-family: 'DM Sans', Arial, sans-serif; color: #0a1f12; background: #f8f5ef; }
  section { box-sizing: border-box; width: 297mm; height: 210mm; padding: 18mm 20mm; page-break-after: always;
    background: #f8f5ef; border-top: 8mm solid #2a6040; position: relative; overflow: hidden; }
  section:last-child { page-break-after: auto; }
  section.cover { background: #0a1f12; color: #f8f5ef; border-top-color: #f0a030; display: flex; flex-direction: column; justify-content: center; }
  section.cover img { width: 28mm; height: 28mm; margin-bottom: 8mm; }
  h1 { font-family: 'DM Serif Display', Georgia, serif; font-weight: 400; font-size: 40pt; margin: 0 0 6mm; }
  h2 { font-family: 'DM Serif Display', Georgia, serif; font-weight: 400; font-size: 28pt; margin: 0 0 10mm; color: #2a6040; }
  h3 { font-size: 15pt; margin: 0 0 2mm; }
  p, li { font-size: 16pt; line-height: 1.4; }
  .kicker { color: #f0a030; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
  .figures { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8mm; }
  .figures div { background: #fff; border-radius: 4mm; padding: 8mm; text-align: center; }
  .figures strong { display: block; font-family: 'DM Serif Display', Georgia, serif; font-size: 44pt; color: #0a1f12; }
  .figures span { font-size: 14pt; color: #2a6040; }
  .decision { background: #fff; border-left: 3mm solid #9aa59d; border-radius: 2mm; padding: 5mm 7mm; margin-bottom: 5mm; }
  .decision.ok { border-left-color: #2a6040; } .decision.ko { border-left-color: #f0a030; }
  .decision p { margin: 0; font-size: 13pt; }
  .src { position: absolute; bottom: 12mm; left: 20mm; right: 20mm; font-size: 10pt; color: #555; }
</style></head><body>${slides.join("\n")}</body></html>`;
}
