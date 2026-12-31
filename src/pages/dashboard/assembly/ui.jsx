// Petits composants et appel RPC partagés par l'espace « Assemblée ».
import { X } from "lucide-react";
import { supabase } from "../../../lib/supabase";

// Messages lisibles pour les erreurs levées par la base
const SERVER_ERRORS = {
  forbidden: "Action réservée aux administrateurs.",
  // lot 5 — rédiger et restituer (placés en tête)
  minutes_not_validated: "Le PV doit d'abord être validé par un admin.",
  not_minutes: "Seul le procès-verbal se signe.",
  signer_required: "Indique le nom et la qualité du signataire.",
  invalid_date: "Date de signature invalide (pas dans le futur).",
  use_correction: "Ce document est signé : utilise « Corriger le PV signé », avec un motif.",
  not_signed: "Ce document n'est pas signé.",
  session_not_closed: "La séance doit d'abord être close.",
  not_public_report: "Seule la version publique peut devenir un article.",
  invalid_content: "Contenu vide ou encore « [À compléter] ».",
  // lot 4 — vote en ligne (placés en tête : certains contiennent un code plus court)
  paper_totals_missing: "Saisis d'abord les totaux des bulletins papier : leur nombre doit égaler celui des voix notées « papier ».",
  paper_totals_exceed: "Plus de bulletins papier que de voix notées « a voté sur papier ».",
  electronic_totals_automatic: "Vote électronique : les totaux sont calculés par la base, pas de saisie.",
  electronic_needs_live: "Un vote électronique s'ouvre en direct, pas en saisie après coup.",
  electorate_mismatch: "La liste des voix ne correspond pas au décompte : vérifie l'émargement et les procurations.",
  ballot_mismatch: "Le nombre de bulletins ne correspond pas aux votants : annule ce vote et revote.",
  voice_not_in_electorate: "Cette voix n'est pas appelée à ce vote (arrivée après l'ouverture ?).",
  holder_not_present: "Le membre qui porte cette voix n'est plus pointé présent.",
  already_cast: "Cette voix a déjà voté.",
  choice_required: "Choisis Pour, Contre ou Abstention.",
  secret_choice_forbidden: "Vote secret : le scrutateur ne note que « a voté sur papier », jamais le choix.",
  not_secret_electronic: "Les bulletins papier ne se saisissent ainsi que pour un vote électronique secret.",
  not_electronic: "Ce vote n'est pas électronique.",
  invalid_cast: "Vote refusé par la base (mode incompatible).",
  invalid_vote_mode: "Mode de vote invalide.",
  // lot 3 (placés avant « duplicate », plus général)
  assembly_session_roles_one_chair: "Il y a déjà un·e président·e de séance : retire-le·la d'abord.",
  assembly_session_roles_unique_person: "Cette personne a déjà ce rôle.",
  assembly_votes_one_per_resolution: "Cette résolution a déjà un vote valable.",
  assembly_votes_one_open: "Un autre vote est déjà ouvert : clos-le d'abord.",
  not_found: "Élément introuvable.",
  already_initialized: "Le parcours de cette assemblée est déjà ouvert.",
  already_validated: "Déjà validé.",
  reason_required: "Indique un motif (3 caractères minimum).",
  rules_frozen: "Les règles sont validées et figées : un admin doit d'abord les rouvrir, avec un motif.",
  rules_locked_after_convocation: "Après la convocation, les règles ne peuvent plus être rouvertes.",
  agenda_locked: "L'assemblée est convoquée : l'ordre du jour et les résolutions sont figés.",
  document_frozen: "Ce document est validé (ou signé) et figé : un admin doit le rouvrir, avec un motif.",
  document_has_versions: "Ce document a un historique de versions : il ne peut pas être supprimé.",
  append_only: "Historique protégé : modification impossible.",
  invalid_status: "Statut invalide.",
  not_a_test_assembly: "Seule une assemblée de test peut être supprimée ainsi.",
  "permission denied": "Action non autorisée pour ton rôle.",
  "check constraint": "Valeur refusée par la base (vérifie les dates, montants et adresses).",
  duplicate: "Ce titre existe déjà pour cette assemblée.",
  not_convened: "L'assemblée doit d'abord être au statut « convoquée ».",
  no_link: "Ce membre n'a pas de lien personnel actif (voir Procurations).",
  invalid_kind: "Type d'envoi invalide.",
  document_not_validated: "Seul un document validé peut être publié.",
  // lot 3 — séance
  session_not_running: "L'émargement n'est possible que pour une assemblée convoquée ou en séance.",
  session_not_open: "La séance n'est pas ouverte.",
  session_locked: "Le PV est signé : la séance n'est plus modifiable.",
  invalid_mode: "Mode de présence invalide.",
  identity_not_confirmed: "En ligne : l'identité doit être confirmée à l'appel.",
  not_listed: "Ce membre n'est pas inscrit sur la liste de cette assemblée (voir Procurations).",
  presence_overlap: "Cette heure chevauche un pointage déjà enregistré pour ce membre.",
  presence_already_counted: "Ce pointage a déjà servi à un décompte (ouverture ou vote) : enregistre plutôt un départ.",
  not_present: "Ce membre n'est pas pointé présent.",
  no_quorum_recorded: "La carence a été constatée pour cette assemblée : la séance ne peut plus s'ouvrir.",
  second_convocation_needs_no_quorum: "En 2e convocation, aucun quorum n'est exigé : il n'y a pas de carence.",
  proxy_not_configured: "Le module Procurations n'est pas configuré pour cette assemblée.",
  rules_incomplete: "Un paramètre des règles n'est pas tranché.",
  quorum_reached: "Le quorum est atteint : pas de carence à constater.",
  second_date_required: "Indique la date de la 2e assemblée.",
  second_date_invalid: "La 2e assemblée doit avoir lieu après la première.",
  second_date_too_late: "La 2e assemblée dépasse le délai prévu par les règles (15 jours).",
  invalid_time: "Heure invalide (format HH:MM).",
  vote_still_open: "Un vote est encore ouvert : clos-le ou annule-le d'abord.",
  time_before_opening: "Cette heure est antérieure à l'ouverture de la séance.",
  time_in_future: "L'heure indiquée est dans le futur.",
  time_too_old: "Saisie de plus de 2 heures en arrière : réservée à un admin.",
  category_missing: "La catégorie de la résolution manque : la majorité ne peut pas être calculée.",
  majority_undefined: "Les règles ne définissent pas la majorité de cette catégorie.",
  mode_required: "Choisis le mode de vote.",
  electronic_not_available: "Le vote électronique n'est pas disponible.",
  secret_vote_required: "Cette résolution se vote à bulletin secret (papier ou électronique secret).",
  vote_already_open: "Un autre vote est déjà ouvert : clos-le d'abord.",
  already_voted: "Cette résolution a déjà été votée. Pour revoter, un admin annule d'abord le résultat.",
  vote_not_open: "Ce vote n'est plus ouvert.",
  invalid_totals: "Totaux invalides.",
  totals_exceed_voices: "Les totaux dépassent le nombre de voix appelées à voter.",
  totals_missing: "Saisis d'abord les totaux.",
  invalid_casting: "Sens de la voix prépondérante invalide.",
  invalid_role: "Rôle de séance invalide.",
  name_required: "Indique un nom (2 caractères minimum).",
  note_too_long: "Note trop longue (20 000 caractères au plus).",
};

export function readableError(error) {
  const msg = String(error?.message || error || "");
  const key = Object.keys(SERVER_ERRORS).find((k) => msg.includes(k));
  return key ? SERVER_ERRORS[key] : `Erreur serveur : ${msg}`;
}

export async function callRpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(readableError(error));
  return data;
}

// Exécute une requête Supabase (from().insert()…) et lève une erreur lisible
export async function must(query) {
  const { data, error } = await query;
  if (error) throw new Error(readableError(error));
  return data;
}

export function Btn({ children, onClick, disabled, tone = "default", title, icon: Icon, type = "button", small }) {
  const tones = {
    default: "border border-border bg-background hover:bg-muted text-foreground",
    primary: "bg-primary text-primary-foreground hover:opacity-90",
    danger: "border border-red-300 text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30",
  };
  return (
    <button type={type} onClick={onClick} disabled={disabled} title={title}
      className={`inline-flex items-center gap-1.5 ${small ? "h-8 px-2.5 text-xs" : "h-9 px-3 text-sm"} rounded-lg font-medium transition-colors disabled:opacity-50 ${tones[tone]}`}>
      {Icon && <Icon className="w-4 h-4" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function IconBtn({ icon: Icon, label, onClick, tone = "default", disabled }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} disabled={disabled}
      className={`p-1.5 rounded-md hover:bg-muted disabled:opacity-40 ${tone === "danger" ? "text-red-600" : "text-muted-foreground hover:text-foreground"}`}>
      <Icon className="w-4 h-4" aria-hidden="true" />
    </button>
  );
}

export function Modal({ title, onClose, children, wide }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className={`relative bg-background border border-border rounded-2xl shadow-2xl w-full ${wide ? "max-w-4xl" : "max-w-2xl"} max-h-[90vh] overflow-y-auto p-6`}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-foreground">{title}</h3>
          <IconBtn icon={X} label="Fermer" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}

export function LabeledField({ label, hint, children }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-muted-foreground mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground mt-1">{hint}</span>}
    </label>
  );
}

export function Panel({ title, subtitle, actions, children }) {
  return (
    <section className="bg-card border border-border rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
        <div>
          <h3 className="font-semibold text-foreground">{title}</h3>
          {subtitle && <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

// Demande un motif (retours en arrière, réouvertures, dérogations)
export function ReasonModal({ title, text, confirmLabel = "Confirmer", onCancel, onConfirm, busy }) {
  return (
    <Modal title={title} onClose={onCancel}>
      <form onSubmit={(e) => { e.preventDefault(); onConfirm(new FormData(e.currentTarget).get("reason")); }}>
        {text && <p className="text-sm text-muted-foreground mb-3">{text}</p>}
        <LabeledField label="Motif (obligatoire, enregistré dans le journal)">
          <textarea name="reason" required minLength={3} rows={3}
            className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm" />
        </LabeledField>
        <div className="flex justify-end gap-2 mt-4">
          <Btn onClick={onCancel}>Annuler</Btn>
          <Btn type="submit" tone="primary" disabled={busy}>{confirmLabel}</Btn>
        </div>
      </form>
    </Modal>
  );
}
