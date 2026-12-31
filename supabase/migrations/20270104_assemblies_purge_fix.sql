-- ════════════════════════════════════════════════════════════════════════════
-- Module Assemblées — correctif de la purge des assemblées de TEST
--
-- Problème (présent depuis le lot 1, trouvé pendant les tests du lot 3) :
-- après la convocation, la garde des résolutions interdit de les supprimer.
-- Elle bloquait donc aussi le bouton « supprimer l'assemblée de test » dès
-- qu'une assemblée de test convoquée avait des résolutions.
--
-- Correctif : la garde laisse passer la SUPPRESSION uniquement pendant la
-- purge d'une assemblée de test (réglage mbp.assembly_purge = 'on', posé par
-- assembly_admin_purge_test, qui vérifie elle-même is_test et le rôle admin).
-- Rien d'autre ne change : une vraie assemblée convoquée garde ses
-- résolutions verrouillées.
-- Retour en arrière : recoller la version du lot 1 (20270101_assemblies_lot1.sql).
-- ════════════════════════════════════════════════════════════════════════════

create or replace function public.assembly_resolution_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_status text := public.assembly_status(coalesce(new.assemblee_id, old.assemblee_id));
begin
  -- Purge d'une assemblée de test : suppression permise
  if tg_op = 'DELETE' and current_setting('mbp.assembly_purge', true) = 'on' then
    return old;
  end if;
  -- Assemblée sans parcours (ancien module) : comportement inchangé
  if v_status is null or v_status in ('draft', 'validated') then
    return coalesce(new, old);
  end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'agenda_locked';
  end if;
  if new.libelle is distinct from old.libelle or new.text_exact is distinct from old.text_exact
     or new.category is distinct from old.category or new.vote_mode is distinct from old.vote_mode
     or new.numero is distinct from old.numero then
    raise exception 'agenda_locked';
  end if;
  return new;
end;
$$;
