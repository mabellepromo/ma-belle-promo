// Edge Function proxy-mail — e-mails du module Procurations.
//
// Quatre modes :
//   • notify       (public) : traite la file proxy_notifications (confirmations
//                  au mandant, informations au mandataire). Sans paramètre :
//                  l'appeler plusieurs fois ne fait qu'avancer la file.
//   • request_link (public) : « Recevoir mon lien ». Réponse TOUJOURS identique
//                  et en temps constant, que l'adresse soit connue ou non ;
//                  l'envoi éventuel part en arrière-plan.
//   • test         (admin)  : un seul e-mail, adressé de force au compte admin
//                  connecté, pour vérifier le rendu d'un modèle.
//   • invite       (admin)  : envoi du lien personnel aux invitations choisies.
//
// Garde-fous des envois réels (notify, request_link, invite) :
//   1. secret PROXY_REAL_SEND_ENABLED = "true" (posé seulement après « OK envoi ») ;
//   2. refus si TEST_REDIRECT_EMAIL est défini ;
//   3. assemblée de test : aucune notification réelle (statut « skipped ») ;
//   4. plafond de 300 e-mails par jour (offre gratuite Brevo), partagé.
//
// Confidentialité : le token n'est JAMAIS journalisé. email_logs reçoit une
// synthèse dont le lien est remplacé par « [lien personnel masqué] ».
// Les textes sont dupliqués dans src/lib/proxy.js : modifier les deux.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, getServiceClient, jsonResponse } from "../_shared/db.ts";
import { escHtml, wrapHtml } from "../_shared/brevo.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const SITE_ORIGIN = "https://www.mabellepromo.org";
const PROXY_PATH = "/procuration";
const DAILY_LIMIT = 300;
const MAX_PER_CALL = 100;
const NOTIFY_BATCH = 20;
const PAUSE_MS = 150;
const REQUEST_LINK_MIN_MS = 1500;
const SENDER = { name: "Association Ma Belle Promo (MBP)", email: "contact@mabellepromo.org" };
const MASKED_LINK = "[lien personnel masqué]";
const SIGNATURE = "Le Bureau Exécutif";
const SAME_ANSWER = "Si cette adresse est celle d'un membre, le lien vient d'être envoyé.";

type NotifyKind =
  | "grantor_created" | "grantor_replaced" | "grantor_cancelled" | "grantor_declined"
  | "holder_received" | "holder_withdrawn" | "holder_declined";
type TemplateKind = "invite" | NotifyKind;

interface MailContext {
  firstName: string;
  type: string;          // 'ordinaire' | 'extraordinaire'
  startsAt: string;
  deadline: string;
  reference?: string;
  grantorName?: string;
  holderName?: string;
  source?: string;       // 'online' | 'paper'
  link?: string | null;  // invitation seulement ; null = masqué
}

// ── Formatage (heure de Lomé = UTC+0) ──────────────────────────────────────
const LOME = "Africa/Lome";

function frDate(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, day: "numeric", month: "long", year: "numeric" })
    .format(new Date(iso));
}

function frTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone: LOME, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}h${m}`;
}

function frDateTime(iso: string): string {
  return `${frDate(iso)} à ${frTime(iso)}`;
}

function assemblyLong(type: string): string {
  return type === "extraordinaire" ? "Assemblée Générale Extraordinaire" : "Assemblée Générale Ordinaire";
}

function assemblyShort(type: string): string {
  return type === "extraordinaire" ? "AGE" : "AG";
}

function buildUrl(token: string): string {
  return `${SITE_ORIGIN}${PROXY_PATH}#${token}`;
}

// ── Textes (identiques à src/lib/proxy.js) ─────────────────────────────────
const SECURITY_LINE =
  "Si tu n'es pas à l'origine de cette action, écris tout de suite au Bureau : contact@mabellepromo.org.";
const LOST_LINK_LINE = "Lien perdu ? Tu peux le redemander sur www.mabellepromo.org/procuration.";

function buildSubject(kind: TemplateKind, c: MailContext): string {
  switch (kind) {
    case "invite": return `${assemblyShort(c.type)} de MBP : ta procuration en ligne`;
    case "grantor_created": return `Procuration enregistrée (${c.reference})`;
    case "grantor_replaced": return `Procuration modifiée (${c.reference})`;
    case "grantor_cancelled": return `Procuration annulée (${c.reference})`;
    case "grantor_declined": return `Ta procuration a été refusée (${c.reference})`;
    case "holder_received": return `${c.grantorName} te confie sa procuration`;
    case "holder_withdrawn": return `Procuration retirée (${c.reference})`;
    case "holder_declined": return `Refus enregistré (${c.reference})`;
  }
}

// Paragraphes du message. Le lien (invitation) est représenté par %%LINK%%.
function buildParagraphs(kind: TemplateKind, c: MailContext): string[] {
  const ag = assemblyLong(c.type);
  const date = frDate(c.startsAt);
  const deadline = frDateTime(c.deadline);
  switch (kind) {
    case "invite":
      return [
        `Bonjour ${c.firstName}. L'${ag} de MBP a lieu le ${date} à ${frTime(c.startsAt)} (heure de Lomé). ` +
          "Si tu ne peux pas y participer, ni sur place ni en ligne, tu peux confier ta voix à un autre membre " +
          `avant le ${deadline} : %%LINK%%. Ce lien est personnel, ne le transfère pas.`,
      ];
    case "grantor_created":
      return [
        c.source === "paper"
          ? `Bonjour ${c.firstName}. Le Bureau a enregistré ta procuration papier pour l'${ag} du ${date} : ` +
            `tu donnes pouvoir à ${c.holderName} pour te représenter.`
          : `Bonjour ${c.firstName}. Ta procuration pour l'${ag} du ${date} est enregistrée : ` +
            `tu donnes pouvoir à ${c.holderName} pour te représenter.`,
        `Référence : ${c.reference}. Tu peux la changer ou l'annuler jusqu'au ${deadline} depuis ton lien personnel.`,
        SECURITY_LINE,
        LOST_LINK_LINE,
      ];
    case "grantor_replaced":
      return [
        `Bonjour ${c.firstName}. Tu as changé de mandataire pour l'${ag} du ${date} : ` +
          `${c.holderName} te représentera désormais.`,
        `Nouvelle référence : ${c.reference}. Tu peux encore la changer ou l'annuler jusqu'au ${deadline}.`,
        SECURITY_LINE,
        LOST_LINK_LINE,
      ];
    case "grantor_cancelled":
      return [
        `Bonjour ${c.firstName}. Ta procuration (référence ${c.reference}) pour l'${ag} du ${date} est annulée : ` +
          `${c.holderName} ne te représentera pas.`,
        `Tu peux en donner une nouvelle jusqu'au ${deadline}, ou participer sur place ou en ligne.`,
        SECURITY_LINE,
        LOST_LINK_LINE,
      ];
    case "grantor_declined":
      return [
        `Bonjour ${c.firstName}. ${c.holderName} ne peut pas porter ta procuration (référence ${c.reference}) ` +
          `pour l'${ag} du ${date} et l'a refusée.`,
        `Choisis un autre membre avant le ${deadline} depuis ton lien personnel, ou participe sur place ou en ligne.`,
        LOST_LINK_LINE,
      ];
    case "holder_received":
      return [
        `Bonjour ${c.firstName}. ${c.grantorName} t'a confié sa procuration pour l'${ag} du ${date} ` +
          `(référence ${c.reference}) : tu représenteras ce membre et voteras en son nom.`,
        `Si tu ne peux pas être présent(e), sur place ou en ligne, refuse-la avant le ${deadline} depuis ton lien personnel.`,
        LOST_LINK_LINE,
      ];
    case "holder_withdrawn":
      return [
        `Bonjour ${c.firstName}. La procuration que ${c.grantorName} t'avait confiée pour l'${ag} du ${date} ` +
          `(référence ${c.reference}) a été retirée. Tu ne représenteras pas ce membre.`,
      ];
    case "holder_declined":
      return [
        `Bonjour ${c.firstName}. Tu as refusé la procuration de ${c.grantorName} (référence ${c.reference}). ` +
          "Ce membre en est informé et peut en choisir un autre.",
      ];
  }
}

function buildText(kind: TemplateKind, c: MailContext): string {
  const link = c.link ?? MASKED_LINK;
  return [...buildParagraphs(kind, c).map((p) => p.replace("%%LINK%%", link)), "", SIGNATURE].join("\n\n");
}

function buildHtml(kind: TemplateKind, c: MailContext): string {
  const linkHtml = c.link
    ? `<a href="${escHtml(c.link)}" style="color:#2a6040;font-weight:bold;word-break:break-all;">${escHtml(c.link)}</a>`
    : escHtml(MASKED_LINK);
  const paragraphs = buildParagraphs(kind, c)
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;color:#0a1f12;line-height:1.7;">${
      escHtml(p).replace("%%LINK%%", linkHtml)}</p>`)
    .join("");
  return wrapHtml(`
    ${paragraphs}
    <p style="margin:8px 0 0;font-size:13px;color:#6b7280;line-height:1.8;">
      <strong style="color:#0a1f12;">${SIGNATURE}</strong><br>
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
    body: JSON.stringify({ sender: SENDER, to: [to], subject, htmlContent: html, textContent: text, tags: ["procurations"] }),
  });
  if (res.ok) return null;
  const err = (await res.json().catch(() => ({}))) as { message?: string };
  return err.message || `Brevo HTTP ${res.status}`;
}

function startOfTodayUtc(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function realSendBlocker(): string | null {
  if (Deno.env.get("PROXY_REAL_SEND_ENABLED") !== "true") {
    return "Envois réels désactivés (secret PROXY_REAL_SEND_ENABLED absent).";
  }
  if (Deno.env.get("TEST_REDIRECT_EMAIL")) {
    return "Le secret TEST_REDIRECT_EMAIL est actif : retirez-le avant un envoi réel.";
  }
  return null;
}

// Nombre d'e-mails « procurations » déjà partis aujourd'hui (plafond partagé) :
// notifications envoyées + invitations envoyées + liens redemandés (une ligne
// de journal par e-mail pour ces derniers).
async function remainingToday(db: ReturnType<typeof getServiceClient>): Promise<number> {
  const today = startOfTodayUtc();
  const [{ count: notif }, { count: invites }, { count: links }] = await Promise.all([
    db.from("proxy_notifications").select("id", { count: "exact", head: true }).gte("sent_at", today),
    db.from("proxy_invitations").select("id", { count: "exact", head: true })
      .eq("sent_channel", "email").gte("last_sent_at", today),
    db.from("email_logs").select("id", { count: "exact", head: true })
      .eq("source", "procurations-lien").gte("sent_at", today),
  ]);
  return Math.max(0, DAILY_LIMIT - (notif ?? 0) - (invites ?? 0) - (links ?? 0));
}

function logSynthesis(db: ReturnType<typeof getServiceClient>, source: string, sentBy: string | null,
  subject: string, html: string, recipients: string[], errorMessage: string | null) {
  return db.from("email_logs").insert({
    source,
    sent_by: sentBy,
    subject,
    recipients,
    recipient_count: recipients.length,
    html_content: html,
    status: errorMessage ? "error" : "success",
    error_message: errorMessage,
    test_redirect: false,
  });
}

// ── Mode notify : file d'attente ───────────────────────────────────────────
interface ClaimedNotification {
  id: number;
  kind: NotifyKind;
  attempts: number;
  email: string | null;
  first_name: string;
  reference: string;
  grantor_name: string;
  holder_name: string;
  source: string;
  type: string;
  starts_at: string;
  deadline: string;
  is_test: boolean;
}

async function processQueue(apiKey: string): Promise<Record<string, number>> {
  const db = getServiceClient();
  const blocker = realSendBlocker();
  const { data, error } = await db.rpc("proxy_notify_claim", { p_limit: NOTIFY_BATCH });
  if (error) throw new Error(error.message);
  const items = (data ?? []) as ClaimedNotification[];
  const stats = { sent: 0, failed: 0, skipped: 0, waiting: 0 };
  let remaining = blocker ? 0 : await remainingToday(db);

  for (const n of items) {
    // Assemblée de test : jamais d'e-mail réel.
    if (n.is_test) {
      await db.rpc("proxy_notify_finish", { p_id: n.id, p_status: "skipped", p_error: "assemblée de test" });
      stats.skipped++;
      continue;
    }
    // Envois réels pas encore autorisés ou plafond atteint : on laisse en attente.
    if (blocker || remaining <= 0) {
      await db.rpc("proxy_notify_finish", { p_id: n.id, p_status: "pending", p_error: blocker ?? "plafond du jour" });
      stats.waiting++;
      continue;
    }
    if (!n.email?.trim()) {
      await db.rpc("proxy_notify_finish", { p_id: n.id, p_status: "skipped", p_error: "pas d'adresse e-mail" });
      stats.skipped++;
      continue;
    }
    const ctx: MailContext = {
      firstName: n.first_name, type: n.type, startsAt: n.starts_at, deadline: n.deadline,
      reference: n.reference, grantorName: n.grantor_name, holderName: n.holder_name, source: n.source,
    };
    const err = await sendViaBrevo(apiKey, { email: n.email.trim(), name: n.first_name },
      buildSubject(n.kind, ctx), buildHtml(n.kind, ctx), buildText(n.kind, ctx));
    if (err) {
      // Nouvel essai au prochain passage (échec définitif après 5 tentatives).
      await db.rpc("proxy_notify_finish", { p_id: n.id, p_status: "pending", p_error: err });
      stats.failed++;
    } else {
      await db.rpc("proxy_notify_finish", { p_id: n.id, p_status: "sent", p_error: null });
      stats.sent++;
      remaining--;
    }
    await sleep(PAUSE_MS);
  }
  return stats;
}

// ── Mode request_link : envoi en arrière-plan ──────────────────────────────
interface LinkRequestResult {
  send: boolean;
  email?: string;
  first_name?: string;
  token?: string;
  type?: string;
  starts_at?: string;
  deadline?: string;
}

async function handleLinkRequest(apiKey: string, email: string): Promise<void> {
  const db = getServiceClient();
  if (realSendBlocker()) return;
  if ((await remainingToday(db)) <= 0) return;
  const { data, error } = await db.rpc("proxy_link_request", { p_email: email });
  if (error) return;
  const r = data as LinkRequestResult;
  if (!r?.send || !r.email || !r.token) return;

  const ctx: MailContext = {
    firstName: r.first_name ?? "", type: r.type ?? "extraordinaire",
    startsAt: r.starts_at!, deadline: r.deadline!, link: buildUrl(r.token),
  };
  const err = await sendViaBrevo(apiKey, { email: r.email, name: r.first_name ?? "" },
    buildSubject("invite", ctx), buildHtml("invite", ctx), buildText("invite", ctx));
  await logSynthesis(db, "procurations-lien", "recevoir-mon-lien", buildSubject("invite", ctx),
    buildHtml("invite", { ...ctx, link: null, firstName: "{prénom}" }), [r.email], err);
}

// ── Serveur ────────────────────────────────────────────────────────────────
interface RequestBody {
  mode?: "notify" | "request_link" | "test" | "invite";
  email?: string;
  assembly_id?: string;
  invitation_id?: string;     // test (modèle invite) : lien repris de cette invitation
  invitation_ids?: string[];  // invite
  kind?: TemplateKind;        // test : modèle à vérifier
}

const TEMPLATE_KINDS: TemplateKind[] = [
  "invite", "grantor_created", "grantor_replaced", "grantor_cancelled", "grantor_declined",
  "holder_received", "holder_withdrawn", "holder_declined",
];

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Méthode non autorisée" }, 405);

  const apiKey = Deno.env.get("BREVO_API_KEY");
  if (!apiKey) return jsonResponse({ error: "BREVO_API_KEY non configurée" }, 500);

  let body: RequestBody;
  try { body = await req.json(); } catch { return jsonResponse({ error: "JSON invalide" }, 400); }

  // ════════ notify (public) ════════
  if (body.mode === "notify") {
    try {
      return jsonResponse({ ok: true, ...(await processQueue(apiKey)) });
    } catch {
      return jsonResponse({ ok: false }, 500);
    }
  }

  // ════════ request_link (public, réponse identique, temps constant) ════════
  if (body.mode === "request_link") {
    const started = Date.now();
    const email = typeof body.email === "string" ? body.email.slice(0, 254) : "";
    const job = handleLinkRequest(apiKey, email).catch(() => undefined);
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job);
    const wait = REQUEST_LINK_MIN_MS - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    return jsonResponse({ message: SAME_ANSWER });
  }

  // ════════ Modes admin : authentification puis rôle (côté serveur) ════════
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
  if (!body.assembly_id) return jsonResponse({ error: "assembly_id obligatoire" }, 400);

  const db = getServiceClient();
  const { data: setting } = await db
    .from("assembly_proxy_settings")
    .select("assembly_id, starts_at, proxy_deadline_hours, is_test, assemblees(type)")
    .eq("assembly_id", body.assembly_id)
    .maybeSingle();
  if (!setting) return jsonResponse({ error: "Assemblée non configurée" }, 404);

  const type = (setting.assemblees as unknown as { type: string } | null)?.type ?? "extraordinaire";
  const startsAt = setting.starts_at as string;
  const deadline = new Date(new Date(startsAt).getTime() - (setting.proxy_deadline_hours as number) * 3600_000)
    .toISOString();

  // ════════ test : un seul e-mail, vers le compte admin connecté ════════
  if (body.mode === "test") {
    const kind = TEMPLATE_KINDS.includes(body.kind as TemplateKind) ? body.kind as TemplateKind : "invite";
    if (!user.email) return jsonResponse({ error: "Le compte admin n'a pas d'adresse e-mail" }, 400);

    let ctx: MailContext = {
      firstName: "Prénom", type, startsAt, deadline,
      reference: "MBP-TEST-ABC234", grantorName: "Prénom NOM (mandant)",
      holderName: "Prénom NOM (mandataire)", source: "online",
    };
    if (kind === "invite") {
      if (!body.invitation_id) return jsonResponse({ error: "invitation_id obligatoire pour ce modèle" }, 400);
      const { data: inv } = await db
        .from("proxy_invitations")
        .select("id, first_name, token, revoked_at")
        .eq("id", body.invitation_id)
        .eq("assembly_id", body.assembly_id)
        .maybeSingle();
      if (!inv) return jsonResponse({ error: "Invitation introuvable" }, 404);
      if (inv.revoked_at) return jsonResponse({ error: "Ce lien est révoqué" }, 409);
      ctx = { ...ctx, firstName: inv.first_name as string, link: buildUrl(inv.token as string) };
    }

    const subject = `[TEST] ${buildSubject(kind, ctx)}`;
    const err = await sendViaBrevo(apiKey, { email: user.email, name: "Test admin" },
      subject, buildHtml(kind, ctx), buildText(kind, ctx));
    await userClient.rpc("proxy_admin_log_test", { p_assembly_id: body.assembly_id });
    await logSynthesis(db, "procurations-test", user.email, subject,
      buildHtml(kind, { ...ctx, link: null }), [user.email], err);
    if (err) return jsonResponse({ error: `Échec Brevo : ${err}` }, 502);
    return jsonResponse({ sent: 1, to: user.email });
  }

  // ════════ invite : lien personnel aux invitations choisies ════════
  if (body.mode === "invite") {
    if (setting.is_test) {
      return jsonResponse({ error: "Assemblée de test : seuls les envois en mode test sont permis." }, 409);
    }
    const blocker = realSendBlocker();
    if (blocker) return jsonResponse({ error: blocker }, 403);
    const { data: state } = await db.rpc("proxy_state", { p_assembly_id: body.assembly_id });
    if (state !== "open") {
      return jsonResponse({ error: "Envoi impossible : la période de procuration n'est pas ouverte." }, 409);
    }
    const ids = Array.isArray(body.invitation_ids) ? body.invitation_ids.slice(0, MAX_PER_CALL) : [];
    if (ids.length === 0) return jsonResponse({ error: "Aucune invitation choisie" }, 400);

    let remaining = await remainingToday(db);
    if (remaining === 0) return jsonResponse({ error: "Plafond de 300 e-mails atteint aujourd'hui." }, 429);

    const { data: rows, error: iErr } = await db
      .from("proxy_invitations")
      .select("id, member_id, first_name, token, revoked_at, members(nom, email)")
      .eq("assembly_id", body.assembly_id)
      .in("id", ids)
      .is("revoked_at", null);
    if (iErr) return jsonResponse({ error: "Lecture des invitations impossible" }, 500);

    const sentTo: string[] = [];
    const failures: Array<{ nom: string; message: string }> = [];
    for (const inv of (rows ?? []) as unknown as Array<{
      id: string; first_name: string; token: string; members: { nom: string; email: string | null } | null;
    }>) {
      if (remaining <= 0) break;
      const email = inv.members?.email?.trim();
      if (!email) { failures.push({ nom: inv.members?.nom ?? "?", message: "pas d'adresse e-mail" }); continue; }
      const ctx: MailContext = { firstName: inv.first_name, type, startsAt, deadline, link: buildUrl(inv.token) };
      const err = await sendViaBrevo(apiKey, { email, name: inv.members!.nom },
        buildSubject("invite", ctx), buildHtml("invite", ctx), buildText("invite", ctx));
      if (err) {
        failures.push({ nom: inv.members!.nom, message: err });
      } else {
        sentTo.push(email);
        remaining--;
        // Trace via la session admin (journal : acteur = admin connecté).
        await userClient.rpc("proxy_admin_mark_sent", { p_invitation_id: inv.id, p_channel: "email" });
      }
      await sleep(PAUSE_MS);
    }

    if (sentTo.length || failures.length) {
      const sample: MailContext = { firstName: "{prénom}", type, startsAt, deadline, link: null };
      await logSynthesis(db, "procurations-invite", user.email ?? null, buildSubject("invite", sample),
        buildHtml("invite", sample), sentTo, failures.length ? `${failures.length} échec(s)` : null);
    }
    return jsonResponse({ sent: sentTo.length, failed: failures.length, failures, remaining_today: remaining });
  }

  return jsonResponse({ error: "Paramètres invalides" }, 400);
});
