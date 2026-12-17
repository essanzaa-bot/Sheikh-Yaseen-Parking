export const PKT_TIMEZONE = 'Asia/Karachi';

export function getPktDateStr(date: Date = new Date()): string {
  // Returns YYYY-MM-DD in Asia/Karachi
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PKT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getPktCompactDate(date: Date = new Date()): string {
  return getPktDateStr(date).replace(/-/g, '');
}

export function formatPktReceiptDateTime(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PKT_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const dayPeriod = (map.dayPeriod || '').toUpperCase();
  return `${map.day}-${map.month}-${map.year} ${map.hour}:${map.minute} ${dayPeriod}`;
}

export function formatPktReceiptSlashDateTime(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PKT_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const hrNum = Number(map.hour || '12');
  const hour12 = String(hrNum === 0 ? 12 : hrNum).padStart(2, '0');
  const dayPeriod = (map.dayPeriod || 'AM').toUpperCase();
  return `${map.day}-${map.month}-${map.year} / ${hour12}:${map.minute}:${map.second} ${dayPeriod}`;
}

export function formatPktDate(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PKT_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.day}-${map.month}-${map.year}`;
}

export function formatPktTime(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PKT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.hour}:${map.minute}:${map.second} ${(map.dayPeriod || '').toUpperCase()}`;
}

export function formatPktShortTime(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PKT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const hrNum = Number(map.hour || '12');
  const hour12 = String(hrNum === 0 ? 12 : hrNum).padStart(2, '0');
  return `${hour12}:${map.minute} ${(map.dayPeriod || 'AM').toUpperCase()}`;
}

function formatSingleHour24To12(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr || 0);
  if (Number.isNaN(h)) return hhmm;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const hourPad = String(hour12).padStart(2, '0');
  if (m === 0) {
    return `${hourPad} ${period}`;
  }
  return `${hourPad}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatServiceTimings(startTime: string, endTime: string, is24_7: boolean): string {
  if (is24_7) {
    return 'OPEN 24 HOURS / 7 DAYS';
  }
  return `${formatSingleHour24To12(startTime)} to ${formatSingleHour24To12(endTime)}`;
}

export function formatReceiptTimings(startTime: string, endTime: string, is24_7: boolean): string {
  if (is24_7) {
    return '24/7 Service';
  }
  return `${formatSingleHour24To12(startTime)} to ${formatSingleHour24To12(endTime)}`;
}

export function formatPkr(amount: number): string {
  const rounded = Math.round(Number(amount) || 0);
  return `Rs. ${rounded.toLocaleString('en-PK')}`;
}

export function normalizePlate(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toUpperCase();
}
