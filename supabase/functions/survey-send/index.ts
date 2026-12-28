// Edge Function survey-send — envois de la consultation « AGE 2027 ».
//
// Trois modes, tous réservés au rôle admin (vérifié ICI, côté serveur) :
//   • test     : un seul e-mail, adressé de force à l'adresse du compte admin
//                connecté (jamais au membre), pour vérifier le rendu.
//   • invite   : invitations aux membres pas encore invités.
//   • reminder : relance des invités sans réponse, jamais deux fois le même jour.
//
// Garde-fous des envois réels (invite / reminder) :
//   1. le sondage doit être ouvert (dates) et ne pas être un sondage de test ;
//   2. le secret SURVEY_REAL_SEND_ENABLED doit valoir "true" (posé seulement
//      après validation explicite du bureau) ;
//   3. refus si TEST_REDIRECT_EMAIL est défini (sinon les invitations seraient
//      marquées envoyées alors que les membres n'auraient rien reçu) ;
//   4. plafond de 300 e-mails par jour (offre gratuite Brevo).
//
// Confidentialité : le token n'est JAMAIS journalisé. email_logs reçoit une
// ligne de synthèse dont le contenu affiche « [lien personnel masqué] ».
// Les messages sont dupliqués dans src/lib/surveyAge.js : modifier les deux.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, getServiceClient, jsonResponse } from "../_shared/db.ts";
import { escHtml, wrapHtml } from "../_shared/brevo.ts";

const SITE_ORIGIN = "https://www.mabellepromo.org";
const SURVEY_PATH = "/consultation";
const DAILY_LIMIT = 300;
const MAX_PER_CALL = 100;
const PAUSE_MS = 150;
const SENDER = { name: "Association Ma Belle Promo (MBP)", email: "contact@mabellepromo.org" };
const MASKED_LINK = "[lien personnel masqué]";

// Objets des e-mails : à valider par le bureau
const SUBJECTS = {
  invite: "AGE 2027 : ta date, ton avis",
  reminder: "Rappel : AGE 2027, ta date, ton avis",
};

type Kind = "invite" | "reminder";

interface RequestBody {
  mode?: "test" | "invite" | "reminder";
  survey_id?: string;
  invitation_id?: string; // mode test : invitation dont on reprend le prénom et le lien
  kind?: Kind;            // mode test : modèle à tester
}

interface InvitationRow {
  id: string;
  member_id: string;
  first_name: string;
  token: string;
  revoked_at: string | null;
  sent_at: string | null;
  last_reminded_at: string | null;
  reminder_count: number;
  members: { nom: string; email: string | null } | null;
}

function buildUrl(token: string): string {
  return `${SITE_ORIGIN}${SURVEY_PATH}#${token}`;
}

// Textes exacts validés (identiques à src/lib/surveyAge.js)
function buildText(kind: Kind, firstName: string, link: string): string {
  if (kind === "invite") {
    return `Bonjour ${firstName}, MBP prépare une Assemblée Générale Extraordinaire sur son avenir. ` +
      "Deux dates sont possibles : le samedi 27 février ou le samedi 6 mars 2027. " +
      `Donne-nous ta préférence et ton avis en deux minutes, sans créer de compte : ${link}. ` +
      "Ce lien est personnel, merci de ne pas le transférer. " +
      "Tu peux modifier ta réponse jusqu'au 17 janvier.";
  }
  return `Bonjour ${firstName}, il nous manque ta réponse pour fixer la date de l'AGE. ` +
    `Deux minutes suffisent, avant le 17 janvier : ${link}. Merci !`;
}

// Version HTML : même texte, le lien est rendu cliquable et affiché en clair
function buildHtml(kind: Kind, firstName: string, url: string | null): string {
  const linkHtml = url
    ? `<a href="${escHtml(url)}" style="color:#2a6040;font-weight:bold;word-break:break-all;">${escHtml(url)}</a>`
    : escHtml(MASKED_LINK);
  const placeholder = "%%LINK%%";
  const body = escHtml(buildText(kind, firstName, placeholder)).replace(placeholder, linkHtml);
  return wrapHtml(`
    <p style="margin:0 0 20px;font-size:15px;color:#0a1f12;line-height:1.7;">${body}</p>
    <p style="margin:0;font-size:13px;color:#6b7280;line-height:1.8;">
      <strong style="color:#0a1f12;">Le Bureau Exécutif</strong><br>
      <span style="color:#2a6040;font-weight:600;">Ma Belle Promo — FDD Lomé · 1994–2000</span>
    </p>`);
}

function startOfTodayUtc(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString(); // Lomé = UTC+0
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendViaBrevo(apiKey: string, to: { email: string; name: string }, subject: string,
  html: string, text: string): Promise<string | null> {
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender: SENDER,
      to: [to],
      subject,
      htmlContent: html,
      textContent: text,
      tags: ["consultation-age-2027"],
    }),
  });
  if (res.ok) return null;
  const err = (await res.json().catch(() => ({}))) as { message?: string };
  return err.message || `Brevo HTTP ${res.status}`;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Méthode non autorisée" }, 405);

  // ── Authentification puis rôle admin (côté serveur) ──
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Non autorisé" }, 401);
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return jsonResponse({ error: "Configuration Supabase manquante" }, 500);

  const { data: { user }, error: authErr } = await createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  }).auth.getUser();
  if (authErr || !user) return jsonResponse({ error: "Session invalide ou expirée" }, 401);
  if (user.app_metadata?.role !== "admin") {
    return jsonResponse({ error: "Action réservée aux administrateurs." }, 403);
  }

  const apiKey = Deno.env.get("BREVO_API_KEY");
  if (!apiKey) return jsonResponse({ error: "BREVO_API_KEY non configurée" }, 500);

  let body: RequestBody;
  try { body = await req.json(); } catch { return jsonResponse({ error: "JSON invalide" }, 400); }
  const { mode, survey_id } = body;
  if (!survey_id || !mode || !["test", "invite", "reminder"].includes(mode)) {
    return jsonResponse({ error: "Paramètres invalides" }, 400);
  }

  const db = getServiceClient();

  const { data: survey, error: sErr } = await db
    .from("surveys")
    .select("id, is_test, status, opens_at, closes_at")
    .eq("id", survey_id)
    .maybeSingle();
  if (sErr) return jsonResponse({ error: "Lecture du sondage impossible" }, 500);
  if (!survey) return jsonResponse({ error: "Sondage introuvable" }, 404);

  const audit = (invitationId: string | null, memberId: string | null, action: string, detail: string | null) =>
    db.from("survey_audit_log").insert({
      survey_id, invitation_id: invitationId, member_id: memberId, action, detail,
      actor_id: user.id, actor_email: user.email ?? null,
    });

  const logSynthesis = (kind: Kind, recipients: string[], ok: boolean, errorMessage: string | null, isTest: boolean) =>
    db.from("email_logs").insert({
      source: isTest ? "consultation-age-test" : "consultation-age",
      sent_by: user.email ?? null,
      subject: (isTest ? "[TEST] " : "") + SUBJECTS[kind],
      recipients,
      recipient_count: recipients.length,
      html_content: buildHtml(kind, "{prénom}", null),
      status: ok ? "success" : "error",
      error_message: errorMessage,
      test_redirect: false,
    });

  // ════════ Mode test : uniquement vers l'adresse du compte admin ════════
  if (mode === "test") {
    const kind: Kind = body.kind === "reminder" ? "reminder" : "invite";
    if (!user.email) return jsonResponse({ error: "Le compte admin n'a pas d'adresse e-mail" }, 400);
    if (!body.invitation_id) return jsonResponse({ error: "invitation_id obligatoire en mode test" }, 400);

    const { data: inv } = await db
      .from("survey_invitations")
      .select("id, member_id, first_name, token, revoked_at")
      .eq("id", body.invitation_id)
      .eq("survey_id", survey_id)
      .maybeSingle();
    if (!inv) return jsonResponse({ error: "Invitation introuvable" }, 404);
    if (inv.revoked_at) return jsonResponse({ error: "Ce lien est révoqué" }, 409);

    const url = buildUrl(inv.token as string);
    const err = await sendViaBrevo(
      apiKey,
      { email: user.email, name: "Test admin" },
      `[TEST] ${SUBJECTS[kind]}`,
      buildHtml(kind, inv.first_name as string, url),
      buildText(kind, inv.first_name as string, url),
    );
    await audit(inv.id as string, inv.member_id as string, "send_test", `${kind} → ${user.email}`);
    await logSynthesis(kind, [user.email], !err, err, true);
    if (err) return jsonResponse({ error: `Échec Brevo : ${err}` }, 502);
    return jsonResponse({ sent: 1, to: user.email });
  }

  // ════════ Envois réels : garde-fous ════════
  const kind: Kind = mode === "invite" ? "invite" : "reminder";
  const now = new Date();
  if (survey.is_test) {
    return jsonResponse({ error: "Sondage de test : seuls les envois en mode test sont permis." }, 409);
  }
  if (survey.status !== "active" || now < new Date(survey.opens_at) || now > new Date(survey.closes_at)) {
    return jsonResponse({ error: "Envoi impossible : la consultation n'est pas ouverte." }, 409);
  }
  if (Deno.env.get("SURVEY_REAL_SEND_ENABLED") !== "true") {
    return jsonResponse({ error: "Envois réels désactivés (secret SURVEY_REAL_SEND_ENABLED absent)." }, 403);
  }
  if (Deno.env.get("TEST_REDIRECT_EMAIL")) {
    return jsonResponse({ error: "Le secret TEST_REDIRECT_EMAIL est actif : retirez-le avant un envoi réel." }, 409);
  }

  // Plafond quotidien (heure de Lomé = UTC)
  const today = startOfTodayUtc();
  const [{ count: sentToday }, { count: remindedToday }] = await Promise.all([
    db.from("survey_invitations").select("id", { count: "exact", head: true }).gte("sent_at", today),
    db.from("survey_invitations").select("id", { count: "exact", head: true }).gte("last_reminded_at", today),
  ]);
  const remaining = Math.max(0, DAILY_LIMIT - (sentToday ?? 0) - (remindedToday ?? 0));
  if (remaining === 0) return jsonResponse({ error: "Plafond de 300 e-mails atteint aujourd'hui." }, 429);

  // Candidats
  const { data: rows, error: iErr } = await db
    .from("survey_invitations")
    .select("id, member_id, first_name, token, revoked_at, sent_at, last_reminded_at, reminder_count, members(nom, email)")
    .eq("survey_id", survey_id)
    .is("revoked_at", null);
  if (iErr) return jsonResponse({ error: "Lecture des invitations impossible" }, 500);

  let candidates = (rows as unknown as InvitationRow[]).filter((r) => r.members?.email?.trim());
  if (kind === "invite") {
    candidates = candidates.filter((r) => !r.sent_at);
  } else {
    const { data: answered } = await db
      .from("survey_responses")
      .select("invitation_id")
      .in("invitation_id", candidates.map((r) => r.id));
    const answeredIds = new Set((answered ?? []).map((a) => a.invitation_id as string));
    const todayMs = new Date(today).getTime();
    const before = (iso: string | null) => iso !== null && new Date(iso).getTime() < todayMs;
    candidates = candidates.filter((r) =>
      before(r.sent_at) &&
      (!r.last_reminded_at || before(r.last_reminded_at)) &&
      !answeredIds.has(r.id));
  }
  const batch = candidates.slice(0, Math.min(remaining, MAX_PER_CALL));

  const sentTo: string[] = [];
  const failures: Array<{ nom: string; message: string }> = [];
  let skipped = 0;

  for (const inv of batch) {
    const stamp = new Date().toISOString();

    // Réservation atomique : un double clic ne peut pas envoyer deux fois
    const claim = kind === "invite"
      ? db.from("survey_invitations").update({ sent_at: stamp })
          .eq("id", inv.id).is("sent_at", null).select("id")
      : db.from("survey_invitations").update({ last_reminded_at: stamp, reminder_count: inv.reminder_count + 1 })
          .eq("id", inv.id).or(`last_reminded_at.is.null,last_reminded_at.lt."${today}"`).select("id");
    const { data: claimed } = await claim;
    if (!claimed || claimed.length === 0) { skipped++; continue; }

    const url = buildUrl(inv.token);
    const email = inv.members!.email!.trim();
    const err = await sendViaBrevo(
      apiKey,
      { email, name: inv.members!.nom },
      SUBJECTS[kind],
      buildHtml(kind, inv.first_name, url),
      buildText(kind, inv.first_name, url),
    );

    if (err) {
      // Annule la réservation pour permettre un nouvel essai
      if (kind === "invite") {
        await db.from("survey_invitations").update({ sent_at: null }).eq("id", inv.id);
      } else {
        await db.from("survey_invitations")
          .update({ last_reminded_at: inv.last_reminded_at, reminder_count: inv.reminder_count })
          .eq("id", inv.id);
      }
      failures.push({ nom: inv.members!.nom, message: err });
    } else {
      sentTo.push(email);
      await audit(inv.id, inv.member_id, kind === "invite" ? "send_invite" : "send_reminder", null);
    }
    await sleep(PAUSE_MS);
  }

  if (sentTo.length || failures.length) {
    await logSynthesis(kind, sentTo, failures.length === 0,
      failures.length ? `${failures.length} échec(s)` : null, false);
  }

  return jsonResponse({
    sent: sentTo.length,
    failed: failures.length,
    failures,
    skipped,
    left_over: Math.max(0, candidates.length - batch.length),
    remaining_today: remaining - sentTo.length,
  });
});
