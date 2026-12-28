import { supabase } from '@/lib/supabase';
import type { Season } from '@/types';
import { rowToSeason } from './mappers';

export async function list(championshipId: string): Promise<Season[]> {
  const { data, error } = await supabase
    .from('seasons')
    .select('*')
    .eq('championship_id', championshipId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []).map(rowToSeason);
}

export async function create(championshipId: string, name: string): Promise<string> {
  const { data: newId, error } = await supabase.rpc('create_season', {
    champ_id: championshipId,
    season_name: name,
  } as never);
  if (error) throw new Error(error.message);
  return newId as string;
}

export async function setActive(id: string): Promise<void> {
  const { error } = await supabase.rpc('set_active_season', { season_id: id } as never);
  if (error) throw new Error(error.message);
}

export async function update(id: string, name: string): Promise<void> {
  const { error } = await supabase
    .from('seasons')
    .update({ name } as never)
    .eq('id', id);
  if (error) throw new Error(error.message);
}

export async function finish(championshipId: string, seasonId: string): Promise<void> {
  const { error } = await supabase.rpc('finish_season', {
    p_champ: championshipId,
    p_season: seasonId,
  } as never);
  if (error) throw new Error(error.message);
}

export async function remove(championshipId: string, seasonId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_season', {
    p_champ: championshipId,
    p_season: seasonId,
  } as never);
  if (error) throw new Error(error.message);
}

export async function setAwardsEnabled(id: string, enabled: boolean): Promise<void> {
  // Переключение публичной вкладки «Награды» для сезона (RLS seasons_write:
  // has_championship_permission(..., 'settings')).
  const { error } = await supabase
    .from('seasons')
    .update({ has_awards: enabled } as never)
    .eq('id', id);
  if (error) throw new Error(error.message);
}
