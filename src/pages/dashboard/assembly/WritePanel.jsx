// Onglet « Rédiger » (lot 5) : procès-verbal (ou PV de carence) généré depuis
// la séance, circuit brouillon → relecture → validé → signé, extraits de PV,
// registre des décisions et rapport interne. Les documents réutilisent ceux
// du lot 1 (versions en ajout seul, sources sous chaque chiffre).

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { FilePlus2, ListChecks, Loader2, Printer, RefreshCw } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { openDoc } from "../../../lib/documentGenerators";
import { inp } from "../shared.jsx";
import { TO_COMPLETE, assemblySubtitle, escapeHtml, formatShortDay, printShell } from "../../../lib/assembly";
import { buildInternalReportDraft, buildMinutesDraft, buildMinutesExtractHtml, finalVote } from "../../../lib/assemblyReports";
import { Btn, LabeledField, Panel, callRpc, must } from "./ui.jsx";
import { DocStatus, DocumentEditor } from "./DocumentsPanel.jsx";
import { createReportDocument, fetchReportInputs, sessionFinished, useReportData } from "./reportData.js";

const TASK_STATUS = { todo: "À faire", doing: "En cours", done: "Fait" };

export default function WritePanel({ assembly, meta, rules, budget, isAdmin, onChanged }) {
  const { data, error, reload } = useReportData(assembly.id);
  const [openId, setOpenId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [extractId, setExtractId] = useState("");

  const docOf = (kind) => (data?.docs || []).find((d) => d.kind === kind) || null;

  // Brouillons recalculés à partir de données fraîches
  const builders = useMemo(() => ({
    minutes: async () => {
      const x = await fetchReportInputs(assembly.id);
      return buildMinutesDraft({ assembly, ...x });
    },
    internal_report: async () => {
      const x = await fetchReportInputs(assembly.id);
      return buildInternalReportDraft({ assembly, rules, budget, ...x });
    },
  }), [assembly, rules, budget]);

  if (error) return <Panel title="Rédiger"><p className="text-sm text-red-700" role="alert">{error}</p></Panel>;
  if (!data) {
    return <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</div>;
  }

  const finished = sessionFinished(data.state);
  const noQuorum = data.state?.session?.outcome === "no_quorum";
  const minutes = docOf("minutes");
  const internal = docOf("internal_report");
  const chair = (data.state?.roles || []).find((r) => r.role === "chair")?.person_name;
  const signature = minutes?.status === "signed"
    ? [...data.signatures].reverse().find((s) => s.version === minutes.current_version)
    : null;

  async function create(kind, title) {
    setBusy(true);
    try {
      const draft = await builders[kind]();
      const doc = await createReportDocument(assembly.id, kind, title, draft);
      toast.success("Brouillon créé depuis la séance");
      await reload();
      setOpenId(doc.id);
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function createDecisions() {
    setBusy(true);
    try {
      const out = await callRpc("assembly_create_decision_actions", { p_assembly_id: assembly.id });
      toast.success(out.created ? `${out.created} action(s) ajoutée(s) au registre` : "Le registre est déjà à jour");
      await reload();
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function patchTask(id, values) {
    try {
      await must(supabase.from("assembly_tasks").update(values).eq("id", id));
      await reload();
      onChanged?.();
    } catch (e) { toast.error(e.message); }
  }

  function printExtract() {
    const resolution = (data.state?.resolutions || []).find((r) => r.id === extractId);
    if (!resolution || !signature) return;
    openDoc(buildMinutesExtractHtml({ assembly, state: data.state, resolution, signature }),
      `extrait-pv-resolution-${resolution.numero}.html`);
  }

  function printRegister() {
    const rows = data.decisions.map((t) => `<tr><td>${escapeHtml(t.title)}</td><td>${escapeHtml(t.owner || TO_COMPLETE)}</td>
      <td>${escapeHtml(formatShortDay(t.due_date))}</td><td>${escapeHtml(TASK_STATUS[t.status])}</td></tr>`).join("");
    openDoc(printShell("Registre des décisions", assemblySubtitle(assembly),
      rows ? `<table><tr><th>Décision</th><th>Responsable</th><th>Échéance</th><th>État</th></tr>${rows}</table>`
        : "<p>Aucune décision enregistrée.</p>"), "registre-des-decisions.html");
  }

  const adopted = (data.state?.resolutions || []).filter((r) => finalVote(r)?.adopted);

  return (
    <div className="space-y-4">
      <Panel title={noQuorum ? "Procès-verbal de carence" : "Procès-verbal"}
        subtitle="Généré depuis la séance : convocation, présents, représentés, absents, quorum, débats, texte exact des résolutions, résultats et clôture. Le secrétaire relit et complète."
        actions={<Btn small icon={RefreshCw} onClick={reload} disabled={busy}>Actualiser</Btn>}>
        {!finished ? (
          <p className="text-sm text-muted-foreground">Disponible une fois la séance close (onglet « Tenir »).</p>
        ) : !minutes ? (
          <Btn icon={FilePlus2} tone="primary" onClick={() => create("minutes", noQuorum ? "Procès-verbal de carence" : "Procès-verbal")} disabled={busy}>
            {noQuorum ? "Générer le PV de carence" : "Générer le PV"}
          </Btn>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm"><strong>{minutes.title}</strong> · v{minutes.current_version} · <DocStatus status={minutes.status} /></span>
            <Btn small onClick={() => setOpenId(minutes.id)}>Ouvrir</Btn>
          </div>
        )}
        <ol className="mt-3 text-xs text-muted-foreground list-decimal pl-5 space-y-0.5">
          <li>Brouillon : le secrétaire résume les débats et remplace chaque « {TO_COMPLETE} ».</li>
          <li>« Envoyer en relecture » : le Bureau relit ; les corrections restent possibles.</li>
          <li>Un admin valide : le texte est figé (refusé s'il reste « {TO_COMPLETE} »).</li>
          <li>Après signature de l'exemplaire imprimé, un admin enregistre la signature : le PV est verrouillé et l'assemblée passe au statut « PV signé ».</li>
          <li>Une correction après signature crée une nouvelle version ; l'ancienne reste visible.</li>
        </ol>
      </Panel>

      {!noQuorum && (
        <Panel title="Extraits de PV" subtitle="Une résolution, certifiée conforme au PV signé (par exemple pour la banque).">
          {!signature ? (
            <p className="text-sm text-muted-foreground">Disponible une fois le PV signé.</p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <LabeledField label="Résolution">
                <select className={inp} value={extractId} onChange={(e) => setExtractId(e.target.value)}>
                  <option value="">Choisir…</option>
                  {(data.state?.resolutions || []).map((r) => <option key={r.id} value={r.id}>n° {r.numero} — {r.libelle}</option>)}
                </select>
              </LabeledField>
              <Btn icon={Printer} onClick={printExtract} disabled={!extractId}>Imprimer l'extrait</Btn>
            </div>
          )}
        </Panel>
      )}

      {!noQuorum && (
        <Panel title="Registre des décisions"
          subtitle="Chaque résolution adoptée devient une action : responsable, échéance et état. Les actions apparaissent aussi dans le rétroplanning.">
          <div className="flex flex-wrap gap-2 mb-3">
            <Btn icon={ListChecks} tone="primary" onClick={createDecisions} disabled={busy || !finished || adopted.length === 0}
              title={adopted.length === 0 ? "Aucune résolution adoptée" : undefined}>
              Créer les actions des résolutions adoptées ({adopted.length})
            </Btn>
            <Btn icon={Printer} onClick={printRegister} disabled={data.decisions.length === 0}>Imprimer le registre</Btn>
          </div>
          {data.decisions.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune action pour l'instant.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b border-border">
                    <th className="py-2 pr-2">Décision</th><th className="py-2 pr-2">Responsable</th>
                    <th className="py-2 pr-2">Échéance</th><th className="py-2">État</th>
                  </tr>
                </thead>
                <tbody>
                  {data.decisions.map((t) => <DecisionRow key={t.id} task={t} onPatch={patchTask} />)}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      <Panel title="Rapport interne" subtitle="Pour le Bureau : participation, délais, coût, incidents, leçons pour la prochaine fois.">
        {!finished ? (
          <p className="text-sm text-muted-foreground">Disponible une fois la séance close.</p>
        ) : !internal ? (
          <Btn icon={FilePlus2} onClick={() => create("internal_report", "Rapport interne")} disabled={busy}>Générer le rapport interne</Btn>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm"><strong>{internal.title}</strong> · v{internal.current_version} · <DocStatus status={internal.status} /></span>
            <Btn small onClick={() => setOpenId(internal.id)}>Ouvrir</Btn>
          </div>
        )}
      </Panel>

      {openId && (
        <DocumentEditor documentId={openId} assembly={assembly} meta={meta} rules={rules} tasks={[]} isAdmin={isAdmin}
          buildDraft={builders[(data.docs.find((d) => d.id === openId) || {}).kind]}
          signer={{ name: chair || "", title: "Président·e de séance" }}
          onClose={() => { setOpenId(null); reload(); onChanged?.(); }} />
      )}
    </div>
  );
}

function DecisionRow({ task, onPatch }) {
  const [owner, setOwner] = useState(task.owner || "");
  return (
    <tr className="border-b border-border/60 align-top">
      <td className="py-2 pr-2">{task.title}</td>
      <td className="py-2 pr-2">
        <input className={`${inp} w-40`} value={owner} aria-label={`Responsable — ${task.title}`}
          onChange={(e) => setOwner(e.target.value)}
          onBlur={() => owner !== (task.owner || "") && onPatch(task.id, { owner: owner.trim() || null })} />
      </td>
      <td className="py-2 pr-2">
        <input type="date" className={`${inp} w-36`} value={task.due_date} aria-label={`Échéance — ${task.title}`}
          onChange={(e) => e.target.value && onPatch(task.id, { due_date: e.target.value, manual_due: true })} />
      </td>
      <td className="py-2">
        <select className={`${inp} w-28`} value={task.status} aria-label={`État — ${task.title}`}
          onChange={(e) => onPatch(task.id, { status: e.target.value, done_at: e.target.value === "done" ? new Date().toISOString() : null })}>
          {Object.entries(TASK_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </td>
    </tr>
  );
}
