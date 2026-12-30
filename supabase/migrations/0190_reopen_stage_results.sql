begin;

alter table public.race_rounds add column reopened_at timestamptz;

create or replace function public.protect_finalized_race_round()
returns trigger language plpgsql set search_path = public as $$
begin
  -- Authenticated clients have no direct write policy on race_rounds.
  -- Allow the reopen RPC to change status without changing stage metadata.
  if tg_op = 'UPDATE' then
    if new.finalized_at is null and new.reopened_at is not null
      and new.reopened_at is distinct from old.reopened_at
      and (to_jsonb(new) - array['finalized_at', 'reopened_at'])
        = (to_jsonb(old) - array['finalized_at', 'reopened_at']) then
      return new;
    end if;
  end if;
  perform public.check_race_round_open(old.id);
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create function public.reopen_race_round(
  p_champ uuid, p_season uuid, p_round uuid, p_finalized_at timestamptz
)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_finalized timestamptz;
begin
  perform public.lock_session_season(p_champ, p_season);

  select finalized_at into v_finalized from public.race_rounds
    where id = p_round and season_id = p_season and championship_id = p_champ;
  if not found then raise exception 'Этап удалён'; end if;
  if v_finalized is null then return; end if;
  if v_finalized is distinct from p_finalized_at then
    raise exception 'Итоги уже обновились. Откройте свежий протокол этапа.';
  end if;

  update public.race_rounds set finalized_at = null, reopened_at = clock_timestamp()
    where id = p_round and season_id = p_season and championship_id = p_champ;
end;
$$;

-- An approval left open in another window must not re-lock a reopened stage.
-- Clients that omit the new argument can still approve stages never reopened.
drop function public.finalize_race_round(uuid, uuid, uuid, uuid[]);

create function public.finalize_race_round(
  p_champ uuid, p_season uuid, p_round uuid, p_results uuid[], p_reopened_at timestamptz default null
)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare
  v_finalized timestamptz;
  v_reopened timestamptz;
  v_current uuid[];
begin
  perform public.lock_session_season(p_champ, p_season);

  select finalized_at, reopened_at into v_finalized, v_reopened from public.race_rounds
    where id = p_round and season_id = p_season and championship_id = p_champ;
  if not found then raise exception 'Этап удалён'; end if;
  if v_reopened is distinct from p_reopened_at then
    raise exception 'Этап вернули к редактированию. Проверьте протоколы перед утверждением.';
  end if;
  if v_finalized is not null then return v_finalized; end if;

  select array_agg(r.id order by r.id) into v_current
    from public.stages r join public.race_sessions s on s.id = r.session_id
    where s.round_id = p_round;
  if v_current is null then raise exception 'Сначала сохраните результаты этапа'; end if;
  if v_current is distinct from (select array_agg(id order by id) from unnest(p_results) as item(id)) then
    raise exception 'Результаты изменились. Проверьте протоколы перед завершением этапа.';
  end if;

  if exists (
    select 1 from public.stages r join public.race_sessions s on s.id = r.session_id
    left join public.session_lap_times t on t.stage_id = r.id
    where s.round_id = p_round and s.time_limit_minutes is not null
      and not public.race_result_is_ordered_by_time(r.results, coalesce(t.times, '{}'::jsonb))
  ) then
    raise exception 'Откройте и пересохраните протоколы сессий с лимитом времени';
  end if;

  update public.race_rounds set finalized_at = clock_timestamp() where id = p_round
    returning finalized_at into v_finalized;
  return v_finalized;
end;
$$;

revoke execute on function public.reopen_race_round(uuid, uuid, uuid, timestamptz),
  public.finalize_race_round(uuid, uuid, uuid, uuid[], timestamptz) from public, anon;
grant execute on function public.reopen_race_round(uuid, uuid, uuid, timestamptz),
  public.finalize_race_round(uuid, uuid, uuid, uuid[], timestamptz) to authenticated, service_role;

commit;
