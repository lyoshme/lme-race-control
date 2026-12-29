import { useCallback } from 'react';
import { useSupabaseQuery } from '@/hooks/useSupabaseQuery';
import { list } from '@/lib/api/raceProgram';

export function useRaceProgram(championshipId: string, seasonId: string, enabled: boolean) {
  const fetcher = useCallback(
    () => enabled && seasonId ? list({ championshipId, seasonId }) : Promise.resolve({ rounds: [], sessions: [] }),
    [championshipId, seasonId, enabled],
  );
  const filter = { filter: 'season_id=eq.' + seasonId, includeDeletes: true };
  return useSupabaseQuery(fetcher, enabled && seasonId ? [
    { table: 'race_rounds', ...filter },
    { table: 'race_sessions', ...filter },
  ] : [], [championshipId, seasonId, enabled]);
}
