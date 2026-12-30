import { supabase } from '@/lib/supabase';
import type { RaceRound, RaceSession, StageResultRow } from '@/types';
import { rowToRaceRound, rowToRaceSession } from './mappers';
import type { SessionLapTimesRow } from '@/lib/database.types';

export interface SeasonScope {
  championshipId: string;
  seasonId: string;
}

export async function list({ championshipId, seasonId }: SeasonScope) {
  const [rounds, sessions] = await Promise.all([
    supabase.from('race_rounds').select('*').eq('championship_id', championshipId).eq('season_id', seasonId)
      .order('starts_on', { ascending: false }).order('id'),
    supabase.from('race_sessions').select('*').eq('championship_id', championshipId).eq('season_id', seasonId)
      .order('session_date').order('sort_order').order('id'),
  ]);
  if (rounds.error) throw new Error(rounds.error.message);
  if (sessions.error) throw new Error(sessions.error.message);
  return {
    rounds: (rounds.data ?? []).map(rowToRaceRound),
    sessions: (sessions.data ?? []).map(rowToRaceSession),
  };
}

export async function getLapTimes(resultId: string): Promise<Record<string, number>> {
  const { data, error } = await supabase.from('session_lap_times').select('*').eq('stage_id', resultId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SessionLapTimesRow | null)?.times ?? {};
}

export async function saveRound(scope: SeasonScope, round: RaceRound, create: boolean) {
  const { error } = await supabase.rpc('save_race_round', {
    p_champ: scope.championshipId, p_season: scope.seasonId, p_id: round.id,
    p_name: round.name, p_track: round.track, p_country: round.country,
    p_start: round.startsOn, p_end: round.endsOn || null, p_cover: round.cover || null, p_create: create,
  } as never);
  if (error) throw new Error(error.message);
}

export async function saveSession(scope: SeasonScope, session: Omit<RaceSession, 'revision'>, create: boolean) {
  const { error } = await supabase.rpc('save_race_session', {
    p_champ: scope.championshipId, p_season: scope.seasonId, p_round: session.roundId, p_id: session.id,
    p_name: session.name, p_type: session.type, p_date: session.date, p_order: session.order,
    p_show_times: session.showLapTimes, p_create: create,
    p_time_limit_minutes: session.timeLimitMinutes,
  } as never);
  if (error) throw new Error(error.message);
}

export interface SessionConfirmation {
  id: string;
  revision: string;
  generation: string | null;
  scoringId: string | null;
  results: StageResultRow[];
  times: Record<string, number>;
  gridSource: string | null;
  fastestLapMs: number | null;
  expectedResultId?: string;
}

export async function confirm(scope: SeasonScope, sessionId: string, confirmation: SessionConfirmation) {
  const { error } = await supabase.rpc('confirm_race_session', {
    p_champ: scope.championshipId, p_season: scope.seasonId, p_session: sessionId,
    p_revision: confirmation.revision, p_operation: confirmation.id, p_generation: confirmation.generation,
    p_scoring: confirmation.scoringId, p_results: confirmation.results, p_times: confirmation.times,
    p_grid_source: confirmation.gridSource, p_fastest_lap_ms: confirmation.fastestLapMs,
    p_expected_result: confirmation.expectedResultId ?? null,
  } as never);
  if (error) throw error;
}

export async function finalizeRound(scope: SeasonScope, roundId: string, resultIds: string[], reopenedAt: string | null) {
  const { error } = await supabase.rpc('finalize_race_round', {
    p_champ: scope.championshipId, p_season: scope.seasonId, p_round: roundId, p_results: resultIds,
    p_reopened_at: reopenedAt,
  } as never);
  if (error) throw new Error(error.message);
}

export async function reopenRound(scope: SeasonScope, roundId: string, finalizedAt: string) {
  const { error } = await supabase.rpc('reopen_race_round', {
    p_champ: scope.championshipId, p_season: scope.seasonId, p_round: roundId, p_finalized_at: finalizedAt,
  } as never);
  if (error) throw new Error(error.message);
}

export async function remove(scope: SeasonScope, id: string, kind: 'round' | 'session' | 'result') {
  const { error } = await supabase.rpc('remove_race_item', {
    p_champ: scope.championshipId, p_season: scope.seasonId, p_id: id, p_kind: kind,
  } as never);
  if (error) throw new Error(error.message);
}
