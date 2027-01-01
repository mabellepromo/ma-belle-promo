import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { confirmAction } from "@/lib/confirmAction";
import { equipe as equipeStatic } from "@/data/equipe";

export function useEquipe() {
  const [equipe,   setEquipe]   = useState(equipeStatic);
  const [loading,  setLoading]  = useState(true);
  const [saving,   setSaving]   = useState(false);
  const [isSeeded, setIsSeeded] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("equipe")
      .select("*")
      .order("id", { ascending: true });

    if (error) {
      setEquipe(equipeStatic);
      setIsSeeded(false);
    } else {
      setEquipe(data);
      setIsSeeded(true);
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function add(item) {
    setSaving(true);
    try {
      const id = String(item.id || Date.now());
      const { error } = await supabase.from("equipe").insert({ ...item, id });
      if (error) toast.error("Erreur ajout : " + error.message);
      else { toast.success("Membre ajouté !"); await load(); }
    } finally {
      setSaving(false);
    }
  }

  async function update(id, item) {
    setSaving(true);
    try {
      const { error } = await supabase
        .from("equipe")
        .update({ ...item, updated_at: new Date().toISOString() })
        .eq("id", String(id));
      if (error) toast.error("Erreur mise à jour : " + error.message);
      else { toast.success("Membre mis à jour !"); await load(); }
    } finally {
      setSaving(false);
    }
  }

  async function remove(id) {
    if (!await confirmAction("Supprimer ce membre définitivement ?", "Cette action est irréversible.")) return;
    setSaving(true);
    try {
      const { error } = await supabase.from("equipe").delete().eq("id", String(id));
      if (error) toast.error("Erreur suppression : " + error.message);
      else { toast.success("Membre supprimé."); await load(); }
    } finally {
      setSaving(false);
    }
  }

  async function seedFromStatic() {
    setSaving(true);
    try {
      const { error } = await supabase
        .from("equipe")
        .upsert(
          equipeStatic.map(m => ({ ...m, id: String(m.id) })),
          { onConflict: "id" }
        );
      if (error) toast.error("Erreur migration : " + error.message);
      else { toast.success(`${equipeStatic.length} membres migrés !`); await load(); }
    } finally {
      setSaving(false);
    }
  }

  return { equipe, loading, saving, isSeeded, add, update, remove, seedFromStatic, reload: load };
}
