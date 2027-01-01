import { useId } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { AlertTriangle, HelpCircle } from "lucide-react";
import { useDialog } from "../hooks/useDialog";

// "danger" (rouge) pour une suppression, "primary" pour un envoi ou un import.
const TONES = {
  danger: {
    icon: AlertTriangle,
    iconBox: "bg-red-100 dark:bg-red-900/20",
    iconColor: "text-red-600 dark:text-red-400",
    button: "text-white bg-red-600 hover:bg-red-700",
  },
  primary: {
    icon: HelpCircle,
    iconBox: "bg-primary/15",
    iconColor: "text-primary",
    button: "text-primary-foreground bg-primary hover:opacity-90",
  },
};

export default function ConfirmDialog({ open, title, message, confirmLabel = "Supprimer", tone = "danger", onConfirm, onCancel }) {
  const panelRef = useDialog(onCancel, !!open);
  const titleId = useId();
  const messageId = useId();
  const style = TONES[tone] || TONES.danger;
  const Icon = style.icon;

  return (
    <AnimatePresence>
      {open && (
        // Centrage en flex : Framer Motion écrit son propre `transform`, ce qui
        // annulait les classes -translate-x/y-1/2 et décalait la fenêtre.
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50"
          onClick={e => { if (e.target === e.currentTarget) onCancel?.(); }}
        >
          <motion.div
            ref={panelRef} tabIndex={-1}
            role="alertdialog" aria-modal="true"
            aria-labelledby={titleId} aria-describedby={message ? messageId : undefined}
            initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }}
            transition={{ duration: 0.15 }}
            className="bg-background border border-border rounded-2xl p-6 shadow-2xl w-full max-w-sm max-h-[85vh] overflow-y-auto outline-none"
          >
            <div className="flex items-start gap-3 mb-5">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${style.iconBox}`}>
                <Icon className={`w-5 h-5 ${style.iconColor}`} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h3 id={titleId} className="font-semibold text-foreground text-sm break-words">{title}</h3>
                {message && <p id={messageId} className="text-muted-foreground text-sm mt-1 whitespace-pre-line break-words">{message}</p>}
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button type="button" data-autofocus onClick={onCancel}
                className="px-4 py-2 text-sm font-medium text-muted-foreground hover:text-foreground border border-border rounded-xl hover:bg-muted transition-colors">
                Annuler
              </button>
              <button type="button" onClick={onConfirm}
                className={`px-4 py-2 text-sm font-semibold rounded-xl transition ${style.button}`}>
                {confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
