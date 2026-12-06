const manilaTime = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  hour: 'numeric',
  minute: '2-digit',
});

/** "10:32 AM" in farm-local time, for plain-language messages. */
export function formatManilaTime(date: Date): string {
  return manilaTime.format(date);
}

export function minutesBetween(a: Date, b: Date): number {
  return Math.round(Math.abs(b.getTime() - a.getTime()) / 60_000);
}
