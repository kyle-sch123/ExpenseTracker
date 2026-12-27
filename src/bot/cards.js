// Chat about a credit card: its limit, the day its statement closes, and what
// has to be paid by when.

import { UserError } from '../utils/errors.js';
import { setSession } from '../services/conversationState.js';
import { listAccounts, updateAccount, withCards } from '../services/accounts.js';
import { findRecurring, isBillFor, listRecurring } from '../services/recurring.js';
import { payCard, startAccount } from './accounts.js';
import { inOwnMoney } from './amounts.js';
import { justNow } from './entries.js';
import { accountLine, cardLines, money } from './messages.js';
import { extractAmount, readBillDay } from './quickAdd.js';

const CARD = /(?<!\p{L})(?:(?:my|the|our)\s+)?(?:credit\s?cards?|kredietkaart|cc)(?:'s)?(?!\p{L})/iu;
const CREDIT = /\bcredit\s+(?:limit|left|available)\b|\bavailable\s+credit\b|\bhow\s+much\s+credit\b/i;

/** The cards that a text is about, and the text without their name. Null when it names none. */
function aboutCards(ctx, text) {
  const cards = ctx.accounts.filter(a => a.kind === 'card');
  for (const card of cards) {
    const name = card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const called = new RegExp(`(?<![\\p{L}\\d])(?:(?:my|the|our)\\s+)?${name}(?:\\s+card)?(?:'s)?(?![\\p{L}\\d])`, 'iu');
    if (called.test(text)) return { cards: [card], rest: text.replace(called, ' ') };
  }
  if (CARD.test(text)) return { cards, rest: text.replace(CARD, ' ') };
  return CREDIT.test(text) ? { cards, rest: text } : null;
}

// ── Settings ─────────────────────────────────────────────────────────────────

const FILLER = "(?:and|is|are|was|it|its|it's|my|the|a|on|of|for|by|before|to|at|day|date|must|be|has|have|been|went|got|with|always|usually|now|new|set|change|update|(?:increas|rais|lower|reduc)ed|up|down|account|cycle|period|en|die|op)";
const LEADING = new RegExp(`^(?:\\s*(?:${FILLER}|[,.;:=&])(?=[\\s\\d]|$))+\\s*`, 'i');
const TRAILING = new RegExp(`(?:\\s*(?:(?<![\\p{L}\\d])${FILLER}|[,.;:=&]))+\\s*$`, 'iu');
const bare = text => text.replace(LEADING, '').replace(TRAILING, '').trim();

// The word that says which one it is, and how to read what comes after it.
const SETTINGS = [
  ['creditLimit', /\b(?:credit\s+)?limi(?:t|et)\b/i, text => { const found = extractAmount(text.replace(/^.*\bfrom\b.+?\bto\b/i, '')); return found && !bare(found.rest) ? { amount: found.amount, currency: found.currency } : null; }],
  ['statementDay', /\b(?:statements?(?:\s+(?:closes?|closing|comes\s+out))?|clos(?:es|ing)|cut[- ]?off|billing)\b/i, readBillDay],
  ['dueDay', /\b(?:(?:payments?\s+(?:is\s+)?)?due|paid|pay(?:able|ments?)?)\b/i, readBillDay],
];

/**
 * "Limit 20000", "closes on the 15th and is due on the 10th".
 * @returns {Object|null} null when it says anything else too, so "limit increase fee 200" stays an expense
 */
function readSettings(text) {
  const found = SETTINGS.map(([key, word, read]) => ({ key, read, at: text.match(word) })).filter(f => f.at).sort((a, b) => a.at.index - b.at.index);
  const before = found.length ? bare(text.slice(0, found[0].at.index)) : '';
  // "5000 limit"
  if (before && found.length === 1 && found[0].key === 'creditLimit' && !bare(text.slice(found[0].at.index + found[0].at[0].length))) {
    const creditLimit = found[0].read(before);
    return creditLimit && { creditLimit };
  }
  if (!found.length || before) return null;
  const settings = {};
  for (const [i, { key, read, at }] of found.entries()) {
    const said = bare(text.slice(at.index + at[0].length, found[i + 1]?.at.index));
    const value = said ? read(said) : null;
    if (said && value === null) return null;
    if (value !== null) settings[key] = value;
  }
  return Object.keys(settings).length ? settings : null;
}

/** What would make it more useful, in the words to send for it. */
function nextStep({ name, dueDay, statementDay, creditLimit }) {
  const card = name.toLowerCase();
  if (!dueDay) return `_By when must you pay it? Send *${card} due on the 10th*, and I remind you in time._`;
  if (!statementDay) return `_When does its statement close? Send *${card} statement on the 15th*, and I leave out what is for the next one._`;
  return creditLimit ? null : `_Send *${card} limit 20000* to see how much of it is left to use._`;
}

/**
 * @param {string[]} ids - of the cards to show
 * @param {{ isNew?: boolean, undo?: boolean }} [options] - undo: the card was added just now, so it can be taken away again
 */
async function showCards(ctx, ids, { isNew = false, undo = false } = {}) {
  const { user, today } = ctx;
  const cards = await withCards((await listAccounts(user)).filter(a => ids.includes(a.id)), today);
  const left = cards.length === 1 ? cards[0].statement?.left : 0;
  return ctx.reply([
    cards.map(card => [accountLine(card, user.currency), ...cardLines(card, ctx)].join('\n   ')).join('\n\n'),
    isNew && cards[0].dueDay && (user.reminders ? '🔔 I will remind you three days before it is due, and again the day before.' : '_Your reminders are off: send *start reminders* to hear from me before it is due._'),
    cards.length === 1 && nextStep(cards[0]),
  ].filter(Boolean).join('\n\n'), [
    undo && { id: `acct:del:${cards[0].id}`, title: '↩️ Undo' },
    left > 0 && { id: `acct:pay:${cards[0].id}:${left}`, title: '✅ I paid that' }, { id: 'cmd:balance', title: '🏦 All accounts' },
  ].filter(Boolean));
}

const oneOf = cards => {
  if (cards.length > 1) throw new UserError(`Which one do you mean: ${cards.map(c => `*${c.name}*`).join(' or ')}?`);
  return cards[0];
};

// "Remind me to pay my credit card on the 10th" asks for what a due day does.
const REMIND = /^(?:please\s+)?(?:remind\s+(?:me|us)|don'?t\s+forget|reminder\s*:?)\s+(?:to\s+|about\s+|of\s+)?/i;

/**
 * Note the limit or the days of a card.
 * @param {Object} [earlier] - settings they sent before saying what they owe on it
 * @returns {Promise<boolean>} false when the text is about something else
 */
async function setCard(ctx, text, earlier) {
  // "My card limit is 20000": only a credit card has one that is worth noting.
  const about = aboutCards(ctx, text.replace(REMIND, '').replace(/^((?:(?:my|our|the)\s+)?)card(?=\s+limit\b)/i, '$1credit card'));
  const said = about && readSettings(about.rest);
  if (!said) return false;
  const settings = { ...earlier, ...said, ...(said.creditLimit && { creditLimit: (await inOwnMoney(ctx, said.creditLimit)).amount }) };
  const card = oneOf(about.cards);
  if (!card) {
    // Someone may have it on their list as a bill. Then that is what is due.
    if (Object.keys(settings).join() === 'dueDay' && await findRecurring(ctx.user, 'credit card').catch(() => true)) return false;
    await setSession(ctx.user.phone, 'card', { settings });
    await ctx.reply('💳 And how much do you owe on your credit card right now? Send the full balance, like *3500*, or *0*.');
    return true;
  }
  await updateAccount(ctx.user, card.id, settings);
  await showCards(ctx, [card.id], { isNew: Boolean(said.dueDay || said.statementDay) });
  const { id, creditLimit, statementDay, dueDay } = card;
  await ctx.done('card', { id, before: { creditLimit, statementDay, dueDay } });
  return true;
}

/** The answer to what they owe on a card they had not mentioned before. */
export async function answerCard(ctx, { settings }, text) {
  const said = extractAmount(text);
  const owed = /^(?:r\s?)?0+(?:[.,]0+)?$|^(?:nothing|nil|zero|none)$/i.test(text) ? 0 : said && !bare(said.rest) ? (await inOwnMoney(ctx, said)).amount : null;
  if (owed === null) return setCard(ctx, text, settings);
  const account = await startAccount(ctx, { kind: 'card', name: 'Credit card', ...settings }, -owed, { quiet: true });
  await showCards(ctx, [account.id], { isNew: true, undo: true });
  return true;
}

// ── Questions ────────────────────────────────────────────────────────────────

const ASKS = /^(?:when|how\s+much|what(?:'?s)?|which|by\s+when|is|show|do|must)\b(?!.*\b(?:spen[dt]|bought|buy|cost)\b).*\b(?:due|pay|paid|clos\w+|statement|limit|credit|left|available|use)\b/i;
const NAMED_ONLY = /^\s*(?:(?:show|pay)\s*)?(?:(?:payment\s+)?due(?:\s+date)?|statement(?:\s+(?:date|balance))?|limit|bill|debt|payment|details|info|left|available|credit)?\s*\??\s*$/i;

async function askedAbout(ctx, text) {
  const about = aboutCards(ctx, text);
  if (!about || !(NAMED_ONLY.test(about.rest.replace(REMIND, '')) || ASKS.test(text.trim()))) return false;
  // Straight after an expense it says how that was paid.
  if (!about.cards.length && !about.rest.trim() && await justNow(ctx)) return false;
  if (!about.cards.length) return ctx.invite("I don't know your credit card yet. Send *balance credit card 3500* with what you owe on it, and I tell you what to pay by when.", 'balance', { name: 'credit card' });
  return showCards(ctx, about.cards.map(c => c.id));
}

/** "Paid my credit card", and not "paid credit card", which is how an expense was paid. */
export const PAID_CARD = /^(?:i\s+)?(?:have\s+)?(?:just\s+)?(?:(?:paid|settled|cleared)\s+(?=.*\b(?:my|the|our|off|bill|statement|balance|in\s+full)\b).*\b(?:credit\s?card|kredietkaart)\b.*|(?:my\s+|the\s+)?credit\s?card\s+(?:is\s+)?(?:paid|settled)(?:\s+off)?)$/i;

/** "Paid my credit card", without an amount: all of the statement. */
async function paidAll(ctx, { 1: text, input }) {
  const about = (!CARD.test(text) || PAID_CARD.test(input)) && aboutCards(ctx, text);
  if (!about || !about.cards.length || bare(about.rest.replace(/\b(?:off|in full|full|all|statement|bill)\b/gi, ' '))) return false;
  if (/\b(?:with|by|using|via|from)\b/i.test(text)) return false; // "paid it with my credit card"
  const card = oneOf(about.cards);
  // Without a day for its statement, its bill tells how much that is.
  if (!card.statementDay && !card.dueDay && (await listRecurring(ctx.user)).some(b => isBillFor(b, card))) return false;
  return payCard(ctx, card.id);
}

/** "Credit card statement 3500" can be what they owe or what they paid. */
async function owedOrPaid(ctx, text) {
  const said = extractAmount(text);
  const about = said && aboutCards(ctx, said.rest);
  if (!about?.cards.length || !/^\s*(?:statement|bill|debt)\s*$/i.test(about.rest)) return false;
  const card = oneOf(about.cards);
  const name = card.name.toLowerCase();
  const { amount } = await inOwnMoney(ctx, said);
  return ctx.refuse(`Is ${money(ctx, amount)} what you still owe on *${card.name}*, or is that what you paid?`, [
    { id: `cmd:balance ${name} ${amount}`.slice(0, 200), title: 'I still owe that' }, { id: `cmd:paid ${amount} on ${name}`.slice(0, 200), title: '✅ I paid that' },
  ]);
}

export const CARD_COMMANDS = [
  [/^(?=.*\d)(?=.*\b(?:statement|bill|debt)\b)(.+)$/i, (ctx, m) => owedOrPaid(ctx, m[1])],
  [/^(?!.*\?)(?=.*\d|.*\b(?:last day|month\s?end|end of)\b)(?=.*\b(?:limi(?:t|et)|statement|clos(?:es|ing)|cut[- ]?off|billing|due|pay\w*|paid)\b).+$/i, (ctx, m) => setCard(ctx, m[0])],
  [/^(?:i\s+)?(?:have\s+)?(?:just\s+)?(?:paid|settled|cleared)\s+(\D+)$/i, paidAll],
  [/^(\D+?)\s+(?:is\s+)?(?:paid|settled)(?:\s+off)?$/i, paidAll],
  [/^\D+$/, (ctx, m) => askedAbout(ctx, m[0])],
];
