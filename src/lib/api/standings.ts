import { supabase } from '@/lib/supabase';
import type { Standings } from '@/types';
import { rowToStandings } from './mappers';

export async function get(championshipId: string, seasonId: string): Promise<Standings | null> {
  const { data, error } = await supabase
    .from('standings')
    .select('*')
    .eq('championship_id', championshipId)
    .eq('season_id', seasonId)
    .maybeSingle();
  if (error) throw error;
  return data ? rowToStandings(data) : null;
}

export async function initialize(
  championshipId: string, seasonId: string, teamIds: string[], driverIds: string[],
): Promise<void> {
  const { error } = await supabase.rpc('initialize_standings', {
    p_champ: championshipId,
    p_season: seasonId,
    p_teams: teamIds,
    p_drivers: driverIds,
  } as never);
  if (error) throw error;
}

export async function reset(standings: Standings, grouped = false): Promise<void> {
  const { error } = await supabase.rpc(grouped ? 'reset_session_standings' : 'reset_standings', {
    p_champ: standings.championshipId,
    p_season: standings.seasonId,
    p_generation: standings.generation,
    p_updated_at: standings.updatedAt,
  } as never);
  if (error) throw error;
}
