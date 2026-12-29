import { useCallback, useState } from 'react';
import { Plus, Calendar, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { useToast } from '@/components/toast/ToastContext';
import { useSupabaseQuery } from '@/hooks/useSupabaseQuery';
import * as api from '@/lib/api';
import type { Driver, Stage, Standings, Team } from '@/types';
import type { EditorPermissions } from '@/types';
import { StageWizardModal } from './StageWizardModal';
import { StageCard } from './StageCard';
import { RaceProgram } from './RaceProgram';
import { useRaceProgram } from './useRaceProgram';

interface Props {
  championshipId: string;
  seasonId: string;
  permissions?: EditorPermissions;
  grouped?: boolean;
}

export function StagesTab({ championshipId, seasonId, permissions, grouped = false }: Props) {
  const canWrite = permissions?.canManageStages ?? true;
  const toast = useToast();

  const childFilter = `championship_id=eq.${championshipId}`;

  const stagesFetcher = useCallback(
    () => api.stages.list(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const driversFetcher = useCallback(
    () => api.drivers.list(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const teamsFetcher = useCallback(
    () => api.teams.list(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const standingsFetcher = useCallback(
    () => api.standings.get(championshipId, seasonId),
    [championshipId, seasonId],
  );
  const stagesQ = useSupabaseQuery<Stage[]>(
    stagesFetcher,
    [{ table: 'stages', includeDeletes: true, filter: childFilter }],
    [championshipId, seasonId],
  );
  const driversQ = useSupabaseQuery<Driver[]>(
    driversFetcher,
    [{ table: 'drivers', includeDeletes: true, filter: childFilter }],
    [championshipId, seasonId],
  );
  const teamsQ = useSupabaseQuery<Team[]>(
    teamsFetcher,
    [{ table: 'teams', includeDeletes: true, filter: childFilter }],
    [championshipId, seasonId],
  );
  const standingsQ = useSupabaseQuery<Standings | null>(
    standingsFetcher,
    [{ table: 'standings', includeDeletes: true, filter: childFilter }],
    [championshipId, seasonId],
  );
  const stages = stagesQ.data ?? [];
  const drivers = driversQ.data ?? [];
  const teams = teamsQ.data ?? [];
  const standings = standingsQ.data ?? null;
  const programQ = useRaceProgram(championshipId, seasonId, grouped);
  const loadScorings = grouped && canWrite;
  const scoringFetcher = useCallback(
    () => loadScorings ? api.scoring.list(championshipId, seasonId) : Promise.resolve([]),
    [championshipId, seasonId, loadScorings],
  );
  const scoringQ = useSupabaseQuery(scoringFetcher, loadScorings ? [
    { table: 'scoring_systems', filter: childFilter, includeDeletes: true },
  ] : [], [championshipId, seasonId, loadScorings]);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Stage | null>(null);

  async function refreshResults() {
    await Promise.all([stagesQ.refresh(), standingsQ.refresh()]);
  }

  async function handleDelete(stage: Stage) {
    try {
      // Удаление + откат очков — одна атомарная транзакция в БД (RPC delete_stage):
      // клиентский откат не нужен и был бы двойным минусом.
      await api.stages.remove(stage);
      await refreshResults();
      toast.success(`Этап «${stage.name}» удалён, очки откатились`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось удалить этап');
    }
  }

  const queries = [stagesQ, driversQ, teamsQ, standingsQ, ...(grouped ? [programQ, scoringQ] : [])];
  if (queries.some((query) => query.loading)) return <Skeleton className="h-48" />;
  if (queries.some((query) => query.error)) {
    return <EmptyState title="Не удалось загрузить этапы" action={
      <Button variant="secondary" onClick={() => void Promise.all(queries.map((q) => q.refresh()))}>
        Повторить загрузку
      </Button>
    } />;
  }

  if (grouped && programQ.data) {
    return <RaceProgram {...programQ.data} results={stages} drivers={drivers} teams={teams}
      management={canWrite ? {
        scope: { championshipId, seasonId },
        scorings: scoringQ.data ?? [],
        standings,
        refresh: () => Promise.all([programQ.refresh(), refreshResults()]),
      } : undefined} />;
  }

  if (!standings?.initialized) {
    return (
      <EmptyState
        icon={<AlertTriangle size={36} />}
        title="Сначала инициализируйте таблицы"
        description="Перед проведением этапов выберите команды-участники и инициализируйте таблицы во вкладке «Таблицы»."
      />
    );
  }

  // Сортировка: новые сверху по дате, при равенстве — по createdAt
  const sortedStages = [...stages].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.createdAt - a.createdAt;
  });

  function closeWizard() {
    setWizardOpen(false);
    void refreshResults();
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-xl font-bold tracking-section uppercase">Этапы</h2>
          <p className="text-sm text-text-secondary mt-1">
            Проведено: <span className="tabular text-text-primary">{stages.length}</span>
          </p>
        </div>
        {canWrite && (
          <Button icon={<Plus size={16} />} onClick={() => setWizardOpen(true)}>
            Провести этап
          </Button>
        )}
      </div>

      {stages.length === 0 ? (
        <EmptyState
          icon={<Calendar size={36} />}
          title="Этапов пока нет"
          description="Запустите мастер этапа: задайте параметры, выберите участников и расставьте их по местам."
          action={
            canWrite ? (
              <Button icon={<Plus size={16} />} onClick={() => setWizardOpen(true)}>
                Провести первый этап
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {sortedStages.map((stage) => (
            <StageCard
              key={stage.id}
              stage={stage}
              drivers={drivers}
              teams={teams}
              showDelete={canWrite}
              onDelete={() => setConfirmDelete(stage)}
            />
          ))}
        </div>
      )}

      {canWrite && (
        <StageWizardModal
          open={wizardOpen}
          onClose={closeWizard}
          championshipId={championshipId}
          seasonId={seasonId}
        />
      )}

      <ConfirmDialog
        open={!!confirmDelete}
        title="Удалить этап?"
        message={
          confirmDelete
            ? `«${confirmDelete.name}» будет удалён. Очки этапа автоматически откатятся из таблиц.`
            : ''
        }
        destructive
        confirmLabel="Удалить"
        onConfirm={() => {
          if (confirmDelete) void handleDelete(confirmDelete);
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
