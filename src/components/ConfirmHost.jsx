import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "./ConfirmDialog";
import { registerConfirmHost } from "../lib/confirmAction";

// Affiche les demandes de confirmAction(). À monter une seule fois.
export default function ConfirmHost() {
  const [request, setRequest] = useState({ open: false });
  const resolveRef = useRef(null);

  useEffect(() => {
    const unregister = registerConfirmHost(({ resolve, ...content }) => {
      resolveRef.current?.(false); // une demande encore ouverte est annulée
      resolveRef.current = resolve;
      setRequest({ ...content, open: true });
    });
    return () => {
      unregister();
      resolveRef.current?.(false);
      resolveRef.current = null;
    };
  }, []);

  function answer(value) {
    resolveRef.current?.(value);
    resolveRef.current = null;
    setRequest(r => ({ ...r, open: false }));
  }

  return (
    <ConfirmDialog
      open={request.open}
      title={request.title}
      message={request.message}
      confirmLabel={request.confirmLabel}
      tone={request.tone}
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    />
  );
}
