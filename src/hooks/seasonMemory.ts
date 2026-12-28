import { useCallback, useState } from 'react';
import type { Season } from '@/types';

/**
 * Память выбора сезона и последней публичной вкладки.
 *
 * Выбор сезона сознательно живёт в React state страниц (не в URL), поэтому
 * при переходах «публичная страница → профиль пилота → назад» страница
 * пересоздавалась и возвращалась на активный (последний) сезон. Здесь
 * последний ВЫБРАННЫЙ пользователем сезон сохраняется в localStorage
 * (отдельная ключ пара на чемпионат): переживает навигацию и перезагрузку.
 * Неявный выбор пользователя не запоминается: первое открытие ссылки
 * и/или просроченный (удалённый) id дисциплинируются к активному сезону.
 */
const SEASON_PREFIX = 'lmerc.season.';
const TAB_PREFIX = 'lmerc.publicTab.';

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    // Приватный режим / заблокированный localStorage — живём без памяти
    return '';
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* см. read */
  }
}

/* -------------------- Сезон -------------------- */

/** Запомнить сезон чемпионата (явный выбор или сезон просмотренного профиля). */
export function rememberSeason(championshipId: string, seasonId: string): void {
  write(SEASON_PREFIX + championshipId, seasonId);
}

/** Хук: [seasonId, setSeasonId] с сохранением явного выбора между визитами. */
export function usePersistedSeason(
  championshipId: string,
  seasons: Season[] | null | undefined,
): [string, (seasonId: string) => void] {
  const [selection, setSelection] = useState(() => ({
    championshipId,
    id: read(SEASON_PREFIX + championshipId),
  }));
  const preferredId = selection.championshipId === championshipId
    ? selection.id
    : read(SEASON_PREFIX + championshipId);

  // The refreshed list can arrive after a successful creation. Keep the
  // explicit selection while displaying the best available season.
  const season = seasons?.find((item) => item.id === preferredId)
    ?? seasons?.find((item) => item.isActive)
    ?? (seasons && seasons[seasons.length - 1]);

  const setSeasonId = useCallback((id: string) => {
    setSelection({ championshipId, id });
    rememberSeason(championshipId, id);
  }, [championshipId]);
  const seasonId = season?.id ?? '';

  return [seasonId, setSeasonId];
}

/* -------------------- Публичная вкладка -------------------- */

/** Запомнить вкладку публичной страницы (для «Назад к чемпионату»). */
export function rememberPublicTab(championshipId: string, tab: string): void {
  write(TAB_PREFIX + championshipId, tab);
}

/** Последняя просмотренная вкладка публичной страницы ('' — нет памяти). */
export function readRememberedPublicTab(championshipId: string): string {
  return read(TAB_PREFIX + championshipId);
}
