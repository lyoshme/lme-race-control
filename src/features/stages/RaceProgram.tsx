import { useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Flag, Lock, LockOpen, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { CountryFlag } from '@/components/ui/CountryFlag';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/toast/ToastContext';
import { finalizeRound, remove, reopenRound } from '@/lib/api/raceProgram';
import type { SeasonScope } from '@/lib/api/raceProgram';
import { nameOf } from '@/lib/countries';
import { formatRaceDate } from '@/lib/raceDate';
import { isRaceSession, STAGE_TYPE_LABELS } from '@/types';
import type { Driver, RaceRound, RaceSession, ScoringSystem, Stage, Standings, Team } from '@/types';
import { RaceRoundForm, RaceSessionForm } from './RaceProgramForms';
import { SessionResultsWizard } from './SessionResultsWizard';
import { StageDetailsModal } from './StageDetailsModal';
import { useStageDeletion } from './useStageDeletion';

interface Props {
  rounds: RaceRound[];
  sessions: RaceSession[];
  results: Stage[];
  drivers: Driver[];
  teams: Team[];
  management?: {
    scope: SeasonScope;
    scorings: ScoringSystem[];
    standings: Standings | null;
    refresh: () => Promise<unknown>;
  };
}

interface DeleteTarget {
  id: string;
  kind: 'round' | 'session' | 'result';
  title: string;
  message: string;
}

type ResultsChange =
  | { kind: 'finalize'; roundId: string; resultIds: string[]; pendingSessions: boolean; reopenedAt: string | null }
  | { kind: 'reopen'; roundId: string; finalizedAt: string };

const finalizationDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium' });

function FinalizedDate({ timestamp }: { timestamp: string }) {
  return (
    <p className="text-sm text-text-secondary tabular">
      Итоги подведены <time dateTime={timestamp}>{finalizationDate.format(new Date(timestamp))}</time>
    </p>
  );
}

function roundDate(round: RaceRound) {
  const start = formatRaceDate(round.startsOn, 'short');
  return round.endsOn && round.endsOn !== round.startsOn ? start + ' — ' + formatRaceDate(round.endsOn, 'short') : start;
}

function RoundCover({ round }: { round: RaceRound }) {
  const [failedUrl, setFailedUrl] = useState('');
  return (
    <div className="relative aspect-video w-full flex items-center justify-center bg-ink-elevated overflow-hidden">
      {round.cover && failedUrl !== round.cover ? (
        <img src={round.cover} alt="" className="absolute inset-0 w-full h-full object-cover" loading="lazy" decoding="async"
          onError={() => setFailedUrl(round.cover)} />
      ) : <CountryFlag code={round.country} size={64} />}
    </div>
  );
}

export function RaceProgram({ rounds, sessions, results, drivers, teams, management }: Props) {
  const toast = useToast();
  const deleteStage = useStageDeletion();
  const [roundId, setRoundId] = useState<string | null>(null);
  const [roundForm, setRoundForm] = useState<'new' | 'edit' | null>(null);
  const [sessionForm, setSessionForm] = useState<string | null>(null);
  const [resultForm, setResultForm] = useState<{ session: RaceSession; result?: Stage } | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const [resultsChange, setResultsChange] = useState<ResultsChange | null>(null);
  const [changingResults, setChangingResults] = useState(false);
  const removalInProgress = useRef(false);
  const resultsChangeInProgress = useRef(false);

  const selected = rounds.find((round) => round.id === roundId);
  const editable = !!(management && selected && !selected.finalizedAt);
  const selectedSessions = selected ? sessions.filter((session) => session.roundId === selected.id) : [];
  const resultMap = new Map(results.flatMap((result) => result.sessionId ? [[result.sessionId, result] as const] : []));
  const selectedResultIds = selectedSessions.flatMap((session) => resultMap.get(session.id)?.id ?? []);
  const resultSession = resultForm?.session;
  const detailsSession = selectedSessions.find((session) => session.id === detailsId);
  const details = detailsSession && resultMap.get(detailsSession.id);
  const editedSession = selectedSessions.find((session) => session.id === sessionForm);
  const qualifying = resultSession ? selectedSessions.flatMap((session) => {
    const result = resultMap.get(session.id);
    const earlier = session.date < resultSession.date || (session.date === resultSession.date && session.order < resultSession.order);
    return result && session.type === 'qualifying' && earlier ? [{ session, result }] : [];
  }) : [];

  function closeRound() {
    setRoundId(null);
    setDetailsId(null);
    setSessionForm(null);
    setResultForm(null);
  }

  async function handleDelete(target: DeleteTarget) {
    if (!management || removalInProgress.current) return;
    removalInProgress.current = true;
    try {
      if (target.kind === 'round') {
        await deleteStage({ ...management.scope, id: target.id }, true, management.refresh);
        closeRound();
      } else {
        await remove(management.scope, target.id, target.kind);
        toast.success(target.kind === 'result' ? 'Результат отменён' : 'Сессия удалена');
      }
      await management.refresh();
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : 'Не удалось удалить запись.');
    } finally {
      removalInProgress.current = false;
    }
  }

  async function changeResultsStatus(target: ResultsChange) {
    if (!management || resultsChangeInProgress.current) return;
    resultsChangeInProgress.current = true;
    setChangingResults(true);
    setResultsChange(null);
    try {
      if (target.kind === 'reopen') {
        await reopenRound(management.scope, target.roundId, target.finalizedAt);
      } else {
        await finalizeRound(management.scope, target.roundId, target.resultIds, target.reopenedAt);
      }
      await management.refresh();
      toast.success(target.kind === 'reopen' ? 'Результаты снова доступны для редактирования' : 'Итоги этапа подведены');
    } catch (reason) {
      await management.refresh();
      toast.error(reason instanceof Error ? reason.message : 'Не удалось изменить статус результатов.');
    } finally {
      resultsChangeInProgress.current = false;
      setChangingResults(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {management && (
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-xl font-bold tracking-section uppercase">Этапы</h2>
          <Button icon={<Plus size={16} />} onClick={() => setRoundForm('new')}>Создать этап</Button>
        </div>
      )}
      {!rounds.length ? (
        <EmptyState icon={<CalendarDays size={36} />} title="Этапов пока нет"
          description={management ? 'Создайте этап, чтобы добавить в него сессии.' : 'Здесь появится программа этапов сезона.'} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {rounds.map((round) => (
            <button type="button" className="card-hover rounded border border-ink-border overflow-hidden bg-ink-card text-left"
              key={round.id} onClick={() => setRoundId(round.id)}>
              <RoundCover round={round} />
              <div className="p-4 flex gap-3 items-center justify-between">
                <div className="min-w-0">
                  <h3 className="font-bold break-words">{round.name}</h3>
                  <p className="text-sm text-text-secondary break-words">{round.track} · {nameOf(round.country)}</p>
                  <p className="text-sm text-text-secondary tabular">{roundDate(round)}</p>
                  {round.finalizedAt && <FinalizedDate timestamp={round.finalizedAt} />}
                </div>
                <ChevronRight className="text-text-secondary shrink-0" size={18} />
              </div>
            </button>
          ))}
        </div>
      )}

      {selected && (
        <Modal open onClose={closeRound} title={selected.name} size="lg">
          <div className="flex flex-col gap-4">
            <div className="rounded border border-ink-border overflow-hidden bg-ink-card">
              <RoundCover round={selected} />
              <div className="p-3 text-sm text-text-secondary">
                <p>{selected.track} · {nameOf(selected.country)} · {roundDate(selected)}</p>
                {selected.finalizedAt && <FinalizedDate timestamp={selected.finalizedAt} />}
              </div>
            </div>
            {editable && <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setSessionForm('new')}>Добавить сессию</Button>
              <Button size="sm" variant="secondary" icon={<Pencil size={14} />} onClick={() => setRoundForm('edit')}>Редактировать этап</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setDeleting({
                id: selected.id, kind: 'round', title: 'Удалить этап?',
                message: 'Будут удалены сессии (' + selectedSessions.length + ') и их результаты. Очки откатятся.',
              })}>Удалить этап</Button>
              {selectedResultIds.length > 0 && (
                <Button size="sm" variant="secondary" icon={<Lock size={14} />} loading={changingResults}
                  onClick={() => setResultsChange({
                    kind: 'finalize', roundId: selected.id, resultIds: selectedResultIds, reopenedAt: selected.reopenedAt,
                    pendingSessions: selectedResultIds.length < selectedSessions.length,
                  })}>Утвердить результаты</Button>
              )}
            </div>}
            {management && selected.finalizedAt && (
              <div>
                <Button size="sm" variant="secondary" icon={<LockOpen size={14} />} loading={changingResults}
                  onClick={() => {
                    if (selected.finalizedAt) setResultsChange({ kind: 'reopen', roundId: selected.id, finalizedAt: selected.finalizedAt });
                  }}>Отменить утверждение</Button>
              </div>
            )}
            {selectedSessions.length === 0 && <p className="text-sm text-text-secondary">Сессий пока нет.</p>}
            {selectedSessions.map((session) => {
              const result = resultMap.get(session.id);
              const race = isRaceSession(session.type);
              const showSettings = !result || !race;
              return (
                <div key={session.id} className="rounded bg-ink-card border border-ink-border p-3 flex flex-wrap items-center gap-3 justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap gap-2 items-center">
                      <h3 className="font-bold break-words">{session.name}</h3>
                      <Badge variant={result ? 'outline' : 'muted'}>
                        {result ? selected.finalizedAt ? 'Окончательный результат' : 'Предварительный результат'
                          : selected.finalizedAt ? 'Без результата' : 'Запланирована'}
                      </Badge>
                    </div>
                    <p className="text-sm text-text-secondary">
                      {STAGE_TYPE_LABELS[session.type]} · {formatRaceDate(session.date, 'short')}
                      {session.timeLimitMinutes != null && <> · {session.timeLimitMinutes} мин</>}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {result && <Button variant="secondary" size="sm" icon={<Flag size={14} />} onClick={() => setDetailsId(session.id)}>Протокол</Button>}
                    {editable && <>
                      <Button size="sm" variant={result ? 'secondary' : 'primary'} onClick={() => setResultForm({ session, result })}>
                        {result ? 'Редактировать результат' : 'Внести результаты'}
                      </Button>
                      {showSettings && <Button size="sm" variant="ghost" className="min-w-11 min-h-11" icon={<Pencil size={14} />}
                        aria-label={'Настройки · ' + session.name} onClick={() => setSessionForm(session.id)} />}
                      <Button size="sm" variant="ghost" className="min-w-11 min-h-11" icon={<Trash2 size={14} />}
                        aria-label={(result ? 'Отменить результат · ' : 'Удалить сессию · ') + session.name}
                        onClick={() => setDeleting({
                          id: result?.id ?? session.id, kind: result ? 'result' : 'session',
                          title: result ? 'Отменить результат?' : 'Удалить сессию?',
                          message: result ? 'Протокол «' + session.name + '» будет удалён. Сессия останется в программе.'
                            : '«' + session.name + '» исчезнет из программы.',
                        })} />
                    </>}
                  </div>
                </div>
              );
            })}
          </div>
        </Modal>
      )}

      {detailsSession && details && (
        <StageDetailsModal key={details.id} open onClose={() => setDetailsId(null)}
          stage={{ ...details, track: selected?.track ?? details.track }} drivers={drivers} teams={teams}
          showLapTimes={!isRaceSession(detailsSession.type) && (detailsSession.showLapTimes || !!management)}
          lapTimesHidden={!detailsSession.showLapTimes} />
      )}
      {management && roundForm && (roundForm === 'new' || selected) && (
        <RaceRoundForm scope={management.scope} round={roundForm === 'edit' ? selected : undefined} onClose={() => setRoundForm(null)}
          onSaved={(id) => {
            setRoundForm(null);
            setRoundId(id);
            void management.refresh();
            toast.success('Этап сохранён');
          }} />
      )}
      {management && selected && sessionForm && (sessionForm === 'new' || editedSession) && (
        <RaceSessionForm scope={management.scope} round={selected} sessions={selectedSessions} existing={editedSession}
          confirmed={!!editedSession && resultMap.has(editedSession.id)} onClose={() => setSessionForm(null)}
          onSaved={() => { setSessionForm(null); void management.refresh(); toast.success('Сессия сохранена'); }} />
      )}
      {management && selected && resultSession && (
        <SessionResultsWizard scope={management.scope} round={selected} session={resultSession} qualifying={qualifying}
          result={resultForm?.result}
          drivers={drivers} teams={teams} standings={management.standings} scorings={management.scorings}
          onClose={() => setResultForm(null)} onSaved={() => {
            setResultForm(null);
            void management.refresh();
            toast.success('Результат сохранён');
          }} />
      )}
      {deleting && <ConfirmDialog open title={deleting.title} message={deleting.message} destructive
        confirmLabel={deleting.kind === 'result' ? 'Отменить результат' : 'Удалить'} onConfirm={() => {
          void handleDelete(deleting);
          setDeleting(null);
        }} onCancel={() => setDeleting(null)} />}
      {resultsChange && <ConfirmDialog open
        title={resultsChange.kind === 'reopen' ? 'Отменить утверждение результатов?' : 'Утвердить результаты этапа?'}
        message={resultsChange.kind === 'reopen'
          ? 'Результаты снова станут предварительными. Очки сохранятся, а протоколы можно будет исправить и утвердить заново.'
          : 'После утверждения протоколы будут доступны только для просмотра.'
            + (resultsChange.pendingSessions ? ' Сессии без протокола останутся в программе без результатов.' : '')}
        confirmLabel={resultsChange.kind === 'reopen' ? 'Отменить утверждение' : 'Утвердить результаты'}
        onConfirm={() => void changeResultsStatus(resultsChange)}
        onCancel={() => setResultsChange(null)} />}
    </div>
  );
}
