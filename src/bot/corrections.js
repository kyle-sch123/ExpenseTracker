// Reads changes to an earlier entry: "it was 50", "category fuel", "paid cash",
// "undo". Pure functions, like quickAdd.js.
//
// Someone who replies to a specific message clearly means that entry, so short
// answers such as "50" or "fuel" are accepted then. Without a reply the wording
// has to be unmistakable, otherwise "coffee 45" could overwrite the last entry:
// a field name needs a cue ("total was 800", "shop: Spar"), because "total 800",
// "shop 450" and "note book 45" are new expenses.

import { addDays, addMonths, daysInMonth, extractDate, extractPeriod, findDate, makeYmd, monthNumber, toYmd } from '../utils/dates.js';
import { findMerchant } from '../config/merchants.js';
import { matchCategory } from '../config/categories.js';
import { extractAmount, extractFrequency, extractPayment, takeAccount, takePrivate } from './quickAdd.js';

const UNDO = /^(?:undo|undo (?:that|last|it)|(?:delete|remove|scrap|cancel|erase) (?:that|this|it|(?:the |my )?last(?: one| expense| entry)?)|delete|remove|verwyder|kanselleer dit)$/i;
const LEAD = /^(?:no|nope|sorry|oops|ag|actually|correction|fix|change|edit)\b[\s,:]*(?:that|it|last)?\s*(?:to|was|is|should be)?\s*/i;
// "ag sorry it was 54", "nee dit was 50": politeness in front of the correction itself.
const SOFTENERS = /^(?:(?:no|nope|nee|ja|sorry|oops|ag|eish|askies|jammer)\b[\s,!.]*)+(?=\S)/i;
const NUMBER = '(?:(?:r|[$€£])\\s?)?(?:\\d{1,3}(?:\\s\\d{3})+(?:[.,]\\d{1,2})?|\\d[\\d.,]*)k?';
// "was 50 not 45": the first number is right. "45 should be 54", "not 45, 54": the second is.
const FIRST_IS_RIGHT = new RegExp(`^(?:it\\s+|that\\s+)?(?:was\\s+)?(${NUMBER})\\s*,?\\s+not\\s+${NUMBER}$`, 'i');
const SECOND_IS_RIGHT = new RegExp(`^(?:${NUMBER}\\s+(?:should\\s+be|should\\s+have\\s+been|must\\s+be)|not\\s+${NUMBER}\\s*,?(?:\\s+but)?|change\\s+${NUMBER}\\s+to)\\s+(${NUMBER})$`, 'i');
const NAMES = /\s*(?:,|&|\+|\band\b|\ben\b)\s*/i;

// "200 of that was gifts", "move 200 to gifts": part of the last amount belongs elsewhere.
const PART_OF_IT = new RegExp(`^(?:and\\s+)?(${NUMBER})\\s+(?:rand\\s+)?of\\s+(?:that|this|it|which)\\s+(.+)$`, 'i');
const MOVE_PART = new RegExp(`^(?:moved?|put|file)\\s+(${NUMBER})(?:\\s+of\\s+(?:that|this|it))?\\s+(?:to|in|into|under|as)\\s+(.+)$`, 'i');
// "move the wine to gifts", "the doll was a gift": a line on the slip.
const MOVE_LINE = /^(?:move|put|file)\s+(?!(?:it|that|this)\b)(?:the\s+|my\s+)?(\D{2,60}?)\s+(?:to|in|into|under|as)\s+(\D+)$/i;
const LINE_WAS = /^(?:the|those|my)\s+(?!(?:category|shop|store|merchant|place|name|amount|total|price|payment|date|day|note|tip|budget|balance)\b)(\D{2,60}?)\s+(?:was|is|were|are)\s+(\D+)$/i;
const WORK = /^(?:for\s+)?(?:work|business|the business|the office)$/i;

// Who pays something back: "Acme", "my medical aid", "the client".
const WHO = "(?:my\\s+|the\\s+)?(\\p{L}[\\p{L}\\p{M}\\d&'. -]{0,38}?)";
const SOMEONE = /^(?:he|she|they|someone|somebody|it)$/i;
const NO_CLAIM = /^(?:(?:no|not a|remove(?: the)?|delete(?: the)?|drop(?: the)?|cancel(?: the)?|don'?t|do not|undo(?: the)?)\s+claim(?:\s+(?:it|this|that))?|not\s+(?:claimable|billable|reimbursable)|nobody pays (?:it|this|that) back)$/i;
// [pattern, where the name is, where the amount can be]
const CLAIMS = [
  [new RegExp(`^(?:please\\s+)?(?:re)?claim(?:\\s+(?:this|that|it))?(?:\\s+(${NUMBER})(?:\\s+of\\s+(?:this|that|it))?)?(?:\\s+back)?(?:\\s+(?:from|with|at)\\s+${WHO})?(?:\\s+(${NUMBER}))?$`, 'iu'), 2, [1, 3]],
  [new RegExp(`^(?:bill|charge|invoice|expense)(?:\\s+(?:this|that|it))?\\s+to\\s+${WHO}$`, 'iu'), 1, []],
  [/^(?:expense (?:this|that|it)|(?:it's |this is |that's |that was )?(?:claimable|reimbursable|billable))$/i, 1, []],
  [new RegExp(`^${WHO}\\s+(?:(?:pays?|will\\s+pay|is\\s+paying|refunds?|will\\s+refund|reimburses?|will\\s+reimburse|covers?|will\\s+cover)\\s+(?:me\\s+)?(?:(${NUMBER})\\s+(?:of\\s+)?)?(?:for\\s+)?(?:this|that|it)(?:\\s+back)?|(?:pays?|will\\s+pay|is\\s+paying)\\s+(?:me\\s+)?(?:(${NUMBER})\\s+)?back(?:\\s+(${NUMBER}))?)$`, 'iu'), 1, [2, 3, 4]],
];

/** "claim this from Acme", "Acme pays 800 of it back" → { person, amount? }. The person is null when nobody is named. */
function readClaim(text) {
  if (NO_CLAIM.test(text)) return { drop: true };
  for (const [pattern, who, amounts] of CLAIMS) {
    const m = text.match(pattern);
    if (!m) continue;
    const person = m[who]?.trim() || null;
    // "Uber 240 acme will pay me back" is a new expense with its own amount, and not somebody's name.
    if (person && extractAmount(person)) return null;
    if (/^(?:i|we|you|who|nobody)\b|\b(?:not|never|won't|doesn't|didn't|don't)\b/i.test(person || '')) return null;
    const said = amounts.map(i => m[i]).find(Boolean);
    const { amount, currency } = extractAmount(said || '') || {};
    return { person: SOMEONE.test(person || '') ? null : person, ...(amount && { amount }), ...(currency && { currency }) };
  }
  return null;
}

/** "was for the kids" → "kids": the name in it, without the words around it. */
export const nameOfPlace = text => text.trim().replace(/^(?:(?:was|is|were|are|goes|went|should\s+be|belongs?)\s+)?(?:(?:for|to|on|in|under|as|a|an|my|the)\s+)*/i, '');

/** Where part of a slip belongs: "was a gift", "for the dogs", "for work". Null when that is no category. */
export function readPlace(text, custom) {
  const name = nameOfPlace(text);
  if (WORK.test(name)) return { isBusiness: true };
  const category = matchCategory(name, custom, { exact: true });
  return category ? { category } : null;
}

export const isUndo = text => UNDO.test(String(text).trim().replace(/[.!]+$/, ''));

const EVENLY = /[\s,(]+(?:50\s*[/-]\s*50|equally|evenly|half(?:[\s-]+half)?|halves|please|pls)\b\)?/gi;

/**
 * Who someone shares with, and what else they said about the expense: "Lerato and Sam yesterday #durban", "Sam for pizza".
 * @returns {{ people: string[], about: string, what?: string }}
 */
export function readPeople(text, today) {
  const about = [];
  let names = ` ${text} `;
  const take = (found, said = found) => { names = names.replace(found, ' '); about.push(said.trim()); };
  for (const tag of names.match(/\s#[\p{L}\d_-]+/gu) || []) take(tag);
  const hidden = takePrivate(names);
  if (hidden.isPrivate) { names = ` ${hidden.rest} `; about.push('private'); }
  const { date, found, rest } = findDate(names, today);
  if (date && rest) take(found);
  const place = names.match(/\s(?:at|from)\s+(.+?)\s*$/i);
  if (place && findMerchant(place[1], { isName: true })) take(place[0]);
  const paid = extractPayment(names);
  if (paid.method) { names = paid.rest; about.push(`by ${paid.method}`); }
  const what = names.match(/\sfor\s+(?:the\s+|an?\s+)?(.+?)\s*$/i);
  if (what) names = names.slice(0, what.index);
  const people = names.replace(EVENLY, ' ').split(NAMES).map(s => s.trim().replace(/^(?:my|with|me)\s+/i, '')).filter(name => name && !/^(?:me|myself|i|us)$/i.test(name));
  return { people, about: about.join(' '), ...(what && { what: what[1] }) };
}

/** "2 years", "6 months", "until 3 march 2028", "90 days" → "YYYY-MM-DD" */
export function readDeadline(text, today, from = today) {
  const span = text.match(/\b(\d{1,3}|a|one)\s*[- ]?(day|week|month|year)s?\b/i);
  if (span) {
    const n = /^(?:a|one)$/i.test(span[1]) ? 1 : Number(span[1]);
    const unit = span[2].toLowerCase();
    if (unit === 'day') return addDays(from, n);
    if (unit === 'week') return addDays(from, n * 7);
    return addMonths(from, unit === 'year' ? n * 12 : n);
  }
  return extractDate(text, today, { future: true }).date;
}

/** "december", "june next year", "the end of the year", "15 march", "in 6 months" → a date in the future */
export function goalDeadline(input, today) {
  const [thisYear, thisMonth] = today.split('-').map(Number);
  const end = input.trim().match(/^(?:the\s+)?end\s+(?:of\s+)?(?:the\s+|this\s+)?(.+)$|^(month|year)[- ]?end$/i);
  let text = (end?.[1] || end?.[2] || input).trim().replace(/(\S)\s+(?:of\s+)?next\s+year$/i, `$1 ${thisYear + 1}`);
  const lastDay = (y, m) => makeYmd(y, m, daysInMonth(y, m));
  // "By december", said a few days before New Year, means the next one.
  const isSoon = day => day <= addDays(today, 14);
  if (/^next\s+year$/i.test(text)) return lastDay(thisYear + 1, 12);
  if (/^(?:this\s+)?year$/i.test(text)) return isSoon(`${thisYear}-12-31`) ? lastDay(thisYear + 1, 12) : lastDay(thisYear, 12);
  if (end && /^(?:next\s+)?month$/i.test(text)) {
    const first = addMonths(`${today.slice(0, 7)}-01`, /^next/i.test(text) || today === lastDay(thisYear, thisMonth) ? 2 : 1);
    return addDays(first, -1);
  }
  const next = text.match(/^next\s+(\p{L}+)$/iu);
  const isNext = next && monthNumber(next[1]);
  if (isNext) [, text] = next;
  const month = extractPeriod(`in ${text}`, today);
  if (month?.kind === 'month' && !month.rest.trim() && !/\d{1,2}\s*[a-z]/i.test(text.replace(/\d{4}/, ''))) {
    const [year, m] = toYmd(month.start).split('-').map(Number);
    if (/\d{4}/.test(text)) return lastDay(year, m);
    return isSoon(lastDay(year, m)) || (isNext === thisMonth && year === thisYear) ? lastDay(year + 1, m) : lastDay(year, m);
  }
  return readDeadline(text, today);
}

/**
 * @param {string} input
 * @param {{ today: string, custom?: Object[], accounts?: Object[], replying?: boolean }} context
 * @returns {null | { action: 'undo' } | { action: 'split', people: string[], ways?: number, share?: number }
 *   | { action: 'repeat', recurring: Object } | { action: 'patch', patch: Object }
 *   | { action: 'divide', amount?: number, item?: string, category?: string, isBusiness?: boolean }
 *   | { action: 'claim', person?: string|null, amount?: number, currency?: string, drop?: boolean }}
 */
export function parseCorrection(input, { today, custom = [], accounts = [], replying = false }) {
  const text = String(input || '').trim().replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ');
  if (!text || text.length > 200) return null;
  if (UNDO.test(text)) return { action: 'undo' };

  const patch = value => ({ action: 'patch', patch: value });
  let m;

  // ── Splits and repeats ─────────────────────────────────────────────────────
  if ((m = text.match(/^split\s+(?:(?:this|it|that)\s+)?(?:(\d{1,2})\s*ways?\s*)?(?:with\s+(.+))?$/i)) && (m[1] || m[2])) {
    return { action: 'split', people: m[2] ? readPeople(m[2], today).people : [], ...(m[1] && { ways: Number(m[1]) }) };
  }
  if (/^(?:it's |it is |make (?:it|this) |this is )?(?:every|each|monthly|weekly|yearly|annually)\b/i.test(text) && text.split(' ').length <= 8) {
    const recurring = extractFrequency(text);
    if (recurring && !extractAmount(recurring.rest)) {
      const { rest, ...spec } = recurring;
      return { action: 'repeat', recurring: spec };
    }
  }

  // ── Paid back by someone, or partly something else ─────────────────────────
  const claim = readClaim(text);
  if (claim) return { action: 'claim', ...claim };
  if ((m = text.match(PART_OF_IT) || text.match(MOVE_PART))) {
    const place = readPlace(m[2], custom);
    const { amount } = extractAmount(m[1]) || {};
    if (place && amount) return { action: 'divide', amount, ...place };
    if (m[0].match(PART_OF_IT)) return { action: 'unknown-category', name: nameOfPlace(m[2]) };
  }
  if ((m = text.match(MOVE_LINE) || text.match(LINE_WAS))) {
    const place = readPlace(m[2], custom);
    if (place) return { action: 'divide', item: m[1], ...place };
  }

  // ── One field, named ───────────────────────────────────────────────────────
  if ((m = text.match(/^(?:notes?|add note|remark)\s*:\s*(.+)$/i))) return patch({ note: m[1] });
  if ((m = text.match(/^(?:note|add note|remark)\s+(.+)$/i)) && (replying || !extractAmount(m[1]))) return patch({ note: m[1] });
  if (/^#[\p{L}\d_-]+(?:\s+#[\p{L}\d_-]+)*$/u.test(text)) return patch({ addTags: text.split(/\s+/) });
  if ((m = text.match(/^tags?\s*:?\s+(.+)$/i))) return patch({ addTags: m[1].split(/[,\s]+/) });
  if (/^(?:(?:it's|it was|that was|this is|mark (?:as |it )?)\s*)?(?:for )?(?:work|business|a business expense|a work expense|business expense|work expense)$/i.test(text)) {
    return patch({ isBusiness: true });
  }
  if (/^(?:not (?:for )?(?:business|work)|mark (?:as |it )?personal|(?:it's|it was|that was) (?:personal|private use))$/i.test(text)) return patch({ isBusiness: false });
  const hidden = takePrivate(text);
  if (/^hidden$/i.test(text)) return patch({ isPrivate: true });
  if (!hidden.rest) return patch({ isPrivate: hidden.isPrivate });
  if (/^(?:make|mark)\s+(?:it|this|that)\s+(?:as\s+)?(?:shared|household|public|for everyone)(?:\s+again)?$|^share\s+(?:it|this|that)\s+with\s+(?:everyone|everybody|the\s+(?:household|family|others))$/i.test(text)
    || (replying && /^(?:shared|household|for everyone)$/i.test(text))) return patch({ isPrivate: false });
  if (/^(?:medical|donation|home[- ]office|retirement) (?:for )?(?:tax|sars)$|^(?:for )?(?:tax|sars):?\s+(?:medical|donation|home[- ]office|retirement|travel|business)$/i.test(text)) {
    const key = text.toLowerCase().match(/medical|donation|home[- ]office|retirement|travel|business/)[0].replace(' ', '-');
    return patch({ taxCategory: key });
  }
  if (/^warranty\b|\bwarranty$/i.test(text)) {
    const warrantyUntil = readDeadline(text, today);
    return warrantyUntil ? patch({ warrantyUntil }) : null;
  }
  if (/^(?:return|exchange)(?:able)?\s+(?:by|before|within|in|until)\b/i.test(text)) {
    const returnBy = readDeadline(text, today);
    return returnBy ? patch({ returnBy }) : null;
  }
  if (/^(?:it was |that was |that's |it's )?(?:a )?refund(?:ed)?$/i.test(text)) return patch({ refund: true });
  if (/^(?:it was |that was |that's |it's )?(?:income|money in)$/i.test(text)) return patch({ type: 'income' });
  if (/^(?:it was |that was |that's |it's )?(?:an expense|expense not income|money out)$/i.test(text)) return patch({ type: 'expense' });
  // "tip 20", "shop 450", "total 800" and "cat food 120" are things people buy.
  // As a correction the field name needs a cue, or a reply to the entry.
  if ((m = text.match(/^(?:the\s+)?tip\s*(was|is|of|:|=)?\s*(.+)$/i)) && (m[1] || replying)) {
    const tip = extractAmount(m[2]);
    if (tip && !tip.rest) return patch({ tip: tip.amount });
  }
  if ((m = text.match(/^(?:category|categorise as|categorize as|cat\s*:|file under|file as|move (?:it |that |this )?to|change (?:it |that |this )?to|(?:change|set) (?:the )?category to|put (?:it |that |this )?(?:in|under)|(?:it |that )?should be (?:in|under))\s*:?\s*(?:the category )?(.+)$/i))
    && (replying || !extractAmount(m[1]))) {
    const category = matchCategory(m[1], custom, { exact: true });
    if (category) return patch({ category });
    if (/^cat|^file|^put/i.test(text)) return { action: 'unknown-category', name: nameOfPlace(m[1]) };
  }
  if ((m = text.match(/^(?:the\s+)?(?:merchant|shop|store|place|name)\s*(is|was|:)?\s*(.+)$/i)) && (m[1] || replying)) return patch({ merchant: shopName(m[2]) });
  if ((m = text.match(/^rename (?:it )?to\s+(.+)$/i))) return patch({ merchant: shopName(m[1]) });
  if ((m = text.match(/^(?:the\s+)?(amount|total|price)\s*(is|was|to|:|=|should be)?\s*(.+)$/i)) && (m[2] || replying || /^amount$/i.test(m[1]))) {
    const money = extractAmount(m[3]);
    if (money && !money.rest) return patch(amountPatch(money));
  }
  if ((m = text.match(/^(?:date|day)\s*(?:is|was|to|:)?\s+(.+)$/i))) {
    const { date } = extractDate(m[1], today);
    return date ? patch({ date }) : null;
  }
  if ((m = text.match(/^(?:payment|paid)\s*(?:method)?\s*(?:is|was|by|with|via|using|:)?\s+(.+)$/i))) {
    // "Paid car loan" is about the loan, "paid with savings" about where it came from.
    const { accountId } = /^\w+\s+(?:method\s+)?(?:from|with|by|via|using|is|was)\s/i.test(text) ? takeAccount(` with ${m[1]}`, accounts) : {};
    const { method } = extractPayment(`x ${m[1]}`);
    if ((method || accountId) && !extractAmount(m[1])) return patch(accountId ? { accountId } : { paymentMethod: method });
  }

  // ── "was 50 not 45", "45 should be 54" ─────────────────────────────────────
  const plain = text.replace(SOFTENERS, '');
  const right = plain.match(FIRST_IS_RIGHT) || plain.match(SECOND_IS_RIGHT);
  if (right) return patch(amountPatch(extractAmount(right[1])));

  // ── "it was 50", "actually 55 at Spar yesterday" ───────────────────────────
  const said = plain.match(/^(?:it|that|this|the (?:amount|total|price|date))\s*(?:'s|\s(?:was|is|should be|should have been|should've been|cost))\s+(?:actually |really |only |rather )?(.+)$/i)
    || plain.match(/^(?:was|should be|make it|make that|dit was|i meant|meant)\s+(?:actually |only |rather )?(.+)$/i);
  // "at Vida", sent after "coffee 45".
  const where = /^(?:at|from|@)\s+\S+(?:\s+\S+){0,3}$/i.test(text) ? text : null;
  const lead = LEAD.test(text) && /^(?:no|nope|sorry|oops|ag|actually|wait|correction|fix|change|edit)\b/i.test(text) ? text.replace(LEAD, '') : null;
  const rest = said ? said[1] : (lead || where || (replying ? text : null));
  if (!rest) return null;
  const read = readFields(rest, { today, custom, accounts });
  // "no sugar 12", "actually lunch 80": a thing and its price is a new expense.
  const newExpense = !said && !replying && read?.total !== undefined && !/^(?:r\s?)?[\d$€£]|^(?:at|from|on|@)\b/i.test(rest);
  return read && !newExpense ? patch(read) : null;
}

const shopName = text => findMerchant(text, { isName: true })?.name || text.charAt(0).toUpperCase() + text.slice(1);
const amountPatch = money => ({ total: money.amount, ...(money.currency && { currency: money.currency }) });

/** Read any mix of amount, date, shop, payment and category. Null when words are left over. */
function readFields(input, { today, custom, accounts }) {
  const fields = {};
  // "50 rand not dollars", "60 for 2": the last words only explain the number.
  let text = input.trim().replace(/\s+not\s+(?:in\s+)?\S+$/i, '').replace(/\s+for\s+\d{1,2}(?:\s+(?:people|of\s+us))?$/i, '');

  const { date, rest } = extractDate(text, today);
  if (date) { fields.date = date; text = rest; }
  const { accountId, rest: others } = takeAccount(` ${text}`, accounts);
  if (accountId) { fields.accountId = accountId; text = others.trim(); }
  const paid = extractPayment(`x ${text}`);
  if (paid.method) { fields.paymentMethod = paid.method; text = paid.rest.replace(/^x\b\s*/, ''); }
  const money = extractAmount(text);
  if (money) { Object.assign(fields, amountPatch(money)); text = money.rest; }

  text = text.replace(/^(?:for|on|in|and|not \S+)\s+|\s+(?:for|on|and)$/gi, '').trim();
  const place = text.match(/^(?:at|from|@)\s+(?:the\s+)?(.+)$/i);
  if (place) { fields.merchant = shopName(place[1]); text = ''; }
  if (text) {
    const category = matchCategory(text, custom, { exact: true });
    const merchant = findMerchant(text, { isName: true });
    if (category) fields.category = category;
    else if (merchant && merchant.alias.length >= text.length - 3) fields.merchant = merchant.name;
    else if (/^(?:in )?(?:us )?dollars?$|^usd$/i.test(text)) fields.currency = 'USD';
    else if (/^(?:in )?euros?$|^eur$/i.test(text)) fields.currency = 'EUR';
    else if (/^(?:in )?pounds?$|^gbp$/i.test(text)) fields.currency = 'GBP';
    else if (/^(?:in )?rands?$|^zar$/i.test(text)) fields.currency = 'ZAR';
    else return null;
  }
  return Object.keys(fields).length ? fields : null;
}
