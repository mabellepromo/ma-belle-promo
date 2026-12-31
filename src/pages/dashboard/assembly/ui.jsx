// Petits composants et appel RPC partagés par l'espace « Assemblée ».
import { X } from "lucide-react";
import { supabase } from "../../../lib/supabase";

// Messages lisibles pour les erreurs levées par la base
const SERVER_ERRORS = {
  forbidden: "Action réservée aux administrateurs.",
  not_found: "Élément introuvable.",
  already_initialized: "Le parcours de cette assemblée est déjà ouvert.",
  already_validated: "Déjà validé.",
  reason_required: "Indique un motif (3 caractères minimum).",
  rules_frozen: "Les règles sont validées et figées : un admin doit d'abord les rouvrir, avec un motif.",
  rules_locked_after_convocation: "Après la convocation, les règles ne peuvent plus être rouvertes.",
  agenda_locked: "L'assemblée est convoquée : l'ordre du jour et les résolutions sont figés.",
  document_frozen: "Ce document est validé et figé : un admin doit le rouvrir, avec un motif.",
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
