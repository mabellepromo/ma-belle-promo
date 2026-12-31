-- ════════════════════════════════════════════════════════════════════════════
-- Module Assemblées — LOT 1 « Préparer »
-- Migration d'AJOUT uniquement :
--   • nouvelles tables annexes reliées à assemblees.id (assemblees n'est pas
--     modifiée, aucune ligne existante n'est touchée) ;
--   • 4 colonnes NULLABLES ajoutées à assemblee_resolutions (vide aujourd'hui) ;
--   • 1 trigger ajouté sur assemblees : recalcule le rétroplanning quand la
--     date change (n'écrit que dans assembly_tasks).
-- Retour en arrière : bloc ROLLBACK en fin de fichier.
--
-- Principes :
--   • RLS partout. anon n'a AUCUN droit. admin + bureau (is_staff) lisent et
--     préparent ; les actions sensibles (statut, validation des règles et des
--     documents, test) passent par des fonctions SECURITY DEFINER réservées
--     aux admins, avec search_path vide et EXECUTE retiré à PUBLIC.
--   • Rien n'est codé en dur : chaque assemblée reçoit une COPIE des règles
--     (modèle = tableau fourni par le Bureau, textes révisés de déc. 2026),
--     modifiable puis validée par un admin et FIGÉE.
--   • 5 points non tranchés par les textes + la définition des membres actifs :
--     sans valeur par défaut ; la validation des règles est refusée tant
--     qu'ils sont vides (donc ni convocation ni séance).
--   • Les versions de documents sont en ajout seul ; un document validé est figé.
--   • Journal assembly_audit_log : qui, quoi, quand (jamais de token).
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Tables ───────────────────────────────────────────────────────────────

-- Fiche « parcours » d'une assemblée (statut du module, visio, repli…)
create table public.assembly_meta (
  assembly_id          uuid primary key references public.assemblees (id) on delete restrict,
  status               text not null default 'draft'
                       check (status in ('draft', 'validated', 'convened', 'open', 'closed',
                                         'minutes_signed', 'archived')),
  visio_url            text check (visio_url is null or visio_url ~ '^https://'),
  fallback_date        date,              -- date de repli pour la 2e convocation
  special_convocation  boolean not null default false,   -- AGE convoquée spécialement (dissolution)
  is_test              boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- Règles applicables (copie propre à l'assemblée, figée après validation)
create table public.assembly_rules (
  assembly_id                 uuid primary key references public.assembly_meta (assembly_id) on delete cascade,
  texts_version               text,       -- point 5 : version des textes qui régit l'assemblée
  rules                       jsonb not null default '[]'::jsonb,   -- [{subject, rule, source}]
  thresholds                  jsonb not null default '{}'::jsonb,   -- seuils chiffrés (lot 3)
  represented_in_quorum       boolean,    -- point 1
  abstentions_in_base         boolean,    -- point 2 (abstentions et blancs)
  represented_in_two_thirds   boolean,    -- point 3
  secret_casting_vote         text,       -- point 4 : règle retenue, en clair
  active_members_definition   text,       -- base du quorum et de la dissolution
  validated_at                timestamptz,
  validated_by                uuid,
  validated_email             text,
  updated_at                  timestamptz not null default now(),
  check (jsonb_typeof(rules) = 'array' and jsonb_typeof(thresholds) = 'object')
);

-- Modèle de rétroplanning (modifiable au dashboard)
create table public.assembly_task_templates (
  id                 bigint generated always as identity primary key,
  offset_days        int not null check (offset_days between -365 and 365),
  title              text not null check (length(btrim(title)) between 3 and 300),
  is_legal_deadline  boolean not null default false,
  sort               int not null default 0,
  active             boolean not null default true,
  created_at         timestamptz not null default now()
);

-- Tâches d'une assemblée (échéance recalculée si la date change)
create table public.assembly_tasks (
  id                 uuid primary key default gen_random_uuid(),
  assembly_id        uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  template_id        bigint references public.assembly_task_templates (id) on delete set null,
  offset_days        int check (offset_days between -365 and 365),
  title              text not null check (length(btrim(title)) between 3 and 300),
  owner              text,
  due_date           date not null,
  manual_due         boolean not null default false,   -- échéance fixée à la main : plus recalculée
  status             text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  done_at            timestamptz,
  is_legal_deadline  boolean not null default false,
  sort               int not null default 0,
  notes              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index assembly_tasks_assembly_idx on public.assembly_tasks (assembly_id, due_date);
create unique index assembly_tasks_template_uq on public.assembly_tasks (assembly_id, template_id)
  where template_id is not null;

-- Points de l'ordre du jour
create table public.assembly_agenda_items (
  id            uuid primary key default gen_random_uuid(),
  assembly_id   uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  position      int not null default 0,
  title         text not null check (length(btrim(title)) between 2 and 300),
  duration_min  int check (duration_min between 0 and 600),
  speaker       text,
  notes         text,
  document_ids  uuid[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index assembly_agenda_assembly_idx on public.assembly_agenda_items (assembly_id, position);

-- Documents préparés pour l'assemblée, et leurs versions (ajout seul)
create table public.assembly_documents (
  id                  uuid primary key default gen_random_uuid(),
  assembly_id         uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  kind                text not null check (kind in (
                        'framing', 'moral_report', 'activity_report', 'financial_report',
                        'consultation_results', 'resolutions_text', 'statutes_comparison',
                        'call_for_candidates', 'other')),
  title               text not null check (length(btrim(title)) between 2 and 200),
  status              text not null default 'draft' check (status in ('draft', 'validated')),
  current_version     int not null default 0,
  validated_at        timestamptz,
  validated_email     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (assembly_id, title)
);

create table public.assembly_document_versions (
  id                uuid primary key default gen_random_uuid(),
  document_id       uuid not null references public.assembly_documents (id) on delete cascade,
  version           int not null,
  content           text not null check (length(content) <= 200000),
  sources           jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  note              text,
  created_by_email  text,
  created_at        timestamptz not null default now(),
  unique (document_id, version)
);

-- Budget de l'assemblée (prévu / réel, relié à la Trésorerie si possible)
create table public.assembly_budget_lines (
  id              uuid primary key default gen_random_uuid(),
  assembly_id     uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  label           text not null check (length(btrim(label)) between 2 and 200),
  planned_amount  numeric(14, 2) check (planned_amount >= 0),
  actual_amount   numeric(14, 2) check (actual_amount >= 0),
  transaction_id  uuid references public.tresorerie_transactions (id) on delete set null,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Journal des actions sensibles du module (jamais de token, jamais un vote)
create table public.assembly_audit_log (
  id           bigint generated always as identity primary key,
  assembly_id  uuid not null references public.assembly_meta (assembly_id) on delete cascade,
  action       text not null check (action in (
                 'init', 'status_change', 'status_back', 'convocation_override',
                 'rules_validate', 'rules_reopen', 'document_validate', 'document_reopen',
                 'tasks_generate', 'test_purge')),
  detail       jsonb,
  actor_id     uuid,
  actor_email  text,
  created_at   timestamptz not null default now()
);
create index assembly_audit_assembly_idx on public.assembly_audit_log (assembly_id, created_at);

-- Colonnes ajoutées à la table existante des résolutions (toutes NULLABLES)
alter table public.assemblee_resolutions
  add column text_exact      text,
  add column category        text check (category in (
                               'ordinary', 'statutes', 'dissolution', 'merger_property',
                               'exclusion', 'agenda_change', 'election')),
  add column vote_mode       text check (vote_mode in (
                               'show_of_hands', 'secret_paper', 'electronic_public', 'electronic_secret')),
  add column agenda_item_id  uuid references public.assembly_agenda_items (id) on delete set null;

-- ── 2. Droits et RLS ────────────────────────────────────────────────────────

alter table public.assembly_meta              enable row level security;
alter table public.assembly_rules             enable row level security;
alter table public.assembly_task_templates    enable row level security;
alter table public.assembly_tasks             enable row level security;
alter table public.assembly_agenda_items      enable row level security;
alter table public.assembly_documents         enable row level security;
alter table public.assembly_document_versions enable row level security;
alter table public.assembly_budget_lines      enable row level security;
alter table public.assembly_audit_log         enable row level security;

revoke all on public.assembly_meta, public.assembly_rules, public.assembly_task_templates,
  public.assembly_tasks, public.assembly_agenda_items, public.assembly_documents,
  public.assembly_document_versions, public.assembly_budget_lines, public.assembly_audit_log
  from public, anon, authenticated;

-- Lecture : staff (admin + bureau)
grant select on public.assembly_meta, public.assembly_rules, public.assembly_task_templates,
  public.assembly_tasks, public.assembly_agenda_items, public.assembly_documents,
  public.assembly_document_versions, public.assembly_budget_lines, public.assembly_audit_log
  to authenticated;

-- Écriture directe : seulement les colonnes « de préparation ».
-- Statut, validations et test passent par les fonctions ci-dessous.
grant update (visio_url, fallback_date, special_convocation) on public.assembly_meta to authenticated;
grant update (texts_version, rules, thresholds, represented_in_quorum, abstentions_in_base,
              represented_in_two_thirds, secret_casting_vote, active_members_definition)
  on public.assembly_rules to authenticated;
grant insert, update, delete on public.assembly_task_templates to authenticated;
grant insert, update, delete on public.assembly_tasks to authenticated;
grant insert, update, delete on public.assembly_agenda_items to authenticated;
grant insert (assembly_id, kind, title), delete on public.assembly_documents to authenticated;
grant update (title) on public.assembly_documents to authenticated;
grant insert (document_id, content, sources, note) on public.assembly_document_versions to authenticated;
grant insert, update, delete on public.assembly_budget_lines to authenticated;

create policy assembly_meta_staff on public.assembly_meta
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_rules_staff on public.assembly_rules
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_task_templates_staff on public.assembly_task_templates
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_tasks_staff on public.assembly_tasks
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_agenda_staff on public.assembly_agenda_items
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_documents_staff on public.assembly_documents
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_document_versions_staff on public.assembly_document_versions
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_budget_staff on public.assembly_budget_lines
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
create policy assembly_audit_staff on public.assembly_audit_log
  for select to authenticated using (public.is_staff());

-- ── 3. Fonctions internes ───────────────────────────────────────────────────

-- Modèle des règles : tableau fourni par le Bureau (statuts et RI révisés en
-- décembre 2026, pas encore votés). Copié dans chaque assemblée, puis modifiable.
create function public.assembly_rules_template()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '[
    {"subject": "Convocation", "rule": "15 jours au moins avant, par tout moyen, ordre du jour inclus", "source": "Statuts, art. 11"},
    {"subject": "Qui convoque", "rule": "Le Président, ou à la demande des 2/3 des membres pour une AGE", "source": "Statuts, art. 11"},
    {"subject": "Quorum, 1re convocation", "rule": "La moitié des membres actifs", "source": "Statuts, art. 11"},
    {"subject": "Quorum non atteint", "rule": "2e assemblée dans les 15 jours, même ordre du jour, valable quel que soit le nombre de présents", "source": "Statuts, art. 11"},
    {"subject": "Ordre du jour", "rule": "Seuls les points inscrits sont traités. Ajout ou modification : 2/3 des membres actifs présents", "source": "Statuts, art. 11"},
    {"subject": "Décision ordinaire", "rule": "Majorité simple des présents ou représentés. Égalité : voix du Président prépondérante", "source": "Statuts, art. 11"},
    {"subject": "Exclusion d''un membre", "rule": "3/4 des présents. Membre averti 15 jours avant et entendu", "source": "Statuts, art. 9 ; RI, art. 4.3"},
    {"subject": "Modification des statuts", "rule": "AGE, 2/3 des présents", "source": "Statuts, art. 16"},
    {"subject": "Dissolution", "rule": "AGE convoquée spécialement, 2/3 au moins des membres actifs (et non des présents)", "source": "Statuts, art. 17"},
    {"subject": "Fusion, affiliation, achat ou cession de biens", "rule": "AGE uniquement", "source": "RI, art. 6.2"},
    {"subject": "Élection du Bureau", "rule": "9 postes sans cumul, mandat de 3 ans, majorité simple des présents ou représentés, commission de 3 membres", "source": "Statuts, art. 12 ; RI, art. 11, 15 et 16"},
    {"subject": "Éligibilité", "rule": "Membre depuis au moins un an", "source": "RI, art. 10"},
    {"subject": "Procurations", "rule": "3 au maximum par mandataire, 24 h avant au plus tard", "source": "RI, art. 6.3"},
    {"subject": "Présence", "rule": "Sur place ou en ligne, même valeur, actée au PV", "source": "Statuts, art. 11"},
    {"subject": "Vote", "rule": "Main levée, bulletin secret ou électronique, avec votants authentifiés", "source": "Statuts, art. 11"},
    {"subject": "Procès-verbal", "rule": "Résumé des débats, texte des délibérations, résultats. Rédigé par le Secrétaire Général, signé par le Président, archivé", "source": "RI, art. 6.3"}
  ]'::jsonb;
$$;

-- Seuils chiffrés tirés du même tableau (utilisés au lot 3).
-- kind « simple » = majorité simple ; « fraction » = votes × den ≥ num × base
-- (calcul entier, sans arrondi). null = non précisé par les textes.
create function public.assembly_thresholds_template()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '{
    "convocation_min_days": 15,
    "second_convocation_max_days": 15,
    "quorum": {"num": 1, "den": 2, "base": "active_members", "source": "Statuts, art. 11"},
    "majorities": {
      "ordinary":        {"kind": "simple", "base": "present_represented", "casting_vote": true, "source": "Statuts, art. 11"},
      "agenda_change":   {"kind": "fraction", "num": 2, "den": 3, "base": "active_present", "source": "Statuts, art. 11"},
      "exclusion":       {"kind": "fraction", "num": 3, "den": 4, "base": "present", "notice_days": 15, "source": "Statuts, art. 9 ; RI, art. 4.3"},
      "statutes":        {"kind": "fraction", "num": 2, "den": 3, "base": "present", "age_only": true, "source": "Statuts, art. 16"},
      "dissolution":     {"kind": "fraction", "num": 2, "den": 3, "base": "active_members", "age_only": true, "special_convocation": true, "source": "Statuts, art. 17"},
      "merger_property": {"kind": null, "age_only": true, "source": "RI, art. 6.2"},
      "election":        {"kind": "simple", "base": "present_represented", "source": "Statuts, art. 12 ; RI, art. 11, 15 et 16"}
    }
  }'::jsonb;
$$;

create function public.assembly_require_staff()
returns void language plpgsql stable set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden'; end if;
end;
$$;

create function public.assembly_require_admin()
returns void language plpgsql stable set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
end;
$$;

create function public.assembly_log(p_assembly_id uuid, p_action text, p_detail jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.assembly_audit_log (assembly_id, action, detail, actor_id, actor_email)
  values (p_assembly_id, p_action, p_detail, auth.uid(), auth.jwt() ->> 'email');
end;
$$;

-- Statut courant (verrouillage de l'ordre du jour et des résolutions).
-- Ne répond qu'au staff : un membre connecté n'apprend rien.
create function public.assembly_status(p_assembly_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.status from public.assembly_meta m
   where m.assembly_id = p_assembly_id and public.is_staff();
$$;

-- ── 4. Triggers de garde ────────────────────────────────────────────────────

create function public.assembly_touch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger assembly_meta_touch before update on public.assembly_meta
  for each row execute function public.assembly_touch();
create trigger assembly_tasks_touch before update on public.assembly_tasks
  for each row execute function public.assembly_touch();
create trigger assembly_agenda_touch before update on public.assembly_agenda_items
  for each row execute function public.assembly_touch();
create trigger assembly_documents_touch before update on public.assembly_documents
  for each row execute function public.assembly_touch();
create trigger assembly_budget_touch before update on public.assembly_budget_lines
  for each row execute function public.assembly_touch();

-- Règles validées = figées (seule assembly_admin_reopen_rules les rouvre)
create function public.assembly_rules_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.validated_at is not null and new.validated_at is not null then
    raise exception 'rules_frozen';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger assembly_rules_guard before update on public.assembly_rules
  for each row execute function public.assembly_rules_guard();

-- Ordre du jour et texte des résolutions figés dès la convocation
-- (changement en séance = vote à 2/3, géré au lot 3).
create function public.assembly_agenda_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_assembly uuid := coalesce(new.assembly_id, old.assembly_id);
begin
  if current_setting('mbp.assembly_purge', true) = 'on' then
    return coalesce(new, old);
  end if;
  if public.assembly_status(v_assembly) not in ('draft', 'validated') then
    raise exception 'agenda_locked';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger assembly_agenda_guard before insert or update or delete on public.assembly_agenda_items
  for each row execute function public.assembly_agenda_guard();

create function public.assembly_resolution_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_status text := public.assembly_status(coalesce(new.assemblee_id, old.assemblee_id));
begin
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
create trigger assembly_resolution_guard before insert or update or delete on public.assemblee_resolutions
  for each row execute function public.assembly_resolution_guard();

-- Versions : numéro attribué par la base, refus si document validé,
-- ni modification ni suppression (sauf purge d'une assemblée de test).
-- SECURITY DEFINER : met à jour current_version, colonne non modifiable
-- directement par les comptes connectés.
create function public.assembly_version_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_doc public.assembly_documents;
begin
  select * into v_doc from public.assembly_documents where id = new.document_id for update;
  if v_doc.status = 'validated' then
    raise exception 'document_frozen';
  end if;
  new.version := v_doc.current_version + 1;
  new.created_by_email := auth.jwt() ->> 'email';
  new.created_at := now();
  update public.assembly_documents set current_version = new.version where id = new.document_id;
  return new;
end;
$$;
create trigger assembly_version_before_insert before insert on public.assembly_document_versions
  for each row execute function public.assembly_version_before_insert();

create function public.assembly_append_only_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and current_setting('mbp.assembly_purge', true) = 'on' then
    return old;
  end if;
  raise exception 'append_only';
end;
$$;
create trigger assembly_versions_append_only before update or delete on public.assembly_document_versions
  for each row execute function public.assembly_append_only_guard();
create trigger assembly_audit_append_only before update or delete on public.assembly_audit_log
  for each row execute function public.assembly_append_only_guard();

-- Document validé : titre figé, suppression interdite
create function public.assembly_document_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_setting('mbp.assembly_purge', true) = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.status = 'validated' then raise exception 'document_frozen'; end if;
    -- Un document qui a des versions n'est pas supprimé (historique)
    if old.current_version > 0 then raise exception 'document_has_versions'; end if;
    return old;
  end if;
  if old.status = 'validated' and new.status = 'validated' and new.title is distinct from old.title then
    raise exception 'document_frozen';
  end if;
  return new;
end;
$$;
create trigger assembly_document_guard before update or delete on public.assembly_documents
  for each row execute function public.assembly_document_guard();

-- Rétroplanning recalculé quand la date de l'assemblée change
create function public.assembly_reschedule_tasks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.date is distinct from old.date then
    update public.assembly_tasks
       set due_date = new.date + offset_days
     where assembly_id = new.id and not manual_due and offset_days is not null;
  end if;
  return new;
end;
$$;
create trigger assemblees_reschedule_tasks after update of date on public.assemblees
  for each row execute function public.assembly_reschedule_tasks();

-- ── 5. Fonctions appelées par le dashboard ──────────────────────────────────

-- Ouvre le parcours d'une assemblée existante : fiche, règles (copie du
-- modèle), rétroplanning. is_test réservé aux admins.
create function public.assembly_init(p_assembly_id uuid, p_is_test boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date date;
  v_tasks int;
begin
  perform public.assembly_require_staff();
  if p_is_test and not public.is_admin() then raise exception 'forbidden'; end if;
  select date into v_date from public.assemblees where id = p_assembly_id;
  if v_date is null then raise exception 'not_found'; end if;
  if exists (select 1 from public.assembly_meta where assembly_id = p_assembly_id) then
    raise exception 'already_initialized';
  end if;

  insert into public.assembly_meta (assembly_id, is_test) values (p_assembly_id, coalesce(p_is_test, false));
  insert into public.assembly_rules (assembly_id, rules, thresholds)
  values (p_assembly_id, public.assembly_rules_template(), public.assembly_thresholds_template());
  insert into public.assembly_tasks (assembly_id, template_id, offset_days, title, due_date, is_legal_deadline, sort)
  select p_assembly_id, t.id, t.offset_days, t.title, v_date + t.offset_days, t.is_legal_deadline, t.sort
    from public.assembly_task_templates t where t.active;
  get diagnostics v_tasks = row_count;

  perform public.assembly_log(p_assembly_id, 'init', jsonb_build_object('is_test', p_is_test, 'tasks', v_tasks));
  return jsonb_build_object('ok', true, 'tasks', v_tasks);
end;
$$;

-- Ajoute les tâches du modèle absentes (ex. après modification du modèle)
create function public.assembly_generate_tasks(p_assembly_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date date;
  v_added int;
begin
  perform public.assembly_require_staff();
  select a.date into v_date from public.assemblees a
    join public.assembly_meta m on m.assembly_id = a.id where a.id = p_assembly_id;
  if v_date is null then raise exception 'not_found'; end if;
  insert into public.assembly_tasks (assembly_id, template_id, offset_days, title, due_date, is_legal_deadline, sort)
  select p_assembly_id, t.id, t.offset_days, t.title, v_date + t.offset_days, t.is_legal_deadline, t.sort
    from public.assembly_task_templates t
   where t.active
     and not exists (select 1 from public.assembly_tasks x where x.assembly_id = p_assembly_id and x.template_id = t.id);
  get diagnostics v_added = row_count;
  if v_added > 0 then
    perform public.assembly_log(p_assembly_id, 'tasks_generate', jsonb_build_object('added', v_added));
  end if;
  return jsonb_build_object('ok', true, 'added', v_added);
end;
$$;

-- Ce qui manque pour valider les règles (liste vide = validable)
create function public.assembly_rules_missing(p_assembly_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.assembly_rules;
  v_missing text[] := '{}';
begin
  perform public.assembly_require_staff();
  select * into r from public.assembly_rules where assembly_id = p_assembly_id;
  if not found then raise exception 'not_found'; end if;
  if coalesce(btrim(r.texts_version), '') = '' then v_missing := array_append(v_missing, 'texts_version'); end if;
  if r.represented_in_quorum is null then v_missing := array_append(v_missing, 'represented_in_quorum'); end if;
  if r.abstentions_in_base is null then v_missing := array_append(v_missing, 'abstentions_in_base'); end if;
  if r.represented_in_two_thirds is null then v_missing := array_append(v_missing, 'represented_in_two_thirds'); end if;
  if coalesce(btrim(r.secret_casting_vote), '') = '' then v_missing := array_append(v_missing, 'secret_casting_vote'); end if;
  if coalesce(btrim(r.active_members_definition), '') = '' then v_missing := array_append(v_missing, 'active_members_definition'); end if;
  if jsonb_array_length(r.rules) = 0 then v_missing := array_append(v_missing, 'rules'); end if;
  return v_missing;
end;
$$;

create function public.assembly_admin_validate_rules(p_assembly_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_missing text[];
begin
  perform public.assembly_require_admin();
  v_missing := public.assembly_rules_missing(p_assembly_id);
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'code', 'RULES_INCOMPLETE', 'missing', to_jsonb(v_missing));
  end if;
  update public.assembly_rules
     set validated_at = now(), validated_by = auth.uid(), validated_email = auth.jwt() ->> 'email'
   where assembly_id = p_assembly_id and validated_at is null;
  if not found then raise exception 'already_validated'; end if;
  perform public.assembly_log(p_assembly_id, 'rules_validate',
    (select jsonb_build_object('texts_version', texts_version) from public.assembly_rules where assembly_id = p_assembly_id));
  return jsonb_build_object('ok', true);
end;
$$;

-- Rouvre les règles (motif obligatoire), seulement avant la convocation.
-- Si l'assemblée était « validée », elle repasse en brouillon.
create function public.assembly_admin_reopen_rules(p_assembly_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform public.assembly_require_admin();
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'reason_required'; end if;
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id for update;
  if v_status is null then raise exception 'not_found'; end if;
  if v_status not in ('draft', 'validated') then raise exception 'rules_locked_after_convocation'; end if;
  -- Le trigger de garde laisse passer un retour à validated_at = null
  update public.assembly_rules set validated_at = null, validated_by = null, validated_email = null
   where assembly_id = p_assembly_id;
  if v_status = 'validated' then
    update public.assembly_meta set status = 'draft' where assembly_id = p_assembly_id;
    perform public.assembly_log(p_assembly_id, 'status_back',
      jsonb_build_object('from', 'validated', 'to', 'draft', 'reason', btrim(p_reason)));
  end if;
  perform public.assembly_log(p_assembly_id, 'rules_reopen', jsonb_build_object('reason', btrim(p_reason)));
  return jsonb_build_object('ok', true);
end;
$$;

-- Changement de statut. Avancer d'un cran (conditions vérifiées) ou reculer
-- (motif obligatoire). Convocation à moins de 15 jours : refus, sauf motif
-- de dérogation saisi par un admin (journalisé).
create function public.assembly_admin_set_status(p_assembly_id uuid, p_to text,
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

  -- Retour en arrière : motif obligatoire
  if v_to_i < v_from_i then
    if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'reason_required'; end if;
    update public.assembly_meta set status = p_to where assembly_id = p_assembly_id;
    perform public.assembly_log(p_assembly_id, 'status_back',
      jsonb_build_object('from', v_meta.status, 'to', p_to, 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true);
  end if;

  -- En avant : un seul cran à la fois
  if v_to_i <> v_from_i + 1 then
    return jsonb_build_object('ok', false, 'code', 'ONE_STEP_AT_A_TIME');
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

  if p_to = 'open' and cardinality(public.assembly_rules_missing(p_assembly_id)) > 0 then
    return jsonb_build_object('ok', false, 'code', 'RULES_INCOMPLETE');
  end if;

  update public.assembly_meta set status = p_to where assembly_id = p_assembly_id;
  perform public.assembly_log(p_assembly_id, 'status_change', jsonb_build_object('from', v_meta.status, 'to', p_to));
  return jsonb_build_object('ok', true);
end;
$$;

-- Validation d'un document : refusée s'il reste « [À compléter] »
create function public.assembly_admin_validate_document(p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc public.assembly_documents;
  v_content text;
begin
  perform public.assembly_require_admin();
  select * into v_doc from public.assembly_documents where id = p_document_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_doc.status = 'validated' then raise exception 'already_validated'; end if;
  if v_doc.current_version = 0 then
    return jsonb_build_object('ok', false, 'code', 'NO_VERSION');
  end if;
  select content into v_content from public.assembly_document_versions
   where document_id = p_document_id and version = v_doc.current_version;
  if position('[À compléter]' in v_content) > 0 then
    return jsonb_build_object('ok', false, 'code', 'TO_COMPLETE_LEFT',
      'count', (length(v_content) - length(replace(v_content, '[À compléter]', ''))) / length('[À compléter]'));
  end if;
  update public.assembly_documents
     set status = 'validated', validated_at = now(), validated_email = auth.jwt() ->> 'email'
   where id = p_document_id;
  perform public.assembly_log(v_doc.assembly_id, 'document_validate',
    jsonb_build_object('document_id', p_document_id, 'title', v_doc.title, 'version', v_doc.current_version));
  return jsonb_build_object('ok', true, 'version', v_doc.current_version);
end;
$$;

-- Rouvre un document validé (motif) : la version validée reste dans l'historique
create function public.assembly_admin_reopen_document(p_document_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_doc public.assembly_documents;
begin
  perform public.assembly_require_admin();
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'reason_required'; end if;
  select * into v_doc from public.assembly_documents where id = p_document_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_doc.status <> 'validated' then return jsonb_build_object('ok', true, 'unchanged', true); end if;
  update public.assembly_documents set status = 'draft', validated_at = null, validated_email = null
   where id = p_document_id;
  perform public.assembly_log(v_doc.assembly_id, 'document_reopen',
    jsonb_build_object('document_id', p_document_id, 'title', v_doc.title,
                       'validated_version', v_doc.current_version, 'reason', btrim(p_reason)));
  return jsonb_build_object('ok', true);
end;
$$;

-- Alertes sur les résolutions, calculées en base (type d'AG, convocation
-- spéciale, texte manquant, mode de vote non disponible…)
create function public.assembly_resolution_warnings(p_assembly_id uuid)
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
    if r.vote_mode = 'electronic_secret' then
      v_out := v_out || jsonb_build_object('resolution_id', r.id, 'numero', r.numero, 'code', 'SECRET_ELECTRONIC_UNAVAILABLE');
    end if;
  end loop;
  return v_out;
end;
$$;

-- Suppression complète d'une assemblée DE TEST (et de sa ligne assemblees)
create function public.assembly_admin_purge_test(p_assembly_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assembly_require_admin();
  if not exists (select 1 from public.assembly_meta where assembly_id = p_assembly_id and is_test) then
    raise exception 'not_a_test_assembly';
  end if;
  perform set_config('mbp.assembly_purge', 'on', true);
  update public.assemblee_resolutions set agenda_item_id = null where assemblee_id = p_assembly_id;
  delete from public.assemblee_resolutions where assemblee_id = p_assembly_id;
  delete from public.assembly_meta where assembly_id = p_assembly_id;
  -- La ligne assemblees n'est supprimée que si aucun autre module n'y est rattaché
  if not exists (select 1 from public.assembly_proxy_settings where assembly_id = p_assembly_id) then
    delete from public.assemblee_presences where assemblee_id = p_assembly_id;
    delete from public.assemblees where id = p_assembly_id;
  end if;
  perform set_config('mbp.assembly_purge', 'off', true);
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 6. EXECUTE : retiré à tous, rendu aux seuls comptes connectés ───────────
-- (chaque fonction revérifie le rôle côté serveur)

revoke all on function
  public.assembly_rules_template(), public.assembly_thresholds_template(),
  public.assembly_require_staff(), public.assembly_require_admin(),
  public.assembly_log(uuid, text, jsonb), public.assembly_status(uuid),
  public.assembly_touch(), public.assembly_rules_guard(), public.assembly_agenda_guard(),
  public.assembly_resolution_guard(), public.assembly_version_before_insert(),
  public.assembly_append_only_guard(), public.assembly_document_guard(),
  public.assembly_reschedule_tasks(),
  public.assembly_init(uuid, boolean), public.assembly_generate_tasks(uuid),
  public.assembly_rules_missing(uuid), public.assembly_admin_validate_rules(uuid),
  public.assembly_admin_reopen_rules(uuid, text), public.assembly_admin_set_status(uuid, text, text, text),
  public.assembly_admin_validate_document(uuid), public.assembly_admin_reopen_document(uuid, text),
  public.assembly_resolution_warnings(uuid), public.assembly_admin_purge_test(uuid)
from public, anon, authenticated;

grant execute on function
  public.assembly_init(uuid, boolean), public.assembly_generate_tasks(uuid),
  public.assembly_rules_missing(uuid), public.assembly_admin_validate_rules(uuid),
  public.assembly_admin_reopen_rules(uuid, text), public.assembly_admin_set_status(uuid, text, text, text),
  public.assembly_admin_validate_document(uuid), public.assembly_admin_reopen_document(uuid, text),
  public.assembly_resolution_warnings(uuid), public.assembly_admin_purge_test(uuid),
  public.assembly_rules_template(), public.assembly_thresholds_template()
to authenticated;

-- Les triggers et assembly_status() appelés par les triggers s'exécutent
-- avec les droits de l'appelant : ils doivent rester exécutables par
-- authenticated (ils ne renvoient rien de sensible).
grant execute on function
  public.assembly_status(uuid), public.assembly_touch(), public.assembly_rules_guard(),
  public.assembly_agenda_guard(), public.assembly_resolution_guard(),
  public.assembly_version_before_insert(), public.assembly_append_only_guard(),
  public.assembly_document_guard()
to authenticated;

-- ── 7. Modèle de rétroplanning (tableau fourni par le Bureau) ──────────────

insert into public.assembly_task_templates (offset_days, title, is_legal_deadline, sort) values
  (-45, 'Date, lieu, format, règles applicables, responsables', false, 10),
  (-35, 'Ordre du jour provisoire, appel à candidatures si élection', false, 20),
  (-30, 'Rapports moral, d''activité et financier en brouillon', false, 30),
  (-25, 'Validation des rapports et des résolutions par le Bureau', false, 40),
  (-21, 'Envoi de la convocation (date conseillée)', false, 50),
  (-15, 'Dernier jour légal pour convoquer', true, 60),
  (-10, 'Relance des membres sans réponse', false, 70),
  (-7,  'Répétition générale : visioconférence, votes, émargement', false, 80),
  (-3,  'Dernière relance, rappel des procurations', false, 90),
  (-1,  'Clôture des procurations, impression du dossier de secours', false, 100),
  (0,   'Séance', false, 110),
  (7,   'Projet de PV relu', false, 120),
  (15,  'PV signé, compte rendu envoyé aux membres', false, 130),
  (30,  'Formalités, archivage, suivi des décisions', false, 140);

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter seulement pour annuler ce lot ; perd les données du lot)
-- ════════════════════════════════════════════════════════════════════════════
-- begin;
-- drop trigger if exists assemblees_reschedule_tasks on public.assemblees;
-- drop trigger if exists assembly_resolution_guard on public.assemblee_resolutions;
-- alter table public.assemblee_resolutions
--   drop column if exists agenda_item_id, drop column if exists vote_mode,
--   drop column if exists category, drop column if exists text_exact;
-- drop table if exists public.assembly_audit_log, public.assembly_budget_lines,
--   public.assembly_document_versions, public.assembly_documents,
--   public.assembly_agenda_items, public.assembly_tasks, public.assembly_task_templates,
--   public.assembly_rules, public.assembly_meta cascade;
-- drop function if exists
--   public.assembly_admin_purge_test(uuid), public.assembly_resolution_warnings(uuid),
--   public.assembly_admin_reopen_document(uuid, text), public.assembly_admin_validate_document(uuid),
--   public.assembly_admin_set_status(uuid, text, text, text), public.assembly_admin_reopen_rules(uuid, text),
--   public.assembly_admin_validate_rules(uuid), public.assembly_rules_missing(uuid),
--   public.assembly_generate_tasks(uuid), public.assembly_init(uuid, boolean),
--   public.assembly_reschedule_tasks(), public.assembly_document_guard(),
--   public.assembly_append_only_guard(), public.assembly_version_before_insert(),
--   public.assembly_resolution_guard(), public.assembly_agenda_guard(),
--   public.assembly_rules_guard(), public.assembly_touch(), public.assembly_status(uuid),
--   public.assembly_log(uuid, text, jsonb), public.assembly_require_admin(),
--   public.assembly_require_staff(), public.assembly_thresholds_template(),
--   public.assembly_rules_template();
-- commit;
