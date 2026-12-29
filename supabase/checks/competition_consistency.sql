-- Run against a disposable migrated Supabase database as the database owner.
-- psql -v ON_ERROR_STOP=1 -f supabase/checks/competition_consistency.sql
begin;
set local plpgsql.check_asserts = on;
-- Exercise the legacy write path. The default is restored by the final rollback.
alter table public.seasons alter column stage_format set default 'legacy';

create function pg_temp.fail_standings_delete()
returns trigger language plpgsql as $$
begin
  raise exception 'test delete failure';
end;
$$;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_champ uuid;
  v_first uuid;
  v_second uuid;
  v_driver_a uuid;
  v_driver_b uuid;
  v_scoring uuid;
  v_stage uuid := gen_random_uuid();
  v_other_stage uuid := gen_random_uuid();
  v_generation uuid;
  v_updated_at timestamptz;
  v_result jsonb;
  v_wrong_result jsonb;
begin
  insert into auth.users (id, email) values (v_owner, v_owner || '@example.test');
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner)::text, true);
  insert into public.championships (title) values ('Consistency check') returning id into v_champ;
  select id into strict v_first from public.seasons where championship_id = v_champ;
  v_second := public.create_season(v_champ, 'Second season');

  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (v_champ, v_first, 'First', 'Driver') returning id into v_driver_a;
  insert into public.drivers (championship_id, season_id, first_name, last_name)
    values (v_champ, v_second, 'Second', 'Driver') returning id into v_driver_b;
  insert into public.scoring_systems (championship_id, season_id, name, points)
    values (v_champ, v_second, 'Race', array[25]) returning id into v_scoring;

  perform public.initialize_standings(v_champ, v_first, '{}', array[v_driver_a]);
  perform public.initialize_standings(v_champ, v_second, '{}', array[v_driver_b]);
  select generation, updated_at into strict v_generation, v_updated_at
    from public.standings where season_id = v_second;
  v_result := jsonb_build_array(jsonb_build_object('driverId', v_driver_b, 'position', 1, 'points', 25));
  v_wrong_result := jsonb_set(v_result, '{0,driverId}', to_jsonb(v_driver_a));

  begin
    perform public.confirm_stage(v_champ, v_second, v_generation, gen_random_uuid(),
      'Round', 'Track', '2026-10-01', 'race', v_scoring, array[v_driver_a], v_wrong_result);
    raise exception 'Cross-season confirmation unexpectedly succeeded' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Состав, порядок финиша%';
  end;
  assert (select count(*) = 0 from public.stages where season_id = v_second);

  for attempt in 1..2 loop
    assert public.confirm_stage(v_champ, v_second, v_generation, v_stage,
      'Round', 'Track', '2026-10-01', 'race', v_scoring, array[v_driver_b], v_result) = v_stage;
  end loop;
  assert (select count(*) = 1 from public.stages where season_id = v_second);
  assert (select driver_points -> v_driver_b::text ->> 'points' = '25'
    from public.standings where season_id = v_second);

  begin
    perform public.initialize_standings(v_champ, v_second, '{}', array[v_driver_b]);
    raise exception 'Repeated initialization unexpectedly succeeded' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Таблицы уже инициализированы%';
  end;
  assert (select driver_points -> v_driver_b::text ->> 'points' = '25'
    from public.standings where season_id = v_second);

  perform public.confirm_stage(v_champ, v_second, v_generation, v_other_stage,
    'Round', 'Track', '2026-10-01', 'race', v_scoring, array[v_driver_b], v_result);
  select updated_at into strict v_updated_at from public.standings where season_id = v_second;

  create trigger test_failed_reset before delete on public.standings for each row
    execute function pg_temp.fail_standings_delete();
  begin
    perform public.reset_standings(v_champ, v_second, v_generation, v_updated_at);
    raise exception 'Reset unexpectedly succeeded' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm = 'test delete failure';
  end;
  drop trigger test_failed_reset on public.standings;
  assert (select count(*) = 2 from public.stages where season_id = v_second);
  assert (select driver_points -> v_driver_b::text ->> 'points' = '50'
    from public.standings where season_id = v_second);

  perform public.reset_standings(v_champ, v_second, v_generation, v_updated_at);
  assert (select count(*) = 0 from public.stages where season_id = v_second);
  assert (select count(*) = 0 from public.standings where season_id = v_second);
  assert (select count(*) = 1 from public.standings where season_id = v_first);
  perform public.initialize_standings(v_champ, v_second, '{}', array[v_driver_b]);

  begin
    perform public.confirm_stage(v_champ, v_second, v_generation, gen_random_uuid(),
      'Round', 'Track', '2026-10-01', 'race', v_scoring, array[v_driver_b], v_result);
    raise exception 'Old wizard unexpectedly confirmed a stage' using errcode = 'XX000';
  exception when raise_exception then
    assert sqlerrm like 'Таблицы сезона изменились%';
  end;
  assert (select count(*) = 0 from public.stages where season_id = v_second);
end;
$$;

rollback;
