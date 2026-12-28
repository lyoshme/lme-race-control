begin;

-- Keep the historical team on the result even when the start counts only
-- toward the driver's standings. Resolve the flag when the stage is saved.
create function public.snapshot_team_scoring()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_selected_team_ids uuid[];
begin
  select selected_team_ids into v_selected_team_ids
    from public.standings
    where championship_id = new.championship_id and season_id = new.season_id;

  select coalesce(jsonb_agg(
    result || jsonb_build_object(
      'countsForTeam',
      coalesce((result ->> 'teamId')::uuid = any(v_selected_team_ids), false)
    ) order by ordinal
  ), '[]'::jsonb)
    into new.results
    from jsonb_array_elements(new.results) with ordinality as entry(result, ordinal);
  return new;
end;
$$;

create trigger trg_stage_snapshot_team_scoring
  before insert on public.stages
  for each row execute function public.snapshot_team_scoring();

create or replace function public.recalc_standings(p_champ uuid, p_season uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_initialized boolean;
  v_selected_team_ids uuid[];
  v_driver_id text;
  v_team_id text;
  v_pos int;
  v_pts numeric;
  v_dp jsonb := '{}'::jsonb;
  v_tp jsonb := '{}'::jsonb;
  v_stage record;
  v_res record;
begin
  -- Блокируем строку standings до конца транзакции: параллельные
  -- подтверждения/удаления этапов сериализуются, последний пересчёт
  -- всегда видит полную историю этапов.
  select initialized, selected_team_ids
    into v_initialized, v_selected_team_ids
    from public.standings
   where championship_id = p_champ
     and season_id = p_season
     for update;

  -- Таблицы не инициализированы — пересчитывать нечего
  if not found or not v_initialized then
    return;
  end if;

  select coalesce(jsonb_object_agg(team_id, 0), '{}'::jsonb)
    into v_tp
    from unnest(v_selected_team_ids) as selected(team_id);

  -- Results created before this migration retain their original attribution.
  for v_stage in
    select results
      from public.stages
     where championship_id = p_champ
       and season_id = p_season
     order by created_at
  loop
    for v_res in
      select e.val as val
        from jsonb_array_elements(coalesce(v_stage.results, '[]'::jsonb)) as e(val)
    loop
      v_driver_id := v_res.val ->> 'driverId';
      v_team_id   := v_res.val ->> 'teamId';
      v_pos       := (v_res.val ->> 'position')::int;
      v_pts       := coalesce((v_res.val ->> 'points')::numeric, 0);

      if v_driver_id is not null then
        v_dp := v_dp || jsonb_build_object(
          v_driver_id,
          jsonb_build_object(
            'points',
            coalesce((v_dp -> v_driver_id ->> 'points')::numeric, 0) + v_pts,
            'wins',
            coalesce((v_dp -> v_driver_id ->> 'wins')::int, 0)
              + (case when v_pos = 1 then 1 else 0 end),
            'podiums',
            coalesce((v_dp -> v_driver_id ->> 'podiums')::int, 0)
              + (case when v_pos >= 1 and v_pos <= 3 then 1 else 0 end)
          )
        );
      end if;

      if v_team_id is not null and coalesce((v_res.val ->> 'countsForTeam')::boolean, true) then
        v_tp := v_tp || jsonb_build_object(
          v_team_id,
          coalesce((v_tp ->> v_team_id)::numeric, 0) + v_pts
        );
      end if;
    end loop;
  end loop;

  update public.standings
     set driver_points = v_dp,
         team_points = v_tp,
         updated_at = now()
   where championship_id = p_champ
     and season_id = p_season;
end;
$$;

commit;
