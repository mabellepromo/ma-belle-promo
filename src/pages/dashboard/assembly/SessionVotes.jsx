// Votes de séance (lot 3) : main levée et bulletin papier.
//   • l'admin ouvre le vote (quorum revérifié par la base) puis le clôt ;
//   • le scrutateur (ou l'admin) saisit les totaux : la base refuse tout total
//     supérieur au nombre de voix appelées à voter ;
//   • le résultat (adoptée / rejetée) et sa phrase d'explication sont
//     calculés par la base, jamais par le navigateur.
// Le vote électronique arrivera au lot 4 : d'ici là, une résolution prévue en
// électronique se vote à main levée ou sur papier (secret → papier).

import { useState } from "react";
import { toast } from "sonner";
import { Ban, CheckCircle2, Gavel, Lock, XCircle } from "lucide-react";
import { CATEGORY_LABELS, VOTE_MODE_LABELS } from "../../../lib/assembly";
import {
  VOTE_STATUS_LABELS, activeVote, allowedSessionModes, defaultSessionMode, sessionCodeMessage, sumTotals, timeLome,
} from "../../../lib/assemblySession";
import { Btn, LabeledField, Modal, Panel, ReasonModal } from "./ui.jsx";

const numCls = "w-full h-9 px-3 rounded-lg border border-border bg-background text-sm tabular-nums";
const TOTAL_FIELDS = [
  ["votes_for", "Pour"],
  ["votes_against", "Contre"],
  ["abstentions", "Abstentions"],
  ["blanks", "Blancs ou nuls"],
];

function TotalsForm({ vote, onSave, busy }) {
  const [t, setT] = useState(() => Object.fromEntries(TOTAL_FIELDS.map(([k]) => [k, vote[k] ?? (k === "blanks" ? 0 : "")])));
  const sum = sumTotals(t);
  const over = sum > vote.voices_total;
  const complete = ["votes_for", "votes_against", "abstentions"].every((k) => t[k] !== "" && t[k] !== null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(t); }} className="mt-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {TOTAL_FIELDS.map(([k, label]) => (
          <LabeledField key={k} label={label}>
            <input type="number" inputMode="numeric" min={0} max={vote.voices_total} required={k !== "blanks"}
              value={t[k]} onChange={(e) => setT({ ...t, [k]: e.target.value })} className={numCls} />
          </LabeledField>
        ))}
      </div>
      <p className={`text-xs mt-1 ${over ? "text-red-700 font-semibold" : "text-muted-foreground"}`} aria-live="polite">
        Total saisi : {sum} sur {vote.voices_total} voix{over && " — supérieur au nombre de voix : la base refusera"}.
      </p>
      <div className="mt-2"><Btn type="submit" small tone="primary" disabled={busy || over || !complete}>Enregistrer les totaux</Btn></div>
    </form>
  );
}

export default function SessionVotes({ st, act, busy, isAdmin, canTeller, backdateIso }) {
  const [modes, setModes] = useState({});          // mode choisi par résolution
  const [previews, setPreviews] = useState({});    // aperçu du résultat par vote
  const [casting, setCasting] = useState(null);    // { vote, preview }
  const [voiding, setVoiding] = useState(null);    // vote à annuler

  const sessionOpen = st.status === "open";

  async function openVote(r) {
    const mode = modes[r.id] || defaultSessionMode(r.vote_mode);
    const out = await act("assembly_admin_open_vote", { p_resolution_id: r.id, p_mode: mode, p_at: backdateIso },
      { success: `Vote ouvert sur la résolution n° ${r.numero}` });
    if (out?.ok === false) {
      toast.error(out.code === "QUORUM_NOT_REACHED" ? `Quorum non atteint : ${out.counts?.explanation}` : sessionCodeMessage(out.code));
    }
  }

  async function saveTotals(vote, t) {
    const out = await act("assembly_session_enter_totals", {
      p_vote_id: vote.id, p_for: Number(t.votes_for), p_against: Number(t.votes_against),
      p_abstentions: Number(t.abstentions), p_blanks: Number(t.blanks || 0),
    }, { success: "Totaux enregistrés" });
    if (out?.preview) setPreviews((p) => ({ ...p, [vote.id]: out.preview }));
  }

  async function closeVote(vote, castingValue = null) {
    const out = await act("assembly_admin_close_vote", { p_vote_id: vote.id, p_casting: castingValue },
      { success: "Vote clos : résultat enregistré" });
    if (out?.ok === false && out.code === "CASTING_VOTE_REQUIRED") setCasting({ vote, preview: out.preview });
    else if (out?.ok) setCasting(null);
  }

  return (
    <Panel title="Votes"
      subtitle="Main levée ou bulletin papier. Ouverture et clôture par un admin ; totaux saisis par le scrutateur. Le quorum est revérifié à chaque ouverture.">
      {st.resolutions.length === 0 && <p className="text-sm text-muted-foreground">Aucune résolution à l'ordre du jour.</p>}
      <ul className="space-y-3">
        {st.resolutions.map((r) => {
          const v = activeVote(r);
          const voided = r.votes.filter((x) => x.status === "voided");
          const preview = v ? previews[v.id] : null;
          const modesAllowed = allowedSessionModes(r.vote_mode);
          return (
            <li key={r.id} className="rounded-xl border border-border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-sm">Résolution n° {r.numero} — {r.libelle}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.category ? CATEGORY_LABELS[r.category] : "Catégorie [À compléter]"}
                    {r.vote_mode && ` · prévu : ${VOTE_MODE_LABELS[r.vote_mode]}`}
                  </p>
                </div>
                {v && (
                  <span className={`text-xs font-semibold px-2 py-0.5 rounded ${v.status === "open" ? "bg-amber-100 text-amber-900" : v.adopted ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                    {v.status === "open" ? VOTE_STATUS_LABELS.open : v.adopted ? "Adoptée" : "Rejetée"}
                  </span>
                )}
              </div>
              {r.text_exact && (
                <details className="mt-1">
                  <summary className="text-xs cursor-pointer">Texte exact mis au vote</summary>
                  <p className="text-sm whitespace-pre-wrap mt-1">{r.text_exact}</p>
                </details>
              )}

              {/* Pas encore voté */}
              {!v && (
                isAdmin && sessionOpen ? (
                  <div className="flex flex-wrap items-end gap-2 mt-3">
                    <LabeledField label="Mode de vote">
                      <select value={modes[r.id] || defaultSessionMode(r.vote_mode)} disabled={modesAllowed.length === 1}
                        onChange={(e) => setModes({ ...modes, [r.id]: e.target.value })}
                        className="h-9 px-3 rounded-lg border border-border bg-background text-sm">
                        {modesAllowed.map((m) => <option key={m} value={m}>{VOTE_MODE_LABELS[m]}</option>)}
                      </select>
                    </LabeledField>
                    <Btn small tone="primary" icon={Gavel} onClick={() => openVote(r)} disabled={busy || !r.category}>Ouvrir le vote</Btn>
                    {!r.category && <span className="text-xs text-red-700">Catégorie manquante : impossible de calculer la majorité.</span>}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground mt-2">{sessionOpen ? "En attente d'ouverture par un admin." : "Pas de vote : la séance n'est pas ouverte."}</p>
                )
              )}

              {/* Vote ouvert */}
              {v?.status === "open" && (
                <div className="mt-2">
                  <p className="text-sm">
                    {VOTE_MODE_LABELS[v.mode]} ouvert à {timeLome(v.opened_at)} : <strong>{v.voices_total} voix</strong> appelées à voter
                    ({v.counts.present} présent(s){v.voices_total > v.counts.present ? ` + ${v.voices_total - v.counts.present} procuration(s)` : ""}).
                  </p>
                  {v.voices_total === v.counts.present && v.counts.represented > 0 && (
                    <p className="text-xs text-amber-700">Les procurations ne votent pas sur cette résolution : les règles excluent les représentés du calcul des présents.</p>
                  )}
                  {v.totals_entered_at && (
                    <p className="text-xs text-muted-foreground">Totaux saisis à {timeLome(v.totals_entered_at)} : {v.votes_for} pour, {v.votes_against} contre, {v.abstentions} abstention(s), {v.blanks} blanc(s).</p>
                  )}
                  {canTeller && <TotalsForm key={`${v.id}-${v.totals_entered_at || ""}`} vote={v} busy={busy} onSave={(t) => saveTotals(v, t)} />}
                  {preview && <p className="text-sm mt-2 font-medium" aria-live="polite">Aperçu : {preview.explanation}</p>}
                  {isAdmin && (
                    <div className="flex flex-wrap gap-2 mt-3">
                      <Btn small tone="primary" icon={Lock} onClick={() => closeVote(v)} disabled={busy || !v.totals_entered_at}>Clore le vote</Btn>
                      <Btn small tone="danger" icon={Ban} onClick={() => setVoiding(v)} disabled={busy}>Annuler ce vote</Btn>
                    </div>
                  )}
                </div>
              )}

              {/* Vote clos */}
              {v?.status === "closed" && (
                <div className="mt-2">
                  <p className="text-sm flex items-start gap-1.5">
                    {v.adopted
                      ? <CheckCircle2 className="w-4 h-4 mt-0.5 text-green-700 shrink-0" aria-hidden="true" />
                      : <XCircle className="w-4 h-4 mt-0.5 text-red-700 shrink-0" aria-hidden="true" />}
                    {v.result?.explanation}
                  </p>
                  <p className="text-xs text-muted-foreground">{VOTE_MODE_LABELS[v.mode]} · clos à {timeLome(v.closed_at)} · {v.voices_total} voix appelées</p>
                  {isAdmin && !["minutes_signed", "archived"].includes(st.status) && (
                    <div className="mt-2"><Btn small tone="danger" icon={Ban} onClick={() => setVoiding(v)} disabled={busy}>Annuler ce résultat</Btn></div>
                  )}
                </div>
              )}

              {voided.length > 0 && (
                <details className="mt-2">
                  <summary className="text-xs cursor-pointer text-muted-foreground">{voided.length} vote(s) annulé(s)</summary>
                  <ul className="text-xs text-muted-foreground mt-1 space-y-0.5">
                    {voided.map((x) => <li key={x.id}>Ouvert à {timeLome(x.opened_at)}, annulé à {timeLome(x.voided_at)} : {x.void_reason}</li>)}
                  </ul>
                </details>
              )}
            </li>
          );
        })}
      </ul>

      {casting && (
        <Modal title="Égalité : voix prépondérante" onClose={() => setCasting(null)}>
          <p className="text-sm mb-2">{casting.preview?.explanation}</p>
          {st.rules.secret_casting_vote && casting.vote.mode === "secret_paper" && (
            <p className="text-sm mb-2">Règle retenue pour un vote secret : « {st.rules.secret_casting_vote} ».</p>
          )}
          <p className="text-sm mb-3">Dans quel sens le Président fait-il jouer sa voix prépondérante ? Ce choix figurera au résultat.</p>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setCasting(null)}>Annuler</Btn>
            <Btn onClick={() => closeVote(casting.vote, "against")} disabled={busy}>Contre</Btn>
            <Btn tone="primary" onClick={() => closeVote(casting.vote, "for")} disabled={busy}>Pour</Btn>
          </div>
        </Modal>
      )}

      {voiding && (
        <ReasonModal title="Annuler ce vote" busy={busy}
          text="Le vote reste visible dans l'historique et le journal. La résolution pourra être revotée."
          confirmLabel="Annuler le vote" onCancel={() => setVoiding(null)}
          onConfirm={async (reason) => {
            const out = await act("assembly_admin_void_vote", { p_vote_id: voiding.id, p_reason: reason }, { success: "Vote annulé" });
            if (out?.ok) setVoiding(null);
          }} />
      )}
    </Panel>
  );
}
