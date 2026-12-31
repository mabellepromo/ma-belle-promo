// Edge Function assembly-mail — e-mails de convocation du module Assemblées (lot 2).
//
// Deux modes, réservés aux administrateurs (JWT + rôle vérifiés ici) :
//   • test : UN seul e-mail, adressé de force au compte admin connecté, pour
//            relire le rendu d'un modèle (convocation, relance, dernier rappel).
//   • send : envoi réel aux membres choisis (100 au plus par appel).
//
// Lien personnel : c'est celui des procurations (proxy_invitations.token),
// placé après « # » : /assemblee#<token>. Aucun second lien n'est créé.
//
// Signature : la convocation est signée par la Présidente (nom lu dans Mandats ;
// sans elle, l'envoi réel de la convocation est refusé et le test affiche
// « [À compléter] »). Les relances sont signées « Le Bureau Exécutif ».
//
// Garde-fous des envois réels (mode send) :
//   1. secret ASSEMBLY_REAL_SEND_ENABLED = "true" (posé seulement après « OK envoi ») ;
//   2. refus si TEST_REDIRECT_EMAIL est défini ;
//   3. refus pour une assemblée de test (parcours ou procurations) ;
//   4. assemblée au statut « convoquée », pas encore commencée, avec un ordre
//      du jour et un lieu ou un lien de visio ;
//   5. relances : seulement aux membres sans réponse et sans procuration ;
//   6. plafond de 300 e-mails par jour (offre gratuite Brevo), partagé avec
//      le module Procurations.
//
// Lot 5 : 4e type « report » (compte rendu aux membres). Il renvoie vers la
// page personnelle, où le compte rendu validé est publié. Envoi réel permis
// seulement séance close (closed, minutes_signed, archived) ET compte rendu
// validé (ou signé) publié sur la page des membres ; mêmes garde-fous 1, 2,
// 3 et 6 que ci-dessus.
//
// Confidentialité : le token n'est JAMAIS journalisé. email_logs reçoit une
// synthèse dont le lien est remplacé par « [lien personnel masqué] ».
// Les textes sont dupliqués dans src/lib/assemblyConvene.js : modifier les deux.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, getServiceClient, jsonResponse } from "../_shared/db.ts";
import { escHtml, wrapHtml } from "../_shared/brevo.ts";

const SITE_ORIGIN = "https://www.mabellepromo.org";
const DAILY_LIMIT = 300;
const MAX_PER_CALL = 100;
const PAUSE_MS = 150;
const SENDER = { name: "Association Ma Belle Promo (MBP)", email: "contact@mabellepromo.org" };
const MASKED_LINK = "[lien personnel masqué]";
const SIGNATURE = "Le Bureau Exécutif";
const KINDS = ["convocation", "reminder", "last_reminder", "report"] as const;
type Kind = typeof KINDS[number];

interface MailContext {
  firstName: string;
  type: string;            // 'ordinaire' | 'extraordinaire'
  startsAt: string;
  deadline: string;        // date limite des procurations
  place: string | null;
  visio: boolean;          // un lien de visio existe (donné sur la page membre)
  agenda: string[];
  token: string | null;    // null = lien masqué (journal)
  president: { title: string; name: string } | null;  // lu dans Mandats (null = absent)
}

const TO_COMPLETE = "[À compléter]";

// Signature : la convocation est signée par la Présidente (statuts : « le
// Président convoque »), lue dans le module Mandats ; les relances par le Bureau.
function signatureLines(kind: Kind, c: MailContext): string[] {
  if (kind !== "convocation") return [SIGNATURE];
  return [c.president?.name ?? TO_COMPLETE,
    `${c.president?.title ?? "Présidente"} de l'association Ma Belle Promo`];
}

// ── Formatage (heure de Lomé = UTC+0) ──────────────────────────────────────
const LOME = "Africa/Lome";

function frDate(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(iso));
}

function frTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}h${m}`;
}

function zurichTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}h${m}`;
}

function assemblyLong(type: string): string {
  return type === "extraordinaire" ? "Assemblée Générale Extraordinaire" : "Assemblée Générale Ordinaire";
}

function assemblyShort(type: string): string {
  return type === "extraordinaire" ? "AGE" : "AG";
}

function pageUrl(token: string): string {
  return `${SITE_ORIGIN}/assemblee#${token}`;
}

function proxyUrl(token: string): string {
  return `${SITE_ORIGIN}/procuration#${token}`;
}

function whereLine(c: MailContext): string {
  if (c.place && c.visio) return `Lieu : ${c.place}, ou en ligne (le lien de connexion est sur ta page personnelle).`;
  if (c.place) return `Lieu : ${c.place}.`;
  return "En ligne : le lien de connexion est sur ta page personnelle.";
}

// ── Textes (identiques à src/lib/assemblyConvene.js) ───────────────────────
function buildSubject(kind: Kind, c: MailContext): string {
  const day = new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, day: "numeric", month: "long", year: "numeric" })
    .format(new Date(c.startsAt));
  switch (kind) {
    case "convocation": return `Convocation : ${assemblyLong(c.type)} de MBP du ${day}`;
    case "reminder": return `Rappel : ${assemblyShort(c.type)} de MBP du ${day}, viendras-tu ?`;
    case "last_reminder": return `Dernier rappel : ${assemblyShort(c.type)} de MBP du ${day}`;
    case "report": return `Compte rendu : ${assemblyLong(c.type)} de MBP du ${day}`;
  }
}

// Paragraphes. %%PAGE%% et %%PROXY%% sont remplacés par les liens ;
// %%AGENDA%% par la liste numérotée de l'ordre du jour.
function buildParagraphs(kind: Kind, c: MailContext): string[] {
  const ag = assemblyLong(c.type);
  const when = `le ${frDate(c.startsAt)} à ${frTime(c.startsAt)} (heure de Lomé ; ${zurichTime(c.startsAt)} en Suisse)`;
  const deadline = `${frDate(c.deadline)} à ${frTime(c.deadline)}`;
  switch (kind) {
    case "convocation":
      return [
        `Bonjour ${c.firstName}. ${c.president?.title === "Président" ? "Le Président" : "La Présidente"} ` +
          `de l'association Ma Belle Promo te convoque à l'${ag}, ${when}.`,
        whereLine(c),
        "Ordre du jour :",
        "%%AGENDA%%",
        "Ta page personnelle : %%PAGE%%. Tu y trouveras l'ordre du jour et les documents. " +
          "Tu pourras indiquer si tu viens sur place ou en ligne, et poser une question écrite au Bureau. " +
          `Si tu ne peux participer ni sur place ni en ligne, tu pourras y donner procuration à un autre membre avant le ${deadline}.`,
        "Ce lien est personnel : ne le transfère pas.",
      ];
    case "reminder":
      return [
        `Bonjour ${c.firstName}. L'${ag} de MBP a lieu ${when}. Tu ne nous as pas encore dit si tu participes.`,
        "Réponds en un clic sur ta page personnelle : %%PAGE%% (sur place, en ligne, ou procuration si tu ne peux pas venir).",
        "Ce lien est personnel : ne le transfère pas.",
      ];
    case "last_reminder":
      return [
        `Bonjour ${c.firstName}. Dernier rappel : l'${ag} de MBP a lieu ${when}.`,
        "Indique si tu viens sur place ou en ligne : %%PAGE%%.",
        `Si tu ne peux pas participer, donne ta procuration avant le ${deadline} : %%PROXY%%.`,
        "Ces liens sont personnels : ne les transfère pas.",
      ];
    case "report":
      return [
        `Bonjour ${c.firstName}. Le compte rendu de l'${ag} du ${frDate(c.startsAt)} est disponible sur ta page personnelle : %%PAGE%%.`,
        "Tu y trouveras les décisions prises, les résultats des votes et les prochaines étapes.",
        "Ce lien est personnel : ne le transfère pas.",
      ];
  }
}

function buildText(kind: Kind, c: MailContext): string {
  const page = c.token ? pageUrl(c.token) : MASKED_LINK;
  const proxy = c.token ? proxyUrl(c.token) : MASKED_LINK;
  const agenda = c.agenda.map((t, i) => `${i + 1}. ${t}`).join("\n");
  return [
    ...buildParagraphs(kind, c).map((p) =>
      p.replace("%%AGENDA%%", agenda).replace("%%PAGE%%", page).replace("%%PROXY%%", proxy)),
    "",
    signatureLines(kind, c).join("\n"),
  ].join("\n\n");
}

function linkHtml(url: string | null): string {
  return url
    ? `<a href="${escHtml(url)}" style="color:#2a6040;font-weight:bold;word-break:break-all;">${escHtml(url)}</a>`
    : escHtml(MASKED_LINK);
}

function buildHtml(kind: Kind, c: MailContext): string {
  const page = linkHtml(c.token ? pageUrl(c.token) : null);
  const proxy = linkHtml(c.token ? proxyUrl(c.token) : null);
  const agenda = `<ol style="margin:0 0 16px;padding-left:22px;font-size:15px;color:#0a1f12;line-height:1.7;">${
    c.agenda.map((t) => `<li>${escHtml(t)}</li>`).join("")}</ol>`;
  const body = buildParagraphs(kind, c).map((p) => p === "%%AGENDA%%"
    ? agenda
    : `<p style="margin:0 0 16px;font-size:15px;color:#0a1f12;line-height:1.7;">${
      escHtml(p).replace("%%PAGE%%", page).replace("%%PROXY%%", proxy)}</p>`).join("");
  return wrapHtml(`
    ${body}
    <p style="margin:8px 0 0;font-size:13px;color:#6b7280;line-height:1.8;">
      <strong style="color:#0a1f12;">${signatureLines(kind, c).map(escHtml).join("<br>")}</strong><br>
      <span style="color:#2a6040;font-weight:600;">Ma Belle Promo — FDD Lomé · 1994–2000</span>
    </p>`);
}

// ── Envoi Brevo ────────────────────────────────────────────────────────────
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendViaBrevo(apiKey: string, to: { email: string; name: string }, subject: string,
  html: string, text: string): Promise<string | null> {
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ sender: SENDER, to: [to], subject, htmlContent: html, textContent: text, tags: ["assemblees"] }),
  });
  if (res.ok) return null;
  const err = (await res.json().catch(() => ({}))) as { message?: string };
  return err.message || `Brevo HTTP ${res.status}`;
}

function realSendBlocker(): string | null {
  if (Deno.env.get("ASSEMBLY_REAL_SEND_ENABLED") !== "true") {
    return "Envois réels désactivés (secret ASSEMBLY_REAL_SEND_ENABLED absent).";
  }
  if (Deno.env.get("TEST_REDIRECT_EMAIL")) {
    return "Le secret TEST_REDIRECT_EMAIL est actif : retirez-le avant un envoi réel.";
  }
  return null;
}

function startOfTodayUtc(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

// Plafond partagé : e-mails « procurations » (même calcul que proxy-mail)
// + e-mails « assemblées » acceptés aujourd'hui.
async function remainingToday(db: ReturnType<typeof getServiceClient>): Promise<number> {
  const today = startOfTodayUtc();
  const [{ count: notif }, { count: invites }, { count: links }, { count: convene }] = await Promise.all([
    db.from("proxy_notifications").select("id", { count: "exact", head: true }).gte("sent_at", today),
    db.from("proxy_invitations").select("id", { count: "exact", head: true })
      .eq("sent_channel", "email").gte("last_sent_at", today),
    db.from("email_logs").select("id", { count: "exact", head: true })
      .eq("source", "procurations-lien").gte("sent_at", today),
    db.from("assembly_send_log").select("id", { count: "exact", head: true })
      .eq("channel", "email").eq("result", "sent").gte("created_at", today),
  ]);
  return Math.max(0, DAILY_LIMIT - (notif ?? 0) - (invites ?? 0) - (links ?? 0) - (convene ?? 0));
}

function logSynthesis(db: ReturnType<typeof getServiceClient>, source: string, sentBy: string | null,
  subject: string, html: string, recipients: string[], errorMessage: string | null) {
  return db.from("email_logs").insert({
    source, sent_by: sentBy, subject, recipients, recipient_count: recipients.length,
    html_content: html, status: errorMessage ? "error" : "success",
    error_message: errorMessage, test_redirect: false,
  });
}

// ── Serveur ────────────────────────────────────────────────────────────────
interface RequestBody {
  mode?: "test" | "send";
  assembly_id?: string;
  kind?: Kind;
  member_ids?: string[];      // send
  invitation_id?: string;     // test (facultatif) : lien réel de cette invitation
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Méthode non autorisée" }, 405);

  const apiKey = Deno.env.get("BREVO_API_KEY");
  if (!apiKey) return jsonResponse({ error: "BREVO_API_KEY non configurée" }, 500);

  let body: RequestBody;
  try { body = await req.json(); } catch { return jsonResponse({ error: "JSON invalide" }, 400); }

  // ── Authentification puis rôle (côté serveur) ──
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Non autorisé" }, 401);
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return jsonResponse({ error: "Configuration Supabase manquante" }, 500);

  const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user) return jsonResponse({ error: "Session invalide ou expirée" }, 401);
  if (user.app_metadata?.role !== "admin") {
    return jsonResponse({ error: "Action réservée aux administrateurs." }, 403);
  }
  const actorName = (user.user_metadata?.nom as string) || (user.user_metadata?.full_name as string) || user.email || "admin";

  if (!body.assembly_id) return jsonResponse({ error: "assembly_id obligatoire" }, 400);
  const kind: Kind = KINDS.includes(body.kind as Kind) ? body.kind as Kind : "convocation";

  // ── Données de l'assemblée ──
  const db = getServiceClient();
  const [{ data: a }, { data: meta }, { data: setting }, { data: agendaRows }, { data: mandates }] = await Promise.all([
    db.from("assemblees").select("id, type, lieu, statut").eq("id", body.assembly_id).maybeSingle(),
    db.from("assembly_meta").select("status, is_test, visio_url").eq("assembly_id", body.assembly_id).maybeSingle(),
    db.from("assembly_proxy_settings").select("starts_at, proxy_deadline_hours, is_test")
      .eq("assembly_id", body.assembly_id).maybeSingle(),
    db.from("assembly_agenda_items").select("title").eq("assembly_id", body.assembly_id).order("position"),
    db.from("mandats").select("poste, actif, members(nom)").eq("actif", true),
  ]);
  // Titulaire actuel·le de la présidence, d'après Mandats (jamais deviné)
  const presMandate = ((mandates ?? []) as unknown as Array<{ poste: string | null; members: { nom: string } | null }>)
    .find((m) => /^pr[ée]sident/i.test(m.poste ?? "") && m.members?.nom);
  const president = presMandate
    ? { title: /pr[ée]sidente/i.test(presMandate.poste ?? "") ? "Présidente" : "Président", name: presMandate.members!.nom }
    : null;
  if (!a || !meta) return jsonResponse({ error: "Parcours de l'assemblée non ouvert" }, 404);
  if (!setting) {
    return jsonResponse({ error: "Procurations non configurées : la date et l'heure de début en viennent." }, 409);
  }

  const startsAt = setting.starts_at as string;
  const deadline = new Date(new Date(startsAt).getTime() - (setting.proxy_deadline_hours as number) * 3600_000)
    .toISOString();
  const agenda = (agendaRows ?? []).map((r) => r.title as string);
  const base: Omit<MailContext, "firstName" | "token"> = {
    type: a.type as string, startsAt, deadline, place: (a.lieu as string | null) || null,
    visio: Boolean(meta.visio_url), agenda, president,
  };

  // Une convocation sans ordre du jour, ou sans lieu ni visio, ne part pas
  // (les statuts exigent l'ordre du jour dans la convocation).
  const incomplete = agenda.length === 0
    ? "L'ordre du jour est vide."
    : (!base.place && !base.visio ? "Ni lieu ni lien de visioconférence." : null);

  // ════════ test : un seul e-mail, vers le compte admin connecté ════════
  if (body.mode === "test") {
    if (!user.email) return jsonResponse({ error: "Le compte admin n'a pas d'adresse e-mail" }, 400);
    if (incomplete && kind !== "report") return jsonResponse({ error: `Modèle incomplet : ${incomplete}` }, 409);

    let firstName = "Prénom";
    let token: string | null = null;
    if (body.invitation_id) {
      const { data: inv } = await db.from("proxy_invitations")
        .select("first_name, token, revoked_at").eq("id", body.invitation_id)
        .eq("assembly_id", body.assembly_id).maybeSingle();
      if (!inv) return jsonResponse({ error: "Invitation introuvable" }, 404);
      if (inv.revoked_at) return jsonResponse({ error: "Ce lien est révoqué" }, 409);
      firstName = inv.first_name as string;
      token = inv.token as string;
    }
    const ctx: MailContext = { ...base, firstName, token };
    const subject = `[TEST] ${buildSubject(kind, ctx)}`;
    const err = await sendViaBrevo(apiKey, { email: user.email, name: "Test admin" },
      subject, buildHtml(kind, ctx), buildText(kind, ctx));
    await userClient.rpc("assembly_admin_log_test", { p_assembly_id: body.assembly_id, p_kind: kind });
    await logSynthesis(db, "assemblees-test", user.email, subject,
      buildHtml(kind, { ...ctx, token: null }), [user.email], err);
    if (err) return jsonResponse({ error: `Échec Brevo : ${err}` }, 502);
    return jsonResponse({ sent: 1, to: user.email });
  }

  // ════════ send : envoi réel ════════
  if (body.mode === "send") {
    if (meta.is_test || setting.is_test) {
      return jsonResponse({ error: "Assemblée de test : seuls les e-mails de test sont permis." }, 409);
    }
    const blocker = realSendBlocker();
    if (blocker) return jsonResponse({ error: blocker }, 403);
    if (kind === "report") {
      // Compte rendu : séance close et compte rendu validé publié sur la page des membres
      if (!["closed", "minutes_signed", "archived"].includes(meta.status as string)) {
        return jsonResponse({ error: "La séance doit d'abord être close." }, 409);
      }
      const { count: shared } = await db.from("assembly_documents").select("id", { count: "exact", head: true })
        .eq("assembly_id", body.assembly_id).eq("kind", "members_report").eq("shared_with_members", true)
        .in("status", ["validated", "signed"]);
      if (!shared) {
        return jsonResponse({ error: "Publie d'abord le compte rendu validé sur la page des membres." }, 409);
      }
    } else {
      const { data: canAct } = await db.rpc("assembly_member_can_act", { p_assembly_id: body.assembly_id });
      if (canAct !== "OK") {
        const reasons: Record<string, string> = {
          NOT_CONVENED: "L'assemblée doit d'abord passer au statut « convoquée » (ordre du jour figé).",
          CLOSED: "L'assemblée a commencé ou est close : plus d'envoi possible.",
          CANCELLED: "Cette assemblée est annulée.",
        };
        return jsonResponse({ error: reasons[canAct as string] ?? "Envoi impossible." }, 409);
      }
      if (incomplete) return jsonResponse({ error: `Convocation incomplète : ${incomplete}` }, 409);
    }
    if (kind === "convocation" && !president) {
      return jsonResponse({ error: "Convocation incomplète : la Présidente n'est pas saisie dans le module Mandats (elle signe la convocation)." }, 409);
    }

    const ids = Array.isArray(body.member_ids) ? body.member_ids.slice(0, MAX_PER_CALL) : [];
    if (ids.length === 0) return jsonResponse({ error: "Aucun membre choisi" }, 400);

    let remaining = await remainingToday(db);
    if (remaining === 0) return jsonResponse({ error: "Plafond de 300 e-mails atteint aujourd'hui." }, 429);

    const { data: rows, error: iErr } = await db.from("proxy_invitations")
      .select("member_id, first_name, token, members(nom, email)")
      .eq("assembly_id", body.assembly_id).in("member_id", ids).is("revoked_at", null);
    if (iErr) return jsonResponse({ error: "Lecture des liens impossible" }, 500);

    // Relances : uniquement les membres sans réponse et sans procuration donnée
    let excluded = new Set<string>();
    if (kind === "reminder" || kind === "last_reminder") {
      const [{ data: resp }, { data: prox }] = await Promise.all([
        db.from("assembly_responses").select("member_id").eq("assembly_id", body.assembly_id).in("member_id", ids),
        db.from("proxies").select("grantor_id").eq("assembly_id", body.assembly_id).eq("status", "active")
          .in("grantor_id", ids),
      ]);
      excluded = new Set([...(resp ?? []).map((r) => r.member_id as string),
        ...(prox ?? []).map((p) => p.grantor_id as string)]);
    }

    const sentTo: string[] = [];
    const failures: Array<{ nom: string; message: string }> = [];
    let skipped = 0;
    for (const inv of (rows ?? []) as unknown as Array<{
      member_id: string; first_name: string; token: string; members: { nom: string; email: string | null } | null;
    }>) {
      if (excluded.has(inv.member_id)) { skipped++; continue; }
      if (remaining <= 0) { failures.push({ nom: inv.members?.nom ?? "?", message: "plafond du jour atteint" }); continue; }
      const nom = inv.members?.nom ?? "?";
      const email = inv.members?.email?.trim();
      if (!email) {
        failures.push({ nom, message: "pas d'adresse e-mail" });
        await db.rpc("assembly_mail_record", {
          p_assembly_id: body.assembly_id, p_member_id: inv.member_id, p_kind: kind, p_result: "failed",
          p_error: "pas d'adresse e-mail", p_actor_email: user.email ?? null, p_actor_name: actorName,
        });
        continue;
      }
      const ctx: MailContext = { ...base, firstName: inv.first_name, token: inv.token };
      const err = await sendViaBrevo(apiKey, { email, name: nom },
        buildSubject(kind, ctx), buildHtml(kind, ctx), buildText(kind, ctx));
      await db.rpc("assembly_mail_record", {
        p_assembly_id: body.assembly_id, p_member_id: inv.member_id, p_kind: kind,
        p_result: err ? "failed" : "sent", p_error: err, p_actor_email: user.email ?? null, p_actor_name: actorName,
      });
      if (err) failures.push({ nom, message: err });
      else { sentTo.push(email); remaining--; }
      await sleep(PAUSE_MS);
    }

    if (sentTo.length || failures.length) {
      const sample: MailContext = { ...base, firstName: "{prénom}", token: null };
      await logSynthesis(db, `assemblees-${kind}`, user.email ?? null, buildSubject(kind, sample),
        buildHtml(kind, sample), sentTo, failures.length ? `${failures.length} échec(s)` : null);
    }
    return jsonResponse({ sent: sentTo.length, failed: failures.length, skipped, failures, remaining_today: remaining });
  }

  return jsonResponse({ error: "Paramètres invalides" }, 400);
});
