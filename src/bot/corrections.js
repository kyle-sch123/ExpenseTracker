// Reads changes to an earlier entry: "it was 50", "category fuel", "paid cash",
// "undo". Pure functions, like quickAdd.js.
//
// Someone who replies to a specific message clearly means that entry, so short
// answers such as "50" or "fuel" are accepted then. Without a reply the wording
// has to be unmistakable, otherwise "coffee 45" could overwrite the last entry.

import { addDays, addMonths, daysInMonth, extractDate, extractPeriod, makeYmd, toYmd } from '../utils/dates.js';
import { findMerchant } from '../config/merchants.js';
import { extractAmount, extractFrequency, extractPayment, matchCategory } from './quickAdd.js';

const UNDO = /^(?:undo|undo (?:that|last|it)|(?:delete|remove|scrap|cancel|erase) (?:that|this|it|(?:the |my )?last(?: one| expense| entry)?)|delete|remove|verwyder|kanselleer dit)$/i;
const LEAD = /^(?:no|nope|sorry|oops|ag|actually|wait|correction|fix|change|edit)\b[\s,:]*(?:that|it|last)?\s*(?:to|was|is|should be)?\s*/i;
const NAMES = /\s*(?:,|&|\+|\band\b|\ben\b)\s*/i;

export const isUndo = text => UNDO.test(String(text).trim().replace(/[.!]+$/, ''));

const people = text => text.split(NAMES).map(s => s.trim().replace(/^(?:my|with)\s+/i, '')).filter(Boolean);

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

/** "december", "dec 2027", "15 march", "in 6 months" → a date in the future */
export function goalDeadline(text, today) {
  const month = extractPeriod(`in ${text}`, today);
  if (month?.kind === 'month' && !month.rest.trim() && !/\d{1,2}\s*[a-z]/i.test(text.replace(/\d{4}/, ''))) {
    const [year, m] = toYmd(month.start).split('-').map(Number);
    const lastDay = y => makeYmd(y, m, daysInMonth(y, m));
    // "By december", said a few days before New Year, means the next one.
    return /\d{4}/.test(text) || lastDay(year) > addDays(today, 14) ? lastDay(year) : lastDay(year + 1);
  }
  return readDeadline(text, today);
}

/**
 * @param {string} input
 * @param {{ today: string, custom?: Object[], replying?: boolean }} context
 * @returns {null | { action: 'undo' } | { action: 'split', people: string[], ways?: number, share?: number }
 *   | { action: 'repeat', recurring: Object } | { action: 'patch', patch: Object }}
 */
export function parseCorrection(input, { today, custom = [], replying = false }) {
  const text = String(input || '').trim().replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ');
  if (!text || text.length > 200) return null;
  if (UNDO.test(text)) return { action: 'undo' };

  const patch = value => ({ action: 'patch', patch: value });
  let m;

  // ── Splits and repeats ─────────────────────────────────────────────────────
  if ((m = text.match(/^split\s+(?:(?:this|it|that)\s+)?(?:(\d{1,2})\s*ways?\s*)?(?:with\s+(.+))?$/i)) && (m[1] || m[2])) {
    return { action: 'split', people: m[2] ? people(m[2]) : [], ...(m[1] && { ways: Number(m[1]) }) };
  }
  if (/^(?:it's |it is |make (?:it|this) |this is )?(?:every|each|monthly|weekly|yearly|annually)\b/i.test(text) && text.split(' ').length <= 8) {
    const recurring = extractFrequency(text);
    if (recurring && !extractAmount(recurring.rest)) {
      const { rest, ...spec } = recurring;
      return { action: 'repeat', recurring: spec };
    }
  }

  // ── One field, named ───────────────────────────────────────────────────────
  if ((m = text.match(/^(?:notes?|add note|remark)\s*:?\s+(.+)$/i))) return patch({ note: m[1] });
  if (/^#[\p{L}\d_-]+(?:\s+#[\p{L}\d_-]+)*$/u.test(text)) return patch({ addTags: text.split(/\s+/) });
  if ((m = text.match(/^tags?\s*:?\s+(.+)$/i))) return patch({ addTags: m[1].split(/[,\s]+/) });
  if (/^(?:(?:it's|it was|that was|this is|mark (?:as |it )?)\s*)?(?:for )?(?:work|business|a business expense|a work expense|business expense|work expense)$/i.test(text)) {
    return patch({ isBusiness: true });
  }
  if (/^(?:not (?:for )?(?:business|work)|mark (?:as |it )?personal|(?:it's|it was|that was) (?:personal|private use))$/i.test(text)) return patch({ isBusiness: false });
  if (/^(?:(?:make it|keep it|mark (?:as |it )?)\s*)?(?:private|hidden|only me|just me)$/i.test(text)) return patch({ isPrivate: true });
  if (/^(?:(?:make it|mark (?:as |it )?)\s*)?(?:shared|household|for everyone)$/i.test(text) && replying) return patch({ isPrivate: false });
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
  if ((m = text.match(/^tip\s*(?:was|of|:)?\s+(.+)$/i))) {
    const tip = extractAmount(m[1]);
    return tip && !tip.rest ? patch({ tip: tip.amount }) : null;
  }
  if ((m = text.match(/^(?:category|categorise as|categorize as|cat|file under|file as|move (?:it |that |this )?to|change (?:it |that |this )?to|put (?:it |that |this )?(?:in|under))\s*:?\s+(?:the category )?(.+)$/i))) {
    const category = matchCategory(m[1], custom, { exact: true });
    if (category) return patch({ category });
    if (/^cat|^file|^put/i.test(text)) return { action: 'unknown-category', name: m[1] };
  }
  if ((m = text.match(/^(?:merchant|shop|store|place|name|rename (?:it )?to)\s*(?:is|was|:)?\s+(.+)$/i))) return patch({ merchant: shopName(m[1]) });
  if ((m = text.match(/^(?:amount|total|price)\s*(?:is|was|to|:|=)?\s+(.+)$/i))) {
    const money = extractAmount(m[1]);
    if (money && !money.rest) return patch(amountPatch(money));
  }
  if ((m = text.match(/^(?:date|day)\s*(?:is|was|to|:)?\s+(.+)$/i))) {
    const { date } = extractDate(m[1], today);
    return date ? patch({ date }) : null;
  }
  if ((m = text.match(/^(?:payment|paid)\s*(?:method)?\s*(?:is|was|by|with|via|using|:)?\s+(.+)$/i))) {
    const { method } = extractPayment(`x ${m[1]}`);
    if (method && !extractAmount(m[1])) return patch({ paymentMethod: method });
  }

  // ── "it was 50", "actually 55 at Spar yesterday" ───────────────────────────
  const said = text.match(/^(?:no,?\s+|sorry,?\s+|oops,?\s+)?(?:it|that|this|the (?:amount|total|price|date))\s*(?:'s|\s(?:was|is|should be|should have been|should've been|cost))\s+(?:actually |really |only |rather )?(.+)$/i)
    || text.match(/^(?:was|should be|make it|make that|dit was)\s+(?:actually |only |rather )?(.+)$/i);
  // "at Vida", sent after "coffee 45".
  const where = /^(?:at|from|@)\s+\S+(?:\s+\S+){0,3}$/i.test(text) ? text : null;
  const lead = LEAD.test(text) && /^(?:no|nope|sorry|oops|ag|actually|wait|correction|fix|change|edit)\b/i.test(text) ? text.replace(LEAD, '') : null;
  const rest = said ? said[1] : (lead || where || (replying ? text : null));
  if (!rest) return null;
  const read = readFields(rest, { today, custom });
  return read && patch(read);
}

const shopName = text => findMerchant(text, { isName: true })?.name || text.charAt(0).toUpperCase() + text.slice(1);
const amountPatch = money => ({ total: money.amount, ...(money.currency && { currency: money.currency }) });

/** Read any mix of amount, date, shop, payment and category. Null when words are left over. */
function readFields(input, { today, custom }) {
  const fields = {};
  let text = input.trim();

  const { date, rest } = extractDate(text, today);
  if (date) { fields.date = date; text = rest; }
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
