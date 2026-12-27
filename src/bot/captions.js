// Reads the words that come with a photo of a slip: "for work", "lunch with a client, split with Sam", "with 50 tip".

import { matchCategory } from '../config/categories.js';
import { withoutRuns } from '../utils/text.js';
import { parseCorrection, readDivision } from './corrections.js';
import { parseFollowUp } from './followUpWords.js';
import { takeNumbers } from './longNumbers.js';
import { EVERYONE } from './names.js';
import { readPlace } from './places.js';
import { parseQuickAdd, takePrivate } from './quickAdd.js';
import { hasSecret, looksPrivate, withoutBalance } from './secrets.js';
import { withPeople } from './withPeople.js';

const BETWEEN = /\s*[,;]\s*|\.\s+|\s+[–-]\s+|\s+(?:and|&|plus)\s+(?=(?:split|shared|claim|half|tip|for\s+(?:work|business))\b|\d\S*\s+tip\b)/gi;
const MOST = 12; // things in one caption
const FOR_WORK = /^(.+?)[\s,]+(?:(?:it\s+was|this\s+(?:is|was)|it's)\s+)?(?:for\s+(?:the\s+)?(?:work|business|office)|deductible)$/i;
const WORK_THING = /^(?:business|work)\s+(\p{L}+)$/iu; // "business lunch"
const SHARED_WITH = /^(?:shared?|sharing)\s+(?:(?:it|this)\s+)?with\s+(.+)$/i;
// They say outright that it is the price. In "2 coffees" the number is something else.
const SAYS_PRICE = /^(?:(?:it|that|this|(?:the\s+)?(?:total|price|amount|bill))\b.*|(?:(?:i|we)\s+)?(?:only\s+|actually\s+)*paid\b.*|.*\b(?:in\s+total|altogether)|(?:r\s?|[$€£]\s?)\d.*)$/i;
const PAID = /^(?:(?:i|we)\s+)?paid\s+(?=(?:r\s?|[$€£])?\d)/i;
const ASKS = new Set(['split', 'claim', 'divide']);

/** One thing: { fields }, { ask }, { tip } or { price }. Null when it is only a note. */
function readOne(text, context) {
  const after = parseFollowUp(text);
  if (after?.kind === 'tip') return { tip: after };
  if (after?.kind === 'part') {
    const { amount, percent, share } = after;
    const place = readPlace(after.words, context.custom);
    return place && { ask: { action: 'divide', amount, percent, share, ...place } };
  }
  const [, others] = text.match(SHARED_WITH) || [];
  const read = parseCorrection(others && !EVERYONE.test(others) ? `split with ${others}` : text.replace(PAID, ''), { ...context, replying: true });
  if (ASKS.has(read?.action)) return { ask: read };
  if (read?.action !== 'patch') return null;
  const { total, currency, addTags, addNote, unkept, thing, isPlace, refund, ...fields } = read.patch;
  if (/^\d$/.test(text)) return null; // the second photo, and not R 2
  return {
    fields: { ...fields, ...(addNote && { note: addNote }), ...(currency && !total && { currency }) }, thing, isRefund: refund,
    ...(total && { price: { amount: total, currency, isSure: SAYS_PRICE.test(text) } }),
  };
}

/** What is no command can still say what they paid: "petrol 650 at Shell". */
function readNote(text, context) {
  const [, before] = text.match(FOR_WORK) || [];
  if (before) return [...readNote(before, context), { fields: { isBusiness: true } }];
  const category = matchCategory(text.match(WORK_THING)?.[1] || '', context.custom, { exact: true });
  if (category) return [{ fields: { isBusiness: true, category } }];
  const [entry, ...more] = parseQuickAdd(text, context) || [];
  const isEntry = entry?.merchant && entry.category && !more.length && !entry.unsure && entry.type === 'expense'; // not "page 2"
  return [{ note: text, ...(isEntry && { price: { amount: entry.amount, currency: entry.currency, isSure: false }, thing: entry.merchant }) }];
}

/** Every thing in it. The names behind "split with Sam" can have a comma too: what only makes sense together stays together. */
function readAll(text, context) {
  const cuts = [...text.matchAll(BETWEEN)].slice(0, MOST - 1);
  const pieces = [0, ...cuts.map(m => m.index + m[0].length)].map((from, i) => ({ from, to: cuts[i]?.index ?? text.length })).filter(p => p.to > p.from);
  const parts = [];
  for (let i = 0; i < pieces.length; i++) {
    const { from } = pieces[i];
    let said = text.slice(from, pieces[i].to);
    const work = said.match(FOR_WORK);
    const what = work && readOne(work[1], context);
    if (what) { parts.push(what, { fields: { isBusiness: true } }); continue; } // "split with Sam for work"
    let read = readOne(said, context);
    while (i + 1 < pieces.length && !readOne(text.slice(pieces[i + 1].from, pieces[i + 1].to), context)) {
      const longer = readOne(text.slice(from, pieces[i + 1].to), context);
      if (!longer) break;
      read = longer;
      said = text.slice(from, pieces[++i].to);
    }
    parts.push(...(read ? [read] : readNote(said, context)));
  }
  return parts;
}

/**
 * The words that came with a photo, without what is nobody's business.
 * @returns {{ caption: string, leftOut: 'code'|'balance'|null }}
 */
export function cleanCaption(typed) {
  const caption = withoutRuns(String(typed || '')).trim();
  if (hasSecret(caption)) return { caption: takePrivate(caption).isPrivate ? 'private' : '', leftOut: 'code' };
  const rest = withoutBalance(caption);
  return { caption: rest, leftOut: rest === caption ? null : 'balance' };
}

/** What Gemini may know of it: no phone, account and card numbers, and nothing about codes. */
export function captionForGemini(caption) {
  const text = takeNumbers(caption)?.rest ?? caption;
  return looksPrivate(text) ? '' : text;
}

/**
 * What a caption says. What it asks to be done, such as "split with Sam", is for the chat (`ask`).
 * @param {string} [caption]
 * @param {{ today: string, custom: Object[], accounts: Object[] }} context
 * @returns {{ fields: Object, ask?: Object, tip?: Object, price?: { amount: number, currency?: string, isSure: boolean }, thing?: string, isRefund?: boolean }}
 *   fields: for createEntry(). tip: as from parseFollowUp(). price: what they say that they paid. thing: what it was, "petrol"
 */
export function readCaption(caption, context) {
  const { isPrivate, rest } = takePrivate((caption || '').replace(/\s+/g, ' ').trim());
  const tags = rest.match(/(?<![\p{L}\d])#[\p{L}\d_-]+/gu) || [];
  const said = withPeople(tags.reduce((text, tag) => text.replace(tag, ''), rest).replace(/\s+/g, ' ').replace(/^[\s,;.]+|[\s,;.]+$/g, ''));
  const division = readDivision(said, context); // "divide it: groceries 200, pets 150" is one thing
  const parts = division?.list ? [{ ask: division }] : said ? readAll(said, context) : [];
  const first = key => parts.find(p => p[key])?.[key];
  const note = parts.map(p => p.note).filter(Boolean).join(', ');
  return {
    fields: { ...Object.assign({}, ...parts.map(p => p.fields)), ...(note && { note }), ...(tags.length && { tags }), ...(isPrivate && { isPrivate }) },
    ask: first('ask'), tip: first('tip'), price: first('price'), thing: first('thing'), isRefund: first('isRefund'),
  };
}
