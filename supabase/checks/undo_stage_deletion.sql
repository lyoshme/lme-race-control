-- Run against a disposable migrated Supabase database as the database owner.
-- psql -v ON_ERROR_STOP=1 -f supabase/checks/undo_stage_deletion.sql
begin;
set local plpgsql.check_asserts = on;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_champ uuid;
  v_season uuid;
  v_legacy uuid;
  v_round uuid := gen_random_uuid();
  v_session uuid := gen_random_uuid();
  v_result uuid := gen_random_uuid();
  v_legacy_result uuid := gen_random_uuid();
  v_team uuid;
  v_driver uuid;
  v_legacy_driver uuid;
  v_scoring uuid;
  v_legacy_scoring uuid;
  v_generation uuid;
  v_revision timestamptz;
  v_updated_at timestamptz;
  v_undo uuid;
  v_rows jsonb;
  v_saved jsonb;
begin
  insert into auth.users (id, email) values (v_owner, v_owner || '@example.test');
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner)::text, true);
  insert into public.championships (title) values ('Undo check') returning id into v_champ;
  select id into strict v_season from public.seasons where championship_id = v_champ;

  insert into public.teams (championship_id, season_id, name) values (v_champ, v_season, 'Original team') returning id into v_team;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (v_champ, v_season, v_team, 'Test', 'Driver') returning id into v_driver;
  insert into public.scoring_systems (championship_id, season_id, name, points)
    values (v_champ, v_season, 'Qualifying', '{5}') returning id into v_scoring;
  perform public.initialize_standings(v_champ, v_season, array[v_team], '{}');
  select generation into strict v_generation from public.standings where season_id = v_season;

  perform public.save_race_round(v_champ, v_season, v_round, 'Monza', 'Monza', 'IT', '2027-06-12', null, null, true);
  perform public.save_race_session(v_champ, v_season, v_round, v_session, 'Qualifying', 'qualifying', '2027-06-12', 1, false, true, 20);
  select updated_at into strict v_revision from public.race_sessions where id = v_session;
  v_rows := jsonb_build_array(jsonb_build_object('driverId', v_driver, 'teamId', v_team, 'position', 1, 'points', 5));
  perform public.confirm_race_session(v_champ, v_season, v_session, v_revision, v_result, v_generation, v_scoring,
    v_rows, jsonb_build_object(v_driver::text, 83004), null, null);
  select to_jsonb(s) into strict v_saved from public.stages s where id = v_result;

  v_undo := public.delete_stage_with_undo(v_champ, v_season, v_round, true);
  assert v_undo is not null;
  assert not exists (select 1 from public.race_rounds where id = v_round);
  assert not exists (select 1 from public.session_lap_times where stage_id = v_result);
  assert (select (team_points->>v_team::text)::int = 0 from public.standings where season_id = v_season);

  update public.drivers set team_id = null where id = v_driver;
  perform public.undo_stage_deletion(v_champ, v_season, v_undo);
  perform public.undo_stage_deletion(v_champ, v_season, v_undo);
  assert (select to_jsonb(s) = v_saved from public.stages s where id = v_result);
  assert (select time_limit_minutes = 20 and not show_lap_times from public.race_sessions where id = v_session);
  assert (select times = jsonb_build_object(v_driver::text, 83004) from public.session_lap_times where stage_id = v_result);
  assert (select (team_points->>v_team::text)::int = 5 from public.standings where season_id = v_season);

  v_undo := public.delete_stage_with_undo(v_champ, v_season, v_round, true);
  select updated_at into strict v_updated_at from public.standings where season_id = v_season;
  perform public.reset_session_standings(v_champ, v_season, v_generation, v_updated_at);
  perform public.initialize_standings(v_champ, v_season, '{}', array[v_driver]);
  begin
    perform public.undo_stage_deletion(v_champ, v_season, v_undo);
    raise exception 'Undo unexpectedly restored results after reset' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Зачёт был сброшен%';
  end;
  assert not exists (select 1 from public.race_rounds where id = v_round);

  insert into public.seasons (championship_id, name, is_active, stage_format)
    values (v_champ, 'Legacy', false, 'legacy') returning id into v_legacy;
  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (v_champ, v_legacy, 'Test', 'Legacy') returning id into v_legacy_driver;
  insert into public.scoring_systems (championship_id, season_id, name, points)
    values (v_champ, v_legacy, 'Race', '{25}') returning id into v_legacy_scoring;
  perform public.initialize_standings(v_champ, v_legacy, '{}', array[v_legacy_driver]);
  select generation into strict v_generation from public.standings where season_id = v_legacy;
  v_rows := jsonb_build_array(jsonb_build_object('driverId', v_legacy_driver, 'position', 1, 'points', 25));
  perform public.confirm_stage(v_champ, v_legacy, v_generation, v_legacy_result, 'Race', 'Monza', '2027-06-12', 'race',
    v_legacy_scoring, array[v_legacy_driver], v_rows);
  v_undo := public.delete_stage_with_undo(v_champ, v_legacy, v_legacy_result, false);
  assert not exists (select 1 from public.stages where id = v_legacy_result);
  delete from public.scoring_systems where id = v_legacy_scoring;
  perform public.undo_stage_deletion(v_champ, v_legacy, v_undo);
  assert (select scoring_id is null and results->0->>'points' = '25' from public.stages where id = v_legacy_result);
  assert (select driver_points->v_legacy_driver::text->>'points' = '25' from public.standings where season_id = v_legacy);
end;
$$;

rollback;
