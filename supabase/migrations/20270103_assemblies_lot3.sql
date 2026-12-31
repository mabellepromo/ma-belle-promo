-- ════════════════════════════════════════════════════════════════════════════
-- Module Assemblées — Lot 3 « Tenir » (mode séance)
-- Migration d'AJOUT uniquement. Aucune donnée existante n'est modifiée.
--
-- Contenu :
--   • bureau de séance (président, secrétaire(s), scrutateur(s)) et rôles de
--     séance donnés POUR UNE ASSEMBLÉE à un compte du dashboard (par e-mail) ;
--   • émargement par périodes (arrivée / départ, sur place ou en ligne ;
--     identité confirmée à l'appel pour l'en-ligne). Le pointage du module
--     Procurations (assembly_attendance) est tenu à jour en parallèle ;
--   • quorum et voix calculés EN BASE, « à un instant donné » : on peut donc
--     saisir après coup une séance tenue sur papier ;
--   • ouverture de séance (quorum vérifié), constat de carence et création de
--     la 2e convocation avec le même ordre du jour et les mêmes résolutions ;
--   • déroulé : point en cours (chronomètre), notes horodatées ;
--   • votes à main levée et à bulletin papier : totaux saisis par le
--     scrutateur, ouverture et clôture par un admin, quorum revérifié à
--     l'ouverture, résultat calculé en base avec une phrase d'explication.
--     Un seul vote valable par résolution (contrainte en base) et des totaux
--     jamais supérieurs au nombre de voix (contrainte en base).
--   • vue à projeter : uniquement des chiffres agrégés, aucun nom.
--
-- Le vote électronique (public ou secret) est l'objet du lot 4 : ici il est
-- refusé, et une résolution prévue en électronique peut être votée sur papier.
--
-- Sécurité : RLS activée SANS politique et droits retirés sur les 5 nouvelles
-- tables ; tout passe par des fonctions SECURITY DEFINER (search_path vide,
-- EXECUTE retiré à PUBLIC). anon n'a accès à rien de ce lot.
-- Retour en arrière : bloc ROLLBACK en fin de fichier.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Tables et colonnes ───────────────────────────────────────────────────

-- 2e convocation : lien vers l'assemblée dont le quorum n'a pas été atteint.
-- Colonne non modifiable directement (aucun droit UPDATE accordé dessus).
alter table public.assembly_meta
  add column second_of uuid references public.assembly_meta (assembly_id) on delete set null;

-- Bureau de séance et rôles de séance.
--   chair     = président de séance (un seul)
--   secretary = secrétaire : émargement, déroulé, notes
--   teller    = scrutateur : saisie des totaux de vote
-- account_email (facultatif) donne au compte du dashboard correspondant les
-- droits du rôle POUR CETTE ASSEMBLÉE SEULEMENT.
create table public.assembly_session_roles (
  id               uuid primary key default gen_random_uuid(),
  assembly_id      uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  role             text not null check (role in ('chair', 'secretary', 'teller')),
  member_id        text references public.members (id) on delete set null,
  person_name      text not null check (length(btrim(person_name)) between 2 and 120),
  account_email    text check (account_email is null
                     or (account_email = lower(btrim(account_email))
                         and account_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  created_at       timestamptz not null default now(),
  created_by_email text
);
create unique index assembly_session_roles_one_chair
  on public.assembly_session_roles (assembly_id) where role = 'chair';
create unique index assembly_session_roles_unique_person
  on public.assembly_session_roles (assembly_id, role, lower(person_name));
create index assembly_session_roles_email_idx
  on public.assembly_session_roles (assembly_id, account_email);

-- Émargement : une ligne par période de présence (arrivée, départ éventuel).
-- Un membre qui part puis revient a deux périodes. Une seule période ouverte
-- à la fois par membre (index unique partiel).
create table public.assembly_presence_periods (
  id                 bigint generated always as identity primary key,
  assembly_id        uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  member_id          text not null references public.members (id) on delete cascade,
  mode               text not null check (mode in ('onsite', 'online')),
  arrived_at         timestamptz not null,
  departed_at        timestamptz,
  identity_confirmed boolean not null default false,
  entered_at         timestamptz not null default now(),
  entered_by_email   text,
  departed_by_email  text,
  check (departed_at is null or departed_at >= arrived_at),
  -- En ligne : le secrétaire confirme l'identité à l'appel (obligatoire)
  check (mode = 'onsite' or identity_confirmed)
);
create unique index assembly_presence_one_open
  on public.assembly_presence_periods (assembly_id, member_id) where departed_at is null;
create index assembly_presence_assembly_idx
  on public.assembly_presence_periods (assembly_id, member_id, arrived_at);

-- Séance : ouverture, carence, point en cours, clôture. Une ligne par assemblée.
create table public.assembly_sessions (
  assembly_id             uuid primary key references public.assembly_meta (assembly_id) on delete cascade,
  outcome                 text not null check (outcome in ('held', 'no_quorum')),
  opened_at               timestamptz,
  opened_by_email         text,
  opening_counts          jsonb,
  no_quorum_at            timestamptz,
  no_quorum_by_email      text,
  no_quorum_counts        jsonb,
  second_assembly_id      uuid references public.assemblees (id) on delete set null,
  current_item_id         uuid references public.assembly_agenda_items (id) on delete set null,
  current_item_started_at timestamptz,
  closed_at               timestamptz,
  closed_by_email         text,
  closing_counts          jsonb,
  updated_at              timestamptz not null default now(),
  check ((outcome = 'held') = (opened_at is not null)),
  check ((outcome = 'no_quorum') = (no_quorum_at is not null))
);

-- Notes de séance horodatées. client_key = identifiant créé par le navigateur :
-- une note renvoyée deux fois (coupure réseau) n'est enregistrée qu'une fois.
create table public.assembly_session_notes (
  id             uuid primary key default gen_random_uuid(),
  assembly_id    uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  client_key     text not null check (client_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  agenda_item_id uuid references public.assembly_agenda_items (id) on delete set null,
  body           text not null check (length(body) between 1 and 20000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  author_email   text,
  unique (assembly_id, client_key)
);
create index assembly_session_notes_idx on public.assembly_session_notes (assembly_id, created_at);

-- Votes à main levée et à bulletin papier (totaux saisis par le scrutateur).
-- counts / voices_total / majority : photographie prise à l'ouverture, figée.
create table public.assembly_votes (
  id                      uuid primary key default gen_random_uuid(),
  assembly_id             uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  resolution_id           uuid not null references public.assemblee_resolutions (id) on delete cascade,
  mode                    text not null check (mode in ('show_of_hands', 'secret_paper')),
  status                  text not null default 'open' check (status in ('open', 'closed', 'voided')),
  category                text not null,
  majority                jsonb not null,        -- règle de majorité appliquée (copie)
  counts                  jsonb not null,        -- présents, représentés, quorum à l'ouverture
  voices_total            int not null check (voices_total >= 0),
  opened_at               timestamptz not null,
  opened_by_email         text,
  votes_for               int check (votes_for >= 0),
  votes_against           int check (votes_against >= 0),
  abstentions             int check (abstentions >= 0),
  blanks                  int not null default 0 check (blanks >= 0),
  totals_entered_at       timestamptz,
  totals_entered_by_email text,
  casting_vote            text check (casting_vote in ('for', 'against')),
  result                  jsonb,
  adopted                 boolean,
  closed_at               timestamptz,
  closed_by_email         text,
  voided_at               timestamptz,
  voided_by_email         text,
  void_reason             text,
  -- Une voix ne s'exprime qu'une fois : les totaux ne dépassent jamais les voix
  check (coalesce(votes_for, 0) + coalesce(votes_against, 0) + coalesce(abstentions, 0) + blanks
         <= voices_total),
  check (status <> 'closed'
         or (votes_for is not null and votes_against is not null and abstentions is not null
             and adopted is not null and closed_at is not null and result is not null)),
  check ((status = 'voided') = (voided_at is not null))
);
-- Un seul vote valable (ouvert ou clos) par résolution, et un seul vote
-- ouvert à la fois dans l'assemblée.
create unique index assembly_votes_one_per_resolution
  on public.assembly_votes (resolution_id) where status in ('open', 'closed');
create unique index assembly_votes_one_open
  on public.assembly_votes (assembly_id) where status = 'open';
create index assembly_votes_assembly_idx on public.assembly_votes (assembly_id, opened_at);

-- Journal : nouvelles actions du lot 3 (jamais de token, jamais un bulletin).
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
    'agenda_item_current', 'vote_open', 'vote_totals', 'vote_close', 'vote_void'));

-- ── 2. Verrouillage ─────────────────────────────────────────────────────────
alter table public.assembly_session_roles    enable row level security;
alter table public.assembly_presence_periods enable row level security;
alter table public.assembly_sessions         enable row level security;
alter table public.assembly_session_notes    enable row level security;
alter table public.assembly_votes            enable row level security;

revoke all on public.assembly_session_roles, public.assembly_presence_periods,
  public.assembly_sessions, public.assembly_session_notes, public.assembly_votes
  from public, anon, authenticated;

-- ── 3. Gardes ───────────────────────────────────────────────────────────────

-- Votes : la photographie d'ouverture est figée ; un vote clos ou annulé ne
-- change plus (seul passage permis : clos → annulé, sans toucher aux chiffres).
-- Suppression : seulement lors de la purge d'une assemblée de test.
create function public.assembly_vote_guard()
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
  if old.status = 'voided' then raise exception 'append_only'; end if;
  if old.status = 'closed' then
    if new.status <> 'voided'
       or (new.votes_for, new.votes_against, new.abstentions, new.blanks, new.casting_vote,
           new.result, new.adopted, new.closed_at, new.closed_by_email, new.totals_entered_at)
          is distinct from
          (old.votes_for, old.votes_against, old.abstentions, old.blanks, old.casting_vote,
           old.result, old.adopted, old.closed_at, old.closed_by_email, old.totals_entered_at) then
      raise exception 'append_only';
    end if;
  end if;
  return new;
end;
$$;
create trigger assembly_vote_guard before update or delete on public.assembly_votes
  for each row execute function public.assembly_vote_guard();

-- Émargement : une période ne change que pour recevoir son heure de départ.
create function public.assembly_presence_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.departed_at is not null
     or (new.id, new.assembly_id, new.member_id, new.mode, new.arrived_at, new.identity_confirmed,
         new.entered_at, new.entered_by_email)
        is distinct from
        (old.id, old.assembly_id, old.member_id, old.mode, old.arrived_at, old.identity_confirmed,
         old.entered_at, old.entered_by_email) then
    raise exception 'append_only';
  end if;
  return new;
end;
$$;
create trigger assembly_presence_guard before update on public.assembly_presence_periods
  for each row execute function public.assembly_presence_guard();

-- ── 4. Fonctions internes (non appelables depuis l'API) ─────────────────────

-- E-mail du compte connecté, en minuscules
create function public.assembly_my_email()
returns text language sql stable set search_path = '' as $$
  select lower(btrim(auth.jwt() ->> 'email'));
$$;

-- Le compte connecté a-t-il l'un de ces rôles de séance ? (admin : toujours)
create function public.assembly_session_can(p_assembly_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or exists (select 1 from public.assembly_session_roles r
                  where r.assembly_id = p_assembly_id and r.role = any (p_roles)
                    and r.account_email is not null
                    and r.account_email = public.assembly_my_email());
$$;

create function public.assembly_session_require(p_assembly_id uuid, p_roles text[])
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.assembly_session_can(p_assembly_id, p_roles) then raise exception 'forbidden'; end if;
end;
$$;

-- Lecture du mode séance : staff (admin + bureau) ou tout rôle de séance
create function public.assembly_session_require_reader(p_assembly_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.is_staff()
          or public.assembly_session_can(p_assembly_id, array['chair', 'secretary', 'teller'])) then
    raise exception 'forbidden';
  end if;
end;
$$;

-- Heure saisie : jamais dans le futur ; plus de 2 h en arrière = admin
-- seulement (saisie après coup d'une séance tenue sur papier).
create function public.assembly_session_check_time(p_at timestamptz)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_at > now() + interval '2 minutes' then raise exception 'time_in_future'; end if;
  if not public.is_admin() and p_at < now() - interval '2 hours' then raise exception 'time_too_old'; end if;
end;
$$;

-- Membres présents à l'instant p_at (inscrits et éligibles à cette assemblée)
create function public.assembly_present_members(p_assembly_id uuid, p_at timestamptz)
returns table (member_id text, mode text)
language sql
stable
set search_path = ''
as $$
  select distinct on (p.member_id) p.member_id, p.mode
    from public.assembly_presence_periods p
    join public.assembly_eligibility e
      on e.assembly_id = p.assembly_id and e.member_id = p.member_id and e.eligible
   where p.assembly_id = p_assembly_id
     and p.arrived_at <= p_at
     and (p.departed_at is null or p.departed_at > p_at)
   order by p.member_id, p.arrived_at desc;
$$;

-- Membres venus au moins une fois (arrivée ≤ p_at), même repartis depuis.
-- Sert à neutraliser définitivement la procuration d'un mandant venu.
create function public.assembly_attended_members(p_assembly_id uuid, p_at timestamptz)
returns table (member_id text)
language sql
stable
set search_path = ''
as $$
  select distinct p.member_id
    from public.assembly_presence_periods p
   where p.assembly_id = p_assembly_id and p.arrived_at <= p_at;
$$;

-- Procurations valables à l'instant p_at (enregistrées avant, pas encore
-- terminées à ce moment-là)
create function public.assembly_valid_proxies(p_assembly_id uuid, p_at timestamptz)
returns table (proxy_id uuid, grantor_id text, holder_id text)
language sql
stable
set search_path = ''
as $$
  select x.id, x.grantor_id, x.holder_id
    from public.proxies x
   where x.assembly_id = p_assembly_id
     and x.entered_at <= p_at
     and (x.status = 'active' or (x.ended_at is not null and x.ended_at > p_at));
$$;

-- Présents, représentés, voix et quorum à l'instant p_at.
-- Voix : 1 par présent + ses procurations valables. Procuration neutralisée dès
-- que le mandant a été présent (décision du Bureau : s'il repart, elle ne revit
-- pas) ; inutilisable si le mandataire est absent.
-- Quorum : (base × num) / den arrondi au supérieur, en entiers ; les
-- représentés ne comptent que si le paramètre « représentés dans le quorum »
-- vaut oui. En 2e convocation, aucun quorum n'est exigé (Statuts, art. 11).
create function public.assembly_session_counts(p_assembly_id uuid, p_at timestamptz)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_base int;
  v_onsite int;
  v_online int;
  v_present int;
  v_repr int;
  v_neutral int;
  v_unusable int;
  v_num int;
  v_den int;
  v_required int;
  v_rule boolean;
  v_second boolean;
  v_counted int;
  v_reached boolean;
  v_text text;
begin
  select count(*) filter (where e.eligible) into v_base
    from public.assembly_eligibility e where e.assembly_id = p_assembly_id;

  select count(*) filter (where pm.mode = 'onsite'), count(*) filter (where pm.mode = 'online'), count(*)
    into v_onsite, v_online, v_present
    from public.assembly_present_members(p_assembly_id, p_at) pm;

  select count(*) filter (where g.member_id is null and h.member_id is not null),
         count(*) filter (where g.member_id is not null),
         count(*) filter (where g.member_id is null and h.member_id is null)
    into v_repr, v_neutral, v_unusable
    from public.assembly_valid_proxies(p_assembly_id, p_at) v
    left join public.assembly_attended_members(p_assembly_id, p_at) g on g.member_id = v.grantor_id
    left join public.assembly_present_members(p_assembly_id, p_at) h on h.member_id = v.holder_id;

  select (r.thresholds -> 'quorum' ->> 'num')::int, (r.thresholds -> 'quorum' ->> 'den')::int,
         r.represented_in_quorum
    into v_num, v_den, v_rule
    from public.assembly_rules r where r.assembly_id = p_assembly_id;
  select m.second_of is not null into v_second from public.assembly_meta m where m.assembly_id = p_assembly_id;

  v_required := case when v_num is null or v_den is null or v_den <= 0 then null
                     else (v_base * v_num + v_den - 1) / v_den end;
  v_counted := v_present + case when v_rule then v_repr else 0 end;
  v_reached := coalesce(v_second, false)
               or (v_required is not null and v_rule is not null and v_counted >= v_required);

  v_text := case
    when v_second then format(
      'Deuxième convocation : l''assemblée délibère valablement quel que soit le nombre de présents. Présents : %s, représentés : %s.',
      v_present, v_repr)
    when v_rule is null then
      'Quorum non calculable : le paramètre « les représentés comptent-ils dans le quorum ? » n''est pas tranché.'
    when v_required is null then
      'Quorum non calculable : la fraction du quorum n''est pas définie dans les règles.'
    else format('Quorum %s : %s présent(s)%s, soit %s, pour %s requis (%s/%s de %s membres actifs, arrondi au supérieur).',
      case when v_reached then 'atteint' else 'non atteint' end,
      v_present,
      case when v_rule then format(' + %s représenté(s)', v_repr) else ' (représentés non comptés)' end,
      v_counted, v_required, v_num, v_den, v_base)
  end;

  return jsonb_build_object(
    'at', p_at, 'base', v_base, 'present', v_present, 'onsite', v_onsite, 'online', v_online,
    'represented', v_repr, 'neutralized', v_neutral, 'unusable', v_unusable,
    'voices', v_present + v_repr,
    'quorum_num', v_num, 'quorum_den', v_den, 'required', v_required,
    'represented_in_quorum', v_rule, 'counted', v_counted,
    'second_convocation', coalesce(v_second, false), 'reached', v_reached,
    'explanation', v_text);
end;
$$;

-- Voix appelées à voter pour une règle de majorité donnée. Si les textes
-- excluent les représentés du calcul des « présents » (paramètre 3 = non),
-- les procurations ne votent pas sur ces résolutions : base et voix restent
-- cohérentes (on ne compte pas des voix exclues de la base).
create function public.assembly_vote_voices(p_majority jsonb, p_repr_in_fraction boolean, p_counts jsonb)
returns int
language sql
immutable
set search_path = ''
as $$
  select (p_counts ->> 'present')::int
       + case when p_majority ->> 'kind' = 'fraction'
               and p_majority ->> 'base' in ('present', 'active_present')
               and p_repr_in_fraction is false
              then 0 else (p_counts ->> 'represented')::int end;
$$;

-- Résultat d'un vote, calculé en entiers (aucun arrondi), avec une phrase.
--   simple   : abstentions/blancs hors base → adoptée si pour > contre ;
--              dans la base → adoptée si pour × 2 > pour + contre + abst + blancs.
--              Égalité pour = contre : voix prépondérante si la règle la prévoit.
--   fraction : adoptée si pour × den ≥ num × base, base = membres actifs ou
--              présents (+ représentés selon le paramètre 3).
create function public.assembly_vote_outcome(p_majority jsonb, p_abst_in_base boolean,
  p_repr_in_fraction boolean, p_counts jsonb, p_for int, p_against int, p_abst int, p_blank int,
  p_casting text)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_kind text := p_majority ->> 'kind';
  v_for int := coalesce(p_for, 0);
  v_against int := coalesce(p_against, 0);
  v_others int := coalesce(p_abst, 0) + coalesce(p_blank, 0);
  v_tally text;
  v_base int;
  v_required int;
  v_num int;
  v_den int;
  v_label text;
  v_adopted boolean;
  v_tie boolean;
  v_casting_used boolean := false;
  v_text text;
begin
  v_tally := format('%s pour, %s contre, %s abstention(s)%s', v_for, v_against, coalesce(p_abst, 0),
                    case when coalesce(p_blank, 0) > 0 then format(', %s blanc(s) ou nul(s)', p_blank) else '' end);

  if v_kind = 'simple' then
    if p_abst_in_base is null then raise exception 'rules_incomplete'; end if;
    if p_abst_in_base then
      v_base := v_for + v_against + v_others;
      v_adopted := v_for * 2 > v_base;
      v_tie := v_for = v_against and v_others = 0 and v_for > 0;
      v_label := 'des votants (abstentions et blancs comptés dans la base)';
    else
      v_base := v_for + v_against;
      v_adopted := v_for > v_against;
      v_tie := v_for = v_against and v_for > 0;
      v_label := 'des suffrages exprimés (abstentions et blancs non comptés)';
    end if;
    v_required := v_base / 2 + 1;

    if v_tie then
      if coalesce((p_majority ->> 'casting_vote')::boolean, false) then
        if p_casting is null then
          return jsonb_build_object('adopted', null, 'needs_casting', true, 'base', v_base,
            'required', v_required, 'tally', v_tally,
            'explanation', format('Égalité (%s) : indiquer le sens de la voix prépondérante du Président.', v_tally));
        end if;
        v_adopted := p_casting = 'for';
        v_casting_used := true;
        v_text := format('%s : %s ; égalité départagée par la voix prépondérante du Président (%s).',
          case when v_adopted then 'Adoptée' else 'Rejetée' end, v_tally,
          case when p_casting = 'for' then 'pour' else 'contre' end);
      else
        v_adopted := false;
        v_text := format('Rejetée : %s ; égalité, sans voix prépondérante prévue par les règles.', v_tally);
      end if;
    elsif v_base = 0 then
      v_adopted := false;
      v_text := format('Rejetée : %s ; aucun suffrage pris en compte.', v_tally);
    else
      v_text := format('%s : %s ; majorité simple %s : il fallait au moins %s voix pour sur %s.',
        case when v_adopted then 'Adoptée' else 'Rejetée' end, v_tally, v_label, v_required, v_base);
    end if;

  elsif v_kind = 'fraction' then
    v_num := (p_majority ->> 'num')::int;
    v_den := (p_majority ->> 'den')::int;
    if v_num is null or v_den is null or v_den <= 0 then raise exception 'majority_undefined'; end if;
    if p_majority ->> 'base' = 'active_members' then
      v_base := (p_counts ->> 'base')::int;
      v_label := 'membres actifs';
    elsif p_majority ->> 'base' in ('present', 'active_present') then
      if p_repr_in_fraction is null then raise exception 'rules_incomplete'; end if;
      v_base := (p_counts ->> 'present')::int
              + case when p_repr_in_fraction then (p_counts ->> 'represented')::int else 0 end;
      v_label := case when p_repr_in_fraction then 'présents et représentés'
                      else 'présents (représentés non comptés)' end;
    else
      raise exception 'majority_undefined';
    end if;
    v_required := (v_base * v_num + v_den - 1) / v_den;
    v_adopted := v_base > 0 and v_for * v_den >= v_num * v_base;
    v_text := format('%s : %s ; il fallait au moins %s voix pour, soit %s/%s de %s %s.',
      case when v_adopted then 'Adoptée' else 'Rejetée' end, v_tally, v_required, v_num, v_den, v_base, v_label);

  else
    raise exception 'majority_undefined';
  end if;

  return jsonb_build_object('adopted', v_adopted, 'needs_casting', false, 'casting_used', v_casting_used,
    'base', v_base, 'required', v_required, 'tally', v_tally, 'explanation', v_text);
end;
$$;

-- ── 5. Bureau de séance (admin) ─────────────────────────────────────────────

create function public.assembly_admin_set_session_role(p_assembly_id uuid, p_role text,
  p_person_name text, p_member_id text default null, p_account_email text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_name text := btrim(coalesce(p_person_name, ''));
  v_email text := nullif(lower(btrim(coalesce(p_account_email, ''))), '');
  v_id uuid;
begin
  perform public.assembly_require_admin();
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status in ('minutes_signed', 'archived') then raise exception 'session_locked'; end if;
  if p_role not in ('chair', 'secretary', 'teller') then raise exception 'invalid_role'; end if;
  if p_member_id is not null then
    select coalesce(nullif(v_name, ''), m.nom) into v_name from public.members m where m.id = p_member_id;
    if not found then raise exception 'not_found'; end if;
  end if;
  if length(v_name) < 2 then raise exception 'name_required'; end if;

  insert into public.assembly_session_roles (assembly_id, role, member_id, person_name, account_email, created_by_email)
  values (p_assembly_id, p_role, p_member_id, v_name, v_email, public.assembly_my_email())
  returning id into v_id;

  -- Le journal garde le rôle et le nom (pas d'adresse e-mail)
  perform public.assembly_log(p_assembly_id, 'session_role_set',
    jsonb_build_object('role', p_role, 'person_name', v_name, 'with_account', v_email is not null));
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create function public.assembly_admin_remove_session_role(p_role_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r public.assembly_session_roles;
  v_status text;
begin
  perform public.assembly_require_admin();
  select * into r from public.assembly_session_roles where id = p_role_id;
  if not found then raise exception 'not_found'; end if;
  select status into v_status from public.assembly_meta where assembly_id = r.assembly_id;
  if v_status in ('minutes_signed', 'archived') then raise exception 'session_locked'; end if;
  delete from public.assembly_session_roles where id = p_role_id;
  perform public.assembly_log(r.assembly_id, 'session_role_remove',
    jsonb_build_object('role', r.role, 'person_name', r.person_name));
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 6. Émargement (admin ou secrétaire de séance) ──────────────────────────

-- Pointer un membre : sur place, ou en ligne (identité confirmée à l'appel).
-- Un membre déjà pointé dans l'autre mode change de mode (fin de la période
-- précédente). p_at : heure réelle d'arrivée (saisie après coup possible).
create function public.assembly_session_check_in(p_assembly_id uuid, p_member_id text, p_mode text,
  p_identity_confirmed boolean default false, p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_status text;
  v_open public.assembly_presence_periods;
  v_switched boolean := false;
begin
  perform public.assembly_session_require(p_assembly_id, array['secretary']);
  perform public.assembly_session_check_time(v_at);
  -- Verrou sur l'assemblée : pointages et ouverture de vote ne se croisent pas
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id for update;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status not in ('convened', 'open') then raise exception 'session_not_running'; end if;
  if p_mode not in ('onsite', 'online') then raise exception 'invalid_mode'; end if;
  if p_mode = 'online' and not coalesce(p_identity_confirmed, false) then
    raise exception 'identity_not_confirmed';
  end if;
  if not exists (select 1 from public.assembly_eligibility
                  where assembly_id = p_assembly_id and member_id = p_member_id and eligible) then
    raise exception 'not_listed';
  end if;
  -- Saisie après coup : pas de chevauchement avec une période déjà enregistrée
  if exists (select 1 from public.assembly_presence_periods
              where assembly_id = p_assembly_id and member_id = p_member_id
                and (arrived_at > v_at or (departed_at is not null and departed_at > v_at))) then
    raise exception 'presence_overlap';
  end if;

  select * into v_open from public.assembly_presence_periods
   where assembly_id = p_assembly_id and member_id = p_member_id and departed_at is null
   for update;
  if found then
    if v_open.mode = p_mode then
      return jsonb_build_object('ok', true, 'unchanged', true);
    end if;
    update public.assembly_presence_periods
       set departed_at = v_at, departed_by_email = public.assembly_my_email()
     where id = v_open.id;
    v_switched := true;
  end if;

  insert into public.assembly_presence_periods
    (assembly_id, member_id, mode, arrived_at, identity_confirmed, entered_by_email)
  values (p_assembly_id, p_member_id, p_mode, v_at, p_mode = 'online' or coalesce(p_identity_confirmed, false),
          public.assembly_my_email());

  -- Pointage du module Procurations tenu à jour (même sens des valeurs)
  insert into public.assembly_attendance (assembly_id, member_id, status, updated_at, updated_by_email)
  values (p_assembly_id, p_member_id, p_mode, now(), public.assembly_my_email())
  on conflict (assembly_id, member_id)
  do update set status = excluded.status, updated_at = now(), updated_by_email = excluded.updated_by_email;

  perform public.assembly_log(p_assembly_id, 'presence_in',
    jsonb_build_object('member_id', p_member_id, 'mode', p_mode, 'at', v_at, 'switched', v_switched));
  return jsonb_build_object('ok', true, 'switched', v_switched);
end;
$$;

-- Enregistrer le départ d'un membre (sa voix et ses procurations ne comptent plus)
create function public.assembly_session_check_out(p_assembly_id uuid, p_member_id text,
  p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_status text;
  v_open public.assembly_presence_periods;
begin
  perform public.assembly_session_require(p_assembly_id, array['secretary']);
  perform public.assembly_session_check_time(v_at);
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id for update;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status not in ('convened', 'open') then raise exception 'session_not_running'; end if;

  select * into v_open from public.assembly_presence_periods
   where assembly_id = p_assembly_id and member_id = p_member_id and departed_at is null
   for update;
  if not found then raise exception 'not_present'; end if;
  if v_at < v_open.arrived_at then raise exception 'presence_overlap'; end if;

  update public.assembly_presence_periods
     set departed_at = v_at, departed_by_email = public.assembly_my_email()
   where id = v_open.id;
  update public.assembly_attendance
     set status = 'absent', updated_at = now(), updated_by_email = public.assembly_my_email()
   where assembly_id = p_assembly_id and member_id = p_member_id;

  perform public.assembly_log(p_assembly_id, 'presence_out',
    jsonb_build_object('member_id', p_member_id, 'at', v_at));
  return jsonb_build_object('ok', true);
end;
$$;

-- Annuler un pointage fait par erreur (dernière période du membre). Refusé si
-- la séance a été ouverte ou un vote ouvert depuis cette arrivée : les chiffres
-- déjà photographiés ne doivent pas changer. Il faut alors noter un départ.
create function public.assembly_session_cancel_presence(p_assembly_id uuid, p_member_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_last public.assembly_presence_periods;
  v_prev public.assembly_presence_periods;
begin
  perform public.assembly_session_require(p_assembly_id, array['secretary']);
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id for update;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status not in ('convened', 'open') then raise exception 'session_not_running'; end if;

  select * into v_last from public.assembly_presence_periods
   where assembly_id = p_assembly_id and member_id = p_member_id
   order by arrived_at desc limit 1;
  if not found then raise exception 'not_present'; end if;

  if exists (select 1 from public.assembly_sessions s
              where s.assembly_id = p_assembly_id and s.opened_at >= v_last.arrived_at)
     or exists (select 1 from public.assembly_votes v
                 where v.assembly_id = p_assembly_id and v.status <> 'voided'
                   and v.opened_at >= v_last.arrived_at) then
    raise exception 'presence_already_counted';
  end if;

  delete from public.assembly_presence_periods where id = v_last.id;

  -- Pointage Procurations : remis à l'état de la période précédente, ou retiré
  select * into v_prev from public.assembly_presence_periods
   where assembly_id = p_assembly_id and member_id = p_member_id
   order by arrived_at desc limit 1;
  if found then
    update public.assembly_attendance
       set status = case when v_prev.departed_at is null then v_prev.mode else 'absent' end,
           updated_at = now(), updated_by_email = public.assembly_my_email()
     where assembly_id = p_assembly_id and member_id = p_member_id;
  else
    delete from public.assembly_attendance where assembly_id = p_assembly_id and member_id = p_member_id;
  end if;

  perform public.assembly_log(p_assembly_id, 'presence_cancel',
    jsonb_build_object('member_id', p_member_id, 'arrived_at', v_last.arrived_at, 'mode', v_last.mode));
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 7. Ouverture, carence, clôture (admin) ──────────────────────────────────

-- Ouvrir la séance : règles validées et complètes, procurations configurées,
-- quorum atteint à l'instant p_at. Sinon : refus motivé (avec les chiffres).
create function public.assembly_admin_open_session(p_assembly_id uuid, p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_meta public.assembly_meta;
  v_validated timestamptz;
  v_counts jsonb;
begin
  perform public.assembly_require_admin();
  perform public.assembly_session_check_time(v_at);
  select * into v_meta from public.assembly_meta where assembly_id = p_assembly_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_meta.status = 'open' then return jsonb_build_object('ok', true, 'unchanged', true); end if;
  if v_meta.status <> 'convened' then raise exception 'not_convened'; end if;
  if not exists (select 1 from public.assembly_proxy_settings where assembly_id = p_assembly_id) then
    return jsonb_build_object('ok', false, 'code', 'PROXY_NOT_CONFIGURED');
  end if;
  select validated_at into v_validated from public.assembly_rules where assembly_id = p_assembly_id;
  if v_validated is null then return jsonb_build_object('ok', false, 'code', 'RULES_NOT_VALIDATED'); end if;
  if cardinality(public.assembly_rules_missing(p_assembly_id)) > 0 then
    return jsonb_build_object('ok', false, 'code', 'RULES_INCOMPLETE',
      'missing', to_jsonb(public.assembly_rules_missing(p_assembly_id)));
  end if;
  if exists (select 1 from public.assembly_sessions where assembly_id = p_assembly_id and outcome = 'no_quorum') then
    raise exception 'no_quorum_recorded';
  end if;

  v_counts := public.assembly_session_counts(p_assembly_id, v_at);
  if not (v_counts ->> 'reached')::boolean then
    return jsonb_build_object('ok', false, 'code', 'QUORUM_NOT_REACHED', 'counts', v_counts);
  end if;

  insert into public.assembly_sessions (assembly_id, outcome, opened_at, opened_by_email, opening_counts)
  values (p_assembly_id, 'held', v_at, public.assembly_my_email(), v_counts)
  on conflict (assembly_id) do update
     set outcome = 'held', opened_at = excluded.opened_at, opened_by_email = excluded.opened_by_email,
         opening_counts = excluded.opening_counts, closed_at = null, closed_by_email = null,
         closing_counts = null, updated_at = now();

  update public.assembly_meta set status = 'open' where assembly_id = p_assembly_id;
  perform public.assembly_log(p_assembly_id, 'status_change', jsonb_build_object('from', 'convened', 'to', 'open'));
  perform public.assembly_log(p_assembly_id, 'session_open', jsonb_build_object('at', v_at,
    'present', v_counts -> 'present', 'represented', v_counts -> 'represented',
    'required', v_counts -> 'required', 'reached', v_counts -> 'reached'));
  return jsonb_build_object('ok', true, 'counts', v_counts);
end;
$$;

-- Constat de carence : quorum non atteint à l'instant p_at. L'assemblée passe
-- au statut « close » et une 2e assemblée est créée (brouillon), au plus
-- tard second_convocation_max_days jours après, avec le même ordre du jour,
-- les mêmes résolutions et une copie des règles (à revalider par un admin).
-- Les procurations ne sont PAS recopiées : la 2e assemblée se configure dans
-- le module Procurations.
create function public.assembly_admin_record_no_quorum(p_assembly_id uuid,
  p_second_date date default null, p_second_time text default null, p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_meta public.assembly_meta;
  v_rules public.assembly_rules;
  v_first public.assemblees;
  v_counts jsonb;
  v_date date;
  v_max int;
  v_new uuid;
  v_item record;
  v_item_id uuid;
  v_map jsonb := '{}'::jsonb;
begin
  perform public.assembly_require_admin();
  perform public.assembly_session_check_time(v_at);
  select * into v_meta from public.assembly_meta where assembly_id = p_assembly_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_meta.status <> 'convened' then raise exception 'not_convened'; end if;
  if v_meta.second_of is not null then raise exception 'second_convocation_needs_no_quorum'; end if;
  if not exists (select 1 from public.assembly_proxy_settings where assembly_id = p_assembly_id) then
    raise exception 'proxy_not_configured';
  end if;
  select * into v_rules from public.assembly_rules where assembly_id = p_assembly_id;
  if v_rules.represented_in_quorum is null then raise exception 'rules_incomplete'; end if;

  v_counts := public.assembly_session_counts(p_assembly_id, v_at);
  if (v_counts ->> 'reached')::boolean then raise exception 'quorum_reached'; end if;

  select * into v_first from public.assemblees where id = p_assembly_id;
  v_date := coalesce(p_second_date, v_meta.fallback_date);
  if v_date is null then raise exception 'second_date_required'; end if;
  v_max := coalesce((v_rules.thresholds ->> 'second_convocation_max_days')::int, 15);
  if v_date <= v_first.date then raise exception 'second_date_invalid'; end if;
  if v_date - v_first.date > v_max then raise exception 'second_date_too_late'; end if;
  if p_second_time is not null and p_second_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'invalid_time';
  end if;

  -- 2e assemblée : nouvelle fiche (ajout), même type, lieu et ordre du jour
  insert into public.assemblees (titre, type, date, heure, lieu, statut, ordre_du_jour)
  values (left(v_first.titre, 180) || ' — 2e convocation', v_first.type, v_date,
          coalesce(p_second_time, v_first.heure), v_first.lieu, 'planifiee', v_first.ordre_du_jour)
  returning id into v_new;

  insert into public.assembly_meta (assembly_id, visio_url, special_convocation, is_test, second_of)
  values (v_new, v_meta.visio_url, v_meta.special_convocation, v_meta.is_test, p_assembly_id);

  -- Copie des règles, NON validées : l'admin les relit et les valide
  insert into public.assembly_rules (assembly_id, texts_version, rules, thresholds, represented_in_quorum,
    abstentions_in_base, represented_in_two_thirds, secret_casting_vote, active_members_definition)
  values (v_new, v_rules.texts_version, v_rules.rules, v_rules.thresholds, v_rules.represented_in_quorum,
    v_rules.abstentions_in_base, v_rules.represented_in_two_thirds, v_rules.secret_casting_vote,
    v_rules.active_members_definition);

  insert into public.assembly_tasks (assembly_id, template_id, offset_days, title, due_date, is_legal_deadline, sort)
  select v_new, t.id, t.offset_days, t.title, v_date + t.offset_days, t.is_legal_deadline, t.sort
    from public.assembly_task_templates t where t.active;

  -- Même ordre du jour (correspondance ancien point → nouveau point)
  for v_item in select * from public.assembly_agenda_items where assembly_id = p_assembly_id order by position loop
    insert into public.assembly_agenda_items (assembly_id, position, title, duration_min, speaker, notes)
    values (v_new, v_item.position, v_item.title, v_item.duration_min, v_item.speaker, v_item.notes)
    returning id into v_item_id;
    v_map := v_map || jsonb_build_object(v_item.id::text, v_item_id);
  end loop;

  -- Mêmes résolutions, même texte exact
  insert into public.assemblee_resolutions (assemblee_id, numero, libelle, text_exact, category, vote_mode, agenda_item_id)
  select v_new, r.numero, r.libelle, r.text_exact, r.category, r.vote_mode,
         case when r.agenda_item_id is null then null else (v_map ->> r.agenda_item_id::text)::uuid end
    from public.assemblee_resolutions r where r.assemblee_id = p_assembly_id;

  insert into public.assembly_sessions (assembly_id, outcome, no_quorum_at, no_quorum_by_email,
    no_quorum_counts, second_assembly_id)
  values (p_assembly_id, 'no_quorum', v_at, public.assembly_my_email(), v_counts, v_new);

  update public.assembly_meta set status = 'closed' where assembly_id = p_assembly_id;

  perform public.assembly_log(p_assembly_id, 'no_quorum', jsonb_build_object('at', v_at,
    'present', v_counts -> 'present', 'represented', v_counts -> 'represented',
    'required', v_counts -> 'required', 'second_assembly_id', v_new, 'second_date', v_date));
  perform public.assembly_log(p_assembly_id, 'status_change', jsonb_build_object('from', 'convened', 'to', 'closed'));
  perform public.assembly_log(v_new, 'second_convocation', jsonb_build_object('first_assembly_id', p_assembly_id));
  perform public.assembly_log(v_new, 'init', jsonb_build_object('is_test', v_meta.is_test, 'second_of', p_assembly_id));

  return jsonb_build_object('ok', true, 'second_assembly_id', v_new, 'second_date', v_date, 'counts', v_counts);
end;
$$;

-- Clore la séance (aucun vote ouvert). Statut → « close ».
create function public.assembly_admin_close_session(p_assembly_id uuid, p_at timestamptz default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := coalesce(p_at, now());
  v_status text;
  v_counts jsonb;
begin
  perform public.assembly_require_admin();
  perform public.assembly_session_check_time(v_at);
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id for update;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status <> 'open' then raise exception 'session_not_open'; end if;
  if exists (select 1 from public.assembly_votes where assembly_id = p_assembly_id and status = 'open') then
    raise exception 'vote_still_open';
  end if;
  if v_at < (select opened_at from public.assembly_sessions where assembly_id = p_assembly_id) then
    raise exception 'time_before_opening';
  end if;
  v_counts := public.assembly_session_counts(p_assembly_id, v_at);
  update public.assembly_sessions
     set closed_at = v_at, closed_by_email = public.assembly_my_email(), closing_counts = v_counts,
         current_item_id = null, current_item_started_at = null, updated_at = now()
   where assembly_id = p_assembly_id;
  update public.assembly_meta set status = 'closed' where assembly_id = p_assembly_id;
  perform public.assembly_log(p_assembly_id, 'status_change', jsonb_build_object('from', 'open', 'to', 'closed'));
  perform public.assembly_log(p_assembly_id, 'session_close', jsonb_build_object('at', v_at));
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 8. Déroulé : point en cours et notes ────────────────────────────────────

create function public.assembly_session_set_item(p_assembly_id uuid, p_item_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform public.assembly_session_require(p_assembly_id, array['secretary', 'chair']);
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id;
  if v_status <> 'open' then raise exception 'session_not_open'; end if;
  if p_item_id is not null and not exists (select 1 from public.assembly_agenda_items
                                            where id = p_item_id and assembly_id = p_assembly_id) then
    raise exception 'not_found';
  end if;
  update public.assembly_sessions
     set current_item_id = p_item_id,
         current_item_started_at = case when p_item_id is null then null else now() end,
         updated_at = now()
   where assembly_id = p_assembly_id;
  perform public.assembly_log(p_assembly_id, 'agenda_item_current', jsonb_build_object('item_id', p_item_id));
  return jsonb_build_object('ok', true, 'started_at', case when p_item_id is null then null else now() end);
end;
$$;

-- Enregistrer une note (création ou mise à jour par client_key). Corps vide =
-- suppression. Modifiable jusqu'à la signature du PV.
create function public.assembly_session_save_note(p_assembly_id uuid, p_client_key text,
  p_body text, p_item_id uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_row public.assembly_session_notes;
begin
  perform public.assembly_session_require(p_assembly_id, array['secretary']);
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status not in ('convened', 'open', 'closed') then raise exception 'session_locked'; end if;
  if p_item_id is not null and not exists (select 1 from public.assembly_agenda_items
                                            where id = p_item_id and assembly_id = p_assembly_id) then
    raise exception 'not_found';
  end if;
  if coalesce(btrim(p_body), '') = '' then
    delete from public.assembly_session_notes where assembly_id = p_assembly_id and client_key = p_client_key;
    return jsonb_build_object('ok', true, 'deleted', true);
  end if;
  if length(p_body) > 20000 then raise exception 'note_too_long'; end if;
  insert into public.assembly_session_notes (assembly_id, client_key, agenda_item_id, body, author_email)
  values (p_assembly_id, p_client_key, p_item_id, p_body, public.assembly_my_email())
  on conflict (assembly_id, client_key) do update
     set body = excluded.body, agenda_item_id = excluded.agenda_item_id, updated_at = now()
  returning * into v_row;
  return jsonb_build_object('ok', true, 'id', v_row.id, 'created_at', v_row.created_at, 'updated_at', v_row.updated_at);
end;
$$;

-- ── 9. Votes à main levée et à bulletin papier ──────────────────────────────

-- Ouvrir un vote (admin). Quorum revérifié. Mode : celui de la résolution, ou
-- le papier si elle était prévue en électronique (lot 4 non livré). Un vote
-- secret reste secret : jamais de main levée pour une résolution secrète.
create function public.assembly_admin_open_vote(p_resolution_id uuid, p_mode text default null,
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

  v_mode := coalesce(p_mode, case r.vote_mode
                               when 'show_of_hands' then 'show_of_hands'
                               when 'secret_paper' then 'secret_paper'
                               when 'electronic_secret' then 'secret_paper'
                               else null end);
  if v_mode is null then raise exception 'mode_required'; end if;
  if v_mode not in ('show_of_hands', 'secret_paper') then raise exception 'electronic_not_available'; end if;
  if r.vote_mode in ('secret_paper', 'electronic_secret') and v_mode <> 'secret_paper' then
    raise exception 'secret_vote_required';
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

  insert into public.assembly_votes (assembly_id, resolution_id, mode, category, majority, counts,
    voices_total, opened_at, opened_by_email)
  values (r.assemblee_id, r.id, v_mode, r.category, v_majority, v_counts, v_voices, v_at, public.assembly_my_email())
  returning id into v_id;

  perform public.assembly_log(r.assemblee_id, 'vote_open', jsonb_build_object('vote_id', v_id,
    'numero', r.numero, 'mode', v_mode, 'voices', v_voices, 'at', v_at));
  return jsonb_build_object('ok', true, 'vote_id', v_id, 'voices', v_voices, 'counts', v_counts);
end;
$$;

-- Saisir (ou corriger) les totaux d'un vote ouvert : admin ou scrutateur.
-- Renvoie l'aperçu du résultat, sans clore le vote.
create function public.assembly_session_enter_totals(p_vote_id uuid, p_for int, p_against int,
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

-- Clore un vote (admin) : résultat calculé et figé, reporté sur la résolution.
-- Égalité avec voix prépondérante : p_casting ('for' | 'against') obligatoire.
create function public.assembly_admin_close_vote(p_vote_id uuid, p_casting text default null)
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
begin
  perform public.assembly_require_admin();
  select * into v from public.assembly_votes where id = p_vote_id for update;
  if not found then raise exception 'not_found'; end if;
  if v.status <> 'open' then raise exception 'vote_not_open'; end if;
  if v.votes_for is null then raise exception 'totals_missing'; end if;
  if p_casting is not null and p_casting not in ('for', 'against') then raise exception 'invalid_casting'; end if;

  select * into v_rules from public.assembly_rules where assembly_id = v.assembly_id;
  v_out := public.assembly_vote_outcome(v.majority, v_rules.abstentions_in_base,
    v_rules.represented_in_two_thirds, v.counts, v.votes_for, v.votes_against, v.abstentions, v.blanks, p_casting);
  if (v_out ->> 'needs_casting')::boolean then
    return jsonb_build_object('ok', false, 'code', 'CASTING_VOTE_REQUIRED', 'preview', v_out);
  end if;

  update public.assembly_votes
     set status = 'closed', closed_at = now(), closed_by_email = public.assembly_my_email(),
         result = v_out, adopted = (v_out ->> 'adopted')::boolean,
         casting_vote = case when (v_out ->> 'casting_used')::boolean then p_casting else null end
   where id = p_vote_id;

  update public.assemblee_resolutions
     set votes_pour = v.votes_for, votes_contre = v.votes_against, abstentions = v.abstentions,
         adoptee = (v_out ->> 'adopted')::boolean
   where id = v.resolution_id
  returning numero into v_numero;

  perform public.assembly_log(v.assembly_id, 'vote_close', jsonb_build_object('vote_id', p_vote_id,
    'numero', v_numero, 'adopted', (v_out ->> 'adopted')::boolean));
  return jsonb_build_object('ok', true, 'result', v_out);
end;
$$;

-- Annuler un vote (admin, motif) : ouvert ou clos. Il reste visible au
-- journal et dans l'historique ; la résolution peut être revotée.
create function public.assembly_admin_void_vote(p_vote_id uuid, p_reason text)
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

-- ── 10. Lecture : état de la séance et vue à projeter ───────────────────────

-- État complet pour l'écran « Tenir » (staff ou rôle de séance).
-- Jamais de token ni de téléphone. Les e-mails des comptes de séance ne sont
-- renvoyés qu'aux admins.
create function public.assembly_session_state(p_assembly_id uuid)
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
                           'voided_at', v.voided_at, 'void_reason', v.void_reason)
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

-- Vue à projeter : chiffres agrégés seulement, aucun nom, aucune donnée
-- personnelle. Les résultats ne sont montrés qu'une fois le vote clos.
create function public.assembly_session_screen(p_assembly_id uuid)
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
                    'voices_total', v.voices_total)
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

-- ── 11. Changement de statut : ouverture et clôture passent par la séance ───
-- Remplace la version du lot 1 à l'identique, avec deux garde-fous en plus :
-- « en séance » et « close » ne s'atteignent qu'avec les fonctions de séance
-- (quorum vérifié, aucun vote ouvert) ; on ne recule pas avec un vote ouvert.
create or replace function public.assembly_admin_set_status(p_assembly_id uuid, p_to text,
  p_reason text default null, p_override_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_order constant text[] := array['draft', 'validated', 'convened', 'open', 'closed', 'minutes_signed', 'archived'];
  v_meta public.assembly_meta;
  v_rules public.assembly_rules;
  v_date date;
  v_from_i int;
  v_to_i int;
  v_days int;
  v_min_days int;
begin
  perform public.assembly_require_admin();
  select * into v_meta from public.assembly_meta where assembly_id = p_assembly_id for update;
  if not found then raise exception 'not_found'; end if;
  v_from_i := array_position(c_order, v_meta.status);
  v_to_i := array_position(c_order, p_to);
  if v_to_i is null then raise exception 'invalid_status'; end if;
  if v_to_i = v_from_i then return jsonb_build_object('ok', true, 'unchanged', true); end if;

  -- Retour en arrière : motif obligatoire, jamais pendant un vote ouvert
  if v_to_i < v_from_i then
    if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'reason_required'; end if;
    if exists (select 1 from public.assembly_votes where assembly_id = p_assembly_id and status = 'open') then
      raise exception 'vote_still_open';
    end if;
    update public.assembly_meta set status = p_to where assembly_id = p_assembly_id;
    perform public.assembly_log(p_assembly_id, 'status_back',
      jsonb_build_object('from', v_meta.status, 'to', p_to, 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true);
  end if;

  -- En avant : un seul cran à la fois
  if v_to_i <> v_from_i + 1 then
    return jsonb_build_object('ok', false, 'code', 'ONE_STEP_AT_A_TIME');
  end if;

  -- Lot 3 : ouverture et clôture de séance par l'onglet « Tenir »
  if p_to = 'open' then
    return jsonb_build_object('ok', false, 'code', 'USE_SESSION_OPEN');
  end if;
  if p_to = 'closed' then
    return jsonb_build_object('ok', false, 'code', 'USE_SESSION_CLOSE');
  end if;

  select * into v_rules from public.assembly_rules where assembly_id = p_assembly_id;
  select date into v_date from public.assemblees where id = p_assembly_id;

  if p_to = 'validated' and v_rules.validated_at is null then
    return jsonb_build_object('ok', false, 'code', 'RULES_NOT_VALIDATED');
  end if;

  if p_to = 'convened' then
    if v_rules.validated_at is null then
      return jsonb_build_object('ok', false, 'code', 'RULES_NOT_VALIDATED');
    end if;
    v_min_days := coalesce((v_rules.thresholds ->> 'convocation_min_days')::int, 15);
    -- Jours pleins entre aujourd'hui (Lomé = UTC) et le jour de l'assemblée
    v_days := v_date - (now() at time zone 'UTC')::date;
    if v_days < v_min_days then
      if length(btrim(coalesce(p_override_reason, ''))) < 3 then
        return jsonb_build_object('ok', false, 'code', 'CONVOCATION_TOO_LATE',
          'days_left', v_days, 'min_days', v_min_days);
      end if;
      perform public.assembly_log(p_assembly_id, 'convocation_override',
        jsonb_build_object('days_left', v_days, 'min_days', v_min_days, 'reason', btrim(p_override_reason)));
    end if;
  end if;

  update public.assembly_meta set status = p_to where assembly_id = p_assembly_id;
  perform public.assembly_log(p_assembly_id, 'status_change', jsonb_build_object('from', v_meta.status, 'to', p_to));
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 12. Droits d'exécution ──────────────────────────────────────────────────
revoke execute on function
  public.assembly_vote_guard(),
  public.assembly_presence_guard(),
  public.assembly_my_email(),
  public.assembly_session_can(uuid, text[]),
  public.assembly_session_require(uuid, text[]),
  public.assembly_session_require_reader(uuid),
  public.assembly_session_check_time(timestamptz),
  public.assembly_present_members(uuid, timestamptz),
  public.assembly_attended_members(uuid, timestamptz),
  public.assembly_valid_proxies(uuid, timestamptz),
  public.assembly_session_counts(uuid, timestamptz),
  public.assembly_vote_voices(jsonb, boolean, jsonb),
  public.assembly_vote_outcome(jsonb, boolean, boolean, jsonb, int, int, int, int, text),
  public.assembly_admin_set_session_role(uuid, text, text, text, text),
  public.assembly_admin_remove_session_role(uuid),
  public.assembly_session_check_in(uuid, text, text, boolean, timestamptz),
  public.assembly_session_check_out(uuid, text, timestamptz),
  public.assembly_session_cancel_presence(uuid, text),
  public.assembly_admin_open_session(uuid, timestamptz),
  public.assembly_admin_record_no_quorum(uuid, date, text, timestamptz),
  public.assembly_admin_close_session(uuid, timestamptz),
  public.assembly_session_set_item(uuid, uuid),
  public.assembly_session_save_note(uuid, text, text, uuid),
  public.assembly_admin_open_vote(uuid, text, timestamptz),
  public.assembly_session_enter_totals(uuid, int, int, int, int),
  public.assembly_admin_close_vote(uuid, text),
  public.assembly_admin_void_vote(uuid, text),
  public.assembly_session_state(uuid),
  public.assembly_session_screen(uuid)
from public, anon, authenticated;

-- Dashboard : le rôle (admin, ou rôle de séance de CETTE assemblée) est
-- revérifié dans chaque fonction.
grant execute on function
  public.assembly_admin_set_session_role(uuid, text, text, text, text),
  public.assembly_admin_remove_session_role(uuid),
  public.assembly_session_check_in(uuid, text, text, boolean, timestamptz),
  public.assembly_session_check_out(uuid, text, timestamptz),
  public.assembly_session_cancel_presence(uuid, text),
  public.assembly_admin_open_session(uuid, timestamptz),
  public.assembly_admin_record_no_quorum(uuid, date, text, timestamptz),
  public.assembly_admin_close_session(uuid, timestamptz),
  public.assembly_session_set_item(uuid, uuid),
  public.assembly_session_save_note(uuid, text, text, uuid),
  public.assembly_admin_open_vote(uuid, text, timestamptz),
  public.assembly_session_enter_totals(uuid, int, int, int, int),
  public.assembly_admin_close_vote(uuid, text),
  public.assembly_admin_void_vote(uuid, text),
  public.assembly_session_state(uuid),
  public.assembly_session_screen(uuid)
to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter manuellement si besoin) — supprime ce que le lot 3 a
-- ajouté, y compris les pointages, votes et notes enregistrés.
-- assembly_admin_set_status revient à sa version du lot 1 (à recoller depuis
-- 20270101_assemblies_lot1.sql). Une 2e assemblée créée par un constat de
-- carence reste dans « assemblees » : la supprimer à part si besoin.
-- ════════════════════════════════════════════════════════════════════════════
-- begin;
-- drop function if exists
--   public.assembly_session_screen(uuid), public.assembly_session_state(uuid),
--   public.assembly_admin_void_vote(uuid, text), public.assembly_admin_close_vote(uuid, text),
--   public.assembly_session_enter_totals(uuid, int, int, int, int),
--   public.assembly_admin_open_vote(uuid, text, timestamptz),
--   public.assembly_session_save_note(uuid, text, text, uuid), public.assembly_session_set_item(uuid, uuid),
--   public.assembly_admin_close_session(uuid, timestamptz),
--   public.assembly_admin_record_no_quorum(uuid, date, text, timestamptz),
--   public.assembly_admin_open_session(uuid, timestamptz),
--   public.assembly_session_cancel_presence(uuid, text), public.assembly_session_check_out(uuid, text, timestamptz),
--   public.assembly_session_check_in(uuid, text, text, boolean, timestamptz),
--   public.assembly_admin_remove_session_role(uuid),
--   public.assembly_admin_set_session_role(uuid, text, text, text, text),
--   public.assembly_vote_outcome(jsonb, boolean, boolean, jsonb, int, int, int, int, text),
--   public.assembly_vote_voices(jsonb, boolean, jsonb), public.assembly_session_counts(uuid, timestamptz),
--   public.assembly_valid_proxies(uuid, timestamptz), public.assembly_present_members(uuid, timestamptz),
--   public.assembly_attended_members(uuid, timestamptz),
--   public.assembly_session_check_time(timestamptz), public.assembly_session_require_reader(uuid),
--   public.assembly_session_require(uuid, text[]), public.assembly_session_can(uuid, text[]),
--   public.assembly_my_email();
-- drop table if exists public.assembly_votes, public.assembly_session_notes, public.assembly_sessions,
--   public.assembly_presence_periods, public.assembly_session_roles;
-- drop function if exists public.assembly_vote_guard(), public.assembly_presence_guard();
-- alter table public.assembly_meta drop column if exists second_of;
-- alter table public.assembly_audit_log drop constraint assembly_audit_log_action_check;
-- alter table public.assembly_audit_log add constraint assembly_audit_log_action_check
--   check (action in ('init', 'status_change', 'status_back', 'convocation_override',
--     'rules_validate', 'rules_reopen', 'document_validate', 'document_reopen',
--     'tasks_generate', 'test_purge',
--     'member_response', 'member_question', 'question_handled',
--     'send_email', 'send_whatsapp_declared', 'send_test', 'document_share'));
-- commit;
