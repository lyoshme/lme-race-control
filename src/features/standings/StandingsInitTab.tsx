import { useCallback, useRef, useState } from 'react';
import { Check, RotateCcw, Flag, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Avatar } from '@/components/ui/Avatar';
import { useToast } from '@/components/toast/ToastContext';
import { useSupabaseQuery } from '@/hooks/useSupabaseQuery';
import * as api from '@/lib/api';
import type { Driver, Stage, Standings, Team } from '@/types';
import type { EditorPermissions } from '@/types';
import { DriversTable } from './DriversTable';
import { TeamsTable } from './TeamsTable';

interface Props {
  championshipId: string;
  seasonId: string;
  seasonName: string;
  permissions?: EditorPermissions;
  grouped?: boolean;
  stageFormatPending: boolean;
  refreshSeason: () => Promise<void>;
}

export function StandingsInitTab({ championshipId, seasonId, seasonName, permissions, grouped = false, stageFormatPending, refreshSeason }: Props) {
  const canWrite = permissions?.canManageStages ?? true;
  const toast = useToast();

  const teamsFetcher = useCallback(
    () => api.teams.list(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const driversFetcher = useCallback(
    () => api.drivers.list(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const standingsFetcher = useCallback(
    () => api.standings.get(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const stagesFetcher = useCallback(
    () => api.stages.list(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const teamsQ = useSupabaseQuery<Team[]>(
    teamsFetcher,
    [{ table: 'teams', includeDeletes: true, filter: `championship_id=eq.${championshipId}` }],
    [championshipId, seasonId],
  );
  const driversQ = useSupabaseQuery<Driver[]>(
    driversFetcher,
    [{ table: 'drivers', includeDeletes: true, filter: `championship_id=eq.${championshipId}` }],
    [championshipId, seasonId],
  );
  const standingsQ = useSupabaseQuery<Standings | null>(
    standingsFetcher,
    [{ table: 'standings', includeDeletes: true, filter: `championship_id=eq.${championshipId}` }],
    [championshipId, seasonId],
  );
  const stagesQ = useSupabaseQuery<Stage[]>(
    stagesFetcher,
    [{ table: 'stages', includeDeletes: true, filter: `championship_id=eq.${championshipId}` }],
    [championshipId, seasonId],
  );
  const teams = teamsQ.data ?? [];
  const drivers = driversQ.data ?? [];
  const standings = standingsQ.data ?? null;
  const stages = stagesQ.data ?? [];
  const scoringStageCount = grouped ? stages.filter((stage) => stage.awardsPoints).length : stages.length;

  const [teamSelection, setSelected] = useState<Set<string> | null>(null);
  const [soloSelection, setSelectedSolo] = useState<Set<string> | null>(null);
  const [resetTarget, setResetTarget] = useState<{ standings: Standings; stageCount: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);

  const selected = teamSelection ?? new Set(teams.map((team) => team.id));
  const selectedSolo = soloSelection ?? new Set(drivers.filter((driver) => !driver.teamId).map((driver) => driver.id));
  const soloCandidates = drivers.filter((driver) => !driver.teamId || !selected.has(driver.teamId));

  const queries = [teamsQ, driversQ, standingsQ, stagesQ];
  const loading = queries.some((query) => query.loading);
  const loadFailed = queries.some((query) => query.error);
  const refresh = () => Promise.all([...queries.map((query) => query.refresh()), refreshSeason()]);

  function toggle(id: string) {
    if (standings?.initialized) return;
    setSelected((prev) => {
      const next = new Set(prev ?? selected);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function selectAll() {
    setSelected(new Set(teams.map((t) => t.id)));
  }
  function selectNone() {
    setSelected(new Set());
  }
  function toggleSolo(id: string) {
    if (standings?.initialized) return;
    setSelectedSolo((prev) => {
      const next = new Set(prev ?? selectedSolo);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function selectAllSolo() {
    setSelectedSolo(new Set(soloCandidates.map((d) => d.id)));
  }
  function selectNoneSolo() {
    setSelectedSolo(new Set());
  }

  async function mutate(action: () => Promise<void>, success: string, fallback: string) {
    if (!canWrite || writing.current || loading || loadFailed) return;
    writing.current = true;
    setBusy(true);
    try {
      await action();
      toast.success(success);
    } catch (error) {
      const message = typeof error === 'object' && error && 'message' in error
        && typeof error.message === 'string' ? error.message : fallback;
      toast.error(message);
    } finally {
      await refresh();
      writing.current = false;
      setBusy(false);
    }
  }

  function initialize() {
    if (standings?.initialized || scoringStageCount > 0) return;
    const teamIds = teams.filter((team) => selected.has(team.id)).map((team) => team.id);
    const driverIds = soloCandidates.filter((driver) => selectedSolo.has(driver.id)).map((driver) => driver.id);
    if (driverIds.length === 0 && !drivers.some((driver) => driver.teamId && selected.has(driver.teamId))) {
      toast.error('Выберите хотя бы одного пилота или команду с пилотами');
      return;
    }

    void mutate(
      () => api.standings.initialize(championshipId, seasonId, teamIds, driverIds),
      'Чемпионат инициализирован',
      'Не удалось инициализировать таблицы',
    );
  }

  function reset() {
    if (!resetTarget) return;
    const target = resetTarget.standings;
    setResetTarget(null);
    void mutate(() => api.standings.reset(target, grouped), 'Таблицы сброшены', 'Не удалось сбросить таблицы');
  }

  if (loading) return <Skeleton className="h-48" />;
  if (loadFailed) {
    return <EmptyState title="Не удалось загрузить зачёт" action={
      <Button variant="secondary" onClick={() => void refresh()}>Повторить загрузку</Button>
    } />;
  }
  if (!standings?.initialized && scoringStageCount > 0) {
    return <EmptyState
      icon={<AlertTriangle size={36} />}
      title="В сезоне есть этапы без таблицы"
      description="Перед инициализацией нужно сверить историю результатов."
    />;
  }

  if (!standings?.initialized && drivers.length === 0) {
    return (
      <EmptyState
        icon={<Flag size={36} />}
        title={teams.length === 0 ? 'Нет команд или пилотов' : 'Нет пилотов'}
        description="Перед инициализацией таблиц добавьте пилотов (и по желанию команды) на вкладке «Команды и пилоты»."
      />
    );
  }

  if (standings?.initialized) {
    const eligibleDriversCount = drivers.filter(
      (d) =>
        d.id in standings.driverPoints ||
        (d.teamId && standings.selectedTeamIds.includes(d.teamId)) ||
        standings.selectedDriverIds.includes(d.id),
    ).length;

    return (
      <div className="flex flex-col gap-6">
        <div className="bg-ink-card border border-ink-border rounded p-5 flex items-start gap-3">
          <Check size={20} className="text-success shrink-0 mt-0.5" />
          <div className="flex-1">
            <h3 className="text-base uppercase tracking-section font-bold mb-1">
              Таблицы инициализированы
            </h3>
            <p className="text-sm text-text-secondary">
              Чемпионат опубликован: команд — {standings.selectedTeamIds.length}, пилотов —{' '}
              {eligibleDriversCount}. Этапы будут добавлять очки
              автоматически.
            </p>
          </div>
          {canWrite && (
            <Button
              variant="danger"
              icon={<RotateCcw size={16} />}
              onClick={() => setResetTarget({ standings, stageCount: scoringStageCount })}
              disabled={busy}
            >
              Сбросить
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-ink-card border border-ink-border rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-ink-border">
              <h3 className="text-sm uppercase tracking-badge font-bold">Пилоты</h3>
            </div>
            <DriversTable drivers={drivers} teams={teams} standings={standings} stages={stages} championshipId={championshipId} />
          </div>
          <div className="bg-ink-card border border-ink-border rounded overflow-hidden">
            <div className="px-4 py-3 border-b border-ink-border">
              <h3 className="text-sm uppercase tracking-badge font-bold">Команды</h3>
            </div>
            <TeamsTable teams={teams} drivers={drivers} standings={standings} stages={stages} />
          </div>
        </div>

        <ConfirmDialog
          open={resetTarget !== null}
          title="Сбросить таблицы?"
          message={resetTarget
            ? grouped
              ? `В сезоне «${seasonName}» будут удалены зачёт и зачётные протоколы (${resetTarget.stageCount}). Программа этапов и результаты сессий без очков сохранятся.`
              : `В сезоне «${seasonName}» будут удалены все этапы и зачёт. Загружено этапов: ${resetTarget.stageCount}. Это действие необратимо.`
            : ''}
          destructive
          confirmLabel="Сбросить"
          onConfirm={reset}
          onCancel={() => setResetTarget(null)}
        />
      </div>
    );
  }

  // Не инициализировано — экран выбора команд
  return (
    <div className="flex flex-col gap-5 max-w-3xl">
      <div className="bg-ink-card border border-ink-border rounded p-4 flex items-start gap-3">
        <AlertTriangle size={20} className="text-lime-primary shrink-0 mt-0.5" />
        <div className="text-sm text-text-secondary">
          Выберите команды и отдельных пилотов, которые участвуют в чемпионате.
          После инициализации таблицы станут публичными, а выбранные участники
          получат стартовые позиции с нулевыми очками. Пилоти команд,
          не выбранных ниже, можно включить индивидуально в блоке
          «Отдельные пилоты».
          {stageFormatPending && <p className="mt-2">После инициализации зачёта в этом сезоне станут доступны этапы с сессиями.</p>}
        </div>
      </div>

      <div className="flex items-center justify-between">
        <h3 className="text-base uppercase tracking-section font-bold">
          Команды-участники ({selected.size}/{teams.length})
        </h3>
        {canWrite && (
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={selectAll}>
              Все
            </Button>
            <Button variant="ghost" size="sm" onClick={selectNone}>
              Снять
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {teams.map((t) => {
          const teamDrivers = drivers.filter((d) => d.teamId === t.id);
          const isSelected = selected.has(t.id);
          return (
            <button
              key={t.id}
              onClick={() => canWrite && toggle(t.id)}
              disabled={!canWrite}
              className={[
                'flex items-center gap-3 p-3 border rounded transition text-left',
                isSelected
                  ? 'bg-lime-primary/10 border-lime-primary'
                  : 'bg-ink-card border-ink-border hover:border-lime-primary/50',
              ].join(' ')}
            >
              <span
                className={[
                  'w-5 h-5 border rounded flex items-center justify-center shrink-0',
                  isSelected
                    ? 'bg-lime-primary border-lime-primary'
                    : 'border-ink-border',
                ].join(' ')}
              >
                {isSelected && <Check size={14} className="text-ink-deep" />}
              </span>
              <span
                className="w-1 h-10 rounded-sm shrink-0"
                style={{ backgroundColor: t.color }}
              />
              <Avatar src={t.logo} name={t.name} size={36} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold truncate">{t.name}</div>
                <div className="text-xs text-text-secondary">
                  Пилотов: <span className="tabular">{teamDrivers.length}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {soloCandidates.length > 0 && (
        <>
          <div className="flex items-center justify-between">
            <h3 className="text-base uppercase tracking-section font-bold">
              Отдельные пилоты ({selectedSolo.size}/{soloCandidates.length})
            </h3>
            {canWrite && (
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={selectAllSolo}>
                  Все
                </Button>
                <Button variant="ghost" size="sm" onClick={selectNoneSolo}>
                  Снять
                </Button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {soloCandidates.map((d) => {
              const isSelected = selectedSolo.has(d.id);
              const soloTeam = d.teamId
                ? teams.find((t) => t.id === d.teamId)?.name
                : null;
              return (
                <button
                  key={d.id}
                  onClick={() => canWrite && toggleSolo(d.id)}
                  disabled={!canWrite}
                  className={[
                    'flex items-center gap-3 p-3 border rounded transition text-left',
                    isSelected
                      ? 'bg-lime-primary/10 border-lime-primary'
                      : 'bg-ink-card border-ink-border hover:border-lime-primary/50',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'w-5 h-5 border rounded flex items-center justify-center shrink-0',
                      isSelected
                        ? 'bg-lime-primary border-lime-primary'
                        : 'border-ink-border',
                    ].join(' ')}
                  >
                    {isSelected && <Check size={14} className="text-ink-deep" />}
                  </span>
                  <Avatar src={d.photo} name={`${d.firstName} ${d.lastName}`} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold truncate">
                      {d.firstName} {d.lastName}
                    </div>
                    <div className="text-xs text-text-secondary">
                      {soloTeam ? `Команда: ${soloTeam}` : 'Без команды'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}

      {canWrite && (
        <div className="flex justify-end pt-2">
          <Button
            icon={<Check size={16} />}
            onClick={initialize}
            loading={busy}
            disabled={selected.size === 0 && selectedSolo.size === 0}
          >
            Инициализировать чемпионат
          </Button>
        </div>
      )}
    </div>
  );
}
