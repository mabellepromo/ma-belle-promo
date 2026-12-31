// Onglet « Tenir » (lot 3) : le mode séance.
//   • quorum en direct (calculé par la base, actualisé toutes les 5 secondes) ;
//   • ouverture de séance, constat de carence et 2e convocation, clôture ;
//   • bureau de séance et rôles de séance (secrétaire, scrutateurs) ;
//   • émargement sur place / en ligne, départs, procurations neutralisées ;
//   • déroulé : point en cours, chronomètre, notes horodatées ;
//   • votes à main levée et à bulletin papier (SessionVotes) ;
//   • vue à projeter, sans aucune donnée personnelle (SessionScreen).
// Coupure réseau : pointages et notes sont gardés sur l'appareil et renvoyés
// avec leur heure réelle. La base revérifie chaque droit et chaque règle.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle, CheckCircle2, Circle, Clock, DoorOpen, Loader2, LogOut, MonitorPlay, Printer, RefreshCw, Trash2,
  Undo2, UserCheck, Video, WifiOff,
} from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { openDoc } from "../../../lib/documentGenerators";
import { RULE_PARAM_LABELS, formatDay } from "../../../lib/assembly";
import {
  PRESENCE_LABELS, PROXY_USAGE_LABELS, ROLE_LABELS, buildNoQuorumHtml, elapsedSince, enqueue, filterMembers,
  formatElapsed, isNetworkError, isoToLomeInput, lomeInputToIso, newClientKey, queueKey, readQueue,
  sessionCodeMessage, timeLome, voicesOf, writeQueue,
} from "../../../lib/assemblySession";
import { Btn, IconBtn, LabeledField, Modal, Panel, readableError } from "./ui.jsx";
import SessionVotes from "./SessionVotes.jsx";
import SessionScreen from "./SessionScreen.jsx";

const POLL_MS = 5000;
const inputCls = "w-full h-9 px-3 rounded-lg border border-border bg-background text-sm";

// Appel RPC qui distingue la coupure réseau (à réessayer) du refus de la base
async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const e = new Error(readableError(error));
    e.network = isNetworkError(error) || (typeof navigator !== "undefined" && navigator.onLine === false);
    throw e;
  }
  return data;
}

function Stat({ label, value, sub, tone }) {
  return (
    <div className={`rounded-xl border p-3 ${tone === "ok" ? "border-green-600 bg-green-50 dark:bg-green-950/30" : tone === "ko" ? "border-red-400 bg-red-50 dark:bg-red-950/30" : "border-border bg-background"}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Check({ ok, children }) {
  const Icon = ok ? CheckCircle2 : Circle;
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${ok ? "text-green-700" : "text-amber-600"}`} aria-hidden="true" />
      <span><span className="sr-only">{ok ? "Fait : " : "À faire : "}</span>{children}</span>
    </li>
  );
}

export default function SessionPanel({ assembly, meta, rulesList, onStatusChanged }) {
  const qKey = queueKey(assembly.id);
  const draftKey = `mbp-seance-brouillon-${assembly.id}`;
  const [st, setSt] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [queue, setQueue] = useState(() => readQueue(window.localStorage, qKey));
  const [clockOffset, setClockOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [backdate, setBackdate] = useState("");          // admin : saisie après coup (heure de Lomé)
  const [screenOpen, setScreenOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [onlineFor, setOnlineFor] = useState(null);      // membre à pointer en ligne
  const [cancelFor, setCancelFor] = useState(null);      // pointage à annuler
  const [openModal, setOpenModal] = useState(null);      // { counts } refus d'ouverture
  const [carence, setCarence] = useState(null);          // { date, time }
  const [confirmClose, setConfirmClose] = useState(false);
  const [roleForm, setRoleForm] = useState({ role: "secretary", member_id: "", person_name: "", account_email: "" });
  const [newNote, setNewNote] = useState(() => window.localStorage.getItem(draftKey) || "");
  const [noteItem, setNoteItem] = useState("");
  const [editing, setEditing] = useState(null);          // { client_key, body, agenda_item_id }
  const queueRef = useRef(queue);
  const flushing = useRef(false);
  const lastStatus = useRef(meta.status);

  const backdateIso = st?.is_admin ? lomeInputToIso(backdate) : null;

  const updateQueue = useCallback((list) => {
    queueRef.current = list;
    setQueue(list);
    writeQueue(window.localStorage, qKey, list);
  }, [qKey]);

  const load = useCallback(async () => {
    try {
      const data = await rpc("assembly_session_state", { p_assembly_id: assembly.id });
      setSt(data);
      setError(null);
      setOffline(false);
      setClockOffset(new Date(data.now).getTime() - Date.now());
    } catch (e) {
      if (e.network) setOffline(true);
      else setError(e.message);
    }
  }, [assembly.id]);

  // Renvoie dans l'ordre les actions gardées pendant une coupure
  const flush = useCallback(async () => {
    if (flushing.current || queueRef.current.length === 0) return;
    flushing.current = true;
    try {
      while (queueRef.current.length > 0) {
        const item = queueRef.current[0];
        try {
          await rpc(item.rpc, item.args);
        } catch (e) {
          if (e.network) { setOffline(true); return; }
          toast.error(`${item.label} : ${e.message}`);
        }
        updateQueue(queueRef.current.slice(1));
      }
      setOffline(false);
    } finally {
      flushing.current = false;
    }
  }, [updateQueue]);

  useEffect(() => { load(); }, [load]);

  // Actualisation régulière (onglet visible) et reprise dès le retour du réseau
  useEffect(() => {
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      await flush();
      await load();
    };
    const id = window.setInterval(tick, POLL_MS);
    window.addEventListener("online", tick);
    return () => { window.clearInterval(id); window.removeEventListener("online", tick); };
  }, [flush, load]);

  // Chronomètre : une seconde
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Le statut change (ouverture, carence, clôture) : l'en-tête se met à jour
  useEffect(() => {
    if (st && st.status !== lastStatus.current) {
      lastStatus.current = st.status;
      onStatusChanged?.();
    }
  }, [st, onStatusChanged]);

  // Brouillon de note gardé sur l'appareil à chaque frappe
  useEffect(() => {
    try {
      if (newNote) window.localStorage.setItem(draftKey, newNote);
      else window.localStorage.removeItem(draftKey);
    } catch { /* stockage indisponible */ }
  }, [newNote, draftKey]);

  // Action : renvoie la réponse de la base ; si queueable et coupure réseau,
  // l'action est gardée et renvoyée plus tard (avec son heure réelle).
  async function act(name, args, { label = "Action", queueable = false, success } = {}) {
    if (queueable && queueRef.current.length > 0) {
      updateQueue(enqueue(queueRef.current, { id: newClientKey(), rpc: name, args, label }));
      flush();
      return { queued: true };
    }
    setBusy(true);
    try {
      const out = await rpc(name, args);
      if (success && out?.ok !== false) toast.success(success);
      await load();
      return out;
    } catch (e) {
      if (e.network && queueable) {
        updateQueue(enqueue(queueRef.current, { id: newClientKey(), rpc: name, args, label }));
        setOffline(true);
        toast.message("Hors connexion : action gardée sur cet appareil, elle sera renvoyée automatiquement.");
        return { queued: true };
      }
      toast.error(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  const pendingMembers = useMemo(
    () => new Set(queue.map((q) => q.args?.p_member_id).filter(Boolean)),
    [queue],
  );

  if (error) {
    return (
      <Panel title="Tenir la séance">
        <p className="text-sm text-red-700" role="alert">{error}</p>
        <div className="mt-2"><Btn small icon={RefreshCw} onClick={load}>Réessayer</Btn></div>
      </Panel>
    );
  }
  if (!st) {
    return <div className="flex items-center gap-2 py-10 text-muted-foreground text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</div>;
  }

  const isAdmin = st.is_admin;
  const myRoles = st.my_roles || [];
  const canSecretary = isAdmin || myRoles.includes("secretary");
  const canChair = canSecretary || myRoles.includes("chair");
  const canTeller = isAdmin || myRoles.includes("teller");
  const running = ["convened", "open"].includes(st.status);
  const c = st.counts;
  const session = st.session;
  const atNow = () => backdateIso || new Date().toISOString();
  const missingParams = ["represented_in_quorum", "abstentions_in_base", "represented_in_two_thirds", "secret_casting_vote"]
    .filter((k) => st.rules[k] === null || st.rules[k] === "");
  const shown = filterMembers(st.members, query, filter);
  const currentIndex = st.agenda.findIndex((a) => a.id === session?.current_item_id);
  const currentItem = currentIndex >= 0 ? st.agenda[currentIndex] : null;
  const itemElapsed = currentItem ? elapsedSince(session.current_item_started_at, nowMs, clockOffset) : 0;
  const overTime = currentItem?.duration_min ? itemElapsed > currentItem.duration_min * 60 : false;

  if (!["convened", "open", "closed", "minutes_signed", "archived"].includes(st.status)) {
    return (
      <Panel title="Tenir la séance" subtitle="Disponible quand l'assemblée est convoquée.">
        <p className="text-sm text-muted-foreground">
          Le jour J, cet onglet sert à l'émargement, au quorum en direct, au déroulé et aux votes.
          En attendant, prépare le bureau de séance et imprime le dossier de secours (onglet Préparer).
        </p>
      </Panel>
    );
  }

  // ── Actions ──
  function checkIn(member, mode, identity = false) {
    act("assembly_session_check_in", {
      p_assembly_id: assembly.id, p_member_id: member.member_id, p_mode: mode,
      p_identity_confirmed: identity, p_at: atNow(),
    }, { label: `Pointage de ${member.name}`, queueable: true });
  }

  function checkOut(member) {
    act("assembly_session_check_out", { p_assembly_id: assembly.id, p_member_id: member.member_id, p_at: atNow() },
      { label: `Départ de ${member.name}`, queueable: true });
  }

  async function openSession() {
    const out = await act("assembly_admin_open_session", { p_assembly_id: assembly.id, p_at: backdateIso },
      { success: "Séance ouverte : quorum atteint" });
    if (out?.ok === false) {
      if (out.code === "QUORUM_NOT_REACHED") setOpenModal({ counts: out.counts });
      else toast.error(sessionCodeMessage(out.code));
    }
  }

  async function recordNoQuorum(e) {
    e.preventDefault();
    const out = await act("assembly_admin_record_no_quorum", {
      p_assembly_id: assembly.id, p_second_date: carence.date || null,
      p_second_time: carence.time || null, p_at: backdateIso,
    }, { success: "Carence constatée : la 2e assemblée est créée en brouillon, avec le même ordre du jour" });
    if (out?.ok) { setCarence(null); setOpenModal(null); }
  }

  async function closeSession() {
    const out = await act("assembly_admin_close_session", { p_assembly_id: assembly.id, p_at: backdateIso },
      { success: "Séance close" });
    if (out?.ok) setConfirmClose(false);
  }

  async function addRole(e) {
    e.preventDefault();
    const out = await act("assembly_admin_set_session_role", {
      p_assembly_id: assembly.id, p_role: roleForm.role,
      p_person_name: roleForm.person_name || null, p_member_id: roleForm.member_id || null,
      p_account_email: roleForm.account_email || null,
    }, { success: "Rôle de séance enregistré" });
    if (out?.ok) setRoleForm({ role: roleForm.role, member_id: "", person_name: "", account_email: "" });
  }

  async function saveNewNote(e) {
    e.preventDefault();
    const body = newNote.trim();
    if (!body) return;
    const out = await act("assembly_session_save_note", {
      p_assembly_id: assembly.id, p_client_key: newClientKey(), p_body: body,
      p_item_id: noteItem || session?.current_item_id || null,
    }, { label: "Note de séance", queueable: true });
    if (out) setNewNote("");
  }

  async function saveEdit() {
    const out = await act("assembly_session_save_note", {
      p_assembly_id: assembly.id, p_client_key: editing.client_key, p_body: editing.body,
      p_item_id: editing.agenda_item_id || null,
    }, { label: "Note de séance", queueable: true });
    if (out) setEditing(null);
  }

  async function printNoQuorum() {
    let second = null;
    if (session?.second_assembly_id) {
      const { data } = await supabase.from("assemblees").select("date, heure")
        .eq("id", session.second_assembly_id).maybeSingle();
      second = data;
    }
    openDoc(buildNoQuorumHtml({
      assembly, session, roles: st.roles, members: st.members, agenda: st.agenda, rules: rulesList, secondAssembly: second,
    }), "pv-de-carence.html");
  }

  return (
    <div className="space-y-4">
      {/* ── Quorum en direct ── */}
      <Panel title="Quorum en direct"
        subtitle={`Calculé par la base à ${timeLome(c.at)} (heure de Lomé), actualisé toutes les 5 secondes.`}
        actions={<>
          <Btn small icon={MonitorPlay} onClick={() => {
            document.documentElement.requestFullscreen?.().catch(() => {});
            setScreenOpen(true);
          }}>Vue à projeter</Btn>
          <Btn small icon={RefreshCw} onClick={load} disabled={busy}>Actualiser</Btn>
        </>}>
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <Stat label="Présents" value={c.present} sub={`${c.onsite} sur place · ${c.online} en ligne`} />
          <Stat label="Représentés" value={c.represented}
            sub={c.neutralized ? `${c.neutralized} procuration(s) neutralisée(s)` : "procurations valables"} />
          <Stat label="Voix" value={c.voices} sub="présents + représentés" />
          <Stat label="Quorum requis" value={c.second_convocation ? "—" : (c.required ?? "?")}
            sub={`base : ${c.base} membres actifs`} />
          <Stat label="Quorum" value={c.reached ? "Atteint" : "Non atteint"} tone={c.reached ? "ok" : "ko"}
            sub={c.represented_in_quorum === null ? "paramètre non tranché" : (c.represented_in_quorum ? "représentés comptés" : "représentés non comptés")} />
        </div>
        <p className="text-sm mt-3" aria-live="polite">{c.explanation}</p>
        {offline && (
          <p className="text-sm text-amber-700 mt-2 flex items-center gap-1.5" role="status">
            <WifiOff className="w-4 h-4" aria-hidden="true" /> Connexion perdue : les chiffres affichés datent de la dernière actualisation.
          </p>
        )}
        {queue.length > 0 && (
          <p className="text-sm text-amber-700 mt-1" role="status">
            {queue.length} action(s) gardée(s) sur cet appareil, en attente d'envoi. Ne ferme pas cette page.
          </p>
        )}
        {backdateIso && (
          <p className="text-sm text-red-700 font-semibold mt-1" role="status">
            Saisie après coup active : les actions sont enregistrées à {timeLome(backdateIso)} le {formatDay(backdateIso.slice(0, 10))}.
          </p>
        )}
      </Panel>

      {/* ── Ouverture, carence, clôture ── */}
      <Panel title="Séance" subtitle={
        st.status === "convened" ? "L'admin ouvre la séance quand le quorum est atteint, ou constate la carence."
          : st.status === "open" ? `Séance ouverte à ${timeLome(session?.opened_at)}.`
            : session?.outcome === "no_quorum" ? `Carence constatée à ${timeLome(session.no_quorum_at)}.`
              : session?.closed_at ? `Séance close à ${timeLome(session.closed_at)}.` : "Séance terminée."
      }>
        {st.status === "convened" && (
          <>
            <ul className="space-y-1 mb-3">
              <Check ok={st.proxy_configured}>Procurations configurées (liste des membres et des procurations)</Check>
              <Check ok={st.rules_validated}>Règles validées par un admin</Check>
              <Check ok={missingParams.length === 0}>
                Paramètres tranchés{missingParams.length > 0 && ` : manque ${missingParams.map((k) => RULE_PARAM_LABELS[k] || k).join(", ")}`}
              </Check>
              <Check ok={st.roles.some((r) => r.role === "chair")}>Président·e de séance désigné·e</Check>
              <Check ok={st.roles.some((r) => r.role === "secretary")}>Secrétaire de séance désigné·e</Check>
            </ul>
            {isAdmin ? (
              <div className="flex flex-wrap gap-2">
                <Btn tone="primary" icon={DoorOpen} onClick={openSession} disabled={busy}>Ouvrir la séance</Btn>
                {!c.second_convocation && (
                  <Btn tone="danger" icon={AlertTriangle} disabled={busy}
                    onClick={() => setCarence({ date: st.fallback_date || "", time: "" })}>Constater la carence</Btn>
                )}
              </div>
            ) : <p className="text-sm text-muted-foreground">Seul un admin ouvre la séance.</p>}
          </>
        )}
        {st.status === "open" && isAdmin && (
          <Btn icon={LogOut} onClick={() => setConfirmClose(true)} disabled={busy}>Clore la séance</Btn>
        )}
        {session?.outcome === "no_quorum" && (
          <div className="space-y-2">
            <p className="text-sm">{session.no_quorum_counts?.explanation}</p>
            <p className="text-sm">La 2e assemblée a été créée en brouillon, avec le même ordre du jour et les mêmes résolutions.
              Elle apparaît dans la liste des assemblées : relis et valide ses règles, configure ses procurations, puis convoque-la.</p>
            <Btn small icon={Printer} onClick={printNoQuorum}>PV de carence</Btn>
          </div>
        )}
        {isAdmin && running && (
          <details className="mt-4">
            <summary className="text-sm cursor-pointer">Saisie après coup (séance tenue sur papier)</summary>
            <p className="text-xs text-muted-foreground mt-2">
              Indique l'heure réelle (heure de Lomé) de chaque action avant de la saisir : arrivée, départ, ouverture, vote.
              Le quorum et les voix sont recalculés à cette heure-là. Laisse vide pour l'heure actuelle.
            </p>
            <div className="flex flex-wrap items-end gap-2 mt-2">
              <LabeledField label="Heure réelle de l'action">
                <input type="datetime-local" value={backdate} onChange={(e) => setBackdate(e.target.value)}
                  max={isoToLomeInput(new Date().toISOString())} className={inputCls} />
              </LabeledField>
              {backdate && <Btn small onClick={() => setBackdate("")}>Revenir à l'heure actuelle</Btn>}
            </div>
          </details>
        )}
      </Panel>

      {/* ── Bureau de séance ── */}
      <Panel title="Bureau de séance"
        subtitle="Président·e, secrétaire(s) et scrutateur(s). Un compte du dashboard indiqué reçoit les droits du rôle pour cette assemblée seulement.">
        {st.roles.length === 0
          ? <p className="text-sm text-muted-foreground">Personne n'est encore désigné.</p>
          : (
            <ul className="divide-y divide-border">
              {st.roles.map((r) => (
                <li key={r.id} className="py-2 flex items-center justify-between gap-2 text-sm">
                  <span><strong>{ROLE_LABELS[r.role]}</strong> : {r.person_name}
                    {r.has_account && <span className="text-xs text-muted-foreground"> · compte : {r.account_email || "oui"}</span>}</span>
                  {isAdmin && !["minutes_signed", "archived"].includes(st.status) && (
                    <IconBtn icon={Trash2} label={`Retirer ${r.person_name}`} tone="danger"
                      onClick={() => act("assembly_admin_remove_session_role", { p_role_id: r.id }, { success: "Rôle retiré" })} />
                  )}
                </li>
              ))}
            </ul>
          )}
        {isAdmin && !["minutes_signed", "archived"].includes(st.status) && (
          <form onSubmit={addRole} className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2 mt-3 items-end">
            <LabeledField label="Rôle">
              <select value={roleForm.role} onChange={(e) => setRoleForm({ ...roleForm, role: e.target.value })} className={inputCls}>
                {Object.entries(ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </LabeledField>
            <LabeledField label="Membre">
              <select value={roleForm.member_id} onChange={(e) => setRoleForm({ ...roleForm, member_id: e.target.value })} className={inputCls}>
                <option value="">— autre personne —</option>
                {st.members.map((m) => <option key={m.member_id} value={m.member_id}>{m.name}</option>)}
              </select>
            </LabeledField>
            {!roleForm.member_id && (
              <LabeledField label="Nom (si ce n'est pas un membre)">
                <input value={roleForm.person_name} onChange={(e) => setRoleForm({ ...roleForm, person_name: e.target.value })}
                  className={inputCls} minLength={2} maxLength={120} />
              </LabeledField>
            )}
            <LabeledField label="Compte du dashboard (facultatif)" hint="Adresse e-mail de connexion">
              <input type="email" value={roleForm.account_email} onChange={(e) => setRoleForm({ ...roleForm, account_email: e.target.value })}
                className={inputCls} />
            </LabeledField>
            <div><Btn type="submit" tone="primary" disabled={busy || (!roleForm.member_id && roleForm.person_name.trim().length < 2)}>Ajouter</Btn></div>
          </form>
        )}
      </Panel>

      {/* ── Émargement ── */}
      <Panel title="Émargement"
        subtitle={`${c.present} présent(s) sur ${st.members.length} membre(s) inscrit(s). En ligne : confirmer l'identité à l'appel.`}>
        {!st.proxy_configured && (
          <p className="text-sm text-amber-700 mb-2">Le module Procurations n'est pas configuré : la liste des membres en vient.</p>
        )}
        <div className="flex flex-wrap gap-2 mb-3">
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un nom"
            aria-label="Rechercher un membre" className={`${inputCls} max-w-xs`} />
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrer" className={`${inputCls} w-auto`}>
            <option value="all">Tous</option>
            <option value="present">Présents</option>
            <option value="absent">Non pointés</option>
          </select>
        </div>
        <ul className="divide-y divide-border">
          {shown.map((m) => (
            <li key={m.member_id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium">{m.name}
                  {m.mode && (
                    <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200">
                      {PRESENCE_LABELS[m.mode]} depuis {timeLome(m.arrived_at)}
                    </span>
                  )}
                  {!m.mode && m.last_departed_at && (
                    <span className="ml-2 text-xs text-muted-foreground">parti·e à {timeLome(m.last_departed_at)}</span>
                  )}
                  {pendingMembers.has(m.member_id) && <span className="ml-2 text-xs text-amber-700">en attente d'envoi</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {m.mode ? `${voicesOf(m)} voix` : "0 voix"}
                  {m.held.length > 0 && ` · procurations : ${m.held.map((h) => `${h.grantor_name} (${PROXY_USAGE_LABELS[h.usage]})`).join(", ")}`}
                  {m.gave_proxy_to && ` · a donné procuration à ${m.gave_proxy_to}`}
                </p>
              </div>
              {canSecretary && running && (
                <div className="flex flex-wrap gap-1.5">
                  {m.mode !== "onsite" && <Btn small icon={UserCheck} onClick={() => checkIn(m, "onsite")} disabled={busy}>Sur place</Btn>}
                  {m.mode !== "online" && <Btn small icon={Video} onClick={() => setOnlineFor(m)} disabled={busy}>En ligne</Btn>}
                  {m.mode && <Btn small icon={LogOut} onClick={() => checkOut(m)} disabled={busy}>Départ</Btn>}
                  {m.periods > 0 && <IconBtn icon={Undo2} label={`Annuler le dernier pointage de ${m.name}`} onClick={() => setCancelFor(m)} />}
                </div>
              )}
            </li>
          ))}
          {shown.length === 0 && <li className="py-3 text-sm text-muted-foreground">Aucun membre.</li>}
        </ul>
      </Panel>

      {/* ── Déroulé ── */}
      <Panel title="Déroulé" subtitle="Point en cours, chronomètre et notes horodatées (enregistrées automatiquement sur l'appareil).">
        {currentItem ? (
          <div className="rounded-xl border border-border bg-background p-3 mb-3">
            <p className="text-xs text-muted-foreground">Point en cours</p>
            <p className="font-semibold">{currentIndex + 1}. {currentItem.title}</p>
            <p className={`text-2xl font-bold tabular-nums flex items-center gap-2 ${overTime ? "text-amber-700" : ""}`} aria-live="off">
              <Clock className="w-5 h-5" aria-hidden="true" />{formatElapsed(itemElapsed)}
              {currentItem.duration_min ? <span className="text-sm font-normal text-muted-foreground">/ {currentItem.duration_min} min prévues{overTime ? " — dépassé" : ""}</span> : null}
            </p>
          </div>
        ) : st.status === "open" && <p className="text-sm text-muted-foreground mb-3">Aucun point en cours.</p>}
        {st.agenda.length === 0
          ? <p className="text-sm text-muted-foreground">L'ordre du jour est vide.</p>
          : (
            <ol className="space-y-1 mb-4">
              {st.agenda.map((a, i) => (
                <li key={a.id} className={`flex items-center justify-between gap-2 text-sm rounded-lg px-2 py-1 ${a.id === currentItem?.id ? "bg-primary/10 font-semibold" : ""}`}>
                  <span>{i + 1}. {a.title}{a.duration_min ? ` (${a.duration_min} min)` : ""}{a.speaker ? ` — ${a.speaker}` : ""}</span>
                  {canChair && st.status === "open" && a.id !== currentItem?.id && (
                    <Btn small onClick={() => act("assembly_session_set_item", { p_assembly_id: assembly.id, p_item_id: a.id })} disabled={busy}>Démarrer</Btn>
                  )}
                </li>
              ))}
            </ol>
          )}
        {canChair && st.status === "open" && currentItem && (
          <div className="mb-4"><Btn small onClick={() => act("assembly_session_set_item", { p_assembly_id: assembly.id, p_item_id: null })} disabled={busy}>Terminer le point en cours</Btn></div>
        )}

        <h4 className="text-sm font-semibold mb-2">Notes de séance</h4>
        {canSecretary && ["convened", "open", "closed"].includes(st.status) && (
          <form onSubmit={saveNewNote} className="space-y-2 mb-3">
            <textarea value={newNote} onChange={(e) => setNewNote(e.target.value)} rows={3} maxLength={20000}
              aria-label="Nouvelle note" placeholder="Résumé des débats, interventions, incidents…"
              className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm" />
            <div className="flex flex-wrap gap-2 items-center">
              <select value={noteItem} onChange={(e) => setNoteItem(e.target.value)} aria-label="Point de l'ordre du jour" className={`${inputCls} w-auto`}>
                <option value="">{currentItem ? "Point en cours" : "Sans point précis"}</option>
                {st.agenda.map((a, i) => <option key={a.id} value={a.id}>{i + 1}. {a.title}</option>)}
              </select>
              <Btn type="submit" tone="primary" small disabled={!newNote.trim()}>Ajouter la note</Btn>
            </div>
          </form>
        )}
        {st.notes.length === 0
          ? <p className="text-sm text-muted-foreground">Aucune note.</p>
          : (
            <ul className="space-y-2">
              {st.notes.map((n) => (
                <li key={n.id} className="rounded-lg border border-border p-2">
                  <p className="text-xs text-muted-foreground">
                    {timeLome(n.created_at)}{n.updated_at !== n.created_at && ` (modifiée à ${timeLome(n.updated_at)})`}
                    {n.agenda_item_id && ` · ${st.agenda.find((a) => a.id === n.agenda_item_id)?.title || ""}`}
                  </p>
                  {editing?.client_key === n.client_key ? (
                    <div className="space-y-2 mt-1">
                      <textarea value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} rows={3}
                        aria-label="Modifier la note" className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm" />
                      <div className="flex gap-2">
                        <Btn small tone="primary" onClick={saveEdit}>Enregistrer</Btn>
                        <Btn small onClick={() => setEditing(null)}>Annuler</Btn>
                      </div>
                      <p className="text-[11px] text-muted-foreground">Texte vide = suppression de la note.</p>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm whitespace-pre-wrap">{n.body}</p>
                      {canSecretary && ["convened", "open", "closed"].includes(st.status) && (
                        <Btn small onClick={() => setEditing({ client_key: n.client_key, body: n.body, agenda_item_id: n.agenda_item_id })}>Modifier</Btn>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
      </Panel>

      {/* ── Votes ── */}
      <SessionVotes st={st} act={act} busy={busy} isAdmin={isAdmin} canTeller={canTeller} backdateIso={backdateIso} />

      {/* ── Fenêtres ── */}
      {onlineFor && (
        <Modal title={`Pointer en ligne : ${onlineFor.name}`} onClose={() => setOnlineFor(null)}>
          <form onSubmit={(e) => { e.preventDefault(); checkIn(onlineFor, "online", true); setOnlineFor(null); }}>
            <p className="text-sm mb-3">À l'appel, vérifie que la personne connectée est bien {onlineFor.name} (visage, voix ou question convenue).</p>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" required className="mt-1" />
              J'ai confirmé l'identité de ce membre à l'appel.
            </label>
            <div className="flex justify-end gap-2 mt-4">
              <Btn onClick={() => setOnlineFor(null)}>Annuler</Btn>
              <Btn type="submit" tone="primary">Pointer en ligne</Btn>
            </div>
          </form>
        </Modal>
      )}

      {cancelFor && (
        <Modal title={`Annuler le dernier pointage de ${cancelFor.name}`} onClose={() => setCancelFor(null)}>
          <p className="text-sm mb-3">À utiliser seulement pour une erreur de saisie. Si la séance a été ouverte ou un vote ouvert depuis
            ce pointage, l'annulation est refusée : il faut alors enregistrer un départ.</p>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setCancelFor(null)}>Garder</Btn>
            <Btn tone="danger" disabled={busy} onClick={async () => {
              const out = await act("assembly_session_cancel_presence", { p_assembly_id: assembly.id, p_member_id: cancelFor.member_id },
                { success: "Pointage annulé" });
              if (out) setCancelFor(null);
            }}>Annuler le pointage</Btn>
          </div>
        </Modal>
      )}

      {openModal && (
        <Modal title="Quorum non atteint" onClose={() => setOpenModal(null)}>
          <p className="text-sm mb-3">{openModal.counts?.explanation}</p>
          <p className="text-sm text-muted-foreground mb-3">Tu peux attendre d'autres arrivées puis réessayer, ou constater la carence.</p>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setOpenModal(null)}>Attendre</Btn>
            <Btn tone="danger" onClick={() => { setCarence({ date: st.fallback_date || "", time: "" }); setOpenModal(null); }}>Constater la carence</Btn>
          </div>
        </Modal>
      )}

      {carence && (
        <Modal title="Constater la carence" onClose={() => setCarence(null)}>
          <form onSubmit={recordNoQuorum} className="space-y-3">
            <p className="text-sm">{c.explanation}</p>
            <p className="text-sm">L'assemblée sera close. Une 2e assemblée sera créée en brouillon, avec le même ordre du jour et les mêmes
              résolutions, au plus tard {st.rules.second_convocation_max_days ?? 15} jours après. Les procurations ne sont pas recopiées.</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <LabeledField label="Date de la 2e assemblée" hint={st.fallback_date ? `Date de repli prévue : ${formatDay(st.fallback_date)}` : "Aucune date de repli saisie"}>
                <input type="date" required value={carence.date} onChange={(e) => setCarence({ ...carence, date: e.target.value })} className={inputCls} />
              </LabeledField>
              <LabeledField label="Heure (Lomé), facultative" hint="Sinon, la même heure">
                <input type="time" value={carence.time} onChange={(e) => setCarence({ ...carence, time: e.target.value })} className={inputCls} />
              </LabeledField>
            </div>
            <div className="flex justify-end gap-2">
              <Btn onClick={() => setCarence(null)}>Annuler</Btn>
              <Btn type="submit" tone="danger" disabled={busy || !carence.date}>Constater la carence</Btn>
            </div>
          </form>
        </Modal>
      )}

      {confirmClose && (
        <Modal title="Clore la séance" onClose={() => setConfirmClose(false)}>
          <p className="text-sm mb-3">Plus aucun pointage ni vote ne sera possible. Les notes restent modifiables jusqu'à la signature du PV.</p>
          <div className="flex justify-end gap-2">
            <Btn onClick={() => setConfirmClose(false)}>Annuler</Btn>
            <Btn tone="primary" onClick={closeSession} disabled={busy}>Clore la séance</Btn>
          </div>
        </Modal>
      )}

      {screenOpen && <SessionScreen assemblyId={assembly.id} onClose={() => {
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
        setScreenOpen(false);
      }} />}
    </div>
  );
}
