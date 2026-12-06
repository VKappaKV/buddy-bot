export const dayMs = 86_400_000;
export const utcDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
export const isoDay = (date: Date) => date.toISOString().slice(0, 10);
export const isLocalMinute = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);

export function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return false;
  const date = utcDate(day);
  return Number.isFinite(date.getTime()) && isoDay(date) === day;
}

export function isUtcInstant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

const formats = {
  minute: [
    'en-CA',
    {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    },
  ],
  offset: ['en-US', { timeZoneName: 'longOffset' }],
  label: ['it', { timeZoneName: 'short' }],
  clock: ['it-IT', { hour: '2-digit', minute: '2-digit' }],
} as const satisfies Record<string, readonly [string, Intl.DateTimeFormatOptions]>;

const formatters = new Map<string, Intl.DateTimeFormat>();

export function zoneFormatter(
  timeZone: string,
  format: keyof typeof formats = 'minute',
): Intl.DateTimeFormat {
  const key = `${format}:${timeZone}`;
  const cached = formatters.get(key);
  if (cached) return cached;
  const [locale, options] = formats[format];
  const formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone });
  if (formatters.size >= 64) formatters.delete(formatters.keys().next().value!);
  formatters.set(key, formatter);
  return formatter;
}

export function isTimeZone(timeZone: string): boolean {
  try {
    zoneFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function localDateTime(instant: Date | number, timeZone: string): { day: string; minute: string } {
  const parts = zoneFormatter(timeZone).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value;
  return {
    day: `${part('year')}-${part('month')}-${part('day')}`,
    minute: `${part('hour')}:${part('minute')}`,
  };
}

export function localDay(instant: Date | number, timeZone: string): string {
  return localDateTime(instant, timeZone).day;
}
