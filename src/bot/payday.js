// When money comes in each month: "salary 24500 comes in on the 25th", "my pension is 2100 and I get it on the 3rd". The same as a
// line that the rest of the bot reads: "salary 24500 monthly on the 25th". Every word must be one that is known here, so what came
// in already ("got my salary on the 25th") and what somebody else earns are left as they are. Pure functions.

import { nth } from '../utils/dates.js';
import { SUM } from './headings.js';

const MAX_LENGTH = 150;
const list = words => new Set(words.split(/\s+/));

const MONTHS = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)';
const NTH = `\\d{1,2}(?:st|nd|rd|th)(?!\\s+(?:of\\s+)?${MONTHS})`;
const LAST = '(?:(?:the\\s+)?last\\s+day(?:\\s+of\\s+(?:the\\s+|every\\s+|each\\s+)?month)?|month[\\s-]?end|(?:the\\s+)?end\\s+of\\s+(?:the\\s+|every\\s+|each\\s+)?month)';
const DAY = `(?:(?:the\\s+)?${NTH}|the\\s+\\d{1,2}(?![\\p{L}\\d.,]|\\s\\d{3}|\\s+(?:of\\s+)?${MONTHS})|${LAST})`;
const ON_DAY = new RegExp(`(?:^|\\s)(?:(?:on|at|by|every|each|only)\\s+)*(${DAY})(?:\\s+(?:of\\s+)?(?:the|every|each)\\s+month)?(?![\\p{L}\\d])`, 'iu');
const A_SUM = new RegExp(`(?<![\\p{L}\\d.,])${SUM}(?![\\p{L}\\d%])`, 'iu');

const AROUND = list(`my our the a an of i we it that which and so then in into to on at for is are am be i'm we're it's im will should expect expecting get gets getting
  receive earn make take bring home paid out comes come coming lands arrives goes account bank always usually normally only about around monthly month
  every each per net nett gross after before tax deductions payday day falls due rand rands now currently through`);
const SALARY = list('salary pay income');
// Money that comes in as a rule: its name says so. A bonus comes once.
const INCOME = list(`salary pay income wage wages pension grant sassa nsfas bursary stipend allowance maintenance child support papgeld disability uif
  retainer rental old age foster care srd second state`);

const PRESENT = /(?:^|\s)(?:i'm|we're|im|it's|is|are|am|gets?|getting|earn|make|take|bring|receive|comes?|coming|lands|arrives|goes|falls|will|should|expect|expecting)(?=\s|$)/i;
const EARNS = /\b(?:earn|make|(?:take|bring)\s+home|(?:gets?|getting|am|are|be|is|i'm|we're|im)\s+(?:(?:always|usually|normally|only)\s+)?paid|pay\s?day)\b/i;
const COMES_IN = /\b(?:comes?|coming|lands|goes|paid)\s+in(?:to)?\b/i;
const IS_PAY = /\b((?:my|our|monthly|net|nett|the)\s+)pay(?=\s)/gi;

/** "Payday is the 25th", "I get paid on the 25th of every month" */
export const PAYDAY = new RegExp('^(?:(?:(?:my|our|the)\\s+)?(?:pay\\s?day|salary\\s+day)\\s+(?:is|falls|comes)|(?:i|we)(?:\\s*\'m|\\s*\'re|\\s+am|\\s+are|\\s+get)\\s+(?:(?:always|usually)\\s+)?paid(?:\\s+(?:monthly|every\\s+month))?)'
  + '\\s+(?:(?:always|usually|only)\\s+)?(?:(?:on|at|by)\\s+)?(?<day>(?:the\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)|last\\s+day(?:\\s+of\\s+the\\s+month)?|month[\\s-]?end|end\\s+of\\s+(?:the\\s+)?month))(?:\\s+(?:of\\s+)?(?:the|every|each)\\s+month)?$', 'i');

/** "Must pay the couch on payday", "remind me when I get paid": the day of the salary on the list. */
export const ON_PAYDAY = /(?:^|\s+)(?:(?:on|at|by|around|after|next|my|the|(?<often>every|each)|until|till?)\s+)*(?:pay\s?day|when\s+(?:i|we)\s+(?:get|am|are)\s+paid|when\s+(?:my\s+)?(?:salary|pay|money)\s+(?:comes|is)\s+in)$/i;

/** "Salary 24500 on the 25th": that can be the one that came in, or each of them. */
export const PAY_THEN = new RegExp(`^(?:(?:my|our|the|net|nett|monthly)\\s+)*(?<name>(?:(?:${[...INCOME].join('|')})\\s+)+)(?:of\\s+)?(?<sum>${SUM})\\s+(?:paid\\s+)?on\\s+(?<day>the\\s+\\d{1,2}(?:st|nd|rd|th))$`, 'i');

const numberOf = day => { const n = /last|end/i.test(day) ? 31 : Number(day.match(/\d+/)[0]); return n >= 1 && n <= 31 ? n : null; };

/** The day, the amount and the other words. Null without a day, or with another number. */
function read(text) {
  const said = text.trim().replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(IS_PAY, '$1salary').replace(/\btake[\s-]home\b/gi, 'take home');
  const at = said.length <= MAX_LENGTH && !/[\n?]/.test(said) ? said.match(ON_DAY) : null;
  const day = at && numberOf(at[1]);
  if (!day) return null;
  const rest = said.replace(at[0], ' ');
  const sum = rest.match(A_SUM)?.[0].replace(/[.,]+$/, '') || null;
  const words = (sum ? rest.replace(sum, ' ') : rest).toLowerCase().replace(/[^\p{L}\d']+/gu, ' ').trim();
  if (/\d/.test(words)) return null;
  return { day, sum, words, names: words.split(' ').filter(word => word && !AROUND.has(word)), every: said.replace(at[0], ` every month on the ${nth(day)}`).trim() };
}

/**
 * @param {string} text - one sentence
 * @returns {string|null} what the rest of the bot reads, or null when it says something else
 */
export function payOnDay(text) {
  const said = read(text);
  if (!said || !PRESENT.test(said.words)) return null;
  const { day, sum, words, names, every } = said;
  const isIncome = names.every(name => INCOME.has(name));
  if (isIncome && (names.length ? names.every(name => SALARY.has(name)) : EARNS.test(words))) return sum ? `salary ${sum} monthly on the ${nth(day)}` : `payday is the ${nth(day)}`;
  if (isIncome && names.length) return `bill ${names.join(' ')} ${sum ? `${sum} ` : ''}monthly on the ${nth(day)}`;
  // "24500 comes in on the 25th", "I get 5000 from my dad on the 1st"
  if (!sum || /\b(?:will|should)\b/.test(words) || /'s?(?:\s|$)/.test(names.join(' '))) return null;
  if (/^(?:i|we)\s+(?:get|receive)\s/i.test(every) && (!names.length || names[0] === 'from')) return every;
  return COMES_IN.test(words) || (!names.length && /\bcom(?:es?|ing)\b/.test(words)) ? `i get ${sum}${names.length ? ` from ${names.join(' ')}` : ''} every month on the ${nth(day)}` : null;
}

/** "On the 25th", "I get it on the 25th", "paid at month end": the day, right after they said what they earn. Null when it is something else. */
export function paydayAfter(text) {
  const said = read(/^\s*(?:on\s+)?\d{1,2}\s*$/.test(text) ? `the ${text.match(/\d+/)[0]}` : text);
  return said && !said.sum && said.names.every(name => SALARY.has(name)) ? said.day : null;
}
