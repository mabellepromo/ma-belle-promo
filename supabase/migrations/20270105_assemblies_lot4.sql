-- ════════════════════════════════════════════════════════════════════════════
-- Module Assemblées — lot 4 « Voter en ligne » (vote électronique public et secret)
--
-- Uniquement des ajouts : 3 tables neuves, 6 colonnes ajoutées à assembly_votes,
-- 2 contraintes élargies. Aucune donnée existante n'est modifiée.
--
-- Principe :
--   • À l'ouverture d'un vote électronique, la base fige la LISTE DES VOIX
--     appelées à voter (assembly_vote_electorate) : 1 voix par présent + les
--     procurations utilisables. Un mandataire reçoit une ligne par voix confiée.
--   • Le membre vote depuis son lien personnel (/assemblee#token), seulement s'il
--     est pointé présent. Il vote séparément pour chaque voix qu'il porte.
--   • « Cette voix a voté » (assembly_vote_casts) : clé primaire (vote, voix)
--     → une voix ne s'exprime qu'une fois, contrainte en base, tous canaux
--     confondus (téléphone, vote assisté par le scrutateur, papier).
--   • Vote PUBLIC : le choix est rangé avec la voix (vote nominatif).
--   • Vote SECRET : le choix va dans une autre table (assembly_vote_ballots),
--     SANS voix, SANS date, avec un identifiant tiré au hasard. Aucune fonction
--     ne renvoie un bulletin : seuls les totaux sortent, et seulement à la
--     clôture. Après le dépouillement, les bulletins sont effacés (l'urne est
--     vidée) : il ne reste que les totaux.
--   • Membre sans téléphone : le scrutateur enregistre son vote (public) ou
--     note « a voté sur papier » (secret) ; les bulletins papier sont ensuite
--     comptés et saisis en totaux.
--   • Clôture en deux temps : « fermer l'urne » (plus aucun vote) puis résultat.
--
-- Retour en arrière : bloc ROLLBACK en fin de fichier.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Votes : modes électroniques et complément papier ─────────────────────
alter table public.assembly_votes drop constraint assembly_votes_mode_check;
alter table public.assembly_votes add constraint assembly_votes_mode_check
  check (mode in ('show_of_hands', 'secret_paper', 'electronic_public', 'electronic_secret'));

alter table public.assembly_votes
  add column ballot_box_closed_at   timestamptz,          -- urne fermée : plus aucun vote
  add column paper_for              int check (paper_for >= 0),
  add column paper_against          int check (paper_against >= 0),
  add column paper_abstentions      int check (paper_abstentions >= 0),
  add column paper_entered_at       timestamptz,
  add column paper_entered_by_email text;

-- ── 2. Tables ───────────────────────────────────────────────────────────────

-- Liste des voix appelées à voter, figée à l'ouverture (vote électronique).
-- voice_member_id : à qui appartient la voix ; holder_member_id : qui l'exprime.
create table public.assembly_vote_electorate (
  vote_id          uuid not null references public.assembly_votes (id) on delete cascade,
  voice_member_id  text not null,
  holder_member_id text not null,
  primary key (vote_id, voice_member_id)
);
create index assembly_vote_electorate_holder on public.assembly_vote_electorate (vote_id, holder_member_id);

-- « Cette voix a voté ». Une seule ligne par voix et par vote (clé primaire).
--   channel : electronic (téléphone du membre), assisted (saisi par le
--   scrutateur, vote public), paper (bulletin papier, vote secret).
--   choice et cast_at : renseignés pour un vote PUBLIC, toujours vides pour un
--   vote SECRET (ni choix, ni heure : rien à rapprocher des bulletins).
create table public.assembly_vote_casts (
  vote_id          uuid not null,
  voice_member_id  text not null,
  channel          text not null check (channel in ('electronic', 'assisted', 'paper')),
  choice           text check (choice in ('for', 'against', 'abstention')),
  cast_at          timestamptz,
  entered_by_email text,
  primary key (vote_id, voice_member_id),
  foreign key (vote_id, voice_member_id)
    references public.assembly_vote_electorate (vote_id, voice_member_id) on delete cascade
);

-- Bulletins secrets : un choix, rien d'autre. Identifiant aléatoire, aucune
-- date, aucun lien vers la voix. Vidée au dépouillement.
create table public.assembly_vote_ballots (
  id      uuid primary key default gen_random_uuid(),
  vote_id uuid not null references public.assembly_votes (id) on delete cascade,
  choice  text not null check (choice in ('for', 'against', 'abstention'))
);
create index assembly_vote_ballots_vote on public.assembly_vote_ballots (vote_id);

-- Journal : nouvelles actions (jamais un bulletin secret)
alter table public.assembly_audit_log drop constraint assembly_audit_log_action_check;
alter table public.assembly_audit_log add constraint assembly_audit_log_action_check
  check (action in (
    'init', 'status_change', 'status_back', 'convocation_override',
    'rules_validate', 'rules_reopen', 'document_validate', 'document_reopen',
    'tasks_generate', 'test_purge',
    -- lot 2
    'member_response', 'member_question', 'question_handled',
    'send_email', 'send_whatsapp_declared', 'send_test', 'document_share',
    -- lot 3
    'session_role_set', 'session_role_remove',
    'presence_in', 'presence_out', 'presence_cancel',
    'session_open', 'session_close', 'no_quorum', 'second_convocation',
    'agenda_item_current', 'vote_open', 'vote_totals', 'vote_close', 'vote_void',
    -- lot 4
    'vote_assisted', 'vote_paper_totals', 'vote_box_closed'));

-- ── 3. Verrouillage ─────────────────────────────────────────────────────────
alter table public.assembly_vote_electorate enable row level security;
alter table public.assembly_vote_casts      enable row level security;
alter table public.assembly_vote_ballots    enable row level security;

revoke all on public.assembly_vote_electorate, public.assembly_vote_casts, public.assembly_vote_ballots
  from public, anon, authenticated;

-- ── 4. Gardes ───────────────────────────────────────────────────────────────

-- Votes : version du lot 3 + l'urne et le complément papier sont figés une
-- fois le vote clos ; l'urne ne se ferme qu'une fois et ne se rouvre pas.
create or replace function public.assembly_vote_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if current_setting('mbp.assembly_purge', true) = 'on' then return old; end if;
    raise exception 'append_only';
  end if;
  if (new.id, new.assembly_id, new.resolution_id, new.mode, new.category, new.majority, new.counts,
      new.voices_total, new.opened_at, new.opened_by_email)
     is distinct from
     (old.id, old.assembly_id, old.resolution_id, old.mode, old.category, old.majority, old.counts,
      old.voices_total, old.opened_at, old.opened_by_email) then
    raise exception 'append_only';
  end if;
  if old.ballot_box_closed_at is not null and new.ballot_box_closed_at is distinct from old.ballot_box_closed_at then
    raise exception 'append_only';
  end if;
  if old.status = 'voided' then raise exception 'append_only'; end if;
  if old.status = 'closed' then
    if new.status <> 'voided'
       or (new.votes_for, new.votes_against, new.abstentions, new.blanks, new.casting_vote,
           new.result, new.adopted, new.closed_at, new.closed_by_email, new.totals_entered_at,
           new.paper_for, new.paper_against, new.paper_abstentions, new.paper_entered_at)
          is distinct from
          (old.votes_for, old.votes_against, old.abstentions, old.blanks, old.casting_vote,
           old.result, old.adopted, old.closed_at, old.closed_by_email, old.totals_entered_at,
           old.paper_for, old.paper_against, old.paper_abstentions, old.paper_entered_at) then
      raise exception 'append_only';
    end if;
  end if;
  return new;
end;
$$;

-- Liste des voix et « a voté » : jamais modifiées ; suppression seulement lors
-- de la purge d'une assemblée de test. Un « a voté » ne s'ajoute que sur un
-- vote électronique ouvert dont l'urne n'est pas fermée, avec un contenu
-- conforme au mode (public : choix + heure ; secret : ni l'un ni l'autre).
create function public.assembly_vote_rows_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v public.assembly_votes;
begin
  if tg_op = 'DELETE' then
    if current_setting('mbp.assembly_purge', true) = 'on' then return old; end if;
    raise exception 'append_only';
  end if;
  if tg_op = 'UPDATE' then raise exception 'append_only'; end if;
  if tg_table_name = 'assembly_vote_casts' then
    select * into v from public.assembly_votes where id = new.vote_id;
    if v.status is distinct from 'open' or v.ballot_box_closed_at is not null then
      raise exception 'vote_not_open';
    end if;
    if v.mode = 'electronic_public' then
      if new.choice is null or new.cast_at is null or new.channel = 'paper' then raise exception 'invalid_cast'; end if;
    elsif v.mode = 'electronic_secret' then
      if new.choice is not null or new.cast_at is not null or new.channel = 'assisted' then
        raise exception 'invalid_cast';
      end if;
    else
      raise exception 'not_electronic';
    end if;
  end if;
  return new;
end;
$$;
create trigger assembly_vote_electorate_guard before insert or update or delete on public.assembly_vote_electorate
  for each row execute function public.assembly_vote_rows_guard();
create trigger assembly_vote_casts_guard before insert or update or delete on public.assembly_vote_casts
  for each row execute function public.assembly_vote_rows_guard();

-- Bulletins : jamais modifiés. Ajout seulement sur un vote secret ouvert, urne
-- ouverte. Suppression seulement au dépouillement, à l'annulation, ou lors de
-- la purge d'une assemblée de test.
create function public.assembly_vote_ballots_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v public.assembly_votes;
begin
  if tg_op = 'DELETE' then
    if current_setting('mbp.assembly_purge', true) = 'on'
       or current_setting('mbp.ballot_count', true) = 'on' then
      return old;
    end if;
    raise exception 'append_only';
  end if;
  if tg_op = 'UPDATE' then raise exception 'append_only'; end if;
  select * into v from public.assembly_votes where id = new.vote_id;
  if v.mode is distinct from 'electronic_secret' or v.status <> 'open' or v.ballot_box_closed_at is not null then
    raise exception 'vote_not_open';
  end if;
  return new;
end;
$$;
create trigger assembly_vote_ballots_guard before insert or update or delete on public.assembly_vote_ballots
  for each row execute function public.assembly_vote_ballots_guard();

-- ── 5. Fonctions internes ───────────────────────────────────────────────────

-- Totaux d'un vote électronique (public : depuis les « a voté » ; secret :
-- bulletins électroniques + totaux papier saisis).
create function public.assembly_vote_tally(p_vote_id uuid)
returns table (n_for int, n_against int, n_abst int)
language plpgsql
stable
set search_path = ''
as $$
declare
  v public.assembly_votes;
begin
  select * into v from public.assembly_votes where id = p_vote_id;
  if v.mode = 'electronic_public' then
    return query
      select count(*) filter (where c.choice = 'for')::int,
             count(*) filter (where c.choice = 'against')::int,
             count(*) filter (where c.choice = 'abstention')::int
        from public.assembly_vote_casts c where c.vote_id = p_vote_id;
  elsif v.mode = 'electronic_secret' then
    return query
      select (count(*) filter (where b.choice = 'for'))::int + coalesce(v.paper_for, 0),
             (count(*) filter (where b.choice = 'against'))::int + coalesce(v.paper_against, 0),
             (count(*) filter (where b.choice = 'abstention'))::int + coalesce(v.paper_abstentions, 0)
        from public.assembly_vote_ballots b where b.vote_id = p_vote_id;
  else
    raise exception 'not_electronic';
  end if;
end;
$$;

-- Le membre est-il pointé présent en ce moment ?
create function public.assembly_member_present_now(p_assembly_id uuid, p_member_id text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.assembly_present_members(p_assembly_id, now()) pm
                  where pm.member_id = p_member_id);
$$;

-- ── 6. Ouverture d'un vote (remplace la version du lot 3) ───────────────────
-- Nouveautés : modes électroniques ; sans mode choisi, le mode prévu par la
-- résolution s'applique ; une résolution secrète ne se vote qu'en secret
-- (papier ou électronique) ; en électronique, la liste des voix est figée.
create or replace function public.assembly_admin_open_vote(p_resolution_id uuid, p_mode text default null,
  p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  r public.assemblee_resolutions;
  v_status text;
  v_rules public.assembly_rules;
  v_majority jsonb;
  v_mode text;
  v_counts jsonb;
  v_voices int;
  v_with_proxies boolean;
  v_electorate int;
  v_opened timestamptz;
  v_id uuid;
begin
  perform public.assembly_require_admin();
  perform public.assembly_session_check_time(v_at);
  select * into r from public.assemblee_resolutions where id = p_resolution_id;
  if not found then raise exception 'not_found'; end if;
  select status into v_status from public.assembly_meta where assembly_id = r.assemblee_id for update;
  if v_status is distinct from 'open' then raise exception 'session_not_open'; end if;
  select opened_at into v_opened from public.assembly_sessions where assembly_id = r.assemblee_id;
  if v_at < v_opened then raise exception 'time_before_opening'; end if;

  if r.category is null then raise exception 'category_missing'; end if;
  select * into v_rules from public.assembly_rules where assembly_id = r.assemblee_id;
  v_majority := v_rules.thresholds -> 'majorities' -> r.category;
  if v_majority is null or v_majority ->> 'kind' is null then raise exception 'majority_undefined'; end if;

  v_mode := coalesce(p_mode, r.vote_mode);
  if v_mode is null then raise exception 'mode_required'; end if;
  if v_mode not in ('show_of_hands', 'secret_paper', 'electronic_public', 'electronic_secret') then
    raise exception 'invalid_vote_mode';
  end if;
  if r.vote_mode in ('secret_paper', 'electronic_secret') and v_mode not in ('secret_paper', 'electronic_secret') then
    raise exception 'secret_vote_required';
  end if;
  -- Un vote électronique en différé n'a pas de sens : les membres votent en direct
  if v_mode like 'electronic%' and p_at is not null and p_at < now() - interval '2 minutes' then
    raise exception 'electronic_needs_live';
  end if;
  if exists (select 1 from public.assembly_votes where assembly_id = r.assemblee_id and status = 'open') then
    raise exception 'vote_already_open';
  end if;
  if exists (select 1 from public.assembly_votes where resolution_id = r.id and status = 'closed') then
    raise exception 'already_voted';
  end if;

  v_counts := public.assembly_session_counts(r.assemblee_id, v_at);
  if not (v_counts ->> 'reached')::boolean then
    return jsonb_build_object('ok', false, 'code', 'QUORUM_NOT_REACHED', 'counts', v_counts);
  end if;
  v_voices := public.assembly_vote_voices(v_majority, v_rules.represented_in_two_thirds, v_counts);
  v_with_proxies := v_voices > (v_counts ->> 'present')::int;

  insert into public.assembly_votes (assembly_id, resolution_id, mode, category, majority, counts,
    voices_total, opened_at, opened_by_email)
  values (r.assemblee_id, r.id, v_mode, r.category, v_majority, v_counts, v_voices, v_at, public.assembly_my_email())
  returning id into v_id;

  if v_mode like 'electronic%' then
    -- Voix des présents
    insert into public.assembly_vote_electorate (vote_id, voice_member_id, holder_member_id)
    select v_id, pm.member_id, pm.member_id
      from public.assembly_present_members(r.assemblee_id, v_at) pm;
    -- Procurations utilisables (mandant jamais venu, mandataire présent)
    if v_with_proxies then
      insert into public.assembly_vote_electorate (vote_id, voice_member_id, holder_member_id)
      select distinct on (vp.grantor_id) v_id, vp.grantor_id, vp.holder_id
        from public.assembly_valid_proxies(r.assemblee_id, v_at) vp
        join public.assembly_present_members(r.assemblee_id, v_at) h on h.member_id = vp.holder_id
       where not exists (select 1 from public.assembly_attended_members(r.assemblee_id, v_at) g
                          where g.member_id = vp.grantor_id)
       order by vp.grantor_id
      on conflict (vote_id, voice_member_id) do nothing;
    end if;
    select count(*) into v_electorate from public.assembly_vote_electorate where vote_id = v_id;
    if v_electorate <> v_voices then raise exception 'electorate_mismatch'; end if;
  end if;

  perform public.assembly_log(r.assemblee_id, 'vote_open', jsonb_build_object('vote_id', v_id,
    'numero', r.numero, 'mode', v_mode, 'voices', v_voices, 'at', v_at));
  return jsonb_build_object('ok', true, 'vote_id', v_id, 'voices', v_voices, 'counts', v_counts);
end;
$$;

-- ── 7. Saisie des totaux (remplace la version du lot 3) ─────────────────────
-- Identique, mais refusée pour un vote électronique : ses totaux sont
-- calculés par la base à partir des votes eux-mêmes.
create or replace function public.assembly_session_enter_totals(p_vote_id uuid, p_for int, p_against int,
  p_abstentions int, p_blanks int default 0)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.assembly_votes;
  v_rules public.assembly_rules;
begin
  select * into v from public.assembly_votes where id = p_vote_id for update;
  if not found then raise exception 'not_found'; end if;
  perform public.assembly_session_require(v.assembly_id, array['teller']);
  if v.status <> 'open' then raise exception 'vote_not_open'; end if;
  if v.mode like 'electronic%' then raise exception 'electronic_totals_automatic'; end if;
  if p_for is null or p_against is null or p_abstentions is null
     or p_for < 0 or p_against < 0 or p_abstentions < 0 or coalesce(p_blanks, 0) < 0 then
    raise exception 'invalid_totals';
  end if;
  if p_for + p_against + p_abstentions + coalesce(p_blanks, 0) > v.voices_total then
    raise exception 'totals_exceed_voices';
  end if;
  update public.assembly_votes
     set votes_for = p_for, votes_against = p_against, abstentions = p_abstentions,
         blanks = coalesce(p_blanks, 0), totals_entered_at = now(),
         totals_entered_by_email = public.assembly_my_email()
   where id = p_vote_id;
  perform public.assembly_log(v.assembly_id, 'vote_totals', jsonb_build_object('vote_id', p_vote_id,
    'for', p_for, 'against', p_against, 'abstentions', p_abstentions, 'blanks', coalesce(p_blanks, 0)));
  select * into v_rules from public.assembly_rules where assembly_id = v.assembly_id;
  return jsonb_build_object('ok', true, 'preview', public.assembly_vote_outcome(v.majority,
    v_rules.abstentions_in_base, v_rules.represented_in_two_thirds, v.counts,
    p_for, p_against, p_abstentions, coalesce(p_blanks, 0), null));
end;
$$;

-- ── 8. Vote assisté et bulletins papier (scrutateur ou admin) ───────────────

-- Vote PUBLIC : le scrutateur enregistre le choix d'une voix (membre sans
-- téléphone, présent dans la salle). Vote SECRET : p_choice vide → la voix est
-- notée « a voté sur papier » ; son bulletin est compté avec les totaux papier.
create function public.assembly_session_assisted_vote(p_vote_id uuid, p_voice_member_id text,
  p_choice text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.assembly_votes;
  v_holder text;
  v_rows int;
begin
  select * into v from public.assembly_votes where id = p_vote_id for share;
  if not found then raise exception 'not_found'; end if;
  perform public.assembly_session_require(v.assembly_id, array['teller']);
  if v.mode not like 'electronic%' then raise exception 'not_electronic'; end if;
  if v.status <> 'open' or v.ballot_box_closed_at is not null then raise exception 'vote_not_open'; end if;
  select holder_member_id into v_holder from public.assembly_vote_electorate
   where vote_id = p_vote_id and voice_member_id = p_voice_member_id;
  if v_holder is null then raise exception 'voice_not_in_electorate'; end if;
  if not public.assembly_member_present_now(v.assembly_id, v_holder) then raise exception 'holder_not_present'; end if;

  if v.mode = 'electronic_public' then
    if coalesce(p_choice, '') not in ('for', 'against', 'abstention') then raise exception 'choice_required'; end if;
    insert into public.assembly_vote_casts (vote_id, voice_member_id, channel, choice, cast_at, entered_by_email)
    values (p_vote_id, p_voice_member_id, 'assisted', p_choice, now(), public.assembly_my_email())
    on conflict (vote_id, voice_member_id) do nothing;
  else
    if p_choice is not null then raise exception 'secret_choice_forbidden'; end if;
    insert into public.assembly_vote_casts (vote_id, voice_member_id, channel, entered_by_email)
    values (p_vote_id, p_voice_member_id, 'paper', public.assembly_my_email())
    on conflict (vote_id, voice_member_id) do nothing;
  end if;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then raise exception 'already_cast'; end if;

  -- Journal : la voix et le canal, jamais un choix secret
  perform public.assembly_log(v.assembly_id, 'vote_assisted', jsonb_build_object('vote_id', p_vote_id,
    'voice_member_id', p_voice_member_id,
    'channel', case when v.mode = 'electronic_public' then 'assisted' else 'paper' end));
  return jsonb_build_object('ok', true);
end;
$$;

-- Totaux des bulletins papier d'un vote électronique secret (scrutateur ou
-- admin). Leur somme ne dépasse jamais le nombre de voix notées « papier » ;
-- à la clôture, elle doit lui être égale. Corrigeable tant que le vote est ouvert.
create function public.assembly_session_enter_paper_totals(p_vote_id uuid, p_for int, p_against int,
  p_abstentions int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.assembly_votes;
  v_paper int;
begin
  select * into v from public.assembly_votes where id = p_vote_id for update;
  if not found then raise exception 'not_found'; end if;
  perform public.assembly_session_require(v.assembly_id, array['teller']);
  if v.mode <> 'electronic_secret' then raise exception 'not_secret_electronic'; end if;
  if v.status <> 'open' then raise exception 'vote_not_open'; end if;
  if p_for is null or p_against is null or p_abstentions is null
     or p_for < 0 or p_against < 0 or p_abstentions < 0 then
    raise exception 'invalid_totals';
  end if;
  select count(*) into v_paper from public.assembly_vote_casts where vote_id = p_vote_id and channel = 'paper';
  if p_for + p_against + p_abstentions > v_paper then raise exception 'paper_totals_exceed'; end if;
  update public.assembly_votes
     set paper_for = p_for, paper_against = p_against, paper_abstentions = p_abstentions,
         paper_entered_at = now(), paper_entered_by_email = public.assembly_my_email()
   where id = p_vote_id;
  -- Journal : le fait, pas les chiffres (ils restent secrets jusqu'à la clôture)
  perform public.assembly_log(v.assembly_id, 'vote_paper_totals', jsonb_build_object('vote_id', p_vote_id,
    'ballots', p_for + p_against + p_abstentions));
  return jsonb_build_object('ok', true, 'paper_ballots', p_for + p_against + p_abstentions, 'paper_voices', v_paper);
end;
$$;

-- ── 9. Clôture (remplace la version du lot 3) ───────────────────────────────
-- Main levée et papier : inchangé.
-- Électronique : 1) l'urne se ferme (plus aucun vote, même si la suite échoue
-- sur une égalité) ; 2) les totaux sont calculés par la base ; 3) secret :
-- contrôle bulletins = votants électroniques et papier saisi = votants papier,
-- puis l'urne est vidée (les bulletins sont effacés, les totaux restent).
create or replace function public.assembly_admin_close_vote(p_vote_id uuid, p_casting text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.assembly_votes;
  v_rules public.assembly_rules;
  v_out jsonb;
  v_numero int;
  v_for int;
  v_against int;
  v_abst int;
  v_cast_e int;
  v_cast_p int;
  v_ballots int;
begin
  perform public.assembly_require_admin();
  select * into v from public.assembly_votes where id = p_vote_id for update;
  if not found then raise exception 'not_found'; end if;
  if v.status <> 'open' then raise exception 'vote_not_open'; end if;
  if p_casting is not null and p_casting not in ('for', 'against') then raise exception 'invalid_casting'; end if;
  select * into v_rules from public.assembly_rules where assembly_id = v.assembly_id;

  if v.mode like 'electronic%' then
    if v.mode = 'electronic_secret' then
      select count(*) filter (where channel = 'electronic'), count(*) filter (where channel = 'paper')
        into v_cast_e, v_cast_p
        from public.assembly_vote_casts where vote_id = p_vote_id;
      select count(*) into v_ballots from public.assembly_vote_ballots where vote_id = p_vote_id;
      if v_ballots <> v_cast_e then raise exception 'ballot_mismatch'; end if;
      if v_cast_p > 0 and (v.paper_entered_at is null
          or v.paper_for + v.paper_against + v.paper_abstentions <> v_cast_p) then
        raise exception 'paper_totals_missing';
      end if;
    end if;
    -- 1) Fermer l'urne (une seule fois)
    if v.ballot_box_closed_at is null then
      update public.assembly_votes set ballot_box_closed_at = now() where id = p_vote_id;
      perform public.assembly_log(v.assembly_id, 'vote_box_closed', jsonb_build_object('vote_id', p_vote_id));
    end if;
    -- 2) Totaux calculés par la base
    select t.n_for, t.n_against, t.n_abst into v_for, v_against, v_abst from public.assembly_vote_tally(p_vote_id) t;
  else
    if v.votes_for is null then raise exception 'totals_missing'; end if;
    v_for := v.votes_for; v_against := v.votes_against; v_abst := v.abstentions;
  end if;

  v_out := public.assembly_vote_outcome(v.majority, v_rules.abstentions_in_base,
    v_rules.represented_in_two_thirds, v.counts, v_for, v_against, v_abst, v.blanks, p_casting);
  if (v_out ->> 'needs_casting')::boolean then
    -- L'urne reste fermée : le résultat attend la voix prépondérante
    return jsonb_build_object('ok', false, 'code', 'CASTING_VOTE_REQUIRED', 'preview', v_out);
  end if;

  update public.assembly_votes
     set status = 'closed', closed_at = now(), closed_by_email = public.assembly_my_email(),
         votes_for = v_for, votes_against = v_against, abstentions = v_abst,
         totals_entered_at = coalesce(totals_entered_at, now()),
         result = v_out, adopted = (v_out ->> 'adopted')::boolean,
         casting_vote = case when (v_out ->> 'casting_used')::boolean then p_casting else null end
   where id = p_vote_id;

  -- 3) Vote secret : l'urne est vidée, il ne reste que les totaux
  if v.mode = 'electronic_secret' then
    perform set_config('mbp.ballot_count', 'on', true);
    delete from public.assembly_vote_ballots where vote_id = p_vote_id;
    perform set_config('mbp.ballot_count', 'off', true);
  end if;

  update public.assemblee_resolutions
     set votes_pour = v_for, votes_contre = v_against, abstentions = v_abst,
         adoptee = (v_out ->> 'adopted')::boolean
   where id = v.resolution_id
  returning numero into v_numero;

  perform public.assembly_log(v.assembly_id, 'vote_close', jsonb_build_object('vote_id', p_vote_id,
    'numero', v_numero, 'adopted', (v_out ->> 'adopted')::boolean));
  return jsonb_build_object('ok', true, 'result', v_out);
end;
$$;

-- ── 10. Annulation (remplace la version du lot 3) ───────────────────────────
-- Identique ; en plus, les bulletins secrets d'un vote annulé sont effacés
-- sans être comptés.
create or replace function public.assembly_admin_void_vote(p_vote_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.assembly_votes;
  v_status text;
begin
  perform public.assembly_require_admin();
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'reason_required'; end if;
  select * into v from public.assembly_votes where id = p_vote_id for update;
  if not found then raise exception 'not_found'; end if;
  if v.status = 'voided' then raise exception 'vote_not_open'; end if;
  select status into v_status from public.assembly_meta where assembly_id = v.assembly_id;
  if v_status in ('minutes_signed', 'archived') then raise exception 'session_locked'; end if;

  update public.assembly_votes
     set status = 'voided', voided_at = now(), voided_by_email = public.assembly_my_email(),
         void_reason = btrim(p_reason)
   where id = p_vote_id;
  if v.mode = 'electronic_secret' then
    perform set_config('mbp.ballot_count', 'on', true);
    delete from public.assembly_vote_ballots where vote_id = p_vote_id;
    perform set_config('mbp.ballot_count', 'off', true);
  end if;
  if v.status = 'closed' then
    update public.assemblee_resolutions
       set votes_pour = null, votes_contre = null, abstentions = null, adoptee = null
     where id = v.resolution_id;
  end if;
  perform public.assembly_log(v.assembly_id, 'vote_void', jsonb_build_object('vote_id', p_vote_id,
    'was', v.status, 'reason', btrim(p_reason)));
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 11. Fonctions du membre (anon, par token) ───────────────────────────────

-- Vote en cours pour le membre. N'ÉCRIT RIEN. Même réponse pour un lien
-- inconnu ou révoqué. Renvoie les voix que le membre porte et si chacune a
-- déjà voté ; pour un vote public, son propre choix ; jamais rien d'autre.
create function public.get_assembly_vote(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv     public.proxy_invitations;
  v_status  text;
  v         public.assembly_votes;
  r         public.assemblee_resolutions;
  v_present boolean;
  v_voices  jsonb;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;
  select status into v_status from public.assembly_meta where assembly_id = v_inv.assembly_id;
  v_present := public.assembly_member_present_now(v_inv.assembly_id, v_inv.member_id);

  select * into v from public.assembly_votes
   where assembly_id = v_inv.assembly_id and status = 'open' and mode like 'electronic%';
  if found then
    select * into r from public.assemblee_resolutions where id = v.resolution_id;
    select coalesce(jsonb_agg(jsonb_build_object(
             'voice_id', e.voice_member_id,
             'is_proxy', e.voice_member_id <> e.holder_member_id,
             'name', case when e.voice_member_id <> e.holder_member_id then m.nom end,
             'voted', c.vote_id is not null,
             'channel', c.channel,
             'choice', case when v.mode = 'electronic_public' then c.choice end)
           order by (e.voice_member_id <> e.holder_member_id), m.nom), '[]'::jsonb)
      into v_voices
      from public.assembly_vote_electorate e
      left join public.members m on m.id = e.voice_member_id
      left join public.assembly_vote_casts c on c.vote_id = e.vote_id and c.voice_member_id = e.voice_member_id
     where e.vote_id = v.id and e.holder_member_id = v_inv.member_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'session_status', v_status,
    'present', v_present,
    'vote', case when v.id is null then null else jsonb_build_object(
      'id', v.id, 'numero', r.numero, 'libelle', r.libelle, 'text_exact', r.text_exact,
      'secret', v.mode = 'electronic_secret',
      'box_closed', v.ballot_box_closed_at is not null,
      'voices', v_voices) end,
    -- Résultats déjà proclamés (totaux seulement)
    'results', (select coalesce(jsonb_agg(jsonb_build_object(
                  'numero', rr.numero, 'libelle', rr.libelle, 'adopted', vv.adopted,
                  'explanation', vv.result ->> 'explanation') order by rr.numero), '[]'::jsonb)
                  from public.assembly_votes vv
                  join public.assemblee_resolutions rr on rr.id = vv.resolution_id
                 where vv.assembly_id = v_inv.assembly_id and vv.status = 'closed'));
end;
$$;

-- Voter pour une voix. Codes : INVALID_LINK, INVALID_CHOICE, VOTE_NOT_OPEN,
-- NOT_PRESENT, NOT_YOUR_VOICE, ALREADY_VOTED. Une voix ne vote qu'une fois :
-- un second envoi (double clic, réseau coupé puis rétabli) répond ALREADY_VOTED.
create function public.submit_assembly_vote(p_token text, p_vote_id uuid, p_voice_id text, p_choice text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv  public.proxy_invitations;
  v      public.assembly_votes;
  v_rows int;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;
  if coalesce(p_choice, '') not in ('for', 'against', 'abstention') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CHOICE');
  end if;
  -- Verrou partagé : plusieurs membres votent en même temps, mais la
  -- fermeture de l'urne attend la fin des votes en cours.
  select * into v from public.assembly_votes
   where id = p_vote_id and assembly_id = v_inv.assembly_id for share;
  if not found or v.status <> 'open' or v.mode not like 'electronic%' or v.ballot_box_closed_at is not null then
    return jsonb_build_object('ok', false, 'code', 'VOTE_NOT_OPEN');
  end if;
  if not public.assembly_member_present_now(v.assembly_id, v_inv.member_id) then
    return jsonb_build_object('ok', false, 'code', 'NOT_PRESENT');
  end if;
  if not exists (select 1 from public.assembly_vote_electorate
                  where vote_id = p_vote_id and voice_member_id = p_voice_id
                    and holder_member_id = v_inv.member_id) then
    return jsonb_build_object('ok', false, 'code', 'NOT_YOUR_VOICE');
  end if;

  if v.mode = 'electronic_public' then
    insert into public.assembly_vote_casts (vote_id, voice_member_id, channel, choice, cast_at)
    values (p_vote_id, p_voice_id, 'electronic', p_choice, now())
    on conflict (vote_id, voice_member_id) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then return jsonb_build_object('ok', false, 'code', 'ALREADY_VOTED'); end if;
  else
    -- Secret : « a voté » sans choix ni heure, puis le bulletin seul
    insert into public.assembly_vote_casts (vote_id, voice_member_id, channel)
    values (p_vote_id, p_voice_id, 'electronic')
    on conflict (vote_id, voice_member_id) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then return jsonb_build_object('ok', false, 'code', 'ALREADY_VOTED'); end if;
    insert into public.assembly_vote_ballots (vote_id, choice) values (p_vote_id, p_choice);
  end if;
  -- Pas de ligne au journal : la table des « a voté » est la trace (et, en
  -- secret, une heure au journal permettrait des rapprochements).
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 12. Lecture : état de la séance et vue à projeter (remplacent le lot 3) ─

-- État complet pour l'écran « Tenir ». Ajouts du lot 4, pour chaque vote :
--   • électronique : nombre de voix, de « a voté » (dont papier) ; urne fermée ;
--   • vote ouvert : liste des voix avec « a voté » oui/non (pour le vote
--     assisté) ; en public seulement, le choix et le décompte en direct ;
--   • secret : AUCUN décompte avant la clôture, aucun choix, aucun total papier.
create or replace function public.assembly_session_state(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_meta public.assembly_meta;
  v_rules public.assembly_rules;
  v_now timestamptz := now();
begin
  perform public.assembly_session_require_reader(p_assembly_id);
  select * into v_meta from public.assembly_meta where assembly_id = p_assembly_id;
  if not found then raise exception 'not_found'; end if;
  select * into v_rules from public.assembly_rules where assembly_id = p_assembly_id;

  return jsonb_build_object(
    'now', v_now,
    'status', v_meta.status,
    'is_test', v_meta.is_test,
    'second_of', v_meta.second_of,
    'fallback_date', v_meta.fallback_date,
    'proxy_configured', exists (select 1 from public.assembly_proxy_settings where assembly_id = p_assembly_id),
    'rules_validated', v_rules.validated_at is not null,
    'rules', jsonb_build_object(
      'represented_in_quorum', v_rules.represented_in_quorum,
      'abstentions_in_base', v_rules.abstentions_in_base,
      'represented_in_two_thirds', v_rules.represented_in_two_thirds,
      'secret_casting_vote', v_rules.secret_casting_vote,
      'texts_version', v_rules.texts_version,
      'quorum', v_rules.thresholds -> 'quorum',
      'second_convocation_max_days', v_rules.thresholds -> 'second_convocation_max_days'),
    'is_admin', public.is_admin(),
    'my_roles', (select coalesce(jsonb_agg(distinct r.role), '[]'::jsonb) from public.assembly_session_roles r
                  where r.assembly_id = p_assembly_id and r.account_email = public.assembly_my_email()),
    'roles', (select coalesce(jsonb_agg(jsonb_build_object(
                'id', r.id, 'role', r.role, 'member_id', r.member_id, 'person_name', r.person_name,
                'has_account', r.account_email is not null,
                'account_email', case when public.is_admin() then r.account_email end)
              order by r.role, r.person_name), '[]'::jsonb)
              from public.assembly_session_roles r where r.assembly_id = p_assembly_id),
    'session', (select to_jsonb(s) - 'opened_by_email' - 'closed_by_email' - 'no_quorum_by_email'
                  from public.assembly_sessions s where s.assembly_id = p_assembly_id),
    'counts', public.assembly_session_counts(p_assembly_id, v_now),
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'member_id', e.member_id, 'name', m.nom,
               'mode', op.mode, 'arrived_at', op.arrived_at, 'identity_confirmed', op.identity_confirmed,
               'last_departed_at', (select max(p.departed_at) from public.assembly_presence_periods p
                                     where p.assembly_id = e.assembly_id and p.member_id = e.member_id),
               'periods', (select count(*) from public.assembly_presence_periods p
                            where p.assembly_id = e.assembly_id and p.member_id = e.member_id),
               'gave_proxy_to', (select x.holder_name from public.proxies x
                                  where x.assembly_id = e.assembly_id and x.grantor_id = e.member_id
                                    and x.status = 'active'),
               'held', (select coalesce(jsonb_agg(jsonb_build_object(
                          'grantor_name', x.grantor_name,
                          'usage', case when exists (select 1 from public.assembly_attended_members(p_assembly_id, v_now) g
                                                      where g.member_id = x.grantor_id) then 'neutralized'
                                        when op.mode is not null then 'usable'
                                        else 'pending' end) order by x.grantor_name), '[]'::jsonb)
                          from public.proxies x
                         where x.assembly_id = e.assembly_id and x.holder_id = e.member_id and x.status = 'active'))
             order by m.nom), '[]'::jsonb)
        from public.assembly_eligibility e
        join public.members m on m.id = e.member_id
        left join public.assembly_presence_periods op
          on op.assembly_id = e.assembly_id and op.member_id = e.member_id and op.departed_at is null
       where e.assembly_id = p_assembly_id and e.eligible),
    'agenda', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'position', a.position, 'title', a.title,
                 'duration_min', a.duration_min, 'speaker', a.speaker) order by a.position), '[]'::jsonb)
                 from public.assembly_agenda_items a where a.assembly_id = p_assembly_id),
    'resolutions', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'numero', r.numero, 'libelle', r.libelle, 'text_exact', r.text_exact,
               'category', r.category, 'vote_mode', r.vote_mode, 'agenda_item_id', r.agenda_item_id,
               'votes', (select coalesce(jsonb_agg(jsonb_build_object(
                           'id', v.id, 'mode', v.mode, 'status', v.status, 'voices_total', v.voices_total,
                           'opened_at', v.opened_at, 'counts', v.counts, 'majority', v.majority,
                           'votes_for', v.votes_for, 'votes_against', v.votes_against,
                           'abstentions', v.abstentions, 'blanks', v.blanks,
                           'totals_entered_at', v.totals_entered_at, 'casting_vote', v.casting_vote,
                           'result', v.result, 'adopted', v.adopted, 'closed_at', v.closed_at,
                           'voided_at', v.voided_at, 'void_reason', v.void_reason,
                           'ballot_box_closed_at', v.ballot_box_closed_at,
                           'electronic', case when v.mode like 'electronic%' then jsonb_build_object(
                             'electorate', (select count(*) from public.assembly_vote_electorate e2 where e2.vote_id = v.id),
                             'cast', (select count(*) from public.assembly_vote_casts c2 where c2.vote_id = v.id),
                             'cast_paper', (select count(*) from public.assembly_vote_casts c2
                                             where c2.vote_id = v.id and c2.channel = 'paper'),
                             'paper_entered', v.paper_entered_at is not null,
                             'paper_ballots', case when v.paper_entered_at is not null
                                                then v.paper_for + v.paper_against + v.paper_abstentions end,
                             -- Décompte en direct : vote PUBLIC uniquement
                             'live', case when v.mode = 'electronic_public' then (
                               select jsonb_build_object(
                                 'for', count(*) filter (where c3.choice = 'for'),
                                 'against', count(*) filter (where c3.choice = 'against'),
                                 'abstention', count(*) filter (where c3.choice = 'abstention'))
                                 from public.assembly_vote_casts c3 where c3.vote_id = v.id) end,
                             -- Liste des voix : pendant le vote (vote assisté) et,
                             -- en public, pour le détail nominatif
                             'voices', case when v.status = 'open' or v.mode = 'electronic_public' then (
                               select coalesce(jsonb_agg(jsonb_build_object(
                                        'voice_id', e3.voice_member_id,
                                        'voice_name', mv.nom,
                                        'holder_id', e3.holder_member_id,
                                        'holder_name', mh.nom,
                                        'voted', c4.vote_id is not null,
                                        'channel', c4.channel,
                                        'choice', case when v.mode = 'electronic_public' then c4.choice end)
                                      order by mh.nom, (e3.voice_member_id <> e3.holder_member_id), mv.nom), '[]'::jsonb)
                                 from public.assembly_vote_electorate e3
                                 left join public.members mv on mv.id = e3.voice_member_id
                                 left join public.members mh on mh.id = e3.holder_member_id
                                 left join public.assembly_vote_casts c4
                                   on c4.vote_id = e3.vote_id and c4.voice_member_id = e3.voice_member_id
                                where e3.vote_id = v.id) end) end)
                         order by v.opened_at), '[]'::jsonb)
                         from public.assembly_votes v where v.resolution_id = r.id))
             order by r.numero), '[]'::jsonb)
        from public.assemblee_resolutions r where r.assemblee_id = p_assembly_id),
    'notes', (select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'client_key', n.client_key,
                'agenda_item_id', n.agenda_item_id, 'body', n.body, 'created_at', n.created_at,
                'updated_at', n.updated_at) order by n.created_at), '[]'::jsonb)
                from public.assembly_session_notes n where n.assembly_id = p_assembly_id)
  );
end;
$$;

-- Vue à projeter : identique au lot 3, avec la participation d'un vote
-- électronique ouvert (« 31 voix exprimées sur 47 »), jamais le sens des votes.
create or replace function public.assembly_session_screen(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_counts jsonb;
begin
  perform public.assembly_session_require_reader(p_assembly_id);
  v_counts := public.assembly_session_counts(p_assembly_id, v_now);
  return jsonb_build_object(
    'now', v_now,
    'title', (select a.titre from public.assemblees a where a.id = p_assembly_id),
    'type', (select a.type from public.assemblees a where a.id = p_assembly_id),
    'status', (select m.status from public.assembly_meta m where m.assembly_id = p_assembly_id),
    'counts', v_counts - 'neutralized' - 'unusable',
    'current_item', (select jsonb_build_object('title', a.title, 'duration_min', a.duration_min,
                       'started_at', s.current_item_started_at)
                       from public.assembly_sessions s
                       join public.assembly_agenda_items a on a.id = s.current_item_id
                      where s.assembly_id = p_assembly_id),
    -- Intitulé masqué pour une exclusion ou une élection (il peut nommer un membre)
    'open_vote', (select jsonb_build_object('numero', r.numero,
                    'libelle', case when r.category in ('exclusion', 'election') then null else r.libelle end,
                    'mode', v.mode,
                    'voices_total', v.voices_total,
                    'cast', case when v.mode like 'electronic%' then
                              (select count(*) from public.assembly_vote_casts c where c.vote_id = v.id) end,
                    'box_closed', v.ballot_box_closed_at is not null)
                    from public.assembly_votes v
                    join public.assemblee_resolutions r on r.id = v.resolution_id
                   where v.assembly_id = p_assembly_id and v.status = 'open'),
    'results', (select coalesce(jsonb_agg(jsonb_build_object('numero', r.numero,
                  'libelle', case when r.category in ('exclusion', 'election') then null else r.libelle end,
                  'votes_for', v.votes_for, 'votes_against', v.votes_against, 'abstentions', v.abstentions,
                  'blanks', v.blanks, 'adopted', v.adopted, 'explanation', v.result ->> 'explanation')
                  order by r.numero), '[]'::jsonb)
                  from public.assembly_votes v
                  join public.assemblee_resolutions r on r.id = v.resolution_id
                 where v.assembly_id = p_assembly_id and v.status = 'closed'));
end;
$$;

-- ── 13. Avertissements de préparation (remplace la version du lot 1) ────────
-- Identique, sans l'avertissement « vote électronique secret indisponible ».
create or replace function public.assembly_resolution_warnings(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_type text;
  v_special boolean;
  v_thresholds jsonb;
  v_out jsonb := '[]'::jsonb;
  r record;
  v_cfg jsonb;
begin
  perform public.assembly_require_staff();
  select a.type, m.special_convocation, ru.thresholds
    into v_type, v_special, v_thresholds
    from public.assemblees a
    join public.assembly_meta m on m.assembly_id = a.id
    join public.assembly_rules ru on ru.assembly_id = a.id
   where a.id = p_assembly_id;
  if v_type is null then raise exception 'not_found'; end if;

  for r in select * from public.assemblee_resolutions where assemblee_id = p_assembly_id order by numero loop
    if coalesce(btrim(r.text_exact), '') = '' then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'TEXT_MISSING');
    end if;
    if r.category is null then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'CATEGORY_MISSING');
      continue;
    end if;
    if r.vote_mode is null then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'VOTE_MODE_MISSING');
    end if;
    v_cfg := v_thresholds -> 'majorities' -> r.category;
    if coalesce((v_cfg ->> 'age_only')::boolean, false) and v_type <> 'extraordinaire' then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'AGE_REQUIRED',
                                           'source', v_cfg ->> 'source');
    end if;
    if coalesce((v_cfg ->> 'special_convocation')::boolean, false) and not v_special then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'SPECIAL_CONVOCATION_REQUIRED',
                                           'source', v_cfg ->> 'source');
    end if;
    if v_cfg ->> 'notice_days' is not null then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'MEMBER_NOTICE_REQUIRED',
                                           'days', (v_cfg ->> 'notice_days')::int, 'source', v_cfg ->> 'source');
    end if;
    if v_cfg is null or v_cfg ->> 'kind' is null then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'MAJORITY_UNDEFINED',
                                           'source', v_cfg ->> 'source');
    end if;
  end loop;
  return v_out;
end;
$$;

-- ── 14. Droits d'exécution ──────────────────────────────────────────────────
revoke all on function
  public.assembly_vote_rows_guard(),
  public.assembly_vote_ballots_guard(),
  public.assembly_vote_tally(uuid),
  public.assembly_member_present_now(uuid, text),
  public.assembly_session_assisted_vote(uuid, text, text),
  public.assembly_session_enter_paper_totals(uuid, int, int, int),
  public.get_assembly_vote(text),
  public.submit_assembly_vote(text, uuid, text, text)
from public, anon, authenticated;

-- Page du membre (sans compte) : 2 fonctions par token
grant execute on function
  public.get_assembly_vote(text),
  public.submit_assembly_vote(text, uuid, text, text)
to anon, authenticated;

-- Dashboard : le rôle est revérifié dans chaque fonction
grant execute on function
  public.assembly_session_assisted_vote(uuid, text, text),
  public.assembly_session_enter_paper_totals(uuid, int, int, int)
to authenticated;

-- Les fonctions remplacées (create or replace) gardent leurs droits du lot 3 :
-- open_vote, enter_totals, close_vote, void_vote, state, screen → authenticated ;
-- resolution_warnings → authenticated (lot 1).

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter manuellement si besoin). Aucun vote électronique ne doit
-- exister ; sinon, les annuler d'abord.
--   drop function public.get_assembly_vote(text), public.submit_assembly_vote(text, uuid, text, text),
--     public.assembly_session_assisted_vote(uuid, text, text),
--     public.assembly_session_enter_paper_totals(uuid, int, int, int),
--     public.assembly_vote_tally(uuid), public.assembly_member_present_now(uuid, text);
--   drop table public.assembly_vote_ballots, public.assembly_vote_casts, public.assembly_vote_electorate;
--   drop function public.assembly_vote_rows_guard(), public.assembly_vote_ballots_guard();
--   puis recoller depuis 20270103_assemblies_lot3.sql : assembly_vote_guard, assembly_admin_open_vote,
--     assembly_session_enter_totals, assembly_admin_close_vote, assembly_admin_void_vote,
--     assembly_session_state, assembly_session_screen ; depuis 20270101 : assembly_resolution_warnings ;
--   alter table public.assembly_votes drop column ballot_box_closed_at, drop column paper_for,
--     drop column paper_against, drop column paper_abstentions, drop column paper_entered_at,
--     drop column paper_entered_by_email;
--   remettre les contraintes assembly_votes_mode_check et assembly_audit_log_action_check du lot 3.
-- ════════════════════════════════════════════════════════════════════════════
