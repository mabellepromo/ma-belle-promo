// Section dashboard « Consultation AGE 2027 ».
// Toutes les données passent par des RPC SECURITY DEFINER qui vérifient le
// rôle CÔTÉ SERVEUR : staff (admin + bureau) pour le suivi et les résultats
// sans noms, admin seul pour les liens, envois, révocations et réglages.
// Les boutons masqués ici ne sont qu'un confort : la sécurité est dans la base.
// Un token n'est demandé au serveur qu'au moment d'une copie (journalisée).

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Ban, BellRing, Check, ClipboardList, Copy, Download, History, Lock, MessageCircle,
  RefreshCw, Send, Settings, TestTube, Users, X,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useLocalAuth } from "../../lib/LocalAuth";
import ConfirmDialog from "../../components/ConfirmDialog";
import { EmptyState, SectionHeader, SectionLoader, inp } from "./shared.jsx";
import {
  Q1_OPTIONS, Q2_OPTIONS, Q3_OPTIONS, buildInvitationText, buildReminderText, buildSurveyUrl, labelOf,
} from "../../lib/surveyAge";

const MIN_ANONYMOUS = 5;

const SERVER_ERRORS = {
  forbidden: "Action réservée aux administrateurs.",
  not_found: "Élément introuvable.",
  revoked: "Ce lien est révoqué : régénère-le d'abord.",
  invalid_settings: "Valeurs de réglage invalides.",
  invalid_first_name: "Prénom invalide (1 à 80 caractères).",
  survey_not_open: "Envoi possible seulement pendant l'ouverture de la consultation.",
  not_invited: "Ce membre n'a pas encore reçu d'invitation : marque d'abord l'invitation.",
  already_responded: "Ce membre a déjà répondu : pas de relance.",
  already_today: "Déjà contacté aujourd'hui : une seule relance par jour.",
};

const CHANNEL_LABELS = { email: "e-mail", whatsapp: "WhatsApp" };

// Appel RPC avec message d'erreur lisible
async function callRpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const key = Object.keys(SERVER_ERRORS).find((k) => String(error.message).includes(k));
    throw new Error(key ? SERVER_ERRORS[key] : `Erreur serveur : ${error.message}`);
  }
  return data;
}

// Appel de l'Edge Function d'envoi avec le message d'erreur renvoyé par le serveur
async function callSend(body) {
  const { data, error } = await supabase.functions.invoke("survey-send", { body });
  if (error) {
    let message = error.message;
    try {
      const payload = await error.context?.json?.();
      if (payload?.error) message = payload.error;
    } catch {
      // corps illisible : on garde le message générique
    }
    throw new Error(message);
  }
  return data;
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("fr-FR", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC",
  });
}

function isToday(iso) {
  if (!iso) return false;
  return new Date(iso).toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);
}

function pct(n, d) {
  return d ? Math.round((n / d) * 100) : 0;
}

// Téléchargement CSV (BOM UTF-8 pour Excel)
function downloadCsv(filename, lines) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = lines.map((r) => r.map(esc).join(",")).join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Numéro au format wa.me : chiffres seuls, indicatif pays inclus (« +228 90… » → « 22890… »)
function toWhatsAppNumber(phone) {
  if (!phone) return null;
  let digits = String(phone).replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  return digits.length >= 8 ? digits : null;
}

function q3Labels(values) {
  return (values || []).map((v) => labelOf(Q3_OPTIONS, v)).join(" + ");
}

// ── Petits composants ───────────────────────────────────────────────────────

function Stat({ label, value, hint }) {
  return (
    <div className="bg-background border border-border rounded-xl p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold text-foreground mt-1">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
    </div>
  );
}

function Btn({ children, onClick, disabled, tone = "default", title, icon: Icon }) {
  const tones = {
    default: "border border-border bg-background hover:bg-muted text-foreground",
    primary: "bg-primary text-primary-foreground hover:opacity-90",
    danger: "border border-red-300 text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30",
  };
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${tones[tone]}`}>
      {Icon && <Icon className="w-4 h-4" />}
      {children}
    </button>
  );
}

function IconBtn({ icon: Icon, label, onClick, tone = "default" }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className={`p-1.5 rounded-md hover:bg-muted ${tone === "danger" ? "text-red-600" : "text-muted-foreground hover:text-foreground"}`}>
      <Icon className="w-4 h-4" />
    </button>
  );
}

// Barre horizontale avec valeur écrite (lisible en noir et blanc)
function Bar({ label, count, total }) {
  const p = pct(count, total);
  return (
    <div className="mb-2">
      <div className="flex justify-between text-sm gap-3">
        <span className="text-foreground">{label}</span>
        <span className="text-muted-foreground whitespace-nowrap">{count} sur {total} ({p} %)</span>
      </div>
      <div className="h-2.5 rounded-full bg-muted mt-1 overflow-hidden">
        <div className="h-full rounded-full bg-primary" style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-background border border-border rounded-2xl shadow-2xl w-full max-w-2xl max-h-[85vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-foreground">{title}</h3>
          <IconBtn icon={X} label="Fermer" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}

// ── Onglets ─────────────────────────────────────────────────────────────────

function TrackingTab({ survey, rows, isAdmin, onChanged, session, phones }) {
  const [onlyToRemind, setOnlyToRemind] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [excluded, setExcluded] = useState(new Set());
  const [testOpen, setTestOpen] = useState(false);
  const [testInvitation, setTestInvitation] = useState("");
  const [testKind, setTestKind] = useState("invite");
  const [editing, setEditing] = useState(null);
  const [wa, setWa] = useState(null); // { row, kind, firstName, url }

  const now = new Date();
  const isOpen = survey.status === "active" && now >= new Date(survey.opens_at) && now <= new Date(survey.closes_at);

  const toInvite = rows.filter((r) => !r.revoked && !r.sent_at && r.has_email);
  const toRemind = rows.filter((r) => !r.revoked && r.sent_at && !r.responded
    && !isToday(r.sent_at) && !isToday(r.last_reminded_at) && r.has_email);
  const notResponded = rows.filter((r) => !r.responded);
  const shown = onlyToRemind ? notResponded : rows;

  async function run(fn, successMessage) {
    setBusy(true);
    try {
      const out = await fn();
      if (successMessage) toast.success(typeof successMessage === "function" ? successMessage(out) : successMessage);
      onChanged();
      return out;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function copyLink(row, purpose) {
    try {
      const { token, first_name: firstName } = await callRpc("survey_admin_get_link", {
        p_invitation_id: row.invitation_id, p_purpose: purpose,
      });
      const url = buildSurveyUrl(token);
      const text = purpose === "copy_whatsapp" ? buildInvitationText(firstName, url) : url;
      await navigator.clipboard.writeText(text);
      toast.success(purpose === "copy_whatsapp" ? "Message WhatsApp copié" : "Lien copié");
    } catch (e) {
      toast.error(e.message || "Copie impossible");
    }
  }

  async function openWhatsApp(row) {
    try {
      const { token, first_name: firstName } = await callRpc("survey_admin_get_link", {
        p_invitation_id: row.invitation_id, p_purpose: "copy_whatsapp",
      });
      // Relance proposée par défaut si le membre a déjà été invité et n'a pas répondu
      const kind = row.sent_at && !row.responded ? "reminder" : "invite";
      setWa({ row, kind, firstName, url: buildSurveyUrl(token) });
    } catch (e) {
      toast.error(e.message);
    }
  }

  const waText = wa
    ? (wa.kind === "reminder" ? buildReminderText(wa.firstName, wa.url) : buildInvitationText(wa.firstName, wa.url))
    : "";
  const waNumber = wa ? toWhatsAppNumber(phones[wa.row.member_id]) : null;

  async function openPreview() {
    try {
      const list = await callRpc("survey_admin_preview_members", { p_survey_id: survey.id });
      setExcluded(new Set());
      setPreview(list);
    } catch (e) {
      toast.error(e.message);
    }
  }

  async function saveFirstName() {
    const ok = await run(
      () => callRpc("survey_admin_set_first_name", { p_invitation_id: editing.id, p_first_name: editing.value }),
      "Prénom mis à jour",
    );
    if (ok) setEditing(null);
  }

  return (
    <div>
      {isAdmin && (
        <div className="flex flex-wrap gap-2 mb-4">
          <Btn icon={ClipboardList} onClick={openPreview} disabled={busy}>Préparer les invitations</Btn>
          <Btn icon={TestTube} onClick={() => { setTestInvitation(rows[0]?.invitation_id || ""); setTestOpen(true); }}
            disabled={busy || rows.length === 0}>E-mail de test</Btn>
          <Btn icon={Send} tone="primary" disabled={busy || !isOpen || survey.is_test || toInvite.length === 0}
            title={!isOpen ? "Possible seulement pendant l'ouverture" : undefined}
            onClick={() => setConfirm({
              title: `Envoyer ${toInvite.length} invitation(s) par e-mail ?`,
              message: "Seuls les membres pas encore invités et ayant un e-mail les recevront.",
              label: "Envoyer",
              action: () => run(() => callSend({ mode: "invite", survey_id: survey.id }),
                (o) => `${o.sent} envoyée(s), ${o.failed} échec(s)${o.left_over ? `, ${o.left_over} restante(s)` : ""}`),
            })}>
            Envoyer les invitations ({toInvite.length})
          </Btn>
          <Btn icon={BellRing} disabled={busy || !isOpen || survey.is_test || toRemind.length === 0}
            onClick={() => setConfirm({
              title: `Relancer ${toRemind.length} membre(s) sans réponse ?`,
              message: "Personne n'est relancé deux fois le même jour.",
              label: "Relancer",
              action: () => run(() => callSend({ mode: "reminder", survey_id: survey.id }),
                (o) => `${o.sent} relance(s) envoyée(s), ${o.failed} échec(s)`),
            })}>
            Relancer ({toRemind.length})
          </Btn>
        </div>
      )}

      <label className="inline-flex items-center gap-2 text-sm text-muted-foreground mb-3 cursor-pointer">
        <input type="checkbox" checked={onlyToRemind} onChange={(e) => setOnlyToRemind(e.target.checked)} />
        Afficher seulement les membres sans réponse ({notResponded.length})
      </label>

      {rows.length === 0 ? (
        <EmptyState icon={Users} title="Aucune invitation" hint={isAdmin ? "Commence par « Préparer les invitations »." : "Les invitations n'ont pas encore été créées."} />
      ) : (
        <div className="overflow-x-auto border border-border rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Membre</th>
                <th className="px-3 py-2">Prénom affiché</th>
                <th className="px-3 py-2">Invitation</th>
                <th className="px-3 py-2">Relances</th>
                <th className="px-3 py-2">Réponse</th>
                {isAdmin && <th className="px-3 py-2 text-right">Lien</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.invitation_id} className="border-t border-border">
                  <td className="px-3 py-2 text-foreground">
                    {r.nom}
                    {!r.has_email && <span className="ml-2 text-[11px] text-amber-600">sans e-mail</span>}
                    {r.revoked && <span className="ml-2 text-[11px] text-red-600">lien révoqué</span>}
                  </td>
                  <td className="px-3 py-2">
                    {editing?.id === r.invitation_id ? (
                      <span className="inline-flex gap-1">
                        <input className={`${inp} h-8 w-32`} value={editing.value} aria-label="Prénom affiché"
                          onChange={(e) => setEditing({ ...editing, value: e.target.value })} />
                        <IconBtn icon={Check} label="Enregistrer" onClick={saveFirstName} />
                        <IconBtn icon={X} label="Annuler" onClick={() => setEditing(null)} />
                      </span>
                    ) : (
                      <button type="button" disabled={!isAdmin}
                        className={isAdmin ? "underline decoration-dotted" : ""}
                        onClick={() => setEditing({ id: r.invitation_id, value: r.first_name })}>
                        {r.first_name}
                      </button>
                    )}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {r.sent_at ? `${fmtDateTime(r.sent_at)} · ${CHANNEL_LABELS[r.sent_channel] || "e-mail"}` : "—"}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {r.reminder_count
                      ? `${r.reminder_count} (dernière ${fmtDateTime(r.last_reminded_at)} · ${CHANNEL_LABELS[r.last_reminder_channel] || "e-mail"})`
                      : "—"}
                  </td>
                  <td className="px-3 py-2">
                    {r.responded
                      ? <span className="text-emerald-700 dark:text-emerald-400 font-medium">Oui</span>
                      : <span className="text-muted-foreground">Non</span>}
                  </td>
                  {isAdmin && (
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-0.5">
                        {!r.revoked && <IconBtn icon={Copy} label={`Copier le lien de ${r.nom}`} onClick={() => copyLink(r, "copy_link")} />}
                        {!r.revoked && <IconBtn icon={MessageCircle} label={`Envoyer par WhatsApp à ${r.nom}`} onClick={() => openWhatsApp(r)} />}
                        {!r.revoked && (
                          <IconBtn icon={Ban} tone="danger" label={`Révoquer le lien de ${r.nom}`}
                            onClick={() => setConfirm({
                              title: `Révoquer le lien de ${r.nom} ?`,
                              message: "L'ancien lien ne fonctionnera plus. La réponse éventuelle est conservée.",
                              label: "Révoquer",
                              action: () => run(() => callRpc("survey_admin_revoke", { p_invitation_id: r.invitation_id }), "Lien révoqué"),
                            })} />
                        )}
                        <IconBtn icon={RefreshCw} label={`Régénérer le lien de ${r.nom}`}
                          onClick={() => setConfirm({
                            title: `Régénérer le lien de ${r.nom} ?`,
                            message: "Un nouveau lien est créé, l'ancien cesse de fonctionner. La réponse est conservée.",
                            label: "Régénérer",
                            action: () => run(() => callRpc("survey_admin_regenerate", { p_invitation_id: r.invitation_id }), "Nouveau lien créé : pense à le copier"),
                          })} />
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {preview && (
        <Modal title="Liste des membres à inviter" onClose={() => setPreview(null)}>
          <p className="text-sm text-muted-foreground mb-3">
            Vérifie la liste. Décoche un membre pour l'écarter (doublon, fiche de test, membre décédé…).
            Une invitation déjà créée n'est jamais recréée.
          </p>
          <ul className="divide-y divide-border border border-border rounded-xl mb-4">
            {preview.map((m) => (
              <li key={m.member_id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <input type="checkbox" aria-label={`Inviter ${m.nom}`} disabled={m.already_invited}
                  checked={m.already_invited || !excluded.has(m.member_id)}
                  onChange={() => setExcluded((s) => {
                    const n = new Set(s);
                    if (n.has(m.member_id)) n.delete(m.member_id); else n.add(m.member_id);
                    return n;
                  })} />
                <span className="flex-1 text-foreground">{m.nom} <span className="text-muted-foreground">· {m.first_name}</span></span>
                {!m.has_email && <span className="text-[11px] text-amber-600">sans e-mail</span>}
                {!m.has_phone && <span className="text-[11px] text-amber-600">sans téléphone</span>}
                {m.already_invited && <span className="text-[11px] text-muted-foreground">déjà invité</span>}
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setPreview(null)}>Annuler</Btn>
            <Btn tone="primary" icon={Check} disabled={busy}
              onClick={async () => {
                const out = await run(
                  () => callRpc("survey_admin_generate_invitations", { p_survey_id: survey.id, p_exclude_member_ids: [...excluded] }),
                  (o) => `${o.created} invitation(s) créée(s), ${o.total} au total`,
                );
                if (out) setPreview(null);
              }}>
              Créer les invitations ({preview.filter((m) => !m.already_invited && !excluded.has(m.member_id)).length})
            </Btn>
          </div>
        </Modal>
      )}

      {wa && (
        <Modal title={`WhatsApp · ${wa.row.nom}`} onClose={() => setWa(null)}>
          <div className="space-y-3 text-sm">
            <div className="flex gap-2">
              {[["invite", "Invitation"], ["reminder", "Relance"]].map(([k, label]) => (
                <button key={k} type="button" onClick={() => setWa({ ...wa, kind: k })}
                  className={`px-3 h-8 rounded-lg border text-sm ${wa.kind === k ? "border-primary bg-primary/10 text-foreground font-medium" : "border-border text-muted-foreground"}`}>
                  {label}
                </button>
              ))}
            </div>
            <p className="rounded-lg bg-muted/50 border border-border px-3 py-2 text-foreground whitespace-pre-line break-words">{waText}</p>
            <p className="text-xs text-muted-foreground">
              Numéro : {phones[wa.row.member_id] || "aucun numéro enregistré"}.
              WhatsApp s'ouvre avec ce message prêt : il reste à appuyer sur « Envoyer » dans WhatsApp.
            </p>
            {!isOpen && (
              <p className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-foreground">
                Envoi possible à partir de l'ouverture ({fmtDateTime(survey.opens_at)}). Tu peux déjà relire le message.
              </p>
            )}
            {wa.row.responded && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Ce membre a déjà répondu.</p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Btn icon={Copy} disabled={!isOpen} onClick={async () => {
                try { await navigator.clipboard.writeText(waText); toast.success("Message copié"); }
                catch { toast.error("Copie impossible"); }
              }}>Copier le message</Btn>
              <Btn tone="primary" icon={MessageCircle} disabled={!waNumber || !isOpen}
                title={!waNumber ? "Aucun numéro valide : utilise « Copier le message »" : undefined}
                onClick={() => window.open(`https://wa.me/${waNumber}?text=${encodeURIComponent(waText)}`, "_blank", "noopener,noreferrer")}>
                Ouvrir WhatsApp
              </Btn>
              <Btn icon={Check} disabled={!isOpen || busy}
                title="À cliquer une fois le message envoyé dans WhatsApp"
                onClick={async () => {
                  const out = await run(
                    () => callRpc("survey_admin_mark_sent", { p_invitation_id: wa.row.invitation_id, p_kind: wa.kind }),
                    (o) => (o.already ? "Déjà marqué comme invité" : wa.kind === "reminder" ? "Relance WhatsApp notée" : "Invitation WhatsApp notée"),
                  );
                  if (out) setWa(null);
                }}>
                Marquer comme envoyé
              </Btn>
            </div>
            <p className="text-[11px] text-muted-foreground text-right">
              Après l'envoi dans WhatsApp, clique « Marquer comme envoyé » pour tenir le suivi à jour.
            </p>
          </div>
        </Modal>
      )}

      {testOpen && (
        <Modal title="Envoyer un e-mail de test" onClose={() => setTestOpen(false)}>
          <div className="space-y-3 text-sm">
            <p className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-300 px-3 py-2 text-foreground">
              Destinataire unique : <strong>{session?.email}</strong> (l'adresse de ton compte admin, imposée par le serveur).
            </p>
            <label className="block">
              <span className="text-xs text-muted-foreground">Prénom et lien repris de l'invitation de</span>
              <select className={inp} value={testInvitation} onChange={(e) => setTestInvitation(e.target.value)}>
                {rows.filter((r) => !r.revoked).map((r) => <option key={r.invitation_id} value={r.invitation_id}>{r.nom}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-muted-foreground">Modèle</span>
              <select className={inp} value={testKind} onChange={(e) => setTestKind(e.target.value)}>
                <option value="invite">Invitation</option>
                <option value="reminder">Relance</option>
              </select>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Btn onClick={() => setTestOpen(false)}>Annuler</Btn>
              <Btn tone="primary" icon={Send} disabled={busy || !testInvitation}
                onClick={async () => {
                  const out = await run(
                    () => callSend({ mode: "test", survey_id: survey.id, invitation_id: testInvitation, kind: testKind }),
                    (o) => `E-mail de test envoyé à ${o.to}`,
                  );
                  if (out) setTestOpen(false);
                }}>
                Envoyer le test
              </Btn>
            </div>
          </div>
        </Modal>
      )}

      <ConfirmDialog open={!!confirm} title={confirm?.title} message={confirm?.message}
        confirmLabel={confirm?.label} onConfirm={() => confirm?.action()} onCancel={() => setConfirm(null)} />
    </div>
  );
}

function AvailabilityTab({ survey, rows }) {
  const answered = rows.filter((r) => r.responded);
  const by = (v) => answered.filter((r) => r.q1 === v);
  const total = answered.length;
  const feb = by("feb_27").length + by("both").length;
  const mar = by("mar_06").length + by("both").length;

  function exportCsv() {
    downloadCsv(`disponibilites-${survey.slug}.csv`, [
      ["Nom", "A répondu", "Disponibilité"],
      ...rows.map((r) => [r.nom, r.responded ? "Oui" : "Non", r.responded ? labelOf(Q1_OPTIONS, r.q1) : ""]),
    ]);
  }

  return (
    <div>
      <div className="flex justify-end mb-3">
        <Btn icon={Download} onClick={exportCsv} disabled={rows.length === 0}>CSV disponibilités (avec noms)</Btn>
      </div>
      {total === 0 ? (
        <EmptyState icon={Users} title="Aucune réponse pour l'instant" />
      ) : (
        <>
          <div className="bg-background border border-border rounded-xl p-4 mb-4">
            <Bar label="Disponibles le samedi 27 février (27 février + les deux)" count={feb} total={total} />
            <Bar label="Disponibles le samedi 6 mars (6 mars + les deux)" count={mar} total={total} />
            <Bar label="Aucune des deux" count={by("none").length} total={total} />
            <p className="text-[11px] text-muted-foreground mt-2">Une disponibilité déclarée n'est pas une présence garantie.</p>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            {Q1_OPTIONS.map((o) => (
              <div key={o.value} className="bg-background border border-border rounded-xl p-4">
                <p className="text-sm font-semibold text-foreground mb-2">{o.label} ({by(o.value).length})</p>
                <ul className="text-sm text-muted-foreground space-y-0.5">
                  {by(o.value).map((r) => <li key={r.invitation_id}>{r.nom}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ContactsTab({ surveyId }) {
  const [list, setList] = useState(null);
  useEffect(() => {
    callRpc("survey_admin_contacts", { p_survey_id: surveyId }).then(setList).catch((e) => toast.error(e.message));
  }, [surveyId]);
  if (!list) return <SectionLoader />;
  if (list.length === 0) return <EmptyState icon={Users} title="Personne à recontacter pour l'instant" hint="Seules les personnes ayant coché la case de recontact apparaissent ici." />;
  return (
    <div className="overflow-x-auto border border-border rounded-xl">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr><th className="px-3 py-2">Nom</th><th className="px-3 py-2">Contribution proposée</th></tr>
        </thead>
        <tbody>
          {list.map((c) => (
            <tr key={c.nom} className="border-t border-border">
              <td className="px-3 py-2 text-foreground">{c.nom}</td>
              <td className="px-3 py-2 text-muted-foreground">{q3Labels(c.q3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OpinionsTab({ survey }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    callRpc("survey_admin_opinions", { p_survey_id: survey.id }).then(setData).catch((e) => toast.error(e.message));
  }, [survey.id]);

  async function exportCsv() {
    try {
      const out = await callRpc("survey_admin_opinions_export", { p_survey_id: survey.id });
      if (out.hidden) { toast.error(`Export disponible à partir de ${MIN_ANONYMOUS} réponses.`); return; }
      const n = Math.max(out.q2.length, out.q3.length, out.q4.length);
      const lines = [
        ["Les colonnes sont indépendantes : une ligne ne correspond pas à une personne."],
        ["Q2 – Avenir de MBP", "Q3 – Contribution (combinaison choisie)", "Q4 – Sujet proposé"],
      ];
      for (let i = 0; i < n; i++) {
        lines.push([
          out.q2[i] ? labelOf(Q2_OPTIONS, out.q2[i]) : "",
          out.q3[i] ? q3Labels(out.q3[i]) : "",
          out.q4[i] ?? "",
        ]);
      }
      downloadCsv(`avis-sans-noms-${survey.slug}.csv`, lines);
    } catch (e) {
      toast.error(e.message);
    }
  }

  if (!data) return <SectionLoader />;
  if (data.hidden) {
    return (
      <EmptyState icon={Lock} title="Résultats masqués"
        hint={`Ils s'afficheront à partir de ${data.min} réponses (actuellement ${data.responded}), pour protéger la confidentialité.`} />
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Btn icon={Download} onClick={exportCsv}>CSV avis (sans noms)</Btn></div>
      <div className="bg-background border border-border rounded-xl p-4">
        <p className="text-sm font-semibold text-foreground mb-3">Q2. Avenir de MBP</p>
        {Q2_OPTIONS.map((o) => <Bar key={o.value} label={o.label} count={data.q2[o.value] || 0} total={data.responded} />)}
      </div>
      <div className="bg-background border border-border rounded-xl p-4">
        <p className="text-sm font-semibold text-foreground mb-3">Q3. Contributions (plusieurs choix possibles)</p>
        {Q3_OPTIONS.map((o) => <Bar key={o.value} label={o.label} count={data.q3[o.value] || 0} total={data.responded} />)}
      </div>
      <div className="bg-background border border-border rounded-xl p-4">
        <p className="text-sm font-semibold text-foreground mb-3">Q4. Sujets proposés ({data.q4.length}, ordre aléatoire)</p>
        {data.q4.length === 0
          ? <p className="text-sm text-muted-foreground">Aucun sujet proposé.</p>
          : <ul className="space-y-2">{data.q4.map((t, i) => <li key={i} className="text-sm text-foreground border-l-2 border-border pl-3 whitespace-pre-line">{t}</li>)}</ul>}
      </div>
    </div>
  );
}

const SETTING_FIELDS = [
  { key: "dues_year", label: "Année de cotisation retenue", required: true },
  { key: "paid_members_count", label: "Membres à jour de cotisation (vide = inconnu)" },
  { key: "active_members_count", label: "Membres actifs (vide = inconnu)" },
  { key: "low_response_rate", label: "Taux de réponse faible (%)", required: true },
  { key: "solid_response_rate", label: "Taux de réponse solide (%)", required: true },
  { key: "date_gap_min", label: "Écart minimal entre dates (personnes)", required: true },
  { key: "trend_gap_min", label: "Écart minimal de tendance (points)", required: true },
  { key: "board_volunteers_min", label: "Volontaires bureau minimum", required: true },
];

function SettingsTab({ survey, isAdmin, onChanged }) {
  const initial = useMemo(() => Object.fromEntries(
    SETTING_FIELDS.map((f) => [f.key, survey[f.key] === null || survey[f.key] === undefined ? "" : String(survey[f.key])]),
  ), [survey]);
  const [values, setValues] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setValues(initial), [initial]);

  async function save() {
    const payload = {};
    for (const f of SETTING_FIELDS) {
      const raw = values[f.key].trim();
      if (raw === initial[f.key]) continue;
      if (raw === "" && f.required) { toast.error(`« ${f.label} » est obligatoire.`); return; }
      const num = raw === "" ? null : Number(raw.replace(",", "."));
      if (num !== null && !Number.isFinite(num)) { toast.error(`« ${f.label} » doit être un nombre.`); return; }
      payload[f.key] = num;
    }
    if (Object.keys(payload).length === 0) { toast.info("Aucune modification."); return; }
    setSaving(true);
    try {
      await callRpc("survey_admin_update_settings", { p_survey_id: survey.id, p_settings: payload });
      toast.success("Réglages enregistrés (modification journalisée)");
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-xl">
      <p className="text-sm text-muted-foreground mb-4">
        Ces valeurs serviront au rapport d'analyse. Chaque modification est journalisée et
        signalée dans le rapport si elle intervient après la première réponse.
      </p>
      <div className="space-y-3">
        {SETTING_FIELDS.map((f) => (
          <label key={f.key} className="flex items-center justify-between gap-4 text-sm">
            <span className="text-foreground">{f.label}</span>
            <input className={`${inp} w-28 text-right`} inputMode="decimal" disabled={!isAdmin}
              value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
          </label>
        ))}
      </div>
      {isAdmin && <div className="mt-4"><Btn tone="primary" icon={Check} onClick={save} disabled={saving}>Enregistrer</Btn></div>}
    </div>
  );
}

const AUDIT_LABELS = {
  generate: "Création des invitations",
  copy_link: "Copie du lien",
  copy_whatsapp: "Copie du message WhatsApp",
  revoke: "Révocation",
  regenerate: "Régénération",
  send_test: "E-mail de test",
  send_invite: "Invitation envoyée",
  send_reminder: "Relance envoyée",
};

function AuditTab({ surveyId }) {
  const [list, setList] = useState(null);
  useEffect(() => {
    callRpc("survey_admin_audit", { p_survey_id: surveyId }).then(setList).catch((e) => toast.error(e.message));
  }, [surveyId]);
  if (!list) return <SectionLoader />;
  if (list.length === 0) return <EmptyState icon={History} title="Aucune action journalisée" />;
  return (
    <div className="overflow-x-auto border border-border rounded-xl">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr><th className="px-3 py-2">Date (UTC)</th><th className="px-3 py-2">Action</th><th className="px-3 py-2">Membre</th><th className="px-3 py-2">Par</th></tr>
        </thead>
        <tbody>
          {list.map((a, i) => (
            <tr key={i} className="border-t border-border">
              <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{fmtDateTime(a.created_at)}</td>
              <td className="px-3 py-2 text-foreground">{AUDIT_LABELS[a.action] || a.action}{a.detail ? ` · ${a.detail}` : ""}</td>
              <td className="px-3 py-2 text-muted-foreground">{a.nom || "—"}</td>
              <td className="px-3 py-2 text-muted-foreground">{a.actor_email || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Section ─────────────────────────────────────────────────────────────────

export default function SurveyAgeSection() {
  const { session } = useLocalAuth();
  const isAdmin = session?.role === "admin";
  const [surveys, setSurveys] = useState(null);
  const [surveyId, setSurveyId] = useState("");
  const [rows, setRows] = useState([]);
  const [tab, setTab] = useState("suivi");
  const [rev, setRev] = useState(0);
  const [phones, setPhones] = useState({});

  const refresh = useCallback(() => setRev((v) => v + 1), []);

  useEffect(() => {
    callRpc("survey_admin_surveys")
      .then((list) => {
        setSurveys(list);
        setSurveyId((cur) => cur || list.find((s) => !s.is_test)?.id || list[0]?.id || "");
      })
      .catch((e) => { toast.error(e.message); setSurveys([]); });
  }, [rev]);

  // Numéros de téléphone pour WhatsApp : lus seulement par un admin
  useEffect(() => {
    if (!isAdmin) return;
    supabase.from("members").select("id, telephone").then(({ data }) => {
      setPhones(Object.fromEntries((data || []).map((m) => [m.id, m.telephone])));
    });
  }, [isAdmin]);

  useEffect(() => {
    if (!surveyId) return;
    callRpc("survey_admin_overview", { p_survey_id: surveyId }).then(setRows).catch((e) => toast.error(e.message));
  }, [surveyId, rev]);

  if (!surveys) return <SectionLoader />;
  const survey = surveys.find((s) => s.id === surveyId);
  if (!survey) return <EmptyState icon={ClipboardList} title="Aucune consultation" />;

  const invited = rows.length;
  const responded = rows.filter((r) => r.responded).length;

  const tabs = [
    { key: "suivi", label: "Suivi", icon: Users },
    { key: "dispos", label: "Disponibilités", icon: Check },
    { key: "contacts", label: "À recontacter", icon: MessageCircle },
    { key: "avis", label: "Avis (sans noms)", icon: Lock },
    { key: "reglages", label: "Réglages", icon: Settings },
    ...(isAdmin ? [{ key: "journal", label: "Journal", icon: History }] : []),
  ];

  return (
    <div>
      <SectionHeader title="Consultation AGE 2027"
        subtitle={`Ouverture ${fmtDateTime(survey.opens_at)} · clôture ${fmtDateTime(survey.closes_at)} (heure de Lomé)`}>
        {surveys.length > 1 && (
          <select className={`${inp} w-auto`} value={surveyId} aria-label="Consultation"
            onChange={(e) => { setSurveyId(e.target.value); setTab("suivi"); }}>
            {surveys.map((s) => <option key={s.id} value={s.id}>{s.is_test ? "[TEST] " : ""}{s.title}</option>)}
          </select>
        )}
        <Btn icon={RefreshCw} onClick={refresh}>Actualiser</Btn>
      </SectionHeader>

      {survey.is_test && (
        <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-foreground">
          Sondage de test : exclu de tous les résultats, aucun envoi réel possible.
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat label="Invités" value={invited} />
        <Stat label="Réponses reçues" value={responded} />
        <Stat label="Taux de réponse" value={`${pct(responded, invited)} %`} hint={`${responded} sur ${invited}`} />
        <Stat label="Sans réponse" value={invited - responded} />
      </div>

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-border mb-4">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} type="button" onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 -mb-px ${tab === t.key ? "border-primary text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="w-4 h-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "suivi" && <TrackingTab survey={survey} rows={rows} isAdmin={isAdmin} onChanged={refresh} session={session} phones={phones} />}
      {tab === "dispos" && <AvailabilityTab survey={survey} rows={rows} />}
      {tab === "contacts" && <ContactsTab key={`${surveyId}-${rev}`} surveyId={surveyId} />}
      {tab === "avis" && <OpinionsTab key={`${surveyId}-${rev}`} survey={survey} />}
      {tab === "reglages" && <SettingsTab survey={survey} isAdmin={isAdmin} onChanged={refresh} />}
      {tab === "journal" && isAdmin && <AuditTab key={`${surveyId}-${rev}`} surveyId={surveyId} />}
    </div>
  );
}
