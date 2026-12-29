-- Run on a disposable migrated Supabase database as the database owner.
-- psql -v ON_ERROR_STOP=1 -f supabase/checks/season_scoring.sql
begin;
set local plpgsql.check_asserts = on;
-- Exercise the legacy write path. The default is restored by the final rollback.
alter table public.seasons alter column stage_format set default 'legacy';

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_champ uuid;
  v_season uuid;
  v_active uuid;
  v_archive uuid;
  v_team_a uuid;
  v_team_b uuid;
  v_team_z uuid;
  v_driver_a uuid;
  v_driver_b uuid;
  v_driver_z uuid;
  v_scoring uuid;
  v_generation uuid;
  v_first uuid := gen_random_uuid();
  v_second uuid := gen_random_uuid();
  v_results jsonb;
  v_team_points jsonb;
  v_driver_points jsonb;
begin
  insert into auth.users (id, email) values (v_owner, v_owner || '@example.test');
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner)::text, true);
  insert into public.championships (title) values ('Team standings check') returning id into v_champ;
  select id into strict v_season from public.seasons where championship_id = v_champ;

  insert into public.teams (championship_id, season_id, name) values (v_champ, v_season, 'A') returning id into v_team_a;
  insert into public.teams (championship_id, season_id, name) values (v_champ, v_season, 'B') returning id into v_team_b;
  insert into public.teams (championship_id, season_id, name) values (v_champ, v_season, 'Z') returning id into v_team_z;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (v_champ, v_season, v_team_a, 'A', 'Driver') returning id into v_driver_a;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (v_champ, v_season, v_team_b, 'B', 'Driver') returning id into v_driver_b;
  insert into public.drivers (championship_id, season_id, team_id, first_name, last_name)
    values (v_champ, v_season, v_team_z, 'Z', 'Driver') returning id into v_driver_z;
  insert into public.scoring_systems (championship_id, season_id, name, points)
    values (v_champ, v_season, 'Race', array[25,18]) returning id into v_scoring;

  begin
    update public.scoring_systems set points = array[25, -1] where id = v_scoring;
    raise exception 'Negative points unexpectedly accepted' using errcode = 'XX000';
  exception when check_violation then
    null;
  end;

  perform public.initialize_standings(v_champ, v_season, array[v_team_a, v_team_b], array[v_driver_z]);
  select generation into strict v_generation from public.standings where season_id = v_season;
  v_results := jsonb_build_array(
    jsonb_build_object('driverId', v_driver_a, 'teamId', v_team_a, 'position', 1, 'points', 25),
    jsonb_build_object('driverId', v_driver_z, 'teamId', v_team_z, 'position', 2, 'points', 18)
  );

  perform public.confirm_stage(v_champ, v_season, v_generation, v_first,
    'First', 'Track', '2026-10-01', 'race', v_scoring, array[v_driver_a, v_driver_z], v_results);
  select team_points, driver_points into strict v_team_points, v_driver_points
    from public.standings where season_id = v_season;
  assert v_team_points = jsonb_build_object(v_team_a::text, 25, v_team_b::text, 0);
  assert v_driver_points -> v_driver_z::text ->> 'points' = '18';
  assert (select results -> 1 ->> 'teamId' = v_team_z::text and results -> 1 ->> 'countsForTeam' = 'false'
    from public.stages where id = v_first);

  -- Credit the driver's new team going forward and preserve earlier attribution.
  update public.drivers set team_id = v_team_b where id = v_driver_a;
  v_results := jsonb_set(v_results, '{0,teamId}', to_jsonb(v_team_b));
  perform public.confirm_stage(v_champ, v_season, v_generation, v_second,
    'Second', 'Track', '2026-10-08', 'race', v_scoring, array[v_driver_a, v_driver_z], v_results);
  assert (select team_points = jsonb_build_object(v_team_a::text, 25, v_team_b::text, 25)
    from public.standings where season_id = v_season);
  perform public.delete_stage(v_champ, v_season, v_second);
  perform public.delete_stage(v_champ, v_season, v_first);
  assert (select team_points = jsonb_build_object(v_team_a::text, 0, v_team_b::text, 0)
    from public.standings where season_id = v_season);

  v_active := public.create_season(v_champ, 'Active');
  insert into public.seasons (championship_id, name, is_active, finished_at)
    values (v_champ, 'Archive', false, now()) returning id into v_archive;
  perform public.delete_season(v_champ, v_archive);
  assert (select is_active from public.seasons where id = v_active);

  begin
    perform public.set_active_season(v_season);
    raise exception 'Archive unexpectedly reactivated' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Завершённый или удалённый сезон%';
  end;
  perform public.delete_season(v_champ, v_active);
  assert (select count(*) = 0 from public.seasons where championship_id = v_champ and is_active);

  insert into public.seasons (championship_id, name, is_active)
    values (v_champ, 'Waiting', false) returning id into v_active;
  insert into public.seasons (championship_id, name, is_active)
    values (v_champ, 'Temporary', true) returning id into v_archive;
  perform public.delete_season(v_champ, v_archive);
  assert (select is_active and finished_at is null from public.seasons where id = v_active);
  perform public.finish_season(v_champ, v_active);
  assert (select not is_active and finished_at is not null from public.seasons where id = v_active);

  assert (select count(*) = 2 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename in ('seasons', 'season_awards'));
end;
$$;

rollback;
