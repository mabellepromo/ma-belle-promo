// Votes de séance (lots 3 et 4).
//   • Main levée et bulletin papier (lot 3) : le scrutateur saisit les totaux.
//   • Électronique public ou secret (lot 4) : les membres pointés présents
//     votent depuis leur lien personnel, une fois par voix portée. La base fige
//     la liste des voix à l'ouverture et compte elle-même les votes.
//   • Membre sans téléphone : le scrutateur enregistre son vote (public) ou le
//     note « a voté sur papier » (secret), puis saisit les totaux papier.
//   • Vote secret : aucun décompte avant la clôture, aucun choix individuel,
//     même pour un admin. Seuls les totaux sortent, une fois l'urne fermée.
// Quorum, voix et résultats sont toujours calculés par la base.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Ban, CheckCircle2, Gavel, Lock, Smartphone, XCircle } from "lucide-react";
import { CATEGORY_LABELS, VOTE_MODE_LABELS } from "../../../lib/assembly";
import {
  CHANNEL_LABELS, VOTE_CHOICE_LABELS, VOTE_STATUS_LABELS, activeVote, allowedSessionModes, defaultSessionMode,
  isElectronicMode, isSecretMode, participationLine, sessionCodeMessage, sumTotals, timeLome,
} from "../../../lib/assemblySession";
import { Btn, LabeledField, Modal, Panel, ReasonModal } from "./ui.jsx";

const numCls = "w-full h-9 px-3 rounded-lg border border-border bg-background text-sm tabular-nums";
const TOTAL_FIELDS = [
  ["votes_for", "Pour"],
  ["votes_against", "Contre"],
  ["abstentions", "Abstentions"],
  ["blanks", "Blancs ou nuls"],
];
const PAPER_FIELDS = TOTAL_FIELDS.slice(0, 3);

// Totaux d'un vote à main levée ou papier (lot 3)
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

// Totaux des bulletins papier d'un vote électronique secret. Les chiffres
// saisis ne sont jamais réaffichés (ils restent secrets jusqu'à la clôture).
function PaperTotalsForm({ paperVoices, entered, enteredBallots, onSave, busy }) {
  const [t, setT] = useState({ votes_for: "", votes_against: "", abstentions: "" });
  const sum = sumTotals(t);
  const over = sum > paperVoices;
  const complete = PAPER_FIELDS.every(([k]) => t[k] !== "");
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(t); setT({ votes_for: "", votes_against: "", abstentions: "" }); }}
      className="mt-3 rounded-lg bg-muted/40 p-3">
      <p className="text-sm font-medium">Bulletins papier : {paperVoices} voix notée(s) « a voté sur papier »</p>
      <p className="text-xs text-muted-foreground mb-2">
        {entered
          ? `Totaux papier saisis (${enteredBallots} bulletin(s)). Une nouvelle saisie les remplace.`
          : "Après le dépouillement de l'urne papier, saisis les totaux. La somme doit égaler le nombre de voix « papier »."}
      </p>
      <div className="grid grid-cols-3 gap-2">
        {PAPER_FIELDS.map(([k, label]) => (
          <LabeledField key={k} label={label}>
            <input type="number" inputMode="numeric" min={0} max={paperVoices} required
              value={t[k]} onChange={(e) => setT({ ...t, [k]: e.target.value })} className={numCls} />
          </LabeledField>
        ))}
      </div>
      <p className={`text-xs mt-1 ${over || (complete && sum !== paperVoices) ? "text-red-700 font-semibold" : "text-muted-foreground"}`}
        aria-live="polite">
        {sum} bulletin(s) sur {paperVoices}{over ? " — trop de bulletins : la base refusera" : complete && sum !== paperVoices ? " — la clôture exigera l'égalité" : ""}.
      </p>
      <div className="mt-2"><Btn type="submit" small tone="primary" disabled={busy || over || !complete}>Enregistrer les totaux papier</Btn></div>
    </form>
  );
}

// Vote assisté : liste des voix qui n'ont pas encore voté
function AssistedVote({ vote, busy, onAssist }) {
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(null);   // { voice, choice }
  const secret = vote.mode === "electronic_secret";
  const waiting = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (vote.electronic?.voices || []).filter((x) => !x.voted
      && (!q || (x.voice_name || "").toLowerCase().includes(q) || (x.holder_name || "").toLowerCase().includes(q)));
  }, [vote.electronic, query]);

  return (
    <details className="mt-3 rounded-lg border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
        Vote assisté (membre sans téléphone) — {waiting.length} voix en attente
      </summary>
      <div className="px-3 pb-3">
        <p className="text-xs text-muted-foreground mb-2">
          {secret
            ? "Vote secret : remets un bulletin papier au membre, puis note sa voix « a voté sur papier ». Son choix n'est jamais saisi ici."
            : "Vote public : enregistre le choix exprimé devant toi par le membre présent."}
        </p>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un nom"
          aria-label="Rechercher une voix" className="w-full h-9 px-3 rounded-lg border border-border bg-background text-sm mb-2" />
        <ul className="divide-y divide-border max-h-72 overflow-y-auto">
          {waiting.map((x) => (
            <li key={x.voice_id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">
                {x.voice_name || "[À compléter]"}
                {x.voice_id !== x.holder_id && <span className="text-xs text-muted-foreground"> — procuration portée par {x.holder_name}</span>}
              </span>
              <span className="flex flex-wrap gap-1">
                {secret
                  ? <Btn small disabled={busy} onClick={() => setPending({ voice: x, choice: null })}>A voté sur papier</Btn>
                  : Object.entries(VOTE_CHOICE_LABELS).map(([c, label]) => (
                    <Btn key={c} small disabled={busy} onClick={() => setPending({ voice: x, choice: c })}>{label}</Btn>
                  ))}
              </span>
            </li>
          ))}
          {waiting.length === 0 && <li className="py-2 text-sm text-muted-foreground">Toutes les voix ont voté.</li>}
        </ul>
      </div>
      {pending && (
        <Modal title="Confirmer le vote assisté" onClose={() => setPending(null)}>
          <p className="text-sm mb-3">
            {pending.choice
              ? <>Enregistrer <strong>{VOTE_CHOICE_LABELS[pending.choice]}</strong> pour la voix de <strong>{pending.voice.voice_name}</strong> ?</>
              : <>Noter que la voix de <strong>{pending.voice.voice_name}</strong> a voté sur papier ?</>}
            {" "}C'est définitif : une voix ne vote qu'une fois.
          </p>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setPending(null)}>Annuler</Btn>
            <Btn tone="primary" disabled={busy} onClick={async () => {
              const ok = await onAssist(pending.voice, pending.choice);
              if (ok) setPending(null);
            }}>Confirmer</Btn>
          </div>
        </Modal>
      )}
    </details>
  );
}

// Détail d'un vote électronique : qui a voté (et, en public seulement, quoi)
function VoicesDetail({ vote }) {
  const voices = vote.electronic?.voices || [];
  if (voices.length === 0) return null;
  const pub = vote.mode === "electronic_public";
  return (
    <details className="mt-2">
      <summary className="text-xs cursor-pointer text-muted-foreground">
        {pub ? "Détail nominatif du vote (vote public)" : "Émargement du vote (qui a voté, jamais quoi)"}
      </summary>
      <ul className="text-xs mt-1 space-y-0.5">
        {voices.map((x) => (
          <li key={x.voice_id}>
            {x.voice_name}
            {x.voice_id !== x.holder_id && ` (procuration, portée par ${x.holder_name})`} :{" "}
            {x.voted
              ? `${pub ? VOTE_CHOICE_LABELS[x.choice] : "a voté"} · ${CHANNEL_LABELS[x.channel] || x.channel}`
              : "n'a pas voté"}
          </li>
        ))}
      </ul>
    </details>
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
    const out = await act("assembly_admin_open_vote", {
      p_resolution_id: r.id, p_mode: mode, p_at: isElectronicMode(mode) ? null : backdateIso,
    }, { success: `Vote ouvert sur la résolution n° ${r.numero}` });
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

  async function savePaperTotals(vote, t) {
    await act("assembly_session_enter_paper_totals", {
      p_vote_id: vote.id, p_for: Number(t.votes_for), p_against: Number(t.votes_against),
      p_abstentions: Number(t.abstentions),
    }, { success: "Totaux papier enregistrés" });
  }

  async function assist(vote, voice, choice) {
    const out = await act("assembly_session_assisted_vote", {
      p_vote_id: vote.id, p_voice_member_id: voice.voice_id, p_choice: choice,
    }, { success: choice ? "Vote enregistré" : "Voix notée « a voté sur papier »" });
    return Boolean(out?.ok);
  }

  async function closeVote(vote, castingValue = null) {
    const out = await act("assembly_admin_close_vote", { p_vote_id: vote.id, p_casting: castingValue },
      { success: "Vote clos : résultat enregistré" });
    if (out?.ok === false && out.code === "CASTING_VOTE_REQUIRED") setCasting({ vote, preview: out.preview });
    else if (out?.ok) setCasting(null);
  }

  return (
    <Panel title="Votes"
      subtitle="Main levée, bulletin papier ou électronique (public ou secret). Ouverture et clôture par un admin. Le quorum est revérifié à chaque ouverture.">
      {st.resolutions.length === 0 && <p className="text-sm text-muted-foreground">Aucune résolution à l'ordre du jour.</p>}
      <ul className="space-y-3">
        {st.resolutions.map((r) => {
          const v = activeVote(r);
          const voided = r.votes.filter((x) => x.status === "voided");
          const preview = v ? previews[v.id] : null;
          const modesAllowed = allowedSessionModes(r.vote_mode);
          const chosenMode = modes[r.id] || defaultSessionMode(r.vote_mode);
          const electronic = v && isElectronicMode(v.mode);
          const e = v?.electronic;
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
                    {v.status === "open" ? (v.ballot_box_closed_at ? "Urne fermée" : VOTE_STATUS_LABELS.open) : v.adopted ? "Adoptée" : "Rejetée"}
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
                  <div className="mt-3">
                    <div className="flex flex-wrap items-end gap-2">
                      <LabeledField label="Mode de vote">
                        <select value={chosenMode} onChange={(ev) => setModes({ ...modes, [r.id]: ev.target.value })}
                          className="h-9 px-3 rounded-lg border border-border bg-background text-sm">
                          {modesAllowed.map((m) => <option key={m} value={m}>{VOTE_MODE_LABELS[m]}</option>)}
                        </select>
                      </LabeledField>
                      <Btn small tone="primary" icon={Gavel} onClick={() => openVote(r)} disabled={busy || !r.category}>Ouvrir le vote</Btn>
                      {!r.category && <span className="text-xs text-red-700">Catégorie manquante : impossible de calculer la majorité.</span>}
                    </div>
                    {isElectronicMode(chosenMode) && (
                      <p className="text-xs text-muted-foreground mt-1">
                        Les membres pointés présents voteront depuis leur lien personnel. Les voix sont figées à l'ouverture :
                        un membre pointé après l'ouverture ne vote pas sur cette résolution.
                        {backdateIso && " La saisie après coup ne s'applique pas à un vote électronique (ouvert en direct)."}
                      </p>
                    )}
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

                  {electronic ? (
                    <>
                      <p className="text-sm mt-1 flex items-center gap-1.5" aria-live="polite">
                        <Smartphone className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <strong>{participationLine(e?.cast, v.voices_total)}</strong>
                        {e?.cast_paper > 0 && <span className="text-muted-foreground">(dont {e.cast_paper} sur papier)</span>}
                      </p>
                      {v.mode === "electronic_public" && e?.live && (
                        <p className="text-sm">
                          En direct : {e.live.for} pour, {e.live.against} contre, {e.live.abstention} abstention(s).
                        </p>
                      )}
                      {v.mode === "electronic_secret" && (
                        <p className="text-xs text-muted-foreground">Vote secret : aucun décompte avant la fermeture de l'urne, pour personne.</p>
                      )}
                      {v.ballot_box_closed_at && (
                        <p className="text-xs text-amber-800 mt-1">Urne fermée à {timeLome(v.ballot_box_closed_at)} : plus aucun vote n'est accepté.</p>
                      )}
                      {canTeller && !v.ballot_box_closed_at && <AssistedVote vote={v} busy={busy} onAssist={(voice, c) => assist(v, voice, c)} />}
                      {canTeller && v.mode === "electronic_secret" && e?.cast_paper > 0 && (
                        <PaperTotalsForm paperVoices={e.cast_paper} entered={e.paper_entered} enteredBallots={e.paper_ballots}
                          busy={busy} onSave={(t) => savePaperTotals(v, t)} />
                      )}
                      <VoicesDetail vote={v} />
                    </>
                  ) : (
                    <>
                      {v.totals_entered_at && (
                        <p className="text-xs text-muted-foreground">Totaux saisis à {timeLome(v.totals_entered_at)} : {v.votes_for} pour, {v.votes_against} contre, {v.abstentions} abstention(s), {v.blanks} blanc(s).</p>
                      )}
                      {canTeller && <TotalsForm key={`${v.id}-${v.totals_entered_at || ""}`} vote={v} busy={busy} onSave={(t) => saveTotals(v, t)} />}
                      {preview && <p className="text-sm mt-2 font-medium" aria-live="polite">Aperçu : {preview.explanation}</p>}
                    </>
                  )}

                  {isAdmin && (
                    <div className="flex flex-wrap gap-2 mt-3">
                      <Btn small tone="primary" icon={Lock} onClick={() => closeVote(v)}
                        disabled={busy || (!electronic && !v.totals_entered_at)}>
                        {electronic ? (v.ballot_box_closed_at ? "Proclamer le résultat" : "Fermer l'urne et proclamer") : "Clore le vote"}
                      </Btn>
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
                  <p className="text-xs text-muted-foreground">
                    {VOTE_MODE_LABELS[v.mode]} · clos à {timeLome(v.closed_at)} · {v.voices_total} voix appelées
                    {electronic && e ? ` · ${participationLine(e.cast, v.voices_total)}` : ""}
                  </p>
                  {electronic && <VoicesDetail vote={v} />}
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
          {st.rules.secret_casting_vote && isSecretMode(casting.vote.mode) && (
            <p className="text-sm mb-2">Règle retenue pour un vote secret : « {st.rules.secret_casting_vote} ».</p>
          )}
          {isElectronicMode(casting.vote.mode) && (
            <p className="text-sm mb-2">L'urne est fermée : plus aucun vote ne peut modifier ce décompte.</p>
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
          text={isElectronicMode(voiding.mode)
            ? "Le vote reste visible dans l'historique et le journal ; les bulletins secrets non comptés sont effacés. La résolution pourra être revotée (nouvelle liste de voix)."
            : "Le vote reste visible dans l'historique et le journal. La résolution pourra être revotée."}
          confirmLabel="Annuler le vote" onCancel={() => setVoiding(null)}
          onConfirm={async (reason) => {
            const out = await act("assembly_admin_void_vote", { p_vote_id: voiding.id, p_reason: reason }, { success: "Vote annulé" });
            if (out?.ok) setVoiding(null);
          }} />
      )}
    </Panel>
  );
}
