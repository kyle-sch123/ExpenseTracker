// Reads what somebody sends right after an expense, and that is about it: "20 off", "tip 20",
// "got 300 back", "half was for work", "not split", "and Lebo too". followUps.js does it.

import { withoutSorry } from './corrections.js';
import { PERSON } from './names.js';
import { extractAmount } from './quickAdd.js';

export const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s?(?:%|percent|per\\s?cent))?(?:\\s(?:rands?|bucks|dollars?|euros?|pounds?))?)';
const WE = '(?:(?:i|we)\\s+)?(?:(?:have|also|just|then|still|even|only)\\s+)*';
const THEY = '(?:they|he|she|it|(?:the\\s+)?(?:shop|store|seller|cashier|waiter|waitress|driver|company|restaurant|place|guy|lady))';
const IT = '(?:it|that|this|the\\s+(?:bill|total|slip|price|whole\\s+thing))';
const A = '(?:an?\\s+|the\\s+|my\\s+)?';
const ABOUT_IT = `(?:\\s+(?:(?:on|off|for|from|to|with)\\s+)?${IT})?`;
const TIP = '(?:tip|gratuity|service\\s+(?:charge|fee)|fooi(?:tjie)?)';
const WAITER = '(?:(?:them|him|her|the\\s+\\p{L}+)\\s+)?';
const TO_WAITER = '(?:\\s+(?:for|to)\\s+(?:him|her|them|(?:the\\s+|my\\s+)?(?:waiter|waitress|waitron|driver|barman|barista|barber|hairdresser|staff|guide|guy|lady)))?';
const GIVE = `(?:${WE}(?:gave|left|paid|added|add|put)\\s+${WAITER}|(?:(?:and|plus|with|also|\\+)\\s+)+)?${A}`;
export const VOUCHER = '(?:voucher|coupon|gift\\s?card)';
export const KIND = '(?:(?:student|staff|pensioners?|loyalty|member|birthday|cash|early|bulk|special)\\s+)?';
export const CASH_BACK = 'cash[\\s-]?back';
export const TOOK = '(?:got|get|took|take|drew|withdrew|asked\\s+for|with|and|plus|also|&|\\+|incl\\w*\\.?|of\\s+which)';
const SHARES = { half: 1 / 2, third: 1 / 3, quarter: 1 / 4, fifth: 1 / 5, 'two thirds': 2 / 3, 'three quarters': 3 / 4 };

/** "20", "R20", "20 rand" → an amount, and "10%" → a percentage. */
export function readSum(said = '') {
  const [, percent] = said.match(/^(\d{1,3}(?:[.,]\d+)?)\s?(?:%|percent|per\s?cent)$/i) || [];
  if (percent) return Number(percent.replace(',', '.')) <= 100 ? { percent: Number(percent.replace(',', '.')) } : null;
  const read = extractAmount(said);
  return read && !read.rest && !read.sign ? { amount: read.amount, currency: read.currency } : null;
}

const rule = (pattern, read) => [new RegExp(`^${pattern}$`, 'iu'), read];
/** A rule about an amount, which is in one of the groups of the pattern. */
const sumRule = (kind, pattern, how) => rule(pattern, (...groups) => { const said = readSum(groups.find(Boolean)); return said && { kind, ...said, ...how }; });
/** Whether cash was a part of what was paid, or came on top of it. Undefined when they do not say. */
export const howCash = words => (/incl|of\s+which|of\s+(?:it|that|this)|\b(?:was|is)\b/i.test(words) ? 'in' : /\b(?:and|plus|also)\b|[&+]/i.test(words) ? 'on' : undefined);

const RULES = [
  // Less, or more, than they said.
  sumRule('less', `(?:${WE}(?:got|get|had|received|used)\\s+|${THEY}\\s+gave\\s+(?:me\\s+|us\\s+)?|(?:with|at|for|less|minus)\\s+|(?:${IT}\\s+)?was\\s+)?${A}(?:extra\\s+)?${SUM}\\s+(?:off|less|cheaper|${KIND}discount)(?:\\s+(?:with|for|using)\\s+${A}${VOUCHER})?${ABOUT_IT}`),
  sumRule('less', `(?:${WE}(?:got|get|had|received)\\s+|${THEY}\\s+gave\\s+(?:me\\s+|us\\s+)?|(?:with|less|minus)\\s+)?${A}${KIND}discount\\s+(?:(?:of|was|is)\\s+)?${SUM}(?:\\s+off)?${ABOUT_IT}`),
  sumRule('less', `(?:less|minus|deduct|subtract)\\s+${A}${SUM}(?:\\s+(?:off|discount|${VOUCHER}))?${ABOUT_IT}`),
  sumRule('less', `(?:${THEY}\\s+)?(?:take|took|knock(?:ed)?)\\s+(?:off\\s+${SUM}|${SUM}\\s+off)${ABOUT_IT}`),
  sumRule('less', `(?:${WE}(?:used|had)|with|less|minus)\\s+${A}(?:${SUM}\\s+${VOUCHER}|${VOUCHER}\\s+(?:(?:of|for|worth)\\s+)?${SUM})${ABOUT_IT}`),
  sumRule('more', `(?:(?:${IT}\\s+)?was\\s+|plus\\s+|add\\s+|and\\s+|\\+\\s*)?(?:an(?:other)?\\s+)?${SUM}\\s+(?:more|extra)${ABOUT_IT}`),
  sumRule('more', `(?:plus|add|\\+)\\s*(?:an(?:other)?\\s+)?(?:extra\\s+)?${SUM}${ABOUT_IT}`),
  sumRule('more', `(?:an\\s+)?extra\\s+${SUM}`),

  // A tip that came on top.
  sumRule('tip', `${GIVE}${TIP}\\s*(?:(?:of|:|=)\\s*)?${SUM}(?:${TO_WAITER}${ABOUT_IT})`),
  sumRule('tip', `${GIVE}${SUM}\\s+(?:(?:as|for)\\s+${A})?${TIP}(?:${TO_WAITER}${ABOUT_IT})`),
  sumRule('tip', `${WE}tipped\\s+${WAITER}${SUM}`),
  sumRule('tip', `(?:the\\s+)?${TIP}\\s+(?:was|is)\\s+${SUM}`, { isWas: true }),
  sumRule('tip', `(?:incl\\w*\\.?|(?:only\\s+|just\\s+)?${SUM}(?:\\s+of\\s+${IT})?\\s+(?:was|is))\\s+${A}${TIP}`, { isWas: true }),
  sumRule('tip', `(?:${IT}\\s+)?(?:(?:was|is)\\s+)?incl\\w*\\.?\\s+${A}(?:${SUM}\\s+${TIP}|${TIP}\\s+(?:of\\s+)?${SUM})`, { isWas: true, canBeAll: true }),

  // Cash that came out of the till.
  rule(`((?:${TOOK}\\s+)*)${SUM}\\s+((?:of\\s+${IT}\\s+)?(?:(?:was|is|in|as)\\s+)*)${CASH_BACK}`, (before, sum, after) => { const said = readSum(sum); return said?.amount && { kind: 'cash', ...said, how: howCash(`${before} ${after}`) }; }),
  rule(`((?:${TOOK}\\s+)*)${CASH_BACK}\\s+((?:(?:of|was|is)\\s+)?)${SUM}`, (before, after, sum) => { const said = readSum(sum); return said?.amount && { kind: 'cash', ...said, how: howCash(before) }; }),

  // Money that the shop gave back.
  sumRule('back', `${WE}(?:got|get|received|had)\\s+${SUM}\\s+(?:back|refund(?:ed)?|returned)(?:\\s+(?:from|for|on|to)\\s+(?:${THEY}|them|${IT}))?`),
  sumRule('back', `${THEY}\\s+(?:(?:also|then|just|only)\\s+)*(?:gave|paid|sent)\\s+(?:me\\s+|us\\s+)?(?:back\\s+${SUM}|${SUM}\\s+back)`),
  sumRule('back', `${THEY}\\s+(?:(?:also|then|just|only)\\s+)*(?:refunded|returned|credited)\\s+(?:me\\s+|us\\s+)?${SUM}(?:\\s+back)?`),
  sumRule('back', `(?:${WE}(?:got|get|received|had)\\s+)?${A}(?:partial\\s+)?refund\\s+(?:(?:of|was|is)\\s+)?${SUM}${ABOUT_IT}`),
  sumRule('back', `(?:and\\s+)?${SUM}\\s+(?:(?:was|is|got|came|has|been)\\s+)*(?:refund(?:ed)?|back|returned)${ABOUT_IT}`),
  rule(`${WE}(?:got|get|received|had)\\s+(?:(?:all\\s+)?(?:my|our|the)\\s+money\\s+back|(?:it\\s+)?all\\s+(?:of\\s+it\\s+)?back|everything\\s+back|refunded(?:\\s+for\\s+${IT})?|${A}(?:full\\s+)?refund(?:\\s+(?:for|on)\\s+${IT})?)`, () => ({ kind: 'back', isAll: true })),
  rule(`${A}(?:full\\s+)?refund\\s+(?:for|on|of)\\s+${IT}`, () => ({ kind: 'back', isAll: true })),
  rule(`${THEY}\\s+(?:(?:refunded|reimbursed)\\s+(?:me|us|it|everything)|gave\\s+(?:me\\s+|us\\s+)?(?:my|our|the)\\s+money\\s+back)(?:\\s+(?:in\\s+full|fully|for\\s+${IT}|all\\s+of\\s+it))?`, () => ({ kind: 'back', isAll: true })),
  rule(`(?:(?:${IT}\\s+)?(?:was|got|has\\s+been|is)\\s+)?(?:fully\\s+)?refunded(?:\\s+in\\s+full)?`, () => ({ kind: 'back', isAll: true })),
  rule(`${WE}(?:returned\\s+${IT}|(?:took|brought|sent|gave)\\s+${IT}\\s+back)(?:\\s+to\\s+(?:the\\s+)?(?:shop|store|them))?`, () => ({ kind: 'returned' })),

  // A part of it was for something or somebody else.
  rule(`(?:(only|just)\\s+)?(?:(?:about|around)\\s+)?(?:(?:the|an?|one|another)\\s+)?(?:(${Object.keys(SHARES).join('|')})|${SUM})(\\s+of\\s+${IT})?\\s+(?:was|is|were|are|went|goes)\\s+(?:(?:actually|really|also)\\s+)?(.+)`,
    (only, share, sum, ofIt, words) => {
      const said = share ? { share: SHARES[share.toLowerCase()] } : readSum(sum);
      return said && { kind: 'part', ...said, words, isClear: Boolean(only || share || ofIt || said.percent) };
    }),

  // Who shares it.
  rule(`(?:please\\s+)?(?:(?:undo|remove|cancel|delete|drop|stop|scrap)\\s+(?:(?:the|that|this)\\s+)?(?:split|sharing)|unsplit(?:\\s+${IT})?|(?:(?:${IT}\\s+(?:was|is)|(?:i|we)\\s+(?:did|do|are))\\s+)?(?:not|no|don'?t|do\\s+not|didn'?t)\\s+(?:a\\s+)?(?:split(?:ting)?|shared?)(?:\\s+${IT})?)`, () => ({ kind: 'unsplit' })),
  rule(`${PERSON}\\s*,?\\s+(?:and\\s+)?not\\s+(?:with\\s+)?${PERSON}`, (right, wrong) => ({ kind: 'instead', right, wrong })),
  rule(`not\\s+(?:with\\s+)?${PERSON}\\s*(?:,|\\s+but\\s|\\s+(?=it\\s+was\\s))\\s*(?:(?:it\\s+was|with)\\s+)?${PERSON}`, (wrong, right) => ({ kind: 'instead', right, wrong })),
  rule(`change\\s+${PERSON}\\s+to\\s+${PERSON}`, (wrong, right) => ({ kind: 'instead', right, wrong })),
  rule(`(?:(?:and|also|plus|add|with)\\s+)+(\\p{L}[\\p{L}\\s,&'-]*?)(?:\\s+(?:too|as\\s+well|also|to\\s+(?:the\\s+split|${IT})))?`, names => ({ kind: 'join', names })),
  rule("(\\p{L}[\\p{L}\\s,&'-]*?)\\s+(?:too|as\\s+well|also|(?:was|were)\\s+there\\s+(?:too|as\\s+well|also)|joined(?:\\s+(?:us|too))*)", names => ({ kind: 'join', names })),
];
// The same with a name in it: "100 off the takkies", "returned the shoes", "tip 60 on dinner". What comes out has "it" in that place.
const THE = '(?:(?:the|my|our|that|those|these|this)\\s+)?';
const NAME = "(\\p{L}[\\p{L}\\s'&-]*?)";
const BY_NAME = [
  rule(`(.*\\S)\\s+(on|off|for|from|to)\\s+${THE}${NAME}`, (said, link, name) => ({ name, said: `${said} ${link} it`, link })),
  rule(`(${WE}(?:returned|took|brought|sent|gave)|${THEY}\\s+refunded(?:\\s+(?:me|us))?)\\s+(?:for\\s+)?${THE}${NAME}(\\s+back)?(?:\\s+to\\s+.+)?`, (verb, name, back = '') => ({ name, said: `${verb} it${back}` })),
  rule(`${THE}${NAME}\\s+((?:was|were|got|is|are|has|have)\\s+.+)`, (name, said) => ({ name, said: `it ${said.replace(/^(?:were|are|is)\b/i, 'was')}` })),
  rule(`${THE}${NAME}\\s+((?:also\\s+|then\\s+|just\\s+)*(?:gave|refunded|paid|sent|credited|returned|took|knocked)\\s+.+)`, (name, said) => ({ name, said: `they ${said}` })),
  rule(`${THE}${NAME}\\s+((?:(?:plus|and|with|a)\\s+)*(?:(?:tip|refund|discount)\\s.*|\\S*\\d\\S*\\s*(?:%\\s*|percent\\s+)?(?:off|less|more|extra|cheaper|tip|discount|back|refund(?:ed)?)))`, (name, said) => ({ name, said })),
];
/** Only the patterns, for checks on how fast they are. */
export const FOLLOW_UP_PATTERNS = [...RULES, ...BY_NAME].map(([pattern]) => pattern);

const ONE_PERSON = rule(`(?:(?:it|that|this)(?:'s|\\s+(?:was|is))\\s+)?(?:(?:with|from|to|for)\\s+)?${PERSON}`)[0];
const FORGOT = /^(?:i\s+)?forgot\s+(?:(?:to\s+(?:add|say|mention|include)|about)\s+)?/i;

function tidy(input) {
  if (/^no\s+(?:split|sharing)\b/i.test(input.trim())) return { text: input.trim(), corrects: null }; // this "no" is no answer
  const { plain, corrects } = withoutSorry(input.trim().replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').replace(/(?<![\p{L}\d])(R|[$€£]) (?=\d)/giu, '$1'));
  return { text: plain.replace(FORGOT, ''), corrects };
}

/**
 * What a message says about the expense before it.
 * @returns {null | { kind: string, text: string }} with what its kind needs; `text` says the same without "sorry"
 */
export function parseFollowUp(input) {
  const { text, corrects } = tidy(input);
  if (text.length > 100) return null;
  for (const [pattern, read] of RULES) {
    const m = text.match(pattern);
    const said = m && read(...m.slice(1));
    if (said) return { ...said, text };
  }
  // "Sorry, Lebo", "it was Lebo": who, but only when somebody was named before.
  const [, right] = (corrects || /^(?:it|that)\b/i.test(text)) && text.match(ONE_PERSON) || [];
  return right ? { kind: 'instead', right, text } : null;
}

const COSTS = new Set(['less', 'more', 'tip', 'cash', 'back', 'returned']);
/**
 * The same about something that is mentioned by its name: "100 off the takkies".
 * @returns {{ name: string, said: Object, link?: string }[]} every way to read it; `said` as from parseFollowUp()
 */
export function parseNamedFollowUp(input) {
  const { text } = tidy(input);
  if (text.length > 100) return [];
  return BY_NAME.flatMap(([pattern, read]) => {
    const m = text.match(pattern);
    const { name, said: words, link } = m ? read(...m.slice(1)) : {};
    const said = name && parseFollowUp(words);
    // "100 more for petrol" is another expense.
    return said && COSTS.has(said.kind) && !(said.kind === 'more' && link === 'for') ? [{ name, said, link }] : [];
  });
}
