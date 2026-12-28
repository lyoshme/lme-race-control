begin;

-- Serialize changes to the active flag per championship.
create function public.lock_championship_seasons(p_champ uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not public.has_championship_permission(p_champ, 'settings') then
    raise exception 'Недостаточно прав для управления сезонами';
  end if;
  -- Allow foreign-key checks from stage confirmation while serializing season changes.
  perform 1 from public.championships where id = p_champ for no key update;
  if not found then
    raise exception 'Чемпионат не найден';
  end if;
end;
$$;
revoke execute on function public.lock_championship_seasons(uuid) from public, anon, authenticated;

create or replace function public.create_season(champ_id uuid, season_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new_id uuid;
begin
  if nullif(btrim(season_name), '') is null then
    raise exception 'Укажите название сезона';
  end if;
  perform public.lock_championship_seasons(champ_id);

  update public.seasons
     set is_active = false, finished_at = now()
   where championship_id = champ_id and is_active;

  insert into public.seasons (championship_id, name, is_active)
  values (champ_id, btrim(season_name), true)
  returning id into v_new_id;
  return v_new_id;
end;
$$;

create or replace function public.set_active_season(season_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_champ uuid;
begin
  select championship_id into v_champ from public.seasons where id = season_id;
  if not found then
    raise exception 'Сезон не найден';
  end if;
  perform public.lock_championship_seasons(v_champ);

  perform 1 from public.seasons where id = season_id and finished_at is null for update;
  if not found then
    raise exception 'Завершённый или удалённый сезон нельзя активировать';
  end if;

  update public.seasons set is_active = false
    where championship_id = v_champ and id <> season_id and is_active;
  update public.seasons set is_active = true where id = season_id and not is_active;
end;
$$;

create function public.finish_season(p_champ uuid, p_season uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.lock_championship_seasons(p_champ);
  update public.seasons set is_active = false, finished_at = now()
    where id = p_season and championship_id = p_champ and is_active;
  if not found then
    raise exception 'Завершить можно только активный сезон';
  end if;
end;
$$;

create function public.delete_season(p_champ uuid, p_season uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_active boolean;
begin
  perform public.lock_championship_seasons(p_champ);
  -- Match the lock order of stage writes before running the foreign-key cascades.
  select is_active into v_was_active from public.seasons
    where id = p_season and championship_id = p_champ for update;
  if not found then
    raise exception 'Сезон не найден';
  end if;

  delete from public.seasons where id = p_season and championship_id = p_champ;
  if v_was_active then
    update public.seasons set is_active = true
      where id = (
        select id from public.seasons where championship_id = p_champ and finished_at is null
        order by created_at desc, id desc limit 1
      );
  end if;
end;
$$;

revoke execute on function public.finish_season(uuid, uuid) from public, anon;
revoke execute on function public.delete_season(uuid, uuid) from public, anon;
grant execute on function public.finish_season(uuid, uuid) to authenticated, service_role;
grant execute on function public.delete_season(uuid, uuid) to authenticated, service_role;

do $$
begin
  alter publication supabase_realtime add table public.seasons;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.season_awards;
exception when duplicate_object then null;
end $$;

commit;
