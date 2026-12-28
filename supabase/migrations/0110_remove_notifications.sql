begin;

drop trigger if exists trg_after_stage_ins_notify on public.stages;
drop trigger if exists trg_after_editor_ins_notify on public.championship_editors;
drop trigger if exists trg_after_champ_status_notify on public.championships;

drop function if exists public.notify_stage_confirmed();
drop function if exists public.notify_editor_joined();
drop function if exists public.notify_championship_moderated();
drop function if exists public.create_notification(uuid, uuid, text, jsonb);

-- Dropping the table also removes its Realtime publication membership and
-- any Database Webhook triggers attached to it.
drop table if exists public.notifications;
drop table if exists public.push_subscriptions;

commit;
