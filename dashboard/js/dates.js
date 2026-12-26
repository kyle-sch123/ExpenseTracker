// Calendar days as "YYYY-MM-DD" text. They are never turned into local Date
// objects: new Date('2026-12-26') is midnight UTC and shows the 25th west of Greenwich.

const DAY_MS = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = n => String(n).padStart(2, '0');
const parts = ymd => ymd.split('-').map(Number);
const utc = ymd => { const [y, m, d] = parts(ymd); return Date.UTC(y, m - 1, d); };

const makeYmd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(utc(s)) && new Date(utc(s)).toISOString().slice(0, 10) === s;
export const addDays = (ymd, n) => new Date(utc(ymd) + n * DAY_MS).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((utc(a) - utc(b)) / DAY_MS);
export const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const weekday = ymd => new Date(utc(ymd)).getUTCDay();

/** Same day a number of months on; the 31st becomes the last day of a shorter month. */
function addMonths(ymd, n) {
  const [y, m, d] = parts(ymd);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = index % 12 + 1;
  return makeYmd(year, month, Math.min(d, daysInMonth(year, month)));
}

/** "2026-12" a number of months on. */
export const shiftMonth = (month, n) => addMonths(`${month}-01`, n).slice(0, 7);

/** The South African tax year a day falls in: 1 March to the end of February, named after the year it ends. */
export const taxYearOf = ymd => { const [y, m] = parts(ymd); return m >= 3 ? y + 1 : y; };

/** "26 Dec 2026"; the year is left out when it is this year. */
export function formatDay(ymd, { today, weekday: withWeekday = false } = {}) {
  if (!ymd) return '';
  const [y, m, d] = parts(ymd);
  const name = withWeekday ? `${WEEKDAYS[weekday(ymd)]} ` : '';
  // The year is left out when there is no doubt: this year, or a date coming up within eleven months.
  const ahead = today ? diffDays(ymd, today) : -1;
  const year = today && (today.slice(0, 4) === String(y) || (ahead > 0 && ahead <= 334)) ? '' : ` ${y}`;
  return `${name}${d} ${MONTHS[m - 1].slice(0, 3)}${year}`;
}

/** "Today", "Yesterday", "Tomorrow", or "Mon 21 Dec". */
export function relativeDay(ymd, today) {
  const word = { 0: 'Today', 1: 'Yesterday', [-1]: 'Tomorrow' }[diffDays(today, ymd)];
  return word || formatDay(ymd, { today, weekday: true });
}

/** "in 3 days", "2 days ago", "today" */
function daysAway(ymd, today) {
  const n = diffDays(ymd, today);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}

/** "Fri 1 Jan 2027 · in 6 days"; for today, tomorrow and yesterday the one word says it all. */
export function dueText(ymd, today) {
  if (Math.abs(diffDays(ymd, today)) <= 1) return relativeDay(ymd, today);
  // Each half stays whole when the line wraps: no lone "days" on the next line.
  const whole = text => text.replace(/ /g, '\u00a0');
  return `${whole(relativeDay(ymd, today))} · ${whole(daysAway(ymd, today))}`;
}

/** "2026-12" → "December 2026" */
export const monthName = (month, { short = false } = {}) => {
  const [y, m] = month.split('-').map(Number);
  return `${short ? MONTHS[m - 1].slice(0, 3) : MONTHS[m - 1]} ${y}`;
};
