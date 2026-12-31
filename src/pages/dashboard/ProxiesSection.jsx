// Section dashboard « Procurations ».
// Toutes les données passent par des RPC SECURITY DEFINER qui vérifient le
// rôle CÔTÉ SERVEUR :
//   • admin + bureau : suivi, liste « qui donne procuration à qui »,
//     impression, pointage du jour J ;
//   • admin seul : liens (copie, WhatsApp, e-mail), révocation, régénération,
//     saisie papier, annulation, liste des membres à jour, paramètres, journal.
// Les boutons masqués ici ne sont qu'un confort : la sécurité est dans la base.
// Un token n'est demandé au serveur qu'au moment d'une copie (journalisée).
// Aucun quorum ni majorité n'est calculé : le Bureau décide comment compter.

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Ban, Check, ClipboardCheck, Copy, FileText, History, Mail, MessageCircle, Printer,
  RefreshCw, Scale, Send, Settings, TestTube, UserCheck, Users, X,
} from "lucide-react";
import { supabase } from "../../lib/supabase";
import { useLocalAuth } from "../../lib/LocalAuth";
import ConfirmDialog from "../../components/ConfirmDialog";
import { EmptyState, SectionHeader, SectionLoader, inp } from "./shared.jsx";
import { openDoc } from "../../lib/documentGenerators";
import {
  ATTENDANCE_LABELS, PROXY_STATE_LABELS, PROXY_STATUS_LABELS, USAGE_LABELS,
  assemblyLong, buildHolderWhatsAppText, buildInvitationText, buildProxyUrl, buildWhatsAppUrl,
  formatDateTime, formatLongDate, formatTime, fromLomeInput, proxyErrorMessage, toLomeInput,
  toWhatsAppNumber,
} from "../../lib/proxy";

const SERVER_ERRORS = {
  forbidden: "Action réservée aux administrateurs.",
  not_found: "Élément introuvable.",
  revoked: "Ce lien est révoqué : régénère-le d'abord.",
  invalid_settings: "Paramètres invalides.",
  is_test_locked: "Le mode test ne peut pas être changé après la création.",
  already_validated: "La liste est déjà validée.",
  empty_list: "Coche au moins un membre à jour avant de valider.",
  reason_required: "Indique un motif (3 caractères minimum).",
  eligibility_not_validated: "Valide d'abord la liste des membres à jour.",
  not_listed: "Ce membre ne figure pas dans la liste de l'assemblée.",
  invalid_status: "Statut invalide.",
  proxy_opens_at: "L'ouverture doit précéder le début de l'assemblée.",
  "check constraint": "Valeur refusée par la base (vérifie les dates et les nombres).",
};

const CHANNEL_LABELS = { email: "e-mail", whatsapp: "WhatsApp" };

const SOURCE_LABELS = { online: "En ligne", paper: "Papier" };

const AUDIT_LABELS = {
  settings_create: "Paramètres créés",
  settings_update: "Paramètre modifié",
  eligibility_init: "Liste des membres à jour enregistrée",
  eligibility_validate: "Liste des membres à jour validée",
  eligibility_set: "Correction d'éligibilité",
  invite_generate: "Liens générés",
  link_copy: "Copie du lien",
  link_whatsapp: "Ouverture WhatsApp",
  link_email: "Lien obtenu pour e-mail",
  link_mark_sent: "Envoi noté",
  link_revoke: "Lien révoqué",
  link_regenerate: "Lien régénéré",
  link_request: "« Recevoir mon lien »",
  proxy_create: "Procuration donnée",
  proxy_replace: "Mandataire changé",
  proxy_cancel: "Procuration annulée par le mandant",
  proxy_decline: "Procuration refusée par le mandataire",
  proxy_paper: "Procuration papier saisie",
  proxy_admin_cancel: "Procuration annulée par un admin",
  attendance_set: "Pointage",
  send_test: "E-mail de test",
};

const TEST_KINDS = [
  { value: "invite", label: "Invitation (avec un vrai lien, envoyé à toi seul)" },
  { value: "grantor_created", label: "Confirmation au mandant" },
  { value: "grantor_replaced", label: "Changement de mandataire" },
  { value: "grantor_cancelled", label: "Annulation" },
  { value: "grantor_declined", label: "Refus par le mandataire (au mandant)" },
  { value: "holder_received", label: "Information au mandataire" },
  { value: "holder_withdrawn", label: "Procuration retirée (au mandataire)" },
  { value: "holder_declined", label: "Refus enregistré (au mandataire)" },
];

// Appel RPC avec message d'erreur lisible
async function callRpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const key = Object.keys(SERVER_ERRORS).find((k) => String(error.message).includes(k));
    throw new Error(key ? SERVER_ERRORS[key] : `Erreur serveur : ${error.message}`);
  }
  return data;
}

// Appel de l'Edge Function avec le message d'erreur renvoyé par le serveur
async function callMail(body) {
  const { data, error } = await supabase.functions.invoke("proxy-mail", { body });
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

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

// ── Documents imprimables (A4) ─────────────────────────────────────────────

function printShell(title, subtitle, body) {
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  @page { size: A4; margin: 20mm 15mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0a1f12; font-size: 11pt; margin: 0; }
  h1 { font-size: 16pt; margin: 0 0 4px; }
  h2 { font-size: 12.5pt; margin: 18px 0 6px; border-bottom: 2px solid #2a6040; padding-bottom: 3px; }
  p.sub { margin: 0 0 12px; color: #444; font-size: 10pt; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  th, td { border: 1px solid #999; padding: 4px 6px; text-align: left; vertical-align: top; font-size: 10pt; }
  th { background: #eef3ef; }
  .note { font-size: 9pt; color: #444; margin-top: 14px; }
  .sign { margin-top: 28px; display: flex; gap: 40px; }
  .sign div { flex: 1; border-top: 1px solid #999; padding-top: 4px; font-size: 9.5pt; }
</style></head><body>
<h1>${esc(title)}</h1><p class="sub">${esc(subtitle)}</p>${body}
<p class="note">Document généré le ${esc(formatDateTime(new Date().toISOString()))} (heure de Lomé).</p>
</body></html>`;
}

function assemblySubtitle(assembly) {
  return `${assemblyLong(assembly.type)} du ${formatLongDate(assembly.starts_at)} à ${formatTime(assembly.starts_at)}` +
    ` · date limite des procurations : ${formatDateTime(assembly.deadline)}`;
}

function buildReportHtml(assembly, report) {
  const rows = report.active.map((p) => `<tr><td>${esc(p.grantor_name)}</td><td>${esc(p.holder_name)}</td>
    <td>${esc(p.reference)}</td><td>${esc(formatDateTime(p.signed_at))}</td><td>${esc(SOURCE_LABELS[p.source])}</td></tr>`).join("");
  const holders = report.holders.map((h) => `<tr><td>${esc(h.holder_name)}</td><td>${h.count} / ${report.max_per_holder}</td>
    <td>${esc(h.grantors.join(", "))}</td></tr>`).join("");
  return printShell(
    `Procurations — ${assembly.title}`,
    assemblySubtitle(assembly),
    `<h2>Qui donne procuration à qui (${report.active.length})</h2>
     ${report.active.length ? `<table><thead><tr><th>Mandant</th><th>Mandataire</th><th>Référence</th><th>Date</th><th>Source</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>Aucune procuration active.</p>"}
     <h2>Mandataires</h2>
     ${report.holders.length ? `<table><thead><tr><th>Mandataire</th><th>Procurations</th><th>Mandants</th></tr></thead><tbody>${holders}</tbody></table>` : "<p>—</p>"}
     <div class="sign"><div>Le Secrétariat</div><div>Le Président</div></div>`,
  );
}

function buildAttendanceHtml(assembly, data) {
  const present = data.members.filter((m) => m.attendance === "onsite" || m.attendance === "online");
  const represented = data.proxies.filter((p) => p.usage === "usable");
  const flagged = data.proxies.filter((p) => p.usage !== "usable");
  return printShell(
    `Jour J — ${assembly.title}`,
    assemblySubtitle(assembly),
    `<h2>Présents (${present.length})</h2>
     ${present.length ? `<table><thead><tr><th>Membre</th><th>Présence</th></tr></thead><tbody>${present.map((m) =>
       `<tr><td>${esc(m.name)}</td><td>${esc(ATTENDANCE_LABELS[m.attendance])}</td></tr>`).join("")}</tbody></table>` : "<p>—</p>"}
     <h2>Représentés (${represented.length})</h2>
     ${represented.length ? `<table><thead><tr><th>Mandant (représenté)</th><th>Mandataire (présent)</th><th>Référence</th></tr></thead><tbody>${represented.map((p) =>
       `<tr><td>${esc(p.grantor_name)}</td><td>${esc(p.holder_name)}</td><td>${esc(p.reference)}</td></tr>`).join("")}</tbody></table>` : "<p>—</p>"}
     <h2>Procurations à signaler (${flagged.length})</h2>
     ${flagged.length ? `<table><thead><tr><th>Mandant</th><th>Mandataire</th><th>Référence</th><th>Situation</th></tr></thead><tbody>${flagged.map((p) =>
       `<tr><td>${esc(p.grantor_name)}</td><td>${esc(p.holder_name)}</td><td>${esc(p.reference)}</td><td>${esc(USAGE_LABELS[p.usage])}</td></tr>`).join("")}</tbody></table>` : "<p>—</p>"}
     <p class="note">Ce document ne calcule ni quorum ni majorité : le Bureau décide comment compter les représentés.</p>`,
  );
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

function Btn({ children, onClick, disabled, tone = "default", title, icon: Icon, type = "button" }) {
  const tones = {
    default: "border border-border bg-background hover:bg-muted text-foreground",
    primary: "bg-primary text-primary-foreground hover:opacity-90",
    danger: "border border-red-300 text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30",
  };
  return (
    <button type={type} onClick={onClick} disabled={disabled} title={title}
      className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${tones[tone]}`}>
      {Icon && <Icon className="w-4 h-4" />}
      {children}
    </button>
  );
}

function IconBtn({ icon: Icon, label, onClick, tone = "default", disabled }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} disabled={disabled}
      className={`p-1.5 rounded-md hover:bg-muted disabled:opacity-40 ${tone === "danger" ? "text-red-600" : "text-muted-foreground hover:text-foreground"}`}>
      <Icon className="w-4 h-4" />
    </button>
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

function Banner({ tone = "info", children }) {
  const cls = tone === "warning"
    ? "border-amber-300 bg-amber-50 dark:bg-amber-950/30"
    : tone === "error"
      ? "border-red-300 bg-red-50 dark:bg-red-950/30"
      : "border-border bg-muted/40";
  return <p className={`mb-4 rounded-lg border px-3 py-2 text-sm text-foreground ${cls}`}>{children}</p>;
}

function LabeledField({ label, hint, children }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-muted-foreground mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground mt-1">{hint}</span>}
    </label>
  );
}

// ── Onglet Suivi ────────────────────────────────────────────────────────────

function TrackingTab({ assembly, rows, isAdmin, onChanged, session, phones }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [preview, setPreview] = useState(false);
  const [excluded, setExcluded] = useState(new Set());
  const [testOpen, setTestOpen] = useState(false);
  const [testKind, setTestKind] = useState("invite");
  const [testInvitation, setTestInvitation] = useState("");
  const [wa, setWa] = useState(null); // { row, text }

  const isOpen = assembly.state === "open";
  const withLink = rows.filter((r) => r.invitation && !r.invitation.revoked);
  const withoutLink = rows.filter((r) => !r.invitation);
  const max = assembly.proxy_max_per_holder;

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

  async function getLink(row, purpose) {
    const { token, first_name: firstName } = await callRpc("proxy_admin_get_link", {
      p_invitation_id: row.invitation.id, p_purpose: purpose,
    });
    return { firstName, url: buildProxyUrl(token) };
  }

  function invitationText(firstName, url) {
    return buildInvitationText({
      firstName, type: assembly.type, startsAt: assembly.starts_at, deadline: assembly.deadline, url,
    });
  }

  async function copyLink(row) {
    try {
      const { url } = await getLink(row, "copy");
      await navigator.clipboard.writeText(url);
      toast.success("Lien copié");
    } catch (e) {
      toast.error(e.message || "Copie impossible");
    }
  }

  async function openWhatsApp(row) {
    try {
      const { firstName, url } = await getLink(row, "whatsapp");
      setWa({ row, text: invitationText(firstName, url) });
    } catch (e) {
      toast.error(e.message);
    }
  }

  async function sendEmail(row) {
    await run(() => callMail({ mode: "invite", assembly_id: assembly.id, invitation_ids: [row.invitation.id] }),
      (out) => out.sent ? `E-mail envoyé à ${row.name}` : `Échec : ${out.failures?.[0]?.message || "inconnu"}`);
  }

  async function generate() {
    await run(() => callRpc("proxy_admin_generate_invitations", {
      p_assembly_id: assembly.id, p_exclude_member_ids: [...excluded],
    }), (out) => `${out.created} lien(s) créé(s)`);
    setPreview(false);
  }

  async function sendTest() {
    await run(() => callMail({
      mode: "test", assembly_id: assembly.id, kind: testKind,
      invitation_id: testKind === "invite" ? testInvitation : undefined,
    }), (out) => `E-mail de test envoyé à ${out.to}`);
    setTestOpen(false);
  }

  const waUrl = wa ? buildWhatsAppUrl(phones[wa.row.member_id], wa.text) : null;

  return (
    <div>
      {isAdmin && (
        <div className="flex flex-wrap gap-2 mb-4">
          <Btn icon={Users} onClick={() => { setExcluded(new Set()); setPreview(true); }}
            disabled={busy || !assembly.eligibility_validated_at || withoutLink.length === 0}
            title={!assembly.eligibility_validated_at ? "Valide d'abord la liste des membres à jour" : undefined}>
            Générer les liens ({withoutLink.length})
          </Btn>
          <Btn icon={TestTube} onClick={() => {
              setTestInvitation(withLink[0]?.invitation.id || "");
              // Sans lien généré, le modèle « Invitation » est impossible : on part sur la confirmation
              setTestKind(withLink.length > 0 ? "invite" : "grantor_created");
              setTestOpen(true);
            }}
            disabled={busy}>
            E-mail de test
          </Btn>
        </div>
      )}

      {!isOpen && isAdmin && (
        <Banner tone="warning">
          Période {PROXY_STATE_LABELS[assembly.state]?.toLowerCase() || "non ouverte"} : les envois aux membres
          (e-mail, WhatsApp) sont désactivés. L'e-mail de test reste possible.
        </Banner>
      )}

      {rows.length === 0 ? (
        <EmptyState icon={Users} title="Aucun membre dans la liste"
          hint="Commence par l'onglet « Membres à jour »." />
      ) : (
        <div className="overflow-x-auto border border-border rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Membre</th>
                <th className="px-3 py-2">À jour</th>
                <th className="px-3 py-2">Lien</th>
                <th className="px-3 py-2">Procuration donnée</th>
                <th className="px-3 py-2">Reçues</th>
                {isAdmin && <th className="px-3 py-2 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.member_id} className="border-t border-border align-top">
                  <td className="px-3 py-2 text-foreground">
                    {r.name}
                    {r.eligibility_alert && (
                      <span className="block text-[11px] font-medium text-red-600">
                        ⚠ N'est plus à jour : procurations à vérifier
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">{r.eligible ? "Oui" : <span className="text-muted-foreground">Non</span>}</td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {!r.invitation ? "—"
                      : r.invitation.revoked ? <span className="text-red-600">Révoqué</span>
                        : r.invitation.sent_at
                          ? `Envoyé (${CHANNEL_LABELS[r.invitation.sent_channel] || "?"}) ${formatDateTime(r.invitation.last_sent_at)}`
                          : "Créé, pas envoyé"}
                  </td>
                  <td className="px-3 py-2 text-foreground">
                    {r.given ? (
                      <>
                        → {r.given.holder_name}
                        <span className="block text-[11px] text-muted-foreground">
                          {r.given.reference} · {SOURCE_LABELS[r.given.source]}
                        </span>
                      </>
                    ) : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="px-3 py-2 text-foreground whitespace-nowrap">{r.held} / {max}</td>
                  {isAdmin && (
                    <td className="px-3 py-2">
                      {r.invitation && (
                        <div className="flex justify-end gap-0.5">
                          <IconBtn icon={Copy} label={`Copier le lien de ${r.name}`} onClick={() => copyLink(r)}
                            disabled={r.invitation.revoked} />
                          <IconBtn icon={MessageCircle} label={`WhatsApp à ${r.name}`} onClick={() => openWhatsApp(r)}
                            disabled={r.invitation.revoked || !isOpen} />
                          <IconBtn icon={Mail} label={`E-mail à ${r.name}`}
                            onClick={() => setConfirm({ kind: "email", row: r })}
                            disabled={r.invitation.revoked || !isOpen || busy} />
                          {r.invitation.revoked ? (
                            <IconBtn icon={RefreshCw} label={`Régénérer le lien de ${r.name}`}
                              onClick={() => setConfirm({ kind: "regenerate", row: r })} />
                          ) : (
                            <IconBtn icon={Ban} tone="danger" label={`Révoquer le lien de ${r.name}`}
                              onClick={() => setConfirm({ kind: "revoke", row: r })} />
                          )}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.kind === "revoke" ? "Révoquer ce lien ?"
          : confirm?.kind === "regenerate" ? "Régénérer ce lien ?" : "Envoyer le lien par e-mail ?"}
        message={confirm?.kind === "revoke"
          ? `Le lien de ${confirm.row.name} cessera de fonctionner. Sa procuration éventuelle reste enregistrée.`
          : confirm?.kind === "regenerate"
            ? `Un nouveau lien sera créé pour ${confirm?.row.name}. L'ancien ne fonctionnera plus.`
            : `Un e-mail contenant le lien personnel sera envoyé à ${confirm?.row.name}.`}
        confirmLabel={confirm?.kind === "revoke" ? "Révoquer" : confirm?.kind === "regenerate" ? "Régénérer" : "Envoyer"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const { kind, row } = confirm;
          if (kind === "email") sendEmail(row);
          else if (kind === "revoke") run(() => callRpc("proxy_admin_revoke", { p_invitation_id: row.invitation.id }), "Lien révoqué");
          else run(() => callRpc("proxy_admin_regenerate", { p_invitation_id: row.invitation.id }), "Nouveau lien créé");
        }}
      />

      {preview && (
        <Modal title="Générer les liens personnels" onClose={() => setPreview(false)}>
          <p className="text-sm text-muted-foreground mb-3">
            Un lien sera créé pour chaque membre coché ({withoutLink.length - excluded.size}). Les membres non à jour
            reçoivent aussi un lien : en l'ouvrant, ils lisent « Ta situation doit être vérifiée, contacte le Bureau ».
            Rien n'est envoyé à cette étape.
          </p>
          <ul className="max-h-[45vh] overflow-y-auto border border-border rounded-lg divide-y divide-border mb-4">
            {withoutLink.map((r) => (
              <li key={r.member_id} className="px-3 py-2 flex items-center gap-2 text-sm">
                <input type="checkbox" id={`gen-${r.member_id}`} checked={!excluded.has(r.member_id)}
                  onChange={() => setExcluded((prev) => {
                    const next = new Set(prev);
                    if (next.has(r.member_id)) next.delete(r.member_id); else next.add(r.member_id);
                    return next;
                  })} />
                <label htmlFor={`gen-${r.member_id}`} className="flex-1 text-foreground">{r.name}</label>
                <span className="text-xs text-muted-foreground">{r.eligible ? "à jour" : "non à jour"}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setPreview(false)}>Annuler</Btn>
            <Btn tone="primary" icon={Check} onClick={generate} disabled={busy}>Créer les liens</Btn>
          </div>
        </Modal>
      )}

      {testOpen && (
        <Modal title="E-mail de test" onClose={() => setTestOpen(false)}>
          <p className="text-sm text-muted-foreground mb-3">
            Un seul e-mail, envoyé uniquement à l'adresse de ton compte :{" "}
            <strong className="text-foreground">{session?.email || "?"}</strong>. Aucun membre ne le reçoit.
          </p>
          <div className="grid gap-3 mb-4">
            <LabeledField label="Modèle">
              <select className={inp} value={testKind} onChange={(e) => setTestKind(e.target.value)}>
                {TEST_KINDS.map((k) => (
                  <option key={k.value} value={k.value} disabled={k.value === "invite" && withLink.length === 0}>
                    {k.value === "invite" && withLink.length === 0
                      ? `${k.label} — génère d'abord les liens`
                      : k.label}
                  </option>
                ))}
              </select>
            </LabeledField>
            {testKind === "invite" && (
              <LabeledField label="Lien utilisé (prénom et lien de ce membre, envoyés à toi seul)">
                <select className={inp} value={testInvitation} onChange={(e) => setTestInvitation(e.target.value)}>
                  {withLink.map((r) => <option key={r.invitation.id} value={r.invitation.id}>{r.name}</option>)}
                </select>
              </LabeledField>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setTestOpen(false)}>Annuler</Btn>
            <Btn tone="primary" icon={Send} onClick={sendTest}
              disabled={busy || (testKind === "invite" && !testInvitation)}>
              Envoyer le test
            </Btn>
          </div>
        </Modal>
      )}

      {wa && (
        <Modal title={`WhatsApp — ${wa.row.name}`} onClose={() => setWa(null)}>
          <p className="text-sm text-muted-foreground mb-2">
            Numéro : {phones[wa.row.member_id] || "aucun"}
            {phones[wa.row.member_id] && !toWhatsAppNumber(phones[wa.row.member_id]) ? " (inutilisable)" : ""}
          </p>
          <pre className="whitespace-pre-wrap text-sm bg-muted/40 border border-border rounded-lg p-3 mb-4 text-foreground">{wa.text}</pre>
          <div className="flex flex-wrap justify-end gap-2">
            <Btn icon={Copy} onClick={async () => {
              try { await navigator.clipboard.writeText(wa.text); toast.success("Message copié"); }
              catch { toast.error("Copie impossible"); }
            }}>Copier</Btn>
            {waUrl && (
              <a href={waUrl} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium bg-[#25D366] text-white hover:opacity-90">
                <MessageCircle className="w-4 h-4" />Ouvrir WhatsApp
              </a>
            )}
            <Btn tone="primary" icon={Check} disabled={busy} onClick={async () => {
              await run(() => callRpc("proxy_admin_mark_sent", { p_invitation_id: wa.row.invitation.id, p_channel: "whatsapp" }),
                "Envoi WhatsApp noté");
              setWa(null);
            }}>Marquer comme envoyé</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Onglet Procurations (rapport) ───────────────────────────────────────────

function ReportTab({ assembly, rows, isAdmin, onChanged, phones, rev }) {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [paperOpen, setPaperOpen] = useState(false);
  const [paper, setPaper] = useState({ grantor: "", holder: "", receivedAt: "" });
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState("");

  useEffect(() => {
    callRpc("proxy_admin_report", { p_assembly_id: assembly.id }).then(setReport).catch((e) => toast.error(e.message));
  }, [assembly.id, rev]);

  if (!report) return <SectionLoader />;

  const eligibleRows = rows.filter((r) => r.eligible);

  async function savePaper() {
    setBusy(true);
    try {
      const out = await callRpc("proxy_admin_paper_entry", {
        p_assembly_id: assembly.id, p_grantor_id: paper.grantor, p_holder_id: paper.holder,
        p_received_at: fromLomeInput(paper.receivedAt),
      });
      if (!out.ok) {
        const alts = out.available?.length ? ` Disponibles : ${out.available.map((m) => m.name).join(", ")}.` : "";
        toast.error(proxyErrorMessage(out.code) + alts);
        return;
      }
      toast.success(`Procuration papier enregistrée : ${out.proxy.reference}`);
      supabase.functions.invoke("proxy-mail", { body: { mode: "notify" } }).catch(() => undefined);
      setPaperOpen(false);
      setPaper({ grantor: "", holder: "", receivedAt: "" });
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function adminCancel() {
    setBusy(true);
    try {
      const out = await callRpc("proxy_admin_cancel", { p_proxy_id: cancelTarget.id, p_reason: cancelReason });
      if (!out.ok) { toast.error(proxyErrorMessage(out.code)); return; }
      toast.success(`Procuration ${out.reference} annulée`);
      supabase.functions.invoke("proxy-mail", { body: { mode: "notify" } }).catch(() => undefined);
      setCancelTarget(null);
      setCancelReason("");
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  const holderWaText = (n) => buildHolderWhatsAppText({
    firstName: (n.recipient_name || "").split(" ")[0], grantorName: n.grantor_name,
    type: assembly.type, startsAt: assembly.starts_at, deadline: assembly.deadline,
  });

  return (
    <div>
      <div className="flex flex-wrap gap-2 mb-4">
        <Btn icon={Printer} onClick={() => openDoc(buildReportHtml(assembly, report), "procurations.html")}>
          Imprimer l'état
        </Btn>
        {isAdmin && (
          <Btn icon={FileText} onClick={() => setPaperOpen(true)} disabled={!assembly.eligibility_validated_at}>
            Saisir une procuration papier
          </Btn>
        )}
      </div>

      <h3 className="font-semibold text-foreground mb-2">Mandataires</h3>
      {report.holders.length === 0 ? (
        <p className="text-sm text-muted-foreground mb-6">Aucune procuration active.</p>
      ) : (
        <div className="overflow-x-auto border border-border rounded-xl mb-6">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr><th className="px-3 py-2">Mandataire</th><th className="px-3 py-2">Procurations</th><th className="px-3 py-2">Mandants</th></tr>
            </thead>
            <tbody>
              {report.holders.map((h) => (
                <tr key={h.holder_id} className="border-t border-border">
                  <td className="px-3 py-2 text-foreground">{h.holder_name}</td>
                  <td className={`px-3 py-2 font-medium ${h.count >= report.max_per_holder ? "text-red-600" : "text-foreground"}`}>
                    {h.count} / {report.max_per_holder}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{h.grantors.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="font-semibold text-foreground mb-2">Qui donne procuration à qui ({report.active.length})</h3>
      {report.active.length === 0 ? (
        <p className="text-sm text-muted-foreground mb-6">—</p>
      ) : (
        <div className="overflow-x-auto border border-border rounded-xl mb-6">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Mandant</th><th className="px-3 py-2">Mandataire</th>
                <th className="px-3 py-2">Référence</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Source</th>
                {isAdmin && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody>
              {report.active.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="px-3 py-2 text-foreground">
                    {p.grantor_name}
                    {!p.grantor_eligible && <span className="block text-[11px] text-red-600">⚠ n'est plus à jour</span>}
                  </td>
                  <td className="px-3 py-2 text-foreground">
                    {p.holder_name}
                    {!p.holder_eligible && <span className="block text-[11px] text-red-600">⚠ n'est plus à jour</span>}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{p.reference}</td>
                  <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{formatDateTime(p.signed_at)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{SOURCE_LABELS[p.source]}</td>
                  {isAdmin && (
                    <td className="px-3 py-2 text-right">
                      <IconBtn icon={Ban} tone="danger" label={`Annuler la procuration ${p.reference}`}
                        onClick={() => { setCancelTarget(p); setCancelReason(""); }} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {report.undelivered.length > 0 && (
        <>
          <h3 className="font-semibold text-foreground mb-2">E-mails non remis ({report.undelivered.length})</h3>
          <p className="text-sm text-muted-foreground mb-2">
            À doubler par WhatsApp si besoin (information au mandataire).
          </p>
          <ul className="border border-border rounded-xl divide-y divide-border mb-6 text-sm">
            {report.undelivered.map((n) => {
              const url = n.kind === "holder_received" && isAdmin
                ? buildWhatsAppUrl(phones[n.recipient_id], holderWaText(n)) : null;
              return (
                <li key={n.id} className="px-3 py-2 flex flex-wrap items-center gap-2">
                  <span className="flex-1 text-foreground">
                    {n.recipient_name || "?"} · {n.reference}
                    <span className="block text-[11px] text-muted-foreground">{n.kind} · {n.status}</span>
                  </span>
                  {url && (
                    <a href={url} target="_blank" rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-xs font-medium bg-[#25D366] text-white">
                      <MessageCircle className="w-3.5 h-3.5" />WhatsApp
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      <h3 className="font-semibold text-foreground mb-2">Historique complet</h3>
      {report.history.length === 0 ? (
        <p className="text-sm text-muted-foreground">—</p>
      ) : (
        <div className="overflow-x-auto border border-border rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Référence</th><th className="px-3 py-2">Mandant → Mandataire</th>
                <th className="px-3 py-2">Statut</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Fin</th>
              </tr>
            </thead>
            <tbody>
              {report.history.map((h) => (
                <tr key={h.reference} className="border-t border-border">
                  <td className="px-3 py-2 text-muted-foreground">{h.reference}</td>
                  <td className="px-3 py-2 text-foreground">{h.grantor_name} → {h.holder_name}</td>
                  <td className="px-3 py-2 text-foreground">{PROXY_STATUS_LABELS[h.status]} · {SOURCE_LABELS[h.source]}</td>
                  <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{formatDateTime(h.signed_at)}</td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {h.ended_at ? `${formatDateTime(h.ended_at)}${h.end_reason ? ` · ${h.end_reason}` : ""}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {paperOpen && (
        <Modal title="Saisir une procuration papier" onClose={() => setPaperOpen(false)}>
          <p className="text-sm text-muted-foreground mb-3">
            Mêmes règles qu'en ligne : plafond de {assembly.proxy_max_per_holder}, mandant et mandataire à jour, pas de
            chaîne, reçue avant la date limite ({formatDateTime(assembly.deadline)}). Une référence est générée.
          </p>
          <div className="grid gap-3 mb-4">
            <LabeledField label="Mandant (qui donne sa voix)">
              <select className={inp} value={paper.grantor} onChange={(e) => setPaper((p) => ({ ...p, grantor: e.target.value }))}>
                <option value="">— Choisir —</option>
                {eligibleRows.map((r) => <option key={r.member_id} value={r.member_id}>{r.name}</option>)}
              </select>
            </LabeledField>
            <LabeledField label="Mandataire (qui la reçoit)">
              <select className={inp} value={paper.holder} onChange={(e) => setPaper((p) => ({ ...p, holder: e.target.value }))}>
                <option value="">— Choisir —</option>
                {eligibleRows.filter((r) => r.member_id !== paper.grantor).map((r) => (
                  <option key={r.member_id} value={r.member_id}>{r.name} ({r.held}/{assembly.proxy_max_per_holder})</option>
                ))}
              </select>
            </LabeledField>
            <LabeledField label="Reçue par le Bureau le (heure de Lomé)">
              <input type="datetime-local" className={inp} value={paper.receivedAt}
                onChange={(e) => setPaper((p) => ({ ...p, receivedAt: e.target.value }))} />
            </LabeledField>
          </div>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setPaperOpen(false)}>Annuler</Btn>
            <Btn tone="primary" icon={Check} onClick={savePaper}
              disabled={busy || !paper.grantor || !paper.holder || !paper.receivedAt}>
              Enregistrer
            </Btn>
          </div>
        </Modal>
      )}

      {cancelTarget && (
        <Modal title={`Annuler la procuration ${cancelTarget.reference}`} onClose={() => setCancelTarget(null)}>
          <p className="text-sm text-muted-foreground mb-3">
            {cancelTarget.grantor_name} → {cancelTarget.holder_name}. Les deux membres seront prévenus par e-mail.
            L'annulation est journalisée et la procuration reste dans l'historique.
          </p>
          <LabeledField label="Motif (obligatoire)">
            <input className={inp} value={cancelReason} maxLength={300} onChange={(e) => setCancelReason(e.target.value)} />
          </LabeledField>
          <div className="flex justify-end gap-2 mt-4">
            <Btn onClick={() => setCancelTarget(null)}>Retour</Btn>
            <Btn tone="danger" icon={Ban} onClick={adminCancel} disabled={busy || cancelReason.trim().length < 3}>
              Annuler la procuration
            </Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Onglet Membres à jour ───────────────────────────────────────────────────

function EligibilityTab({ assembly, rows, isAdmin, onChanged }) {
  const validated = Boolean(assembly.eligibility_validated_at);
  const [members, setMembers] = useState(null);
  const [checked, setChecked] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [confirmValidate, setConfirmValidate] = useState(false);
  const [edit, setEdit] = useState(null); // { row, eligible, reason }

  // Avant validation : liste des membres validés (admin) pour cocher les « à jour »
  useEffect(() => {
    if (validated || !isAdmin) return;
    // Même filtre que proxy_admin_init_eligibility côté serveur
    supabase.from("members").select("id, nom, status").order("nom")
      .then(({ data }) => {
        const list = (data || []).filter((m) => (assembly.is_test
          ? m.id.startsWith("test-proc-")
          : m.status === "validated" && !m.id.startsWith("test-proc-")));
        setMembers(list);
        setChecked(new Set(rows.filter((r) => r.eligible).map((r) => r.member_id)));
      });
  }, [validated, isAdmin, assembly.is_test, rows]);

  async function saveList() {
    setBusy(true);
    try {
      const out = await callRpc("proxy_admin_init_eligibility", { p_assembly_id: assembly.id, p_eligible_ids: [...checked] });
      toast.success(`Liste enregistrée (${out.members} membres)`);
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function validate() {
    setBusy(true);
    try {
      await callRpc("proxy_admin_validate_eligibility", { p_assembly_id: assembly.id });
      toast.success("Liste validée");
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
      setConfirmValidate(false);
    }
  }

  async function saveCorrection() {
    setBusy(true);
    try {
      const out = await callRpc("proxy_admin_set_eligibility", {
        p_assembly_id: assembly.id, p_member_id: edit.row.member_id, p_eligible: edit.eligible, p_reason: edit.reason,
      });
      const impacted = out.given.length + out.received.length;
      if (!edit.eligible && impacted > 0) {
        toast.warning(`${edit.row.name} n'est plus à jour : ${impacted} procuration(s) concernée(s), rien n'a été annulé.`);
      } else {
        toast.success("Correction enregistrée");
      }
      setEdit(null);
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  const eligibleCount = rows.filter((r) => r.eligible).length;

  if (!validated && isAdmin) {
    if (!members) return <SectionLoader />;
    return (
      <div>
        <Banner tone="warning">
          Coche les membres à jour de leur cotisation pour cette assemblée, enregistre, puis valide. La validation
          fige la liste (qui, quand) ; ensuite chaque correction demande un motif et reste journalisée.
          Les procurations ne s'ouvrent qu'après validation.
        </Banner>
        <div className="flex flex-wrap gap-2 mb-3">
          <Btn onClick={() => setChecked(new Set(members.map((m) => m.id)))}>Tout cocher</Btn>
          <Btn onClick={() => setChecked(new Set())}>Tout décocher</Btn>
          <span className="text-sm text-muted-foreground self-center">{checked.size} / {members.length} cochés</span>
        </div>
        <ul className="border border-border rounded-xl divide-y divide-border mb-4 max-h-[55vh] overflow-y-auto">
          {members.map((m) => (
            <li key={m.id} className="px-3 py-2 flex items-center gap-2 text-sm">
              <input type="checkbox" id={`elig-${m.id}`} checked={checked.has(m.id)}
                onChange={() => setChecked((prev) => {
                  const next = new Set(prev);
                  if (next.has(m.id)) next.delete(m.id); else next.add(m.id);
                  return next;
                })} />
              <label htmlFor={`elig-${m.id}`} className="flex-1 text-foreground">{m.nom}</label>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Btn icon={Check} onClick={saveList} disabled={busy}>Enregistrer la liste</Btn>
          <Btn tone="primary" icon={ClipboardCheck} onClick={() => setConfirmValidate(true)}
            disabled={busy || eligibleCount === 0}
            title={eligibleCount === 0 ? "Enregistre d'abord la liste" : undefined}>
            Valider la liste ({eligibleCount} à jour)
          </Btn>
        </div>
        <ConfirmDialog open={confirmValidate} title="Valider la liste des membres à jour ?"
          message={`${eligibleCount} membre(s) à jour. Après validation, chaque correction demandera un motif.`}
          confirmLabel="Valider" onCancel={() => setConfirmValidate(false)} onConfirm={validate} />
      </div>
    );
  }

  return (
    <div>
      {validated ? (
        <Banner>
          Liste validée le {formatDateTime(assembly.eligibility_validated_at)}
          {assembly.eligibility_validated_email ? ` par ${assembly.eligibility_validated_email}` : ""} ·{" "}
          {eligibleCount} membre(s) à jour sur {rows.length}.
        </Banner>
      ) : (
        <Banner tone="warning">La liste n'est pas encore validée par un admin.</Banner>
      )}
      <div className="overflow-x-auto border border-border rounded-xl">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr><th className="px-3 py-2">Membre</th><th className="px-3 py-2">À jour</th><th className="px-3 py-2">Note</th>{isAdmin && <th className="px-3 py-2" />}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.member_id} className="border-t border-border">
                <td className="px-3 py-2 text-foreground">{r.name}</td>
                <td className="px-3 py-2">{r.eligible ? "Oui" : <span className="text-muted-foreground">Non</span>}</td>
                <td className="px-3 py-2 text-muted-foreground">{r.note || "—"}</td>
                {isAdmin && (
                  <td className="px-3 py-2 text-right">
                    <Btn onClick={() => setEdit({ row: r, eligible: !r.eligible, reason: "" })}>
                      {r.eligible ? "Marquer non à jour" : "Marquer à jour"}
                    </Btn>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <Modal title={`Correction — ${edit.row.name}`} onClose={() => setEdit(null)}>
          <p className="text-sm text-muted-foreground mb-3">
            Nouveau statut : <strong className="text-foreground">{edit.eligible ? "à jour" : "non à jour"}</strong>.
            {!edit.eligible && " Ses procurations données et reçues seront signalées, sans être annulées."}
          </p>
          <LabeledField label="Motif (obligatoire, journalisé)">
            <input className={inp} value={edit.reason} maxLength={300}
              onChange={(e) => setEdit((x) => ({ ...x, reason: e.target.value }))} />
          </LabeledField>
          <div className="flex justify-end gap-2 mt-4">
            <Btn onClick={() => setEdit(null)}>Annuler</Btn>
            <Btn tone="primary" icon={Check} onClick={saveCorrection} disabled={busy || edit.reason.trim().length < 3}>
              Enregistrer
            </Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Onglet Jour J ───────────────────────────────────────────────────────────

function DayTab({ assembly, rev }) {
  const [data, setData] = useState(null);
  const [localRev, setLocalRev] = useState(0);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState("");

  useEffect(() => {
    callRpc("proxy_admin_attendance", { p_assembly_id: assembly.id }).then(setData).catch((e) => toast.error(e.message));
  }, [assembly.id, rev, localRev]);

  if (!data) return <SectionLoader />;

  async function mark(member, status) {
    setBusyId(member.member_id);
    try {
      await callRpc("proxy_admin_set_attendance", { p_assembly_id: assembly.id, p_member_id: member.member_id, p_status: status });
      setLocalRev((v) => v + 1);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusyId("");
    }
  }

  const present = data.members.filter((m) => m.attendance === "onsite" || m.attendance === "online");
  const represented = data.proxies.filter((p) => p.usage === "usable");
  const flagged = data.proxies.filter((p) => p.usage !== "usable");
  const q = query.trim().toLowerCase();
  const shown = q ? data.members.filter((m) => m.name.toLowerCase().includes(q)) : data.members;

  return (
    <div>
      <Banner>
        Pointe chaque membre présent, sur place ou en ligne (une participation en ligne vaut présence). Si un mandant
        est présent, sa procuration est neutralisée ; si le mandataire est absent, elle est signalée comme
        inutilisable. Aucun quorum ni majorité n'est calculé : le Bureau décide comment compter les représentés.
      </Banner>

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mb-5">
        <Stat label="Présents" value={present.length} hint="sur place + en ligne" />
        <Stat label="Représentés" value={represented.length} hint="procurations utilisables" />
        <Stat label="Procurations à signaler" value={flagged.length} />
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        <Btn icon={Printer} onClick={() => openDoc(buildAttendanceHtml(assembly, data), "jour-j-procurations.html")}>
          Imprimer présents et représentés
        </Btn>
      </div>

      <label className="block mb-3">
        <span className="sr-only">Rechercher un membre</span>
        <input className={inp} placeholder="Rechercher un membre…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>

      <div className="overflow-x-auto border border-border rounded-xl mb-6">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr><th className="px-3 py-2">Membre</th><th className="px-3 py-2">Présence</th><th className="px-3 py-2 text-right">Pointer</th></tr>
          </thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.member_id} className="border-t border-border">
                <td className="px-3 py-2 text-foreground">{m.name}</td>
                <td className="px-3 py-2 text-muted-foreground">{m.attendance ? ATTENDANCE_LABELS[m.attendance] : "—"}</td>
                <td className="px-3 py-2">
                  <div className="flex justify-end gap-1" role="group" aria-label={`Présence de ${m.name}`}>
                    {["onsite", "online", "absent"].map((s) => (
                      <button key={s} type="button" disabled={busyId === m.member_id} onClick={() => mark(m, s)}
                        aria-pressed={m.attendance === s}
                        className={`h-8 px-2.5 rounded-lg text-xs font-medium border ${m.attendance === s
                          ? "bg-primary text-primary-foreground border-primary" : "border-border hover:bg-muted text-foreground"}`}>
                        {ATTENDANCE_LABELS[s]}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="font-semibold text-foreground mb-2">Procurations</h3>
      {data.proxies.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucune procuration active.</p>
      ) : (
        <div className="overflow-x-auto border border-border rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr><th className="px-3 py-2">Mandant</th><th className="px-3 py-2">Mandataire</th><th className="px-3 py-2">Référence</th><th className="px-3 py-2">Situation</th></tr>
            </thead>
            <tbody>
              {data.proxies.map((p) => (
                <tr key={p.reference} className="border-t border-border">
                  <td className="px-3 py-2 text-foreground">{p.grantor_name}</td>
                  <td className="px-3 py-2 text-foreground">{p.holder_name}</td>
                  <td className="px-3 py-2 text-muted-foreground">{p.reference}</td>
                  <td className={`px-3 py-2 font-medium ${p.usage === "usable" ? "text-green-700 dark:text-green-400"
                    : p.usage === "pending" ? "text-muted-foreground" : "text-red-600"}`}>
                    {USAGE_LABELS[p.usage]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Onglet Paramètres ───────────────────────────────────────────────────────

function SettingsTab({ assembly, isAdmin, onChanged }) {
  const configured = assembly.configured;
  const defaultStart = assembly.date
    ? `${assembly.date}T${/^\d{1,2}[:h]\d{2}$/.test(assembly.time || "") ? assembly.time.replace("h", ":").padStart(5, "0") : "09:00"}`
    : "";
  const [form, setForm] = useState(() => ({
    starts_at: configured ? toLomeInput(assembly.starts_at) : defaultStart,
    proxy_opens_at: configured ? toLomeInput(assembly.proxy_opens_at) : "",
    proxy_max_per_holder: assembly.proxy_max_per_holder ?? 3,
    proxy_deadline_hours: assembly.proxy_deadline_hours ?? 24,
    reference_code: assembly.reference_code ?? (assembly.type === "extraordinaire" ? "AGE" : "AG"),
    is_test: assembly.is_test ?? false,
  }));
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  async function save() {
    setBusy(true);
    try {
      const payload = {
        starts_at: fromLomeInput(form.starts_at),
        proxy_opens_at: fromLomeInput(form.proxy_opens_at),
        proxy_max_per_holder: Number(form.proxy_max_per_holder),
        proxy_deadline_hours: Number(form.proxy_deadline_hours),
        reference_code: String(form.reference_code).toUpperCase().trim(),
      };
      if (!configured) payload.is_test = form.is_test;
      const out = await callRpc("proxy_admin_configure", { p_assembly_id: assembly.id, p_settings: payload });
      if (out.over_max?.length) {
        toast.warning(`Au-dessus du nouveau maximum (rien n'est annulé) : ${out.over_max.map((h) => `${h.holder_name} (${h.count})`).join(", ")}`);
      } else {
        toast.success(configured ? "Paramètres enregistrés" : "Procurations activées pour cette assemblée");
      }
      onChanged();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  const deadlinePreview = form.starts_at
    ? formatDateTime(new Date(new Date(fromLomeInput(form.starts_at)).getTime() - Number(form.proxy_deadline_hours || 0) * 3600_000).toISOString())
    : "—";

  return (
    <div className="max-w-xl">
      {!isAdmin && <Banner>Lecture seule : seuls les administrateurs modifient les paramètres.</Banner>}
      <fieldset disabled={!isAdmin} className="grid gap-4">
        <LabeledField label="Début de l'assemblée (heure de Lomé, UTC+0)"
          hint={`Repris de la fiche Assemblée : ${assembly.date || "—"} ${assembly.time || ""}. À vérifier.`}>
          <input type="datetime-local" className={inp} value={form.starts_at} onChange={set("starts_at")} />
        </LabeledField>
        <LabeledField label="Ouverture des procurations (heure de Lomé)"
          hint="Les liens ne fonctionnent qu'à partir de cette date ET après validation de la liste des membres à jour.">
          <input type="datetime-local" className={inp} value={form.proxy_opens_at} onChange={set("proxy_opens_at")} />
        </LabeledField>
        <div className="grid grid-cols-2 gap-4">
          <LabeledField label="Procurations maximum par mandataire">
            <input type="number" min={1} max={10} className={inp} value={form.proxy_max_per_holder} onChange={set("proxy_max_per_holder")} />
          </LabeledField>
          <LabeledField label="Délai avant l'assemblée (heures)" hint={`Date limite : ${deadlinePreview}`}>
            <input type="number" min={0} max={720} className={inp} value={form.proxy_deadline_hours} onChange={set("proxy_deadline_hours")} />
          </LabeledField>
        </div>
        <LabeledField label="Code de référence" hint={`Exemple : MBP-${(form.reference_code || "AG").toUpperCase()}-7K3Q9F (2 à 10 lettres ou chiffres)`}>
          <input className={inp} value={form.reference_code} maxLength={10} onChange={set("reference_code")} />
        </LabeledField>
        {!configured && (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={form.is_test} onChange={set("is_test")} />
            Assemblée de test (membres fictifs « test-proc-* », aucun e-mail réel ; non modifiable ensuite)
          </label>
        )}
        {isAdmin && (
          <div>
            <Btn tone="primary" icon={Check} onClick={save} disabled={busy || !form.starts_at || !form.proxy_opens_at}>
              {configured ? "Enregistrer" : "Activer les procurations"}
            </Btn>
          </div>
        )}
      </fieldset>
    </div>
  );
}

// ── Onglet Journal (admin) ──────────────────────────────────────────────────

function AuditTab({ assemblyId, rev }) {
  const [list, setList] = useState(null);
  useEffect(() => {
    callRpc("proxy_admin_audit", { p_assembly_id: assemblyId }).then(setList).catch((e) => toast.error(e.message));
  }, [assemblyId, rev]);
  if (!list) return <SectionLoader />;
  if (list.length === 0) return <EmptyState icon={History} title="Aucune action journalisée" />;

  const detailText = (a) => {
    const d = a.detail || {};
    if (a.action === "settings_update") return `${d.field} : ${JSON.stringify(d.old)} → ${JSON.stringify(d.new)}`;
    if (a.action === "eligibility_set") return `${d.new ? "à jour" : "non à jour"}${d.reason ? ` · ${d.reason}` : ""}`;
    if (d.reference) return d.reference + (d.reason ? ` · ${d.reason}` : "");
    if (d.channel) return CHANNEL_LABELS[d.channel];
    if (d.status) return ATTENDANCE_LABELS[d.status];
    if (d.created !== undefined) return `${d.created} créé(s)`;
    if (d.eligible !== undefined) return `${d.eligible} à jour`;
    return "";
  };

  return (
    <div className="overflow-x-auto border border-border rounded-xl">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr><th className="px-3 py-2">Date (Lomé)</th><th className="px-3 py-2">Action</th><th className="px-3 py-2">Membre</th><th className="px-3 py-2">Par</th></tr>
        </thead>
        <tbody>
          {list.map((a) => (
            <tr key={a.id} className="border-t border-border">
              <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{formatDateTime(a.created_at)}</td>
              <td className="px-3 py-2 text-foreground">
                {AUDIT_LABELS[a.action] || a.action}
                {detailText(a) && <span className="text-muted-foreground"> · {detailText(a)}</span>}
              </td>
              <td className="px-3 py-2 text-muted-foreground">{a.member_name || "—"}</td>
              <td className="px-3 py-2 text-muted-foreground">
                {a.actor_kind === "member" ? "le membre" : a.actor_kind === "system" ? "site" : a.actor_email || a.actor_kind}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Section ─────────────────────────────────────────────────────────────────

export default function ProxiesSection() {
  const { session } = useLocalAuth();
  const isAdmin = session?.role === "admin";
  const [assemblies, setAssemblies] = useState(null);
  const [assemblyId, setAssemblyId] = useState("");
  const [rows, setRows] = useState([]);
  const [tab, setTab] = useState("suivi");
  const [rev, setRev] = useState(0);
  const [phones, setPhones] = useState({});

  const refresh = useCallback(() => setRev((v) => v + 1), []);

  useEffect(() => {
    callRpc("proxy_admin_assemblies")
      .then((list) => {
        setAssemblies(list);
        setAssemblyId((cur) => cur || list.find((a) => a.configured && !a.is_test)?.id || list[0]?.id || "");
      })
      .catch((e) => { toast.error(e.message); setAssemblies([]); });
  }, [rev]);

  // Numéros de téléphone pour WhatsApp : lus seulement par un admin
  useEffect(() => {
    if (!isAdmin) return;
    supabase.from("members").select("id, telephone").then(({ data }) => {
      setPhones(Object.fromEntries((data || []).map((m) => [m.id, m.telephone])));
    });
  }, [isAdmin]);

  const assembly = useMemo(() => assemblies?.find((a) => a.id === assemblyId), [assemblies, assemblyId]);

  useEffect(() => {
    if (!assembly?.configured) { setRows([]); return; }
    callRpc("proxy_admin_overview", { p_assembly_id: assembly.id }).then(setRows).catch((e) => toast.error(e.message));
  }, [assembly?.id, assembly?.configured, rev]);

  if (!assemblies) return <SectionLoader />;
  if (assemblies.length === 0) {
    return (
      <div>
        <SectionHeader title="Procurations" subtitle="Procurations en ligne pour les assemblées" />
        <EmptyState icon={Scale} title="Aucune assemblée"
          hint="Crée d'abord l'assemblée dans la section « Assemblées », puis reviens ici pour activer les procurations." />
      </div>
    );
  }
  if (!assembly) return <SectionLoader />;

  const selector = (
    <select className={`${inp} w-auto`} value={assemblyId} aria-label="Assemblée"
      onChange={(e) => { setAssemblyId(e.target.value); setTab("suivi"); }}>
      {assemblies.map((a) => (
        <option key={a.id} value={a.id}>
          {a.is_test ? "[TEST] " : ""}{a.title}{a.configured ? "" : " (procurations non activées)"}
        </option>
      ))}
    </select>
  );

  // Assemblée sans paramètres : seul l'onglet Paramètres a du sens
  if (!assembly.configured) {
    return (
      <div>
        <SectionHeader title="Procurations" subtitle="Procurations non activées pour cette assemblée">
          {selector}
          <Btn icon={RefreshCw} onClick={refresh}>Actualiser</Btn>
        </SectionHeader>
        {isAdmin
          ? <SettingsTab key={assembly.id} assembly={assembly} isAdmin={isAdmin} onChanged={refresh} />
          : <EmptyState icon={Settings} title="Procurations non activées" hint="Un administrateur doit les activer." />}
      </div>
    );
  }

  const active = rows.filter((r) => r.given).length;
  const alerts = rows.filter((r) => r.eligibility_alert).length;

  const tabs = [
    { key: "suivi", label: "Suivi", icon: Users },
    { key: "procurations", label: "Qui → qui", icon: Scale },
    { key: "eligibilite", label: "Membres à jour", icon: ClipboardCheck },
    { key: "jourj", label: "Jour J", icon: UserCheck },
    { key: "parametres", label: "Paramètres", icon: Settings },
    ...(isAdmin ? [{ key: "journal", label: "Journal", icon: History }] : []),
  ];

  return (
    <div>
      <SectionHeader title="Procurations"
        subtitle={`${assemblyLong(assembly.type)} du ${formatLongDate(assembly.starts_at)} à ${formatTime(assembly.starts_at)} · date limite ${formatDateTime(assembly.deadline)} (heure de Lomé)`}>
        {selector}
        <Btn icon={RefreshCw} onClick={refresh}>Actualiser</Btn>
      </SectionHeader>

      {assembly.is_test && (
        <Banner tone="warning">Assemblée de test : membres fictifs uniquement, aucun e-mail réel n'est envoyé.</Banner>
      )}
      {alerts > 0 && (
        <Banner tone="error">
          {alerts} membre(s) ne sont plus à jour alors qu'ils ont donné ou reçu une procuration : à vérifier (rien
          n'a été annulé automatiquement).
        </Banner>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Stat label="Période" value={PROXY_STATE_LABELS[assembly.state] || "—"}
          hint={assembly.eligibility_validated_at ? "liste validée" : "liste non validée"} />
        <Stat label="Membres à jour" value={rows.filter((r) => r.eligible).length} hint={`sur ${rows.length} listés`} />
        <Stat label="Procurations actives" value={active} />
        <Stat label="Liens envoyés" value={rows.filter((r) => r.invitation?.sent_at).length}
          hint={`${rows.filter((r) => r.invitation).length} créés`} />
      </div>

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-border mb-4">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} type="button" onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 -mb-px ${tab === t.key ? "border-primary text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="w-4 h-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "suivi" && <TrackingTab assembly={assembly} rows={rows} isAdmin={isAdmin} onChanged={refresh} session={session} phones={phones} />}
      {tab === "procurations" && <ReportTab assembly={assembly} rows={rows} isAdmin={isAdmin} onChanged={refresh} phones={phones} rev={rev} />}
      {tab === "eligibilite" && <EligibilityTab assembly={assembly} rows={rows} isAdmin={isAdmin} onChanged={refresh} />}
      {tab === "jourj" && <DayTab assembly={assembly} rev={rev} />}
      {tab === "parametres" && <SettingsTab key={`${assembly.id}-${rev}`} assembly={assembly} isAdmin={isAdmin} onChanged={refresh} />}
      {tab === "journal" && isAdmin && <AuditTab assemblyId={assembly.id} rev={rev} />}
    </div>
  );
}
