// Documents de l'assemblée : brouillon prérempli depuis la base (avec la
// source et la date d'extraction de chaque chiffre), versions en ajout seul,
// validation par un admin (refusée s'il reste « [À compléter] »), puis figé.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, FilePlus2, History, Lock, Printer, RefreshCw, Save, Unlock } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { openDoc } from "../../../lib/documentGenerators";
import { inp } from "../shared.jsx";
import {
  DOC_KIND_LABELS, TO_COMPLETE, assemblySubtitle, buildDocumentDraft, countToComplete, markdownToHtml, printShell,
} from "../../../lib/assembly";
import { Btn, LabeledField, Modal, Panel, ReasonModal, callRpc, must } from "./ui.jsx";

// Données lues pour préremplir les documents (lecture seule, staff)
async function loadSourceData(assemblyId) {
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
            {Object.entries(DOC_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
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
                {d.status === "validated"
                  ? <span className="text-xs text-emerald-700"><Lock className="inline w-3 h-3" /> validé</span>
                  : <span className="text-xs text-amber-700">brouillon</span>}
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

function DocumentEditor({ documentId, assembly, meta, rules, tasks, isAdmin, onClose }) {
  const [doc, setDoc] = useState(null);
  const [versions, setVersions] = useState([]);
  const [viewVersion, setViewVersion] = useState(null);
  const [content, setContent] = useState("");
  const [sources, setSources] = useState([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reopen, setReopen] = useState(false);

  const load = useCallback(async () => {
    const [d, v] = await Promise.all([
      supabase.from("assembly_documents").select("*").eq("id", documentId).single(),
      supabase.from("assembly_document_versions").select("*").eq("document_id", documentId).order("version", { ascending: false }),
    ]);
    if (d.error || v.error) { toast.error((d.error || v.error).message); return; }
    setDoc(d.data);
    setVersions(v.data || []);
    const last = (v.data || [])[0];
    setViewVersion(last?.version ?? null);
    setContent(last?.content ?? "");
    setSources(last?.sources ?? []);
  }, [documentId]);
  useEffect(() => { load(); }, [load]);

  if (!doc) return <Modal title="Document" onClose={onClose}><p className="text-sm">Chargement…</p></Modal>;

  const frozen = doc.status === "validated";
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
      const data = await loadSourceData(assembly.id);
      const draft = buildDocumentDraft(doc.kind, { assembly, meta, rules, tasks, ...data });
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
        {frozen && <span className="text-xs text-emerald-700"><Lock className="inline w-3 h-3" /> Validé le {new Date(doc.validated_at).toLocaleDateString("fr-FR")} par {doc.validated_email}</span>}
      </div>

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
        {isAdmin && !frozen && (
          <Btn icon={CheckCircle2} onClick={validate} disabled={busy || dirty || todo > 0}
            title={dirty ? "Enregistre d'abord tes modifications" : todo > 0 ? `Il reste des « ${TO_COMPLETE} »` : undefined}>
            Valider et figer
          </Btn>
        )}
        {isAdmin && frozen && <Btn icon={Unlock} onClick={() => setReopen(true)}>Rouvrir (motif)</Btn>}
      </div>
      {reopen && <ReasonModal title="Rouvrir le document" busy={busy}
        text="Le document redevient modifiable. La version validée reste visible dans l'historique."
        onCancel={() => setReopen(false)} onConfirm={doReopen} />}
    </Modal>
  );
}
