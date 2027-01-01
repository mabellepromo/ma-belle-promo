import { useEffect, useRef } from "react";

// Pile des fenêtres ouvertes : seule la dernière ouverte réagit au clavier
// (ex. une confirmation affichée par-dessus une modale).
const openDialogs = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * Comportement clavier commun à toutes les fenêtres du dashboard :
 * Échap ferme, Tab reste dans la fenêtre, et le focus revient ensuite
 * sur l'élément qui l'avait ouverte.
 *
 * @param {() => void} onClose  fermeture (peut changer à chaque rendu)
 * @param {boolean} active      true tant que la fenêtre est affichée
 * @returns ref à poser sur le panneau (avec tabIndex={-1})
 */
export function useDialog(onClose, active = true) {
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (!active) return undefined;
    const token = {};
    openDialogs.push(token);
    const previousFocus = document.activeElement;
    const panel = panelRef.current;
    // On respecte un éventuel autoFocus déjà appliqué dans le panneau.
    if (panel && !panel.contains(document.activeElement)) {
      (panel.querySelector("[data-autofocus]") || panel).focus({ preventScroll: true });
    }

    const onKeyDown = (e) => {
      if (openDialogs[openDialogs.length - 1] !== token) return;
      if (e.key === "Escape") {
        // stopImmediatePropagation : une seule fenêtre se ferme par appui.
        e.stopImmediatePropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = [...panelRef.current.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      const outside = !panelRef.current.contains(current);
      if (e.shiftKey && (outside || current === first || current === panelRef.current)) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && (outside || current === last)) {
        e.preventDefault(); first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      openDialogs.splice(openDialogs.indexOf(token), 1);
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
    };
  }, [active]);

  return panelRef;
}
