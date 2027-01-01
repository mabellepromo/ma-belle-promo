// Confirmation unique du dashboard, appelable depuis un composant OU un hook :
//   if (!await confirmAction("Supprimer ce projet ?", "Irréversible.")) return;
// L'affichage est assuré par <ConfirmHost />, monté une fois dans Dashboard.jsx.
let showConfirm = null;

export function registerConfirmHost(show) {
  showConfirm = show;
  return () => { if (showConfirm === show) showConfirm = null; };
}

/**
 * @param {string} title
 * @param {string} message
 * @param {string} confirmLabel
 * @param {"danger"|"primary"} tone  "danger" : suppression ; "primary" : envoi, import
 * @returns {Promise<boolean>}
 */
export function confirmAction(title, message = "", confirmLabel = "Supprimer", tone = "danger") {
  // Hors du dashboard (hôte absent), on retombe sur la boîte du navigateur :
  // une action sensible n'est jamais exécutée sans confirmation.
  if (!showConfirm) return Promise.resolve(window.confirm([title, message].filter(Boolean).join("\n\n")));
  return new Promise(resolve => showConfirm({ title, message, confirmLabel, tone, resolve }));
}
