import { useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Flag, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { CountryFlag } from '@/components/ui/CountryFlag';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/toast/ToastContext';
import { remove } from '@/lib/api/raceProgram';
import type { SeasonScope } from '@/lib/api/raceProgram';
import { nameOf } from '@/lib/countries';
import { formatRaceDate } from '@/lib/raceDate';
import { isRaceSession, STAGE_TYPE_LABELS } from '@/types';
import type { Driver, RaceRound, RaceSession, ScoringSystem, Stage, Standings, Team } from '@/types';
import { RaceRoundForm, RaceSessionForm } from './RaceProgramForms';
import { SessionResultsWizard } from './SessionResultsWizard';
import { StageDetailsModal } from './StageDetailsModal';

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

function roundDate(round: RaceRound) {
  const start = formatRaceDate(round.startsOn, 'short');
  return round.endsOn && round.endsOn !== round.startsOn ? start + ' — ' + formatRaceDate(round.endsOn, 'short') : start;
}

function RoundCover({ round }: { round: RaceRound }) {
  const [failedUrl, setFailedUrl] = useState('');
  return (
    <div className="h-28 sm:h-36 w-full flex items-center justify-center bg-ink-elevated overflow-hidden border-b border-ink-border">
      {round.cover && failedUrl !== round.cover ? (
        <img src={round.cover} alt="" className="w-full h-full object-cover" loading="lazy" decoding="async"
          onError={() => setFailedUrl(round.cover)} />
      ) : <CountryFlag code={round.country} size={64} />}
    </div>
  );
}

export function RaceProgram({ rounds, sessions, results, drivers, teams, management }: Props) {
  const toast = useToast();
  const [roundId, setRoundId] = useState<string | null>(null);
  const [roundForm, setRoundForm] = useState<'new' | 'edit' | null>(null);
  const [sessionForm, setSessionForm] = useState<string | null>(null);
  const [resultForm, setResultForm] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const removalInProgress = useRef(false);

  const selected = rounds.find((round) => round.id === roundId);
  const selectedSessions = selected ? sessions.filter((session) => session.roundId === selected.id) : [];
  const resultMap = new Map(results.flatMap((result) => result.sessionId ? [[result.sessionId, result] as const] : []));
  const resultSession = selectedSessions.find((session) => session.id === resultForm);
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
      await remove(management.scope, target.id, target.kind);
      if (target.kind === 'round') closeRound();
      await management.refresh();
      toast.success(target.kind === 'result' ? 'Результат отменён' : target.kind === 'round' ? 'Этап удалён' : 'Сессия удалена');
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : 'Не удалось удалить запись.');
    } finally {
      removalInProgress.current = false;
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
              <p className="p-3 text-sm text-text-secondary">{selected.track} · {nameOf(selected.country)} · {roundDate(selected)}</p>
            </div>
            {management && <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={<Plus size={14} />} onClick={() => setSessionForm('new')}>Добавить сессию</Button>
              <Button size="sm" variant="secondary" icon={<Pencil size={14} />} onClick={() => setRoundForm('edit')}>Редактировать этап</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setDeleting({
                id: selected.id, kind: 'round', title: 'Удалить этап?',
                message: 'Будут удалены сессии (' + selectedSessions.length + ') и их результаты. Очки откатятся.',
              })}>Удалить этап</Button>
            </div>}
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
                      <Badge variant={result ? 'outline' : 'muted'}>{result ? 'Результат подтверждён' : 'Запланирована'}</Badge>
                    </div>
                    <p className="text-sm text-text-secondary">{STAGE_TYPE_LABELS[session.type]} · {formatRaceDate(session.date, 'short')}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {result && <Button variant="secondary" size="sm" icon={<Flag size={14} />} onClick={() => setDetailsId(session.id)}>Протокол</Button>}
                    {management && <>
                      {!result && <Button size="sm" onClick={() => setResultForm(session.id)}>Внести результаты</Button>}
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
          drivers={drivers} teams={teams} standings={management.standings} scorings={management.scorings}
          onClose={() => setResultForm(null)} onSaved={() => {
            setResultForm(null);
            void management.refresh();
            toast.success('Результат подтверждён');
          }} />
      )}
      {deleting && <ConfirmDialog open title={deleting.title} message={deleting.message} destructive
        confirmLabel={deleting.kind === 'result' ? 'Отменить результат' : 'Удалить'} onConfirm={() => {
          void handleDelete(deleting);
          setDeleting(null);
        }} onCancel={() => setDeleting(null)} />}
    </div>
  );
}
