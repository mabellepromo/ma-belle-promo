-- ════════════════════════════════════════════════════════════════════════════
-- Procurations en ligne pour les assemblées de MBP
-- Migration d'AJOUT uniquement : aucune table, donnée ou politique existante
-- n'est modifiée (assemblees, assemblee_presences, members et le sondage
-- restent intacts). Retour en arrière : bloc ROLLBACK en fin de fichier.
--
-- Principes :
--   • RLS activée partout, AUCUNE politique : personne ne lit ni n'écrit
--     directement. Tout passe par des fonctions SECURITY DEFINER.
--   • anon n'a que 4 fonctions : get_proxy_form, submit_proxy, cancel_proxy,
--     decline_proxy (par token). Elles ne renvoient que des noms.
--   • Le plafond (3) et le délai (24 h) sont garantis par la base : une seule
--     fonction (proxy_core_set) crée ou change une procuration, sous verrou.
--   • Rien n'est effacé dans proxies : une procuration change de statut,
--     l'historique reste (trigger de garde).
--   • Le rôle bureau ne reçoit jamais de token ; le journal ne le contient jamais.
--   • Les règles métier renvoient { ok:false, code } (pas d'exception) pour
--     que l'écran puisse afficher HOLDER_FULL + la liste des disponibles.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Tables ───────────────────────────────────────────────────────────────

-- Paramètres de procuration d'une assemblée (table annexe : assemblees
-- n'est pas modifiée). La date limite = starts_at − proxy_deadline_hours,
-- en heure de Lomé (UTC+0).
create table public.assembly_proxy_settings (
  assembly_id                 uuid primary key references public.assemblees (id) on delete restrict,
  starts_at                   timestamptz not null,
  proxy_opens_at              timestamptz not null,
  proxy_max_per_holder        int not null default 3 check (proxy_max_per_holder between 1 and 10),
  proxy_deadline_hours        int not null default 24 check (proxy_deadline_hours between 0 and 720),
  is_test                     boolean not null default false,
  -- Code inséré dans la référence : MBP-<code>-XXXXXX (ex. MBP-AGE27-7K3Q9F)
  reference_code              text not null default 'AG' check (reference_code ~ '^[A-Z0-9]{2,10}$'),
  -- Liste des membres à jour validée par un admin (qui, quand)
  eligibility_validated_at    timestamptz,
  eligibility_validated_by    uuid,
  eligibility_validated_email text,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  check (proxy_opens_at < starts_at)
);

-- Liste figée des membres à jour pour une assemblée (une ligne par membre).
-- L'id de la ligne sert de « clé » opaque côté page publique : le navigateur
-- ne voit jamais l'identifiant interne d'un membre.
create table public.assembly_eligibility (
  id          uuid primary key default gen_random_uuid(),
  assembly_id uuid not null references public.assembly_proxy_settings (assembly_id) on delete restrict,
  member_id   text not null references public.members (id) on delete cascade,
  eligible    boolean not null,
  note        text check (char_length(note) <= 300),
  updated_at  timestamptz not null default now(),
  unique (assembly_id, member_id)
);

-- Lien personnel : 32 octets aléatoires en base64url, propre aux procurations.
create table public.proxy_invitations (
  id           uuid primary key default gen_random_uuid(),
  assembly_id  uuid not null references public.assembly_proxy_settings (assembly_id) on delete restrict,
  member_id    text not null references public.members (id) on delete cascade,
  first_name   text not null check (char_length(first_name) between 1 and 80),
  token        text not null unique check (token ~ '^[A-Za-z0-9_-]{43,64}$'),
  revoked_at   timestamptz,
  sent_at      timestamptz,             -- premier envoi
  last_sent_at timestamptz,             -- dernier envoi
  sent_channel text check (sent_channel in ('email', 'whatsapp')),
  send_count   int not null default 0,
  created_at   timestamptz not null default now(),
  unique (assembly_id, member_id)
);

-- Registre des procurations. Les noms sont copiés au moment de la signature
-- (pas de clé étrangère vers members) : l'historique survit à toute
-- modification ou suppression d'une fiche membre, et la suppression d'un
-- membre au dashboard n'est jamais bloquée.
create table public.proxies (
  id               uuid primary key default gen_random_uuid(),
  assembly_id      uuid not null references public.assembly_proxy_settings (assembly_id) on delete restrict,
  reference        text not null unique check (reference ~ '^MBP-[A-Z0-9]{2,10}-[A-Z0-9]{6}$'),
  grantor_id       text not null,
  grantor_name     text not null,
  holder_id        text not null,
  holder_name      text not null,
  status           text not null default 'active'
                     check (status in ('active', 'cancelled', 'declined', 'replaced')),
  source           text not null check (source in ('online', 'paper')),
  signed_name      text not null check (char_length(signed_name) between 3 and 120),
  signed_text      text not null check (char_length(signed_text) <= 2000),
  signed_at        timestamptz not null,           -- papier : date de réception
  entered_at       timestamptz not null default now(),
  entered_by_email text,                           -- papier : admin qui a saisi
  replaces_id      uuid references public.proxies (id),
  ended_at         timestamptz,
  ended_by         text check (ended_by in ('grantor', 'holder', 'admin')),
  end_reason       text check (char_length(end_reason) <= 300),
  check (grantor_id <> holder_id),
  check ((status = 'active') = (ended_at is null))
);

-- Une seule procuration active par mandant et par assemblée (garantie base).
create unique index proxies_one_active_per_grantor
  on public.proxies (assembly_id, grantor_id) where status = 'active';
create index proxies_active_holder_idx
  on public.proxies (assembly_id, holder_id) where status = 'active';

-- Journal : qui, quoi, quand. Jamais le token.
create table public.proxy_audit_log (
  id          bigint generated always as identity primary key,
  assembly_id uuid not null references public.assembly_proxy_settings (assembly_id) on delete cascade,
  action      text not null check (action in (
                'settings_create', 'settings_update',
                'eligibility_init', 'eligibility_validate', 'eligibility_set',
                'invite_generate', 'link_copy', 'link_whatsapp', 'link_email',
                'link_mark_sent', 'link_revoke', 'link_regenerate', 'link_request',
                'proxy_create', 'proxy_replace', 'proxy_cancel', 'proxy_decline',
                'proxy_paper', 'proxy_admin_cancel',
                'attendance_set', 'send_test')),
  member_id   text,
  proxy_id    uuid,
  detail      jsonb,
  actor_kind  text not null check (actor_kind in ('member', 'admin', 'bureau', 'system')),
  actor_id    uuid,
  actor_email text,
  created_at  timestamptz not null default now()
);

-- Pointage du jour J : présent sur place, présent en ligne (= présence,
-- décision du Bureau) ou absent. Distinct de assemblee_presences.
create table public.assembly_attendance (
  assembly_id      uuid not null references public.assembly_proxy_settings (assembly_id) on delete cascade,
  member_id        text not null references public.members (id) on delete cascade,
  status           text not null check (status in ('onsite', 'online', 'absent')),
  updated_at       timestamptz not null default now(),
  updated_by_email text,
  primary key (assembly_id, member_id)
);

-- Limitation des demandes « Recevoir mon lien » : empreinte SHA-256 de
-- l'adresse, jamais l'adresse en clair. Lignes purgées après 24 h.
create table public.proxy_link_requests (
  id         bigint generated always as identity primary key,
  email_hash text not null,
  created_at timestamptz not null default now()
);

-- File d'attente des e-mails de confirmation / information. Écrite dans la
-- même transaction que l'action : si l'action échoue, aucun e-mail ne part.
create table public.proxy_notifications (
  id                  bigint generated always as identity primary key,
  assembly_id         uuid not null references public.assembly_proxy_settings (assembly_id) on delete cascade,
  proxy_id            uuid not null references public.proxies (id) on delete cascade,
  kind                text not null check (kind in (
                        'grantor_created', 'grantor_replaced', 'grantor_cancelled',
                        'grantor_declined', 'holder_received', 'holder_withdrawn',
                        'holder_declined')),
  recipient_member_id text not null,
  status              text not null default 'pending'
                        check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts            int not null default 0,
  claimed_at          timestamptz,
  error               text,
  created_at          timestamptz not null default now(),
  sent_at             timestamptz
);

create index assembly_eligibility_assembly_idx on public.assembly_eligibility (assembly_id);
create index proxy_invitations_assembly_idx on public.proxy_invitations (assembly_id);
create index proxies_assembly_idx on public.proxies (assembly_id);
create index proxy_audit_log_assembly_idx on public.proxy_audit_log (assembly_id, created_at desc);
create index proxy_link_requests_hash_idx on public.proxy_link_requests (email_hash, created_at);
create index proxy_link_requests_created_idx on public.proxy_link_requests (created_at);
create index proxy_notifications_pending_idx on public.proxy_notifications (status, id);

-- Garde du registre : pas de suppression (sauf assemblée de test), et une
-- procuration ne change qu'une fois, de « active » vers un statut final,
-- sans toucher à son contenu.
create function public.proxies_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.assembly_proxy_settings s
                where s.assembly_id = old.assembly_id and s.is_test) then
      return old;
    end if;
    raise exception 'proxies_append_only';
  end if;

  if old.status <> 'active' or new.status = 'active' then
    raise exception 'proxies_append_only';
  end if;

  if (new.id, new.assembly_id, new.reference, new.grantor_id, new.grantor_name,
      new.holder_id, new.holder_name, new.source, new.signed_name, new.signed_text,
      new.signed_at, new.entered_at, new.entered_by_email, new.replaces_id)
     is distinct from
     (old.id, old.assembly_id, old.reference, old.grantor_id, old.grantor_name,
      old.holder_id, old.holder_name, old.source, old.signed_name, old.signed_text,
      old.signed_at, old.entered_at, old.entered_by_email, old.replaces_id) then
    raise exception 'proxies_append_only';
  end if;

  return new;
end;
$$;

create trigger proxies_guard
  before update or delete on public.proxies
  for each row execute function public.proxies_guard();

-- ── 2. Verrouillage : RLS sans politique + révocation des droits ────────────
alter table public.assembly_proxy_settings enable row level security;
alter table public.assembly_eligibility    enable row level security;
alter table public.proxy_invitations       enable row level security;
alter table public.proxies                 enable row level security;
alter table public.proxy_audit_log         enable row level security;
alter table public.assembly_attendance     enable row level security;
alter table public.proxy_link_requests     enable row level security;
alter table public.proxy_notifications     enable row level security;

revoke all on public.assembly_proxy_settings, public.assembly_eligibility,
              public.proxy_invitations, public.proxies, public.proxy_audit_log,
              public.assembly_attendance, public.proxy_link_requests,
              public.proxy_notifications
  from public, anon, authenticated;

-- ── 3. Fonctions internes (non appelables depuis l'API) ─────────────────────

-- Token aléatoire : 32 octets → base64url sans remplissage (43 caractères).
-- Propre aux procurations (indépendant du sondage, retour en arrière séparé).
create function public.proxy_new_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
$$;

-- Référence lisible et non déductible : MBP-<code>-XXXXXX, alphabet sans
-- caractères ambigus (ni 0/O ni 1/I). 32 symboles → tirage uniforme.
create function public.proxy_new_reference(p_code text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_ref   text;
  i       int;
begin
  loop
    v_bytes := extensions.gen_random_bytes(6);
    v_ref := '';
    for i in 0..5 loop
      v_ref := v_ref || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
    end loop;
    v_ref := 'MBP-' || p_code || '-' || v_ref;
    exit when not exists (select 1 from public.proxies where reference = v_ref);
  end loop;
  return v_ref;
end;
$$;

-- Prénom affiché : premier mot du champ nom (« Prénom NOM »).
create function public.proxy_first_name(p_nom text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(coalesce(nullif(split_part(btrim(p_nom), ' ', 1), ''), 'membre'), 80);
$$;

-- Date en français, heure de Lomé : « 27 février 2027 ».
create function public.proxy_fr_date(p_ts timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select extract(day from p_ts at time zone 'Africa/Lome')::int || ' '
      || (array['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet',
                'août', 'septembre', 'octobre', 'novembre', 'décembre'])
         [extract(month from p_ts at time zone 'Africa/Lome')::int]
      || ' ' || extract(year from p_ts at time zone 'Africa/Lome')::int;
$$;

-- Date limite d'une assemblée.
create function public.proxy_deadline(p_assembly_id uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select s.starts_at - make_interval(hours => s.proxy_deadline_hours)
    from public.assembly_proxy_settings s
   where s.assembly_id = p_assembly_id;
$$;

-- État de la période de procuration : cancelled | not_open | open | closed.
-- Tant que la liste des membres à jour n'est pas validée, rien n'est ouvert.
create function public.proxy_state(p_assembly_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
           when a.statut = 'annulee' then 'cancelled'
           when s.eligibility_validated_at is null or now() < s.proxy_opens_at then 'not_open'
           when now() > s.starts_at - make_interval(hours => s.proxy_deadline_hours) then 'closed'
           else 'open'
         end
    from public.assembly_proxy_settings s
    join public.assemblees a on a.id = s.assembly_id
   where s.assembly_id = p_assembly_id;
$$;

-- Texte signé, composé côté serveur (source de vérité). Texte fourni par le
-- Bureau, mot pour mot.
create function public.proxy_signed_text(
  p_grantor_name text, p_holder_name text, p_type text, p_starts_at timestamptz
)
returns text
language sql
stable
set search_path = ''
as $$
  select 'Je soussigné(e) ' || p_grantor_name
      || ', membre de l''association Ma Belle Promo, donne pouvoir à ' || p_holder_name
      || ' pour me représenter à l''Assemblée Générale '
      || case when p_type = 'extraordinaire' then 'Extraordinaire' else 'Ordinaire' end
      || ' du ' || public.proxy_fr_date(p_starts_at)
      || ', prendre part aux débats et voter en mon nom sur les points inscrits à l''ordre du jour.';
$$;

-- Invitation correspondant à un token (ligne vide si inconnu, mal formé ou révoqué).
create function public.proxy_invitation_by_token(p_token text)
returns public.proxy_invitations
language sql
stable
set search_path = ''
as $$
  select i.*
    from public.proxy_invitations i
   where coalesce(p_token, '') ~ '^[A-Za-z0-9_-]{43,64}$'
     and i.token = p_token
     and i.revoked_at is null;
$$;

-- Liste des membres pour l'écran « Choisir » (ordre alphabétique).
-- status : available (places restantes) | full (Complet) | unavailable
-- (non éligible ou a lui-même donné procuration : jamais de motif).
create function public.proxy_holder_options(p_assembly_id uuid, p_grantor_id text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with cfg as (
    select proxy_max_per_holder as max_n
      from public.assembly_proxy_settings
     where assembly_id = p_assembly_id
  ), held as (
    select holder_id, count(*) as n
      from public.proxies
     where assembly_id = p_assembly_id and status = 'active'
     group by holder_id
  ), gave as (
    select grantor_id
      from public.proxies
     where assembly_id = p_assembly_id and status = 'active'
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'key', e.id,
             'name', m.nom,
             'status', case
                         when not e.eligible or g.grantor_id is not null then 'unavailable'
                         when coalesce(h.n, 0) >= cfg.max_n then 'full'
                         else 'available'
                       end,
             'places', case
                         when not e.eligible or g.grantor_id is not null then null
                         else greatest(cfg.max_n - coalesce(h.n, 0), 0)
                       end)
           order by m.nom), '[]'::jsonb)
    from public.assembly_eligibility e
    join public.members m on m.id = e.member_id
    cross join cfg
    left join held h on h.holder_id = e.member_id
    left join gave g on g.grantor_id = e.member_id
   where e.assembly_id = p_assembly_id
     and e.member_id <> p_grantor_id;
$$;

-- Membres qui ont encore de la place, en ordre ALÉATOIRE (pour ne pas
-- concentrer les voix sur les premiers de la liste).
create function public.proxy_alternatives(p_assembly_id uuid, p_grantor_id text)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select coalesce(jsonb_agg(x order by random()), '[]'::jsonb)
    from jsonb_array_elements(public.proxy_holder_options(p_assembly_id, p_grantor_id)) as x
   where x ->> 'status' = 'available';
$$;

-- Trace d'une action (acteur lu dans le JWT ; jamais de token).
create function public.proxy_log(
  p_assembly_id uuid, p_action text, p_member_id text default null,
  p_proxy_id uuid default null, p_detail jsonb default null, p_actor_kind text default null
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.proxy_audit_log
    (assembly_id, action, member_id, proxy_id, detail, actor_kind, actor_id, actor_email)
  values (p_assembly_id, p_action, p_member_id, p_proxy_id, p_detail,
          coalesce(p_actor_kind,
                   case when public.is_admin() then 'admin'
                        when public.is_staff() then 'bureau'
                        else 'member' end),
          auth.uid(), auth.jwt() ->> 'email');
$$;

-- Mise en file d'un e-mail (même transaction que l'action).
create function public.proxy_enqueue(
  p_assembly_id uuid, p_proxy_id uuid, p_kind text, p_member_id text
)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.proxy_notifications (assembly_id, proxy_id, kind, recipient_member_id)
  values (p_assembly_id, p_proxy_id, p_kind, p_member_id);
$$;

-- Contrôles de rôle : erreur uniforme.
create function public.proxy_require_staff()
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

create function public.proxy_require_admin()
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

-- Verrou transactionnel par assemblée : une seule écriture à la fois.
create function public.proxy_lock(p_assembly_id uuid)
returns void
language sql
volatile
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('proxy:' || p_assembly_id::text, 0));
$$;

-- ── 4. Cœur : création / changement / saisie papier ─────────────────────────
-- Seule porte d'entrée. Sous verrou, revérifie TOUTES les règles puis écrit.
-- Changement : l'ancienne passe à « replaced » et la nouvelle est insérée dans
-- la MÊME transaction ; si une règle échoue, on sort avant toute écriture et
-- l'ancienne reste active.
create function public.proxy_core_set(
  p_assembly_id uuid,
  p_grantor_id  text,
  p_holder_id   text,
  p_source      text,          -- 'online' | 'paper'
  p_signed_name text,
  p_signed_at   timestamptz,   -- papier : date et heure de réception
  p_actor_kind  text           -- 'member' | 'admin'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_set          public.assembly_proxy_settings;
  v_type         text;
  v_statut       text;
  v_deadline     timestamptz;
  v_grantor_name text;
  v_holder_name  text;
  v_existing     public.proxies;
  v_held         int;
  v_new_id       uuid;
  v_ref          text;
  v_signed_at    timestamptz;
  v_signed_name  text := btrim(coalesce(p_signed_name, ''));
begin
  perform public.proxy_lock(p_assembly_id);

  select * into v_set from public.assembly_proxy_settings where assembly_id = p_assembly_id;
  if v_set.assembly_id is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  select type, statut into v_type, v_statut from public.assemblees where id = p_assembly_id;
  v_deadline := v_set.starts_at - make_interval(hours => v_set.proxy_deadline_hours);

  if v_statut = 'annulee' then
    return jsonb_build_object('ok', false, 'code', 'CANCELLED');
  end if;
  if v_set.eligibility_validated_at is null then
    return jsonb_build_object('ok', false, 'code', 'NOT_OPEN');
  end if;

  -- Délai (règle 4) : en ligne, jusqu'à la date limite. Papier : reçu avant
  -- la date limite, saisi au plus tard au début de l'assemblée.
  if p_source = 'online' then
    if now() < v_set.proxy_opens_at then
      return jsonb_build_object('ok', false, 'code', 'NOT_OPEN');
    end if;
    if now() > v_deadline then
      return jsonb_build_object('ok', false, 'code', 'DEADLINE_PASSED');
    end if;
    v_signed_at := now();
  elsif p_source = 'paper' then
    if p_signed_at is null or p_signed_at > now() then
      return jsonb_build_object('ok', false, 'code', 'PAPER_DATE_INVALID');
    end if;
    if p_signed_at > v_deadline or now() >= v_set.starts_at then
      return jsonb_build_object('ok', false, 'code', 'DEADLINE_PASSED');
    end if;
    v_signed_at := p_signed_at;
  else
    return jsonb_build_object('ok', false, 'code', 'INVALID_SOURCE');
  end if;

  if char_length(v_signed_name) < 3 or char_length(v_signed_name) > 120 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_NAME');
  end if;

  -- Règle 5 : jamais à soi-même.
  if p_grantor_id = p_holder_id then
    return jsonb_build_object('ok', false, 'code', 'SELF');
  end if;

  -- Règle 1 : le mandant doit être à jour.
  if not exists (select 1 from public.assembly_eligibility
                  where assembly_id = p_assembly_id and member_id = p_grantor_id and eligible) then
    return jsonb_build_object('ok', false, 'code', 'GRANTOR_NOT_ELIGIBLE');
  end if;

  -- Règle 7 : un membre qui détient des procurations doit d'abord les refuser.
  if exists (select 1 from public.proxies
              where assembly_id = p_assembly_id and holder_id = p_grantor_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'GRANTOR_HOLDS_PROXIES');
  end if;

  -- Règles 6 et 7 : le mandataire doit être à jour et ne pas avoir donné la sienne.
  select m.nom into v_holder_name
    from public.assembly_eligibility e
    join public.members m on m.id = e.member_id
   where e.assembly_id = p_assembly_id and e.member_id = p_holder_id and e.eligible;

  if v_holder_name is null
     or exists (select 1 from public.proxies
                 where assembly_id = p_assembly_id and grantor_id = p_holder_id and status = 'active') then
    return jsonb_build_object('ok', false, 'code', 'HOLDER_UNAVAILABLE',
                              'available', public.proxy_alternatives(p_assembly_id, p_grantor_id));
  end if;

  select * into v_existing
    from public.proxies
   where assembly_id = p_assembly_id and grantor_id = p_grantor_id and status = 'active'
   for update;

  -- Même mandataire qu'avant : rien à changer.
  if v_existing.id is not null and v_existing.holder_id = p_holder_id then
    return jsonb_build_object('ok', true, 'unchanged', true,
                              'proxy', jsonb_build_object('id', v_existing.id,
                                                          'reference', v_existing.reference,
                                                          'holder_name', v_existing.holder_name,
                                                          'signed_at', v_existing.signed_at));
  end if;

  -- Règle 3 : recompte sous verrou. Deux demandes simultanées sur la dernière
  -- place : la seconde attend le verrou, recompte, et reçoit HOLDER_FULL.
  select count(*) into v_held
    from public.proxies
   where assembly_id = p_assembly_id and holder_id = p_holder_id and status = 'active';

  if v_held >= v_set.proxy_max_per_holder then
    return jsonb_build_object('ok', false, 'code', 'HOLDER_FULL',
                              'holder_name', v_holder_name,
                              'available', public.proxy_alternatives(p_assembly_id, p_grantor_id));
  end if;

  select nom into v_grantor_name from public.members where id = p_grantor_id;
  if v_grantor_name is null then
    return jsonb_build_object('ok', false, 'code', 'GRANTOR_NOT_ELIGIBLE');
  end if;

  -- Écriture : l'ancienne passe à « replaced », puis la nouvelle est insérée.
  if v_existing.id is not null then
    update public.proxies
       set status = 'replaced',
           ended_at = now(),
           ended_by = case when p_actor_kind = 'member' then 'grantor' else 'admin' end
     where id = v_existing.id;
  end if;

  v_ref := public.proxy_new_reference(v_set.reference_code);

  insert into public.proxies
    (assembly_id, reference, grantor_id, grantor_name, holder_id, holder_name,
     source, signed_name, signed_text, signed_at, entered_by_email, replaces_id)
  values
    (p_assembly_id, v_ref, p_grantor_id, v_grantor_name, p_holder_id, v_holder_name,
     p_source, v_signed_name,
     public.proxy_signed_text(v_grantor_name, v_holder_name, v_type, v_set.starts_at),
     v_signed_at,
     case when p_source = 'paper' then auth.jwt() ->> 'email' end,
     v_existing.id)
  returning id into v_new_id;

  perform public.proxy_log(
    p_assembly_id,
    case when p_source = 'paper' then 'proxy_paper'
         when v_existing.id is not null then 'proxy_replace'
         else 'proxy_create' end,
    p_grantor_id, v_new_id,
    jsonb_build_object('reference', v_ref, 'holder_id', p_holder_id,
                       'replaced_reference', v_existing.reference),
    p_actor_kind);

  -- E-mails : confirmation au mandant, information au(x) mandataire(s).
  perform public.proxy_enqueue(p_assembly_id, v_new_id,
            case when v_existing.id is not null then 'grantor_replaced' else 'grantor_created' end,
            p_grantor_id);
  perform public.proxy_enqueue(p_assembly_id, v_new_id, 'holder_received', p_holder_id);
  if v_existing.id is not null then
    perform public.proxy_enqueue(p_assembly_id, v_existing.id, 'holder_withdrawn', v_existing.holder_id);
  end if;

  return jsonb_build_object('ok', true,
                            'proxy', jsonb_build_object('id', v_new_id,
                                                        'reference', v_ref,
                                                        'holder_name', v_holder_name,
                                                        'signed_at', v_signed_at));
end;
$$;

-- Fin d'une procuration active (annulation ou refus), sous verrou.
create function public.proxy_core_end(
  p_proxy_id uuid, p_status text, p_ended_by text, p_reason text, p_actor_kind text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_proxy public.proxies;
begin
  select * into v_proxy from public.proxies where id = p_proxy_id;
  if v_proxy.id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ACTIVE_PROXY');
  end if;

  perform public.proxy_lock(v_proxy.assembly_id);

  -- Relecture après le verrou (l'état a pu changer pendant l'attente).
  select * into v_proxy from public.proxies where id = p_proxy_id for update;
  if v_proxy.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'NO_ACTIVE_PROXY');
  end if;

  update public.proxies
     set status = p_status, ended_at = now(), ended_by = p_ended_by,
         end_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = p_proxy_id;

  perform public.proxy_log(
    v_proxy.assembly_id,
    case when p_ended_by = 'admin' then 'proxy_admin_cancel'
         when p_status = 'declined' then 'proxy_decline'
         else 'proxy_cancel' end,
    case when p_status = 'declined' then v_proxy.holder_id else v_proxy.grantor_id end,
    p_proxy_id,
    jsonb_build_object('reference', v_proxy.reference, 'reason', nullif(btrim(coalesce(p_reason, '')), '')),
    p_actor_kind);

  if p_status = 'declined' then
    perform public.proxy_enqueue(v_proxy.assembly_id, p_proxy_id, 'grantor_declined', v_proxy.grantor_id);
    perform public.proxy_enqueue(v_proxy.assembly_id, p_proxy_id, 'holder_declined', v_proxy.holder_id);
  else
    perform public.proxy_enqueue(v_proxy.assembly_id, p_proxy_id, 'grantor_cancelled', v_proxy.grantor_id);
    perform public.proxy_enqueue(v_proxy.assembly_id, p_proxy_id, 'holder_withdrawn', v_proxy.holder_id);
  end if;

  return jsonb_build_object('ok', true, 'reference', v_proxy.reference);
end;
$$;

-- ── 5. RPC publiques (anon) ─────────────────────────────────────────────────

-- Lecture par token. N'ÉCRIT RIEN (les aperçus WhatsApp ne laissent aucune trace).
-- Ne renvoie que des noms : ni e-mail, ni téléphone, ni cotisation d'autrui.
create function public.get_proxy_form(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv      public.proxy_invitations;
  v_set      public.assembly_proxy_settings;
  v_a        record;
  v_state    text;
  v_name     text;
  v_eligible boolean;
  v_mine     jsonb;
  v_last     jsonb;
  v_received jsonb;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');  -- inconnu ou révoqué
  end if;

  select * into v_set from public.assembly_proxy_settings where assembly_id = v_inv.assembly_id;
  select titre, type, lieu into v_a from public.assemblees where id = v_inv.assembly_id;
  v_state := public.proxy_state(v_inv.assembly_id);

  select m.nom into v_name from public.members m where m.id = v_inv.member_id;
  select e.eligible into v_eligible
    from public.assembly_eligibility e
   where e.assembly_id = v_inv.assembly_id and e.member_id = v_inv.member_id;

  -- Ma procuration active (avec la clé du mandataire pour l'écran « Changer »).
  select jsonb_build_object(
           'id', p.id, 'reference', p.reference, 'holder_name', p.holder_name,
           'holder_key', e.id, 'source', p.source, 'signed_at', p.signed_at,
           'signed_name', p.signed_name, 'signed_text', p.signed_text)
    into v_mine
    from public.proxies p
    left join public.assembly_eligibility e
      on e.assembly_id = p.assembly_id and e.member_id = p.holder_id
   where p.assembly_id = v_inv.assembly_id and p.grantor_id = v_inv.member_id
     and p.status = 'active';

  -- Sans procuration active : la dernière terminée (ex. « X a refusé »).
  if v_mine is null then
    select jsonb_build_object('reference', p.reference, 'holder_name', p.holder_name,
                              'status', p.status, 'ended_by', p.ended_by, 'ended_at', p.ended_at)
      into v_last
      from public.proxies p
     where p.assembly_id = v_inv.assembly_id and p.grantor_id = v_inv.member_id
       and p.status in ('cancelled', 'declined')
     order by p.ended_at desc
     limit 1;
  end if;

  -- Procurations que j'ai reçues.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'grantor_name', p.grantor_name,
           'reference', p.reference, 'signed_at', p.signed_at)
         order by p.grantor_name), '[]'::jsonb)
    into v_received
    from public.proxies p
   where p.assembly_id = v_inv.assembly_id and p.holder_id = v_inv.member_id
     and p.status = 'active';

  return jsonb_build_object(
    'ok', true,
    'first_name', v_inv.first_name,
    'full_name', v_name,
    'state', v_state,
    'eligible', coalesce(v_eligible, false),
    'assembly', jsonb_build_object(
                  'title', v_a.titre, 'type', v_a.type, 'place', v_a.lieu,
                  'starts_at', v_set.starts_at,
                  'opens_at', v_set.proxy_opens_at,
                  'deadline', public.proxy_deadline(v_inv.assembly_id),
                  'max_per_holder', v_set.proxy_max_per_holder),
    'my_proxy', v_mine,
    'last_ended', v_last,
    'received', v_received,
    'members', case when v_state = 'open'
                    then public.proxy_holder_options(v_inv.assembly_id, v_inv.member_id) end,
    -- Texte de signature avec {holder} à remplacer à l'écran ; le texte
    -- enregistré est recomposé côté serveur.
    'signature_template', public.proxy_signed_text(coalesce(v_name, v_inv.first_name), '{holder}',
                                                   v_a.type, v_set.starts_at)
  );
end;
$$;

-- Donner ou changer sa procuration. p_holder = clé opaque reçue de get_proxy_form.
create function public.submit_proxy(p_token text, p_holder text, p_signed_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv       public.proxy_invitations;
  v_holder_id text;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;

  if coalesce(p_holder, '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select member_id into v_holder_id
      from public.assembly_eligibility
     where id = p_holder::uuid and assembly_id = v_inv.assembly_id;
  end if;

  if v_holder_id is null then
    return jsonb_build_object('ok', false, 'code', 'HOLDER_UNAVAILABLE',
                              'available', public.proxy_alternatives(v_inv.assembly_id, v_inv.member_id));
  end if;

  return public.proxy_core_set(v_inv.assembly_id, v_inv.member_id, v_holder_id,
                               'online', p_signed_name, null, 'member');
end;
$$;

-- Annuler sa procuration (jusqu'à la date limite).
create function public.cancel_proxy(p_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv      public.proxy_invitations;
  v_proxy_id uuid;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;

  if public.proxy_state(v_inv.assembly_id) = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'CANCELLED');
  end if;
  if now() > public.proxy_deadline(v_inv.assembly_id) then
    return jsonb_build_object('ok', false, 'code', 'DEADLINE_PASSED');
  end if;

  select id into v_proxy_id
    from public.proxies
   where assembly_id = v_inv.assembly_id and grantor_id = v_inv.member_id and status = 'active';

  if v_proxy_id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ACTIVE_PROXY');
  end if;

  return public.proxy_core_end(v_proxy_id, 'cancelled', 'grantor', null, 'member');
end;
$$;

-- Refuser une procuration reçue (jusqu'à la date limite). Le mandant est prévenu.
create function public.decline_proxy(p_token text, p_proxy text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv      public.proxy_invitations;
  v_proxy_id uuid;
begin
  v_inv := public.proxy_invitation_by_token(p_token);
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LINK');
  end if;

  if public.proxy_state(v_inv.assembly_id) = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'CANCELLED');
  end if;
  if now() > public.proxy_deadline(v_inv.assembly_id) then
    return jsonb_build_object('ok', false, 'code', 'DEADLINE_PASSED');
  end if;

  if coalesce(p_proxy, '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select id into v_proxy_id
      from public.proxies
     where id = p_proxy::uuid and assembly_id = v_inv.assembly_id
       and holder_id = v_inv.member_id and status = 'active';
  end if;

  if v_proxy_id is null then
    return jsonb_build_object('ok', false, 'code', 'NO_ACTIVE_PROXY');
  end if;

  return public.proxy_core_end(v_proxy_id, 'declined', 'holder', null, 'member');
end;
$$;

-- ── 6. Fonctions réservées à l'Edge Function (service_role) ─────────────────

-- « Recevoir mon lien » : limite 3/h par adresse et 60/h au total. Renvoie
-- de quoi envoyer l'e-mail seulement si l'adresse est celle d'un membre
-- invité à une assemblée ouverte. L'Edge Function répond toujours pareil.
create function public.proxy_link_request(p_email text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_norm text := lower(btrim(coalesce(p_email, '')));
  v_hash text;
  v_row  record;
begin
  if char_length(v_norm) > 254 or v_norm !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return jsonb_build_object('send', false);
  end if;

  v_hash := encode(extensions.digest(v_norm, 'sha256'), 'hex');

  delete from public.proxy_link_requests where created_at < now() - interval '1 day';

  if (select count(*) from public.proxy_link_requests
       where email_hash = v_hash and created_at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('send', false);
  end if;
  if (select count(*) from public.proxy_link_requests
       where created_at > now() - interval '1 hour') >= 60 then
    return jsonb_build_object('send', false);
  end if;

  insert into public.proxy_link_requests (email_hash) values (v_hash);

  select i.id as invitation_id, i.assembly_id, i.member_id, i.first_name, i.token,
         m.email, s.starts_at, a.type
    into v_row
    from public.proxy_invitations i
    join public.members m on m.id = i.member_id
    join public.assembly_proxy_settings s on s.assembly_id = i.assembly_id
    join public.assemblees a on a.id = i.assembly_id
   where lower(btrim(m.email)) = v_norm
     and i.revoked_at is null
     and not s.is_test
     and public.proxy_state(i.assembly_id) = 'open'
   order by s.starts_at
   limit 1;

  if v_row.invitation_id is null then
    return jsonb_build_object('send', false);
  end if;

  perform public.proxy_log(v_row.assembly_id, 'link_request', v_row.member_id, null, null, 'system');

  return jsonb_build_object(
    'send', true,
    'email', v_row.email,
    'first_name', v_row.first_name,
    'token', v_row.token,
    'type', v_row.type,
    'starts_at', v_row.starts_at,
    'deadline', public.proxy_deadline(v_row.assembly_id));
end;
$$;

-- Prend jusqu'à p_limit e-mails en attente (ou bloqués en « sending » depuis
-- plus de 10 min) et renvoie tout le nécessaire pour les rédiger.
create function public.proxy_notify_claim(p_limit int)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  with picked as (
    select n.id
      from public.proxy_notifications n
     where n.status = 'pending'
        or (n.status = 'sending' and n.claimed_at < now() - interval '10 minutes')
     order by n.id
     limit greatest(1, least(coalesce(p_limit, 20), 50))
       for update skip locked
  ), claimed as (
    update public.proxy_notifications n
       set status = 'sending', attempts = n.attempts + 1, claimed_at = now()
      from picked
     where n.id = picked.id
    returning n.id, n.assembly_id, n.proxy_id, n.kind, n.recipient_member_id, n.attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id,
           'kind', c.kind,
           'attempts', c.attempts,
           'email', m.email,
           'first_name', public.proxy_first_name(m.nom),
           'reference', p.reference,
           'grantor_name', p.grantor_name,
           'holder_name', p.holder_name,
           'source', p.source,
           'type', a.type,
           'starts_at', s.starts_at,
           'deadline', s.starts_at - make_interval(hours => s.proxy_deadline_hours),
           'is_test', s.is_test)
         order by c.id), '[]'::jsonb)
    from claimed c
    join public.proxies p on p.id = c.proxy_id
    join public.assembly_proxy_settings s on s.assembly_id = c.assembly_id
    join public.assemblees a on a.id = c.assembly_id
    left join public.members m on m.id = c.recipient_member_id;
$$;

-- Résultat d'un envoi. Après 5 tentatives, l'e-mail passe en échec définitif.
create function public.proxy_notify_finish(p_id bigint, p_status text, p_error text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.proxy_notifications
     set status = case
                    when p_status = 'pending' and attempts >= 5 then 'failed'
                    when p_status in ('sent', 'failed', 'skipped', 'pending') then p_status
                    else 'failed'
                  end,
         sent_at = case when p_status = 'sent' then now() else sent_at end,
         error = left(p_error, 300)
   where id = p_id;
$$;

-- ── 7. RPC bureau + admin (suivi, liste, impression, jour J) ────────────────

-- Assemblées, configurées ou non.
create function public.proxy_admin_assemblies()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_staff();

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'title', a.titre, 'type', a.type, 'date', a.date,
             'time', a.heure, 'place', a.lieu, 'statut', a.statut,
             'configured', s.assembly_id is not null,
             'starts_at', s.starts_at, 'proxy_opens_at', s.proxy_opens_at,
             'proxy_max_per_holder', s.proxy_max_per_holder,
             'proxy_deadline_hours', s.proxy_deadline_hours,
             'deadline', s.starts_at - make_interval(hours => s.proxy_deadline_hours),
             'reference_code', s.reference_code,
             'is_test', s.is_test,
             'eligibility_validated_at', s.eligibility_validated_at,
             'eligibility_validated_email', s.eligibility_validated_email,
             'state', case when s.assembly_id is not null then public.proxy_state(a.id) end,
             'active_count', (select count(*) from public.proxies p
                               where p.assembly_id = a.id and p.status = 'active'))
           order by a.date desc nulls last), '[]'::jsonb)
      from public.assemblees a
      left join public.assembly_proxy_settings s on s.assembly_id = a.id
  );
end;
$$;

-- Suivi par membre : éligibilité, lien (sans token), procuration donnée,
-- procurations détenues, alerte si perte d'éligibilité.
create function public.proxy_admin_overview(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_staff();

  return (
    with held as (
      select holder_id, count(*) as n
        from public.proxies
       where assembly_id = p_assembly_id and status = 'active'
       group by holder_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'member_id', e.member_id,
             'name', m.nom,
             'eligible', e.eligible,
             'note', e.note,
             'invitation', case when i.id is not null then jsonb_build_object(
                               'id', i.id, 'revoked', i.revoked_at is not null,
                               'sent_at', i.sent_at, 'last_sent_at', i.last_sent_at,
                               'sent_channel', i.sent_channel, 'send_count', i.send_count) end,
             'given', case when p.id is not null then jsonb_build_object(
                          'id', p.id, 'reference', p.reference, 'holder_name', p.holder_name,
                          'source', p.source, 'signed_at', p.signed_at) end,
             'held', coalesce(h.n, 0),
             'eligibility_alert', not e.eligible and (p.id is not null or coalesce(h.n, 0) > 0))
           order by m.nom), '[]'::jsonb)
      from public.assembly_eligibility e
      join public.members m on m.id = e.member_id
      left join public.proxy_invitations i
        on i.assembly_id = e.assembly_id and i.member_id = e.member_id
      left join public.proxies p
        on p.assembly_id = e.assembly_id and p.grantor_id = e.member_id and p.status = 'active'
      left join held h on h.holder_id = e.member_id
     where e.assembly_id = p_assembly_id
  );
end;
$$;

-- Rapport « qui donne procuration à qui » (imprimable) : procurations
-- actives, tableau des mandataires (x/max), historique complet, e-mails
-- non remis (à doubler par WhatsApp).
create function public.proxy_admin_report(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max int;
begin
  perform public.proxy_require_staff();

  select proxy_max_per_holder into v_max
    from public.assembly_proxy_settings where assembly_id = p_assembly_id;

  return jsonb_build_object(
    'generated_at', now(),
    'max_per_holder', v_max,
    'active', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id, 'reference', p.reference,
               'grantor_id', p.grantor_id, 'grantor_name', p.grantor_name,
               'holder_id', p.holder_id, 'holder_name', p.holder_name,
               'source', p.source, 'signed_at', p.signed_at,
               'grantor_eligible', coalesce(eg.eligible, false),
               'holder_eligible', coalesce(eh.eligible, false))
             order by p.grantor_name), '[]'::jsonb)
        from public.proxies p
        left join public.assembly_eligibility eg
          on eg.assembly_id = p.assembly_id and eg.member_id = p.grantor_id
        left join public.assembly_eligibility eh
          on eh.assembly_id = p.assembly_id and eh.member_id = p.holder_id
       where p.assembly_id = p_assembly_id and p.status = 'active'),
    'holders', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'holder_id', x.holder_id, 'holder_name', x.holder_name,
               'count', x.n, 'grantors', x.grantors)
             order by x.holder_name), '[]'::jsonb)
        from (select p.holder_id, p.holder_name, count(*) as n,
                     jsonb_agg(p.grantor_name order by p.grantor_name) as grantors
                from public.proxies p
               where p.assembly_id = p_assembly_id and p.status = 'active'
               group by p.holder_id, p.holder_name) x),
    'history', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'reference', p.reference, 'grantor_name', p.grantor_name,
               'holder_name', p.holder_name, 'status', p.status, 'source', p.source,
               'signed_at', p.signed_at, 'ended_at', p.ended_at,
               'ended_by', p.ended_by, 'end_reason', p.end_reason)
             order by p.entered_at desc), '[]'::jsonb)
        from public.proxies p
       where p.assembly_id = p_assembly_id),
    'undelivered', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', n.id, 'kind', n.kind, 'status', n.status,
               'recipient_id', n.recipient_member_id,
               'recipient_name', m.nom, 'reference', p.reference,
               'grantor_name', p.grantor_name, 'holder_name', p.holder_name,
               'created_at', n.created_at)
             order by n.created_at desc), '[]'::jsonb)
        from public.proxy_notifications n
        join public.proxies p on p.id = n.proxy_id
        left join public.members m on m.id = n.recipient_member_id
       where n.assembly_id = p_assembly_id and n.status in ('failed', 'skipped'))
  );
end;
$$;

-- Jour J : présents (sur place / en ligne) et représentés, AFFICHÉS À PART.
-- Aucun quorum ni majorité n'est calculé (décision du Bureau).
create function public.proxy_admin_attendance(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_staff();

  return jsonb_build_object(
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'member_id', e.member_id, 'name', m.nom, 'eligible', e.eligible,
               'attendance', t.status)
             order by m.nom), '[]'::jsonb)
        from public.assembly_eligibility e
        join public.members m on m.id = e.member_id
        left join public.assembly_attendance t
          on t.assembly_id = e.assembly_id and t.member_id = e.member_id
       where e.assembly_id = p_assembly_id),
    'proxies', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'reference', p.reference,
               'grantor_name', p.grantor_name, 'holder_name', p.holder_name,
               'grantor_attendance', tg.status, 'holder_attendance', th.status,
               -- neutralized : le mandant est présent, il vote lui-même
               -- holder_absent : le mandataire est absent, procuration inutilisable
               -- pending : le mandataire n'est pas encore pointé
               'usage', case
                          when tg.status in ('onsite', 'online') then 'neutralized'
                          when th.status = 'absent' then 'holder_absent'
                          when th.status in ('onsite', 'online') then 'usable'
                          else 'pending'
                        end)
             order by p.holder_name, p.grantor_name), '[]'::jsonb)
        from public.proxies p
        left join public.assembly_attendance tg
          on tg.assembly_id = p.assembly_id and tg.member_id = p.grantor_id
        left join public.assembly_attendance th
          on th.assembly_id = p.assembly_id and th.member_id = p.holder_id
       where p.assembly_id = p_assembly_id and p.status = 'active')
  );
end;
$$;

-- Pointage d'un membre (bureau ou admin, à l'entrée de la salle ou en ligne).
create function public.proxy_admin_set_attendance(p_assembly_id uuid, p_member_id text, p_status text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_staff();

  if p_status not in ('onsite', 'online', 'absent') then
    raise exception 'invalid_status';
  end if;
  if not exists (select 1 from public.assembly_eligibility
                  where assembly_id = p_assembly_id and member_id = p_member_id) then
    raise exception 'not_listed';
  end if;

  insert into public.assembly_attendance (assembly_id, member_id, status, updated_at, updated_by_email)
  values (p_assembly_id, p_member_id, p_status, now(), auth.jwt() ->> 'email')
  on conflict (assembly_id, member_id)
  do update set status = excluded.status, updated_at = now(),
                updated_by_email = excluded.updated_by_email;

  perform public.proxy_log(p_assembly_id, 'attendance_set', p_member_id, null,
                           jsonb_build_object('status', p_status));
end;
$$;

-- ── 8. RPC admin uniquement ─────────────────────────────────────────────────

-- Créer ou modifier les paramètres. is_test n'est fixé qu'à la création.
-- Chaque champ modifié est journalisé (ancien / nouveau).
create function public.proxy_admin_configure(p_assembly_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old     public.assembly_proxy_settings;
  v_new     public.assembly_proxy_settings;
  v_allowed constant text[] := array['starts_at', 'proxy_opens_at', 'proxy_max_per_holder',
                                     'proxy_deadline_hours', 'reference_code', 'is_test'];
  v_key     text;
  v_over    jsonb;
begin
  perform public.proxy_require_admin();

  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_settings';
  end if;
  for v_key in select jsonb_object_keys(p_settings) loop
    if not v_key = any (v_allowed) then
      raise exception 'invalid_settings';
    end if;
  end loop;
  if not exists (select 1 from public.assemblees where id = p_assembly_id) then
    raise exception 'not_found';
  end if;

  perform public.proxy_lock(p_assembly_id);
  select * into v_old from public.assembly_proxy_settings where assembly_id = p_assembly_id;

  if v_old.assembly_id is null then
    insert into public.assembly_proxy_settings
      (assembly_id, starts_at, proxy_opens_at, proxy_max_per_holder,
       proxy_deadline_hours, reference_code, is_test)
    values
      (p_assembly_id,
       (p_settings ->> 'starts_at')::timestamptz,
       (p_settings ->> 'proxy_opens_at')::timestamptz,
       coalesce((p_settings ->> 'proxy_max_per_holder')::int, 3),
       coalesce((p_settings ->> 'proxy_deadline_hours')::int, 24),
       coalesce(p_settings ->> 'reference_code', 'AG'),
       coalesce((p_settings ->> 'is_test')::boolean, false))
    returning * into v_new;

    perform public.proxy_log(p_assembly_id, 'settings_create', null, null, to_jsonb(v_new));
    return jsonb_build_object('ok', true, 'created', true);
  end if;

  if p_settings ? 'is_test' and (p_settings ->> 'is_test')::boolean is distinct from v_old.is_test then
    raise exception 'is_test_locked';
  end if;

  update public.assembly_proxy_settings
     set starts_at            = coalesce((p_settings ->> 'starts_at')::timestamptz, starts_at),
         proxy_opens_at       = coalesce((p_settings ->> 'proxy_opens_at')::timestamptz, proxy_opens_at),
         proxy_max_per_holder = coalesce((p_settings ->> 'proxy_max_per_holder')::int, proxy_max_per_holder),
         proxy_deadline_hours = coalesce((p_settings ->> 'proxy_deadline_hours')::int, proxy_deadline_hours),
         reference_code       = coalesce(p_settings ->> 'reference_code', reference_code),
         updated_at           = now()
   where assembly_id = p_assembly_id
  returning * into v_new;

  for v_key in select unnest(array['starts_at', 'proxy_opens_at', 'proxy_max_per_holder',
                                   'proxy_deadline_hours', 'reference_code']) loop
    if (to_jsonb(v_old) -> v_key) is distinct from (to_jsonb(v_new) -> v_key) then
      perform public.proxy_log(p_assembly_id, 'settings_update', null, null,
        jsonb_build_object('field', v_key,
                           'old', to_jsonb(v_old) -> v_key,
                           'new', to_jsonb(v_new) -> v_key,
                           'active_proxies', (select count(*) from public.proxies
                                               where assembly_id = p_assembly_id and status = 'active')));
    end if;
  end loop;

  -- Baisse du maximum : rien n'est annulé, on signale les mandataires au-dessus.
  select coalesce(jsonb_agg(jsonb_build_object('holder_name', holder_name, 'count', n)), '[]'::jsonb)
    into v_over
    from (select holder_name, count(*) as n
            from public.proxies
           where assembly_id = p_assembly_id and status = 'active'
           group by holder_name
          having count(*) > v_new.proxy_max_per_holder) x;

  return jsonb_build_object('ok', true, 'created', false, 'over_max', v_over);
end;
$$;

-- Première saisie de la liste des membres à jour (avant validation).
-- Une ligne par membre : éligible si son id figure dans la liste.
-- Assemblée réelle : membres « validated », jamais les fictifs « test-proc-* ».
-- Assemblée de test : seulement les fictifs « test-proc-* », quel que soit
-- leur statut (ils restent non « validated », donc invisibles sur le site).
create function public.proxy_admin_init_eligibility(p_assembly_id uuid, p_eligible_ids text[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_set public.assembly_proxy_settings;
  v_n   int;
begin
  perform public.proxy_require_admin();
  perform public.proxy_lock(p_assembly_id);

  select * into v_set from public.assembly_proxy_settings where assembly_id = p_assembly_id;
  if v_set.assembly_id is null then
    raise exception 'not_found';
  end if;
  if v_set.eligibility_validated_at is not null then
    raise exception 'already_validated';
  end if;

  insert into public.assembly_eligibility (assembly_id, member_id, eligible, updated_at)
  select p_assembly_id, m.id, m.id = any (coalesce(p_eligible_ids, '{}')), now()
    from public.members m
   where (v_set.is_test and m.id like 'test-proc-%')
      or (not v_set.is_test and m.status = 'validated' and m.id not like 'test-proc-%')
  on conflict (assembly_id, member_id)
  do update set eligible = excluded.eligible, updated_at = now();

  get diagnostics v_n = row_count;

  perform public.proxy_log(p_assembly_id, 'eligibility_init', null, null,
    jsonb_build_object('members', v_n,
                       'eligible', (select count(*) from public.assembly_eligibility
                                     where assembly_id = p_assembly_id and eligible)));

  return jsonb_build_object('ok', true, 'members', v_n);
end;
$$;

-- Validation (fige la liste : qui, quand). Ouvre la période si la date est atteinte.
create function public.proxy_admin_validate_eligibility(p_assembly_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_admin();
  perform public.proxy_lock(p_assembly_id);

  if not exists (select 1 from public.assembly_eligibility
                  where assembly_id = p_assembly_id and eligible) then
    raise exception 'empty_list';
  end if;

  update public.assembly_proxy_settings
     set eligibility_validated_at = now(),
         eligibility_validated_by = auth.uid(),
         eligibility_validated_email = auth.jwt() ->> 'email',
         updated_at = now()
   where assembly_id = p_assembly_id and eligibility_validated_at is null;

  if not found then
    raise exception 'already_validated';
  end if;

  perform public.proxy_log(p_assembly_id, 'eligibility_validate', null, null,
    jsonb_build_object('eligible', (select count(*) from public.assembly_eligibility
                                     where assembly_id = p_assembly_id and eligible)));
end;
$$;

-- Correction après validation : motif obligatoire, journalisée. Rien n'est
-- annulé automatiquement ; on renvoie les procurations concernées.
create function public.proxy_admin_set_eligibility(
  p_assembly_id uuid, p_member_id text, p_eligible boolean, p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_set    public.assembly_proxy_settings;
  v_old    boolean;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public.proxy_require_admin();
  perform public.proxy_lock(p_assembly_id);

  select * into v_set from public.assembly_proxy_settings where assembly_id = p_assembly_id;
  if v_set.assembly_id is null then
    raise exception 'not_found';
  end if;
  if p_eligible is null then
    raise exception 'invalid_value';
  end if;
  if v_set.eligibility_validated_at is not null and char_length(v_reason) < 3 then
    raise exception 'reason_required';
  end if;
  if not exists (select 1 from public.members m
                  where m.id = p_member_id
                    and (case when v_set.is_test then m.id like 'test-proc-%'
                              else m.id not like 'test-proc-%' end)) then
    raise exception 'not_found';
  end if;

  select eligible into v_old
    from public.assembly_eligibility
   where assembly_id = p_assembly_id and member_id = p_member_id;

  insert into public.assembly_eligibility (assembly_id, member_id, eligible, note, updated_at)
  values (p_assembly_id, p_member_id, p_eligible, nullif(v_reason, ''), now())
  on conflict (assembly_id, member_id)
  do update set eligible = excluded.eligible,
                note = coalesce(excluded.note, public.assembly_eligibility.note),
                updated_at = now();

  perform public.proxy_log(p_assembly_id, 'eligibility_set', p_member_id, null,
    jsonb_build_object('old', v_old, 'new', p_eligible, 'reason', nullif(v_reason, ''),
                       'after_validation', v_set.eligibility_validated_at is not null));

  return jsonb_build_object(
    'ok', true,
    'given', (select coalesce(jsonb_agg(jsonb_build_object('reference', reference,
                                                           'holder_name', holder_name)), '[]'::jsonb)
                from public.proxies
               where assembly_id = p_assembly_id and grantor_id = p_member_id and status = 'active'),
    'received', (select coalesce(jsonb_agg(jsonb_build_object('reference', reference,
                                                              'grantor_name', grantor_name)), '[]'::jsonb)
                   from public.proxies
                  where assembly_id = p_assembly_id and holder_id = p_member_id and status = 'active'));
end;
$$;

-- Génère les liens des membres de la liste (éligibles ou non : un membre non
-- à jour qui ouvre son lien lit « Ta situation doit être vérifiée »).
-- Idempotent : un lien existant n'est jamais remplacé.
create function public.proxy_admin_generate_invitations(
  p_assembly_id uuid, p_exclude_member_ids text[] default '{}'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_n int;
begin
  perform public.proxy_require_admin();

  if not exists (select 1 from public.assembly_proxy_settings
                  where assembly_id = p_assembly_id and eligibility_validated_at is not null) then
    raise exception 'eligibility_not_validated';
  end if;

  insert into public.proxy_invitations (assembly_id, member_id, first_name, token)
  select e.assembly_id, e.member_id, public.proxy_first_name(m.nom), public.proxy_new_token()
    from public.assembly_eligibility e
    join public.members m on m.id = e.member_id
   where e.assembly_id = p_assembly_id
     and not (e.member_id = any (coalesce(p_exclude_member_ids, '{}')))
  on conflict (assembly_id, member_id) do nothing;

  get diagnostics v_n = row_count;

  perform public.proxy_log(p_assembly_id, 'invite_generate', null, null,
    jsonb_build_object('created', v_n, 'excluded', coalesce(cardinality(p_exclude_member_ids), 0)));

  return jsonb_build_object('ok', true, 'created', v_n);
end;
$$;

-- Obtenir un lien (admin seulement, journalisé sans le token).
create function public.proxy_admin_get_link(p_invitation_id uuid, p_purpose text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.proxy_invitations;
begin
  perform public.proxy_require_admin();

  if p_purpose not in ('copy', 'whatsapp', 'email') then
    raise exception 'invalid_purpose';
  end if;

  select * into v_inv from public.proxy_invitations where id = p_invitation_id;
  if v_inv.id is null then
    raise exception 'not_found';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'revoked';
  end if;

  perform public.proxy_log(v_inv.assembly_id,
    case p_purpose when 'copy' then 'link_copy' when 'whatsapp' then 'link_whatsapp' else 'link_email' end,
    v_inv.member_id);

  return jsonb_build_object('token', v_inv.token, 'first_name', v_inv.first_name,
                            'member_id', v_inv.member_id);
end;
$$;

-- Noter un envoi manuel (WhatsApp) ou fait par l'Edge Function (e-mail).
create function public.proxy_admin_mark_sent(p_invitation_id uuid, p_channel text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.proxy_invitations;
begin
  perform public.proxy_require_admin();

  if p_channel not in ('email', 'whatsapp') then
    raise exception 'invalid_channel';
  end if;

  update public.proxy_invitations
     set sent_at = coalesce(sent_at, now()),
         last_sent_at = now(),
         sent_channel = p_channel,
         send_count = send_count + 1
   where id = p_invitation_id and revoked_at is null
  returning * into v_inv;

  if v_inv.id is null then
    raise exception 'not_found';
  end if;

  perform public.proxy_log(v_inv.assembly_id, 'link_mark_sent', v_inv.member_id, null,
                           jsonb_build_object('channel', p_channel, 'count', v_inv.send_count));
end;
$$;

create function public.proxy_admin_revoke(p_invitation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.proxy_invitations;
begin
  perform public.proxy_require_admin();

  update public.proxy_invitations
     set revoked_at = now()
   where id = p_invitation_id and revoked_at is null
  returning * into v_inv;

  if v_inv.id is null then
    raise exception 'not_found';
  end if;

  perform public.proxy_log(v_inv.assembly_id, 'link_revoke', v_inv.member_id);
end;
$$;

-- Nouveau token : l'ancien lien cesse de fonctionner, la procuration reste.
create function public.proxy_admin_regenerate(p_invitation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv public.proxy_invitations;
begin
  perform public.proxy_require_admin();

  update public.proxy_invitations
     set token = public.proxy_new_token(),
         revoked_at = null,
         sent_at = null,
         last_sent_at = null,
         sent_channel = null,
         send_count = 0
   where id = p_invitation_id
  returning * into v_inv;

  if v_inv.id is null then
    raise exception 'not_found';
  end if;

  perform public.proxy_log(v_inv.assembly_id, 'link_regenerate', v_inv.member_id);
end;
$$;

-- Saisie d'une procuration papier : mêmes règles, même plafond, même délai.
create function public.proxy_admin_paper_entry(
  p_assembly_id uuid, p_grantor_id text, p_holder_id text, p_received_at timestamptz
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  perform public.proxy_require_admin();

  select nom into v_name from public.members where id = p_grantor_id;
  if v_name is null then
    return jsonb_build_object('ok', false, 'code', 'GRANTOR_NOT_ELIGIBLE');
  end if;

  return public.proxy_core_set(p_assembly_id, p_grantor_id, p_holder_id, 'paper',
                               v_name, p_received_at, 'admin');
end;
$$;

-- Annulation par un admin (ex. procuration papier retirée), motif obligatoire.
-- Possible jusqu'au début de l'assemblée.
create function public.proxy_admin_cancel(p_proxy_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_assembly uuid;
begin
  perform public.proxy_require_admin();

  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'reason_required';
  end if;

  select p.assembly_id into v_assembly
    from public.proxies p
    join public.assembly_proxy_settings s on s.assembly_id = p.assembly_id
   where p.id = p_proxy_id and now() < s.starts_at;

  if v_assembly is null then
    return jsonb_build_object('ok', false, 'code', 'DEADLINE_PASSED');
  end if;

  return public.proxy_core_end(p_proxy_id, 'cancelled', 'admin', p_reason, 'admin');
end;
$$;

-- Journal (admin).
create function public.proxy_admin_audit(p_assembly_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_admin();

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', l.id, 'action', l.action, 'member_name', m.nom, 'detail', l.detail,
             'actor_kind', l.actor_kind, 'actor_email', l.actor_email,
             'created_at', l.created_at)
           order by l.created_at desc), '[]'::jsonb)
      from (select * from public.proxy_audit_log
             where assembly_id = p_assembly_id
             order by created_at desc
             limit 1000) l
      left join public.members m on m.id = l.member_id
  );
end;
$$;

-- Trace d'un e-mail de test (appelée par l'Edge Function, admin connecté).
create function public.proxy_admin_log_test(p_assembly_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.proxy_require_admin();
  perform public.proxy_log(p_assembly_id, 'send_test', null, null,
                           jsonb_build_object('to', 'compte admin connecté'));
end;
$$;

-- ── 9. Droits d'exécution ───────────────────────────────────────────────────
revoke all on function
  public.proxies_guard(),
  public.proxy_new_token(),
  public.proxy_new_reference(text),
  public.proxy_first_name(text),
  public.proxy_fr_date(timestamptz),
  public.proxy_deadline(uuid),
  public.proxy_state(uuid),
  public.proxy_signed_text(text, text, text, timestamptz),
  public.proxy_invitation_by_token(text),
  public.proxy_holder_options(uuid, text),
  public.proxy_alternatives(uuid, text),
  public.proxy_log(uuid, text, text, uuid, jsonb, text),
  public.proxy_enqueue(uuid, uuid, text, text),
  public.proxy_require_staff(),
  public.proxy_require_admin(),
  public.proxy_lock(uuid),
  public.proxy_core_set(uuid, text, text, text, text, timestamptz, text),
  public.proxy_core_end(uuid, text, text, text, text),
  public.get_proxy_form(text),
  public.submit_proxy(text, text, text),
  public.cancel_proxy(text),
  public.decline_proxy(text, text),
  public.proxy_link_request(text),
  public.proxy_notify_claim(int),
  public.proxy_notify_finish(bigint, text, text),
  public.proxy_admin_assemblies(),
  public.proxy_admin_overview(uuid),
  public.proxy_admin_report(uuid),
  public.proxy_admin_attendance(uuid),
  public.proxy_admin_set_attendance(uuid, text, text),
  public.proxy_admin_configure(uuid, jsonb),
  public.proxy_admin_init_eligibility(uuid, text[]),
  public.proxy_admin_validate_eligibility(uuid),
  public.proxy_admin_set_eligibility(uuid, text, boolean, text),
  public.proxy_admin_generate_invitations(uuid, text[]),
  public.proxy_admin_get_link(uuid, text),
  public.proxy_admin_mark_sent(uuid, text),
  public.proxy_admin_revoke(uuid),
  public.proxy_admin_regenerate(uuid),
  public.proxy_admin_paper_entry(uuid, text, text, timestamptz),
  public.proxy_admin_cancel(uuid, text),
  public.proxy_admin_audit(uuid),
  public.proxy_admin_log_test(uuid)
from public, anon, authenticated;

-- Page publique (membre, sans compte) : 4 fonctions seulement.
grant execute on function
  public.get_proxy_form(text),
  public.submit_proxy(text, text, text),
  public.cancel_proxy(text),
  public.decline_proxy(text, text)
to anon, authenticated;

-- Dashboard : le rôle est revérifié dans chaque fonction (bureau / admin).
grant execute on function
  public.proxy_admin_assemblies(),
  public.proxy_admin_overview(uuid),
  public.proxy_admin_report(uuid),
  public.proxy_admin_attendance(uuid),
  public.proxy_admin_set_attendance(uuid, text, text),
  public.proxy_admin_configure(uuid, jsonb),
  public.proxy_admin_init_eligibility(uuid, text[]),
  public.proxy_admin_validate_eligibility(uuid),
  public.proxy_admin_set_eligibility(uuid, text, boolean, text),
  public.proxy_admin_generate_invitations(uuid, text[]),
  public.proxy_admin_get_link(uuid, text),
  public.proxy_admin_mark_sent(uuid, text),
  public.proxy_admin_revoke(uuid),
  public.proxy_admin_regenerate(uuid),
  public.proxy_admin_paper_entry(uuid, text, text, timestamptz),
  public.proxy_admin_cancel(uuid, text),
  public.proxy_admin_audit(uuid),
  public.proxy_admin_log_test(uuid)
to authenticated;

-- Edge Function « proxy-mail » (clé service_role, côté serveur uniquement).
grant execute on function
  public.proxy_link_request(text),
  public.proxy_notify_claim(int),
  public.proxy_notify_finish(bigint, text, text),
  public.proxy_state(uuid)
to service_role;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter manuellement si besoin) — supprime TOUT le module,
-- y compris les procurations enregistrées. Rien d'autre n'est touché.
-- ════════════════════════════════════════════════════════════════════════════
-- begin;
-- drop function if exists
--   public.get_proxy_form(text), public.submit_proxy(text, text, text),
--   public.cancel_proxy(text), public.decline_proxy(text, text),
--   public.proxy_link_request(text), public.proxy_notify_claim(int),
--   public.proxy_notify_finish(bigint, text, text),
--   public.proxy_admin_assemblies(), public.proxy_admin_overview(uuid),
--   public.proxy_admin_report(uuid), public.proxy_admin_attendance(uuid),
--   public.proxy_admin_set_attendance(uuid, text, text),
--   public.proxy_admin_configure(uuid, jsonb),
--   public.proxy_admin_init_eligibility(uuid, text[]),
--   public.proxy_admin_validate_eligibility(uuid),
--   public.proxy_admin_set_eligibility(uuid, text, boolean, text),
--   public.proxy_admin_generate_invitations(uuid, text[]),
--   public.proxy_admin_get_link(uuid, text), public.proxy_admin_mark_sent(uuid, text),
--   public.proxy_admin_revoke(uuid), public.proxy_admin_regenerate(uuid),
--   public.proxy_admin_paper_entry(uuid, text, text, timestamptz),
--   public.proxy_admin_cancel(uuid, text), public.proxy_admin_audit(uuid),
--   public.proxy_admin_log_test(uuid),
--   public.proxy_core_set(uuid, text, text, text, text, timestamptz, text),
--   public.proxy_core_end(uuid, text, text, text, text),
--   public.proxy_lock(uuid), public.proxy_require_admin(), public.proxy_require_staff(),
--   public.proxy_enqueue(uuid, uuid, text, text),
--   public.proxy_log(uuid, text, text, uuid, jsonb, text),
--   public.proxy_alternatives(uuid, text), public.proxy_holder_options(uuid, text),
--   public.proxy_invitation_by_token(text),
--   public.proxy_signed_text(text, text, text, timestamptz),
--   public.proxy_state(uuid), public.proxy_deadline(uuid), public.proxy_fr_date(timestamptz),
--   public.proxy_first_name(text), public.proxy_new_reference(text), public.proxy_new_token();
-- drop table if exists
--   public.proxy_notifications, public.proxy_link_requests, public.assembly_attendance,
--   public.proxy_audit_log, public.proxies, public.proxy_invitations,
--   public.assembly_eligibility, public.assembly_proxy_settings;
-- drop function if exists public.proxies_guard();
-- commit;
