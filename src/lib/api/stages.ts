import { supabase } from '@/lib/supabase';
import type { Stage } from '@/types';
import { rowToStage } from './mappers';

export async function list(championshipId: string, seasonId: string): Promise<Stage[]> {
  const { data, error } = await supabase
    .from('stages')
    .select('*')
    .eq('championship_id', championshipId)
    .eq('season_id', seasonId)
    .order('stage_date', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(rowToStage);
}

/**
 * Создаёт этап и применяет его очки к standings в ОДНОЙ транзакции БД
 * (RPC confirm_stage). Раньше это были два независимых запроса — при сбое
 * второго этап оставался без очков, а параллельные подтверждения двух
 * редакторов могли перезаписать друг друга.
 */
export async function confirm(
  s: Omit<Stage, 'id' | 'createdAt'>,
  generation: string,
  confirmationId: string,
): Promise<Stage> {
  const { data: newId, error } = await supabase.rpc('confirm_stage', {
    p_champ: s.championshipId,
    p_season: s.seasonId,
    p_generation: generation,
    p_confirmation_id: confirmationId,
    p_name: s.name,
    p_track: s.track,
    p_date: s.date,
    p_type: s.type,
    p_scoring: s.scoringId,
    p_participants: s.participantIds,
    p_results: s.results,
  } as never);
  if (error) throw error;
  // Локальный объект для тоста/навигации; авторитетные данные придут по realtime.
  return { ...s, id: newId as string, createdAt: Date.now() };
}

/**
 * Удаляет этап и откатывает его очки из standings в ОДНОЙ транзакции БД
 * (RPC delete_stage). Идемпотентно: повторное удаление несуществующего этапа
 * не является ошибкой — двойной откат очков невозможен.
 */
export async function remove(stage: Pick<Stage, 'id' | 'championshipId' | 'seasonId'>): Promise<void> {
  const { error } = await supabase.rpc('delete_stage', {
    p_champ: stage.championshipId,
    p_season: stage.seasonId,
    p_stage: stage.id,
  } as never);
  if (error) throw error;
}
