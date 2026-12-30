import { formatRaceDate } from '@/lib/raceDate';
import { useCallback, useEffect } from 'react';
import { motion } from 'framer-motion';
import { ChevronLeft, Trophy, Target, Medal, MapPin } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { CountryFlag } from '@/components/ui/CountryFlag';
import { useRouter } from '@/router';
import type { PublicTab } from '@/router';
import { readRememberedPublicTab, rememberSeason } from '@/hooks/seasonMemory';
import { useEntranceOnce } from '@/hooks/useEntranceOnce';
import { useSupabaseQuery } from '@/hooks/useSupabaseQuery';
import * as api from '@/lib/api';
import type { Driver, Stage, Standings, Team } from '@/types';
import { isRaceSession, STAGE_TYPE_LABELS } from '@/types';
import { useRaceProgram } from '@/features/stages/useRaceProgram';

/* Возврат «Назад к чемпионату» возвращает к вкладке, где пользователь был:
   вкладка запоминается при просмотре публичной страницы (см. seasonMemory). */
const PUBLIC_TAB_KEYS: PublicTab[] = [
  'overview',
  'drivers',
  'teams',
  'participants',
  'stages',
  'awards',
];
function rememberedPublicTab(championshipId: string): PublicTab {
  const value = readRememberedPublicTab(championshipId);
  return PUBLIC_TAB_KEYS.includes(value as PublicTab) ? (value as PublicTab) : 'overview';
}

function averagePosition(positions: number[], localized: boolean): string {
  if (!positions.length) return '—';
  const average = positions.reduce((sum, position) => sum + position, 0) / positions.length;
  return localized ? average.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : average.toFixed(1);
}

interface Props {
  championshipId: string;
  driverId: string;
}

export function DriverProfile({ championshipId, driverId }: Props) {
  const { goPublic } = useRouter();
  const entrance = useEntranceOnce(`driver:${driverId}`);

  const champFetcher = useCallback(
    () => api.championships.getById(championshipId),
    [championshipId],
  );
  const driverFetcher = useCallback(
    () => api.drivers.get(championshipId, driverId),
    [championshipId, driverId],
  );
  const champQ = useSupabaseQuery(champFetcher, [{ table: 'championships', filter: `id=eq.${championshipId}` }], [championshipId]);
  const driverQ = useSupabaseQuery<Driver | null>(
    driverFetcher,
    [{ table: 'drivers', filter: `id=eq.${driverId}`, includeDeletes: true }],
    [championshipId, driverId],
  );
  const driver = driverQ.data;
  const seasonId = driver?.seasonId ?? '';

  // Просмотренный сезон профиля запоминаем: «Назад к чемпионату» вернёт
  // на тот же сезон, каким его видел пользователь.
  useEffect(() => {
    if (seasonId) rememberSeason(championshipId, seasonId);
  }, [championshipId, seasonId]);

  const teamsFetcher = useCallback(
    () => seasonId ? api.teams.list(championshipId, seasonId) : Promise.resolve([]),
    [championshipId, seasonId],
  );
  const standingsFetcher = useCallback(
    () => seasonId ? api.standings.get(championshipId, seasonId) : Promise.resolve(null),
    [championshipId, seasonId],
  );
  const stagesFetcher = useCallback(
    () => seasonId ? api.stages.list(championshipId, seasonId) : Promise.resolve([]),
    [championshipId, seasonId],
  );

  const scope = { filter: `season_id=eq.${seasonId}`, includeDeletes: true };
  const teamsQ = useSupabaseQuery<Team[]>(teamsFetcher, seasonId ? [{ table: 'teams', ...scope }] : [], [championshipId, seasonId]);
  const standingsQ = useSupabaseQuery<Standings | null>(standingsFetcher, seasonId ? [{ table: 'standings', ...scope }] : [], [championshipId, seasonId]);
  const stagesQ = useSupabaseQuery<Stage[]>(stagesFetcher, seasonId ? [{ table: 'stages', ...scope }] : [], [championshipId, seasonId]);
  const seasonsFetcher = useCallback(() => api.seasons.list(championshipId), [championshipId]);
  const seasonsQ = useSupabaseQuery(seasonsFetcher, [
    { table: 'seasons', filter: `championship_id=eq.${championshipId}`, includeDeletes: true },
  ], [championshipId]);
  const grouped = seasonsQ.data?.some((season) => season.id === seasonId && season.stageFormat === 'sessions') ?? false;
  const programQ = useRaceProgram(championshipId, seasonId, grouped);
  const queries = driver
    ? [champQ, driverQ, teamsQ, standingsQ, stagesQ, seasonsQ, ...(grouped ? [programQ] : [])]
    : [champQ, driverQ];
  const loading = queries.some((query) => query.loading);

  const championship = champQ.data;
  const teams = teamsQ.data ?? [];
  const standings = standingsQ.data;
  const stages = stagesQ.data ?? [];
  const team = driver?.teamId ? teams.find((t) => t.id === driver.teamId) ?? null : null;

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-12">
        <Skeleton className="h-80 mb-6" />
        <Skeleton className="h-12 mb-3" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (queries.some((query) => query.error)) {
    return <EmptyState title="Не удалось загрузить профиль пилота" action={
      <Button variant="secondary" onClick={() => void Promise.all(queries.map((q) => q.refresh()))}>
        Повторить загрузку
      </Button>
    } />;
  }

  if (!driver) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <EmptyState
          title="Пилот не найден"
          description="Возможно, пилот был удалён или ссылка неверна."
          action={
            <Button
              variant="secondary"
              icon={<ChevronLeft size={16} />}
              onClick={() => goPublic(championshipId, rememberedPublicTab(championshipId))}
            >
              Назад к чемпионату
            </Button>
          }
        />
      </div>
    );
  }

  // Собираем результаты пилота по этапам
  const driverResults = stages
    .map((stage) => {
      const result = stage.results.find((r) => r.driverId === driverId);
      return result ? { stage, result } : null;
    })
    .filter(Boolean) as { stage: Stage; result: NonNullable<ReturnType<typeof stages[0]['results']['find']>> }[];

  // Статистика
  const driverPoints = standings?.driverPoints[driverId];
  const totalPoints = driverPoints?.points ?? 0;
  const totalWins = driverPoints?.wins ?? 0;
  const totalPodiums = driverPoints?.podiums ?? 0;

  const sessions = new Map(programQ.data?.sessions.map((session) => [session.id, session]));
  const rounds = new Map(programQ.data?.rounds.map((round) => [round.id, round]));
  const positions = driverResults.filter(({ stage }) => !grouped || isRaceSession(stage.type)).map(({ result }) => result.position);
  const qualifyingPositions = driverResults.filter(({ stage }) => stage.type === 'qualifying').map(({ result }) => result.position);
  const avgPosition = averagePosition(positions, grouped);
  const bestPosition = positions.length > 0 ? Math.min(...positions) : null;

  return (
    <>
      {/* Hero section — вдохновлён driverprofile.png */}
      <section className="relative overflow-hidden border-b border-ink-border">
        {/* Фоновый градиент команды или стандартный */}
        <div
          className="absolute inset-0"
          style={{
            background: team
              ? `linear-gradient(135deg, ${team.color}22 0%, transparent 50%), linear-gradient(225deg, ${team.color}11 0%, transparent 60%)`
              : undefined,
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-ink-deep via-ink-deep/95 to-ink-deep/70" />

        {/* Огромный номер пилота на фоне —(signature element) */}
        <div className="absolute right-0 top-1/2 -translate-y-1/2 text-[20rem] sm:text-[28rem] font-black leading-none text-white/[0.03] select-none pointer-events-none pr-8">
          {driver.number || '?'}
        </div>

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 py-12 sm:py-20">
          <div className="flex flex-col lg:flex-row items-center gap-8 lg:gap-16">
            {/* Информация — слева */}
            <motion.div
              className="flex-1 text-center lg:text-left"
              initial={entrance ? { opacity: 0, x: -30 } : false}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.6, ease: 'easeOut' }}
            >
              <Button
                variant="ghost"
                size="sm"
                icon={<ChevronLeft size={14} />}
                onClick={() => goPublic(championshipId, 'drivers')}
                className="mb-6 mx-auto lg:mx-0"
              >
                К пилотам
              </Button>

              {/* Имя */}
              <div className="mb-4">
                <p className="text-2xl sm:text-3xl font-light text-text-secondary tracking-wide">
                  {driver.firstName}
                </p>
                <h1 className="text-5xl sm:text-7xl lg:text-8xl font-black uppercase tracking-display leading-none">
                  {driver.lastName}
                </h1>
              </div>

              {/* Мета-информация */}
              <div className="flex items-center justify-center lg:justify-start gap-4 text-sm text-text-secondary mb-6">
                {driver.country && (
                  <span className="flex items-center gap-1.5">
                    <CountryFlag code={driver.country} size={16} />
                    {driver.country}
                  </span>
                )}
                {team && (
                  <span className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: team.color }} />
                    {team.name}
                  </span>
                )}
                {driver.number && (
                  <span className="flex items-center gap-1.5 font-bold text-text-primary">
                    <span className="text-xs text-text-muted">№</span>
                    {driver.number}
                  </span>
                )}
              </div>

              {/* Бейджи */}
              <div className="flex items-center justify-center lg:justify-start gap-2">
                {totalWins > 0 && (
                  <Badge variant="lime">
                    <Trophy size={10} className="inline mr-1" />
                    {totalWins} {totalWins === 1 ? 'победа' : totalWins < 5 ? 'победы' : 'побед'}
                  </Badge>
                )}
                {totalPodiums > 0 && (
                  <Badge variant="outline">
                    <Medal size={10} className="inline mr-1" />
                    {totalPodiums} подиум{totalPodiums !== 1 ? 'ов' : ''}
                  </Badge>
                )}
                <Badge variant="muted">
                  {driverResults.length} {driverResults.length === 1 ? 'этап' : driverResults.length < 5 ? 'этапа' : 'этапов'}
                </Badge>
              </div>
            </motion.div>

            {/* Фото пилота — справа */}
            <motion.div
              className="relative shrink-0"
              initial={entrance ? { opacity: 0, scale: 0.9 } : false}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.6, delay: 0.2 }}
            >
              <div className="relative w-64 h-80 sm:w-80 sm:h-[26rem]">
                {/* Цветная полоса команды */}
                {team && (
                  <div
                    className="absolute -left-3 top-8 bottom-8 w-1.5 rounded-full"
                    style={{ backgroundColor: team.color }}
                  />
                )}
                {/* Фото */}
                <div className="w-full h-full rounded-lg overflow-hidden bg-ink-card border border-ink-border">
                  <Avatar
                    src={driver.photo}
                    name={`${driver.firstName} ${driver.lastName}`}
                    size={320}
                    className="w-full h-full"
                  />
                </div>
                {/* Номер на фото */}
                <div className="absolute -bottom-4 -right-4 w-20 h-20 rounded-lg bg-lime-primary text-ink-deep flex items-center justify-center text-3xl font-black shadow-lg">
                  {driver.number || '?'}
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      </section>

      {/* Статистика */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-10">
        <motion.h2
          className="text-lg font-bold tracking-section uppercase mb-6"
          initial={entrance ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3 }}
        >
          Статистика сезона
        </motion.h2>

        <motion.div
          className={`grid auto-rows-fr grid-cols-2 sm:grid-cols-3 gap-4 ${grouped ? 'lg:grid-cols-6' : 'lg:grid-cols-5'}`}
          initial={entrance ? { opacity: 0, y: 20 } : false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.4, duration: 0.4 }}
        >
          <StatCard label="Очки" value={String(totalPoints)} icon={<Trophy size={16} />} accent />
          <StatCard label="Победы" value={String(totalWins)} icon={<Trophy size={16} />} />
          <StatCard label="Подиумы" value={String(totalPodiums)} icon={<Medal size={16} />} />
          {grouped && <StatCard label="Среднее место в квалификации" value={averagePosition(qualifyingPositions, true)} icon={<Target size={16} />} />}
          <StatCard label={grouped ? 'Среднее место в гонке' : 'Средняя позиция'} value={avgPosition} icon={<Target size={16} />} />
          <StatCard
            label="Лучшая позиция"
            value={bestPosition !== null ? `P${bestPosition}` : '—'}
            icon={<MapPin size={16} />}
          />
        </motion.div>
      </section>

      {/* Результаты по этапам */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-6 pb-16">
        <motion.h2
          className="text-lg font-bold tracking-section uppercase mb-6"
          initial={entrance ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.5 }}
        >
          Результаты по этапам
        </motion.h2>

        {driverResults.length === 0 ? (
          <EmptyState
            icon={<Trophy size={36} />}
            title="Нет результатов"
            description={grouped ? 'Для пилота пока нет подтверждённых результатов сессий.' : 'Пилот пока не участвовал в завершённых этапах.'}
          />
        ) : (
          <motion.div
            className="overflow-x-auto"
            initial={entrance ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.6 }}
          >
            <table className="w-full border-collapse">
              <thead>
                <tr className="text-2xs uppercase tracking-badge text-text-secondary border-b border-ink-border">
                  <th className="text-left px-4 py-3">Этап</th>
                  <th className="text-left px-4 py-3 hidden sm:table-cell">Дата</th>
                  <th className="text-left px-4 py-3 hidden md:table-cell">Трасса</th>
                  <th className="text-center px-4 py-3">Позиция</th>
                  <th className="text-right px-4 py-3">Очки</th>
                  <th className="text-center px-4 py-3 hidden sm:table-cell">Бонусы</th>
                </tr>
              </thead>
              <tbody>
                {driverResults.map(({ stage, result }, idx) => {
                  const raceResult = !grouped || isRaceSession(stage.type);
                  const isWin = raceResult && result.position === 1;
                  const isPodium = raceResult && result.position <= 3;
                  const formattedDate = formatRaceDate(stage.date, 'short');
                  const session = stage.sessionId ? sessions.get(stage.sessionId) : undefined;
                  const round = session && rounds.get(session.roundId);
                  return (
                    <motion.tr
                      key={stage.id}
                      initial={entrance ? { opacity: 0, x: -10 } : false}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: 0.6 + idx * 0.04 }}
                      className="border-b border-ink-border hover:bg-ink-surface transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="font-bold text-sm">{round?.name ?? stage.name}</div>
                        {session && <div className="text-xs text-text-secondary">{session.name} · {STAGE_TYPE_LABELS[session.type]}</div>}
                        <div className="text-2xs text-text-muted sm:hidden">{formattedDate}</div>
                      </td>
                      <td className="px-4 py-3 text-sm text-text-secondary hidden sm:table-cell tabular">
                        {formattedDate}
                      </td>
                      <td className="px-4 py-3 text-sm text-text-secondary hidden md:table-cell">
                        {round?.track ?? stage.track}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={[
                            'inline-flex items-center justify-center w-8 h-8 rounded-full text-sm font-bold tabular',
                            isWin ? 'bg-lime-primary text-ink-deep' : isPodium ? 'bg-ink-elevated text-text-primary' : 'text-text-secondary',
                          ].join(' ')}
                        >
                          {result.position}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular font-bold text-lime-primary">
                        {stage.awardsPoints === false ? '—' : result.points}
                      </td>
                      <td className="px-4 py-3 text-center hidden sm:table-cell">
                        <div className="flex items-center justify-center gap-1">
                          {result.pole && (
                            <Badge variant="lime" className="text-[9px]">Pole</Badge>
                          )}
                          {result.fastestLap && (
                            <Badge variant="outline" className="text-[9px]">FL</Badge>
                          )}
                          {!result.pole && !result.fastestLap && (
                            <span className="text-text-muted">—</span>
                          )}
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </motion.div>
        )}
      </section>
    </>
  );
}

function StatCard({
  label,
  value,
  icon,
  accent,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  accent?: boolean;
}) {
  return (
    <div
      className={[
        'glass rounded-lg p-4 flex flex-col gap-1',
        accent ? 'border-lime-primary/20' : '',
      ].join(' ')}
    >
      <span className="text-text-secondary flex items-start gap-1.5 text-2xs uppercase tracking-badge">
        <span className="shrink-0">{icon}</span>
        <span>{label}</span>
      </span>
      <span
        className={[
          'mt-auto text-2xl font-black tabular leading-none',
          accent ? 'text-lime-primary' : 'text-text-primary',
        ].join(' ')}
      >
        {value}
      </span>
    </div>
  );
}
