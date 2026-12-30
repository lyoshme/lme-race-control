import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Flag, Trophy, Zap } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Input, Select } from '@/components/ui/Input';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/components/toast/ToastContext';
import * as api from '@/lib/api';
import { localRaceDate } from '@/lib/raceDate';
import { uuid } from '@/lib/id';
import { buildStageResults } from '@/lib/standingsCalc';
import { STAGE_TYPE_LABELS as TYPE_LABELS } from '@/types';
import type {
  Driver,
  ScoringSystem,
  Stage,
  StageType,
  Standings,
  Team,
} from '@/types';
import { ParticipantsStep } from './wizard/ParticipantsStep';
import { OrderingStep } from './wizard/OrderingStep';
import { ConfirmStep } from './wizard/ConfirmStep';

interface Props {
  open: boolean;
  onClose: () => void;
  championshipId: string;
  seasonId: string;
}

type Step = 1 | 2 | 3 | 4;

interface PendingConfirmation {
  id: string;
  generation: string;
  stage: Omit<Stage, 'id' | 'createdAt'>;
}

function readPending(key: string): PendingConfirmation | null {
  try {
    const value = sessionStorage.getItem(key);
    return value ? JSON.parse(value) as PendingConfirmation : null;
  } catch {
    return null;
  }
}

function persistPending(key: string, confirmation: PendingConfirmation) {
  try {
    sessionStorage.setItem(key, JSON.stringify(confirmation));
  } catch {
    // The open wizard still retains the request when browser storage is disabled.
  }
}

function clearPending(key: string, id: string) {
  try {
    if (readPending(key)?.id === id) sessionStorage.removeItem(key);
  } catch {
    // The confirmed request can be replayed safely if browser storage is unavailable.
  }
}

const STEP_TITLES: Record<Step, string> = {
  1: 'Параметры этапа',
  2: 'Участники',
  3: 'Расстановка по местам',
  4: 'Подтверждение',
};

export function StageWizardModal({ open, ...props }: Props) {
  const { session } = useAuth();
  if (!open || !session) return null;
  const draftKey = `lmerc.stageConfirmation.${session.user.id}.${props.championshipId}.${props.seasonId}`;
  return <StageWizard key={draftKey} draftKey={draftKey} {...props} />;
}

function StageWizard({ onClose, championshipId, seasonId, draftKey }: Omit<Props, 'open'> & { draftKey: string }) {
  const toast = useToast();

  // Данные чемпионата
  const [teams, setTeams] = useState<Team[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [scorings, setScorings] = useState<ScoringSystem[]>([]);
  const [standings, setStandings] = useState<Standings | null>(null);

  // Шаг 1 — параметры
  const [step, setStep] = useState<Step>(1);
  const [name, setName] = useState('');
  const [track, setTrack] = useState('');
  const [date, setDate] = useState(() => localRaceDate());
  const [type, setType] = useState<StageType>('race');
  const [scoringId, setScoringId] = useState('');

  // Шаг 2 — участники
  const [participantIds, setParticipantIds] = useState<string[]>([]);

  // Шаг 3 — порядок и бонусы
  const [orderedIds, setOrderedIds] = useState<string[]>([]);
  const [poleId, setPoleId] = useState<string | null>(null);
  const [fastestLapId, setFastestLapId] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [pending, setPending] = useState(() => readPending(draftKey));
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoadStatus('loading');

    Promise.all([
      api.teams.list(championshipId, seasonId),
      api.drivers.list(championshipId, seasonId),
      api.scoring.list(championshipId, seasonId),
      api.standings.get(championshipId, seasonId),
    ]).then(([teams, drivers, scorings, standings]) => {
      if (!alive) return;
      setTeams(teams);
      setDrivers(drivers);
      setScorings(scorings);
      setStandings(standings);
      setScoringId(scorings[0]?.id ?? '');

      if (standings?.initialized) {
        const selectedTeams = new Set(standings.selectedTeamIds);
        const selectedDrivers = new Set(standings.selectedDriverIds);
        setParticipantIds(drivers.filter((driver) =>
          driver.id in standings.driverPoints ||
          (driver.teamId && selectedTeams.has(driver.teamId)) ||
          selectedDrivers.has(driver.id),
        ).map((driver) => driver.id));
      }
      setLoadStatus('ready');
    }).catch(() => {
      if (alive) setLoadStatus('error');
    });

    return () => { alive = false; };
  }, [championshipId, seasonId, loadAttempt]);

  const driverMap = useMemo(
    () => new Map(drivers.map((d) => [d.id, d])),
    [drivers],
  );
  const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const scoring = useMemo(
    () => scorings.find((s) => s.id === scoringId) ?? null,
    [scorings, scoringId],
  );

  // Валидация шагов
  function validateStep1(): boolean {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = 'Укажите название этапа';
    if (!track.trim()) e.track = 'Укажите трассу';
    if (!date) e.date = 'Укажите дату';
    if (!scoringId) e.scoringId = 'Выберите систему очков';
    setErrors(e);
    return Object.keys(e).length === 0;
  }
  function validateStep2(): boolean {
    if (participantIds.length === 0) {
      toast.error('Выберите хотя бы одного пилота');
      return false;
    }
    if (new Set(participantIds).size !== participantIds.length ||
        participantIds.some((id) => !driverMap.has(id))) {
      toast.error('Проверьте список пилотов текущего сезона');
      return false;
    }
    return true;
  }
  function validateStep3(): boolean {
    const participants = new Set(participantIds);
    if (orderedIds.length !== participants.size ||
        new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((id) => !participants.has(id)) ||
        (type !== 'qualifying' && poleId && !participants.has(poleId)) ||
        (fastestLapId && !participants.has(fastestLapId))) {
      toast.error('Проверьте расстановку и бонусы всех участников');
      return false;
    }
    return true;
  }

  function next() {
    if (step === 1 && !validateStep1()) return;
    if (step === 2 && !validateStep2()) return;
    if (step === 3 && !validateStep3()) return;

    if (step === 2) {
      // Инициализируем порядок при переходе на шаг 3
      setOrderedIds((prev) => {
        // Если уже расставляли — оставляем, дополняя/обрезая
        const set = new Set(participantIds);
        const kept = prev.filter((id) => set.has(id));
        const missing = participantIds.filter((id) => !kept.includes(id));
        return [...kept, ...missing];
      });
      // Сбросим pole/fastestLap если их нет среди участников
      setPoleId((cur) => (cur && participantIds.includes(cur) ? cur : null));
      setFastestLapId((cur) =>
        cur && participantIds.includes(cur) ? cur : null,
      );
    }
    setStep((s) => (s < 4 ? ((s + 1) as Step) : s));
  }
  function prev() {
    setStep((s) => (s > 1 ? ((s - 1) as Step) : s));
  }

  async function save() {
    if (saving.current) return;

    let confirmation = pending;
    if (!confirmation) {
      if (loadStatus !== 'ready' || !scoring || !standings?.initialized ||
          !validateStep1() || !validateStep2() || !validateStep3()) return;

      confirmation = {
        id: uuid(),
        generation: standings.generation,
        stage: {
          championshipId,
          seasonId,
          name: name.trim(),
          track: track.trim(),
          date,
          type,
          scoringId,
          participantIds,
          results: buildStageResults({
            scoring,
            orderedDriverIds: orderedIds,
            poleDriverId: type === 'qualifying' ? null : poleId,
            fastestLapDriverId: fastestLapId,
            driverTeamMap: new Map(drivers.map((d) => [d.id, d.teamId])),
          }),
        },
      };
      persistPending(draftKey, confirmation);
      setPending(confirmation);
    }

    saving.current = true;
    setBusy(true);
    try {
      const created = await api.stages.confirm(
        confirmation.stage, confirmation.generation, confirmation.id,
      );
      clearPending(draftKey, confirmation.id);
      setPending(null);
      toast.success(`Этап «${created.name}» сохранён`);
      onClose();
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'P0001' &&
          'message' in error && typeof error.message === 'string') {
        clearPending(draftKey, confirmation.id);
        setPending(null);
        toast.error(error.message);
      } else {
        toast.error('Не удалось подтвердить сохранение. Повторите отправку этого этапа.');
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const noScoring = scorings.length === 0;
  const notInitialized = !standings?.initialized;

  // Работа в мастере стоит дорого (расстановка участников) —
  // случайный Escape/клик мимо не должен молча её стирать.
  const dirty =
    !notInitialized &&
    !noScoring &&
    (step > 1 || name.trim() !== '' || track.trim() !== '');

  function requestClose() {
    if (pending) onClose();
    else if (dirty) setConfirmClose(true);
    else onClose();
  }

  return (
    <>
    <Modal
      open
      closeOnBackdrop={false}
      onClose={onClose}
      onBeforeClose={() => {
        if (saving.current) return false;
        if (!pending && dirty) {
          setConfirmClose(true);
          return false;
        }
        return true;
      }}
      title={pending ? 'Подтверждение сохранения' : `Новый этап — шаг ${step}/4: ${STEP_TITLES[step]}`}
      size="lg"
      footer={
        <>
          {!pending && step > 1 && (
            <Button
              variant="ghost"
              icon={<ChevronLeft size={16} />}
              onClick={prev}
              disabled={busy}
            >
              Назад
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="ghost" onClick={requestClose} disabled={busy}>
            {pending ? 'Закрыть' : 'Отмена'}
          </Button>
          {!pending && step < 4 ? (
            <Button
              onClick={next}
              disabled={loadStatus !== 'ready' || noScoring || notInitialized}
              icon={<ChevronRight size={16} />}
              iconRight
            >
              Далее
            </Button>
          ) : (
            <Button
              icon={<Check size={16} />}
              onClick={save}
              loading={busy}
            >
              {pending ? 'Повторить отправку' : 'Сохранить этап'}
            </Button>
          )}
        </>
      }
    >
      {pending ? (
        <div className="space-y-2 py-4">
          <p className="font-bold">{pending.stage.name} · {pending.stage.track}</p>
          <p className="text-sm text-text-secondary" role="status">
            {busy
              ? 'Сохраняем результаты…'
              : 'Сохранение могло пройти. Повторите отправку, чтобы получить итог без повторного начисления очков.'}
          </p>
        </div>
      ) : loadStatus === 'loading' ? (
        <p role="status" className="py-6 text-center text-text-secondary">Загрузка данных сезона…</p>
      ) : loadStatus === 'error' ? (
        <div className="flex flex-col items-center gap-3 py-6">
          <p role="alert">Не удалось загрузить данные сезона.</p>
          <Button variant="secondary" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
            Повторить загрузку
          </Button>
        </div>
      ) : notInitialized ? (
        <div className="flex flex-col items-center text-center gap-2 py-6">
          <Flag size={36} className="text-text-muted" />
          <h3 className="text-base uppercase tracking-section font-bold">
            Сначала инициализируйте таблицы
          </h3>
          <p className="text-sm text-text-secondary max-w-md">
            Перед проведением этапов выберите команды-участники и инициализируйте
            таблицы во вкладке «Таблицы».
          </p>
        </div>
      ) : noScoring ? (
        <div className="flex flex-col items-center text-center gap-2 py-6">
          <Trophy size={36} className="text-text-muted" />
          <h3 className="text-base uppercase tracking-section font-bold">
            Нет системы очков
          </h3>
          <p className="text-sm text-text-secondary max-w-md">
            Создайте хотя бы одну систему очков во вкладке «Система очков».
          </p>
        </div>
      ) : (
        <>
          <StepIndicator step={step} />
          {step === 1 && (
            <Step1Params
              name={name}
              setName={setName}
              track={track}
              setTrack={setTrack}
              date={date}
              setDate={setDate}
              type={type}
              setType={setType}
              scoringId={scoringId}
              setScoringId={setScoringId}
              scorings={scorings}
              errors={errors}
            />
          )}
          {step === 2 && (
            <ParticipantsStep
              // Все пилоты сезона: включённые в зачёт должны быть выбраны
              // по умолчанию, но любой пилот добавляется
              // в этап индивидуально независимо от команд/зачёта.
              drivers={drivers}
              teams={teams}
              participantIds={participantIds}
              onChange={setParticipantIds}
            />
          )}
          {step === 3 && scoring && (
            <OrderingStep
              orderedIds={orderedIds}
              setOrderedIds={setOrderedIds}
              driverMap={driverMap}
              teamMap={teamMap}
              poleId={type === 'qualifying' ? null : poleId}
              setPoleId={setPoleId}
              allowPole={type !== 'qualifying'}
              fastestLapId={fastestLapId}
              setFastestLapId={setFastestLapId}
              scoring={scoring}
            />
          )}
          {step === 4 && scoring && (
            <ConfirmStep
              name={name}
              track={track}
              date={date}
              type={type}
              typeLabel={TYPE_LABELS[type]}
              scoring={scoring}
              orderedIds={orderedIds}
              driverMap={driverMap}
              teamMap={teamMap}
              poleId={type === 'qualifying' ? null : poleId}
              fastestLapId={fastestLapId}
            />
          )}
        </>
      )}
    </Modal>
    <ConfirmDialog
      open={confirmClose}
      title="Закрыть мастер?"
      message="Введённые данные этапа — участники, расстановка и бонусы — будут потеряны."
      confirmLabel="Закрыть"
      cancelLabel="Продолжить работу"
      destructive
      onConfirm={() => {
        setConfirmClose(false);
        onClose();
      }}
      onCancel={() => setConfirmClose(false)}
    />
    </>
  );
}

/* ---------------- Шаги ---------------- */

function StepIndicator({ step }: { step: Step }) {
  const steps: Step[] = [1, 2, 3, 4];
  return (
    <div className="flex items-center gap-2 mb-5 -mt-1">
      {steps.map((s, idx) => {
        const done = s < step;
        const active = s === step;
        return (
          <div key={s} className="flex items-center gap-2 flex-1">
            <div
              className={[
                'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold tabular shrink-0 transition',
                done
                  ? 'bg-lime-primary text-ink-deep'
                  : active
                  ? 'border-2 border-lime-primary text-lime-primary'
                  : 'border border-ink-border text-text-muted',
              ].join(' ')}
            >
              {done ? <Check size={14} /> : s}
            </div>
            <div className="flex-1 hidden sm:block">
              <div
                className={[
                  'text-2xs uppercase tracking-badge transition',
                  active ? 'text-lime-primary' : 'text-text-muted',
                ].join(' ')}
              >
                {STEP_TITLES[s]}
              </div>
            </div>
            {idx < steps.length - 1 && (
              <div
                className={[
                  'h-px flex-1 transition',
                  done ? 'bg-lime-primary' : 'bg-ink-border',
                ].join(' ')}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function Step1Params(props: {
  name: string;
  setName: (v: string) => void;
  track: string;
  setTrack: (v: string) => void;
  date: string;
  setDate: (v: string) => void;
  type: StageType;
  setType: (v: StageType) => void;
  scoringId: string;
  setScoringId: (v: string) => void;
  scorings: ScoringSystem[];
  errors: Record<string, string>;
}) {
  const {
    name,
    setName,
    track,
    setTrack,
    date,
    setDate,
    type,
    setType,
    scoringId,
    setScoringId,
    scorings,
    errors,
  } = props;

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div className="md:col-span-2">
        <Input
          label="Название этапа"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          placeholder="Гран-при Монако"
          maxLength={80}
        />
      </div>
      <Input
        label="Трасса"
        required
        value={track}
        onChange={(e) => setTrack(e.target.value)}
        error={errors.track}
        placeholder="Circuit de Monaco"
        maxLength={80}
      />
      <Input
        label="Дата"
        type="date"
        required
        value={date}
        onChange={(e) => setDate(e.target.value)}
        error={errors.date}
      />
      <Select
        label="Тип"
        value={type}
        onChange={(e) => setType(e.target.value as StageType)}
      >
        <option value="race">Гонка</option>
        <option value="qualifying">Квалификация</option>
        <option value="sprint">Спринт</option>
      </Select>
      <Select
        label="Система очков"
        required
        value={scoringId}
        onChange={(e) => setScoringId(e.target.value)}
        error={errors.scoringId}
      >
        {scorings.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} (1-е: {s.points[0] ?? 0} очков
            {s.bonusPole > 0 && `, pole +${s.bonusPole}`}
            {s.bonusFastestLap > 0 && `, fastest lap +${s.bonusFastestLap}`})
          </option>
        ))}
      </Select>
      <div className="md:col-span-2 bg-ink-elevated border border-ink-border rounded p-3 flex items-start gap-2 text-xs text-text-secondary">
        <Zap size={14} className="shrink-0 mt-0.5 text-lime-primary" />
        <span>
          На следующих шагах выберите участников этапа, расставите их по местам
          через drag-and-drop и отметите pole position и fastest lap (опционально).
        </span>
      </div>
    </div>
  );
}
