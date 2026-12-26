// Calendar helpers.
//
// A receipt's `date` is a calendar day, stored as midnight UTC of that day. All
// maths is done on "YYYY-MM-DD" strings so the server's own time zone (UTC on
// Render) never shifts an expense into the wrong day or month.

export const DEFAULT_TZ = 'Africa/Johannesburg';

const DAY_MS = 86_400_000;

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTH_LOOKUP = Object.fromEntries(
  MONTHS.flatMap((name, i) => {
    const lower = name.toLowerCase();
    return [[lower, i + 1], [lower.slice(0, 3), i + 1]];
  }).concat([['sept', 9]])
);
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const MONTH_WORDS = Object.keys(MONTH_LOOKUP).sort((a, b) => b.length - a.length).join('|');
const WEEKDAY_WORDS = 'sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?';

const pad = n => String(n).padStart(2, '0');

/** Today's date in a time zone, as "YYYY-MM-DD". */
export function todayIn(tz = DEFAULT_TZ, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
  } catch {
    return todayIn(DEFAULT_TZ, now);
  }
}

/** Local hour (0-23) in a time zone. */
export function hourIn(tz = DEFAULT_TZ, now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(now)) % 24;
}

export function isYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

export function makeYmd(year, month, day) {
  const s = `${year}-${pad(month)}-${pad(day)}`;
  return isYmd(s) ? s : null;
}

/** "YYYY-MM-DD" → Date at midnight UTC. */
export function fromYmd(ymd) {
  return new Date(`${ymd}T00:00:00.000Z`);
}

/** Date → "YYYY-MM-DD" (UTC calendar day). */
export function toYmd(date) {
  return new Date(date).toISOString().slice(0, 10);
}

export function addDays(ymd, n) {
  return toYmd(fromYmd(ymd).getTime() + n * DAY_MS);
}

export function diffDays(a, b) {
  return Math.round((fromYmd(a) - fromYmd(b)) / DAY_MS);
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Move by whole months, keeping `anchorDay` where the month is long enough. */
export function addMonths(ymd, n, anchorDay = Number(ymd.slice(8))) {
  const [y, m] = ymd.split('-').map(Number);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = (index % 12 + 12) % 12 + 1;
  return makeYmd(year, month, Math.min(anchorDay, daysInMonth(year, month)));
}

// ── Ranges: { start, end } as Dates, end exclusive ───────────────────────────

export function rangeOf(startYmd, endYmdExclusive) {
  return { start: fromYmd(startYmd), end: fromYmd(endYmdExclusive) };
}

export function monthRange(year, month) {
  const start = makeYmd(year, month, 1);
  return rangeOf(start, addMonths(start, 1));
}

export function yearRange(year) {
  return rangeOf(`${year}-01-01`, `${year + 1}-01-01`);
}

/** The Monday on or before a day. */
export function weekStart(ymd) {
  const dow = fromYmd(ymd).getUTCDay();
  return addDays(ymd, -((dow + 6) % 7));
}

/**
 * South African tax year for individuals: 1 March to the end of February,
 * named after the year it ends in (2027 = 1 Mar 2026 – 28 Feb 2027).
 */
export function taxYearRange(year) {
  return rangeOf(`${year - 1}-03-01`, `${year}-03-01`);
}

export function taxYearOf(ymd) {
  const [y, m] = ymd.split('-').map(Number);
  return m >= 3 ? y + 1 : y;
}

// ── Display ──────────────────────────────────────────────────────────────────

/** "26 Dec 2026", or "26 Dec" when the year is the current one. */
export function formatDay(date, { today, weekday = false } = {}) {
  const ymd = typeof date === 'string' && isYmd(date) ? date : toYmd(date);
  const [y, m, d] = ymd.split('-').map(Number);
  const name = weekday ? `${WEEKDAYS[fromYmd(ymd).getUTCDay()].slice(0, 3).replace(/^./, c => c.toUpperCase())} ` : '';
  const year = today && today.slice(0, 4) === String(y) ? '' : ` ${y}`;
  return `${name}${d} ${MONTHS[m - 1].slice(0, 3)}${year}`;
}

/** "Today", "Yesterday", or a short date. With `inline`: "today", for use in a sentence. */
export function relativeDay(date, today, { inline = false } = {}) {
  const ymd = toYmd(date);
  const diff = diffDays(today, ymd);
  const word = { 0: 'Today', 1: 'Yesterday', [-1]: 'Tomorrow' }[diff];
  if (word) return inline ? word.toLowerCase() : word;
  return formatDay(ymd, { today, weekday: Math.abs(diff) < 7 });
}

// ── Reading dates out of free text ───────────────────────────────────────────

/** A day/month without a year means the most recent one that has passed. */
function resolvePastYear(month, day, today, future) {
  const year = Number(today.slice(0, 4));
  const candidate = makeYmd(year, month, day);
  if (!candidate) return null;
  if (future) return candidate >= today ? candidate : makeYmd(year + 1, month, day);
  return candidate <= today ? candidate : makeYmd(year - 1, month, day);
}

function fullYear(y) {
  const n = Number(y);
  return n < 100 ? 2000 + n : n;
}

function weekdayIndex(word) {
  return WEEKDAYS.findIndex(w => w.startsWith(word.slice(0, 3).toLowerCase()));
}

/**
 * Find a date in free text. Returns { date, rest } where `rest` is the text with
 * the date words removed, or { date: null, rest: text }.
 *
 * By default ambiguous dates resolve to the past (expenses). With
 * `future: true` they resolve to the next occurrence (deadlines, bills).
 */
export function extractDate(text, today, { future = false } = {}) {
  const lead = '(?:\\b(?:on|from|dated|by|since)\\s+)?(?:the\\s+)?';
  const rules = [
    [new RegExp(`${lead}\\b(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})\\b`, 'i'),
      m => makeYmd(m[1], m[2], m[3])],
    // Day first, as written in South Africa.
    [new RegExp(`${lead}\\b(\\d{1,2})[/-](\\d{1,2})[/-](\\d{4}|\\d{2})\\b`, 'i'),
      m => makeYmd(fullYear(m[3]), m[2], m[1])],
    [new RegExp(`${lead}\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_WORDS})\\b\\.?(?:,?\\s+(\\d{4})\\b)?`, 'i'),
      m => (m[3] ? makeYmd(m[3], MONTH_LOOKUP[m[2].toLowerCase()], m[1])
        : resolvePastYear(MONTH_LOOKUP[m[2].toLowerCase()], m[1], today, future))],
    [new RegExp(`${lead}\\b(${MONTH_WORDS})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*[.,]\\d)(?:,?\\s+(\\d{4})\\b)?`, 'i'),
      m => (m[3] ? makeYmd(m[3], MONTH_LOOKUP[m[1].toLowerCase()], m[2])
        : resolvePastYear(MONTH_LOOKUP[m[1].toLowerCase()], m[2], today, future))],
    [new RegExp(`${lead}\\b(\\d{1,2})/(\\d{1,2})\\b`, 'i'),
      m => resolvePastYear(m[2], m[1], today, future)],
    [/\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/i, m => nearestMonthDay(Number(m[1]), today, future)],
    [/\b(?:the\s+)?day before yesterday\b/i, () => addDays(today, -2)],
    [/\b(\d{1,3}|a|one|two|three|four|five|six)\s+(day|week)s?\s+ago\b/i,
      m => addDays(today, -wordNumber(m[1]) * (m[2].toLowerCase() === 'week' ? 7 : 1))],
    [/\b(?:yesterday|yday|gister)\b/i, () => addDays(today, -1)],
    [/\b(?:today|tonight|just now|this (?:morning|afternoon|evening)|vandag)\b/i, () => today],
    [/\b(?:last night)\b/i, () => addDays(today, -1)],
    [/\btomorrow\b/i, () => addDays(today, 1)],
    [new RegExp(`\\b(?:(?:on|last|this|next)\\s+)(${WEEKDAY_WORDS})\\b`, 'i'), m => nearestWeekday(m[1], today, future)],
    [/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i, m => nearestWeekday(m[1], today, future)],
  ];

  for (const [regex, build] of rules) {
    const m = text.match(regex);
    if (!m) continue;
    const date = build(m);
    if (!date) continue;
    const rest = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s{2,}/g, ' ').trim();
    return { date, rest };
  }
  return { date: null, rest: text };
}

/** "the 15th" → the latest 15th that has passed, or the next one. */
export function nearestMonthDay(day, today, future) {
  if (day < 1 || day > 31) return null;
  const inMonth = offset => {
    const [y, m] = addMonths(`${today.slice(0, 7)}-01`, offset).split('-').map(Number);
    return makeYmd(y, m, Math.min(day, daysInMonth(y, m)));
  };
  if (future) return inMonth(0) >= today ? inMonth(0) : inMonth(1);
  return inMonth(0) <= today ? inMonth(0) : inMonth(-1);
}

function nearestWeekday(word, today, future) {
  const target = weekdayIndex(word);
  const current = fromYmd(today).getUTCDay();
  if (future) return addDays(today, ((target - current + 7) % 7) || 7);
  return addDays(today, -(((current - target + 7) % 7) || 7));
}

function wordNumber(w) {
  const words = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  return words[w.toLowerCase()] ?? Number(w);
}

/**
 * Read a reporting period out of free text: "last month", "november", "2026",
 * "last 30 days", "this week", "tax year 2027", or a pair of dates.
 * Returns { start, end, label, kind, rest } or null.
 */
export function extractPeriod(text, today) {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const tomorrow = addDays(today, 1);

  const make = (m, startYmd, endYmd, label, kind) => ({
    ...rangeOf(startYmd, endYmd),
    label,
    kind,
    rest: `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s{2,}/g, ' ').trim(),
  });
  const monthPeriod = (m, y, mo) => {
    const start = makeYmd(y, mo, 1);
    return make(m, start, addMonths(start, 1), `${MONTHS[mo - 1]} ${y}`, 'month');
  };

  let m;
  if ((m = text.match(/\b(?:in\s+|for\s+)?(?:the\s+)?(this|current|last|previous)?\s*tax\s*year(?:\s+(\d{4}))?\b/i))) {
    let ty = m[2] ? Number(m[2]) : taxYearOf(today);
    if (!m[2] && /last|previous/i.test(m[1] || '')) ty -= 1;
    return make(m, `${ty - 1}-03-01`, `${ty}-03-01`, `${ty} tax year`, 'taxyear');
  }
  if ((m = text.match(/\b(?:between|from)\s+(.+?)\s+(?:and|to|until|till)\s+(.+?)(?=$|[?.!])/i))) {
    const a = extractDate(m[1], today).date;
    const b = extractDate(m[2], today).date;
    if (a && b && a <= b) return make(m, a, addDays(b, 1), `${formatDay(a)} – ${formatDay(b)}`, 'custom');
  }
  if ((m = text.match(/\b(?:in\s+|over\s+|for\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,3})\s+(day|week|month)s?\b/i))) {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    const start = unit === 'month' ? addMonths(today, -n) : addDays(tomorrow, -n * (unit === 'week' ? 7 : 1));
    return make(m, start, tomorrow, `last ${n} ${unit}${n === 1 ? '' : 's'}`, 'custom');
  }
  if ((m = text.match(/\btoday\b/i))) return make(m, today, tomorrow, 'today', 'day');
  if ((m = text.match(/\byesterday\b/i))) return make(m, addDays(today, -1), today, 'yesterday', 'day');
  if ((m = text.match(/\b(?:this|current)\s+week\b/i))) {
    return make(m, weekStart(today), addDays(weekStart(today), 7), 'this week', 'week');
  }
  if ((m = text.match(/\b(?:last|previous)\s+week\b/i))) {
    return make(m, addDays(weekStart(today), -7), weekStart(today), 'last week', 'week');
  }
  if ((m = text.match(/\b(?:this|current)\s+month\b/i))) return monthPeriod(m, year, month);
  if ((m = text.match(/\b(?:last|previous)\s+month\b/i))) {
    const [y, mo] = addMonths(`${today.slice(0, 7)}-01`, -1).split('-').map(Number);
    return monthPeriod(m, y, mo);
  }
  if ((m = text.match(/\b(?:this|current)\s+year\b/i))) return make(m, `${year}-01-01`, `${year + 1}-01-01`, String(year), 'year');
  if ((m = text.match(/\b(?:last|previous)\s+year\b/i))) return make(m, `${year - 1}-01-01`, `${year}-01-01`, String(year - 1), 'year');
  if ((m = text.match(new RegExp(`\\b(?:in\\s+|for\\s+|during\\s+)?(?:last\\s+)?(${MONTH_WORDS})\\b(?:\\s+(\\d{4})\\b)?`, 'i')))) {
    const mo = MONTH_LOOKUP[m[1].toLowerCase()];
    const y = m[2] ? Number(m[2]) : (mo <= month ? year : year - 1);
    // "may" and "mar" are also ordinary words; only trust them with a cue.
    const ambiguous = /^(may|mar|dec|jan|jun|jul|sun|sat)$/i.test(m[1]) && !m[2] && m[0].trim().toLowerCase() === m[1].toLowerCase();
    if (!ambiguous || text.trim().toLowerCase() === m[1].toLowerCase()) return monthPeriod(m, y, mo);
  }
  if ((m = text.match(/\b(?:in\s+|for\s+)?(20\d{2})\b/))) {
    const y = Number(m[1]);
    return make(m, `${y}-01-01`, `${y + 1}-01-01`, String(y), 'year');
  }
  if ((m = text.match(/\b(?:all\s+time|ever|in\s+total|overall)\b/i))) {
    return make(m, '2000-01-01', tomorrow, 'all time', 'all');
  }
  return null;
}
