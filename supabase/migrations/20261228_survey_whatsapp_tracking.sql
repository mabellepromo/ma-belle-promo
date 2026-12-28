-- ════════════════════════════════════════════════════════════════════════════
-- Consultation AGE 2027 — suivi des envois faits à la main par WhatsApp
-- Ajouts uniquement : 2 colonnes, 1 fonction, mise à jour de survey_admin_overview
-- (fonction créée par la migration 20261228_survey_age2027).
--
-- Pourquoi : un message WhatsApp part depuis le téléphone de l'admin, le serveur
-- ne le voit pas. Sans cette marque, le suivi afficherait « non invité » et les
-- relances seraient mal calculées. L'admin clique « Marquer comme envoyé ».
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- Canal du premier envoi et de la dernière relance (null = e-mail, ancien envoi)
alter table public.survey_invitations
  add column sent_channel          text check (sent_channel in ('email', 'whatsapp')),
  add column last_reminder_channel text check (last_reminder_channel in ('email', 'whatsapp'));

-- Marquer une invitation ou une relance comme envoyée par WhatsApp.
-- Règles identiques aux e-mails : pas avant l'ouverture ni après la clôture,
-- relance seulement sans réponse, jamais deux fois le même jour (heure de Lomé).
create function public.survey_admin_mark_sent(p_invitation_id uuid, p_kind text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_inv    record;
  v_today  timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
begin
  perform public.survey_require_admin();
  if p_kind not in ('invite', 'reminder') then
    raise exception 'invalid_kind';
  end if;

  select i.id, i.survey_id, i.member_id, i.sent_at, i.last_reminded_at, i.revoked_at,
         s.status, s.opens_at, s.closes_at, s.is_test,
         exists (select 1 from public.survey_responses r where r.invitation_id = i.id) as responded
    into v_inv
    from public.survey_invitations i
    join public.surveys s on s.id = i.survey_id
   where i.id = p_invitation_id
   for update of i;
  if not found then
    raise exception 'not_found';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'revoked';
  end if;
  if not v_inv.is_test and (v_inv.status <> 'active' or now() < v_inv.opens_at or now() > v_inv.closes_at) then
    raise exception 'survey_not_open';
  end if;

  if p_kind = 'invite' then
    if v_inv.sent_at is not null then
      return jsonb_build_object('ok', true, 'already', true);
    end if;
    update public.survey_invitations
       set sent_at = now(), sent_channel = 'whatsapp'
     where id = v_inv.id;
    perform public.survey_log_action(v_inv.survey_id, v_inv.id, v_inv.member_id, 'send_invite', 'whatsapp');
  else
    if v_inv.sent_at is null then
      raise exception 'not_invited';
    end if;
    if v_inv.responded then
      raise exception 'already_responded';
    end if;
    if v_inv.sent_at >= v_today or v_inv.last_reminded_at >= v_today then
      raise exception 'already_today';
    end if;
    update public.survey_invitations
       set last_reminded_at = now(),
           reminder_count = reminder_count + 1,
           last_reminder_channel = 'whatsapp'
     where id = v_inv.id;
    perform public.survey_log_action(v_inv.survey_id, v_inv.id, v_inv.member_id, 'send_reminder', 'whatsapp');
  end if;

  return jsonb_build_object('ok', true, 'already', false);
end;
$$;

revoke all on function public.survey_admin_mark_sent(uuid, text) from public, anon, authenticated;
grant execute on function public.survey_admin_mark_sent(uuid, text) to authenticated;

-- Suivi : on ajoute le canal (toujours sans token, sans Q2/Q3/Q4)
create or replace function public.survey_admin_overview(p_survey_id uuid)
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
             'sent_channel', case when i.sent_at is null then null else coalesce(i.sent_channel, 'email') end,
             'last_reminded_at', i.last_reminded_at,
             'last_reminder_channel', case when i.last_reminded_at is null then null else coalesce(i.last_reminder_channel, 'email') end,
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

revoke all on function public.survey_admin_overview(uuid) from public, anon, authenticated;
grant execute on function public.survey_admin_overview(uuid) to authenticated;

commit;

-- ════════════════════════════════════════════════════════════════════════════
-- ROLLBACK (manuel)
-- begin;
-- drop function if exists public.survey_admin_mark_sent(uuid, text);
-- alter table public.survey_invitations drop column if exists sent_channel,
--                                       drop column if exists last_reminder_channel;
-- -- puis recréer survey_admin_overview dans sa version de 20261228_survey_age2027.sql
-- commit;
-- ════════════════════════════════════════════════════════════════════════════
