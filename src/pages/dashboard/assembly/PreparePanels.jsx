// Onglet « Préparer » : cadre et statut, règles, rétroplanning, ordre du jour,
// résolutions, budget. Les écritures passent par Supabase (RLS staff) ou par
// les fonctions de la base ; les verrous (règles figées, ordre du jour figé
// après convocation) sont appliqués par la base, l'écran ne fait qu'afficher.

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ArrowDown, ArrowUp, CalendarClock, Check, GripVertical, Lock, Plus, RotateCcw, Save, Trash2, Unlock, Wand2,
} from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { inp } from "../shared.jsx";
import {
  CATEGORY_LABELS, RULE_PARAMS, RULE_PARAM_LABELS, SET_STATUS_MESSAGES, STATUS_LABELS, STATUS_ORDER,
  VOTE_MODE_LABELS, WARNING_LABELS, compressPlan, formatDay, formatShortDay, lomeAndZurich, todayLome,
} from "../../../lib/assembly";
import { Btn, IconBtn, LabeledField, Modal, Panel, ReasonModal, callRpc, must } from "./ui.jsx";

const ta = "w-full px-3 py-2 rounded-lg border border-border bg-background text-sm focus:outline-none focus:border-primary/50";

// ── Cadre et statut ────────────────────────────────────────────────────────

export function FramePanel({ assembly, meta, isAdmin, onChanged }) {
  const [form, setForm] = useState({
    visio_url: meta.visio_url || "", fallback_date: meta.fallback_date || "",
    special_convocation: meta.special_convocation,
  });
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null); // { kind: 'back'|'override', to }
  const clocks = lomeAndZurich(assembly.date, assembly.heure);
  const idx = STATUS_ORDER.indexOf(meta.status);
  const next = STATUS_ORDER[idx + 1];

  async function save() {
    setBusy(true);
    try {
      await must(supabase.from("assembly_meta").update({
        visio_url: form.visio_url.trim() || null,
        fallback_date: form.fallback_date || null,
        special_convocation: form.special_convocation,
      }).eq("assembly_id", assembly.id));
      toast.success("Cadre enregistré");
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function setStatus(to, reason = null, override = null) {
    setBusy(true);
    try {
      const out = await callRpc("assembly_admin_set_status", {
        p_assembly_id: assembly.id, p_to: to, p_reason: reason, p_override_reason: override,
      });
      if (out?.ok === false) {
        if (out.code === "CONVOCATION_TOO_LATE") { setAsk({ kind: "override", to, days: out.days_left }); return; }
        toast.error(SET_STATUS_MESSAGES[out.code] || out.code);
        return;
      }
      toast.success(`Statut : ${STATUS_LABELS[to]}`);
      setAsk(null);
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  return (
    <Panel title="Cadre de l'assemblée"
      subtitle="Type, date, heure et lieu se modifient dans la fiche de l'assemblée (liste à gauche, icône crayon).">
      <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm mb-4">
        <div><dt className="text-xs text-muted-foreground">Type</dt><dd>{assembly.type === "extraordinaire" ? "Extraordinaire (AGE)" : "Ordinaire (AGO)"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Date</dt><dd>{formatDay(assembly.date, true)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Heure</dt>
          <dd>{clocks ? `${clocks.lome} à Lomé (UTC+0) — ${clocks.zurich} en Suisse` : <span className="text-amber-700">[À compléter]</span>}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Lieu</dt><dd>{assembly.lieu || <span className="text-amber-700">[À compléter]</span>}</dd></div>
      </dl>
      <div className="grid sm:grid-cols-2 gap-3">
        <LabeledField label="Lien de visioconférence (https://…)">
          <input className={inp} value={form.visio_url} onChange={(e) => setForm({ ...form, visio_url: e.target.value })}
            placeholder="https://" inputMode="url" />
        </LabeledField>
        <LabeledField label="Date de repli pour une 2e convocation" hint="Dans les 15 jours qui suivent, si le quorum n'est pas atteint.">
          <input type="date" className={inp} value={form.fallback_date} onChange={(e) => setForm({ ...form, fallback_date: e.target.value })} />
        </LabeledField>
      </div>
      <label className="flex items-start gap-2 text-sm mt-3">
        <input type="checkbox" className="mt-1" checked={form.special_convocation}
          onChange={(e) => setForm({ ...form, special_convocation: e.target.checked })} />
        <span>Assemblée convoquée spécialement (exigée pour une dissolution, statuts art. 17)</span>
      </label>
      <div className="flex flex-wrap items-center gap-2 mt-4">
        <Btn icon={Save} tone="primary" onClick={save} disabled={busy}>Enregistrer le cadre</Btn>
      </div>

      <div className="mt-5 pt-4 border-t border-border">
        <p className="text-sm">Statut du parcours : <strong>{STATUS_LABELS[meta.status]}</strong>
          {meta.is_test && <span className="ml-2 text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">TEST</span>}</p>
        <ol className="flex flex-wrap gap-1 mt-2" aria-label="Étapes">
          {STATUS_ORDER.map((s, i) => (
            <li key={s} className={`text-[11px] px-2 py-0.5 rounded-full ${i <= idx ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
              {i + 1}. {STATUS_LABELS[s]}
            </li>
          ))}
        </ol>
        {isAdmin ? (
          <div className="flex flex-wrap gap-2 mt-3">
            {next && <Btn small onClick={() => setStatus(next)} disabled={busy}>Passer à : {STATUS_LABELS[next]}</Btn>}
            {idx > 0 && <Btn small icon={RotateCcw} onClick={() => setAsk({ kind: "back", to: STATUS_ORDER[idx - 1] })} disabled={busy}>
              Revenir à : {STATUS_LABELS[STATUS_ORDER[idx - 1]]}</Btn>}
          </div>
        ) : <p className="text-xs text-muted-foreground mt-2">Seul un admin change le statut.</p>}
      </div>

      {ask?.kind === "back" && (
        <ReasonModal title={`Revenir à « ${STATUS_LABELS[ask.to]} »`} busy={busy}
          onCancel={() => setAsk(null)} onConfirm={(r) => setStatus(ask.to, r)} />
      )}
      {ask?.kind === "override" && (
        <ReasonModal title="Convocation à moins de 15 jours" busy={busy} confirmLabel="Convoquer quand même"
          text={`Il reste ${ask.days} jour(s) avant l'assemblée. Les statuts demandent 15 jours au moins. Seul un admin peut passer outre, et le motif est enregistré.`}
          onCancel={() => setAsk(null)} onConfirm={(r) => setStatus(ask.to, null, r)} />
      )}
    </Panel>
  );
}

// ── Règles ─────────────────────────────────────────────────────────────────

export function RulesPanel({ assembly, rules, isAdmin, onChanged }) {
  const frozen = Boolean(rules.validated_at);
  const [rows, setRows] = useState(rules.rules || []);
  const [params, setParams] = useState(Object.fromEntries(RULE_PARAMS.map((p) => [p.key, rules[p.key] ?? null])));
  const [minDays, setMinDays] = useState(rules.thresholds?.convocation_min_days ?? 15);
  const [missing, setMissing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [reopen, setReopen] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const clean = rows.filter((r) => r.subject?.trim() || r.rule?.trim())
        .map((r) => ({ subject: r.subject.trim(), rule: r.rule.trim(), source: (r.source || "").trim() }));
      await must(supabase.from("assembly_rules").update({
        rules: clean,
        thresholds: { ...rules.thresholds, convocation_min_days: Number(minDays) || 15 },
        ...Object.fromEntries(RULE_PARAMS.map((p) => [p.key,
          p.type === "text" ? (params[p.key]?.trim() || null) : params[p.key]])),
      }).eq("assembly_id", assembly.id));
      toast.success("Règles enregistrées");
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function validate() {
    setBusy(true);
    try {
      const out = await callRpc("assembly_admin_validate_rules", { p_assembly_id: assembly.id });
      if (out?.ok === false) { setMissing(out.missing || []); toast.error("Règles incomplètes"); return; }
      toast.success("Règles validées et figées");
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function doReopen(reason) {
    setBusy(true);
    try {
      await callRpc("assembly_admin_reopen_rules", { p_assembly_id: assembly.id, p_reason: reason });
      toast.success("Règles rouvertes");
      setReopen(false);
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  const majorities = rules.thresholds?.majorities || {};

  return (
    <Panel title="Règles applicables"
      subtitle={frozen
        ? `Validées le ${new Date(rules.validated_at).toLocaleString("fr-FR", { timeZone: "UTC" })} (UTC) par ${rules.validated_email || "un admin"} — figées.`
        : "Copie du tableau des statuts et du RI révisés (déc. 2026, pas encore votés). Modifiable jusqu'à la validation par un admin."}
      actions={frozen
        ? (isAdmin && <Btn small icon={Unlock} onClick={() => setReopen(true)}>Rouvrir (motif)</Btn>)
        : (<>
            <Btn small icon={Save} onClick={save} disabled={busy}>Enregistrer</Btn>
            {isAdmin && <Btn small icon={Lock} tone="primary" onClick={validate} disabled={busy}>Valider et figer</Btn>}
          </>)}>
      <h4 className="text-sm font-semibold mb-2">Points que les textes ne tranchent pas (obligatoires)</h4>
      <div className="grid gap-3 mb-5">
        {RULE_PARAMS.map((p) => (
          <div key={p.key} className={`rounded-xl border p-3 ${params[p.key] === null || params[p.key] === "" ? "border-amber-400" : "border-border"}`}>
            <p className="text-sm font-medium">{p.label}</p>
            {p.type === "bool" ? (
              <div className="flex gap-4 mt-2 text-sm" role="radiogroup" aria-label={p.label}>
                {[[true, "Oui"], [false, "Non"]].map(([v, l]) => (
                  <label key={l} className="flex items-center gap-1.5">
                    <input type="radio" name={p.key} disabled={frozen} checked={params[p.key] === v}
                      onChange={() => setParams({ ...params, [p.key]: v })} /> {l}
                  </label>
                ))}
                {params[p.key] === null && <span className="text-xs text-amber-700">Non renseigné</span>}
              </div>
            ) : (
              <textarea rows={2} className={`${ta} mt-2`} disabled={frozen} value={params[p.key] || ""}
                onChange={(e) => setParams({ ...params, [p.key]: e.target.value })} aria-label={p.label} />
            )}
            {p.hint && <p className="text-[11px] text-muted-foreground mt-1">{p.hint}</p>}
          </div>
        ))}
      </div>
      {missing && missing.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 dark:bg-red-950/30 p-3 mb-4 text-sm text-red-800 dark:text-red-200" role="alert">
          Pour valider, il manque : <ul className="list-disc pl-5">{missing.map((m) => <li key={m}>{RULE_PARAM_LABELS[m] || m}</li>)}</ul>
        </div>
      )}

      <LabeledField label="Délai minimal de convocation (jours)" hint="Statuts, art. 11 : 15 jours au moins.">
        <input type="number" min={1} max={90} className={`${inp} w-28`} disabled={frozen} value={minDays}
          onChange={(e) => setMinDays(e.target.value)} />
      </LabeledField>

      <h4 className="text-sm font-semibold mt-5 mb-2">Tableau des règles</h4>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 pr-2">Sujet</th><th className="py-1 pr-2">Règle</th><th className="py-1 pr-2">Source</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-border align-top">
                {["subject", "rule", "source"].map((f) => (
                  <td key={f} className="py-1 pr-2">
                    {frozen ? <span>{r[f]}</span> : (
                      <textarea rows={f === "rule" ? 2 : 1} className={ta} value={r[f] || ""} aria-label={f}
                        onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, [f]: e.target.value } : x)))} />
                    )}
                  </td>
                ))}
                <td className="py-1">{!frozen && <IconBtn icon={Trash2} label="Retirer la règle" tone="danger"
                  onClick={() => setRows(rows.filter((_, j) => j !== i))} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!frozen && <Btn small icon={Plus} onClick={() => setRows([...rows, { subject: "", rule: "", source: "" }])}>Ajouter une règle</Btn>}

      <h4 className="text-sm font-semibold mt-5 mb-1">Seuils de vote chiffrés (calculés en séance au lot 3)</h4>
      <ul className="text-xs text-muted-foreground space-y-0.5">
        {Object.entries(majorities).map(([k, v]) => (
          <li key={k}>• {CATEGORY_LABELS[k] || k} : {v.kind === "simple" ? "majorité simple"
            : v.kind === "fraction" ? `${v.num}/${v.den} (base : ${v.base})` : "[À compléter] — non précisé par les textes"} ({v.source})</li>
        ))}
      </ul>

      {reopen && <ReasonModal title="Rouvrir les règles" busy={busy}
        text="Les règles redeviennent modifiables. Si l'assemblée était « validée », elle repasse en brouillon."
        onCancel={() => setReopen(false)} onConfirm={doReopen} />}
    </Panel>
  );
}

// ── Rétroplanning ──────────────────────────────────────────────────────────

export function PlanningPanel({ assembly, tasks, rules, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [newTask, setNewTask] = useState({ title: "", due_date: "", owner: "" });
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const today = todayLome();
  const minDays = Number(rules?.thresholds?.convocation_min_days ?? 15);
  const plan = useMemo(() => compressPlan(tasks, assembly.date, minDays, today), [tasks, assembly.date, minDays, today]);
  const sorted = [...tasks].sort((a, b) => a.due_date.localeCompare(b.due_date) || a.sort - b.sort);

  async function patch(id, values) {
    try {
      await must(supabase.from("assembly_tasks").update(values).eq("id", id));
      onChanged();
    } catch (e) { toast.error(e.message); }
  }

  async function add() {
    if (newTask.title.trim().length < 3 || !newTask.due_date) { toast.error("Titre (3 caractères) et échéance obligatoires"); return; }
    setBusy(true);
    try {
      await must(supabase.from("assembly_tasks").insert({
        assembly_id: assembly.id, title: newTask.title.trim(), due_date: newTask.due_date,
        owner: newTask.owner.trim() || null, manual_due: true, sort: 1000,
      }));
      setNewTask({ title: "", due_date: "", owner: "" });
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function remove(id) {
    try { await must(supabase.from("assembly_tasks").delete().eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }

  async function applyCompressed() {
    setBusy(true);
    try {
      for (const c of plan.changes) {
        await must(supabase.from("assembly_tasks").update({ due_date: c.to, manual_due: true }).eq("id", c.id));
      }
      toast.success("Calendrier resserré appliqué");
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  async function regenerate() {
    setBusy(true);
    try {
      const out = await callRpc("assembly_generate_tasks", { p_assembly_id: assembly.id });
      toast.success(out.added ? `${out.added} tâche(s) ajoutée(s) depuis le modèle` : "Rien à ajouter : toutes les tâches du modèle sont présentes");
      onChanged();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  return (
    <Panel title="Rétroplanning"
      subtitle="Les échéances suivent la date de l'assemblée. Une échéance modifiée à la main n'est plus recalculée."
      actions={<>
        <Btn small icon={Wand2} onClick={regenerate} disabled={busy}>Compléter depuis le modèle</Btn>
        <Btn small icon={CalendarClock} onClick={() => setTemplatesOpen(true)}>Modifier le modèle</Btn>
      </>}>
      {plan.changes.length > 0 && !plan.impossible && (
        <div className="rounded-xl border border-amber-400 bg-amber-50 dark:bg-amber-950/30 p-3 mb-4 text-sm" role="status">
          <p className="font-medium">{plan.changes.length} échéance(s) d'avant la convocation sont déjà passées. Calendrier resserré proposé (convocation au plus tard le {formatDay(plan.legalDay)}) :</p>
          <ul className="mt-1 text-xs">{plan.changes.map((c) => <li key={c.id}>• {c.title} : {formatShortDay(c.from)} → <strong>{formatShortDay(c.to)}</strong></li>)}</ul>
          <Btn small tone="primary" icon={Check} onClick={applyCompressed} disabled={busy}>Appliquer ce calendrier</Btn>
        </div>
      )}
      {plan.impossible && (
        <div className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/30 p-3 mb-4 text-sm text-red-800 dark:text-red-200" role="alert">
          Le dernier jour légal pour convoquer ({formatDay(plan.legalDay)}) est passé : il faut reporter l'assemblée, ou qu'un admin déroge avec un motif.
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 pr-2">Échéance</th><th className="py-1 pr-2">Tâche</th><th className="py-1 pr-2">Responsable</th><th className="py-1 pr-2">État</th><th /></tr></thead>
          <tbody>
            {sorted.map((t) => {
              const late = t.status !== "done" && t.due_date < today;
              return (
                <tr key={t.id} className={`border-t border-border align-top ${t.is_legal_deadline ? "bg-red-50/60 dark:bg-red-950/20" : ""}`}>
                  <td className="py-1.5 pr-2 whitespace-nowrap">
                    <input type="date" className={`${inp} w-40 ${late ? "border-red-400" : ""}`} defaultValue={t.due_date}
                      aria-label={`Échéance de ${t.title}`}
                      onBlur={(e) => e.target.value && e.target.value !== t.due_date && patch(t.id, { due_date: e.target.value, manual_due: true })} />
                    <span className="block text-[11px] text-muted-foreground">
                      {t.offset_days != null ? (t.offset_days === 0 ? "Jour J" : `J${t.offset_days > 0 ? "+" : ""}${t.offset_days}`) : "Ajoutée"}
                      {t.manual_due ? " · fixée à la main" : ""}{late ? " · en retard" : ""}
                    </span>
                  </td>
                  <td className="py-1.5 pr-2">{t.is_legal_deadline && <strong className="text-red-700">⚠ </strong>}{t.title}</td>
                  <td className="py-1.5 pr-2"><input className={inp} defaultValue={t.owner || ""} placeholder="[À compléter]"
                    aria-label={`Responsable de ${t.title}`}
                    onBlur={(e) => (e.target.value.trim() || null) !== (t.owner || null) && patch(t.id, { owner: e.target.value.trim() || null })} /></td>
                  <td className="py-1.5 pr-2">
                    <select className={inp} value={t.status} aria-label={`État de ${t.title}`}
                      onChange={(e) => patch(t.id, { status: e.target.value, done_at: e.target.value === "done" ? new Date().toISOString() : null })}>
                      <option value="todo">À faire</option><option value="doing">En cours</option><option value="done">Fait</option>
                    </select>
                  </td>
                  <td className="py-1.5"><IconBtn icon={Trash2} label="Supprimer la tâche" tone="danger" onClick={() => remove(t.id)} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="grid sm:grid-cols-[1fr_10rem_12rem_auto] gap-2 mt-3 items-end">
        <LabeledField label="Nouvelle tâche"><input className={inp} value={newTask.title} onChange={(e) => setNewTask({ ...newTask, title: e.target.value })} /></LabeledField>
        <LabeledField label="Échéance"><input type="date" className={inp} value={newTask.due_date} onChange={(e) => setNewTask({ ...newTask, due_date: e.target.value })} /></LabeledField>
        <LabeledField label="Responsable"><input className={inp} value={newTask.owner} onChange={(e) => setNewTask({ ...newTask, owner: e.target.value })} /></LabeledField>
        <Btn icon={Plus} onClick={add} disabled={busy}>Ajouter</Btn>
      </div>
      {templatesOpen && <TemplatesModal onClose={() => setTemplatesOpen(false)} />}
    </Panel>
  );
}

function TemplatesModal({ onClose }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from("assembly_task_templates").select("*").order("offset_days").order("sort")
      .then(({ data, error }) => (error ? toast.error(error.message) : setRows(data || [])));
  }, []);

  async function saveRow(r) {
    setBusy(true);
    try {
      const values = { offset_days: Number(r.offset_days), title: r.title.trim(), is_legal_deadline: r.is_legal_deadline, active: r.active };
      if (r.id) await must(supabase.from("assembly_task_templates").update(values).eq("id", r.id));
      else await must(supabase.from("assembly_task_templates").insert({ ...values, sort: 500 }));
      const { data } = await supabase.from("assembly_task_templates").select("*").order("offset_days").order("sort");
      setRows(data || []);
      toast.success("Modèle enregistré");
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }

  return (
    <Modal title="Modèle de rétroplanning" onClose={onClose} wide>
      <p className="text-xs text-muted-foreground mb-3">
        Sert aux prochaines assemblées et au bouton « Compléter depuis le modèle ». J−15 est l'échéance légale. Les tâches déjà créées ne changent pas.
      </p>
      {!rows ? <p className="text-sm">Chargement…</p> : (
        <div className="space-y-2">
          {[...rows, { id: null, offset_days: -10, title: "", is_legal_deadline: false, active: true }].map((r, i) => (
            <form key={r.id ?? `new-${i}`} className="grid grid-cols-[5rem_1fr_auto_auto_auto] gap-2 items-center"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                saveRow({ id: r.id, offset_days: f.get("offset"), title: String(f.get("title") || ""),
                  is_legal_deadline: f.get("legal") === "on", active: f.get("active") === "on" });
              }}>
              <input name="offset" type="number" min={-365} max={365} defaultValue={r.offset_days} className={inp} aria-label="Jours (J−45 = −45)" />
              <input name="title" defaultValue={r.title} className={inp} placeholder={r.id ? "" : "Nouvelle tâche du modèle"} aria-label="Tâche" />
              <label className="text-xs flex items-center gap-1"><input name="legal" type="checkbox" defaultChecked={r.is_legal_deadline} /> légale</label>
              <label className="text-xs flex items-center gap-1"><input name="active" type="checkbox" defaultChecked={r.active} /> active</label>
              <Btn small type="submit" disabled={busy}>{r.id ? "Enregistrer" : "Ajouter"}</Btn>
            </form>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ── Ordre du jour ──────────────────────────────────────────────────────────

export function AgendaPanel({ assembly, agenda, locked, onChanged }) {
  const [dragId, setDragId] = useState(null);
  const [title, setTitle] = useState("");
  const items = [...agenda].sort((a, b) => a.position - b.position);
  const total = items.reduce((s, x) => s + (Number(x.duration_min) || 0), 0);

  async function reorder(list) {
    try {
      for (let i = 0; i < list.length; i++) {
        if (list[i].position !== i) await must(supabase.from("assembly_agenda_items").update({ position: i }).eq("id", list[i].id));
      }
      onChanged();
    } catch (e) { toast.error(e.message); }
  }

  function move(from, to) {
    if (to < 0 || to >= items.length) return;
    const list = [...items];
    const [it] = list.splice(from, 1);
    list.splice(to, 0, it);
    reorder(list);
  }

  async function patch(id, values) {
    try { await must(supabase.from("assembly_agenda_items").update(values).eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }

  async function add() {
    if (title.trim().length < 2) return;
    try {
      await must(supabase.from("assembly_agenda_items").insert({ assembly_id: assembly.id, title: title.trim(), position: items.length }));
      setTitle("");
      onChanged();
    } catch (e) { toast.error(e.message); }
  }

  async function remove(id) {
    try { await must(supabase.from("assembly_agenda_items").delete().eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }

  const h = Math.floor(total / 60);
  return (
    <Panel title="Ordre du jour"
      subtitle={locked ? "Assemblée convoquée : l'ordre du jour est figé (toute modification en séance demande 2/3 des membres actifs présents)."
        : "Glisse les points pour les réordonner (ou utilise les flèches)."}>
      <ol className="space-y-2">
        {items.map((it, i) => (
          <li key={it.id} draggable={!locked}
            onDragStart={() => setDragId(it.id)} onDragOver={(e) => e.preventDefault()}
            onDrop={() => { const from = items.findIndex((x) => x.id === dragId); if (from >= 0) move(from, i); setDragId(null); }}
            className="grid grid-cols-[auto_1fr] sm:grid-cols-[auto_1fr_6rem_12rem_auto] gap-2 items-center border border-border rounded-xl p-2 bg-background">
            <span className="flex items-center gap-1 text-muted-foreground">
              {!locked && <GripVertical className="w-4 h-4 cursor-grab" aria-hidden="true" />}<strong>{i + 1}.</strong>
            </span>
            <input className={inp} defaultValue={it.title} disabled={locked} aria-label={`Point ${i + 1}`}
              onBlur={(e) => e.target.value.trim().length >= 2 && e.target.value.trim() !== it.title && patch(it.id, { title: e.target.value.trim() })} />
            <input type="number" min={0} max={600} className={inp} defaultValue={it.duration_min ?? ""} disabled={locked} placeholder="min"
              aria-label={`Durée du point ${i + 1} en minutes`}
              onBlur={(e) => patch(it.id, { duration_min: e.target.value === "" ? null : Number(e.target.value) })} />
            <input className={inp} defaultValue={it.speaker || ""} disabled={locked} placeholder="Intervenant" aria-label={`Intervenant du point ${i + 1}`}
              onBlur={(e) => (e.target.value.trim() || null) !== (it.speaker || null) && patch(it.id, { speaker: e.target.value.trim() || null })} />
            {!locked && (
              <span className="flex">
                <IconBtn icon={ArrowUp} label="Monter" onClick={() => move(i, i - 1)} disabled={i === 0} />
                <IconBtn icon={ArrowDown} label="Descendre" onClick={() => move(i, i + 1)} disabled={i === items.length - 1} />
                <IconBtn icon={Trash2} label="Supprimer le point" tone="danger" onClick={() => remove(it.id)} />
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className="text-sm mt-2">Durée totale prévue : <strong>{h ? `${h} h ` : ""}{total % 60} min</strong></p>
      {!locked && (
        <div className="flex gap-2 mt-3">
          <input className={inp} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Nouveau point de l'ordre du jour"
            onKeyDown={(e) => e.key === "Enter" && add()} aria-label="Nouveau point" />
          <Btn icon={Plus} onClick={add}>Ajouter</Btn>
        </div>
      )}
    </Panel>
  );
}

// ── Résolutions ────────────────────────────────────────────────────────────

export function ResolutionsPanel({ assembly, resolutions, agenda, warnings, locked, onChanged }) {
  const [libelle, setLibelle] = useState("");
  const byRes = useMemo(() => {
    const m = {};
    for (const w of warnings || []) (m[w.resolution_id] = m[w.resolution_id] || []).push(w);
    return m;
  }, [warnings]);

  async function patch(id, values) {
    try { await must(supabase.from("assemblee_resolutions").update(values).eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }

  async function add() {
    if (!libelle.trim()) return;
    const numero = (resolutions.reduce((m, r) => Math.max(m, r.numero), 0) || 0) + 1;
    try {
      await must(supabase.from("assemblee_resolutions").insert({ assemblee_id: assembly.id, numero, libelle: libelle.trim() }));
      setLibelle("");
      onChanged();
    } catch (e) { toast.error(e.message); }
  }

  async function remove(id) {
    try { await must(supabase.from("assemblee_resolutions").delete().eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }

  return (
    <Panel title="Résolutions" subtitle="Texte exact mis au vote, type de décision et mode de vote. Les alertes sont calculées par la base.">
      <div className="space-y-3">
        {[...resolutions].sort((a, b) => a.numero - b.numero).map((r) => (
          <article key={r.id} className="border border-border rounded-xl p-3 bg-background">
            <div className="flex items-center gap-2">
              <strong className="text-sm whitespace-nowrap">N° {r.numero}</strong>
              <input className={inp} defaultValue={r.libelle} disabled={locked} aria-label={`Intitulé de la résolution ${r.numero}`}
                onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== r.libelle && patch(r.id, { libelle: e.target.value.trim() })} />
              {!locked && <IconBtn icon={Trash2} label="Supprimer la résolution" tone="danger" onClick={() => remove(r.id)} />}
            </div>
            <textarea rows={3} className={`${ta} mt-2`} defaultValue={r.text_exact || ""} disabled={locked}
              placeholder="Texte exact mis au vote" aria-label={`Texte exact de la résolution ${r.numero}`}
              onBlur={(e) => (e.target.value.trim() || null) !== (r.text_exact || null) && patch(r.id, { text_exact: e.target.value.trim() || null })} />
            <div className="grid sm:grid-cols-3 gap-2 mt-2">
              <select className={inp} value={r.category || ""} disabled={locked} aria-label="Type de décision"
                onChange={(e) => patch(r.id, { category: e.target.value || null })}>
                <option value="">Type de décision…</option>
                {Object.entries(CATEGORY_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <select className={inp} value={r.vote_mode || ""} disabled={locked} aria-label="Mode de vote"
                onChange={(e) => patch(r.id, { vote_mode: e.target.value || null })}>
                <option value="">Mode de vote…</option>
                {Object.entries(VOTE_MODE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <select className={inp} value={r.agenda_item_id || ""} disabled={locked} aria-label="Point de l'ordre du jour"
                onChange={(e) => patch(r.id, { agenda_item_id: e.target.value || null })}>
                <option value="">Point de l'ordre du jour…</option>
                {[...agenda].sort((a, b) => a.position - b.position).map((a, i) => <option key={a.id} value={a.id}>{i + 1}. {a.title}</option>)}
              </select>
            </div>
            {(byRes[r.id] || []).length > 0 && (
              <ul className="mt-2 space-y-0.5" aria-label="Alertes">
                {byRes[r.id].map((w, i) => (
                  <li key={i} className={`text-xs ${["AGE_REQUIRED", "SPECIAL_CONVOCATION_REQUIRED"].includes(w.code) ? "text-red-700" : "text-amber-700"}`}>
                    ⚠ {WARNING_LABELS[w.code] || w.code}{w.source ? ` (${w.source})` : ""}
                  </li>
                ))}
              </ul>
            )}
          </article>
        ))}
      </div>
      {!locked && (
        <div className="flex gap-2 mt-3">
          <input className={inp} value={libelle} onChange={(e) => setLibelle(e.target.value)} placeholder="Intitulé de la nouvelle résolution"
            onKeyDown={(e) => e.key === "Enter" && add()} aria-label="Nouvelle résolution" />
          <Btn icon={Plus} onClick={add}>Ajouter</Btn>
        </div>
      )}
    </Panel>
  );
}

// ── Budget de l'assemblée ──────────────────────────────────────────────────

export function BudgetPanel({ assembly, lines, transactions, onChanged }) {
  const [label, setLabel] = useState("");
  const fmt = (n) => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(n);
  const planned = lines.reduce((s, l) => s + (Number(l.planned_amount) || 0), 0);
  const actual = lines.reduce((s, l) => s + (Number(l.actual_amount) || 0), 0);

  async function patch(id, values) {
    try { await must(supabase.from("assembly_budget_lines").update(values).eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }
  async function add() {
    if (label.trim().length < 2) return;
    try {
      await must(supabase.from("assembly_budget_lines").insert({ assembly_id: assembly.id, label: label.trim() }));
      setLabel("");
      onChanged();
    } catch (e) { toast.error(e.message); }
  }
  async function remove(id) {
    try { await must(supabase.from("assembly_budget_lines").delete().eq("id", id)); onChanged(); }
    catch (e) { toast.error(e.message); }
  }
  const num = (v) => (v === "" ? null : Number(v));

  return (
    <Panel title="Budget de l'assemblée" subtitle="Montants en F CFA. Une dépense réelle peut être reliée à une écriture de la Trésorerie.">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground">
            <th className="py-1 pr-2">Poste</th><th className="py-1 pr-2">Prévu</th><th className="py-1 pr-2">Réel</th><th className="py-1 pr-2">Écriture de Trésorerie</th><th /></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="border-t border-border">
                <td className="py-1 pr-2"><input className={inp} defaultValue={l.label} aria-label="Poste"
                  onBlur={(e) => e.target.value.trim().length >= 2 && e.target.value.trim() !== l.label && patch(l.id, { label: e.target.value.trim() })} /></td>
                <td className="py-1 pr-2"><input type="number" min={0} step="0.01" className={`${inp} w-32`} defaultValue={l.planned_amount ?? ""} aria-label="Montant prévu"
                  onBlur={(e) => patch(l.id, { planned_amount: num(e.target.value) })} /></td>
                <td className="py-1 pr-2"><input type="number" min={0} step="0.01" className={`${inp} w-32`} defaultValue={l.actual_amount ?? ""} aria-label="Montant réel"
                  onBlur={(e) => patch(l.id, { actual_amount: num(e.target.value) })} /></td>
                <td className="py-1 pr-2">
                  <select className={inp} value={l.transaction_id || ""} aria-label="Écriture de Trésorerie"
                    onChange={(e) => patch(l.id, { transaction_id: e.target.value || null })}>
                    <option value="">— Aucune —</option>
                    {transactions.map((t) => <option key={t.id} value={t.id}>{t.date} · {t.libelle} · {fmt(t.montant)}</option>)}
                  </select>
                </td>
                <td><IconBtn icon={Trash2} label="Supprimer le poste" tone="danger" onClick={() => remove(l.id)} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="border-t border-border font-semibold"><td className="py-1">Total</td><td>{fmt(planned)}</td><td>{fmt(actual)}</td><td colSpan={2} /></tr></tfoot>
        </table>
      </div>
      <div className="flex gap-2 mt-3">
        <input className={inp} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Nouveau poste (salle, restauration, visio…)"
          onKeyDown={(e) => e.key === "Enter" && add()} aria-label="Nouveau poste" />
        <Btn icon={Plus} onClick={add}>Ajouter</Btn>
      </div>
    </Panel>
  );
}
