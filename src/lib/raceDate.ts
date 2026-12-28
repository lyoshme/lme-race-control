/** A calendar date for the browser's current time zone, suitable for a date input. */
export function localRaceDate(date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const raceDateFormats = {
  long: new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' }),
  short: new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
};

/** Postgres DATE values represent calendar days and have no time zone. */
export function formatRaceDate(value: string, month: 'long' | 'short' = 'long'): string {
  const date = new Date(value + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? '—' : raceDateFormats[month].format(date);
}
