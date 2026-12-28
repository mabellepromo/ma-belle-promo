-- ════════════════════════════════════════════════════════════════════════════
-- Consultation « AGE 2027 : ta date, ton avis »
-- Migration d'AJOUT uniquement : aucune table, donnée ou politique existante
-- n'est modifiée. Retour en arrière : voir le bloc ROLLBACK en fin de fichier.
--
-- Principes de sécurité :
--   • RLS activée sur toutes les tables, AUCUNE politique : personne (anon,
--     authenticated, bureau ou admin) ne lit ni n'écrit directement.
--     Tout passe par des fonctions RPC SECURITY DEFINER qui contrôlent le rôle.
--   • anon n'a que deux fonctions : get_survey et submit_survey (par token).
--   • Le rôle bureau ne reçoit jamais de token : seules les RPC admin le
--     renvoient, et chaque obtention est journalisée (sans le token).
--   • Supabase accorde par défaut EXECUTE/ALL à anon et authenticated : on
--     révoque donc explicitement, pas seulement à PUBLIC.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Rôle admin (lecture du JWT, non falsifiable : app_metadata) ──────────
create function public.is_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false);
$$;

-- ── 2. Tables ───────────────────────────────────────────────────────────────

-- Une ligne par sondage. Les seuils et effectifs servent au lot B (rapport).
create table public.surveys (
  id                     uuid primary key default gen_random_uuid(),
  slug                   text not null unique,
  title                  text not null,
  opens_at               timestamptz not null,
  closes_at              timestamptz not null,
  status                 text not null default 'active'
                           check (status in ('active', 'closed', 'archived')),
  is_test                boolean not null default false,
  -- Effectifs saisis par un admin (vides = non calculable, jamais remplacés par 48)
  dues_year              int not null default 2026 check (dues_year between 2000 and 2100),
  paid_members_count     int check (paid_members_count >= 0),
  active_members_count   int check (active_members_count >= 0),
  -- Seuils d'analyse (lot B), modifiables par un admin, changements journalisés
  low_response_rate      numeric(5, 2) not null default 30 check (low_response_rate between 0 and 100),
  solid_response_rate    numeric(5, 2) not null default 50 check (solid_response_rate between 0 and 100),
  date_gap_min           int not null default 3 check (date_gap_min >= 0),
  trend_gap_min          numeric(5, 2) not null default 10 check (trend_gap_min between 0 and 100),
  board_volunteers_min   int not null default 5 check (board_volunteers_min >= 0),
  thresholds_validated_at timestamptz,
  thresholds_validated_by uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (closes_at > opens_at),
  check (low_response_rate <= solid_response_rate)
);

-- Une invitation par membre et par sondage. Le token n'est jamais dérivé
-- d'un identifiant : 32 octets aléatoires encodés en base64url (43 caractères).
create table public.survey_invitations (
  id               uuid primary key default gen_random_uuid(),
  survey_id        uuid not null references public.surveys (id) on delete cascade,
  member_id        text not null references public.members (id) on delete cascade,
  first_name       text not null check (char_length(first_name) between 1 and 80),
  token            text not null unique check (token ~ '^[A-Za-z0-9_-]{43,}$'),
  revoked_at       timestamptz,
  sent_at          timestamptz,
  last_reminded_at timestamptz,
  reminder_count   int not null default 0,
  created_at       timestamptz not null default now(),
  unique (survey_id, member_id)
);

-- Une réponse par invitation (UNIQUE) : l'upsert garantit l'absence de doublon,
-- même avec deux envois simultanés.
create table public.survey_responses (
  id            uuid primary key default gen_random_uuid(),
  invitation_id uuid not null unique references public.survey_invitations (id) on delete cascade,
  q1_date       text not null check (q1_date in ('feb_27', 'mar_06', 'both', 'none')),
  q2_future     text not null check (q2_future in ('relaunch', 'lighter', 'pause', 'stop', 'unsure')),
  q3_contrib    text[] not null check (
                  cardinality(q3_contrib) between 1 and 5
                  and q3_contrib <@ array['dues', 'help', 'board', 'attend', 'nothing_now']
                  and (not ('nothing_now' = any (q3_contrib)) or cardinality(q3_contrib) = 1)
                ),
  contact_ok    boolean not null default false
                  check (not contact_ok or q3_contrib && array['help', 'board']),
  q4_topic      text check (char_length(q4_topic) <= 500),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Journal des actions sensibles sur les liens (jamais le token lui-même).
create table public.survey_audit_log (
  id            bigint generated always as identity primary key,
  survey_id     uuid not null references public.surveys (id) on delete cascade,
  invitation_id uuid references public.survey_invitations (id) on delete set null,
  member_id     text,
  action        text not null check (action in (
                  'generate', 'copy_link', 'copy_whatsapp', 'revoke', 'regenerate',
                  'send_test', 'send_invite', 'send_reminder')),
  detail        text,
  actor_id      uuid,
  actor_email   text,
  created_at    timestamptz not null default now()
);

-- Journal des modifications de seuils et d'effectifs (signalé dans le rapport).
create table public.survey_settings_log (
  id                   bigint generated always as identity primary key,
  survey_id            uuid not null references public.surveys (id) on delete cascade,
  field                text not null,
  old_value            text,
  new_value            text,
  after_first_response boolean not null,
  actor_id             uuid,
  actor_email          text,
  changed_at           timestamptz not null default now()
);

-- Lot B : relecture humaine des réponses libres (Q4). Aucune interprétation auto.
create table public.survey_topic_reviews (
  response_id        uuid primary key references public.survey_responses (id) on delete cascade,
  theme              text check (char_length(theme) <= 80),
  redacted_text      text check (char_length(redacted_text) <= 500),
  quote_approved     boolean not null default false,
  reviewed_source_at timestamptz,  -- updated_at de la réponse au moment de la relecture
  reviewed_by        uuid,
  reviewed_at        timestamptz
);

-- Lot B : versions figées du rapport. Une version validée ne change plus.
create table public.survey_reports (
  id            uuid primary key default gen_random_uuid(),
  survey_id     uuid not null references public.surveys (id) on delete cascade,
  version       int not null check (version >= 1),
  kind          text not null check (kind in ('preview', 'final')),
  status        text not null default 'draft' check (status in ('draft', 'validated')),
  snapshot      jsonb not null,
  board_comment text check (char_length(board_comment) <= 4000),
  generated_at  timestamptz not null default now(),
  generated_by  uuid,
  validated_at  timestamptz,
  validated_by  uuid,
  unique (survey_id, version)
);

create index survey_invitations_survey_idx on public.survey_invitations (survey_id);
create index survey_audit_log_survey_idx on public.survey_audit_log (survey_id, created_at desc);
create index survey_settings_log_survey_idx on public.survey_settings_log (survey_id, changed_at desc);
create index survey_reports_survey_idx on public.survey_reports (survey_id);

-- Un rapport validé est figé : ni modification ni suppression.
create function public.survey_reports_freeze()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'validated' then
    raise exception 'report_frozen';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger survey_reports_freeze
  before update or delete on public.survey_reports
  for each row execute function public.survey_reports_freeze();

-- ── 3. Verrouillage : RLS sans politique + révocation des droits ────────────
alter table public.surveys              enable row level security;
alter table public.survey_invitations   enable row level security;
alter table public.survey_responses     enable row level security;
alter table public.survey_audit_log     enable row level security;
alter table public.survey_settings_log  enable row level security;
alter table public.survey_topic_reviews enable row level security;
alter table public.survey_reports       enable row level security;

revoke all on public.surveys, public.survey_invitations, public.survey_responses,
              public.survey_audit_log, public.survey_settings_log,
              public.survey_topic_reviews, public.survey_reports
  from public, anon, authenticated;

-- ── 4. Fonctions internes (non appelables depuis l'API) ─────────────────────

-- Token aléatoire : 32 octets → base64url sans remplissage (43 caractères).
create function public.survey_new_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
$$;

-- Prénom affiché : premier mot du champ nom (« Prénom NOM »), modifiable ensuite.
create function public.survey_first_name(p_nom text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(coalesce(nullif(split_part(btrim(p_nom), ' ', 1), ''), 'membre'), 80);
$$;

-- Trace d'une action admin (acteur lu dans le JWT).
create function public.survey_log_action(
  p_survey_id uuid, p_invitation_id uuid, p_member_id text, p_action text, p_detail text default null
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.survey_audit_log (survey_id, invitation_id, member_id, action, detail, actor_id, actor_email)
  values (p_survey_id, p_invitation_id, p_member_id, p_action, p_detail,
          auth.uid(), auth.jwt() ->> 'email');
$$;

-- Contrôles de rôle : lèvent une erreur uniforme.
create function public.survey_require_staff()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.is_staff() then
    raise exception 'forbidden';
  end if;
end;
$$;

create function public.survey_require_admin()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'forbidden';
  end if;
end;
$$;

-- ── 5. RPC publiques (anon) ─────────────────────────────────────────────────

-- Lecture par token : prénom, état, dates, réponse existante. N'ÉCRIT RIEN
-- (les aperçus WhatsApp chargent la page sans qu'aucune trace soit créée).
create function public.get_survey(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv     record;
  v_answers jsonb;
begin
  select i.id, i.first_name, s.title, s.opens_at, s.closes_at, s.status
    into v_inv
    from public.survey_invitations i
    join public.surveys s on s.id = i.survey_id
   where i.token = p_token
     and i.revoked_at is null;

  if not found then
    raise exception 'invalid_link';  -- même message pour inconnu ou révoqué
  end if;

  select jsonb_build_object(
           'q1', r.q1_date,
           'q2', r.q2_future,
           'q3', to_jsonb(r.q3_contrib),
           'contact_ok', r.contact_ok,
           'q4', r.q4_topic)
    into v_answers
    from public.survey_responses r
   where r.invitation_id = v_inv.id;

  return jsonb_build_object(
    'first_name', v_inv.first_name,
    'title',      v_inv.title,
    'opens_at',   v_inv.opens_at,
    'closes_at',  v_inv.closes_at,
    'state', case
               when v_inv.status <> 'active' or now() > v_inv.closes_at then 'closed'
               when now() < v_inv.opens_at then 'not_open'
               else 'open'
             end,
    'answers', v_answers
  );
end;
$$;

-- Envoi : vérifie token, révocation, dates et chaque valeur, puis upsert atomique.
create function public.submit_survey(p_token text, p_answers jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv_id  uuid;
  v_status  text;
  v_opens   timestamptz;
  v_closes  timestamptz;
  v_q1      text;
  v_q2      text;
  v_q3      text[];
  v_contact boolean;
  v_q4      text;
begin
  select i.id, s.status, s.opens_at, s.closes_at
    into v_inv_id, v_status, v_opens, v_closes
    from public.survey_invitations i
    join public.surveys s on s.id = i.survey_id
   where i.token = p_token
     and i.revoked_at is null;

  if not found then
    raise exception 'invalid_link';
  end if;
  if v_status <> 'active' or now() < v_opens or now() > v_closes then
    raise exception 'survey_closed';
  end if;

  -- Types attendus
  if p_answers is null
     or jsonb_typeof(p_answers) <> 'object'
     or jsonb_typeof(p_answers -> 'q1') is distinct from 'string'
     or jsonb_typeof(p_answers -> 'q2') is distinct from 'string'
     or jsonb_typeof(p_answers -> 'q3') is distinct from 'array'
     or coalesce(jsonb_typeof(p_answers -> 'contact_ok'), 'null') not in ('boolean', 'null')
     or coalesce(jsonb_typeof(p_answers -> 'q4'), 'null') not in ('string', 'null')
     or exists (select 1 from jsonb_array_elements(p_answers -> 'q3') e
                 where jsonb_typeof(e) <> 'string') then
    raise exception 'invalid_answer';
  end if;

  v_q1      := p_answers ->> 'q1';
  v_q2      := p_answers ->> 'q2';
  v_contact := coalesce((p_answers ->> 'contact_ok')::boolean, false);
  v_q4      := nullif(btrim(p_answers ->> 'q4'), '');
  select coalesce(array_agg(distinct x order by x), '{}')
    into v_q3
    from jsonb_array_elements_text(p_answers -> 'q3') as t (x);

  -- Valeurs autorisées (doublées par les contraintes CHECK de la table)
  if v_q1 not in ('feb_27', 'mar_06', 'both', 'none')
     or v_q2 not in ('relaunch', 'lighter', 'pause', 'stop', 'unsure')
     or cardinality(v_q3) = 0
     or not (v_q3 <@ array['dues', 'help', 'board', 'attend', 'nothing_now'])
     or ('nothing_now' = any (v_q3) and cardinality(v_q3) > 1)
     or (v_contact and not (v_q3 && array['help', 'board']))
     or char_length(coalesce(v_q4, '')) > 500 then
    raise exception 'invalid_answer';
  end if;

  insert into public.survey_responses (invitation_id, q1_date, q2_future, q3_contrib, contact_ok, q4_topic)
  values (v_inv_id, v_q1, v_q2, v_q3, v_contact, v_q4)
  on conflict (invitation_id) do update
     set q1_date    = excluded.q1_date,
         q2_future  = excluded.q2_future,
         q3_contrib = excluded.q3_contrib,
         contact_ok = excluded.contact_ok,
         q4_topic   = excluded.q4_topic,
         updated_at = now();

  return jsonb_build_object('ok', true);
end;
$$;

-- ── 6. RPC « staff » (admin + bureau) : jamais de token ─────────────────────

-- Liste des sondages avec compteurs.
create function public.survey_admin_surveys()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.survey_require_staff();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', s.id, 'slug', s.slug, 'title', s.title,
             'opens_at', s.opens_at, 'closes_at', s.closes_at,
             'status', s.status, 'is_test', s.is_test,
             'dues_year', s.dues_year,
             'paid_members_count', s.paid_members_count,
             'active_members_count', s.active_members_count,
             'low_response_rate', s.low_response_rate,
             'solid_response_rate', s.solid_response_rate,
             'date_gap_min', s.date_gap_min,
             'trend_gap_min', s.trend_gap_min,
             'board_volunteers_min', s.board_volunteers_min,
             'thresholds_validated_at', s.thresholds_validated_at,
             'invited', (select count(*) from public.survey_invitations i where i.survey_id = s.id),
             'responded', (select count(*) from public.survey_responses r
                             join public.survey_invitations i on i.id = r.invitation_id
                            where i.survey_id = s.id))
           order by s.is_test, s.opens_at desc)
      from public.surveys s), '[]'::jsonb);
end;
$$;

-- Suivi par membre + disponibilités (Q1) avec les noms. Ni Q2, ni Q3, ni Q4.
create function public.survey_admin_overview(p_survey_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.survey_require_staff();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'invitation_id', i.id,
             'member_id', i.member_id,
             'nom', m.nom,
             'first_name', i.first_name,
             'has_email', coalesce(btrim(m.email), '') <> '',
             'has_phone', coalesce(btrim(m.telephone), '') <> '',
             'sent_at', i.sent_at,
             'last_reminded_at', i.last_reminded_at,
             'reminder_count', i.reminder_count,
             'revoked', i.revoked_at is not null,
             'responded', r.id is not null,
             'q1', r.q1_date)
           order by m.nom)
      from public.survey_invitations i
      join public.members m on m.id = i.member_id
      left join public.survey_responses r on r.invitation_id = i.id
     where i.survey_id = p_survey_id), '[]'::jsonb);
end;
$$;

-- « À recontacter » : nom + contribution (Q3), seulement si contact_ok.
create function public.survey_admin_contacts(p_survey_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.survey_require_staff();
  return coalesce((
    select jsonb_agg(jsonb_build_object('nom', m.nom, 'q3', to_jsonb(r.q3_contrib)) order by m.nom)
      from public.survey_responses r
      join public.survey_invitations i on i.id = r.invitation_id
      join public.members m on m.id = i.member_id
     where i.survey_id = p_survey_id
       and r.contact_ok), '[]'::jsonb);
end;
$$;

-- Avis sans noms : totaux Q2 et Q3, liste Q4 mélangée. Masqué sous 5 réponses.
-- Q2 et Q3 en totaux (et non par ligne) : impossible de relier une Q2 à une
-- personne de la liste « À recontacter ».
create function public.survey_admin_opinions(p_survey_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  perform public.survey_require_staff();

  select count(*) into v_count
    from public.survey_responses r
    join public.survey_invitations i on i.id = r.invitation_id
   where i.survey_id = p_survey_id;

  if v_count < 5 then
    return jsonb_build_object('hidden', true, 'responded', v_count, 'min', 5);
  end if;

  return jsonb_build_object(
    'hidden', false,
    'responded', v_count,
    'q2', (select jsonb_object_agg(o.v, (
              select count(*) from public.survey_responses r
                join public.survey_invitations i on i.id = r.invitation_id
               where i.survey_id = p_survey_id and r.q2_future = o.v))
             from unnest(array['relaunch', 'lighter', 'pause', 'stop', 'unsure']) as o (v)),
    'q3', (select jsonb_object_agg(o.v, (
              select count(*) from public.survey_responses r
                join public.survey_invitations i on i.id = r.invitation_id
               where i.survey_id = p_survey_id and o.v = any (r.q3_contrib)))
             from unnest(array['dues', 'help', 'board', 'attend', 'nothing_now']) as o (v)),
    'q4', coalesce((select jsonb_agg(t.q4_topic order by random())
                      from (select r.q4_topic
                              from public.survey_responses r
                              join public.survey_invitations i on i.id = r.invitation_id
                             where i.survey_id = p_survey_id and r.q4_topic is not null) t), '[]'::jsonb)
  );
end;
$$;

-- Export CSV des avis : trois colonnes mélangées INDÉPENDAMMENT côté serveur.
-- Une ligne du CSV ne correspond pas à une personne.
create function public.survey_admin_opinions_export(p_survey_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  perform public.survey_require_staff();

  select count(*) into v_count
    from public.survey_responses r
    join public.survey_invitations i on i.id = r.invitation_id
   where i.survey_id = p_survey_id;

  if v_count < 5 then
    return jsonb_build_object('hidden', true, 'responded', v_count, 'min', 5);
  end if;

  return jsonb_build_object(
    'hidden', false,
    'responded', v_count,
    'q2', (select jsonb_agg(t.v order by random()) from (
             select r.q2_future as v from public.survey_responses r
               join public.survey_invitations i on i.id = r.invitation_id
              where i.survey_id = p_survey_id) t),
    'q3', (select jsonb_agg(t.v order by random()) from (
             select to_jsonb(r.q3_contrib) as v from public.survey_responses r
               join public.survey_invitations i on i.id = r.invitation_id
              where i.survey_id = p_survey_id) t),
    'q4', coalesce((select jsonb_agg(t.v order by random()) from (
             select r.q4_topic as v from public.survey_responses r
               join public.survey_invitations i on i.id = r.invitation_id
              where i.survey_id = p_survey_id and r.q4_topic is not null) t), '[]'::jsonb)
  );
end;
$$;

-- ── 7. RPC « admin » uniquement ─────────────────────────────────────────────

-- Aperçu de la liste à inviter (aucune écriture) : sert à la vérification
-- avant création (doublons, fiches de test, contacts manquants).
create function public.survey_admin_preview_members(p_survey_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_is_test boolean;
begin
  perform public.survey_require_admin();
  select is_test into v_is_test from public.surveys where id = p_survey_id;
  if not found then
    raise exception 'not_found';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'member_id', m.id,
             'nom', m.nom,
             'first_name', public.survey_first_name(m.nom),
             'status', m.status,
             'has_email', coalesce(btrim(m.email), '') <> '',
             'has_phone', coalesce(btrim(m.telephone), '') <> '',
             'already_invited', exists (select 1 from public.survey_invitations i
                                         where i.survey_id = p_survey_id and i.member_id = m.id))
           order by m.nom)
      from public.members m
     where (v_is_test and m.id like 'test-age-%')
        or (not v_is_test and m.id not like 'test-age-%')), '[]'::jsonb);
end;
$$;

-- Création des invitations, idempotente : un double clic ne crée aucun doublon
-- (ON CONFLICT DO NOTHING sur la contrainte UNIQUE (survey_id, member_id)).
-- Les fiches de test (id « test-age-… ») ne vont qu'au sondage de test.
create function public.survey_admin_generate_invitations(
  p_survey_id uuid, p_exclude_member_ids text[] default '{}'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_is_test boolean;
  v_created int;
  v_total   int;
begin
  perform public.survey_require_admin();
  select is_test into v_is_test from public.surveys where id = p_survey_id;
  if not found then
    raise exception 'not_found';
  end if;

  insert into public.survey_invitations (survey_id, member_id, first_name, token)
  select p_survey_id, m.id, public.survey_first_name(m.nom), public.survey_new_token()
    from public.members m
   where m.id <> all (coalesce(p_exclude_member_ids, '{}'))
     and ((v_is_test and m.id like 'test-age-%')
          or (not v_is_test and m.id not like 'test-age-%'))
  on conflict (survey_id, member_id) do nothing;
  get diagnostics v_created = row_count;

  select count(*) into v_total from public.survey_invitations where survey_id = p_survey_id;

  perform public.survey_log_action(p_survey_id, null, null, 'generate',
            format('%s créée(s), %s au total', v_created, v_total));

  return jsonb_build_object('created', v_created, 'total', v_total);
end;
$$;

-- Obtention d'un lien personnel (copie du lien ou du message WhatsApp).
-- Seul endroit, avec l'Edge Function d'envoi, où un token quitte la base.
create function public.survey_admin_get_link(p_invitation_id uuid, p_purpose text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv record;
begin
  perform public.survey_require_admin();
  if p_purpose not in ('copy_link', 'copy_whatsapp') then
    raise exception 'invalid_purpose';
  end if;

  select id, survey_id, member_id, first_name, token, revoked_at
    into v_inv
    from public.survey_invitations
   where id = p_invitation_id;
  if not found then
    raise exception 'not_found';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'revoked';
  end if;

  perform public.survey_log_action(v_inv.survey_id, v_inv.id, v_inv.member_id, p_purpose);

  return jsonb_build_object('token', v_inv.token, 'first_name', v_inv.first_name);
end;
$$;

-- Révocation : l'ancien lien cesse de fonctionner, la réponse est conservée.
create function public.survey_admin_revoke(p_invitation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv record;
begin
  perform public.survey_require_admin();
  update public.survey_invitations
     set revoked_at = now()
   where id = p_invitation_id and revoked_at is null
  returning id, survey_id, member_id into v_inv;
  if not found then
    raise exception 'not_found';
  end if;
  perform public.survey_log_action(v_inv.survey_id, v_inv.id, v_inv.member_id, 'revoke');
  return jsonb_build_object('ok', true);
end;
$$;

-- Régénération : nouveau token sur la MÊME invitation, donc la réponse est
-- conservée ; l'ancien lien cesse de fonctionner.
create function public.survey_admin_regenerate(p_invitation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv record;
begin
  perform public.survey_require_admin();
  update public.survey_invitations
     set token = public.survey_new_token(),
         revoked_at = null
   where id = p_invitation_id
  returning id, survey_id, member_id into v_inv;
  if not found then
    raise exception 'not_found';
  end if;
  perform public.survey_log_action(v_inv.survey_id, v_inv.id, v_inv.member_id, 'regenerate');
  return jsonb_build_object('ok', true);
end;
$$;

-- Correction du prénom affiché (ex. prénom composé).
create function public.survey_admin_set_first_name(p_invitation_id uuid, p_first_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.survey_require_admin();
  if char_length(btrim(coalesce(p_first_name, ''))) not between 1 and 80 then
    raise exception 'invalid_first_name';
  end if;
  update public.survey_invitations set first_name = btrim(p_first_name) where id = p_invitation_id;
  if not found then
    raise exception 'not_found';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- Seuils et effectifs. Chaque champ modifié est journalisé ; le drapeau
-- after_first_response permet au rapport de signaler un changement tardif.
create function public.survey_admin_update_settings(p_survey_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_allowed  text[] := array['dues_year', 'paid_members_count', 'active_members_count',
                             'low_response_rate', 'solid_response_rate', 'date_gap_min',
                             'trend_gap_min', 'board_volunteers_min'];
  v_old      jsonb;
  v_key      text;
  v_has_resp boolean;
begin
  perform public.survey_require_admin();
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_settings';
  end if;
  if exists (select 1 from jsonb_object_keys(p_settings) k where k <> all (v_allowed)) then
    raise exception 'invalid_settings';
  end if;
  if exists (select 1 from jsonb_each(p_settings) e where jsonb_typeof(e.value) not in ('number', 'null')) then
    raise exception 'invalid_settings';
  end if;

  select to_jsonb(s) into v_old from public.surveys s where s.id = p_survey_id;
  if v_old is null then
    raise exception 'not_found';
  end if;

  select exists (select 1 from public.survey_responses r
                   join public.survey_invitations i on i.id = r.invitation_id
                  where i.survey_id = p_survey_id)
    into v_has_resp;

  update public.surveys set
    dues_year            = case when p_settings ? 'dues_year'            then (p_settings ->> 'dues_year')::int               else dues_year end,
    paid_members_count   = case when p_settings ? 'paid_members_count'   then (p_settings ->> 'paid_members_count')::int      else paid_members_count end,
    active_members_count = case when p_settings ? 'active_members_count' then (p_settings ->> 'active_members_count')::int    else active_members_count end,
    low_response_rate    = case when p_settings ? 'low_response_rate'    then (p_settings ->> 'low_response_rate')::numeric   else low_response_rate end,
    solid_response_rate  = case when p_settings ? 'solid_response_rate'  then (p_settings ->> 'solid_response_rate')::numeric else solid_response_rate end,
    date_gap_min         = case when p_settings ? 'date_gap_min'         then (p_settings ->> 'date_gap_min')::int            else date_gap_min end,
    trend_gap_min        = case when p_settings ? 'trend_gap_min'        then (p_settings ->> 'trend_gap_min')::numeric       else trend_gap_min end,
    board_volunteers_min = case when p_settings ? 'board_volunteers_min' then (p_settings ->> 'board_volunteers_min')::int    else board_volunteers_min end,
    updated_at           = now()
  where id = p_survey_id;

  for v_key in select jsonb_object_keys(p_settings) loop
    if (v_old ->> v_key)::numeric is distinct from (p_settings ->> v_key)::numeric then
      insert into public.survey_settings_log
        (survey_id, field, old_value, new_value, after_first_response, actor_id, actor_email)
      values (p_survey_id, v_key, v_old ->> v_key, p_settings ->> v_key, v_has_resp,
              auth.uid(), auth.jwt() ->> 'email');
    end if;
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;

-- Journal des actions sur les liens (200 dernières).
create function public.survey_admin_audit(p_survey_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.survey_require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'created_at', t.created_at, 'action', t.action, 'detail', t.detail,
             'actor_email', t.actor_email, 'nom', t.nom)
           order by t.created_at desc)
      from (select a.created_at, a.action, a.detail, a.actor_email, m.nom
              from public.survey_audit_log a
              left join public.members m on m.id = a.member_id
             where a.survey_id = p_survey_id
             order by a.created_at desc
             limit 200) t), '[]'::jsonb);
end;
$$;

-- ── 8. Droits d'exécution ───────────────────────────────────────────────────
-- Tout est d'abord retiré à tout le monde, puis rendu au strict nécessaire.
revoke all on function
  public.is_admin(),
  public.survey_reports_freeze(),
  public.survey_new_token(),
  public.survey_first_name(text),
  public.survey_log_action(uuid, uuid, text, text, text),
  public.survey_require_staff(),
  public.survey_require_admin(),
  public.get_survey(text),
  public.submit_survey(text, jsonb),
  public.survey_admin_surveys(),
  public.survey_admin_overview(uuid),
  public.survey_admin_contacts(uuid),
  public.survey_admin_opinions(uuid),
  public.survey_admin_opinions_export(uuid),
  public.survey_admin_preview_members(uuid),
  public.survey_admin_generate_invitations(uuid, text[]),
  public.survey_admin_get_link(uuid, text),
  public.survey_admin_revoke(uuid),
  public.survey_admin_regenerate(uuid),
  public.survey_admin_set_first_name(uuid, text),
  public.survey_admin_update_settings(uuid, jsonb),
  public.survey_admin_audit(uuid)
from public, anon, authenticated;

-- Public (lien personnel)
grant execute on function public.get_survey(text), public.submit_survey(text, jsonb)
  to anon, authenticated;

-- Dashboard (le contrôle staff/admin est fait DANS chaque fonction)
grant execute on function
  public.is_admin(),
  public.survey_admin_surveys(),
  public.survey_admin_overview(uuid),
  public.survey_admin_contacts(uuid),
  public.survey_admin_opinions(uuid),
  public.survey_admin_opinions_export(uuid),
  public.survey_admin_preview_members(uuid),
  public.survey_admin_generate_invitations(uuid, text[]),
  public.survey_admin_get_link(uuid, text),
  public.survey_admin_revoke(uuid),
  public.survey_admin_regenerate(uuid),
  public.survey_admin_set_first_name(uuid, text),
  public.survey_admin_update_settings(uuid, jsonb),
  public.survey_admin_audit(uuid)
to authenticated;

-- ── 9. Le sondage réel ──────────────────────────────────────────────────────
-- Heure de Lomé = UTC+0. Ouverture le 2 janvier 2027 à 00h00,
-- clôture le 17 janvier 2027 à 23h59 (59 s incluses).
insert into public.surveys (slug, title, opens_at, closes_at, status, is_test)
values ('age-2027', 'AGE 2027 : ta date, ton avis',
        '2027-01-02 00:00:00+00', '2027-01-17 23:59:59+00', 'active', false);

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter manuellement en cas de retour en arrière)
-- Supprime UNIQUEMENT ce que cette migration a créé. ⚠️ Efface aussi les
-- invitations et réponses du sondage : exporter les CSV avant si besoin.
-- ────────────────────────────────────────────────────────────────────────────
-- begin;
-- drop function if exists
--   public.get_survey(text), public.submit_survey(text, jsonb),
--   public.survey_admin_surveys(), public.survey_admin_overview(uuid),
--   public.survey_admin_contacts(uuid), public.survey_admin_opinions(uuid),
--   public.survey_admin_opinions_export(uuid), public.survey_admin_preview_members(uuid),
--   public.survey_admin_generate_invitations(uuid, text[]),
--   public.survey_admin_get_link(uuid, text), public.survey_admin_revoke(uuid),
--   public.survey_admin_regenerate(uuid), public.survey_admin_set_first_name(uuid, text),
--   public.survey_admin_update_settings(uuid, jsonb), public.survey_admin_audit(uuid),
--   public.survey_log_action(uuid, uuid, text, text, text),
--   public.survey_require_staff(), public.survey_require_admin(),
--   public.survey_new_token(), public.survey_first_name(text);
-- drop table if exists
--   public.survey_reports, public.survey_topic_reviews, public.survey_settings_log,
--   public.survey_audit_log, public.survey_responses, public.survey_invitations,
--   public.surveys cascade;
-- drop function if exists public.survey_reports_freeze();
-- drop function if exists public.is_admin();
-- commit;
-- ════════════════════════════════════════════════════════════════════════════
