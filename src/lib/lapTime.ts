/** Parse an optional lap time in minutes, seconds and milliseconds. */
export function parseLapTime(input: string): number | null {
  const match = input.trim().match(/^(\d+):([0-5]\d)(?:[.,](\d{1,3}))?$/);
  if (!match) return null;
  const milliseconds = Number(match[1]) * 60_000 + Number(match[2]) * 1000
    + Number((match[3] ?? '').padEnd(3, '0'));
  return milliseconds > 0 && milliseconds <= 2_147_483_647 ? milliseconds : null;
}

export function formatLapTime(milliseconds: number | undefined): string {
  if (milliseconds == null) return '—';
  const minutes = Math.floor(milliseconds / 60_000);
  const seconds = String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0');
  const fraction = String(milliseconds % 1000).padStart(3, '0');
  return minutes + ':' + seconds + '.' + fraction;
}
