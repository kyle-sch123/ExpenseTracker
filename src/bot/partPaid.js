// "School trip 1500, paid 750 so far", "shoes 899 on lay-by, deposit 300": the price of a thing, and what was paid of it until now.
// Read as two purchases that counts too much. What was paid is spent, and the rest still has to be paid. Pure functions.

import { round2 } from '../utils/money.js';
import { isWhen } from './bills.js';
import { markOf, valueOf } from './plainNumbers.js';

// "3000, 500 deposit": a comma with a space behind it ends an amount.
const SUM = '((?:(?:(?<!\\p{L})(?:r|zar)|us\\$|[$€£])\\s?)?(?:\\d{1,3}(?:\\s\\d{3}(?!\\d))+|\\d+(?:[.,]\\d+)*)k?(?![\\p{L}\\d%]))';
const rule = source => new RegExp(`^(?:${source})$`, 'iu');
const LAY_BY = '(?:(?:on|as|for)\\s+)?(?:an?\\s+)?lay[\\s-]?(?:a?way|bye?|buy)';
const ONLY_LAY_BY = rule(LAY_BY);
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const HOW = '(?:(?:by|with|in|on)\\s+(?:my\\s+)?)?(?:cash|card|eft)';
// What can stand behind what was paid without changing it. How and when goes with the expense.
const SO_FAR = `(?:so\\s+far|already|(?:for|until)\\s+now|now|off(?:\\s+(?:it|that|this))?|up\\s?front|down|in\\s+advance|first|(?:as\\s+)?(?:(?:an?|the)\\s+)?deposit|(?:which\\s+is\\s+|as\\s+)?half|(?:of|on|towards?)\\s+(?:it|that|this)|to\\s+(?:hold|secure|reserve|book)(?:\\s+it)?|${LAY_BY})`;
const WHEN = `(?:(?:on\\s+|last\\s+)?${WEEKDAY}|today|tonight|yesterday|this\\s+morning)`;
const WITH_IT = `((?:\\s+(?:${SO_FAR}|${HOW}|${WHEN}))*)`;
const KEPT = new RegExp(`(?:^|\\s)(${HOW}|${WHEN})(?=\\s|$)`, 'giu');

// Said of what is paid
const PAID = [
  rule(`(?:paid|payed|gave|put|settled)\\s+(?:(?:him|her|them|down|in|an?|the)\\s+)*(?:deposit\\s+(?:of\\s+)?)?${SUM}${WITH_IT}`),
  rule(`(?:(?:an?|the|with|my)\\s+)*deposit\\s+(?:(?:of|was|is|paid)\\s+)*${SUM}((?:\\s+(?:paid|${SO_FAR}|${HOW}|${WHEN}))*)`),
  rule(`${SUM}((?:\\s+(?:is|was|paid|${SO_FAR}|${HOW}|${WHEN}))+)`),
];
const NOT_ALL = /\b(?:so\s+far|deposit|down|first|up\s?front|in\s+advance|for\s+now)\b/i;
const IS_PAID = /\b(?:paid|deposit|down|up\s?front|so\s+far|in\s+advance|already)\b/i;
const HALF = rule(`(paid\\s+|payed\\s+|gave\\s+|put\\s+down\\s+)?(?:(?:him|her|them)\\s+)?(?:the\\s+)?(?:first\\s+)?half${WITH_IT}`);

// Said of what is not. Without a day behind it, that is asked.
const NO_DAY = '(?:later|soon|(?:when|once|after)\\s+\\D{2,40}|on\\s+(?:delivery|collection|completion|arrival)|over\\s+time)';
const STILL = `(?:(?:is|are|will\\s+be|to\\s+be|must\\s+be|be|still|only|due|paid|payable|outstanding|owing|owed|left\\s+to\\s+pay|to\\s+(?:pay|go|come)|(?:i|we)(?:\\s+(?:will|must|can|still))*\\s+pay|${NO_DAY})(?=\\s|$)\\s*)*`;
const IN_PARTS = rule('(?:(?:the|with)\\s+)*(?:rest|balance|remainder|remaining)\\s+(?:(?:is|to\\s+be|will\\s+be)\\s+)?(?:(?:paid|payable)\\s+)?(?:over|in)\\s+(\\d{1,2}\\s+(?:monthly\\s+|weekly\\s+)?(?:months?|weeks?|payments?|instal+ments?))');
const WILL = "(?:(?:(?:will|must|(?:have|need|going)\\s+to|gonna|still|then|(?:i|we)\\s*['’]?ll)\\s+)*pay(?:ing)?\\s+)?";
const REST = [
  rule(`${WILL}(?:(?:the|with|other|full|second)\\s+)*(?<word>rest|balance|half|remainder|remaining(?:\\s+amount)?|outstanding(?:\\s+amount)?)(?:\\s+of\\s+(?:it|that))?(?:\\s*(?:is|of|=|:))*(?:\\s*(?<sum>${SUM}))?(?:\\s+${STILL}(?<when>.*))?`),
  rule(`(?<sum>${SUM})\\s+(?:(?:is|are|still)\\s+)*(?:outstanding|due|owing|to\\s+(?:go|pay)|left\\s+to\\s+pay|(?:is\\s+)?(?:the\\s+)?(?:rest|balance))(?:\\s+${STILL}(?<when>.*))?`),
  rule(`(?:still\\s+)?(?:owe|owing|(?:need|have|going)\\s+to\\s+pay|(?:must|will)(?:\\s+still)?\\s+pay|paying|to\\s+pay)\\s+(?:(?:him|her|them|it|the|another)\\s+)*(?<sum>${SUM})(?:\\s+(?:more|still))*(?:\\s+${STILL}(?<when>.*))?`),
  rule(`(?<sum>${SUM})\\s+(?<when>(?:on|by|at|in|next|end|before)\\s.+)`),
];

const FIRST_WORDS = /^(?:(?:i|we|have|had|has|only|just|already|also|so|and|but|then|now|of\s+which)\s+)+/i;
// Where a part ends: a comma, "and", or in front of "the rest", "still owe" and the second "half".
const BREAK = /\s*[,;()]\s*|\s+[-–]\s+|(?<=[\p{L}\d)])\.\s+|\s+(?:and|but|then)\s+|(?<!\b(?:the|with|other|pay|paying|owe))\s+(?=(?:(?:the|with|other)\s+)*(?:rest|balance|other\s+half|remainder|remaining|outstanding)\b)|\s+(?=(?:i\s+|we\s+)?still\s+(?:owe|have|need|must)\b)|(?<=\b(?:now|today|down|up\s?front|already|first))\s+(?=(?:the\s+)?(?:other\s+)?half\b)/iu;

const ME = '(?:(?:i|we|have|just|also|only|already)\\s+)*';
const A = '(?:(?:the|an?|my|our|some|new)\\s+)*';
const THING = `${A}(\\p{L}[^\\d,;()]{1,50}?)`;
const TAIL = '((?:\\s*[,;.(-]|\\s+(?:and|but|the|with|rest|balance|other|i|we|still)\\b).*)?';
/** The ways it begins: what it is, its price, and what was paid when that is said there. */
const HEADS = [
  // "Paid 750 of the 1500 for the school trip"
  [rule(`${ME}(?:paid|gave|put)\\s+${SUM}\\s+(?:so\\s+far\\s+)?(?:out\\s+)?of\\s+${A}${SUM}\\s+(?:(?:for|on|of|to|towards?)\\s+)?${THING}${TAIL}`), m => ({ paid: m[1], price: m[2], what: m[3], tail: m[4] })],
  // "Paid half of the school trip 750": 750 is what they paid
  [rule(`${ME}(?:paid|gave)\\s+(?:the\\s+first\\s+)?half\\s+(?:of|for|on)\\s+${THING}[\\s:]+${SUM}${TAIL}`), m => ({ paid: m[2], price: `${markOf(m[2])}${2 * valueOf(m[2])}`, what: m[1], tail: m[3] })],
  // "Paid 500 deposit for the venue, total is 3000", "paid a deposit of 1000 on a tv of 5000"
  [rule(`${ME}(?:paid|gave|put(?:\\s+down)?)\\s+(?:(?:an?|the)\\s+)?(?:${SUM}\\s+(?:as\\s+)?(?:(?:an?|the)\\s+)?(?:deposit|down)|deposit\\s+(?:of\\s+)?${SUM})\\s+(?:for|on|of|towards?)\\s+${THING}[\\s,.]+(?:(?:the|which|that|it|and|but)\\s+)*(?:(?:(?:full|whole)\\s+)?(?:total|price|cost)|costs?|worth|of|at)\\s+(?:(?:is|was|of|=|:)\\s*)*${SUM}${TAIL}`),
    m => ({ paid: m[1] || m[2], price: m[4], what: m[3], tail: m[5] })],
  // "Paid 5000 deposit for the car, will pay the rest 20000 on friday"
  [rule(`${ME}(?:paid|gave|put(?:\\s+down)?)\\s+(?:(?:an?|the)\\s+)?(?:${SUM}\\s+(?:as\\s+)?(?:(?:an?|the)\\s+)?deposit|deposit\\s+(?:of\\s+)?${SUM})\\s+(?:for|on|of|towards?)\\s+${THING}${TAIL}`), m => ({ paid: m[1] || m[2], what: m[3], tail: m[4] })],
  [rule(`${ME}(?:paid|gave|put(?:\\s+down)?)\\s+(?:(?:an?|the)\\s+)?deposit\\s+(?:for|on|of|towards?)\\s+${THING}[\\s:]+${SUM}${TAIL}`), m => ({ paid: m[2], what: m[1], tail: m[3] })],
  // "School trip 1500, …"
  [rule(`${ME}(?:(?:bought|got|ordered|booked|reserved)\\s+)?${THING}(?:\\s+(?:is|was|costs?|for|at|of|=))*[\\s:=]+${SUM}(.*)`), m => ({ price: m[2], what: m[1], tail: m[3], needsMore: true })],
];
// Money that is owed, saved or earned has rules of its own. "Paid the plumber 500, balance 350" may be about the bank.
const NO_THING = /\b(?:salary|wages?|income|budgets?|limits?|goals?|targets?|balance|sav(?:e|ed|ing|ings)|lent|borrow\w*|owes?|owed|loan|bond|debt|paid|pays?|gave|sent|received|refund\w*|change|deposit(?=\s+(?:to|into))|moved?|transfer\w*|split|shared?|bills?|must|trip\s+to\b.*\bkm)\b/i;

const BALANCE = new RegExp(`^(.*\\p{L}.*\\d.*?|.*\\d.*\\p{L}.*?)[\\s,;.]+(?:(?:and|with|then)\\s+)*(?:(?:the|my|our|new|current|(bank|account|cheque|available))\\s+)*(?:balance|saldo)\\s*(?:(?:is|of|now|left)\\s+)*[:=]?\\s*(${SUM}|\\d+(?:[.,]\\d+)?\\s?(?:gb|mb|gigs?|megs?|units?|kwh|min(?:ute)?s?|sms(?:es)?|points|trips|rides))(?:\\s+(?:left|now|remaining))?$`, 'iu');
/** "Paid the plumber 500, balance 350": what was bought, and a balance that can be of the bank, of a phone or of the bill. Its amount is null for "1.2gb". */
export function readBalance(text) {
  const [, bought, bank, sum] = (text.length <= 160 && text.match(BALANCE)) || [];
  // "Coffee 45, savings balance 12000" is about the savings, and in "balance savings 5000, balance 8000" nothing was bought.
  if (!bought || /[,;.]\s*\p{L}[^\d]*$/u.test(bought) || /\b(?:balance|saldo|savings?)\b/i.test(bought)) return null;
  return { bought, sum, amount: rule(SUM).test(sum) ? valueOf(sum) : null, isBank: Boolean(bank) };
}

/** "800 outstanding" is one part, and not "800" with something behind it. */
const joinSums = parts => parts.reduce((list, part) => (ONLY_SUM.test(list.at(-1) || '') && BEHIND_SUM.test(part) ? [...list.slice(0, -1), `${list.at(-1)} ${part}`] : [...list, part]), []);
const [ONLY_SUM, BEHIND_SUM] = [rule(SUM), /^(?:(?:the\s+)?(?:rest|balance|remainder|remaining)|outstanding)\b/i];

/** What one part behind the price says: { paid }, { rest }, { half }, { over } or { isLayBy }. Null when it is something else. */
function readPart(text, today) {
  if (ONLY_LAY_BY.test(text)) return { isLayBy: true };
  const said = text.replace(FIRST_WORDS, '');
  const isLayBy = new RegExp(`\\b${LAY_BY}$`, 'iu').test(said);
  const half = said.match(HALF);
  if (half && (half[1] || IS_PAID.test(half[2]) || /\b(?:now|today|first)\b/i.test(half[2]))) return { half: true, how: half[2], isLayBy };
  for (const pattern of PAID) {
    const [, sum, how] = said.match(pattern) || [];
    if (sum && (pattern !== PAID.at(-1) || IS_PAID.test(how))) return { paid: sum, how, isLayBy };
  }
  const over = said.match(IN_PARTS)?.[1];
  if (over) return { over };
  for (const pattern of REST) {
    const { word, sum, when = '' } = said.match(pattern)?.groups || {};
    if ((!word && !sum) || (when && !isWhen(when, today))) continue;
    return { rest: sum || true, when: when.trim(), needsToFit: pattern === REST.at(-1) || /^balance$/i.test(word || '') };
  }
  return null;
}

/**
 * The price of one thing and what was paid of it.
 * @param {string} text - the whole message
 * @returns {{ what: string, where: string, how: string, paid: string, total: number, rest: number, sum: string, when: string, over: string, isLayBy: boolean, isSure: boolean }|null}
 *   paid and sum: what was paid and what is left, as they are typed; when: the day for the rest, or ''; over: "4 months", when it is paid in parts;
 *   isSure: they said that something is still to be paid, and it was no discount
 */
export function readPartPaid(text, today) {
  if (text.length > 160 || !/\d.*\d|\bhalf\b/i.test(text)) return null;
  for (const [pattern, read] of HEADS) {
    const m = text.match(pattern);
    const { what: named, price, paid: first, tail = '', needsMore } = m ? read(m) : {};
    if (!named || NO_THING.test(named)) continue;
    const parts = joinSums((tail || '').replace(/[.!]+$/, '').split(BREAK).map(part => part?.trim()).filter(Boolean));
    // "Kids shoes 899 ackermans, …": where it was.
    const where = needsMore && parts.length > 1 && !/\d/.test(parts[0]) && !readPart(parts[0], today) ? parts.shift() : '';
    const read1 = parts.map(part => readPart(part, today));
    if (read1.some(part => !part) || (needsMore && !read1.some(part => part.paid || part.half || part.rest))) continue;
    const [paidPart, restPart, overPart] = [read1.find(p => p.paid || p.half), read1.find(p => p.rest), read1.find(p => p.over)];
    if (read1.filter(p => p.paid || p.half).length + (first ? 1 : 0) > 1 || read1.filter(p => p.rest).length > 1) continue;
    const left = typeof restPart?.rest === 'string' ? valueOf(restPart.rest) : null;
    if (!price && left === null) continue;
    const total = price ? valueOf(price) : round2(valueOf(first) + left);
    const said = first ? valueOf(first) : paidPart?.half ? round2(total / 2) : paidPart ? valueOf(paidPart.paid) : null;
    if (said === null && (left === null || restPart.needsToFit)) continue;
    const paid = said ?? round2(total - left);
    if (!(paid > 0) || paid > total || (left !== null && round2(paid + left) !== total)) continue;
    const mark = markOf(price || '') || markOf(first || paidPart?.paid || '');
    const rest = round2(total - paid);
    const isLayBy = read1.some(p => p.isLayBy) || new RegExp(`\\b${LAY_BY}\\b`, 'iu').test(named);
    return {
      what: named.replace(new RegExp(`(?:^|\\s)${LAY_BY}(?=\\s|$)`, 'giu'), ' ').replace(/\s+/g, ' ').trim(),
      where, how: [...(paidPart?.how || '').matchAll(KEPT)].map(found => found[1]).join(' '),
      paid: `${mark}${paid}`, total, rest, sum: `${mark}${rest}`, when: restPart?.when || '', over: overPart?.over || '', isLayBy,
      isSure: isLayBy || Boolean(restPart || overPart || first || paidPart?.half) || NOT_ALL.test(text),
    };
  }
  return null;
}

// ── A part of it from somewhere else ─────────────────────────────────────────

const FROM_ELSEWHERE = new RegExp(`^(\\p{L}\\D*?\\d.*?)[\\s,]+(?:and\\s+|but\\s+)?(?:(?:i|we)\\s+(?:am\\s+|are\\s+)?)?(?:(?:by\\s+)?taking|took|using|used|with|of\\s+which)?\\s*${SUM}\\s+(?:(?:of\\s+(?:it|that)|is|was|came|comes|coming)\\s+)*(?:out\\s+)?(?:from|of)\\s+(?:(?:my|the|our)\\s+)?((?:\\p{L}+\\s+)?savings|emergency\\s+fund)(?:\\s+account)?(?:\\s+for\\s+(?:it|that))?[.!]*$`, 'iu');
// Behind the price: where and when it was bought, and no other thing. "Groceries 850 and petrol 600 from savings" is two.
const AROUND_PRICE = /^\s*(?:$|(?:at|from|for|by|on|in|with|via|yesterday|today|last|this|card|cash|eft)\b(?!.*(?:[,;&]|\band\b)))/i;
/** "Microwave 1200, taking 200 from savings": { bought: "microwave 1200", sum: "200", from: "savings" } */
export function readFromSavings(text) {
  const [, bought, sum, from] = text.match(FROM_ELSEWHERE) || [];
  const said = bought?.match(new RegExp(SUM, 'iu'));
  const price = said && valueOf(said[0]);
  return price && valueOf(sum) < price && AROUND_PRICE.test(bought.slice(said.index + said[0].length)) && !NO_THING.test(bought) ? { bought: bought.trim(), sum, from } : null;
}
