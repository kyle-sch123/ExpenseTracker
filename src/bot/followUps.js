// What somebody sends right after an expense, and that is about it: "20 off", "tip 20",
// "got 300 back", "half was for work", "not split", "and Lebo too".

import prisma from '../db.js';
import { matchCategory } from '../config/categories.js';
import { addDays, fromYmd, toYmd } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { cut, listOf } from '../utils/text.js';
import { dropShares, isKnown, nameKey, sharesOf } from '../services/debts.js';
import { ownEntry } from '../services/expenses.js';
import { noteCashBack } from './accounts.js';
import { typed } from './amounts.js';
import { nameOfPlace, readName, readPeople, readPlace, withoutSorry } from './corrections.js';
import { applyChange, applyPatch, askWhatFor, findNamed, askWhichOf, justNow, saveEntries, savedTogether, shareNote, splitDone, splitNote } from './entries.js';
import { entryLine } from './messages.js';
import { PERSON, RELATIVE, canBeName, canPayForMe, inSentence } from './names.js';
import { extractAmount, findAmount, parseQuickAdd } from './quickAdd.js';
import { reverse } from './undo.js';

// ── Reading ──────────────────────────────────────────────────────────────────

const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s?(?:%|percent|per\\s?cent))?(?:\\s(?:rands?|bucks|dollars?|euros?|pounds?))?)';
const WE = '(?:(?:i|we)\\s+)?(?:(?:have|also|just|then|still|even|only)\\s+)*';
const THEY = '(?:they|he|she|it|(?:the\\s+)?(?:shop|store|seller|cashier|waiter|waitress|driver|company|restaurant|place|guy|lady))';
const IT = '(?:it|that|this|the\\s+(?:bill|total|slip|price|whole\\s+thing))';
const A = '(?:an?\\s+|the\\s+|my\\s+)?';
const ABOUT_IT = `(?:\\s+(?:(?:on|off|for|from|to|with)\\s+)?${IT})?`;
const TIP = '(?:tip|gratuity|service\\s+(?:charge|fee)|fooi(?:tjie)?)';
const WAITER = '(?:(?:them|him|her|the\\s+\\p{L}+)\\s+)?';
const TO_WAITER = '(?:\\s+(?:for|to)\\s+(?:him|her|them|(?:the\\s+|my\\s+)?(?:waiter|waitress|waitron|driver|barman|barista|barber|hairdresser|staff|guide|guy|lady)))?';
const GIVE = `(?:${WE}(?:gave|left|paid|added|add|put)\\s+${WAITER}|(?:(?:and|plus|with|also|\\+)\\s+)+)?${A}`;
const VOUCHER = '(?:voucher|coupon|gift\\s?card)';
const KIND = '(?:(?:student|staff|pensioners?|loyalty|member|birthday|cash|early|bulk|special)\\s+)?';
const CASH_BACK = 'cash[\\s-]?back';
const TOOK = '(?:got|get|took|take|drew|withdrew|asked\\s+for|with|and|plus|also|&|\\+|incl\\w*\\.?|of\\s+which)';
const SHARES = { half: 1 / 2, third: 1 / 3, quarter: 1 / 4, fifth: 1 / 5, 'two thirds': 2 / 3, 'three quarters': 3 / 4 };

/** "20", "R20", "20 rand" → an amount, and "10%" → a percentage. */
function readSum(said = '') {
  const [, percent] = said.match(/^(\d{1,3}(?:[.,]\d+)?)\s?(?:%|percent|per\s?cent)$/i) || [];
  if (percent) return Number(percent.replace(',', '.')) <= 100 ? { percent: Number(percent.replace(',', '.')) } : null;
  const read = extractAmount(said);
  return read && !read.rest && !read.sign ? { amount: read.amount, currency: read.currency } : null;
}

const rule = (pattern, read) => [new RegExp(`^${pattern}$`, 'iu'), read];
/** A rule about an amount, which is in one of the groups of the pattern. */
const sumRule = (kind, pattern, how) => rule(pattern, (...groups) => { const said = readSum(groups.find(Boolean)); return said && { kind, ...said, ...how }; });
/** Whether cash was a part of what was paid, or came on top of it. Undefined when they do not say. */
const howCash = words => (/incl|of\s+which|of\s+(?:it|that|this)|\b(?:was|is)\b/i.test(words) ? 'in' : /\b(?:and|plus|also)\b|[&+]/i.test(words) ? 'on' : undefined);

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
  sumRule('tip', `(?:${IT}\\s+)?(?:(?:was|is)\\s+)?incl\\w*\\.?\\s+${A}(?:${SUM}\\s+${TIP}|${TIP}\\s+(?:of\\s+)?${SUM})`, { isWas: true }),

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

// ── Which expense ────────────────────────────────────────────────────────────

/** The expenses it can be about: what they reply to, or what the last message was about. */
async function meantBy(ctx) {
  const together = await savedTogether(ctx);
  return (together.length ? together : [await justNow(ctx)]).filter(e => e?.type === 'expense');
}

const sumOf = entry => Math.abs(entry.total);
/** How much they mean, in the currency of the expense. Null when it is in another one. */
function partOf(entry, { amount, percent, share, currency }, whole = sumOf(entry)) {
  if (percent || share) return round2(whole * (share || percent / 100));
  return currency && currency !== entry.currency ? null : amount;
}

// Where a tip is usual, and where they sell a bit of everything.
const TIPPED = new Set(['dining', 'gas', 'transport', 'personal', 'travel', 'entertainment']);
const MIXED = new Set(['groceries', 'shopping', 'home', 'pharmacy', 'gas', 'other']);

/** Whether it can be about this one. */
function fits(ctx, entry, said) {
  const sum = said.isAll ? sumOf(entry) : partOf(entry, said);
  if (sum === null || (entry.total < 0 && !['less', 'more'].includes(said.kind))) return false; // a refund itself
  if (said.kind === 'tip') return (Boolean(ctx.replyTo) || said.isNamed || TIPPED.has(entry.category)) && (!said.isWas || sum < sumOf(entry));
  if (['less', 'part'].includes(said.kind) || said.how === 'in') return sum < sumOf(entry);
  return said.kind !== 'back' || sum <= sumOf(entry);
}

// ── What it costs, and what for ──────────────────────────────────────────────

/** What an action gives back when the message says the same as other words, which the bot knows already. */
const read = text => (text ? { read: text } : false);
const change = (ctx, entry, patch, { text }) => applyChange(ctx, entry, { action: 'patch', patch }, text);
const shown = (entry, sum = sumOf(entry)) => formatMoney(sum, entry.currency);
const typedSum = (ctx, entry, sum) => typed(ctx, { amount: sum, currency: entry.currency });
const IS_PART = 'part(?: of (?:it|that))?|in(?:side)? (?:it|that)|incl.*';
const IS_TOP = '(?:it (?:is|was) )?(?:on )?top(?: of (?:it|that))?|extra|plus';
const NO_TREAT = '(?:my |a )?(?:treat|gift|present)';

/** "Got 100 back" for a dinner that Sam shares: from Sam, or from the restaurant? */
function askWhoGaveItBack(ctx, entry, { isAll }, { sum, who }) {
  const [one, ...more] = who;
  const shop = isAll
    ? `If you got all of it back from where you bought it, send *delete ${entry.merchant.toLowerCase()}*, and nobody owes you for it either.`
    : 'If it came from where you bought it, what they owe you gets less too.';
  return ctx.ask(`🤔 ${listOf(who)} still ${more.length ? 'pay' : 'pays'} back a part of *${entry.merchant}*. Who gave you ${isAll ? 'your money' : `the *${shown(entry, sum)}*`} back? ${shop}`, [
    ...(more.length ? [] : [{ id: cut(isAll ? `cmd:${one} paid me back` : `cmd:${one} paid me ${typedSum(ctx, entry, sum)}`, 256), title: cut(`🤝 ${one}`, 20).trim(), also: '(?:he|she|they) (?:did|paid).*' }]),
    ...(isAll || sum >= sumOf(entry) ? [] : [{ id: `on:${entry.id}:${typedSum(ctx, entry, sum)} off`, title: '🏪 Where I bought it', also: '(?:the )?(?:shop|store|restaurant|place)(?: did)?|they (?:did|gave).*' }]),
  ]);
}

const ACTIONS = {
  less: (ctx, entry, said) => change(ctx, entry, { total: round2(sumOf(entry) - partOf(entry, said)) }, said),
  more: (ctx, entry, said) => change(ctx, entry, { total: round2(sumOf(entry) + partOf(entry, said)) }, said),

  /** It comes on top. A tip that was there takes the new amount, and "the tip was 60" otherwise says how much of the total it was. */
  tip(ctx, entry, said) {
    const had = Math.abs(entry.tip || 0);
    if (said.isWas && !(had && ['text', 'voice'].includes(entry.source))) {
      return change(ctx, entry, { tip: said.percent ? round2(sumOf(entry) * said.percent / (100 + said.percent)) : partOf(entry, said) }, said);
    }
    const bill = round2(sumOf(entry) - had);
    const tip = partOf(entry, said, bill);
    return change(ctx, entry, { total: round2(bill + tip), tip }, said);
  },

  /** What the shop gave back is an entry of its own, below zero. */
  async back(ctx, entry, said) {
    const sum = said.isAll ? sumOf(entry) : partOf(entry, said);
    const who = [...new Set((await sharesOf(ctx.user, entry.id)).filter(d => !d.settledAt).map(d => d.person))];
    if (who.length) return askWhoGaveItBack(ctx, entry, said, { sum, who });
    const left = round2(sumOf(entry) - sum);
    const { merchant, category, currency, paymentMethod, accountId, isBusiness, tags } = entry;
    return saveEntries(ctx, [{
      type: 'expense', amount: -sum, merchant, category, categoryIsExplicit: true, currency, paymentMethod, accountId, isBusiness, tags, date: ctx.today,
      isPrivate: Boolean(ctx.user.householdId && !entry.householdId),
    }], { note: left ? `You paid ${shown(entry)}, so it cost you *${shown(entry, left)}* in the end.` : 'You got all of it back, so it cost you nothing in the end.' });
  },

  returned: (ctx, entry) => ctx.ask(`↩️ Did you get your money back for *${entry.merchant}* (${shown(entry)})?\n_If it was a part of it, send for example *got ${Math.max(1, Math.round(sumOf(entry) / 2))} back*._`, [
    { id: `on:${entry.id}:got my money back`, title: '✅ Yes, all of it', also: 'all|everything|(?:they )?refunded.*', isYes: true }, { id: 'never-mind', title: 'Not yet', isNo: true },
  ]),

  /** Spar gave cash along with the groceries: that is not spent yet. */
  async cash(ctx, entry, said) {
    const sum = partOf(entry, said);
    const how = said.how || (sum >= sumOf(entry) ? 'on' : null);
    if (how === 'on') return read(`withdrew ${typedSum(ctx, entry, sum)}`);
    if (!how) {
      return ctx.ask(`💵 Are the *${shown(entry, sum)}* in cash a part of the ${shown(entry)}, or did they come on top?`, [
        { id: `on:${entry.id}:incl ${typedSum(ctx, entry, sum)} cash back`, title: '✂️ A part of it', also: IS_PART },
        { id: `on:${entry.id}:plus ${typedSum(ctx, entry, sum)} cash back`, title: '➕ On top', also: IS_TOP },
      ]);
    }
    return applyPatch(ctx, entry.id, { total: Math.sign(entry.total) * round2(sumOf(entry) - sum) }, { also: after => noteCashBack(ctx, after, sum) });
  },

  /** "200 was for airtime", "half was for work", "30% was Sam's". */
  async part(ctx, entry, { words, isClear, text, ...said }) {
    const sum = partOf(entry, said);
    const name = nameOfPlace(words);
    const place = entry.isBusiness && /^(?:personal|private|mine|me|myself|home)$/i.test(name) ? { isBusiness: false } : readPlace(words, ctx.custom);
    const isElsewhere = place && Object.entries(place).some(([key, value]) => entry[key] !== value);
    if (isElsewhere && (isClear || 'isBusiness' in place || MIXED.has(entry.category))) return applyChange(ctx, entry, { action: 'divide', amount: sum, ...place }, text);

    const person = words.trim().replace(/^(?:for|with|by)\s+/i, '').replace(/(?<=\p{L})'s?$/u, ''); // "my brother", and not only "brother"
    const maybe = !place && canPayForMe(person, ctx.today);
    const pays = !place && canBeName(person) && { id: cut(`share:${entry.id}:${round2(sum * Math.abs(entry.homeTotal) / sumOf(entry))}:${inSentence(person)}`, 256), title: '🤝 They pay it back', also: '(?:they|he|she) (?:pays?|owes?) (?:it|me).*' };
    if (pays && (/'s?$/.test(words) || (isClear && maybe) || RELATIVE.test(person) || await isKnown(ctx.user, person))) {
      return ctx.ask(`🤝 ${shown(entry, sum)} of *${entry.merchant}* was for ${inSentence(person)}. Do you get that back?`, [
        { ...pays, title: '🤝 Yes', isYes: true }, { id: 'never-mind', title: '🎁 No, my treat', also: NO_TREAT, isNo: true },
      ]);
    }
    if (isClear) return place ? ctx.reply(`👍 *${entry.merchant}* is there already.\n${entryLine(entry, ctx.user, ctx.today, ctx.custom)}`) : applyChange(ctx, entry, { action: 'unknown-category', name }, text);
    return ctx.ask(`🤔 Is that a part of *${entry.merchant}* (${shown(entry)}), or another expense?`, [
      isElsewhere ? { id: cut(`on:${entry.id}:only ${text}`, 256), title: '✂️ A part of it', also: IS_PART } : { id: 'never-mind', title: '✂️ A part of it', also: IS_PART },
      { id: cut(`log:${name} ${typedSum(ctx, entry, sum)}`, 256), title: '➕ Another one', also: 'another(?: one)?|new' },
      ...(pays && maybe ? [pays] : []),
    ]);
  },
};

/** What to say, or to read in its place, when there is no expense that it can be about. */
function aboutNothing(ctx, said, all) {
  const { kind, amount, percent, currency, text } = said;
  const sum = percent ? `${percent}%` : amount && formatMoney(amount, currency || ctx.user.currency);
  const [entry] = all;
  // What they send next is still about the same expense: "1000 off", "sorry, 100 off".
  const refuse = text => (entry ? ctx.reply(text) : ctx.refuse(text));
  if (kind === 'part') return false;
  if (kind === 'tip' && !percent) return /^tip\b/i.test(text) ? false : read(`tip ${typed(ctx, { amount, currency })}`); // an expense of its own
  if (kind === 'cash') return read(`withdrew ${typed(ctx, { amount, currency })}`);
  if (kind === 'returned' || said.isAll) return ctx.refuse('🤔 Which expense do you mean? Reply to the message about it, or send what came back with the name of the shop, like *refund 300 zara*.');
  if (kind === 'back') return askWhatFor(ctx, { type: 'expense', amount: -amount, currency, date: ctx.today, tags: [] });
  if (all.length === 1 && partOf(entry, said) === null) return refuse(`🤔 *${entry.merchant}* was in ${entry.currency}. Send what you paid in the end, like *it was ${Math.round(sumOf(entry))}*.`);
  if (all.length === 1 && kind === 'less') return refuse(`🤔 ${sum} off leaves nothing of *${entry.merchant}* (${shown(entry)}), so I changed nothing. Did you get all of it back? Send *got my money back*.`);
  if (kind === 'tip') return refuse(`🤔 ${sum} of what? Reply to the message about it, or send for example *dinner 640 tip ${percent}%*.`);
  return refuse(`🤔 ${sum} ${kind === 'less' ? 'off' : 'more on'} what? Reply to the message about it, or send its name and what you paid.`);
}

// ── Who shares it ────────────────────────────────────────────────────────────

const isPerson = async (ctx, name) => canBeName(name) && (RELATIVE.test(name) || await isKnown(ctx.user, name)
  || (canPayForMe(name, ctx.today) && !matchCategory(name, ctx.custom)));
const isOpen = d => !d.isClaim && !d.settledAt;
const isSame = (one, other) => nameKey(one).split(' ')[0] === nameKey(other).split(' ')[0];

/** The words again with another name in them. Null when the old one is not there. */
function withName(said, old, name) {
  const at = said.toLowerCase().indexOf(old.toLowerCase());
  return at < 0 ? null : `${said.slice(0, at)}${name}${said.slice(at + old.length)}`;
}

/** "It was Lebo" after "lent Sam 200": what to read in its place, once the wrong one is off the list. Null when it says something else. */
export async function sameWithPerson(ctx, note, text) {
  const { right, wrong } = parseFollowUp(text) || {};
  if (!right || ctx.replyTo || !note.said || !note.person || (wrong && !isSame(wrong, note.person)) || !(await isPerson(ctx, right))) return null;
  const again = withName(note.said, note.person, inSentence(right));
  return again && await reverse(ctx, note, { quiet: true }) ? again : null;
}

const PEOPLE = {
  async unsplit(ctx, entry) {
    const before = entry ? await sharesOf(ctx.user, entry.id) : [];
    if (!before.some(isOpen)) return ctx.reply(entry ? `👍 Nobody shares *${entry.merchant}*, so all of it counts as yours.` : "🤔 I can't tell which expense you mean. Reply to the message about it.");
    await dropShares(ctx.user, entry.id, { isClaim: false });
    await splitDone(ctx, entry, before);
    return ctx.reply(`👍 No longer split. Nobody owes you for it.\n${entryLine({ ...entry, paidBack: 0, paidBackHome: 0 }, ctx.user, ctx.today, ctx.custom)}`);
  },

  /** "I mean Lebo", "Lebo not Sam": somebody else. */
  async instead(ctx, entry, { right, wrong }) {
    if (!(await isPerson(ctx, right))) return false;
    const shares = entry ? (await sharesOf(ctx.user, entry.id)).filter(d => !d.isClaim) : [];
    const open = shares.filter(isOpen);
    const isWrong = d => (wrong ? isSame(d.person, wrong) : open.length === 1);
    if (!open.some(isWrong)) {
      if (wrong || !open.length) return false;
      return ctx.ask(`🤔 ${inSentence(right)} instead of whom?`, open.slice(0, 3).map(d => ({ id: cut(`on:${entry.id}:${inSentence(right)} not ${d.person}`, 256), title: cut(d.person, 20).trim() })));
    }
    const paid = person => shares.filter(d => d.settledAt && isSame(d.person, person)).reduce((n, d) => n + d.amount, 0);
    const now = open.map(d => (isWrong(d) ? { person: inSentence(right), amount: d.amount } : { person: d.person, amount: round2(d.amount + paid(d.person)) }));
    return ctx.reply(`${entryLine(entry, ctx.user, ctx.today, ctx.custom)}\n\n${await shareNote(ctx, entry, now, { instead: true })}`);
  },

  /** "And Lebo", "Lebo too", after dinner was split with Sam. */
  async join(ctx, entry, { names }) {
    const { people, shares } = readPeople(names, ctx.today);
    const added = people.map(inSentence);
    if (!added.length || shares?.some(s => s.amount) || !(await Promise.all(people.map(name => isPerson(ctx, name)))).every(Boolean)) return false;
    // "Lent Sam 200", "Lebo too": the same again for somebody else.
    if (!ctx.replyTo && ctx.last?.kind === 'debt' && added.length === 1 && ctx.last.said) return read(withName(ctx.last.said, ctx.last.person, added[0]));
    const open = entry ? (await sharesOf(ctx.user, entry.id)).filter(isOpen) : [];
    if (!open.length) return false;
    if (open.some(d => d.amount !== open[0].amount)) return ctx.refuse(`🤔 How much of *${entry.merchant}* does ${added[0]} pay? Send it like *${added[0]}'s part is 100*.`);
    const all = [...open.map(d => d.person), ...added];
    const ways = Math.round(entry.homeTotal / open[0].amount); // more than were named: "split 4 ways with Sam"
    return ctx.reply(`${entryLine(entry, ctx.user, ctx.today, ctx.custom)}\n\n${await splitNote(ctx, entry, all, ways > open.length + 1 ? Math.max(ways, all.length + 1) : all.length + 1)}`);
  },
};

// ── By its name ──────────────────────────────────────────────────────────────

const RECENT_DAYS = 14;
const RETURN_DAYS = 90; // it can take a while until money comes back

/** The expense that has this name. Null when there is none, or when it is somebody who owes them something. */
async function called(ctx, name, { kind }) {
  const { user, today } = ctx;
  const read = readName(name, today);
  if (!read?.name || await isKnown(user, name)) return null;
  const days = ['back', 'returned'].includes(kind) ? RETURN_DAYS : RECENT_DAYS;
  const among = await prisma.receipt.findMany({
    where: { userId: user.id, type: 'expense', total: { gt: 0 }, date: { gte: fromYmd(addDays(today, -days)) } }, orderBy: [{ createdAt: 'desc' }, { date: 'desc' }], take: 300,
  });
  const { entry, by } = await findNamed(ctx, read, { among }) || {};
  return by === 'category' && !(kind === 'tip' && toYmd(entry.date) >= addDays(today, -1)) ? null : entry || null; // "dinner" at Nando's
}

/** "100 off the takkies", "returned the shoes": also when other things came after them. */
async function followNamed(ctx, text, isWanted = () => true) {
  const readings = parseNamedFollowUp(text).filter(({ said }) => isWanted(said));
  for (const { name, said } of readings) {
    const entry = ctx.replyTo ? (await meantBy(ctx))[0] : await called(ctx, name, said);
    if (entry && fits(ctx, entry, { ...said, isNamed: true })) return follow(ctx, entry, said);
  }
  const [first] = readings;
  if (!first || ctx.replyTo) return false;
  const { name, said, link } = first;
  if (said.kind === 'back' && said.amount && /^(?:for|on|off)$/i.test(link || '')) return `refund ${typed(ctx, said)} ${name}`; // "Zara gave me 100 back" says it all
  if (!['less', 'more'].includes(said.kind)) return false;
  await ctx.refuse(`🤔 I can't find *${cut(name, 40)}* in your last expenses, so I changed nothing. Reply to the message about it, or send what you paid in the end, like *${cut(name.toLowerCase(), 40)} 800*.`);
  return true;
}

/** "Returned the takkies" is no debt that was paid back, when they bought takkies. */
export const tryReturned = (ctx, text) => followNamed(ctx, text, said => said.kind === 'returned');

// ── One message ──────────────────────────────────────────────────────────────

/** False: it is about something else. A string: what to read in its place. Otherwise they have their answer. */
const answered = result => (result === false ? false : result?.read || true);
const follow = async (ctx, entry, said) => answered(await { ...ACTIONS, ...PEOPLE }[said.kind](ctx, entry, said));

/**
 * Read a message as something about the expense before it, or about the one they reply to.
 * @returns {Promise<boolean|string>} false when it is about something else. A string is what to read in its place.
 */
export async function tryFollowUp(ctx, text) {
  const said = parseFollowUp(text);
  if (!said) return followNamed(ctx, text);
  const all = await meantBy(ctx);
  if (said.kind in PEOPLE) return follow(ctx, all.at(-1), said);
  const fitting = all.filter(entry => fits(ctx, entry, said));
  if (fitting.length === 1) return follow(ctx, fitting[0], said);
  return answered(await (fitting.length ? askWhichOf(ctx, fitting, said.text, { act: 'on' }) : aboutNothing(ctx, said, all)));
}

/** The same for one expense, when they tapped which one, or how. */
export async function followUpOn(ctx, id, text) {
  const said = parseFollowUp(text);
  return Boolean(said) && follow(ctx, await ownEntry(ctx.user, id), said);
}

const AROUND = `(?:(?:i|we|and|but|with|got|had|used|gave|me|us|they|also|then|an?|the|my|incl\\w*\\.?|after)[\\s,]+)*`;
// "Takkies 900 with 100 off", "takkies 900, 10% discount". "Takkies 900 less 100" says it all, and is worked out in quickAdd.js.
const WITH_DISCOUNT = new RegExp(`^(.*\\d\\S*?)[\\s,;]+(${AROUND})(?:${SUM}\\s+(?:off|cheaper|${KIND}discount|${VOUCHER})|${KIND}(?:discount|${VOUCHER})\\s+(?:(?:of|was)\\s+)?${SUM})$`, 'iu');

/** A price and a discount in one message: was that the price before it, or what they paid? False when it says something else. */
export async function tryDiscount(ctx, text) {
  const m = text.trim().replace(/[.!]+$/, '').match(WITH_DISCOUNT);
  const off = m && !/\b(?:less|minus)\s*$/i.test(m[1]) && readSum(m[3] || m[4]);
  const [entry, ...more] = (off && parseQuickAdd(m[1], ctx)) || [];
  if (!entry?.merchant || more.length || entry.type !== 'expense' || entry.unsure || entry.recurring) return false;
  const paid = round2(off.percent ? entry.amount * (1 - off.percent / 100) : entry.amount - off.amount);
  const { before, after } = findAmount(m[1]) || {};
  if (paid <= 0 || before === undefined || (off.currency && off.currency !== (entry.currency || ctx.user.currency))) return false;
  const said = [`${before}${typed(ctx, { amount: paid, currency: entry.currency })}${after}`, m[1]];
  if (/incl|after/i.test(m[2]) || said.some(words => words.length > 250)) { await saveEntries(ctx, [entry]); return true; }
  const [reduced, full] = [paid, entry.amount].map(amount => formatMoney(amount, entry.currency || ctx.user.currency));
  const what = text.match(new RegExp(VOUCHER, 'i'))?.[0].toLowerCase() || 'discount';
  await ctx.refuse(`🤔 *${entry.merchant}*: did you pay *${reduced}*, or was *${full}* the price with the ${what} already off?`, [
    { id: `log:${said[0]}`, title: reduced, also: '(?:less|minus|without|after) .*' }, { id: `log:${said[1]}`, title: full, also: 'already.*|(?:the )?full(?: price)?' },
  ]);
  return true;
}

// "Spar 850 incl 200 cash back", "checkers 650 and 200 cash back".
const WITH_CASH = new RegExp(`^(.*\\d\\S*)((?:[\\s,;]+(?:i|we|${TOOK})(?=[\\s,;]))*)[\\s,;]+(?:${SUM}\\s+(?:(?:was|is|in)\\s+)*${CASH_BACK}|${CASH_BACK}\\s+(?:(?:of|was)\\s+)?${SUM})$`, 'iu');

/** Shopping and cash from the same till, in one message. False when it says something else. */
export async function tryCashBack(ctx, text) {
  const m = text.trim().replace(/[.!]+$/, '').match(WITH_CASH);
  const cash = m && readSum(m[3] || m[4]);
  const [entry, ...more] = (cash?.amount && parseQuickAdd(m[1], ctx)) || [];
  if (!entry?.merchant || more.length || entry.type !== 'expense' || entry.unsure || entry.recurring || (cash.currency && cash.currency !== (entry.currency || ctx.user.currency))) return false;
  const how = howCash(m[2]) || (cash.amount >= entry.amount ? 'on' : null);
  const [all, part] = [entry.amount, cash.amount].map(amount => formatMoney(amount, entry.currency || ctx.user.currency));
  if (!how) {
    await ctx.refuse(`💵 *${entry.merchant}*: are the ${part} in cash a part of the *${all}*, or did they come on top?`, [
      { id: cut(`say:${m[1]} incl ${cash.amount} cash back`, 256), title: '✂️ A part of it', also: IS_PART },
      { id: cut(`say:${m[1]} plus ${cash.amount} cash back`, 256), title: '➕ On top', also: IS_TOP },
    ]);
    return true;
  }
  if (how === 'in' && cash.amount >= entry.amount) return false;
  await saveEntries(ctx, [{ ...entry, amount: how === 'in' ? round2(entry.amount - cash.amount) : entry.amount }], { share: saved => noteCashBack(ctx, saved, cash.amount).then(({ text: note }) => note) });
  return true;
}
