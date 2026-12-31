// Espace d'une assemblée : en-tête (date, compte à rebours, prochaine
// échéance, alertes, avancement) et cinq onglets Préparer → Restituer.
// Lots 1 à 3 : « Préparer », « Convoquer » et « Tenir » sont livrés ; les autres onglets annoncent leur lot.

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowLeft, Loader2, PlayCircle, Printer } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { useLocalAuth } from "../../../lib/LocalAuth";
import { openDoc } from "../../../lib/documentGenerators";
import {
  PHASE_TABS, STATUS_LABELS, assemblyTitle, buildAlerts, buildRescueKitHtml, daysBetween, formatDay,
  lomeAndZurich, nextDeadline, progressOf, todayLome,
} from "../../../lib/assembly";
import { Btn, Panel, callRpc } from "./ui.jsx";
import { AgendaPanel, BudgetPanel, FramePanel, PlanningPanel, ResolutionsPanel, RulesPanel } from "./PreparePanels.jsx";
import { DocumentsPanel } from "./DocumentsPanel.jsx";
import ConvenePanel from "./ConvenePanel.jsx";
import SessionPanel from "./SessionPanel.jsx";

const PREP_SECTIONS = [
  { key: "frame", label: "Cadre et statut" },
  { key: "rules", label: "Règles" },
  { key: "planning", label: "Rétroplanning" },
  { key: "agenda", label: "Ordre du jour" },
  { key: "resolutions", label: "Résolutions" },
  { key: "documents", label: "Documents" },
  { key: "budget", label: "Budget" },
];

export default function AssemblyWorkspace({ assemblyId, onBack }) {
  const { session } = useLocalAuth();
  const isAdmin = session?.role === "admin";
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState("prepare");
  const [section, setSection] = useState("frame");
  const [initTest, setInitTest] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const [a, meta, rules, tasks, agenda, resolutions, budget, transactions, proxyList] = await Promise.all([
      supabase.from("assemblees").select("*").eq("id", assemblyId).single(),
      supabase.from("assembly_meta").select("*").eq("assembly_id", assemblyId).maybeSingle(),
      supabase.from("assembly_rules").select("*").eq("assembly_id", assemblyId).maybeSingle(),
      supabase.from("assembly_tasks").select("*").eq("assembly_id", assemblyId),
      supabase.from("assembly_agenda_items").select("*").eq("assembly_id", assemblyId).order("position"),
      supabase.from("assemblee_resolutions").select("*").eq("assemblee_id", assemblyId).order("numero"),
      supabase.from("assembly_budget_lines").select("*").eq("assembly_id", assemblyId).order("created_at"),
      supabase.from("tresorerie_transactions").select("id, date, libelle, montant").order("date", { ascending: false }),
      supabase.rpc("proxy_admin_assemblies"),
    ]);
    const failed = [a, meta, rules, tasks, agenda, resolutions, budget, transactions].find((r) => r.error);
    if (failed) { setError(failed.error.message); return; }
    let warnings = [];
    if (meta.data) {
      const w = await supabase.rpc("assembly_resolution_warnings", { p_assembly_id: assemblyId });
      warnings = w.data || [];
    }
    const proxySettings = (proxyList.data || []).find((x) => x.id === assemblyId && x.configured) || null;
    setData({
      assembly: a.data, meta: meta.data, rules: rules.data, tasks: tasks.data || [], agenda: agenda.data || [],
      resolutions: resolutions.data || [], budget: budget.data || [], transactions: transactions.data || [],
      warnings, proxySettings,
    });
  }, [assemblyId]);

  useEffect(() => { load(); }, [load]);

  const header = useMemo(() => {
    if (!data?.meta) return null;
    const today = todayLome();
    return {
      daysLeft: daysBetween(today, data.assembly.date),
      next: nextDeadline(data.tasks, today),
      progress: progressOf(data.tasks),
      alerts: buildAlerts({ ...data, today }),
      clocks: lomeAndZurich(data.assembly.date, data.assembly.heure),
    };
  }, [data]);

  async function init() {
    setBusy(true);
    try {
      await callRpc("assembly_init", { p_assembly_id: assemblyId, p_is_test: initTest });
      toast.success("Parcours ouvert : règles et rétroplanning créés");
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function printRescueKit() {
    setBusy(true);
    try {
      const { data: members, error: mErr } = await supabase.from("members").select("id, nom")
        .eq("status", "validated").order("nom");
      if (mErr) throw new Error(mErr.message);
      let proxies = [];
      if (data.proxySettings) {
        const { data: report } = await supabase.rpc("proxy_admin_report", { p_assembly_id: assemblyId });
        proxies = report?.active || [];
      }
      openDoc(buildRescueKitHtml({ ...data, members, proxies }), "dossier-de-secours.html");
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  if (error) {
    return (
      <div className="space-y-3">
        <Btn icon={ArrowLeft} onClick={onBack}>Retour aux assemblées</Btn>
        <p className="text-sm text-red-700" role="alert">Erreur de chargement : {error}</p>
      </div>
    );
  }
  if (!data) {
    return <div className="flex items-center gap-2 py-10 text-muted-foreground text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</div>;
  }

  const { assembly, meta } = data;
  const locked = Boolean(meta) && !["draft", "validated"].includes(meta.status);

  return (
    <div className="space-y-4">
      <Btn icon={ArrowLeft} onClick={onBack}>Retour aux assemblées</Btn>

      <header className="bg-card border border-border rounded-2xl p-4 sm:p-5">
        <p className="text-xs text-muted-foreground">{assemblyTitle(assembly)}{meta && ` · ${STATUS_LABELS[meta.status]}`}{meta?.is_test && " · TEST"}</p>
        <h2 className="font-heading text-2xl font-bold text-foreground leading-tight">{assembly.titre}</h2>
        <p className="text-sm mt-1">
          {formatDay(assembly.date, true)}
          {header?.clocks ? ` · ${header.clocks.lome} à Lomé (${header.clocks.zurich} en Suisse)` : " · heure [À compléter]"}
          {assembly.lieu ? ` · ${assembly.lieu}` : ""}
        </p>
        {header && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
              <div className="rounded-xl bg-background border border-border p-3">
                <p className="text-xs text-muted-foreground">Compte à rebours</p>
                <p className="text-xl font-bold">{header.daysLeft >= 0 ? `J−${header.daysLeft}` : `J+${-header.daysLeft}`}</p>
              </div>
              <div className="rounded-xl bg-background border border-border p-3">
                <p className="text-xs text-muted-foreground">Prochaine échéance</p>
                <p className="text-sm font-semibold">{header.next ? `${formatDay(header.next.due_date)} — ${header.next.title}` : "Aucune"}</p>
              </div>
              <div className="rounded-xl bg-background border border-border p-3">
                <p className="text-xs text-muted-foreground">Avancement du rétroplanning</p>
                <p className="text-xl font-bold">{header.progress.percent} %</p>
                <div className="h-1.5 rounded-full bg-muted mt-1" role="progressbar" aria-valuenow={header.progress.percent} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-1.5 rounded-full bg-primary" style={{ width: `${header.progress.percent}%` }} />
                </div>
                <p className="text-[11px] text-muted-foreground">{header.progress.done} / {header.progress.total} tâches faites</p>
              </div>
            </div>
            {header.alerts.length > 0 && (
              <ul className="mt-3 space-y-1" aria-label="Alertes">
                {header.alerts.map((al, i) => (
                  <li key={i} className={`text-sm flex items-start gap-1.5 ${al.level === "red" ? "text-red-700 font-semibold" : "text-amber-700"}`}>
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />{al.text}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </header>

      {!meta ? (
        <Panel title="Ouvrir le parcours de cette assemblée"
          subtitle="Crée la copie des règles (à compléter puis valider) et le rétroplanning calculé depuis la date.">
          {isAdmin && (
            <label className="flex items-center gap-2 text-sm mb-3">
              <input type="checkbox" checked={initTest} onChange={(e) => setInitTest(e.target.checked)} />
              Assemblée de test (exclue des statistiques, supprimable ; non modifiable ensuite)
            </label>
          )}
          <Btn icon={PlayCircle} tone="primary" onClick={init} disabled={busy}>Ouvrir le parcours</Btn>
        </Panel>
      ) : (
        <>
          <nav className="flex gap-1 overflow-x-auto border-b border-border" aria-label="Phases">
            {PHASE_TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)} aria-current={tab === t.key ? "page" : undefined}
                className={`px-3 py-2 text-sm font-medium whitespace-nowrap border-b-2 ${tab === t.key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                {t.label}{t.lot > 3 && <span className="ml-1 text-[10px] text-muted-foreground">(lot {t.lot})</span>}
              </button>
            ))}
          </nav>

          {tab === "prepare" ? (
            <div className="grid lg:grid-cols-[12rem_1fr] gap-4">
              <div className="flex lg:flex-col gap-1 overflow-x-auto">
                {PREP_SECTIONS.map((s) => (
                  <button key={s.key} type="button" onClick={() => setSection(s.key)} aria-current={section === s.key ? "true" : undefined}
                    className={`text-left px-3 py-2 rounded-lg text-sm whitespace-nowrap ${section === s.key ? "bg-primary/10 text-primary font-semibold" : "hover:bg-muted text-foreground"}`}>
                    {s.label}
                  </button>
                ))}
                <div className="lg:mt-3">
                  <Btn small icon={Printer} onClick={printRescueKit} disabled={busy}>Dossier de secours</Btn>
                </div>
              </div>
              <div className="min-w-0">
                {section === "frame" && <FramePanel key={meta.updated_at} assembly={assembly} meta={meta} isAdmin={isAdmin} onChanged={load} />}
                {section === "rules" && <RulesPanel key={data.rules.updated_at + String(data.rules.validated_at)} assembly={assembly} rules={data.rules} isAdmin={isAdmin} onChanged={load} />}
                {section === "planning" && <PlanningPanel assembly={assembly} tasks={data.tasks} rules={data.rules} onChanged={load} />}
                {section === "agenda" && <AgendaPanel assembly={assembly} agenda={data.agenda} locked={locked} onChanged={load} />}
                {section === "resolutions" && (
                  <ResolutionsPanel assembly={assembly} resolutions={data.resolutions} agenda={data.agenda}
                    warnings={data.warnings} locked={locked} onChanged={load} />
                )}
                {section === "documents" && <DocumentsPanel assembly={assembly} meta={meta} rules={data.rules} tasks={data.tasks} isAdmin={isAdmin} />}
                {section === "budget" && <BudgetPanel assembly={assembly} lines={data.budget} transactions={data.transactions} onChanged={load} />}
              </div>
            </div>
          ) : tab === "convene" ? (
            <ConvenePanel assembly={assembly} meta={meta} agenda={data.agenda}
              proxySettings={data.proxySettings} isAdmin={isAdmin} />
          ) : tab === "hold" ? (
            <SessionPanel assembly={assembly} meta={meta} rulesList={data.rules?.rules || []} onStatusChanged={load} />
          ) : (
            <Panel title={PHASE_TABS.find((t) => t.key === tab).label}
              subtitle={`Livré au lot ${PHASE_TABS.find((t) => t.key === tab).lot}, après validation du lot précédent.`}>
              <p className="text-sm text-muted-foreground">
                {(tab === "write" || tab === "restore") && "En attendant : l'onglet Procès-verbal de l'ancienne fiche reste disponible."}
              </p>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
