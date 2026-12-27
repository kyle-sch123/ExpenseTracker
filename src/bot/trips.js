// The travel logbook: "trip 45km from office to Sandton for client meeting", and the overview of all trips.

import { extractDate, extractPeriod, formatDay, relativeDay, taxYearOf } from '../utils/dates.js';
import { formatMoney } from '../utils/money.js';
import { cut } from '../utils/text.js';
import { addTrip, currentTaxYear, lastTripTo, logbook, recordOdometer } from '../services/trips.js';
import { clean } from './messages.js';

// Going to the place you work at is private for SARS, whatever it feels like.
const AND_BACK = '(?:\\s+(?:and\\s+back(?:\\s+(?:again|home))?|return|both\\s+ways))?';
const WORKPLACE = new RegExp(`^(?:(?:my|the)\\s+)?(?:work|office|job)${AND_BACK}$`, 'i');
const HOME = new RegExp(`^(?:(?:my|the|our)\\s+)?(?:home|house|flat)${AND_BACK}$`, 'i');
const FOR_WORK = /\b(?:work|office|clients?|customers?|meetings?)\b/i;

// "Office to Sandton" without "from": two places, and not "had to fetch stock" or "meeting to discuss the budget".
const REASON = '(?:\\s+(?:for|because|re|about)\\s+(.+)|\\s*[:,-]\\s*(.+))?$';
const FROM_TO = new RegExp(`^(?:from\\s+(.+?)\\s+)?to\\s+(.+?)${REASON}`, 'i');
const TWO_PLACES = new RegExp('^(?!(?:going|went|had|have|has|need(?:ed|s)?|want(?:ed|s)?|got|getting|back|off|on|out|trying|driving|running|meetings?|visits?|deliver(?:y|ies|ing))\\b)(\\p{L}[\\p{L}\\d\'’. -]{1,40}?)\\s+to\\s+'
  + `(?!(?:fetch|pick|drop|get|buy|see|visit|meet|deliver|collect|discuss|do|take|bring|help|attend|look|check|sign|show|talk)\\b)(.+?)${REASON}`, 'iu');

/** Whether the words of a trip say that it was for work. Null when they do not say. */
function tripPurpose({ origin, destination, reason }, words) {
  const ends = [origin, destination].filter(Boolean);
  const isCommute = !reason && ends.some(place => WORKPLACE.test(place)) && ends.every(place => WORKPLACE.test(place) || HOME.test(place));
  if (isCommute) return { isBusiness: false, isCommute };
  return { isBusiness: FOR_WORK.test(words) ? true : null };
}

const withoutTrip = words => words.replace(/^work\s+(?=trip|drive)/i, '').replace(/\b(?:private|personal|business|trip|drive|drove|travell?ed)\b/gi, ' ').replace(/\s{2,}/g, ' ').trim();
// "45km client meeting", and not "45km from home", "45km and back"
const JUST_WORDS = /^(?!(?:for|because|re|about|from|to|via|and|with|return|round|both|one|there|business|private|personal|trip|drive)\b)\p{L}/iu;

// "Drove to Paarl, 104km there and back"
const THERE_AND_BACK = /[\s,]*(\b\d+(?:[.,]\d+)?\s*(?:km|kms|kilomet(?:er|re)s?))[\s,]+(?:there[\s,]+)?and\s+back(?:\s+(?:again|home))?(?![\p{L}])/iu;

/**
 * "45km from office to Sandton for client meeting yesterday"
 * @returns {Object|null} `isBusiness` is null when nothing says what the trip was for
 */
function parseTrip(input, today, { bare = false } = {}) {
  const { date, rest: words } = extractDate(input, today);
  const isReturn = THERE_AND_BACK.test(words);
  const rest = words.replace(THERE_AND_BACK, ' $1');
  const km = rest.match(/(\d+(?:[.,]\d+)?)\s*(?:km|kms|kilomet(?:er|re)s?|k's)\b/i);
  if (!km) return null;
  const [front, behind] = [rest.slice(0, km.index), rest.slice(km.index + km[0].length).trim()];
  // "Office to Sandton 45km client meeting": behind the distance stands the reason.
  const isReason = JUST_WORDS.test(behind) && [FROM_TO, TWO_PLACES].some(pattern => pattern.test(withoutTrip(front)));
  let text = clean(`${front} ${isReason ? 'for ' : ''}${behind}`).replace(/\s{2,}/g, ' ');
  // "5km run entry 150" and "10 km taxi 30" are expenses that mention a distance.
  if (bare && /\d/.test(text)) return null;
  // "Work trip" says what it was for; "to work" and "for work" say where to and why, so those words stay.
  const said = text.match(/\b(?:(private|personal)|business)\b|^work\s+(?:trip|drive)\b/i);
  text = withoutTrip(text);
  const trip = { km: Number(km[1].replace(',', '.')), date: date || today };
  const route = text.match(FROM_TO) || text.match(TWO_PLACES);
  if (route) {
    trip.origin = clean(route[1]) || null;
    trip.destination = `${clean(route[2])}${isReturn ? ' and back' : ''}`;
    trip.reason = clean(route[3] || route[4]) || null;
  } else {
    trip.reason = clean(text.replace(/^(?:for|:|-)\s*/i, '')) || null;
  }
  return { ...trip, ...(said ? { isBusiness: !said[1] } : tripPurpose(trip, text)) };
}

export const RATE_NOTE = 'I do not know the SARS rate for this tax year yet, so this uses the last one.';
const TRIP_LEAD = /^(?:(?:private|personal|business|work)\s+)?(?:trip|drove|drive|travell?ed)\s*:?\s+/i;

// "Uber to Sandton 20km" and "walk to work 5km" are no kilometres for the logbook.
const NOT_BY_CAR = /^(?:uber|bolt|taxi|cab|bus|train|gautrain|shuttle|lift|flights?|fl[ey]w?|flying|cycl|bik|walk|r[au]n|jog|hik|rid|rode|sw[iau]m|race)/i;
/** "From home to client 45km", "office to Sandton 45km": a trip of its own, and not another shop for the expense before it. */
export const isRoute = text => /^from\s[^\d]{3,80}\d+(?:[.,]\d+)?\s*km\b/i.test(text)
  || (/^\p{L}[^\d]{3,80}\d+(?:[.,]\d+)?\s*km\b/iu.test(text) && !NOT_BY_CAR.test(text) && TWO_PLACES.test(text.split(/\d/)[0].trim()));

/** Nothing says what the trip was for, and a guess puts private driving into a tax claim: ask, and save nothing. */
function askTripPurpose(ctx, parsed, text) {
  const words = cut(clean(text).replace(TRIP_LEAD, ''), 200);
  const where = parsed.destination ? ` to ${parsed.destination}` : parsed.reason ? ` (${parsed.reason})` : '';
  return ctx.refuse(`🚗 *${parsed.km} km*${where}: was that for business, or private?\n_Only business trips count for tax. Driving between home and work is private._`, [
    { id: `cmd:business trip ${words}`, title: '💼 Business' }, { id: `cmd:private trip ${words}`, title: '🏠 Private' },
  ]);
}

/** "Business" or "private", typed as the answer to that question. False when it is not one. */
export async function answerTripPurpose(ctx, asked, text) {
  const answer = clean(text).match(/^(?:(?:it|that) was\s+|it's\s+|for\s+)?(?:(business|work)|private|personal)$/i);
  const isTrip = answer && asked && [TRIP_LEAD, /^\d+(?:[.,]\d+)?\s*km\b/i].some(pattern => pattern.test(asked));
  if (!isTrip || parseTrip(asked, ctx.today)?.isBusiness !== null) return false;
  ctx.said = `${answer[1] ? 'business' : 'private'} trip ${clean(asked).replace(TRIP_LEAD, '')}`;
  return (await trip(ctx, ctx.said)) !== false;
}

async function trip(ctx, text, options) {
  const parsed = parseTrip(text, ctx.today, options);
  if (!parsed) return false;
  // The same place as before is for the same thing, so a daily trip is asked about once.
  const place = parsed.destination || parsed.reason;
  const before = parsed.isBusiness === null && place ? await lastTripTo(ctx.user, place) : null;
  if (parsed.isBusiness === null && !before) return askTripPurpose(ctx, parsed, text);
  const saved = await addTrip(ctx.user, { ...parsed, isBusiness: before ? before.isBusiness : parsed.isBusiness });
  await ctx.done('trip', { id: saved.id });
  const year = await logbook(ctx.user, currentTaxYear(ctx.user));
  const missing = saved.isBusiness && [!saved.origin && 'where from', !saved.destination && 'where to', !saved.reason && 'the reason'].filter(Boolean);
  const other = saved.isBusiness ? 'private' : 'business';
  return ctx.reply([
    `🚗 *${saved.km} km* ${saved.isBusiness ? 'for business' : 'private'} (${relativeDay(saved.date, ctx.today)})`,
    [saved.origin, saved.destination].filter(Boolean).join(' → '),
    saved.reason,
    saved.isBusiness && `Worth ${formatMoney(saved.km * saved.ratePerKm)} at R ${saved.ratePerKm.toFixed(2)} per km. This tax year: ${year.businessKm} km, ${formatMoney(year.claimValue)}.${year.isRateMissing ? ` ${RATE_NOTE}` : ''}`,
    missing?.length && `SARS also wants ${missing.join(' and ')}. For example: *trip 45km from office to Sandton for client meeting*`,
    parsed.isCommute && '_Driving between home and work is private for SARS, so it is not in your claim. Was it for work after all? Send *undo* and then the same with *business trip* in front._',
    before && `_${saved.isBusiness ? 'For business' : 'Private'}, like your last trip there. If this one was ${other}, send *undo* and then the same with *${other} trip* in front._`,
  ].filter(Boolean).join('\n'), [{ id: `trip:del:${saved.id}`, title: '↩️ Undo' }, { id: 'cmd:export logbook', title: '📤 Logbook' }]);
}

/** "Trips", "logbook last month". A year is a tax year here. */
async function showLogbook(ctx, when) {
  const said = clean(when)?.replace(/^(?:(?:for|in)\s+)?(?:(?:the\s+)?((?:last|previous|this)\s+)year|(20\d{2}))$/i, (_, which, year) => `${which || ''}tax year ${year || ''}`.trim());
  const period = said ? extractPeriod(said, ctx.today) : null;
  if (said && (!period || period.rest)) return false;
  const book = await logbook(ctx.user, period || currentTaxYear(ctx.user));
  if (!book.trips.length) return ctx.reply(period ? `🚗 No trips, ${period.label}.` : '🚗 No trips yet. Send for example *trip 45km from office to Sandton for client meeting*.');
  return ctx.reply([
    `🚗 *Travel logbook, ${period?.label || `${taxYearOf(ctx.today)} tax year`}*`,
    `Business: *${book.businessKm} km*, worth ${formatMoney(book.claimValue)}\nPrivate: ${book.privateKm} km${book.isRateMissing ? `\n${RATE_NOTE}` : ''}`,
    book.trips.slice(-5).reverse().map(t => `• ${formatDay(t.date, { today: ctx.today })}: ${t.km} km${t.destination ? ` to ${t.destination}` : ''}${t.reason ? ` (${t.reason})` : ''}`).join('\n'),
    !book.opening && !period && 'SARS wants your odometer reading on the first and last day of the tax year. Send *odometer 45210*.',
  ].filter(Boolean).join('\n\n'), [{ id: 'cmd:export logbook', title: '📤 Excel' }]);
}

export const TRIP_COMMANDS = [
  [/^((?:(?:private|personal|business|work)\s+)?(?:trip|drove|drive|travell?ed)\s*:?\s+.+)$/i, (ctx, m) => trip(ctx, m[1])],
  [/^(\d+(?:[.,]\d+)?\s*km\b.*)$/i, (ctx, m) => trip(ctx, m[1], { bare: true })],
  [/^from\s.+$/i, (ctx, m) => (isRoute(m[0]) ? trip(ctx, m[0]) : false)],
  // "Client visit 45km", "went to Paarl 60km and back"
  [/^((?:client|customer|site|business)\s+(?:visits?|meetings?)\b[^\d]{0,60}\d+(?:[.,]\d+)?\s*km\b[^\d]*)$/i, (ctx, m) => trip(ctx, m[1])],
  [/^(?:(?:i|we)\s+)?(?:went|had\s+to\s+go)\s+(to\s[^\d]{2,60}\d+(?:[.,]\d+)?\s*km\b[^\d]*)$/i, (ctx, m) => (NOT_BY_CAR.test(m[1].slice(3)) ? false : trip(ctx, m[1]))],
  [/^\p{L}.*\d\s*km\b.*$/iu, (ctx, m) => (isRoute(m[0]) ? trip(ctx, m[0], { bare: true }) : false)],
  [/^(?:trips|logbook|log ?book|mileage|travel logbook)(?:\s+(.+))?$/i, (ctx, m) => showLogbook(ctx, m[1])],
  [/^odo(?:meter)?\s*(?:is|reading)?\s*:?\s*([\d\s.,]+)(?:\s*km)?(?:\s+(?:on\s+)?(.+))?$/i, async (ctx, m) => {
    const date = m[2] ? extractDate(m[2], ctx.today).date : ctx.today;
    const saved = await recordOdometer(ctx.user, m[1].replace(/[\s,]/g, ''), date || ctx.today);
    return ctx.reply(`🚗 Odometer noted: *${saved.reading.toLocaleString('en-US')} km* on ${formatDay(saved.date)}.`);
  }],
];
