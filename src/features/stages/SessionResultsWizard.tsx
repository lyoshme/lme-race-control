import { useCallback, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { useAuth } from '@/hooks/useAuth';
import { useSupabaseQuery } from '@/hooks/useSupabaseQuery';
import type { SeasonScope, SessionConfirmation } from '@/lib/api/raceProgram';
import { confirm, getLapTimes } from '@/lib/api/raceProgram';
import { uuid } from '@/lib/id';
import { formatLapTime, parseLapTime } from '@/lib/lapTime';
import { formatRaceDate } from '@/lib/raceDate';
import { buildStageResults } from '@/lib/standingsCalc';
import { isRaceSession, STAGE_TYPE_LABELS } from '@/types';
import type { Driver, RaceRound, RaceSession, ScoringSystem, Stage, Standings, Team } from '@/types';
import { ParticipantsStep } from './wizard/ParticipantsStep';
import { OrderingStep } from './wizard/OrderingStep';
import { ConfirmStep } from './wizard/ConfirmStep';

interface Props {
  scope: SeasonScope;
  round: RaceRound;
  session: RaceSession;
  result?: Stage;
  qualifying: { session: RaceSession; result: Stage }[];
  teams: Team[];
  drivers: Driver[];
  scorings: ScoringSystem[];
  standings: Standings | null;
  onClose: () => void;
  onSaved: () => void;
}

function readPending(key: string): SessionConfirmation | null {
  try {
    const saved = sessionStorage.getItem(key);
    return saved ? JSON.parse(saved) as SessionConfirmation : null;
  } catch {
    return null;
  }
}

function persistPending(key: string, value: SessionConfirmation | null) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // The open wizard still holds the request when browser storage is disabled.
  }
}

export function SessionResultsWizard(props: Props) {
  const { session: auth } = useAuth();
  const timingResultId = !isRaceSession(props.session.type) ? props.result?.id : undefined;
  const loadTimes = useCallback(
    () => timingResultId ? getLapTimes(timingResultId) : Promise.resolve({}),
    [timingResultId],
  );
  const times = useSupabaseQuery<Record<string, number>>(loadTimes, [], [timingResultId]);
  if (!auth) return null;
  const { scope, round, session } = props;
  const key = ['lmerc.sessionConfirmation', auth.user.id, scope.championshipId, scope.seasonId, round.id, session.id].join('.');
  if (timingResultId && (times.loading || times.error)) {
    return (
      <Modal open closeOnBackdrop={false} title={session.name} onClose={props.onClose}>
        {times.loading ? <p>Загружаем время кругов…</p> : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert">Не удалось загрузить время кругов.</p>
            <Button onClick={() => void times.refresh()}>Повторить</Button>
          </div>
        )}
      </Modal>
    );
  }
  return <ResultsWizard key={key} storageKey={key} initialTimes={times.data ?? {}} {...props} />;
}

function orderByTime(ids: string[], times: Record<string, number | null>) {
  return [...ids].sort((a, b) => (times[a] ?? Number.MAX_SAFE_INTEGER) - (times[b] ?? Number.MAX_SAFE_INTEGER));
}

function ResultsWizard({ scope, round, session, result, qualifying, teams, drivers, scorings, standings, onClose, onSaved, storageKey, initialTimes }: Props & {
  storageKey: string;
  initialTimes: Record<string, number>;
}) {
  const race = isRaceSession(session.type);
  const practice = session.type === 'practice';
  const orderedByTime = session.timeLimitMinutes != null;
  const [step, setStep] = useState(1);
  const [scoringId, setScoringId] = useState(() => result
    ? result.scoringId || (result.awardsPoints ? 'missing' : '')
    : race ? scorings[0]?.id ?? '' : '');
  const [participants, setParticipants] = useState(() => {
    if (result) return result.results.map((row) => row.driverId);
    if (!race) return drivers.map((driver) => driver.id);
    return drivers.filter((driver) => standings?.selectedDriverIds.includes(driver.id)
      || (driver.teamId && standings?.selectedTeamIds.includes(driver.teamId))
      || (standings && driver.id in standings.driverPoints)).map((driver) => driver.id);
  });
  const [ordered, setOrdered] = useState(() => [...(result?.results ?? [])]
    .sort((a, b) => a.position - b.position).map((row) => row.driverId));
  const [poleId, setPoleId] = useState(() => result?.results.find((row) => row.pole)?.driverId ?? null);
  const [fastestId, setFastestId] = useState(() => result?.results.find((row) => row.fastestLap)?.driverId ?? null);
  const [fastestTime, setFastestTime] = useState(() => result?.fastestLapMs == null ? '' : formatLapTime(result.fastestLapMs));
  const [gridSource, setGridSource] = useState(result?.gridQualifyingId ?? '');
  const [grid, setGrid] = useState<Record<string, string>>(() => Object.fromEntries((result?.results ?? []).flatMap((row) =>
    row.startPosition == null ? [] : [[row.driverId, String(row.startPosition)]])));
  const [laps, setLaps] = useState<Record<string, string>>(() => Object.fromEntries(
    Object.entries(initialTimes).map(([id, milliseconds]) => [id, formatLapTime(milliseconds)]),
  ));
  const [pending, setPending] = useState(() => readPending(storageKey));
  const [review, setReview] = useState<SessionConfirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const editorDrivers = useMemo(() => {
    const map = new Map(drivers.map((driver) => [driver.id, driver]));
    for (const row of result?.results ?? []) {
      const current = map.get(row.driverId);
      map.set(row.driverId, current
        ? { ...current, teamId: row.teamId }
        : {
          id: row.driverId, seasonId: scope.seasonId, championshipId: scope.championshipId,
          teamId: row.teamId, firstName: 'Пилот', lastName: 'удалён', number: '—', country: '', photo: '',
        });
    }
    return [...map.values()];
  }, [drivers, result, scope.championshipId, scope.seasonId]);
  const driverMap = useMemo(() => new Map(editorDrivers.map((d) => [d.id, d])), [editorDrivers]);
  const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const scoring = scorings.find((s) => s.id === scoringId) ?? null;
  const savedGridWithoutSource = !result?.gridQualifyingId
    && result?.results.some((row) => row.startPosition != null);
  const previewOrder = orderedByTime
    ? orderByTime(ordered, Object.fromEntries(ordered.map((id) => [id, parseLapTime(laps[id] ?? '')])))
    : ordered;

  function selectGrid(source: string) {
    setGridSource(source);
    const results = qualifying.find(({ session }) => session.id === source)?.result.results ?? [];
    setGrid(Object.fromEntries(results.map((result) => [result.driverId, String(result.position)])));
  }

  function selectFastest(id: string | null) {
    if (id !== fastestId) setFastestTime('');
    setFastestId(id);
  }

  function changeParticipants(ids: string[]) {
    setParticipants(ids);
    setOrdered([...ordered.filter((id) => ids.includes(id)), ...ids.filter((id) => !ordered.includes(id))]);
    if (poleId && !ids.includes(poleId)) setPoleId(null);
    if (fastestId && !ids.includes(fastestId)) selectFastest(null);
  }

  function prepareReview() {
    const times: Record<string, number> = {};
    const positions = new Set<number>();
    const startPositions: Record<string, number> = {};
    for (const id of ordered) {
      const driver = driverMap.get(id);
      if (!driver) return setError('Состав сезона изменился. Проверьте участников.');
      if (!race && laps[id]?.trim()) {
        const time = parseLapTime(laps[id]);
        if (time == null) return setError('Проверьте время круга пилота №' + driver.number);
        times[id] = time;
      }
      if (race && grid[id]?.trim()) {
        const position = Number(grid[id]);
        if (!Number.isInteger(position) || position < 1 || position > 2_147_483_647 || positions.has(position)) {
          return setError('Укажите уникальные положительные стартовые места.');
        }
        positions.add(position);
        startPositions[id] = position;
      }
    }
    const fastestLapMs = fastestId && fastestTime.trim() ? parseLapTime(fastestTime) : null;
    if (fastestId && fastestTime.trim() && fastestLapMs == null) return setError('Проверьте время лучшего круга гонки.');

    const results = buildStageResults({
      scoring, orderedDriverIds: orderedByTime ? orderByTime(ordered, times) : ordered, poleDriverId: scoring ? poleId : null,
      fastestLapDriverId: race ? fastestId : null,
      driverTeamMap: new Map(editorDrivers.map((driver) => [driver.id, driver.teamId])),
    }).map((row) => ({ ...row, startPosition: startPositions[row.driverId] }));
    setReview({
      id: uuid(),
      revision: session.revision,
      generation: scoring ? standings?.generation ?? null : null,
      scoringId: scoring?.id ?? null,
      results,
      times,
      gridSource: gridSource || null,
      fastestLapMs,
      expectedResultId: result?.id,
    });
    setStep(4);
  }

  function next() {
    setError('');
    if (step === 1) {
      if ((race || scoringId) && !scoring) return setError('Выберите доступную систему очков.');
      if (scoring && !standings?.initialized) return setError('Сначала инициализируйте зачёт сезона.');
      setStep(2);
    } else if (step === 2) {
      if (!participants.length) return setError('Выберите хотя бы одного пилота.');
      if (!ordered.length) setOrdered(participants);
      setStep(3);
    } else {
      prepareReview();
    }
  }

  async function save() {
    const confirmation = pending ?? review;
    if (!confirmation || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    setPending(confirmation);
    persistPending(storageKey, confirmation);
    try {
      await confirm(scope, session.id, confirmation);
      persistPending(storageKey, null);
      onSaved();
    } catch (reason) {
      if (typeof reason === 'object' && reason && 'code' in reason && reason.code === 'P0001') {
        persistPending(storageKey, null);
        setPending(null);
        setStep(review ? 3 : 1);
        setError('message' in reason && typeof reason.message === 'string' ? reason.message : 'Проверьте данные сессии.');
      } else {
        setError('Не удалось проверить сохранение. Повторите отправку.');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (busy) return;
    if (step > 1 && !pending) setDiscard(true);
    else onClose();
  }

  const steps = ['Параметры', 'Участники', 'Порядок и время', 'Подтверждение'];
  const startPositions = review?.results.some((row) => row.startPosition != null) ? Object.fromEntries(review.results.flatMap((row) =>
    row.startPosition == null ? [] : [[row.driverId, row.startPosition]])) : undefined;

  return (
    <>
      <Modal open closeOnBackdrop={false} onClose={close} title={pending ? 'Подтверждение сохранения' : session.name + ' · ' + steps[step - 1]} size="lg"
        footer={<>
          {!pending && step > 1 && <Button variant="ghost" disabled={busy} onClick={() => { setStep(step - 1); setError(''); }}>Назад</Button>}
          <Button variant="secondary" disabled={busy} onClick={close}>Закрыть</Button>
          {pending || step === 4 ? (
            <Button loading={busy} onClick={() => void save()}>{pending ? 'Повторить отправку' : 'Сохранить результат'}</Button>
          ) : <Button onClick={next}>Далее</Button>}
        </>}>
        <div className="flex flex-col gap-4">
          {pending ? <p>Проверьте отправку результата сессии «{session.name}».</p> : <>
            {step === 1 && (
              <>
                <p className="text-sm text-text-secondary">{round.name} · {formatRaceDate(session.date)} · {STAGE_TYPE_LABELS[session.type]}</p>
                {practice ? <p className="text-sm">Тренировка без очков и бонусов.</p> : (
                  <Select label="Система очков" value={scoringId} onChange={(e) => {
                    setScoringId(e.target.value);
                    if (!e.target.value) setPoleId(null);
                  }}>
                    <option value="">{race ? 'Выберите систему очков' : 'Без очков'}</option>
                    {scoringId && !scoring && <option value={scoringId} disabled>Прежняя шкала недоступна</option>}
                    {scorings.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </Select>
                )}
              </>
            )}
            {step === 2 && <ParticipantsStep drivers={editorDrivers} teams={teams} participantIds={participants} onChange={changeParticipants} />}
            {step === 3 && (
              <>
                {race && <Select label="Квалификация для стартовой решётки" value={gridSource} onChange={(e) => selectGrid(e.target.value)}>
                  <option value="">{savedGridWithoutSource ? 'Сохранённая стартовая решётка' : 'Без стартовой решётки'}</option>
                  {gridSource && !qualifying.some(({ session }) => session.id === gridSource) && (
                    <option value={gridSource}>Ранее сохранённая квалификация</option>
                  )}
                  {qualifying.map(({ session: source }) => (
                    <option key={source.id} value={source.id}>{source.name} · {formatRaceDate(source.date, 'short')}</option>
                  ))}
                </Select>}
                {(gridSource || savedGridWithoutSource) && <div className="grid gap-2 sm:grid-cols-2">
                  {participants.map((id) => {
                    const d = driverMap.get(id);
                    return d && <Input key={id} type="number" min={1} step={1} label={'Старт · №' + d.number + ' ' + d.lastName}
                      placeholder="Неизвестно" value={grid[id] ?? ''} onChange={(e) => setGrid({ ...grid, [id]: e.target.value })} />;
                  })}
                </div>}
                {!race && <div className="grid gap-2 sm:grid-cols-2">
                  {ordered.map((id) => {
                    const d = driverMap.get(id);
                    return d && <Input key={id} label={'Время круга · №' + d.number + ' ' + d.lastName} placeholder="1:23.004"
                      value={laps[id] ?? ''} onChange={(e) => setLaps({ ...laps, [id]: e.target.value })} />;
                  })}
                </div>}
                <OrderingStep orderedIds={previewOrder} setOrderedIds={setOrdered} driverMap={driverMap} teamMap={teamMap}
                  poleId={poleId} setPoleId={setPoleId} fastestLapId={fastestId} setFastestLapId={selectFastest}
                  scoring={scoring} session allowPole={race} allowFastestLap={race} orderedByTime={orderedByTime} />
                {race && fastestId && (
                  <Input label="Время лучшего круга гонки" placeholder="1:23.004" value={fastestTime} onChange={(e) => setFastestTime(e.target.value)} />
                )}
              </>
            )}
            {step === 4 && review && (
              <ConfirmStep name={session.name} track={round.track} date={session.date} type={session.type} typeLabel={STAGE_TYPE_LABELS[session.type]}
                scoring={scoring} orderedIds={review.results.map((row) => row.driverId)} driverMap={driverMap} teamMap={teamMap} poleId={poleId} fastestLapId={fastestId}
                session lapTimes={race ? undefined : review.times} startPositions={startPositions} fastestLapMs={review.fastestLapMs ?? undefined} />
            )}
          </>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </div>
      </Modal>
      <ConfirmDialog open={discard} title="Закрыть мастер?" message="Введённые результаты будут потеряны."
        destructive confirmLabel="Закрыть" onConfirm={onClose} onCancel={() => setDiscard(false)} />
    </>
  );
}
