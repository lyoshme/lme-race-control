-- Run against a disposable migrated Supabase database as the database owner.
-- psql -v ON_ERROR_STOP=1 -f supabase/checks/stage_format_rollout.sql
begin;
set local plpgsql.check_asserts = on;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_editor uuid := gen_random_uuid();
  v_champ uuid;
  v_new_season uuid;
  v_waiting uuid;
  v_legacy uuid;
  v_archive uuid;
  v_waiting_driver uuid;
  v_legacy_driver uuid;
  v_archive_driver uuid;
  v_generation uuid;
  v_version timestamptz;
  v_round uuid := gen_random_uuid();
begin
  insert into auth.users (id, email)
    values (v_owner, v_owner || '@example.test'), (v_editor, v_editor || '@example.test');
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner)::text, true);
  insert into public.championships (title) values ('Format rollout check') returning id into v_champ;
  insert into public.championship_editors (championship_id, user_id, can_manage_settings, can_manage_stages)
    values (v_champ, v_editor, false, true);
  select id into strict v_new_season from public.seasons where championship_id = v_champ;
  assert (select stage_format = 'sessions' and not stage_format_pending from public.seasons where id = v_new_season);

  insert into public.seasons (championship_id, name, is_active, stage_format, stage_format_pending)
    values (v_champ, 'Waiting for first standings', false, 'legacy', true) returning id into v_waiting;
  insert into public.seasons (championship_id, name, is_active, stage_format)
    values (v_champ, 'Standings opened before the migration', false, 'legacy') returning id into v_legacy;
  insert into public.seasons (championship_id, name, is_active, stage_format, stage_format_pending)
    values (v_champ, 'Finished before opening standings', false, 'legacy', true) returning id into v_archive;

  perform public.set_active_season(v_archive);
  perform public.finish_season(v_champ, v_archive);
  perform public.set_active_season(v_waiting);
  assert (select stage_format = 'legacy' and stage_format_pending from public.seasons where id = v_waiting);

  begin
    update public.seasons set stage_format = 'sessions', stage_format_pending = false where id = v_waiting;
    raise exception 'Direct promotion unexpectedly succeeded' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Формат этапов определяется%';
  end;
  begin
    perform public.initialize_standings(v_champ, v_waiting, '{}', '{}');
    raise exception 'Initialization without entrants unexpectedly succeeded' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Выберите хотя бы одного пилота%';
  end;
  assert (select stage_format = 'legacy' and stage_format_pending from public.seasons where id = v_waiting);
  assert not exists (select 1 from public.standings where season_id = v_waiting);

  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (v_champ, v_waiting, 'First', 'Driver') returning id into v_waiting_driver;
  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (v_champ, v_legacy, 'Legacy', 'Driver') returning id into v_legacy_driver;
  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (v_champ, v_archive, 'Archive', 'Driver') returning id into v_archive_driver;

  perform set_config('request.jwt.claim.sub', v_editor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_editor)::text, true);
  set local role authenticated;
  perform public.initialize_standings(v_champ, v_waiting, '{}', array[v_waiting_driver]);
  reset role;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner)::text, true);
  assert (select stage_format = 'sessions' and not stage_format_pending from public.seasons where id = v_waiting);
  assert (select initialized from public.standings where season_id = v_waiting);
  perform public.save_race_round(v_champ, v_waiting, v_round, 'Monza', 'Monza', 'IT', '2027-06-12', null, null, true);

  select generation, updated_at into strict v_generation, v_version from public.standings where season_id = v_waiting;
  perform public.reset_session_standings(v_champ, v_waiting, v_generation, v_version);
  assert (select stage_format = 'sessions' from public.seasons where id = v_waiting);
  assert exists (select 1 from public.race_rounds where id = v_round);

  perform public.initialize_standings(v_champ, v_legacy, '{}', array[v_legacy_driver]);
  select generation, updated_at into strict v_generation, v_version from public.standings where season_id = v_legacy;
  perform public.reset_standings(v_champ, v_legacy, v_generation, v_version);
  perform public.initialize_standings(v_champ, v_legacy, '{}', array[v_legacy_driver]);
  assert (select stage_format = 'legacy' and not stage_format_pending from public.seasons where id = v_legacy);

  perform public.initialize_standings(v_champ, v_archive, '{}', array[v_archive_driver]);
  assert (select stage_format = 'legacy' and finished_at is not null from public.seasons where id = v_archive);
end;
$$;

rollback;
