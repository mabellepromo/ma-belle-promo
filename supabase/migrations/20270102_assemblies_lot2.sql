-- ════════════════════════════════════════════════════════════════════════════
-- Module Assemblées — Lot 2 « Convoquer »
-- Migration d'AJOUT uniquement. Aucune donnée existante n'est modifiée.
--
-- Principe : UN SEUL lien personnel par membre et par assemblée. On réutilise
-- le lien des procurations (proxy_invitations.token, 32 octets, après « # ») :
--   /assemblee#<token>   → page du membre (ordre du jour, documents, réponse,
--                          questions écrites)
--   /procuration#<token> → la même clé ouvre la procuration
-- Le module Procurations n'est PAS modifié : on ne fait que lire ses tables
-- et appeler sa fonction interne proxy_invitation_by_token().
--
-- Sécurité :
--   • 3 nouvelles tables, RLS activée SANS politique et droits retirés : tout
--     passe par des fonctions SECURITY DEFINER (search_path vide, EXECUTE
--     retiré à PUBLIC puis rendu au strict nécessaire).
--   • anon : 3 fonctions par token (lire la page, répondre, poser une
--     question). Lire la page n'écrit RIEN (aperçus WhatsApp).
--   • bureau : suivi, questions, preuve de convocation. Jamais de token.
--   • admin : déclarer un envoi WhatsApp, partager un document.
--   • Edge Function (service_role) : enregistrer le résultat d'un e-mail.
--   • Le journal ne contient jamais de token.
-- Retour en arrière : bloc ROLLBACK en fin de fichier.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Tables ───────────────────────────────────────────────────────────────

-- Réponse du membre : sur place, en ligne, ou absent (→ procuration).
-- Une ligne par membre ; modifiable jusqu'au début de l'assemblée.
create table public.assembly_responses (
  assembly_id   uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  member_id     text not null references public.members (id) on delete cascade,
  choice        text not null check (choice in ('onsite', 'online', 'absent')),
  first_at      timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  change_count  int not null default 0,
  primary key (assembly_id, member_id)
);

-- Questions écrites au Bureau avant la séance (5 au plus par membre).
create table public.assembly_questions (
  id                uuid primary key default gen_random_uuid(),
  assembly_id       uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  member_id         text not null references public.members (id) on delete cascade,
  question          text not null check (char_length(btrim(question)) between 3 and 2000),
  status            text not null default 'received' check (status in ('received', 'handled')),
  handled_at        timestamptz,
  handled_by_email  text,
  handled_note      text check (char_length(handled_note) <= 1000),
  created_at        timestamptz not null default now()
);
create index assembly_questions_assembly_idx on public.assembly_questions (assembly_id, created_at);

-- Preuve de convocation : une ligne par tentative d'envoi, jamais modifiée.
--   result = sent     : e-mail accepté par Brevo
--            failed   : e-mail refusé (motif dans error)
--            declared : WhatsApp « déclaré envoyé par {nom} » (invérifiable)
create table public.assembly_send_log (
  id           bigint generated always as identity primary key,
  assembly_id  uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  member_id    text not null references public.members (id) on delete cascade,
  kind         text not null check (kind in ('convocation', 'reminder', 'last_reminder')),
  channel      text not null check (channel in ('email', 'whatsapp')),
  result       text not null check (result in ('sent', 'failed', 'declared')),
  error        text check (char_length(error) <= 300),
  actor_email  text,
  actor_name   text,
  created_at   timestamptz not null default now(),
  check ((channel = 'whatsapp') = (result = 'declared'))
);
create index assembly_send_log_assembly_idx on public.assembly_send_log (assembly_id, created_at);
create index assembly_send_log_member_idx on public.assembly_send_log (assembly_id, member_id, kind);

create trigger assembly_send_log_append_only before update or delete on public.assembly_send_log
  for each row execute function public.assembly_append_only_guard();

-- Documents : partage avec les membres (seulement s'ils sont validés).
-- La page membre montre la version validée ; un document rouvert disparaît
-- de la page jusqu'à sa nouvelle validation.
alter table public.assembly_documents
  add column shared_with_members boolean not null default false,
  add column shared_at timestamptz;

-- Le Bureau ne peut pas changer ces colonnes en direct (fonction admin).
-- (Les droits d'écriture du lot 1 sont accordés colonne par colonne : les
-- nouvelles colonnes ne sont donc PAS modifiables par authenticated.)

-- Nouvelles actions du journal
alter table public.assembly_audit_log drop constraint assembly_audit_log_action_check;
alter table public.assembly_audit_log add constraint assembly_audit_log_action_check
  check (action in (
    'init', 'status_change', 'status_back', 'convocation_override',
    'rules_validate', 'rules_reopen', 'document_validate', 'document_reopen',
    'tasks_generate', 'test_purge',
    -- lot 2
    'member_response', 'member_question', 'question_handled',
    'send_email', 'send_whatsapp_declared', 'send_test', 'document_share'));

-- ── 2. Verrouillage ─────────────────────────────────────────────────────────
alter table public.assembly_responses enable row level security;
alter table public.assembly_questions enable row level security;
alter table public.assembly_send_log  enable row level security;
revoke all on public.assembly_responses, public.assembly_questions, public.assembly_send_log
  from public, anon, authenticated;

-- ── 3. Fonctions internes ───────────────────────────────────────────────────

-- Début de l'assemblée : celui des procurations (heure de Lomé, UTC+0).
create function public.assembly_starts_at(p_assembly_id uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select s.starts_at from public.assembly_proxy_settings s where s.assembly_id = p_assembly_id;
$$;

-- Le membre peut-il encore répondre ou poser une question ?
-- Oui si l'assemblée est convoquée, non annulée, et pas encore commencée.
create function public.assembly_member_can_act(p_assembly_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
           when a.statut = 'annulee' then 'CANCELLED'
           when m.status is null or m.status in ('draft', 'validated') then 'NOT_CONVENED'
           when m.status <> 'convened' then 'CLOSED'
           when s.starts_at is null or now() >= s.starts_at then 'CLOSED'
           else 'OK'
         end
    from public.assemblees a
    left join public.assembly_meta m on m.assembly_id = a.id
    left join public.assembly_proxy_settings s on s.assembly_id = a.id
   where a.id = p_assembly_id;
$$;

-- Journal pour les actions d'un membre (pas de compte : acteur « membre »).
create function public.assembly_log_member(p_assembly_id uuid, p_action text, p_detail jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.assembly_audit_log (assembly_id, action, detail, actor_id, actor_email)
  values (p_assembly_id, p_action, p_detail, null, null);
$$;

-- Nom affiché de l'acteur connecté (pour « déclaré envoyé par {nom} »).
create function public.assembly_actor_name()
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'nom'), ''),
                  nullif(btrim(auth.jwt() -> 'user_metadata' ->> 'full_name'), ''),
                  auth.jwt() ->> 'email');
$$;

-- Prévision du quorum (calculée en base). Base = membres de la liste
-- validée des procurations (éligibles) ; à défaut, membres validés.
-- Seuil = arrondi supérieur de base × num / den (règles figées du lot 1).
-- Présents prévus = réponses « sur place » + « en ligne ».
-- Représentés = procurations actives dont le mandant n'a pas annoncé sa venue.
create function public.assembly_quorum_forecast(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_base      int;
  v_base_src  text;
  v_num       int;
  v_den       int;
  v_required  int;
  v_present   int;
  v_repr      int;
  v_rule      boolean;
  v_validated boolean;
begin
  select count(*) filter (where e.eligible) into v_base
    from public.assembly_eligibility e where e.assembly_id = p_assembly_id;
  v_base_src := 'eligibility_list';
  if coalesce(v_base, 0) = 0 then
    select count(*) into v_base from public.members m
     where m.status = 'validated' and m.id not like 'test-proc-%';
    v_base_src := 'validated_members';
  end if;

  select (r.thresholds -> 'quorum' ->> 'num')::int, (r.thresholds -> 'quorum' ->> 'den')::int,
         r.represented_in_quorum, r.validated_at is not null
    into v_num, v_den, v_rule, v_validated
    from public.assembly_rules r where r.assembly_id = p_assembly_id;

  if v_num is null or v_den is null or v_den = 0 then
    v_required := null;
  else
    -- Arrondi supérieur exact en entiers (pas de virgule flottante)
    v_required := (v_base * v_num + v_den - 1) / v_den;
  end if;

  select count(*) into v_present
    from public.assembly_responses r
   where r.assembly_id = p_assembly_id and r.choice in ('onsite', 'online');

  select count(*) into v_repr
    from public.proxies p
   where p.assembly_id = p_assembly_id and p.status = 'active'
     and not exists (select 1 from public.assembly_responses r
                      where r.assembly_id = p.assembly_id and r.member_id = p.grantor_id
                        and r.choice in ('onsite', 'online'));

  return jsonb_build_object(
    'base', v_base,
    'base_source', v_base_src,
    'required', v_required,
    'present_planned', v_present,
    'represented', v_repr,
    'represented_in_quorum', v_rule,          -- null = paramètre non tranché
    'rules_validated', coalesce(v_validated, false),
    'reached_without_represented', v_required is not null and v_present >= v_required,
    'reached_with_represented', v_required is not null and v_present + v_repr >= v_required);
end;
$$;

-- ── 4. Fonctions publiques (anon, par token) ────────────────────────────────

-- Page du membre. N'ÉCRIT RIEN. Même réponse pour un lien inconnu ou révoqué.
create function public.get_assembly_page(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv     public.proxy_invitations;
  v_a       record;
  v_meta    public.assembly_meta;
  v_state   text;
  v_resp    jsonb;
  v_proxy   jsonb;
  v_quest   jsonb;
  v_nq      int;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;

  select titre, type, lieu, date, statut into v_a from public.assemblees where id = v_inv.assembly_id;
  select * into v_meta from public.assembly_meta where assembly_id = v_inv.assembly_id;
  v_state := public.assembly_member_can_act(v_inv.assembly_id);

  select jsonb_build_object('choice', r.choice, 'updated_at', r.updated_at) into v_resp
    from public.assembly_responses r
   where r.assembly_id = v_inv.assembly_id and r.member_id = v_inv.member_id;

  select jsonb_build_object('holder_name', p.holder_name, 'reference', p.reference) into v_proxy
    from public.proxies p
   where p.assembly_id = v_inv.assembly_id and p.grantor_id = v_inv.member_id and p.status = 'active';

  select coalesce(jsonb_agg(jsonb_build_object(
           'question', q.question, 'created_at', q.created_at, 'status', q.status)
         order by q.created_at), '[]'::jsonb), count(*)
    into v_quest, v_nq
    from public.assembly_questions q
   where q.assembly_id = v_inv.assembly_id and q.member_id = v_inv.member_id;

  return jsonb_build_object(
    'ok', true,
    'first_name', v_inv.first_name,
    'state', v_state,                       -- OK | NOT_CONVENED | CLOSED | CANCELLED
    'assembly', jsonb_build_object(
      'title', v_a.titre, 'type', v_a.type, 'place', v_a.lieu, 'date', v_a.date,
      'starts_at', public.assembly_starts_at(v_inv.assembly_id),
      -- Lien de visio seulement une fois l'assemblée convoquée
      'visio_url', case when v_state <> 'NOT_CONVENED' then v_meta.visio_url end),
    -- Ordre du jour et documents : seulement après convocation (textes figés)
    'agenda', case when v_state = 'NOT_CONVENED' then '[]'::jsonb else (
      select coalesce(jsonb_agg(jsonb_build_object(
               'title', i.title, 'duration_min', i.duration_min, 'speaker', i.speaker)
             order by i.position), '[]'::jsonb)
        from public.assembly_agenda_items i where i.assembly_id = v_inv.assembly_id) end,
    'documents', case when v_state = 'NOT_CONVENED' then '[]'::jsonb else (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', d.id, 'title', d.title, 'kind', d.kind, 'content', v.content,
               'validated_at', d.validated_at)
             order by d.title), '[]'::jsonb)
        from public.assembly_documents d
        join public.assembly_document_versions v
          on v.document_id = d.id and v.version = d.current_version
       where d.assembly_id = v_inv.assembly_id
         and d.status = 'validated' and d.shared_with_members) end,
    'response', v_resp,
    'my_proxy', v_proxy,
    'questions', v_quest,
    'questions_left', greatest(0, 5 - v_nq));
end;
$$;

-- Répondre : sur place, en ligne, ou absent (la page propose alors la procuration).
create function public.submit_assembly_response(p_token text, p_choice text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv   public.proxy_invitations;
  v_state text;
  v_old   text;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;
  if coalesce(p_choice, '') not in ('onsite', 'online', 'absent') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CHOICE');
  end if;
  v_state := public.assembly_member_can_act(v_inv.assembly_id);
  if v_state <> 'OK' then
    return jsonb_build_object('ok', false, 'code', v_state);
  end if;

  select choice into v_old from public.assembly_responses
   where assembly_id = v_inv.assembly_id and member_id = v_inv.member_id;

  if v_old is not distinct from p_choice then
    return jsonb_build_object('ok', true, 'choice', p_choice, 'unchanged', true);
  end if;

  insert into public.assembly_responses (assembly_id, member_id, choice)
  values (v_inv.assembly_id, v_inv.member_id, p_choice)
  on conflict (assembly_id, member_id)
  do update set choice = excluded.choice, updated_at = now(),
                change_count = public.assembly_responses.change_count + 1;

  perform public.assembly_log_member(v_inv.assembly_id, 'member_response',
    jsonb_build_object('member_id', v_inv.member_id, 'old', v_old, 'new', p_choice));

  return jsonb_build_object('ok', true, 'choice', p_choice);
end;
$$;

-- Question écrite au Bureau (3 à 2000 caractères, 5 par membre au plus).
create function public.submit_assembly_question(p_token text, p_question text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv   public.proxy_invitations;
  v_state text;
  v_text  text := btrim(coalesce(p_question, ''));
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;
  v_state := public.assembly_member_can_act(v_inv.assembly_id);
  if v_state <> 'OK' then
    return jsonb_build_object('ok', false, 'code', v_state);
  end if;
  if char_length(v_text) < 3 then
    return jsonb_build_object('ok', false, 'code', 'QUESTION_TOO_SHORT');
  end if;
  if char_length(v_text) > 2000 then
    return jsonb_build_object('ok', false, 'code', 'QUESTION_TOO_LONG');
  end if;

  -- Verrou par membre : deux envois simultanés ne dépassent pas la limite
  perform pg_advisory_xact_lock(hashtextextended('assembly-q:' || v_inv.id::text, 0));
  if (select count(*) from public.assembly_questions
       where assembly_id = v_inv.assembly_id and member_id = v_inv.member_id) >= 5 then
    return jsonb_build_object('ok', false, 'code', 'QUESTION_LIMIT');
  end if;

  insert into public.assembly_questions (assembly_id, member_id, question)
  values (v_inv.assembly_id, v_inv.member_id, v_text);

  perform public.assembly_log_member(v_inv.assembly_id, 'member_question',
    jsonb_build_object('member_id', v_inv.member_id, 'length', char_length(v_text)));

  return jsonb_build_object('ok', true);
end;
$$;

-- ── 5. Fonctions du dashboard (bureau + admin) ──────────────────────────────

-- Suivi complet de la convocation. Aucun token. Le téléphone (pour le bouton
-- WhatsApp) n'est renvoyé qu'aux admins, seuls autorisés à obtenir un lien.
create function public.assembly_admin_convocation(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean := public.is_admin();
  v_meta  public.assembly_meta;
  v_set   public.assembly_proxy_settings;
  v_rules public.assembly_rules;
begin
  perform public.assembly_require_staff();

  select * into v_meta from public.assembly_meta where assembly_id = p_assembly_id;
  if v_meta.assembly_id is null then
    raise exception 'not_found';
  end if;
  select * into v_set from public.assembly_proxy_settings where assembly_id = p_assembly_id;
  select * into v_rules from public.assembly_rules where assembly_id = p_assembly_id;

  return jsonb_build_object(
    'is_admin', v_admin,
    'ready', jsonb_build_object(
      'status', v_meta.status,
      'is_test', v_meta.is_test,
      'rules_validated', v_rules.validated_at is not null,
      'proxy_configured', v_set.assembly_id is not null,
      'proxy_is_test', v_set.is_test,
      'starts_at', v_set.starts_at,
      'eligibility_validated', v_set.eligibility_validated_at is not null,
      'links', (select count(*) from public.proxy_invitations i
                 where i.assembly_id = p_assembly_id and i.revoked_at is null),
      'agenda_items', (select count(*) from public.assembly_agenda_items a where a.assembly_id = p_assembly_id),
      'shared_documents', (select count(*) from public.assembly_documents d
                            where d.assembly_id = p_assembly_id and d.status = 'validated'
                              and d.shared_with_members)),
    'forecast', public.assembly_quorum_forecast(p_assembly_id),
    'questions_new', (select count(*) from public.assembly_questions q
                       where q.assembly_id = p_assembly_id and q.status = 'received'),
    'members', (
      with last_conv as (
        select distinct on (l.member_id) l.member_id, l.channel, l.result, l.created_at
          from public.assembly_send_log l
         where l.assembly_id = p_assembly_id and l.kind = 'convocation'
         order by l.member_id, (l.result <> 'failed') desc, l.created_at desc
      ), reminders as (
        select l.member_id, count(*) as n, max(l.created_at) as last_at
          from public.assembly_send_log l
         where l.assembly_id = p_assembly_id and l.kind <> 'convocation' and l.result <> 'failed'
         group by l.member_id
      ), held as (
        select p.holder_id, count(*) as n
          from public.proxies p
         where p.assembly_id = p_assembly_id and p.status = 'active'
         group by p.holder_id
      ), quest as (
        select q.member_id, count(*) as n from public.assembly_questions q
         where q.assembly_id = p_assembly_id group by q.member_id
      )
      select coalesce(jsonb_agg(jsonb_build_object(
               'member_id', e.member_id,
               'name', m.nom,
               'eligible', e.eligible,
               'invitation_id', i.id,
               'link_revoked', i.revoked_at is not null,
               'has_email', coalesce(btrim(m.email), '') <> '',
               'phone', case when v_admin then m.telephone end,
               'has_phone', coalesce(btrim(m.telephone), '') <> '',
               'convocation', case when lc.member_id is not null then jsonb_build_object(
                                 'channel', lc.channel, 'result', lc.result, 'at', lc.created_at) end,
               'reminders', coalesce(rm.n, 0),
               'last_reminder_at', rm.last_at,
               'response', r.choice,
               'response_at', r.updated_at,
               'proxy_given_to', p.holder_name,
               'proxies_held', coalesce(h.n, 0),
               'questions', coalesce(qq.n, 0))
             order by m.nom), '[]'::jsonb)
        from public.assembly_eligibility e
        join public.members m on m.id = e.member_id
        left join public.proxy_invitations i on i.assembly_id = e.assembly_id and i.member_id = e.member_id
        left join last_conv lc on lc.member_id = e.member_id
        left join reminders rm on rm.member_id = e.member_id
        left join public.assembly_responses r on r.assembly_id = e.assembly_id and r.member_id = e.member_id
        left join public.proxies p on p.assembly_id = e.assembly_id and p.grantor_id = e.member_id
                                  and p.status = 'active'
        left join held h on h.holder_id = e.member_id
        left join quest qq on qq.member_id = e.member_id
       where e.assembly_id = p_assembly_id));
end;
$$;

-- Questions écrites (bureau + admin).
create function public.assembly_admin_questions(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assembly_require_staff();
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', q.id, 'member_name', m.nom, 'question', q.question, 'status', q.status,
             'created_at', q.created_at, 'handled_at', q.handled_at,
             'handled_by_email', q.handled_by_email, 'handled_note', q.handled_note)
           order by q.created_at), '[]'::jsonb)
      from public.assembly_questions q
      left join public.members m on m.id = q.member_id
     where q.assembly_id = p_assembly_id);
end;
$$;

-- Marquer une question comme traitée (bureau + admin), avec une note facultative.
create function public.assembly_admin_handle_question(p_question_id uuid, p_note text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_q public.assembly_questions;
begin
  perform public.assembly_require_staff();
  update public.assembly_questions
     set status = 'handled', handled_at = now(), handled_by_email = auth.jwt() ->> 'email',
         handled_note = nullif(left(btrim(coalesce(p_note, '')), 1000), '')
   where id = p_question_id and status = 'received'
  returning * into v_q;
  if v_q.id is null then
    raise exception 'not_found';
  end if;
  perform public.assembly_log(v_q.assembly_id, 'question_handled',
    jsonb_build_object('question_id', v_q.id));
end;
$$;

-- Preuve de convocation : toutes les tentatives, membre par membre.
create function public.assembly_admin_send_proof(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assembly_require_staff();
  return jsonb_build_object(
    'generated_at', now(),
    'rows', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'member_name', m.nom, 'kind', l.kind, 'channel', l.channel, 'result', l.result,
               'error', l.error, 'actor_name', l.actor_name, 'actor_email', l.actor_email,
               'at', l.created_at)
             order by m.nom, l.created_at), '[]'::jsonb)
        from public.assembly_send_log l
        left join public.members m on m.id = l.member_id
       where l.assembly_id = p_assembly_id),
    -- Membres de la liste sans aucune convocation réussie ou déclarée
    'not_convened', (
      select coalesce(jsonb_agg(m.nom order by m.nom), '[]'::jsonb)
        from public.assembly_eligibility e
        join public.members m on m.id = e.member_id
       where e.assembly_id = p_assembly_id
         and not exists (select 1 from public.assembly_send_log l
                          where l.assembly_id = e.assembly_id and l.member_id = e.member_id
                            and l.kind = 'convocation' and l.result in ('sent', 'declared'))));
end;
$$;

-- ── 6. Fonctions admin ──────────────────────────────────────────────────────

-- WhatsApp : l'admin a ouvert wa.me et envoyé le message lui-même. Le site
-- ne peut pas le vérifier : la ligne dit « déclaré envoyé par {nom} ».
create function public.assembly_admin_declare_whatsapp(p_assembly_id uuid, p_member_id text, p_kind text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := public.assembly_actor_name();
begin
  perform public.assembly_require_admin();
  if p_kind not in ('convocation', 'reminder', 'last_reminder') then
    raise exception 'invalid_kind';
  end if;
  if not exists (select 1 from public.assembly_meta where assembly_id = p_assembly_id
                    and status = 'convened') then
    raise exception 'not_convened';
  end if;
  if not exists (select 1 from public.proxy_invitations
                  where assembly_id = p_assembly_id and member_id = p_member_id and revoked_at is null) then
    raise exception 'no_link';
  end if;

  insert into public.assembly_send_log (assembly_id, member_id, kind, channel, result, actor_email, actor_name)
  values (p_assembly_id, p_member_id, p_kind, 'whatsapp', 'declared', auth.jwt() ->> 'email', v_name);

  perform public.assembly_log(p_assembly_id, 'send_whatsapp_declared',
    jsonb_build_object('member_id', p_member_id, 'kind', p_kind, 'declared_by', v_name));

  return jsonb_build_object('ok', true, 'declared_by', v_name);
end;
$$;

-- Partager (ou retirer) un document validé sur la page des membres.
create function public.assembly_admin_share_document(p_document_id uuid, p_shared boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_doc public.assembly_documents;
begin
  perform public.assembly_require_admin();
  select * into v_doc from public.assembly_documents where id = p_document_id;
  if v_doc.id is null then
    raise exception 'not_found';
  end if;
  if coalesce(p_shared, false) and v_doc.status <> 'validated' then
    raise exception 'document_not_validated';
  end if;
  update public.assembly_documents
     set shared_with_members = coalesce(p_shared, false),
         shared_at = case when coalesce(p_shared, false) then now() end
   where id = p_document_id;
  perform public.assembly_log(v_doc.assembly_id, 'document_share',
    jsonb_build_object('document_id', v_doc.id, 'title', v_doc.title, 'shared', coalesce(p_shared, false)));
end;
$$;

-- Trace d'un e-mail de test (appelée par l'Edge Function, admin connecté).
create function public.assembly_admin_log_test(p_assembly_id uuid, p_kind text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.assembly_require_admin();
  perform public.assembly_log(p_assembly_id, 'send_test',
    jsonb_build_object('kind', p_kind, 'to', 'compte admin connecté'));
end;
$$;

-- ── 7. Réservée à l'Edge Function « assembly-mail » (service_role) ──────────
-- Enregistre le résultat d'un e-mail (preuve + journal). Jamais de token.
create function public.assembly_mail_record(
  p_assembly_id uuid, p_member_id text, p_kind text, p_result text, p_error text,
  p_actor_email text, p_actor_name text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_result not in ('sent', 'failed') then
    raise exception 'invalid_result';
  end if;
  insert into public.assembly_send_log
    (assembly_id, member_id, kind, channel, result, error, actor_email, actor_name)
  values (p_assembly_id, p_member_id, p_kind, 'email', p_result, left(p_error, 300),
          p_actor_email, p_actor_name);
  insert into public.assembly_audit_log (assembly_id, action, detail, actor_id, actor_email)
  values (p_assembly_id, 'send_email',
          jsonb_build_object('member_id', p_member_id, 'kind', p_kind, 'result', p_result),
          null, p_actor_email);
end;
$$;

-- ── 8. Suppression d'une assemblée de test (remplace la version du lot 1) ───
-- Supprime aussi les données de procuration si l'assemblée est AUSSI marquée
-- « test » côté procurations. Une assemblée réelle n'est jamais touchée.
create or replace function public.assembly_admin_purge_test(p_assembly_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_proxy_test boolean;
begin
  perform public.assembly_require_admin();
  if not exists (select 1 from public.assembly_meta where assembly_id = p_assembly_id and is_test) then
    raise exception 'not_a_test_assembly';
  end if;
  perform set_config('mbp.assembly_purge', 'on', true);
  update public.assemblee_resolutions set agenda_item_id = null where assemblee_id = p_assembly_id;
  delete from public.assemblee_resolutions where assemblee_id = p_assembly_id;
  -- Réponses, questions, preuves, documents, journal… : suppression en cascade
  delete from public.assembly_meta where assembly_id = p_assembly_id;

  select s.is_test into v_proxy_test from public.assembly_proxy_settings s where s.assembly_id = p_assembly_id;
  if v_proxy_test then
    delete from public.proxy_notifications where assembly_id = p_assembly_id;
    delete from public.proxies where assembly_id = p_assembly_id;      -- permis : assemblée de test
    delete from public.proxy_invitations where assembly_id = p_assembly_id;
    delete from public.assembly_attendance where assembly_id = p_assembly_id;
    delete from public.assembly_eligibility where assembly_id = p_assembly_id;
    delete from public.proxy_audit_log where assembly_id = p_assembly_id;
    delete from public.assembly_proxy_settings where assembly_id = p_assembly_id;
  end if;

  -- La ligne assemblees n'est supprimée que si plus aucun module n'y est rattaché
  if not exists (select 1 from public.assembly_proxy_settings where assembly_id = p_assembly_id) then
    delete from public.assemblee_presences where assemblee_id = p_assembly_id;
    delete from public.assemblees where id = p_assembly_id;
  end if;
  perform set_config('mbp.assembly_purge', 'off', true);
  return jsonb_build_object('ok', true, 'proxy_data_removed', coalesce(v_proxy_test, false));
end;
$$;

-- ── 9. Droits d'exécution ───────────────────────────────────────────────────
revoke all on function
  public.assembly_starts_at(uuid),
  public.assembly_member_can_act(uuid),
  public.assembly_log_member(uuid, text, jsonb),
  public.assembly_actor_name(),
  public.assembly_quorum_forecast(uuid),
  public.get_assembly_page(text),
  public.submit_assembly_response(text, text),
  public.submit_assembly_question(text, text),
  public.assembly_admin_convocation(uuid),
  public.assembly_admin_questions(uuid),
  public.assembly_admin_handle_question(uuid, text),
  public.assembly_admin_send_proof(uuid),
  public.assembly_admin_declare_whatsapp(uuid, text, text),
  public.assembly_admin_share_document(uuid, boolean),
  public.assembly_admin_log_test(uuid, text),
  public.assembly_mail_record(uuid, text, text, text, text, text, text),
  public.assembly_admin_purge_test(uuid)
from public, anon, authenticated;

-- Page du membre (sans compte) : 3 fonctions seulement.
grant execute on function
  public.get_assembly_page(text),
  public.submit_assembly_response(text, text),
  public.submit_assembly_question(text, text)
to anon, authenticated;

-- Dashboard : le rôle est revérifié dans chaque fonction.
grant execute on function
  public.assembly_admin_convocation(uuid),
  public.assembly_admin_questions(uuid),
  public.assembly_admin_handle_question(uuid, text),
  public.assembly_admin_send_proof(uuid),
  public.assembly_admin_declare_whatsapp(uuid, text, text),
  public.assembly_admin_share_document(uuid, boolean),
  public.assembly_admin_log_test(uuid, text),
  public.assembly_admin_purge_test(uuid)
to authenticated;

-- Edge Function « assembly-mail » (clé service_role, côté serveur uniquement).
grant execute on function
  public.assembly_mail_record(uuid, text, text, text, text, text, text),
  public.assembly_member_can_act(uuid)
to service_role;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter manuellement si besoin) — supprime ce que le lot 2 a
-- ajouté, y compris les réponses, questions et preuves enregistrées.
-- La fonction de purge revient à sa version du lot 1 (à recoller depuis
-- 20270101_assemblies_lot1.sql, section 5).
-- ════════════════════════════════════════════════════════════════════════════
-- begin;
-- drop function if exists
--   public.get_assembly_page(text), public.submit_assembly_response(text, text),
--   public.submit_assembly_question(text, text), public.assembly_admin_convocation(uuid),
--   public.assembly_admin_questions(uuid), public.assembly_admin_handle_question(uuid, text),
--   public.assembly_admin_send_proof(uuid), public.assembly_admin_declare_whatsapp(uuid, text, text),
--   public.assembly_admin_share_document(uuid, boolean), public.assembly_admin_log_test(uuid, text),
--   public.assembly_mail_record(uuid, text, text, text, text, text, text),
--   public.assembly_quorum_forecast(uuid), public.assembly_actor_name(),
--   public.assembly_log_member(uuid, text, jsonb), public.assembly_member_can_act(uuid),
--   public.assembly_starts_at(uuid);
-- drop table if exists public.assembly_send_log, public.assembly_questions, public.assembly_responses;
-- alter table public.assembly_documents drop column if exists shared_with_members,
--   drop column if exists shared_at;
-- delete from public.assembly_audit_log where action in ('member_response', 'member_question',
--   'question_handled', 'send_email', 'send_whatsapp_declared', 'send_test', 'document_share');
--   -- (nécessite set_config('mbp.assembly_purge','on',true) dans la même transaction)
-- alter table public.assembly_audit_log drop constraint assembly_audit_log_action_check;
-- alter table public.assembly_audit_log add constraint assembly_audit_log_action_check
--   check (action in ('init', 'status_change', 'status_back', 'convocation_override',
--     'rules_validate', 'rules_reopen', 'document_validate', 'document_reopen',
--     'tasks_generate', 'test_purge'));
-- commit;
