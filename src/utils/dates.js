// Calendar helpers.
//
// A receipt's `date` is a calendar day, stored as midnight UTC of that day. All
// maths is done on "YYYY-MM-DD" strings so the server's own time zone (UTC on
// Render) never shifts an expense into the wrong day or month.

const DEFAULT_TZ = 'Africa/Johannesburg';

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
const WHOLE_WEEKDAYS = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday|sondag|maandag|dinsdag|woensdag|donderdag|vrydag|saterdag';
const AFRIKAANS_DAYS = { son: 'sun', maa: 'mon', din: 'tue', woe: 'wed', don: 'thu', vry: 'fri' };

const pad = n => String(n).padStart(2, '0');

/** "december", "dec": from 1 to 12, or undefined */
export const monthNumber = word => MONTH_LOOKUP[word.toLowerCase()];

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

function rangeOf(startYmd, endYmdExclusive) {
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

/** 1 → "1st", 22 → "22nd", 13 → "13th" */
export const nth = day => `${day}${(day % 100 < 11 || day % 100 > 13) && ['st', 'nd', 'rd'][day % 10 - 1] || 'th'}`;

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
  // "29 feb" in a year without one is the last day of February.
  const inYear = y => makeYmd(y, month, day) || (Number(month) === 2 && Number(day) === 29 ? makeYmd(y, 2, 28) : null);
  const candidate = inYear(year);
  if (!candidate) return null;
  if (future) return candidate >= today ? candidate : inYear(year + 1);
  return candidate <= today ? candidate : inYear(year - 1);
}

function fullYear(y) {
  const n = Number(y);
  return n < 100 ? 2000 + n : n;
}

function weekdayIndex(word) {
  const start = word.slice(0, 3).toLowerCase();
  return WEEKDAYS.findIndex(w => w.startsWith(AFRIKAANS_DAYS[start] || start));
}

const COUNT_OF = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const COUNT = `(?:\\d{1,3}|${Object.keys(COUNT_OF).join('|')})`;
/** "Three" and "3" as 3. */
export const wordNumber = word => COUNT_OF[word.toLowerCase()] ?? Number(word);

const LEAD = '(?:\\b(?:on|from|dated|by|since)\\s+)?(?:the\\s+)?';
// "10 january 2027", while the 2500 in "rent 10 january 2500" is what it cost.
const YEAR = '(?:,?\\s+(20[1-3]\\d)\\b(?![.,]\\d))?';
const PART_OF_DAY = '(?:\\s+(?:night|morning|afternoon|evening))?';
// "1/4 chicken" is a quarter, not the first of April.
const FRACTION = /^(?:1\/2|1\/3|2\/3|1\/4|3\/4)$/;

const lastDayOf = (year, month) => makeYmd(year, month, daysInMonth(year, month));
const END_OF = '(?:\\b(?:by|at|on|before|until|till|teen|voor)\\s+)?(?:the\\s+|die\\s+)?\\b(?:end|einde?)';

// What only makes sense for something still to come: "in 3 days", "next month", "by the end of feb".
const FUTURE_RULES = [
  [new RegExp(`${END_OF}\\s+(?:of\\s+|van\\s+)?(${MONTH_WORDS})\\b\\.?${YEAR}`, 'i'), (m, today) => {
    const month = MONTH_LOOKUP[m[1].toLowerCase()];
    if (m[2]) return lastDayOf(Number(m[2]), month);
    const year = Number(today.slice(0, 4));
    return lastDayOf(year, month) >= today ? lastDayOf(year, month) : lastDayOf(year + 1, month);
  }],
  [new RegExp(`${END_OF}\\s+(?:of\\s+|van\\s+)(?:next\\s+month|volgende\\s+maand)\\b`, 'i'), (_m, today) => addMonths(today, 1, 31)],
  [new RegExp(`${END_OF}\\s+(?:of\\s+|van\\s+)(?:the\\s+|this\\s+|die\\s+|hierdie\\s+)?(?:month|maand)\\b|(?:\\b(?:by|at|on|before|until|till)\\s+)?\\b(?:month[- ]?end|maandeinde)\\b`, 'i'), (_m, today) => addMonths(today, 0, 31)],
  [/\b(?:the\s+)?day after tomorrow\b|\boorm[oô]re\b/i, (_m, today) => addDays(today, 2)],
  [new RegExp(`\\b(?:with)?in\\s+(${COUNT})\\s+(day|week|month)s?(?:'?\\s+time)?\\b`, 'i'), (m, today) => {
    const n = wordNumber(m[1]);
    if (/^m/i.test(m[2])) return addMonths(today, n);
    return addDays(today, n * (/^w/i.test(m[2]) ? 7 : 1));
  }],
  [/\bnext\s+week\b(?!\s*(?:sun|mon|tue|wed|thu|fri|sat))/i, (_m, today) => addDays(today, 7)],
  [/\bnext\s+month\b/i, (_m, today) => addMonths(today, 1)],
  [/\b(?:(?:on|over)\s+)?(?:this|the)\s+(?:coming\s+)?weekend\b/i, (_m, today) => nearestWeekday('saturday', addDays(today, -1), true)],
  [new RegExp(`\\b(?:on\\s+)?(?:this\\s+|the\\s+)?coming\\s+(${WEEKDAY_WORDS}|${WHOLE_WEEKDAYS})\\b${PART_OF_DAY}`, 'i'), (m, today) => nearestWeekday(m[1], today, true)],
];

/** The friday after the fourth thursday of november. */
const blackFriday = year => addDays(`${year}-11-22`, (4 - fromYmd(`${year}-11-22`).getUTCDay() + 7) % 7 + 1);
// Days that people call by their name: [name, month, day], or [name, how to find it].
const HOLIDAYS = [
  [/^black\s+friday$/, blackFriday], [/^cyber\s+monday$/, year => addDays(blackFriday(year), 3)],
  [/^(?:(?:christmas|xmas)\s+eve|kersaand)$/, 12, 24], [/^(?:(?:christmas|xmas|kersfees)(?:\s+day)?|kersdag)$/, 12, 25], [/^boxing\s+day$/, 12, 26],
  [/^(?:new\s+year'?s?\s+eve|old\s+year'?s\s+eve)$/, 12, 31], [/^new\s+year'?s?(?:\s+day)?$/, 1, 1],
];
const HOLIDAY_WORDS = "black\\s+friday|cyber\\s+monday|kersaand|kersdag|(?:christmas|xmas|kersfees)(?:\\s+(?:eve|day))?|boxing\\s+day|(?:new|old)\\s+year'?s?(?:\\s+(?:eve|day))?";
// "Christmas gifts 900" is a name. Only "on christmas", or the day at the very end, says when.
const HOLIDAY = new RegExp(`\\bon\\s+(${HOLIDAY_WORDS})\\b|\\b(${HOLIDAY_WORDS})\\s*$`, 'i');
const HOLIDAY_IS_RECENT_DAYS = 60;

/** The last one that has been, or the first that is still to come. `inYear` says when it is. */
function around(inYear, today, future) {
  const year = Number(today.slice(0, 4));
  const days = [year - 1, year, year + 1].map(inYear);
  return future ? days.find(day => day >= today) : days.findLast(day => day <= today);
}

/** The last christmas when that was a few weeks ago, or the next one for what is still to come. */
function holiday(name, today, future) {
  const known = HOLIDAYS.find(([words]) => words.test(name.toLowerCase().replace(/\s+/g, ' ')));
  if (!known) return null;
  const [, month, day] = known;
  const date = typeof month === 'function' ? around(month, today, future) : resolvePastYear(month, day, today, future);
  return future || diffDays(today, date) <= HOLIDAY_IS_RECENT_DAYS ? date : null;
}

// "Black Friday tv 4999" and "good friday lunch 450" say what it was for, and not when.
const NO_NAME = '(?<!\\b(?:black|cyber|good|easter|ash|palm|super|giving)\\s)';
// [pattern, (match, today, future) => "YYYY-MM-DD" or null]. The first that gives a date wins.
const DATE_RULES = [
  [new RegExp(`${LEAD}\\b(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})\\b`, 'i'),
    m => makeYmd(m[1], m[2], m[3])],
  // Day first, as written in South Africa.
  [new RegExp(`${LEAD}\\b(\\d{1,2})[/-](\\d{1,2})[/-](\\d{4}|\\d{2})\\b`, 'i'),
    m => makeYmd(fullYear(m[3]), m[2], m[1])],
  [/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/, m => makeYmd(m[3], m[2], m[1])],
  [new RegExp(`${LEAD}\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_WORDS})\\b\\.?${YEAR}`, 'i'),
    (m, today, future) => (m[3] ? makeYmd(m[3], MONTH_LOOKUP[m[2].toLowerCase()], m[1])
      : resolvePastYear(MONTH_LOOKUP[m[2].toLowerCase()], m[1], today, future))],
  [new RegExp(`${LEAD}\\b(${MONTH_WORDS})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*[.,]\\d)${YEAR}`, 'i'),
    (m, today, future) => (m[3] ? makeYmd(m[3], MONTH_LOOKUP[m[1].toLowerCase()], m[2])
      : resolvePastYear(MONTH_LOOKUP[m[1].toLowerCase()], m[2], today, future))],
  [new RegExp(`${LEAD}\\b(\\d{1,2})/(\\d{1,2})\\b(?![/\\d])`, 'i'),
    (m, today, future) => (FRACTION.test(`${m[1]}/${m[2]}`) && /^\s*\p{L}/u.test(m.input.slice(m.index + m[0].length))
      ? null : resolvePastYear(m[2], m[1], today, future))],
  // Without "on" only at the very end: "lunch 85 5-11", and not "shift 9-5 300".
  [/\bon\s+(\d{1,2})-(\d{1,2})\b(?![-/\d])|(?<=\s)(\d{1,2})-(\d{1,2})\s*$/i, (m, today, future) => resolvePastYear(m[2] || m[4], m[1] || m[3], today, future)],
  [/\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/i, (m, today, future) => nearestMonthDay(Number(m[1]), today, future)],
  [/\b(?:the\s+)?day before yesterday\b|\beergister(?:aand)?\b/i, (_m, today) => addDays(today, -2)],
  [new RegExp(`\\b(${COUNT})\\s+(day|week|month)s?\\s+ago\\b`, 'i'), (m, today) => {
    const [n, unit] = [wordNumber(m[1]), m[2].toLowerCase()];
    return unit === 'month' ? addMonths(today, -n) : addDays(today, -n * (unit === 'week' ? 7 : 1));
  }],
  [/\b(?:yesterdays?|yday|yest|gister(?:aand)?|izolo|last nights?)\b/i, (_m, today) => addDays(today, -1)],
  [/\b(?:(?:later\s+)?today|tonight|just now|this (?:morning|afternoon|evening)|vandag|vanoggend|vanaand|namhlanje)\b/i, (_m, today) => today],
  [new RegExp(`\\b(?:tomorrow|m\u00f4re|ngomso|kusasa)\\b${PART_OF_DAY}`, 'i'), (_m, today) => addDays(today, 1)],
  // "Last week tuesday" is the tuesday of the week before this one, however long ago that is.
  [new RegExp(`\\blast\\s+week(?:'?s)?\\s+(?:on\\s+)?(${WEEKDAY_WORDS})\\b|\\b(${WEEKDAY_WORDS})\\s+(?:of\\s+)?last\\s+week\\b`, 'i'),
    (m, today) => addDays(weekStart(today), -7 + (weekdayIndex(m[1] || m[2]) + 6) % 7)],
  [/\blast week\b/i, (_m, today) => addDays(today, -7)],
  [/\blast month\b/i, (_m, today) => addMonths(today, -1)],
  [HOLIDAY, (m, today, future) => holiday(m[1] || m[2], today, future)],
  // From thursday on "this weekend" is the one that is coming.
  [/\b(?:(?:on|over)\s+)?(?:the\s+(?=past))?(last|this|the|past)\s+weekend\b/i, (m, today) => {
    const day = (fromYmd(today).getUTCDay() + 1) % 7; // since saturday
    if (/last/i.test(m[1])) return addDays(today, -day - (day < 2 ? 7 : 0));
    return day < 2 ? today : day < 5 ? addDays(today, -day) : null;
  }],
  [new RegExp(`\\b(?:(?:on|last|this(?:\\s+past)?|next)\\s+)(${WEEKDAY_WORDS})\\b${PART_OF_DAY}`, 'i'), (m, today, future) => nearestWeekday(m[1], today, future)],
  [new RegExp(`${NO_NAME}\\b(?:op\\s+)?(${WHOLE_WEEKDAYS})\\b${PART_OF_DAY}`, 'i'), (m, today, future) => nearestWeekday(m[1], today, future, !/^op\b/i.test(m[0]))],
  // Short names and a bare "12th" only at the very end: "taxi 20 mon", "lunch 120 12th".
  [new RegExp(`${NO_NAME}\\b(mon|tues?|wed|thur?s?|fri|sat|sun)\\s*$`, 'i'), (m, today, future) => nearestWeekday(m[1], today, future, true)],
  [/\b(\d{1,2})(?:st|nd|rd|th)\s*$/i, (m, today, future) => nearestMonthDay(Number(m[1]), today, future)],
];

// "Sat 20 Dec", "Friday, the 18th" and "20/12 (sat)": the name of the day goes with its date.
const DAY_IN_FRONT = new RegExp(`(?<=^|[\\s,(])(?:(?:on|op)\\s+)?(?:${WEEKDAY_WORDS}|${WHOLE_WEEKDAYS})\\.?,?\\s+$`, 'i');
const DAY_BEHIND = new RegExp(`^,?\\s*(?:\\((?:${WEEKDAY_WORDS}|${WHOLE_WEEKDAYS})\\)|(?:${WHOLE_WEEKDAYS})(?=$|[\\s,]))`, 'i');

/**
 * Like extractDate(), and also says where the date stood: `index` and the words
 * themselves in `found`.
 */
export function findDate(text, today, { future = false } = {}) {
  for (const [regex, build] of future ? [...FUTURE_RULES, ...DATE_RULES] : DATE_RULES) {
    const m = text.match(regex);
    if (!m) continue;
    const date = build(m, today, future);
    if (!date) continue;
    let [index, end] = [m.index, m.index + m[0].length];
    if (/\d/.test(m[0]) && !/\b(?:ago|in)\b/i.test(m[0])) {
      index = text.slice(0, index).match(DAY_IN_FRONT)?.index ?? index;
      end += text.slice(end).match(DAY_BEHIND)?.[0].length || 0;
    }
    const after = text.slice(end).replace(/^['’]s\b/i, ''); // "yesterday's lunch"
    const rest = `${text.slice(0, index)} ${after}`.replace(/\s{2,}/g, ' ').trim();
    return { date, rest, index, found: text.slice(index, end) };
  }
  return { date: null, rest: text, index: -1, found: '' };
}

/**
 * Find a date in free text. Returns { date, rest } where `rest` is the text with
 * the date words removed, or { date: null, rest: text }.
 *
 * By default ambiguous dates resolve to the past (expenses). With
 * `future: true` they resolve to the next occurrence (deadlines, bills).
 */
export function extractDate(text, today, options) {
  const { date, rest } = findDate(text, today, options);
  return { date, rest };
}

/** How long something lasts: "2 years", "six-month", "90 days". */
export const SPAN_OF_TIME = `\\b(${COUNT})\\s*-?\\s*(day|week|month|year)s?\\b`;

/** "2 years", "six months", "until 3 march 2028", "90 days" → "YYYY-MM-DD" */
export function readDeadline(text, today, from = today) {
  const span = text.match(new RegExp(SPAN_OF_TIME, 'i'));
  if (!span) return extractDate(text, today, { future: true }).date;
  const [n, unit] = [wordNumber(span[1]), span[2].toLowerCase()];
  if (unit === 'day') return addDays(from, n);
  if (unit === 'week') return addDays(from, n * 7);
  return addMonths(from, unit === 'year' ? n * 12 : n);
}

const SOON_DAYS = 45;
const LONG_AGO_DAYS = 300;

/**
 * A day that is still to come: "tomorrow", "next friday", "in 3 days", "10 january 2027",
 * and in december also "5 jan". Null for a day that may well have passed.
 * @returns {null|{ date: string, index: number, found: string }}
 */
export function findAhead(text, today) {
  const ahead = findDate(text, today, { future: true });
  if (!ahead.date || ahead.date <= today) return null;
  if (/\b(?:next|coming)\b/i.test(ahead.found)) return ahead;
  const behind = findDate(text, today).date;
  if (!behind || behind > today) return ahead;
  return diffDays(today, behind) > LONG_AGO_DAYS && diffDays(ahead.date, today) <= SOON_DAYS ? ahead : null;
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

/** @param {boolean} [orToday] - on a wednesday "wed" is today, while "last wednesday" is a week ago */
function nearestWeekday(word, today, future, orToday = false) {
  const target = weekdayIndex(word);
  const current = fromYmd(today).getUTCDay();
  if (future) return addDays(today, ((target - current + 7) % 7) || 7);
  return addDays(today, -(((current - target + 7) % 7) || (orToday ? 0 : 7)));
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
    const b = extractDate(m[2], today).date;
    // "from 1 to 15 december": the first day borrows the month of the second.
    const a = extractDate(m[1], today).date
      || (b && /^\d{1,2}(?:st|nd|rd|th)?$/.test(m[1]) ? makeYmd(b.slice(0, 4), b.slice(5, 7), parseInt(m[1], 10)) : null);
    if (a && b && a <= b) return make(m, a, addDays(b, 1), `${formatDay(a)} – ${formatDay(b)}`, 'custom');
  }
  if ((m = text.match(/\b(?:in\s+|over\s+|for\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,3})\s+(day|week|month)s?\b/i))) {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    const start = unit === 'month' ? addMonths(tomorrow, -n) : addDays(tomorrow, -n * (unit === 'week' ? 7 : 1));
    return make(m, start, tomorrow, `last ${n} ${unit}${n === 1 ? '' : 's'}`, 'custom');
  }
  if ((m = text.match(/\bsince\s+(.+?)(?=$|[?.!])/i))) {
    const from = extractDate(m[1], today);
    if (from.date && from.date <= today && !from.rest.trim()) return make(m, from.date, tomorrow, `since ${formatDay(from.date, { today })}`, 'custom');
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
  // Both days of the weekend that is running or was last. Asked on a Monday, "last weekend" is the one that just ended.
  if ((m = text.match(/\b(?:(?:on|over|during)\s+)?(last|past|this|the)\s+weekend\b/i))) {
    const sinceSaturday = (fromYmd(today).getUTCDay() + 1) % 7;
    const saturday = addDays(today, -sinceSaturday - (/last|past/i.test(m[1]) && sinceSaturday < 2 ? 7 : 0));
    return make(m, saturday, addDays(saturday, 2), `${formatDay(saturday, { today })} – ${formatDay(addDays(saturday, 1), { today })}`, 'custom');
  }
  // One day: "on 3 dec", "on monday", "5/11".
  const day = findDate(text, today);
  if (day.date && day.date <= today) {
    return make({ index: day.index, 0: day.found }, day.date, addDays(day.date, 1), formatDay(day.date, { today }), 'day');
  }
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
