-- ════════════════════════════════════════════════════════════════════════════
-- Module Assemblées — lot 5 « Rédiger et restituer »
--
-- Réutilise avant de créer :
--   • PV, compte rendu aux membres, version publique, rapport interne = des
--     DOCUMENTS du lot 1 (assembly_documents + versions en ajout seul). On
--     ajoute 4 types de document et 2 états : « en relecture » et « signé ».
--   • Registre des décisions = des TÂCHES du rétroplanning (assembly_tasks),
--     reliées à la résolution adoptée par une colonne ajoutée (resolution_id).
--   • Formalités après l'assemblée = des tâches du rétroplanning, elles aussi.
--   • Envoi du compte rendu = le circuit d'envoi du lot 2 (e-mail Brevo et
--     WhatsApp déclaré), avec un 4e type d'envoi : « report ».
--
-- Seule table neuve : assembly_document_signatures (historique des
-- signatures : une correction après signature crée une nouvelle version,
-- l'ancienne version signée reste visible).
--
-- Uniquement des ajouts. Les fonctions remplacées sont recopiées à
-- l'identique, avec les seuls changements signalés.
-- Retour en arrière : bloc ROLLBACK en fin de fichier.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Documents : 4 types et 2 états de plus ───────────────────────────────
alter table public.assembly_documents drop constraint assembly_documents_kind_check;
alter table public.assembly_documents add constraint assembly_documents_kind_check
  check (kind in (
    'framing', 'moral_report', 'activity_report', 'financial_report',
    'consultation_results', 'resolutions_text', 'statutes_comparison',
    'call_for_candidates', 'other',
    -- lot 5
    'minutes', 'members_report', 'public_report', 'internal_report'));

alter table public.assembly_documents drop constraint assembly_documents_status_check;
alter table public.assembly_documents add constraint assembly_documents_status_check
  check (status in ('draft', 'review', 'validated', 'signed'));

-- Historique des signatures (ajout seul)
create table public.assembly_document_signatures (
  id                bigint generated always as identity primary key,
  document_id       uuid not null references public.assembly_documents (id) on delete cascade,
  version           int not null,
  signer_name       text not null check (length(btrim(signer_name)) between 2 and 200),
  signer_title      text not null check (length(btrim(signer_title)) between 2 and 200),
  signed_on         date not null,
  recorded_at       timestamptz not null default now(),
  recorded_by_email text
);
create index assembly_document_signatures_doc on public.assembly_document_signatures (document_id, version);

-- ── 2. Registre des décisions = tâches reliées à une résolution ─────────────
alter table public.assembly_tasks
  add column resolution_id uuid references public.assemblee_resolutions (id) on delete set null;
create unique index assembly_tasks_resolution_uq on public.assembly_tasks (resolution_id)
  where resolution_id is not null;

-- ── 3. Envoi du compte rendu et journal ─────────────────────────────────────
alter table public.assembly_send_log drop constraint assembly_send_log_kind_check;
alter table public.assembly_send_log add constraint assembly_send_log_kind_check
  check (kind in ('convocation', 'reminder', 'last_reminder', 'report'));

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
    'vote_assisted', 'vote_paper_totals', 'vote_box_closed',
    -- lot 5
    'document_review', 'document_sign', 'document_correction', 'decisions_created',
    'links_revoked', 'public_article_created', 'archive_export'));

-- ── 4. Verrouillage ─────────────────────────────────────────────────────────
-- Signatures : lecture par le staff (comme les documents), écriture par
-- fonction seulement.
alter table public.assembly_document_signatures enable row level security;
revoke all on public.assembly_document_signatures from public, anon, authenticated;
grant select on public.assembly_document_signatures to authenticated;
create policy assembly_document_signatures_staff on public.assembly_document_signatures
  for select to authenticated using (public.is_staff());
create trigger assembly_document_signatures_append_only before update or delete on public.assembly_document_signatures
  for each row execute function public.assembly_append_only_guard();

-- ── 5. Gardes des documents (remplacent celles du lot 1) ────────────────────

-- Version : refusée si le document est validé OU signé (lot 1 : validé seul).
create or replace function public.assembly_version_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_doc public.assembly_documents;
begin
  select * into v_doc from public.assembly_documents where id = new.document_id for update;
  if v_doc.status in ('validated', 'signed') then
    raise exception 'document_frozen';
  end if;
  new.version := v_doc.current_version + 1;
  new.created_by_email := auth.jwt() ->> 'email';
  new.created_at := now();
  update public.assembly_documents set current_version = new.version where id = new.document_id;
  return new;
end;
$$;

-- Document validé ou signé : titre figé, suppression interdite (lot 1 : validé seul).
create or replace function public.assembly_document_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_setting('mbp.assembly_purge', true) = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.status in ('validated', 'signed') then raise exception 'document_frozen'; end if;
    if old.current_version > 0 then raise exception 'document_has_versions'; end if;
    return old;
  end if;
  if old.status in ('validated', 'signed') and new.status in ('validated', 'signed')
     and new.title is distinct from old.title then
    raise exception 'document_frozen';
  end if;
  return new;
end;
$$;

-- ── 6. Circuit du document (remplace / complète le lot 1) ───────────────────

-- Envoyer en relecture (staff) : brouillon → relecture. Les corrections
-- restent possibles pendant la relecture (nouvelles versions).
create function public.assembly_document_submit_review(p_document_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_doc public.assembly_documents;
begin
  perform public.assembly_require_staff();
  select * into v_doc from public.assembly_documents where id = p_document_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_doc.status <> 'draft' then raise exception 'invalid_status'; end if;
  if v_doc.current_version = 0 then return jsonb_build_object('ok', false, 'code', 'NO_VERSION'); end if;
  update public.assembly_documents set status = 'review' where id = p_document_id;
  perform public.assembly_log(v_doc.assembly_id, 'document_review',
    jsonb_build_object('document_id', p_document_id, 'title', v_doc.title, 'version', v_doc.current_version));
  return jsonb_build_object('ok', true);
end;
$$;

-- Validation (admin) : identique au lot 1, mais refusée aussi pour un
-- document déjà signé, et permise depuis « en relecture ».
create or replace function public.assembly_admin_validate_document(p_document_id uuid)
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
  if v_doc.status in ('validated', 'signed') then raise exception 'already_validated'; end if;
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

-- Rouvrir un document validé (admin, motif) : identique au lot 1 ; un
-- document SIGNÉ ne se rouvre pas ainsi (voir « corriger » ci-dessous).
create or replace function public.assembly_admin_reopen_document(p_document_id uuid, p_reason text)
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
  if v_doc.status = 'signed' then raise exception 'use_correction'; end if;
  if v_doc.status <> 'validated' then return jsonb_build_object('ok', true, 'unchanged', true); end if;
  update public.assembly_documents set status = 'draft', validated_at = null, validated_email = null
   where id = p_document_id;
  perform public.assembly_log(v_doc.assembly_id, 'document_reopen',
    jsonb_build_object('document_id', p_document_id, 'title', v_doc.title,
                       'validated_version', v_doc.current_version, 'reason', btrim(p_reason)));
  return jsonb_build_object('ok', true);
end;
$$;

-- Enregistrer la signature du PV (admin). Le PV doit être validé. La
-- signature (nom, qualité, date) est enregistrée pour la version validée ;
-- le PV est alors verrouillé. L'assemblée passe au statut « PV signé ».
-- Copie du PV signé dans la fiche historique de l'assemblée (pv_contenu,
-- pv_statut = 'signe', pv_signataire, pv_signe_le), pour que l'ancienne
-- fiche affiche le même PV officiel.
create function public.assembly_admin_sign_document(p_document_id uuid, p_signer_name text,
  p_signer_title text, p_signed_on date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_doc public.assembly_documents;
  v_status text;
  v_content text;
begin
  perform public.assembly_require_admin();
  select * into v_doc from public.assembly_documents where id = p_document_id for update;
  if not found then raise exception 'not_found'; end if;
  if v_doc.kind <> 'minutes' then raise exception 'not_minutes'; end if;
  if v_doc.status <> 'validated' then raise exception 'minutes_not_validated'; end if;
  if length(btrim(coalesce(p_signer_name, ''))) < 2 or length(btrim(coalesce(p_signer_title, ''))) < 2 then
    raise exception 'signer_required';
  end if;
  if p_signed_on is null or p_signed_on > (now() at time zone 'UTC')::date then raise exception 'invalid_date'; end if;

  insert into public.assembly_document_signatures (document_id, version, signer_name, signer_title, signed_on,
    recorded_by_email)
  values (p_document_id, v_doc.current_version, btrim(p_signer_name), btrim(p_signer_title), p_signed_on,
    auth.jwt() ->> 'email');
  update public.assembly_documents set status = 'signed' where id = p_document_id;

  select content into v_content from public.assembly_document_versions
   where document_id = p_document_id and version = v_doc.current_version;
  update public.assemblees
     set pv_contenu = v_content, pv_statut = 'signe', pv_signataire = btrim(p_signer_name),
         pv_signe_le = p_signed_on::timestamptz
   where id = v_doc.assembly_id;

  select status into v_status from public.assembly_meta where assembly_id = v_doc.assembly_id for update;
  if v_status = 'closed' then
    update public.assembly_meta set status = 'minutes_signed' where assembly_id = v_doc.assembly_id;
    perform public.assembly_log(v_doc.assembly_id, 'status_change',
      jsonb_build_object('from', 'closed', 'to', 'minutes_signed', 'by', 'signature du PV'));
  end if;
  perform public.assembly_log(v_doc.assembly_id, 'document_sign', jsonb_build_object('document_id', p_document_id,
    'version', v_doc.current_version, 'signer', btrim(p_signer_name), 'signed_on', p_signed_on));
  return jsonb_build_object('ok', true, 'version', v_doc.current_version);
end;
$$;

-- Corriger un PV signé (admin, motif) : il redevient un brouillon ; la
-- correction sera une NOUVELLE version, l'ancienne version signée reste
-- visible (versions + historique des signatures). Il faudra le revalider
-- et le resigner. La fiche historique repasse en « brouillon ».
create function public.assembly_admin_correct_document(p_document_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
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
  if v_doc.status <> 'signed' then raise exception 'not_signed'; end if;
  update public.assembly_documents set status = 'draft', validated_at = null, validated_email = null
   where id = p_document_id;
  if v_doc.kind = 'minutes' then
    update public.assemblees set pv_statut = 'brouillon' where id = v_doc.assembly_id;
  end if;
  perform public.assembly_log(v_doc.assembly_id, 'document_correction', jsonb_build_object('document_id', p_document_id,
    'signed_version', v_doc.current_version, 'reason', btrim(p_reason)));
  return jsonb_build_object('ok', true);
end;
$$;

-- ── 7. Registre des décisions ───────────────────────────────────────────────
-- Chaque résolution adoptée devient une tâche (responsable, échéance, état),
-- sans doublon. Échéance par défaut : jour de l'assemblée + 30 jours.
create function public.assembly_create_decision_actions(p_assembly_id uuid, p_due_date date default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_date date;
  v_count int;
begin
  perform public.assembly_require_staff();
  if not exists (select 1 from public.assembly_meta where assembly_id = p_assembly_id) then
    raise exception 'not_found';
  end if;
  select date into v_date from public.assemblees where id = p_assembly_id;
  insert into public.assembly_tasks (assembly_id, title, due_date, manual_due, status, sort, notes, resolution_id)
  select p_assembly_id, left(format('Décision n° %s — %s', r.numero, r.libelle), 300),
         coalesce(p_due_date, v_date + 30), true, 'todo', 1000 + r.numero, r.text_exact, r.id
    from public.assemblee_resolutions r
   where r.assemblee_id = p_assembly_id and r.adoptee is true
     and not exists (select 1 from public.assembly_tasks t where t.resolution_id = r.id);
  get diagnostics v_count = row_count;
  perform public.assembly_log(p_assembly_id, 'decisions_created', jsonb_build_object('count', v_count));
  return jsonb_build_object('ok', true, 'created', v_count);
end;
$$;

-- ── 8. Statut : « PV signé » seulement avec un PV signé (remplace le lot 3) ─
-- Identique au lot 3, avec un garde-fou en plus : passer à « PV signé »
-- exige un PV (document « minutes ») au statut signé.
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

  if v_to_i <> v_from_i + 1 then
    return jsonb_build_object('ok', false, 'code', 'ONE_STEP_AT_A_TIME');
  end if;

  if p_to = 'open' then
    return jsonb_build_object('ok', false, 'code', 'USE_SESSION_OPEN');
  end if;
  if p_to = 'closed' then
    return jsonb_build_object('ok', false, 'code', 'USE_SESSION_CLOSE');
  end if;
  -- Lot 5 : « PV signé » exige un PV signé
  if p_to = 'minutes_signed' and not exists (
       select 1 from public.assembly_documents
        where assembly_id = p_assembly_id and kind = 'minutes' and status = 'signed') then
    return jsonb_build_object('ok', false, 'code', 'MINUTES_NOT_SIGNED');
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

-- ── 9. WhatsApp déclaré (remplace le lot 2) ─────────────────────────────────
-- Identique, plus le type « report » (compte rendu), permis une fois la
-- séance close (closed, minutes_signed, archived).
create or replace function public.assembly_admin_declare_whatsapp(p_assembly_id uuid, p_member_id text, p_kind text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := public.assembly_actor_name();
  v_status text;
begin
  perform public.assembly_require_admin();
  if p_kind not in ('convocation', 'reminder', 'last_reminder', 'report') then
    raise exception 'invalid_kind';
  end if;
  select status into v_status from public.assembly_meta where assembly_id = p_assembly_id;
  if p_kind = 'report' then
    if v_status is null or v_status not in ('closed', 'minutes_signed', 'archived') then
      raise exception 'session_not_closed';
    end if;
  elsif v_status is distinct from 'convened' then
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

-- ── 10. Liens personnels désactivés à J+30 (admin) ──────────────────────────
-- Possible une fois la séance close, à partir de J+30 (tout de suite pour
-- une assemblée de test). Les liens servent aussi aux procurations de cette
-- assemblée : ils sont tous désactivés ensemble.
create function public.assembly_admin_revoke_links(p_assembly_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_meta public.assembly_meta;
  v_date date;
  v_test boolean;
  v_days int;
  v_count int;
begin
  perform public.assembly_require_admin();
  select * into v_meta from public.assembly_meta where assembly_id = p_assembly_id;
  if not found then raise exception 'not_found'; end if;
  if v_meta.status not in ('closed', 'minutes_signed', 'archived') then raise exception 'session_not_closed'; end if;
  select date into v_date from public.assemblees where id = p_assembly_id;
  v_test := v_meta.is_test or coalesce((select s.is_test from public.assembly_proxy_settings s
                                         where s.assembly_id = p_assembly_id), false);
  v_days := (now() at time zone 'UTC')::date - v_date;
  if not v_test and v_days < 30 then
    return jsonb_build_object('ok', false, 'code', 'TOO_EARLY', 'days_after', v_days);
  end if;
  update public.proxy_invitations set revoked_at = now()
   where assembly_id = p_assembly_id and revoked_at is null;
  get diagnostics v_count = row_count;
  perform public.assembly_log(p_assembly_id, 'links_revoked', jsonb_build_object('count', v_count));
  return jsonb_build_object('ok', true, 'revoked', v_count);
end;
$$;

-- ── 11. Version publique → brouillon d'article (admin) ──────────────────────
-- Seulement depuis une « version publique » VALIDÉE par un admin. L'article
-- est créé en BROUILLON : sa publication reste un geste manuel dans le
-- module Articles. p_html = le contenu validé, mis en forme par l'écran.
create function public.assembly_admin_create_public_article(p_document_id uuid, p_html text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_doc public.assembly_documents;
  v_a record;
  v_id text;
begin
  perform public.assembly_require_admin();
  select * into v_doc from public.assembly_documents where id = p_document_id;
  if not found then raise exception 'not_found'; end if;
  if v_doc.kind <> 'public_report' then raise exception 'not_public_report'; end if;
  if v_doc.status <> 'validated' then raise exception 'document_not_validated'; end if;
  if length(coalesce(p_html, '')) < 20 or position('[À compléter]' in p_html) > 0 then raise exception 'invalid_content'; end if;
  select titre, date into v_a from public.assemblees where id = v_doc.assembly_id;
  v_id := 'compte-rendu-' || to_char(v_a.date, 'YYYY-MM-DD') || '-' || extract(epoch from now())::bigint;
  insert into public.articles (id, titre, extrait, contenu, categorie, statut, date, date_iso, auteur)
  values (v_id, 'Compte rendu — ' || v_a.titre, left(regexp_replace(p_html, '<[^>]+>', ' ', 'g'), 240),
          p_html, 'Assemblée générale', 'brouillon',
          -- même forme que les autres articles : « 26 Juin 2026 »
          to_char(now() at time zone 'UTC', 'DD') || ' ' ||
            (array['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre',
                   'Octobre', 'Novembre', 'Décembre'])[extract(month from now() at time zone 'UTC')::int] || ' ' ||
            to_char(now() at time zone 'UTC', 'YYYY'),
          (now() at time zone 'UTC')::date,
          'Le Bureau Exécutif');
  perform public.assembly_log(v_doc.assembly_id, 'public_article_created',
    jsonb_build_object('document_id', p_document_id, 'article_id', v_id));
  return jsonb_build_object('ok', true, 'article_id', v_id);
end;
$$;

-- ── 12. Trace de l'archive ZIP (admin) ──────────────────────────────────────
create function public.assembly_admin_log_archive(p_assembly_id uuid, p_files int)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.assembly_require_admin();
  perform public.assembly_log(p_assembly_id, 'archive_export', jsonb_build_object('files', p_files));
end;
$$;

-- ── 13. Un PV signé reste visible des membres (remplace le lot 2) ──────────
-- Partage : permis pour un document validé OU signé (lot 2 : validé seul).
create or replace function public.assembly_admin_share_document(p_document_id uuid, p_shared boolean)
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
  if coalesce(p_shared, false) and v_doc.status not in ('validated', 'signed') then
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

-- Page du membre : identique au lot 2, seul le filtre des documents change
-- (« validé » devient « validé ou signé »).
create or replace function public.get_assembly_page(p_token text)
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
    'state', v_state,
    'assembly', jsonb_build_object(
      'title', v_a.titre, 'type', v_a.type, 'place', v_a.lieu, 'date', v_a.date,
      'starts_at', public.assembly_starts_at(v_inv.assembly_id),
      'visio_url', case when v_state <> 'NOT_CONVENED' then v_meta.visio_url end),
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
         and d.status in ('validated', 'signed') and d.shared_with_members) end,
    'response', v_resp,
    'my_proxy', v_proxy,
    'questions', v_quest,
    'questions_left', greatest(0, 5 - v_nq));
end;
$$;

-- Suivi « Convoquer » : identique au lot 2, deux filtres changent :
--   • « relances » = reminder et last_reminder seulement (le compte rendu
--     « report » n'est pas une relance) ;
--   • documents partagés = validés ou signés.
create or replace function public.assembly_admin_convocation(p_assembly_id uuid)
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
                            where d.assembly_id = p_assembly_id and d.status in ('validated', 'signed')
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
         where l.assembly_id = p_assembly_id and l.kind in ('reminder', 'last_reminder') and l.result <> 'failed'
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

-- ── 14. Droits d'exécution ──────────────────────────────────────────────────
revoke all on function
  public.assembly_document_submit_review(uuid),
  public.assembly_admin_sign_document(uuid, text, text, date),
  public.assembly_admin_correct_document(uuid, text),
  public.assembly_create_decision_actions(uuid, date),
  public.assembly_admin_revoke_links(uuid),
  public.assembly_admin_create_public_article(uuid, text),
  public.assembly_admin_log_archive(uuid, int)
from public, anon, authenticated;

-- Dashboard : le rôle est revérifié dans chaque fonction
grant execute on function
  public.assembly_document_submit_review(uuid),
  public.assembly_admin_sign_document(uuid, text, text, date),
  public.assembly_admin_correct_document(uuid, text),
  public.assembly_create_decision_actions(uuid, date),
  public.assembly_admin_revoke_links(uuid),
  public.assembly_admin_create_public_article(uuid, text),
  public.assembly_admin_log_archive(uuid, int)
to authenticated;

-- Les fonctions remplacées (create or replace) gardent leurs droits d'origine.

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (à exécuter manuellement si besoin). Aucun document des nouveaux
-- types ni aucune signature ne doit exister ; sinon les supprimer d'abord.
--   drop function public.assembly_document_submit_review(uuid),
--     public.assembly_admin_sign_document(uuid, text, text, date),
--     public.assembly_admin_correct_document(uuid, text),
--     public.assembly_create_decision_actions(uuid, date),
--     public.assembly_admin_revoke_links(uuid),
--     public.assembly_admin_create_public_article(uuid, text),
--     public.assembly_admin_log_archive(uuid, int);
--   drop table public.assembly_document_signatures;
--   drop index public.assembly_tasks_resolution_uq;
--   alter table public.assembly_tasks drop column resolution_id;
--   recoller : assembly_version_before_insert, assembly_document_guard,
--     assembly_admin_validate_document, assembly_admin_reopen_document (lot 1) ;
--     assembly_admin_declare_whatsapp, assembly_admin_share_document,
--     get_assembly_page, assembly_admin_convocation (lot 2) ; assembly_admin_set_status (lot 3) ;
--   remettre les contraintes de kind/status (documents), kind (send_log) et
--     action (journal, version du lot 4).
-- ════════════════════════════════════════════════════════════════════════════
