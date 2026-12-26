// Reads typed expenses such as "coffee 45" or "R250 petrol at Engen yesterday".
//
// Pure functions, no database and no AI: this handles the everyday messages
// instantly and for free. Anything it cannot read falls through to Gemini.

import { extractDate, nearestMonthDay } from '../utils/dates.js';
import { parseNumber } from '../utils/money.js';
import { findMerchant, normalizeMerchant } from '../config/merchants.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, categoryLabel } from '../config/categories.js';

export const PAYMENT_METHODS = ['Cash', 'Card', 'Online', 'EFT'];

const PAYMENT_WORDS = [
  ['Capitec Pay', 'capitec pay'],
  ['PayShap', 'payshap', 'pay shap'],
  ['SnapScan', 'snapscan', 'snap scan'],
  ['Zapper', 'zapper'],
  ['Apple Pay', 'apple pay'],
  ['Google Pay', 'google pay'],
  ['Samsung Pay', 'samsung pay'],
  ['eWallet', 'e-wallet', 'ewallet', 'cash send', 'cashsend', 'send-imali', 'instant money'],
  ['Debit order', 'debit order'],
  ['Store account', 'store account', 'store card', 'on account'],
  ['Voucher', 'gift voucher', 'gift card', 'voucher'],
  ['Loyalty points', 'loyalty points', 'ebucks', 'e-bucks', 'points'],
  ['EFT', 'bank transfer', 'eft', 'transfer'],
  ['Card', 'credit card', 'debit card', 'cheque card', 'card', 'credit', 'debit', 'visa', 'mastercard', 'amex', 'tap', 'kaart'],
  ['Cash', 'cash', 'kontant'],
  ['Online', 'online'],
];

const CURRENCY_SYMBOLS = { r: 'ZAR', $: 'USD', us$: 'USD', '€': 'EUR', '£': 'GBP', n$: 'NAD' };
const CURRENCY_WORDS = {
  rand: 'ZAR', rands: 'ZAR', bucks: 'ZAR', zar: 'ZAR', r: 'ZAR',
  usd: 'USD', dollar: 'USD', dollars: 'USD', eur: 'EUR', euro: 'EUR', euros: 'EUR',
  gbp: 'GBP', pound: 'GBP', pounds: 'GBP', quid: 'GBP', aud: 'AUD', cad: 'CAD', nzd: 'NZD',
  chf: 'CHF', jpy: 'JPY', yen: 'JPY', cny: 'CNY', inr: 'INR', rupees: 'INR', nad: 'NAD',
  bwp: 'BWP', pula: 'BWP', aed: 'AED', dirham: 'AED', dirhams: 'AED', kes: 'KES', ngn: 'NGN',
  mzn: 'MZN', meticais: 'MZN', zmw: 'ZMW', kwacha: 'ZMW', lsl: 'LSL', szl: 'SZL', thb: 'THB', baht: 'THB',
};

const NUMBER = '\\d{1,3}(?:[ \\u00a0]\\d{3})+(?:[.,]\\d{1,2})?|\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';
const CURRENCY_WORD_LIST = Object.keys(CURRENCY_WORDS).sort((a, b) => b.length - a.length).join('|');
const AMOUNT = new RegExp(
  `(?<![\\w.,:/-])([+-])?(US\\$|N\\$|R|\\$|€|£|(?:${CURRENCY_WORD_LIST})\\s)?\\s?(${NUMBER})\\s?(k)?(?:\\s?(${CURRENCY_WORD_LIST})\\b)?(?![\\d:/])`,
  'giu'
);
// Numbers that describe something other than money: "2l milk", "10gb", "x2", "15%".
const UNIT_AFTER = /^\s?(?:%|x\b|kg|g\b|gr\b|grams?|mg|ml|l\b|lt\b|litres?|liters?|gb|mb|km|kms|cm|mm|m\b|min\b|mins|hours?|hrs?|days?\b|weeks?\b|months?\b|years?\b|pack\b|packs\b|pcs|pieces|people|pax|st\b|nd\b|rd\b|th\b|am\b|pm\b|units\b|kwh)/i;

const INCOME_CUES = /^\s*\+|\b(?:salary|salaris|got paid|been paid|was paid|get paid|received|receive|income|earned|earn|payslip|wages|bonus|13th cheque|commission|dividends?|cashback|sold|payout)\b/i;
const REFUND_CUES = /\b(?:refund(?:ed)?|money back|returned)\b/i;
const QUESTION = /^(?:what|whats|what's|how|hows|how's|when|where|which|who|whose|why|can i|could i|should i|did i|did we|do i|do we|am i|are we|have i|have we|is my|is there|show me|show my|show all|list|compare|tell me|give me|hoeveel|wat|wanneer|waar)\b|\?\s*$/i;

const FILLER = new Set([
  'i', 'we', 'ive', "i've", 'just', 'have', 'had', 'spent', 'spend', 'spending', 'paid', 'pay', 'paying', 'payed',
  'bought', 'buy', 'buying', 'got', 'get', 'purchased', 'purchase', 'cost', 'costs', 'costing', 'for', 'on', 'of', 'the',
  'a', 'an', 'my', 'our', 'some', 'was', 'were', 'is', 'it', 'its', 'this', 'that', 'to', 'in', 'with', 'by', 'via', 'using', 'and',
  'at', 'from', 'worth', 'total', 'came', 'about', 'around', 'approx', 'roughly', 'today', 'expense', 'expenses',
  'add', 'log', 'record', 'please', 'pls', 'also', 'then', 'out', 'me', 'received', 'receive', 'income', 'earned', 'been',
  'betaal', 'vir', 'gekoop', 'het', 'ek', 'die', "'n", 'refund', 'refunded',
]);

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const FREQUENCY_RULES = [
  [new RegExp(`\\b(?:every|each)(?=\\s+(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?${MONTH}\\b)`, 'i'), () => ({ frequency: 'yearly', keep: 'on' })],
  [/\b(?:is\s+|are\s+)?due\s+(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b(?:\s+(?:of\s+)?(?:the|every|each)\s+month)?(?!\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i, m => ({ frequency: 'monthly', day: Number(m[1]) })],
  [/\b(?:every|each)\s+(?:month\s+)?(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:of\s+)?(?:the\s+|every\s+|each\s+)?month)?\b(?!\s*(?:day|week|month|year))/i, m => ({ frequency: 'monthly', day: Number(m[1]) })],
  [/\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:every|each)\s+month\b/i, m => ({ frequency: 'monthly', day: Number(m[1]) })],
  [/\b(?:every\s+month|each\s+month|monthly|per\s+month|a\s+month|\/\s?month|p\/m|pm)\b(?:\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?)?/i, m => ({ frequency: 'monthly', day: m[1] ? Number(m[1]) : null })],
  [/\b(?:every|each)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i, m => ({ frequency: 'weekly', weekday: m[1].toLowerCase() })],
  [/\b(?:every\s+week|each\s+week|weekly|per\s+week|a\s+week|p\/w)\b/i, () => ({ frequency: 'weekly' })],
  [/\b(?:every\s+year|each\s+year|yearly|annually|per\s+year|a\s+year|per\s+annum|p\.?a\.?|p\/a)\b/i, () => ({ frequency: 'yearly' })],
];
const FREQUENCY_WORDS = /\b(?:monthly|every\s+month|each\s+month|per\s+month|a\s+month|p\/m)\b/i;

const STARTS = new RegExp(`\\b(?:(?:next|first)\\s+)?(?:starting|starts?|beginning|begins|from|due|renews?|payable)\\s+(?:on\\s+|from\\s+|in\\s+)?(?=(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\b|${MONTH}\\b|next\\b|tomorrow\\b|today\\b|\\w+day\\b)`, 'i');
const IN_MONTH = new RegExp(`\\b(?:on|in|every|each)\\s+(${MONTH})\\b(?:\\s+(\\d{4}))?`, 'i');

/** When a bill is first due: "on 3 march", "starting 1 feb", "in june". */
function extractFirstDue(text, today) {
  const plain = text.replace(STARTS, 'on ');
  const dated = extractDate(plain, today, { future: true });
  if (dated.date) return dated;
  const month = plain.match(IN_MONTH);
  if (!month) return { date: null, rest: text };
  const { date } = extractDate(`1 ${month[1]} ${month[2] || ''}`, today, { future: true });
  return { date, rest: squeeze(plain.replace(month[0], ' ')) };
}

export function looksLikeQuestion(text) {
  return QUESTION.test(String(text).trim());
}

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squeeze = s => s.replace(/\s{2,}/g, ' ').trim();

const SMALL_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'my', 'of', 'on', 'or', 'the', 'to', 'with']);

function titleCase(s) {
  let first = true;
  return s.replace(/\S+/g, w => {
    const keep = /[A-Z]/.test(w.slice(1)) || (!first && SMALL_WORDS.has(w));
    first = false;
    return keep ? w : w.charAt(0).toUpperCase() + w.slice(1);
  });
}

/** Best money amount in the text: a currency mark wins, otherwise the largest. */
export function extractAmount(text) {
  const found = [];
  for (const m of text.matchAll(AMOUNT)) {
    const [whole, sign, prefix, digits, k, suffix] = m;
    const after = text.slice(m.index + whole.length);
    const marked = Boolean(prefix || suffix);
    if (!marked && UNIT_AFTER.test(after)) continue;
    const value = parseNumber(digits + (k || ''));
    if (value === null || value <= 0 || value >= 10_000_000) continue;
    const mark = (prefix || suffix || '').trim().toLowerCase();
    found.push({
      value,
      sign: sign || '',
      currency: CURRENCY_SYMBOLS[mark] || CURRENCY_WORDS[mark] || null,
      marked,
      index: m.index,
      length: whole.length,
    });
  }
  if (!found.length) return null;
  const marked = found.filter(f => f.marked);
  const best = marked[0] || found.reduce((a, b) => (b.value > a.value ? b : a));
  return {
    amount: best.value,
    sign: best.sign,
    currency: best.currency,
    marked: best.marked,
    before: text.slice(0, best.index),
    after: text.slice(best.index + best.length),
    rest: squeeze(`${text.slice(0, best.index)} ${text.slice(best.index + best.length)}`),
  };
}

/** Payment words only count at the edges or after a cue, so "birthday card 45" is safe. */
export function extractPayment(text) {
  if (/\b(?:credit card|loan|card) (?:payment|repayment|bill|debt|instal?ment)\b/i.test(text)) {
    return { method: null, rest: text };
  }
  for (const [method, ...words] of PAYMENT_WORDS) {
    for (const word of words) {
      const w = escapeRegex(word);
      const patterns = [
        new RegExp(`\\s*\\b(?:paid\\s+)?(?:with|by|via|using|on|in|per)\\s+(?:my\\s+|the\\s+)?${w}\\b`, 'i'),
        new RegExp(`(?:^|\\s)${w}\\s*$`, 'i'),
        new RegExp(`^${w}\\b\\s+(?=\\S)`, 'i'),
      ];
      for (const pattern of patterns) {
        const m = text.match(pattern);
        if (!m) continue;
        const rest = squeeze(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`);
        if (rest) return { method, rest };
      }
    }
  }
  return { method: null, rest: text };
}

/** "coffee 45 card": the method straight after the amount. */
function paymentAfterAmount(money) {
  const after = money.after.trim();
  for (const [method, ...words] of PAYMENT_WORDS) {
    for (const word of words) {
      const m = after.match(new RegExp(`^(?:paid\\s+)?${escapeRegex(word)}\\b`, 'i'));
      if (m) return { method, rest: squeeze(`${money.before} ${after.slice(m[0].length)}`) };
    }
  }
  return { method: null, rest: money.rest };
}

export function extractFrequency(text) {
  for (const [regex, build] of FREQUENCY_RULES) {
    const m = text.match(regex);
    if (!m) continue;
    const spec = build(m);
    if (spec.day !== undefined && spec.day !== null && (spec.day < 1 || spec.day > 31)) continue;
    const { keep = '', ...frequency } = spec;
    const rest = `${text.slice(0, m.index)} ${keep} ${text.slice(m.index + m[0].length)}`;
    // "monthly, due the 28th" says it twice.
    return { ...frequency, rest: squeeze(frequency.day ? rest.replace(FREQUENCY_WORDS, ' ') : rest) };
  }
  return null;
}

/**
 * Match a category by its name, label or everyday words.
 * @param {string} text
 * @param {{name:string}[]} custom - the user's own categories
 * @param {{ exact?: boolean, income?: boolean }} options
 */
export function matchCategory(text, custom = [], { exact = false, income = false } = {}) {
  const haystack = normalizeMerchant(text);
  if (!haystack) return null;
  const padded = ` ${haystack} `;
  const singular = w => w.replace(/(?:es|s)$/, '');

  const candidates = [];
  const add = (key, word, weight) => {
    const w = normalizeMerchant(word);
    if (w) candidates.push({ key, w, weight });
  };
  for (const c of custom) add(c.name, c.name.replace(/-/g, ' '), 3);
  for (const c of income ? [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES] : [...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES]) {
    add(c.key, c.key.replace(/-/g, ' '), 2);
    add(c.key, c.label, 2);
    if (!exact || c.words.length) for (const word of c.words) add(c.key, word, 1);
  }

  const direct = candidates
    .filter(c => c.w === haystack || singular(c.w) === singular(haystack))
    .sort((a, b) => b.weight - a.weight)[0];
  if (direct) return direct.key;
  if (exact) return null;

  const inside = candidates
    .filter(c => padded.includes(` ${c.w} `) || padded.includes(` ${c.w}s `))
    .sort((a, b) => b.w.length - a.w.length || b.weight - a.weight)[0];
  return inside?.key || null;
}

function parseSegment(segment, context) {
  const { today, custom } = context;
  let text = ` ${segment} `.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const entry = { type: 'expense', tags: [], note: null };

  text = text.replace(/(^|\s)#([\p{L}\d][\p{L}\d_-]*)/gu, (_, lead, tag) => {
    entry.tags.push(tag.toLowerCase());
    return lead;
  });
  text = text.replace(/\b(?:note|notes)\s*:\s*(.+)$/i, (_, note) => { entry.note = note.trim(); return ''; });
  text = text.replace(/\(([^)]*[a-z][^)]*)\)/i, (_, note) => { entry.note ??= note.trim(); return ' '; });

  const business = /\b(?:for (?:work|business|the business)|work expense|business expense)\b/i;
  entry.isBusiness = business.test(text) || entry.tags.some(t => t === 'business' || t === 'work');
  text = text.replace(business, ' ');

  const frequency = extractFrequency(text);
  if (frequency) {
    const { rest, ...spec } = frequency;
    const first = extractFirstDue(rest, today);
    entry.recurring = { ...spec, ...(first.date && { date: first.date, ...(!spec.day && { day: Number(first.date.slice(8)) }) }) };
    text = first.rest;
  } else {
    const dated = extractDate(text, today);
    entry.date = dated.date;
    text = dated.rest;
  }

  const payment = extractPayment(squeeze(text));
  const withPayment = extractAmount(payment.rest);
  // If removing the payment words also lost the amount, keep the original text.
  const money = withPayment || extractAmount(text);
  if (!money) return null;
  entry.paymentMethod = withPayment ? payment.method : null;
  let rest = money.rest;
  if (!entry.paymentMethod) ({ method: entry.paymentMethod, rest } = paymentAfterAmount(money));

  entry.amount = money.amount;
  entry.currency = money.currency;
  rest = rest.replace(/[!?,;:"]+|\.(?=\s|$)|(?:^|\s)[-–—=+](?=\s|$)/g, ' ');

  if (REFUND_CUES.test(segment)) entry.amount = -entry.amount;
  else if (money.sign === '+' || INCOME_CUES.test(rest)) entry.type = 'income';
  if (money.sign === '-' && entry.amount > 0) entry.type = 'expense';

  // "lunch at Nando's" → merchant after at/from, the rest describes it.
  const income = entry.type === 'income';
  const place = rest.match(/(?:^|\s)(?:at|from|@)\s+(?:the\s+)?(.+?)(?=\s+(?:for|on|with)\s|\s*$)/i);
  const known = findMerchant(rest);
  let merchant = null;
  let description = rest;
  if (place) {
    merchant = findMerchant(place[1])?.name || titleCase(cleanName(place[1]));
    description = squeeze(rest.replace(place[0], ' '));
  } else if (known) {
    merchant = known.name;
    description = removeAlias(rest, known.alias);
  }
  description = cleanName(description);

  const described = matchCategory(description, custom, { income });
  entry.category =
    described
    || (merchant ? findMerchant(merchant, { isName: true })?.category : null)
    || (merchant ? matchCategory(merchant, custom, { income }) : null)
    || null;
  // "lunch at Spar" says what it was; a learned "Spar is groceries" must not win.
  entry.categoryIsExplicit = Boolean(merchant && described);
  // A shop's own category beats a vague word: "woolies food" is groceries.
  if (known && !place && !income && !matchCategory(description, custom, { exact: true })) {
    entry.category = known.category;
    entry.categoryIsExplicit = false;
  }

  entry.merchant = merchant || titleCase(description) || null;
  // "groceries 250 at Spar": the category already says it.
  const saysNothingNew = [merchant, entry.category?.replace(/-/g, ' '), categoryLabel(entry.category)]
    .some(known => known && normalizeMerchant(known) === normalizeMerchant(description));
  if (merchant && description && !entry.note && !saysNothingNew) entry.note = description;
  entry.tags = [...new Set(entry.tags)];
  // "Tell me about the 7 dwarfs" has a number too. Worth a second opinion.
  if (!money.marked && !entry.category && !entry.recurring && description.split(' ').length > 4) entry.unsure = true;
  return entry;
}

function removeAlias(text, alias) {
  const words = alias.split(' ').map(escapeRegex).join("[^a-z0-9]+(?:and[^a-z0-9]+|n[^a-z0-9]+)?");
  const loose = new RegExp(`\\b${words}\\b(?:'?s\\b)?`, 'i');
  const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (loose.test(plain)) return squeeze(plain.replace(loose, ' '));
  // Spelt with an apostrophe or symbol the alias has lost ("nando's").
  const squashed = plain.replace(/['’&]/g, '');
  return loose.test(squashed) ? squeeze(squashed.replace(loose, ' ')) : text;
}

/** Drop filler words from both ends, keep the ones in the middle. */
function cleanName(text) {
  const words = squeeze(text).split(' ').filter(Boolean);
  while (words.length && FILLER.has(words[0].toLowerCase())) words.shift();
  while (words.length && FILLER.has(words[words.length - 1].toLowerCase())) words.pop();
  return words.join(' ').replace(/^[^\p{L}\d]+|[^\p{L}\d)!'+]+$/gu, '').slice(0, 80);
}

function splitSegments(line, today) {
  const parts = line.split(/\s*[,;]\s+|\s+(?:and|&|plus|en)\s+|\s+\+\s+/i).map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) return [line];
  const complete = parts.every(p => {
    const money = extractAmount(extractDate(p, today).rest);
    return money && /\p{L}{2,}/u.test(money.rest);
  });
  if (complete) return parts;

  // "yesterday: coffee 45, lunch 120" or "coffee 45, lunch 120, yesterday"
  const dateOnly = i => {
    const { date, rest } = extractDate(parts[i], today);
    return date && !rest.replace(/[^\p{L}\d]/gu, '');
  };
  if (parts.length > 2 && dateOnly(parts.length - 1)) {
    const head = splitSegments(parts.slice(0, -1).join(', '), today);
    if (head.length > 1) return [...head.slice(0, -1), `${head[head.length - 1]} ${parts[parts.length - 1]}`];
  }
  return [line];
}

/**
 * Parse a message into expenses/income. Returns null when it does not look like
 * one (a question, a command, or no amount).
 *
 * @param {string} text
 * @param {{ today: string, custom?: {name:string}[] }} context
 * @returns {null | Array<{type, amount, currency, merchant, category, categoryIsExplicit, date, paymentMethod, tags, note, isBusiness, recurring, unsure}>}
 *   `unsure` marks a long sentence with a bare number, which may not be an expense at all.
 */
export function parseQuickAdd(text, { today, custom = [] }) {
  const input = String(text || '').trim();
  if (!input || input.length > 600 || looksLikeQuestion(input)) return null;

  const lines = input.split(/\n+/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);

  // A first line (or prefix) that is only a date applies to everything below.
  let sharedDate = null;
  const prefix = lines[0]?.match(/^([^:]{3,30}):\s*(.*)$/);
  if (prefix) {
    const { date, rest } = extractDate(prefix[1], today);
    if (date && !rest.trim()) {
      sharedDate = date;
      if (prefix[2]) lines[0] = prefix[2];
      else lines.shift();
    }
  } else if (lines.length > 1) {
    const { date, rest } = extractDate(lines[0], today);
    if (date && !rest.trim()) { sharedDate = date; lines.shift(); }
  }

  const entries = [];
  for (const line of lines) {
    const segments = splitSegments(line, today);
    const parsed = segments.map(s => parseSegment(s, { today, custom }));
    if (parsed.some(p => !p)) return null;
    // One date at the end of a list belongs to the whole list.
    const dated = parsed.filter(p => p.date);
    if (parsed.length > 1 && dated.length === 1 && (parsed[0].date || parsed[parsed.length - 1].date)) {
      for (const p of parsed) p.date ??= dated[0].date;
    }
    entries.push(...parsed);
  }
  if (!entries.length) return null;
  for (const e of entries) e.date ??= sharedDate || today;
  return entries;
}

/** First due date for a recurring entry, or null when nothing was said about it. */
export function firstDueDate(recurring, today) {
  if (recurring.date) return recurring.date;
  if (recurring.frequency === 'monthly' && recurring.day) return nearestMonthDay(recurring.day, today, true);
  if (recurring.frequency === 'weekly' && recurring.weekday) {
    return extractDate(`this ${recurring.weekday}`, today, { future: true }).date;
  }
  return null;
}
