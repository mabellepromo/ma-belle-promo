// Données communes aux onglets « Rédiger » et « Restituer » (lot 5) : état
// de séance calculé par la base, preuve de convocation, Présidente d'après
// Mandats, documents de restitution, registre des décisions. Lecture seule.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { callRpc, must } from "./ui.jsx";

export const REPORT_KINDS = ["minutes", "members_report", "public_report", "internal_report"];

// Formalités : tâches du rétroplanning rangées à partir de ce numéro d'ordre
export const FORMALITY_SORT = 2000;

export async function fetchReportInputs(assemblyId) {
  const [state, proof, mand, docs, decisions] = await Promise.all([
    callRpc("assembly_session_state", { p_assembly_id: assemblyId }),
    callRpc("assembly_admin_send_proof", { p_assembly_id: assemblyId }),
    supabase.from("mandats").select("poste, member_id, actif").eq("actif", true),
    supabase.from("assembly_documents").select("*").eq("assembly_id", assemblyId).in("kind", REPORT_KINDS)
      .order("created_at"),
    supabase.from("assembly_tasks").select("*").eq("assembly_id", assemblyId).not("resolution_id", "is", null)
      .order("sort"),
  ]);
  const failed = [mand, docs, decisions].find((r) => r.error);
  if (failed) throw new Error(failed.error.message);
  const ids = (mand.data || []).map((m) => m.member_id).filter(Boolean);
  const members = ids.length ? await must(supabase.from("members").select("id, nom").in("id", ids)) : [];
  const minutes = (docs.data || []).find((d) => d.kind === "minutes") || null;
  const signatures = minutes
    ? await must(supabase.from("assembly_document_signatures").select("*").eq("document_id", minutes.id).order("recorded_at"))
    : [];
  return {
    state, proof, mandates: mand.data || [], members: members || [], docs: docs.data || [],
    decisions: decisions.data || [], minutes, signatures: signatures || [],
  };
}

export function useReportData(assemblyId) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const reload = useCallback(async () => {
    setError(null);
    try {
      setData(await fetchReportInputs(assemblyId));
    } catch (e) {
      setError(e.message);
    }
  }, [assemblyId]);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, reload };
}

// Crée un document de restitution avec son premier brouillon (version 1)
export async function createReportDocument(assemblyId, kind, title, draft) {
  const [doc] = await must(supabase.from("assembly_documents").insert({ assembly_id: assemblyId, kind, title }).select());
  await must(supabase.from("assembly_document_versions").insert({
    document_id: doc.id, content: draft.content, sources: draft.sources, note: "Brouillon prérempli depuis la séance",
  }));
  return doc;
}

// Séance terminée : close, ou carence constatée
export function sessionFinished(state) {
  const s = state?.session;
  if (!s) return false;
  return s.outcome === "no_quorum" || Boolean(s.closed_at);
}

// Téléchargement d'un fichier généré dans le navigateur
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
