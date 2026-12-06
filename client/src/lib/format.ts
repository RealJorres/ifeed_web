// All times are shown in farm-local time (Asia/Manila, UTC+8, no daylight saving).
export const TIME_ZONE = 'Asia/Manila';
const LOCALE = 'en-PH';

const timeFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TIME_ZONE,
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const dateFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, month: 'short', day: 'numeric' });
const isoDayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }); // yyyy-mm-dd

type DateLike = string | number | Date;
const toDate = (d: DateLike) => (d instanceof Date ? d : new Date(d));

export const formatTime = (d: DateLike) => timeFmt.format(toDate(d));
export const formatDateTime = (d: DateLike) => dateTimeFmt.format(toDate(d));
export const formatDate = (d: DateLike) => dateFmt.format(toDate(d));
/** "2026-11-01" in Manila, for <input type="date">. */
export const manilaDay = (d: DateLike) => isoDayFmt.format(toDate(d));
/** Start of a Manila calendar day ("2026-11-01") as an instant. */
export const manilaDayStart = (day: string) => new Date(`${day}T00:00:00+08:00`);

/** "just now", "3 min ago", "2 h 5 min ago", "3 days ago" */
export function formatAge(seconds: number): string {
  if (seconds < 45) return 'just now';
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min ago` : `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/** "148 g", "1 kg", "2.98 kg" */
export function formatGrams(grams: number): string {
  return grams >= 1000 ? `${Number((grams / 1000).toFixed(2))} kg` : `${grams} g`;
}

export function formatValue(value: number | null | undefined, digits: number): string {
  return value === null || value === undefined ? '—' : value.toFixed(digits);
}
