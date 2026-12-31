// Documents de l'assemblée : brouillon prérempli depuis la base (avec la
// source et la date d'extraction de chaque chiffre), versions en ajout seul,
// validation par un admin (refusée s'il reste « [À compléter] »), puis figé.
// Lot 5 : circuit brouillon → relecture → validé → signé (PV). Un PV signé
// se corrige par une nouvelle version : l'ancienne reste visible.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, FilePlus2, History, Lock, PenLine, Printer, RefreshCw, Save, Send, Unlock } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { openDoc } from "../../../lib/documentGenerators";
import { inp } from "../shared.jsx";
import {
  DOC_KIND_LABELS, DOC_STATUS_LABELS, PREPARE_DOC_KINDS, TO_COMPLETE, assemblySubtitle, buildDocumentDraft,
  countToComplete, markdownToHtml, printShell, todayLome,
} from "../../../lib/assembly";
import { Btn, LabeledField, Modal, Panel, ReasonModal, callRpc, must } from "./ui.jsx";

// Données lues pour préremplir les documents (lecture seule, staff)
export async function loadSourceData(assemblyId) {
  const [events, articles, galleries, transactions, mandates, members, resolutions] = await Promise.all([
    supabase.from("evenements").select("titre, date, lieu, statut"),
    supabase.from("articles").select("id, statut"),
    supabase.from("galeries").select("id"),
    supabase.from("tresorerie_transactions").select("type, montant, date, annee"),
    supabase.from("mandats").select("poste, member_id, actif, date_debut, date_fin"),
    supabase.from("members").select("id, nom").eq("status", "validated"),
    supabase.from("assemblee_resolutions").select("*").eq("assemblee_id", assemblyId).order("numero"),
  ]);
  const failed = [events, articles, galleries, transactions, mandates, members, resolutions].find((r) => r.error);
  if (failed) throw new Error(failed.error.message);
  return {
    events: events.data, articles: articles.data, galleries: galleries.data, transactions: transactions.data,
    mandates: mandates.data, members: members.data, resolutions: resolutions.data,
  };
}

export function DocumentsPanel({ assembly, meta, rules, tasks, isAdmin }) {
  const [docs, setDocs] = useState(null);
  const [kind, setKind] = useState("framing");
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("assembly_documents").select("*")
      .eq("assembly_id", assembly.id).order("created_at");
    if (error) toast.error(error.message); else setDocs(data || []);
  }, [assembly.id]);
  useEffect(() => { load(); }, [load]);

  async function create() {
    setBusy(true);
    try {
      const data = await loadSourceData(assembly.id);
      const draft = buildDocumentDraft(kind, { assembly, meta, rules, tasks, ...data });
      const base = DOC_KIND_LABELS[kind];
      const sameKind = (docs || []).filter((d) => d.title === base || d.title.startsWith(`${base} (`)).length;
      const title = sameKind ? `${base} (${sameKind + 1})` : base;
      const [doc] = await must(supabase.from("assembly_documents")
        .insert({ assembly_id: assembly.id, kind, title }).select());
      await must(supabase.from("assembly_document_versions").insert({
        document_id: doc.id, content: draft.content, sources: draft.sources, note: "Brouillon prérempli",
      }));
      toast.success("Brouillon créé");
      await load();
      setOpenId(doc.id);
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  return (
    <Panel title="Documents" subtitle="Chaque document s'ouvre prérempli, reste modifiable et garde toutes ses versions.">
      <div className="flex flex-wrap gap-2 items-end mb-4">
        <LabeledField label="Nouveau document">
          <select className={inp} value={kind} onChange={(e) => setKind(e.target.value)}>
            {PREPARE_DOC_KINDS.map((k) => <option key={k} value={k}>{DOC_KIND_LABELS[k]}</option>)}
          </select>
        </LabeledField>
        <Btn icon={FilePlus2} tone="primary" onClick={create} disabled={busy}>Créer le brouillon</Btn>
      </div>
      <p className="text-[11px] text-muted-foreground mb-3">
        Le dossier docs/assemblees/2027/ n'existe pas encore dans le projet : dès que tu y déposes tes rapports, je les reprends au lieu de ces trames.
      </p>
      {!docs ? <p className="text-sm">Chargement…</p> : docs.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun document pour l'instant.</p>
      ) : (
        <ul className="divide-y divide-border">
          {docs.map((d) => (
            <li key={d.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">
                <strong>{d.title}</strong>
                <span className="text-xs text-muted-foreground"> · v{d.current_version} · </span>
                <DocStatus status={d.status} />
              </span>
              <Btn small onClick={() => setOpenId(d.id)}>Ouvrir</Btn>
            </li>
          ))}
        </ul>
      )}
      {openId && (
        <DocumentEditor documentId={openId} assembly={assembly} meta={meta} rules={rules} tasks={tasks}
          isAdmin={isAdmin} onClose={() => { setOpenId(null); load(); }} />
      )}
    </Panel>
  );
}

// Pastille d'état d'un document
export function DocStatus({ status }) {
  const label = DOC_STATUS_LABELS[status] || status;
  if (status === "validated" || status === "signed") {
    return <span className="text-xs text-emerald-700"><Lock className="inline w-3 h-3" aria-hidden="true" /> {label}</span>;
  }
  return <span className={`text-xs ${status === "review" ? "text-blue-700" : "text-amber-700"}`}>{label}</span>;
}

// buildDraft (facultatif) : fonction async renvoyant { content, sources },
// pour « Recalculer depuis la base » (lot 5 : PV, comptes rendus…).
// signer (facultatif) : { name, title } proposé pour la signature du PV.
export function DocumentEditor({ documentId, assembly, meta, rules, tasks, isAdmin, onClose, buildDraft, signer }) {
  const [doc, setDoc] = useState(null);
  const [signatures, setSignatures] = useState([]);
  const [signOpen, setSignOpen] = useState(false);
  const [correct, setCorrect] = useState(false);
  const [versions, setVersions] = useState([]);
  const [viewVersion, setViewVersion] = useState(null);
  const [content, setContent] = useState("");
  const [sources, setSources] = useState([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reopen, setReopen] = useState(false);

  const load = useCallback(async () => {
    const [d, v, sg] = await Promise.all([
      supabase.from("assembly_documents").select("*").eq("id", documentId).single(),
      supabase.from("assembly_document_versions").select("*").eq("document_id", documentId).order("version", { ascending: false }),
      supabase.from("assembly_document_signatures").select("*").eq("document_id", documentId).order("recorded_at"),
    ]);
    if (d.error || v.error) { toast.error((d.error || v.error).message); return; }
    setDoc(d.data);
    setSignatures(sg.data || []);
    setVersions(v.data || []);
    const last = (v.data || [])[0];
    setViewVersion(last?.version ?? null);
    setContent(last?.content ?? "");
    setSources(last?.sources ?? []);
  }, [documentId]);
  useEffect(() => { load(); }, [load]);

  if (!doc) return <Modal title="Document" onClose={onClose}><p className="text-sm">Chargement…</p></Modal>;

  const frozen = doc.status === "validated" || doc.status === "signed";
  const latest = versions[0];
  const shown = versions.find((v) => v.version === viewVersion) || latest;
  const isLatest = shown?.version === latest?.version;
  const dirty = isLatest && content !== (latest?.content ?? "");
  const todo = countToComplete(content);

  function pickVersion(n) {
    const v = versions.find((x) => x.version === Number(n));
    setViewVersion(v.version);
    setContent(v.content);
    setSources(v.sources || []);
  }

  async function saveVersion() {
    setBusy(true);
    try {
      await must(supabase.from("assembly_document_versions").insert({
        document_id: doc.id, content, sources, note: note.trim() || null,
      }));
      setNote("");
      toast.success("Nouvelle version enregistrée");
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function regenerate() {
    setBusy(true);
    try {
      let draft;
      if (buildDraft) draft = await buildDraft();
      else {
        const data = await loadSourceData(assembly.id);
        draft = buildDocumentDraft(doc.kind, { assembly, meta, rules, tasks, ...data });
      }
      setContent(draft.content);
      setSources(draft.sources);
      toast.info("Brouillon recalculé depuis la base : enregistre-le pour en faire une nouvelle version.");
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function validate() {
    setBusy(true);
    try {
      const out = await callRpc("assembly_admin_validate_document", { p_document_id: doc.id });
      if (out?.ok === false) {
        toast.error(out.code === "TO_COMPLETE_LEFT"
          ? `Il reste ${out.count} « ${TO_COMPLETE} » dans la dernière version enregistrée.`
          : "Enregistre d'abord une version.");
        return;
      }
      toast.success(`Version ${out.version} validée et figée`);
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function doReopen(reason) {
    setBusy(true);
    try {
      await callRpc("assembly_admin_reopen_document", { p_document_id: doc.id, p_reason: reason });
      setReopen(false);
      toast.success("Document rouvert : la version validée reste dans l'historique");
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function submitReview() {
    setBusy(true);
    try {
      const out = await callRpc("assembly_document_submit_review", { p_document_id: doc.id });
      if (out?.ok === false) { toast.error("Enregistre d'abord une version."); return; }
      toast.success("Document envoyé en relecture");
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function doSign(form) {
    setBusy(true);
    try {
      const out = await callRpc("assembly_admin_sign_document", {
        p_document_id: doc.id, p_signer_name: form.name, p_signer_title: form.title, p_signed_on: form.date,
      });
      setSignOpen(false);
      toast.success(`PV signé (version ${out.version}) : il est verrouillé`);
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function doCorrect(reason) {
    setBusy(true);
    try {
      await callRpc("assembly_admin_correct_document", { p_document_id: doc.id, p_reason: reason });
      setCorrect(false);
      toast.success("Correction ouverte : la version signée reste dans l'historique");
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  function print() {
    openDoc(printShell(doc.title, assemblySubtitle(assembly), markdownToHtml(content)), `${doc.title}.html`);
  }

  return (
    <Modal title={doc.title} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <History className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
        <select className={`${inp} w-auto`} value={viewVersion ?? ""} onChange={(e) => pickVersion(e.target.value)} aria-label="Version affichée">
          {versions.map((v) => (
            <option key={v.id} value={v.version}>
              v{v.version} · {new Date(v.created_at).toLocaleString("fr-FR", { timeZone: "UTC" })} UTC · {v.created_by_email || "?"}{v.note ? ` · ${v.note}` : ""}
            </option>
          ))}
        </select>
        <DocStatus status={doc.status} />
        {frozen && doc.validated_at && <span className="text-xs text-muted-foreground">Validé le {new Date(doc.validated_at).toLocaleDateString("fr-FR")} par {doc.validated_email}</span>}
      </div>
      {signatures.length > 0 && (
        <ul className="mb-3 text-xs space-y-0.5" aria-label="Signatures">
          {signatures.map((s) => (
            <li key={s.id} className={s.version === doc.current_version && doc.status === "signed" ? "text-emerald-700" : "text-muted-foreground"}>
              <PenLine className="inline w-3 h-3" aria-hidden="true" /> Version {s.version} signée le {new Date(`${s.signed_on}T00:00:00Z`).toLocaleDateString("fr-FR", { timeZone: "UTC" })} par {s.signer_name}, {s.signer_title}
              {!(s.version === doc.current_version && doc.status === "signed") && " (remplacée par une correction)"}
            </li>
          ))}
        </ul>
      )}

      <textarea className="w-full min-h-[22rem] px-3 py-2 rounded-lg border border-border bg-background text-sm font-mono"
        value={content} onChange={(e) => setContent(e.target.value)} readOnly={frozen || !isLatest} aria-label="Contenu du document" />
      <p className="text-[11px] text-muted-foreground mt-1">
        Mise en forme : « # Titre », « ## Sous-titre », « - élément de liste », « **gras** », tableaux « | a | b | ».
        {todo > 0 && <span className="text-amber-700"> · {todo} « {TO_COMPLETE} » restant(s)</span>}
      </p>

      <h4 className="text-sm font-semibold mt-4 mb-1">Sources des chiffres</h4>
      {sources.length === 0 ? <p className="text-xs text-muted-foreground">Aucun chiffre tiré de la base dans ce document.</p> : (
        <table className="w-full text-xs">
          <thead><tr className="text-left text-muted-foreground"><th className="pr-2">Donnée</th><th className="pr-2">Valeur</th><th className="pr-2">Source</th><th>Extrait le</th></tr></thead>
          <tbody>{sources.map((s, i) => (
            <tr key={i} className="border-t border-border"><td className="pr-2">{s.label}</td><td className="pr-2">{s.value}</td><td className="pr-2">{s.source}</td>
              <td>{new Date(s.extracted_at).toLocaleString("fr-FR", { timeZone: "UTC" })} UTC</td></tr>
          ))}</tbody>
        </table>
      )}

      <div className="flex flex-wrap gap-2 mt-4 items-end">
        {!frozen && isLatest && (
          <>
            <LabeledField label="Note de version (facultatif)">
              <input className={`${inp} w-56`} value={note} onChange={(e) => setNote(e.target.value)} />
            </LabeledField>
            <Btn icon={Save} tone="primary" onClick={saveVersion} disabled={busy || !dirty}>Enregistrer une nouvelle version</Btn>
            <Btn icon={RefreshCw} onClick={regenerate} disabled={busy}>Recalculer depuis la base</Btn>
          </>
        )}
        <Btn icon={Printer} onClick={print}>Aperçu / imprimer</Btn>
        {!frozen && doc.status === "draft" && (
          <Btn icon={Send} onClick={submitReview} disabled={busy || dirty || versions.length === 0}
            title={dirty ? "Enregistre d'abord tes modifications" : undefined}>
            Envoyer en relecture
          </Btn>
        )}
        {isAdmin && !frozen && (
          <Btn icon={CheckCircle2} onClick={validate} disabled={busy || dirty || todo > 0}
            title={dirty ? "Enregistre d'abord tes modifications" : todo > 0 ? `Il reste des « ${TO_COMPLETE} »` : undefined}>
            Valider et figer
          </Btn>
        )}
        {isAdmin && doc.status === "validated" && <Btn icon={Unlock} onClick={() => setReopen(true)}>Rouvrir (motif)</Btn>}
        {isAdmin && doc.status === "validated" && doc.kind === "minutes" && (
          <Btn icon={PenLine} tone="primary" onClick={() => setSignOpen(true)}>Enregistrer la signature</Btn>
        )}
        {isAdmin && doc.status === "signed" && <Btn icon={Unlock} onClick={() => setCorrect(true)}>Corriger le PV signé (motif)</Btn>}
      </div>
      {signOpen && <SignModal signer={signer} busy={busy} onCancel={() => setSignOpen(false)} onConfirm={doSign} />}
      {correct && <ReasonModal title="Corriger le PV signé" busy={busy}
        text="Le PV redevient un brouillon. La correction sera une nouvelle version, à revalider et resigner. La version signée et sa signature restent visibles dans l'historique."
        onCancel={() => setCorrect(false)} onConfirm={doCorrect} />}
      {reopen && <ReasonModal title="Rouvrir le document" busy={busy}
        text="Le document redevient modifiable. La version validée reste visible dans l'historique."
        onCancel={() => setReopen(false)} onConfirm={doReopen} />}
    </Modal>
  );
}

// Signature du PV : le site n'appose pas de signature. Il enregistre qui a
// signé l'exemplaire papier (ou la version signée hors du site), et quand.
function SignModal({ signer, busy, onCancel, onConfirm }) {
  const [form, setForm] = useState({
    name: signer?.name && signer.name !== TO_COMPLETE ? signer.name : "",
    title: signer?.title || "",
    date: todayLome(),
  });
  const ok = form.name.trim().length >= 2 && form.title.trim().length >= 2 && form.date && form.date <= todayLome();
  return (
    <Modal title="Enregistrer la signature du PV" onClose={onCancel}>
      <p className="text-sm mb-3">
        Imprime la version validée, fais-la signer, puis enregistre ici qui l'a signée. Le PV est alors verrouillé et
        l'assemblée passe au statut « PV signé ».
      </p>
      <div className="grid gap-3">
        <LabeledField label="Nom du signataire">
          <input className={inp} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </LabeledField>
        <LabeledField label="Qualité" hint="Par exemple : Président·e de séance">
          <input className={inp} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </LabeledField>
        <LabeledField label="Date de signature">
          <input type="date" className={inp} value={form.date} max={todayLome()} onChange={(e) => setForm({ ...form, date: e.target.value })} />
        </LabeledField>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <Btn onClick={onCancel}>Annuler</Btn>
        <Btn tone="primary" icon={PenLine} onClick={() => onConfirm(form)} disabled={busy || !ok}>Enregistrer la signature</Btn>
      </div>
    </Modal>
  );
}
