import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { CountrySelect } from '@/components/ui/CountrySelect';
import { FileDropzone } from '@/components/ui/FileDropzone';
import { Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { saveRound, saveSession } from '@/lib/api/raceProgram';
import type { SeasonScope } from '@/lib/api/raceProgram';
import { uploadImage } from '@/lib/api/uploads';
import { uuid } from '@/lib/id';
import { localRaceDate } from '@/lib/raceDate';
import { STAGE_TYPE_LABELS, isRaceSession } from '@/types';
import type { RaceRound, RaceSession, StageType } from '@/types';

interface FormProps {
  scope: SeasonScope;
  onClose: () => void;
  onSaved: (id: string) => void;
}

export function RaceRoundForm({ scope, round, onClose, onSaved }: FormProps & { round?: RaceRound }) {
  const [values, setValues] = useState<RaceRound>(() => round ?? {
    id: uuid(), name: '', track: '', country: '', startsOn: localRaceDate(), endsOn: '', cover: '',
    finalizedAt: null, reopenedAt: null,
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const upload = useRef<{ data: string; url: string } | null>(null);
  const field = (name: keyof RaceRound, value: string) => setValues((previous) => ({ ...previous, [name]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    if (!values.name.trim() || !values.track.trim() || !values.country || !values.startsOn
        || (values.endsOn && values.endsOn < values.startsOn)) {
      setError('Укажите название, трассу, страну и корректные даты этапа.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      let cover = values.cover;
      if (cover.startsWith('data:')) {
        if (upload.current?.data !== cover) upload.current = { data: cover, url: await uploadImage('photos', cover) };
        cover = upload.current.url;
      }
      await saveRound(scope, { ...values, cover }, !round);
      onSaved(values.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить этап.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal open closeOnBackdrop={false} onClose={onClose} onBeforeClose={() => !busy} title={round ? 'Редактировать этап' : 'Создать этап'}
      footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Отмена</Button>
        <Button type="submit" form="race-round-form" loading={busy}>Сохранить этап</Button></>}>
      <form id="race-round-form" onSubmit={(event) => void submit(event)} className="grid gap-3 sm:grid-cols-2">
        <Input required label="Название этапа" value={values.name} onChange={(e) => field('name', e.target.value)} />
        <Input required label="Трасса" value={values.track} onChange={(e) => field('track', e.target.value)} />
        <div className="sm:col-span-2"><CountrySelect required value={values.country} onChange={(code) => field('country', code)} label="Страна" /></div>
        <Input required type="date" label="Начало" value={values.startsOn} onChange={(e) => field('startsOn', e.target.value)} />
        <Input type="date" label="Окончание" min={values.startsOn} value={values.endsOn} onChange={(e) => field('endsOn', e.target.value)} />
        <FileDropzone className="sm:col-span-2" value={values.cover} onChange={(value) => field('cover', value)} label="Фото этапа"
          aspect="16/9" disabled={busy} />
        {error && <p role="alert" className="text-sm text-danger sm:col-span-2">{error}</p>}
      </form>
    </Modal>
  );
}

interface SessionFormProps extends FormProps {
  round: RaceRound;
  sessions: RaceSession[];
  existing?: RaceSession;
  confirmed: boolean;
}

export function RaceSessionForm({ scope, round, sessions, existing, confirmed, onClose, onSaved }: SessionFormProps) {
  function defaultName(type: StageType) {
    const count = sessions.filter((session) => session.type === type).length;
    return STAGE_TYPE_LABELS[type] + ' ' + (count + 1);
  }
  const [id] = useState(() => existing?.id ?? uuid());
  const [type, setType] = useState<StageType>(existing?.type ?? 'race');
  const [name, setName] = useState(existing?.name ?? defaultName('race'));
  const [date, setDate] = useState(existing?.date ?? round.startsOn);
  const [order, setOrder] = useState(() => String(existing?.order ?? Math.max(0, ...sessions.map((item) => item.order)) + 1));
  const [showLapTimes, setShowLapTimes] = useState(existing?.showLapTimes ?? false);
  const [timeLimit, setTimeLimit] = useState(() => existing?.timeLimitMinutes?.toString() ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const timing = !isRaceSession(type);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    const position = Number(order);
    const timeLimitMinutes = timing && timeLimit !== '' ? Number(timeLimit) : null;
    if (!name.trim() || !date || !Number.isInteger(position) || position < 1 || position > 2_147_483_647) {
      setError('Укажите название, дату и положительный порядковый номер.');
      return;
    }
    if (timeLimitMinutes != null && (!Number.isInteger(timeLimitMinutes) || timeLimitMinutes < 1 || timeLimitMinutes > 2_147_483_647)) {
      setError('Укажите лимит времени в целых минутах.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await saveSession(scope, {
        id, roundId: round.id, name, type, date, order: position, showLapTimes: timing && showLapTimes, timeLimitMinutes,
      }, !existing);
      onSaved(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить сессию.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal open closeOnBackdrop={false} onClose={onClose} onBeforeClose={() => !busy} title={existing ? 'Настройки сессии' : 'Добавить сессию'}
      footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Отмена</Button>
        <Button type="submit" form="race-session-form" loading={busy}>Сохранить сессию</Button></>}>
      <form id="race-session-form" onSubmit={(event) => void submit(event)} className="grid gap-3 sm:grid-cols-2">
        <Select disabled={confirmed || busy} label="Тип сессии" value={type} onChange={(e) => {
          const selected = e.target.value as StageType;
          if (!name.trim() || name === defaultName(type)) setName(defaultName(selected));
          setType(selected);
        }}>
          {Object.entries(STAGE_TYPE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <Input required disabled={confirmed || busy} label="Название сессии" value={name} onChange={(e) => setName(e.target.value)} />
        <Input required disabled={confirmed || busy} label="Дата сессии" type="date" min={round.startsOn} max={round.endsOn || round.startsOn}
          value={date} onChange={(e) => setDate(e.target.value)} />
        <Input required disabled={confirmed || busy} label="Порядок в течение дня" type="number" min={1} step={1} value={order}
          onChange={(e) => setOrder(e.target.value)} />
        {timing && <>
          <Input type="number" label="Лимит времени (мин)" min={1} step={1} value={timeLimit} disabled={busy}
            onChange={(e) => setTimeLimit(e.target.value)} hint="С лимитом места определяются по лучшему кругу." />
          <label className="sm:col-span-2 flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={showLapTimes} disabled={busy} onChange={(e) => setShowLapTimes(e.target.checked)} />
            Показывать время круга зрителям
          </label>
        </>}
        {error && <p role="alert" className="text-sm text-danger sm:col-span-2">{error}</p>}
      </form>
    </Modal>
  );
}
