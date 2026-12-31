// Onglet « Convoquer » (lot 2) : préparation de l'envoi, envois e-mail et
// WhatsApp, suivi des réponses, prévision du quorum, questions écrites,
// documents partagés et preuve de convocation.
// Le lien personnel est celui des procurations : rien n'est dupliqué.
// Toutes les règles sont vérifiées par la base et par l'Edge Function.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  CheckCircle2, Circle, Download, ExternalLink, Loader2, Mail, MessageCircle, Printer, RefreshCw, Send,
} from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { openDoc } from "../../../lib/documentGenerators";
import { buildWhatsAppUrl, toWhatsAppNumber } from "../../../lib/proxy";
import {
  RESPONSE_LABELS, SEND_KIND_LABELS, SEND_KINDS, buildSendProofCsv, buildSendProofHtml, buildWhatsAppMessage,
  dateTimeShort, presidentFromMandates,
} from "../../../lib/assemblyConvene";
import { Btn, LabeledField, Modal, Panel, callRpc } from "./ui.jsx";

// Appel de l'Edge Function d'envoi ; renvoie le corps JSON ou lève une erreur lisible
async function callMail(body) {
  const { data, error } = await supabase.functions.invoke("assembly-mail", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* corps illisible */ }
    throw new Error(msg);
  }
  return data;
}

function Check({ ok, children, hint }) {
  const Icon = ok ? CheckCircle2 : Circle;
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${ok ? "text-green-700" : "text-amber-600"}`} aria-hidden="true" />
      <span><span className="sr-only">{ok ? "Fait : " : "À faire : "}</span>{children}
        {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}</span>
    </li>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="rounded-xl bg-background border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-bold">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

// Le membre a-t-il reçu (ou est-il déclaré avoir reçu) la convocation ?
function isConvened(m) {
  return m.convocation && m.convocation.result !== "failed";
}

// Peut-il recevoir une relance ? (sans réponse et sans procuration donnée)
function needsReminder(m) {
  return isConvened(m) && !m.response && !m.proxy_given_to;
}

export default function ConvenePanel({ assembly, meta, agenda, proxySettings, isAdmin }) {
  const [conv, setConv] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [docs, setDocs] = useState([]);
  const [president, setPresident] = useState(null);  // signataire de la convocation (Mandats)
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState("convocation");
  const [selected, setSelected] = useState(new Set());
  const [confirm, setConfirm] = useState(false);
  const [wa, setWa] = useState(null);          // { member, text }
  const [testOpen, setTestOpen] = useState(false);
  const [testInvitation, setTestInvitation] = useState("");
  const [noteFor, setNoteFor] = useState(null); // question à marquer traitée

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, q, d, mand] = await Promise.all([
        callRpc("assembly_admin_convocation", { p_assembly_id: assembly.id }),
        callRpc("assembly_admin_questions", { p_assembly_id: assembly.id }),
        supabase.from("assembly_documents").select("id, title, status, shared_with_members, shared_at")
          .eq("assembly_id", assembly.id).order("title"),
        supabase.from("mandats").select("poste, member_id, actif").eq("actif", true),
      ]);
      if (d.error) throw new Error(d.error.message);
      const ids = (mand.data || []).map((m) => m.member_id).filter(Boolean);
      const { data: names } = ids.length
        ? await supabase.from("members").select("id, nom").in("id", ids)
        : { data: [] };
      setPresident(presidentFromMandates(mand.data, names));
      setConv(c);
      setQuestions(q || []);
      setDocs(d.data || []);
    } catch (e) {
      setError(e.message);
    }
  }, [assembly.id]);

  useEffect(() => { load(); }, [load]);

  const members = useMemo(() => conv?.members || [], [conv]);

  // Sélection par défaut selon le type d'envoi
  const eligibleForKind = useCallback((m) => {
    if (!m.invitation_id || m.link_revoked) return false;
    if (kind === "convocation") return !isConvened(m);
    return needsReminder(m);
  }, [kind]);

  useEffect(() => {
    setSelected(new Set(members.filter((m) => eligibleForKind(m) && m.has_email).map((m) => m.member_id)));
  }, [members, eligibleForKind]);

  const totals = useMemo(() => {
    const t = { convened: 0, failed: 0, onsite: 0, online: 0, absent: 0, noAnswer: 0, proxies: 0 };
    for (const m of members) {
      if (isConvened(m)) t.convened++;
      else if (m.convocation?.result === "failed") t.failed++;
      if (m.response) t[m.response]++;
      else t.noAnswer++;
      if (m.proxy_given_to) t.proxies++;
    }
    return t;
  }, [members]);

  async function run(action, success) {
    setBusy(true);
    try {
      const out = await action();
      if (success) toast.success(typeof success === "function" ? success(out) : success);
      await load();
      return out;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function sendEmails() {
    setConfirm(false);
    await run(() => callMail({ mode: "send", assembly_id: assembly.id, kind, member_ids: [...selected] }),
      (out) => `${out.sent} e-mail(s) envoyé(s)${out.failed ? `, ${out.failed} échec(s)` : ""}${out.skipped ? `, ${out.skipped} ignoré(s) (déjà répondu)` : ""}`);
  }

  async function sendTest() {
    setTestOpen(false);
    await run(() => callMail({
      mode: "test", assembly_id: assembly.id, kind, invitation_id: testInvitation || undefined,
    }), (out) => `E-mail de test envoyé à ${out.to}`);
  }

  async function openWhatsApp(m) {
    try {
      const { token, first_name: firstName } = await callRpc("proxy_admin_get_link", {
        p_invitation_id: m.invitation_id, p_purpose: "whatsapp",
      });
      const text = buildWhatsAppMessage(kind, {
        firstName, type: assembly.type, startsAt: proxySettings.starts_at, deadline: proxySettings.deadline,
        place: assembly.lieu || null, visio: Boolean(meta.visio_url), agenda: agenda.map((a) => a.title), token,
        president,
      });
      setWa({ member: m, text });
    } catch (e) {
      toast.error(e.message);
    }
  }

  async function declareWhatsApp() {
    const m = wa.member;
    setWa(null);
    await run(() => callRpc("assembly_admin_declare_whatsapp", {
      p_assembly_id: assembly.id, p_member_id: m.member_id, p_kind: kind,
    }), (out) => `Envoi WhatsApp à ${m.name} déclaré par ${out.declared_by}`);
  }

  async function toggleShare(doc) {
    await run(() => callRpc("assembly_admin_share_document", {
      p_document_id: doc.id, p_shared: !doc.shared_with_members,
    }), doc.shared_with_members ? "Document retiré de la page des membres" : "Document publié sur la page des membres");
  }

  async function handleQuestion(note) {
    const q = noteFor;
    setNoteFor(null);
    await run(() => callRpc("assembly_admin_handle_question", { p_question_id: q.id, p_note: note }),
      "Question marquée comme traitée");
  }

  async function exportProof(format) {
    try {
      const proof = await callRpc("assembly_admin_send_proof", { p_assembly_id: assembly.id });
      if (format === "csv") {
        const blob = new Blob([buildSendProofCsv(proof)], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `preuve-convocation-${assembly.date}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        openDoc(buildSendProofHtml({ assembly, proof }), `preuve-convocation-${assembly.date}.html`);
      }
    } catch (e) {
      toast.error(e.message);
    }
  }

  if (error) {
    return <Panel title="Convoquer"><p className="text-sm text-red-700" role="alert">{error}</p></Panel>;
  }
  if (!conv) {
    return <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</div>;
  }

  const r = conv.ready;
  const f = conv.forecast;
  const canSend = r.status === "convened" && r.proxy_configured && r.links > 0 && r.agenda_items > 0 && (assembly.lieu || meta.visio_url);
  const isTest = r.is_test || r.proxy_is_test;
  // La convocation est signée par la Présidente : sans elle dans Mandats, elle ne part pas
  const blockedBySignature = kind === "convocation" && !president;
  const waUrl = wa ? buildWhatsAppUrl(wa.member.phone, wa.text) : null;

  return (
    <div className="space-y-4">
      <Panel title="Avant d'envoyer"
        subtitle="La convocation part une fois l'assemblée « convoquée » : l'ordre du jour est alors figé, et chacun reçoit exactement le même."
        actions={<Btn small icon={RefreshCw} onClick={load} disabled={busy}>Actualiser</Btn>}>
        <ul className="space-y-1.5">
          <Check ok={r.rules_validated}>Règles validées (onglet Préparer → Règles)</Check>
          <Check ok={r.proxy_configured}
            hint={r.proxy_configured ? `Début : ${dateTimeShort(r.starts_at)} (Lomé)` : "La date et l'heure de début viennent des Procurations."}>
            Procurations configurées{" "}
            <Link to="/dashboard/procurations" className="underline text-primary">(ouvrir Procurations)</Link>
          </Check>
          <Check ok={r.eligibility_validated}>Liste des membres validée (dans Procurations)</Check>
          <Check ok={r.links > 0} hint="Un seul lien par membre, commun à la page de l'assemblée et à la procuration.">
            Liens personnels générés : {r.links} (dans Procurations)
          </Check>
          <Check ok={r.agenda_items > 0}>Ordre du jour : {r.agenda_items} point(s)</Check>
          <Check ok={Boolean(assembly.lieu || meta.visio_url)}>Lieu ou lien de visioconférence renseigné</Check>
          <Check ok={Boolean(president)}
            hint={president ? `Signataire : ${president.name}, ${president.title}` : "Les statuts prévoient que la Présidente convoque : saisis-la dans le module Mandats (poste « Présidente », actif)."}>
            Présidente saisie dans Mandats (elle signe la convocation)
          </Check>
          <Check ok={r.status === "convened"}>Assemblée au statut « convoquée » (onglet Préparer → Cadre et statut)</Check>
          <Check ok={r.shared_documents > 0} hint="Facultatif : les documents validés peuvent être publiés plus bas.">
            Documents publiés sur la page des membres : {r.shared_documents}
          </Check>
        </ul>
        {isTest && (
          <p className="text-sm text-amber-700 mt-3">
            Assemblée de test : seuls les e-mails de test (vers ton compte) sont permis.
          </p>
        )}
      </Panel>

      <Panel title="Suivi">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Stat label="Convoqués" value={`${totals.convened} / ${members.length}`} sub={totals.failed ? `${totals.failed} échec(s)` : undefined} />
          <Stat label="Sur place" value={totals.onsite} />
          <Stat label="En ligne" value={totals.online} />
          <Stat label="Ne peuvent pas" value={totals.absent} />
          <Stat label="Sans réponse" value={totals.noAnswer} />
          <Stat label="Procurations données" value={totals.proxies} />
          <Stat label="Questions à traiter" value={conv.questions_new} />
        </div>

        <div className="mt-4 rounded-xl border border-border p-3">
          <h4 className="text-sm font-semibold">Prévision du quorum (calculée par la base)</h4>
          {f.required == null ? (
            <p className="text-sm text-amber-700">Seuil de quorum [À compléter] dans les règles.</p>
          ) : (
            <>
              <p className="text-sm mt-1">
                Base : {f.base} membres ({f.base_source === "eligibility_list" ? "liste validée" : "membres validés, liste pas encore validée"})
                {" "}· seuil : {f.required} · présents annoncés : {f.present_planned} · représentés : {f.represented}
              </p>
              {f.represented_in_quorum == null ? (
                <p className="text-sm mt-1">
                  Paramètre non tranché : les représentés comptent-ils ? Sans eux :{" "}
                  <strong>{f.reached_without_represented ? "atteint" : "non atteint"}</strong> ; avec eux :{" "}
                  <strong>{f.reached_with_represented ? "atteint" : "non atteint"}</strong>.
                </p>
              ) : (
                <p className="text-sm mt-1">
                  Représentés {f.represented_in_quorum ? "comptés" : "non comptés"} :{" "}
                  <strong>{(f.represented_in_quorum ? f.reached_with_represented : f.reached_without_represented) ? "quorum atteint" : "quorum non atteint"}</strong>
                  {" "}d'après les réponses reçues.
                </p>
              )}
              <p className="text-[11px] text-muted-foreground mt-1">
                Prévision seulement : le quorum réel sera constaté à l'émargement, le jour J.
              </p>
            </>
          )}
        </div>
      </Panel>

      <Panel title="Envois"
        subtitle={isAdmin ? "E-mail : envoi groupé par Brevo. WhatsApp : message préparé, envoyé par toi, puis déclaré." : "Les envois sont réservés aux administrateurs."}>
        {isAdmin && (
          <div className="flex flex-wrap items-end gap-3 mb-4">
            <LabeledField label="Type d'envoi">
              <select value={kind} onChange={(e) => setKind(e.target.value)}
                className="h-9 px-2 rounded-lg border border-border bg-background text-sm">
                {SEND_KINDS.map((k) => <option key={k} value={k}>{SEND_KIND_LABELS[k]}</option>)}
              </select>
            </LabeledField>
            <Btn icon={Mail} onClick={() => setTestOpen(true)} disabled={busy}>E-mail de test (à mon compte)</Btn>
            <Btn icon={Send} tone="primary" onClick={() => setConfirm(true)}
              disabled={busy || !canSend || isTest || blockedBySignature || selected.size === 0}
              title={!canSend || blockedBySignature ? "Complète d'abord la liste « Avant d'envoyer »" : undefined}>
              Envoyer par e-mail ({selected.size})
            </Btn>
          </div>
        )}
        {kind !== "convocation" && (
          <p className="text-xs text-muted-foreground mb-2">
            Les relances ne vont qu'aux membres convoqués, sans réponse et sans procuration (contrôlé aussi par le serveur).
          </p>
        )}

        {members.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucun membre : initialise et valide la liste dans <Link to="/dashboard/procurations" className="underline text-primary">Procurations</Link>.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b border-border">
                  {isAdmin && <th className="py-2 pr-2"><span className="sr-only">Choisir</span></th>}
                  <th className="py-2 pr-2">Membre</th>
                  <th className="py-2 pr-2">Convocation</th>
                  <th className="py-2 pr-2">Relances</th>
                  <th className="py-2 pr-2">Réponse</th>
                  <th className="py-2 pr-2">Procuration</th>
                  {isAdmin && <th className="py-2"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const selectable = eligibleForKind(m) && m.has_email;
                  return (
                    <tr key={m.member_id} className="border-b border-border/60 align-top">
                      {isAdmin && (
                        <td className="py-2 pr-2">
                          <input type="checkbox" aria-label={`Choisir ${m.name}`} disabled={!selectable}
                            checked={selected.has(m.member_id)}
                            onChange={(e) => setSelected((s) => {
                              const next = new Set(s);
                              if (e.target.checked) next.add(m.member_id); else next.delete(m.member_id);
                              return next;
                            })} />
                        </td>
                      )}
                      <td className="py-2 pr-2">
                        {m.name}
                        {!m.eligible && <span className="block text-[11px] text-amber-700">hors liste des membres à jour</span>}
                        {!m.invitation_id && <span className="block text-[11px] text-amber-700">pas de lien</span>}
                        {m.link_revoked && <span className="block text-[11px] text-red-700">lien révoqué</span>}
                        {!m.has_email && <span className="block text-[11px] text-muted-foreground">pas d'e-mail</span>}
                      </td>
                      <td className="py-2 pr-2">
                        {m.convocation
                          ? <span className={m.convocation.result === "failed" ? "text-red-700" : ""}>
                              {m.convocation.channel === "email" ? "E-mail" : "WhatsApp"}
                              {m.convocation.result === "failed" ? " (échec)" : m.convocation.result === "declared" ? " (déclaré)" : ""}
                              <span className="block text-[11px] text-muted-foreground">{dateTimeShort(m.convocation.at)}</span>
                            </span>
                          : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="py-2 pr-2">{m.reminders || "—"}</td>
                      <td className="py-2 pr-2">
                        {m.response ? RESPONSE_LABELS[m.response] : <span className="text-muted-foreground">—</span>}
                        {m.questions > 0 && <span className="block text-[11px] text-muted-foreground">{m.questions} question(s)</span>}
                      </td>
                      <td className="py-2 pr-2">
                        {m.proxy_given_to ? `→ ${m.proxy_given_to}` : ""}
                        {m.proxies_held > 0 && <span className="block text-[11px]">porte {m.proxies_held} voix</span>}
                        {!m.proxy_given_to && !m.proxies_held && <span className="text-muted-foreground">—</span>}
                      </td>
                      {isAdmin && (
                        <td className="py-2">
                          <Btn small icon={MessageCircle} onClick={() => openWhatsApp(m)}
                            disabled={busy || !proxySettings || !m.invitation_id || m.link_revoked || r.status !== "convened" || isTest || blockedBySignature}
                            title={!m.has_phone ? "Pas de numéro de téléphone" : `${SEND_KIND_LABELS[kind]} par WhatsApp`}>
                            WhatsApp
                          </Btn>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Questions écrites au Bureau" subtitle="Posées par les membres depuis leur page personnelle, jusqu'au début de l'assemblée.">
        {questions.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune question pour l'instant.</p>
        ) : (
          <ul className="space-y-2">
            {questions.map((q) => (
              <li key={q.id} className="rounded-xl border border-border p-3">
                <p className="text-xs text-muted-foreground">{q.member_name || "[membre supprimé]"} · {dateTimeShort(q.created_at)}</p>
                <p className="text-sm whitespace-pre-wrap mt-1">{q.question}</p>
                {q.status === "handled" ? (
                  <p className="text-xs text-green-700 mt-1">
                    Traitée le {dateTimeShort(q.handled_at)} par {q.handled_by_email}{q.handled_note ? ` — ${q.handled_note}` : ""}
                  </p>
                ) : (
                  <div className="mt-2"><Btn small onClick={() => setNoteFor(q)} disabled={busy}>Marquer comme traitée</Btn></div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Documents publiés sur la page des membres"
        subtitle="Seuls les documents validés peuvent être publiés. Un document rouvert disparaît de la page jusqu'à sa nouvelle validation.">
        {docs.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun document (onglet Préparer → Documents).</p>
        ) : (
          <ul className="divide-y divide-border">
            {docs.map((d) => (
              <li key={d.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  {d.title}
                  <span className="block text-[11px] text-muted-foreground">
                    {d.status === "validated" ? "Validé" : "Brouillon"}
                    {d.shared_with_members && d.status === "validated" ? " · visible par les membres" : ""}
                    {d.shared_with_members && d.status !== "validated" ? " · publication suspendue (rouvert)" : ""}
                  </span>
                </span>
                {isAdmin && (
                  <Btn small onClick={() => toggleShare(d)} disabled={busy || (!d.shared_with_members && d.status !== "validated")}>
                    {d.shared_with_members ? "Retirer" : "Publier"}
                  </Btn>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Preuve de convocation"
        subtitle="Pour chaque membre : date, canal et résultat de chaque envoi. Un envoi WhatsApp est « déclaré envoyé par {nom} » : le site ne peut pas le vérifier.">
        <div className="flex flex-wrap gap-2">
          <Btn icon={Printer} onClick={() => exportProof("print")}>Imprimer</Btn>
          <Btn icon={Download} onClick={() => exportProof("csv")}>Exporter (CSV)</Btn>
        </div>
      </Panel>

      {confirm && (
        <Modal title={`${SEND_KIND_LABELS[kind]} par e-mail`} onClose={() => setConfirm(false)}>
          <p className="text-sm">
            {selected.size} membre(s) vont recevoir un e-mail avec leur lien personnel. Chaque envoi est enregistré dans la
            preuve de convocation. Plafond : 300 e-mails par jour, partagé avec les procurations.
          </p>
          <p className="text-sm text-muted-foreground mt-2">
            Les envois réels restent bloqués par le serveur tant que le Bureau ne les a pas autorisés.
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <Btn onClick={() => setConfirm(false)}>Annuler</Btn>
            <Btn tone="primary" icon={Send} onClick={sendEmails} disabled={busy}>Envoyer</Btn>
          </div>
        </Modal>
      )}

      {testOpen && (
        <Modal title={`E-mail de test — ${SEND_KIND_LABELS[kind]}`} onClose={() => setTestOpen(false)}>
          <p className="text-sm mb-3">
            Un seul e-mail, envoyé uniquement à l'adresse de ton compte admin. Les membres ne reçoivent rien.
          </p>
          <LabeledField label="Lien inclus" hint="Avec un lien réel, tu peux ouvrir la page telle que ce membre la verra (sans rien enregistrer).">
            <select value={testInvitation} onChange={(e) => setTestInvitation(e.target.value)}
              className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm">
              <option value="">Lien masqué (modèle seulement)</option>
              {members.filter((m) => m.invitation_id && !m.link_revoked).map((m) => (
                <option key={m.invitation_id} value={m.invitation_id}>Lien réel de {m.name}</option>
              ))}
            </select>
          </LabeledField>
          <div className="flex justify-end gap-2 mt-4">
            <Btn onClick={() => setTestOpen(false)}>Annuler</Btn>
            <Btn tone="primary" icon={Mail} onClick={sendTest} disabled={busy}>Envoyer le test</Btn>
          </div>
        </Modal>
      )}

      {wa && (
        <Modal title={`WhatsApp — ${wa.member.name}`} onClose={() => setWa(null)}>
          <p className="text-sm text-muted-foreground mb-2">
            Numéro : {wa.member.phone || "aucun"}
            {wa.member.phone && !toWhatsAppNumber(wa.member.phone) ? " (inutilisable)" : ""}
          </p>
          <textarea readOnly value={wa.text} rows={10}
            className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm" aria-label="Message préparé" />
          <div className="flex flex-wrap justify-end gap-2 mt-4">
            <Btn onClick={() => navigator.clipboard.writeText(wa.text).then(() => toast.success("Message copié"))}>Copier</Btn>
            {waUrl && (
              <a href={waUrl} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 h-9 px-3 text-sm rounded-lg font-medium border border-border bg-background hover:bg-muted">
                <ExternalLink className="w-4 h-4" aria-hidden="true" /> Ouvrir WhatsApp
              </a>
            )}
            <Btn tone="primary" onClick={declareWhatsApp} disabled={busy}>J'ai envoyé le message</Btn>
          </div>
          <p className="text-[11px] text-muted-foreground mt-2">
            « J'ai envoyé le message » inscrit dans la preuve : « déclaré envoyé par » ton nom, à cette date.
          </p>
        </Modal>
      )}

      {noteFor && (
        <Modal title="Marquer la question comme traitée" onClose={() => setNoteFor(null)}>
          <form onSubmit={(e) => { e.preventDefault(); handleQuestion(new FormData(e.currentTarget).get("note")); }}>
            <p className="text-sm text-muted-foreground mb-3 whitespace-pre-wrap">{noteFor.question}</p>
            <LabeledField label="Note interne (facultative, invisible pour le membre)">
              <textarea name="note" rows={3} maxLength={1000}
                className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm" />
            </LabeledField>
            <div className="flex justify-end gap-2 mt-4">
              <Btn onClick={() => setNoteFor(null)}>Annuler</Btn>
              <Btn type="submit" tone="primary" disabled={busy}>Confirmer</Btn>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
