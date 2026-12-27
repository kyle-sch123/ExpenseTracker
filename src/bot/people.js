// Chat about money between people: splitting a bill, lending, and what an
// employer, client or medical aid pays back.

import prisma from '../db.js';
import { matchCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { inOwnMoney, typed } from './amounts.js';
import { readPeople } from './corrections.js';
import { extractAmount, parseQuickAdd, paymentMethod } from './quickAdd.js';
import { formatDay } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { cut, listOf } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import { addDebt, asListed, isCalled, nameKey, openDebts, openWith, openWithAny, openWithUser } from '../services/debts.js';
import { denyPayment, openQuestions, owedAtHome, repayAtHome, settleWith } from '../services/repayments.js';
import { accountNote, saveEntries } from './entries.js';
import { clean, money, plural } from './messages.js';

// Words after a name that are no surname: "paid Sam cash 50", "Sam still owes me 50".
const NO_SURNAME = 'r|zar|rands?|has|have|had|is|was|still|also|just|already|finally|now|only|again|another|extra|about|exactly|all|everything|half|the|an?|his|her|their|my|our|back|for|from|to|on|off|of|in|via|by|with|at|and|or|cash|eft|card|today|yesterday|tonight|this|that|it|me|us|him|them|owes?|paid|gave|sent|(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const NAME = "[\\p{L}][\\p{L}'-]*";
/** "Sam", "Sam Jones", "Jan van der Merwe", "Mom's friend". */
export const FULL_NAME = `${NAME}(?:\\s(?!(?:${NO_SURNAME})(?![\\p{L}'-]))(?:(?:janse|van|von|den|der|de|du|le|la|di|da)\\s)*${NAME})?`;
const PERSON = `((?:my|the|our)\\s+${FULL_NAME}|${FULL_NAME})`;
const NOT_A_PERSON = new RegExp(`^(?:${[
  'me|us|i|we|you|he|she|they|it|him|her|them|someone|somebody|everyone|nobody|who|what|which|when|where|why|how',
  'a|an|this|that|these|those|some|all|both|half|money|rent|cash|total|everything|nothing',
  'today|tonight|tomorrow|yesterday|last|next|(?:mon|tues|wednes|thurs|fri|satur|sun)day|now|then|earlier|later|recently|again|once|twice|always|never',
  'for|back|and|so|if|ok|okay|yes|no|not|just|also|already|still|finally|only|even|actually|accidentally|probably|maybe|please|plus|sorry',
  'have|had|did|does|do|is|are|was|should|must|could|would|will|can',
].join('|')})\\b|^(?:my|the|our)(?:\\s+(?:money|rent|cash|bill|rest|car))?$`, 'i');
const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*)';
const I = '(?:(?:i|we)\\s+)?(?:(?:have|had|just|also|already|then|still)\\s+)*';
const THEY = `${PERSON}\\s+(?:(?:has|have|still|also|just|already|finally|now|only)\\s+)*`;
const PAID = "(?:paid|repaid|gave|sent|returned|transferred|eft(?:'?d|ed)?)";
const ALL = '(?:\\s+(?:in\\s+full|everything|it\\s+all|all(?:\\s+of\\s+it)?|the\\s+(?:lot|rest|full\\s+amount)))?';

/** "You owe Sam R 200.00 (Dinner)", for what a housemate wrote down. */
function theirLine(ctx, { person, amount, waiting, entries }) {
  const about = [...new Set(entries.map(e => e.note))];
  return `You owe *${person}* ${money(ctx, amount)} (${listOf(about.length > 3 ? [...about.slice(0, 2), `${about.length - 2} more`] : about)})${
    waiting ? `. You paid ${waiting < amount ? `${money(ctx, waiting)} of it` : 'it'}, once ${person} confirms that` : ''}`;
}

async function owed(ctx) {
  const [people, atHome, questions] = await Promise.all([openDebts(ctx.user), owedAtHome(ctx.user), openQuestions(ctx.user)]);
  const toPay = atHome.find(p => p.waiting < p.amount)?.person;
  const theirs = atHome.length > 0 && `👪 *Noted by your household*\n${atHome.map(p => `• ${theirLine(ctx, p)}`).join('\n')}${
    toPay ? `\n_Send *paid ${toPay.split(' ')[0]}* once you did. It is off this list when ${toPay} confirms it._` : ''}`;
  if (!people.length) return ctx.reply(theirs || '🤝 Nobody owes anybody. Reply *split with Sam* to an expense, or send *lent Sam 200*.');
  const line = p => (p.amount > 0 ? `• *${p.person}* owes you ${money(ctx, p.amount)}` : p.amount < 0 ? `• You owe *${p.person}* ${money(ctx, -p.amount)}` : `• You and *${p.person}* are even`);
  const net = round2(people.reduce((n, p) => n + p.amount, 0));
  // A question may have been missed. One that was not sent yet follows by itself.
  const asked = questions.filter(q => q.isSent).map(q => ({ ...q, person: people.find(p => p.housemate === q.from && p.amount > 0)?.person })).find(q => q.person);
  return ctx.reply([
    '🤝 *Who owes what*', people.map(line).join('\n'),
    `${net >= 0 ? `Together you get back ${money(ctx, net)}` : `Together you still owe ${money(ctx, -net)}`}\n_Send *settle ${people[0].person}* once it is paid._`,
    theirs,
    asked && `❓ ${asked.person} says they paid you back *${money(ctx, asked.amount)}*. Did you get it?`,
  ].filter(Boolean).join('\n\n'), asked && [{ id: asked.id, title: '✅ Yes, tick it off' }, { id: `un${asked.id}`, title: '❌ No' }]);
}

const thingIn = words => (words || '').replace(/^(?:(?:the|my|our|his|her|their|an?)\s+)+/i, '');

/**
 * "Paid Sam 300 for the tyres" buys something from Sam, whatever is open with them. "Paid Sam 300 for dinner"
 * does not when dinner is what is open, or exactly R 300.
 * @param {boolean} [bySum] - whether the right amount is enough
 */
function paysFor({ user }, text, { amount, entries }, bySum = true) {
  if (!/\bfor\b/i.test(text)) return true;
  const said = bySum && extractAmount(text);
  const isSum = said && (!said.currency || said.currency === user.currency) && [amount, ...entries.map(e => e.amount)].some(n => Math.abs(n) === said.amount);
  const what = text.match(/\bfor\s+(.+)$/i)?.[1];
  const [thing, ...notes] = [what, ...entries.map(e => e.note)].map(words => `${merchantKey(thingIn(words))} `);
  return isSum || Boolean(thing.trim() && notes.some(note => note.trim() && (note.startsWith(thing) || thing.startsWith(note))));
}

// "Another 200", "200 again": not the payment they told us about before.
const ANOTHER = /\b(?:another|again|extra)\b/i;

/** "Paid Sam 200", when that is on Sam's list and not on theirs. It is no new spending, because Sam's expense counted in full. */
async function paidAtHome(ctx, name, text) {
  const open = (await owedAtHome(ctx.user)).find(p => isCalled(p.person, name));
  if (open && !paysFor(ctx, text, open)) return false;
  const said = extractAmount(text);
  const { amount, note } = said ? await inOwnMoney(ctx, said) : {};
  const repaid = await repayAtHome(ctx.user, open?.userId || name, amount, { isAnother: ANOTHER.test(text) });
  if (!repaid) return false;
  const { state, person, paid, transfer, undo } = repaid;
  const another = amount && state !== 'asked' && { id: `cmd:paid ${person} another ${amount}`, title: '➕ Another payment' };
  if (state === 'known') {
    if (ctx.last) await setSession(ctx.user.phone, 'done', ctx.last); // "undo" still means the first time they said it
    return ctx.reply(`👍 You told me that already: ${money(ctx, paid)} paid back to ${person}, who still has to tick it off.`, another && [another]);
  }
  await ctx.done('settle', { person, payment: undo, transfers: idsOf(transfer) });
  return ctx.reply([[...repaidLines(ctx, repaid), note].filter(Boolean).join('\n'), await accountNote(ctx.user, [transfer?.fromId])].filter(Boolean).join('\n\n'),
    [another, ...spentButton(repaid)].filter(Boolean));
}

const idsOf = (...rows) => rows.filter(Boolean).map(row => row.id);

/** What to say about money that went back to a housemate. */
function repaidLines(ctx, { state, person, about, paid, over }) {
  const because = about.length ? `, because ${about.length === 1 ? `${about[0]} counted` : 'those expenses counted'} already` : '';
  return [
    paid > 0 && `🤝 Noted: *${money(ctx, paid)}* paid back to ${person}${state === 'ticked' ? ', who has ticked it off' : ''}. It is no new spending${because}.${state === 'asked' ? ` I will ask ${person} to tick it off.` : ''}`,
    over > 0 && (paid > 0 ? `\nThat is *${money(ctx, over)} more* than was open. What is it?` : `🤝 Nothing more is open with ${person}, so what were the *${money(ctx, over)}* for?`),
  ].filter(Boolean);
}
const spentButton = ({ over, person }) => (over > 0 ? [{ id: `count:out:${over}:${person}`, title: '💸 Count as spent' }] : []);

/** "Did you get it?" "Yes": a housemate paid back. */
export async function gotBack(ctx, question) {
  const [, payer, amount] = question.split(':');
  const open = await openWithUser(ctx.user, payer);
  const stillOwes = open?.amount > 0;
  if (stillOwes && await settle(ctx, open.person, amount, 1, { question })) return;
  await ctx.reply(stillOwes ? `👍 That one is ticked off already, or taken back. ${open.person} still owes you *${money(ctx, open.amount)}*.` : '👍 That is not open any more, so there is nothing to tick off.');
}

/** "No": it did not come, or it was another amount. */
export async function notGotBack(ctx, question) {
  const name = await denyPayment(ctx.user, question);
  await ctx.reply(name ? `👍 It stays on the list, and I will tell ${name}. Was it another amount? Send for example *${name.split(' ')[0]} paid 150*.` : '👍 You answered that one already, or it was taken back.');
}

/** What an employer, client or medical aid still has to pay back. */
async function claims(ctx) {
  const people = (await openDebts(ctx.user))
    .map(p => ({ ...p, open: p.entries.filter(e => e.isClaim) })).filter(p => p.open.length)
    .map(p => ({ ...p, sum: round2(p.open.reduce((n, e) => n + e.amount, 0)), since: p.open.map(e => e.day).sort()[0] }))
    .sort((a, b) => b.sum - a.sum);
  if (!people.length) return ctx.reply('🧾 Nothing to claim back. When an employer, client or medical aid pays for something, reply *claim from Acme* to it. It then no longer counts as your spending.');
  return ctx.reply([
    `🧾 *Still to be paid back: ${money(ctx, people.reduce((n, p) => n + p.sum, 0))}*`,
    people.map(p => `• *${p.person}*: ${money(ctx, p.sum)} for ${plural(p.open.length, 'expense')}, since ${formatDay(p.since, { today: ctx.today })}`).join('\n'),
    `_Send *${people[0].person} paid* once the money is in._`,
  ].join('\n\n'), people.map(p => ({ id: `cmd:report claim ${p.person}`, title: cut(`📄 ${p.person}`, 20).trim() }))
    .filter((button, i, all) => all.findIndex(b => b.title === button.title) === i).slice(0, 3));
}

/** @param {{ sign: number, moves?: boolean }} how - sign 1: they owe me. `moves`: the money changed hands just now. */
async function debt(ctx, person, text, { sign, moves = false }) {
  const said = extractAmount(text);
  if (!said || !person || NOT_A_PERSON.test(person)) return false;
  const note = clean(said.rest).replace(/^for\s+/i, '');
  const { amount, note: rate } = await inOwnMoney(ctx, said);
  const [name] = await asListed(ctx.user, [person]);
  const { transfer, ...created } = await addDebt(ctx.user, { person: name, amount: sign * amount, note, moved: moves });
  await ctx.done('debt', { id: created.id, transfer: transfer?.id });
  const total = (await openWith(ctx.user, created.person))?.amount || 0;
  const balances = await accountNote(ctx.user, [transfer?.fromId, transfer?.toId]);
  const open = total > 0 ? `${created.person} owes you *${money(ctx, total)}*.` : total < 0 ? `You owe ${created.person} *${money(ctx, -total)}*.` : `You and ${created.person} are even.`;
  return ctx.reply([`🤝 Noted${note ? `: ${note}` : ''}. ${open}${rate ? `\n${rate}` : ''}`, balances].filter(Boolean).join('\n\n'));
}

// What can stand around the word "loan" itself.
const LOAN = /^(?:(?:an?|the|my|new|small|big|personal|cash|short[- ]term|pay\s?day|home|car|student|study|business|bridging)\s+)*loan(?:\s+(?:of|for))*(?:\s+for\s+(.+))?$/i;

/** "Got a loan of 5000 from Capitec": it has to go back, so it is neither income nor spending. */
async function tookLoan(ctx, text) {
  const from = text.match(/\s(?:from|with|at)\s+(.+?)(?=\s+for\s|\s+(?:of\s+)?r?\s?\d|\s*$)/i);
  const said = extractAmount(from ? text.replace(from[0], ' ') : text);
  const what = said && clean(said.rest).replace(/\s+/g, ' ');
  const about = what?.match(LOAN);
  if (!about) return false;
  const kind = what.match(/\b(home|car|student|study|business)\s+loan\b/i)?.[1].toLowerCase();
  const note = `${kind ? `${kind} ` : ''}loan${about[1] ? ` for ${about[1]}` : ''}`;
  const lender = from && clean(from[1]).replace(/^(?:the|my)\s+(?=\p{L})/iu, '');
  if (lender) return debt(ctx, lender.replace(/^\p{Ll}/u, c => c.toUpperCase()), `${typed(ctx, said)} ${note}`, { sign: -1, moves: true });
  await setSession(ctx.user.phone, 'lender', { text: `${typed(ctx, said)} ${note}` });
  return ctx.reply(`Who is the loan of *${formatMoney(said.amount, said.currency || ctx.user.currency)}* from? For example *Capitec* or *my brother*. It has to go back, so I won't count it as income.`);
}

/** The answer to that. Returns false when it is no name. */
export async function answerLender(ctx, { text }, who) {
  const lender = clean(who).replace(/^(?:from|the)\s+/i, '').replace(/^\p{Ll}/u, c => c.toUpperCase());
  return (await debt(ctx, lender, text, { sign: -1, moves: true })) !== false;
}

const IS_LOAN = /^(?:\S+ )?loan\b/i;

/** "Paid 500 on my loan", when the only loan I know of is money they owe somebody. "My car loan" has to be called that. */
async function paidLoan(ctx, text, kind = '') {
  const isMeant = ({ person, entries }) => !kind || /^(?:personal|cash|bank|small|big|new|old)$/i.test(kind)
    || [person, ...entries.map(e => e.note || '')].some(words => ` ${nameKey(words)} `.includes(` ${nameKey(kind)} `));
  const loans = (await openDebts(ctx.user)).filter(p => p.amount < 0 && p.entries.some(e => IS_LOAN.test(e.note || '')) && isMeant(p));
  return loans.length === 1 ? settle(ctx, loans[0].person, text, -1) : false;
}

/** "Jan paid 100", while two people called Jan have something open. */
async function askWho(ctx, said, people) {
  const text = ctx.said || '';
  const at = text.toLowerCase().indexOf(said.toLowerCase());
  await ctx.refuse(`🤔 Which ${thingIn(said).replace(/^\p{Ll}/u, c => c.toUpperCase())}? You have something open with ${listOf(people.map(p => `*${p.person}*`))}.`,
    at < 0 ? undefined : people.slice(0, 3).map(p => ({ id: cut(`cmd:${text.slice(0, at)}${p.person}${text.slice(at + said.length)}`, 256), title: cut(p.person, 20).trim() })));
  return true;
}

/**
 * @param {number} direction - 1: they paid me, so it only settles what they owe me.
 *   -1: I paid them, so it only settles what I owe them. 0: "settle Sam", either way.
 * @param {{ bySum?: boolean, question?: string }} [options] - see paysFor(); `question` when this is the answer to one
 */
async function settle(ctx, person, words = '', direction = 0, { bySum = true, question } = {}) {
  const isFor = p => (!direction || Math.sign(p.amount) === direction) && paysFor(ctx, words, p, bySum);
  const open = await openWithAny(ctx.user, person);
  const [mine, ...others] = open.length > 1 ? open.filter(isFor) : open;
  if (others.length) return askWho(ctx, person, [mine, ...others]);
  if (!mine || (direction && Math.sign(mine.amount) !== direction)) return direction <= 0 && paidAtHome(ctx, person, words);
  const said = extractAmount(words);
  const { amount, note } = said ? await inOwnMoney(ctx, said) : {};
  const due = Math.abs(mine.amount);

  // A housemate can have a list of their own. The money is for the one it fits best, and what is left of it for the other.
  const theirs = mine.amount < 0 && mine.housemate ? (await owedAtHome(ctx.user)).find(p => p.userId === mine.housemate) : null;
  const fit = list => (paysFor(ctx, words, list, false) ? 1 : 0) + (Math.abs(list.amount) === amount ? 2 : 0);
  if (theirs && fit(theirs) > fit(mine)) return paidAtHome(ctx, person, words);
  if (!isFor(mine)) return false;
  const isMore = theirs && (!amount || amount > due);
  const settled = await settleWith(ctx.user, mine.person, isMore ? due : amount, question);
  if (!settled) return false;
  const more = isMore ? await repayAtHome(ctx.user, theirs.userId, amount && round2(amount - due), { isAnother: ANOTHER.test(words) }) : null;

  const { person: who, theyPaid, left, over, undo, transfer } = settled;
  await ctx.done('settle', { person: who, undo, payment: more?.undo, transfers: idsOf(transfer, more?.transfer) });
  const balances = await accountNote(ctx.user, [transfer?.fromId, transfer?.toId]);
  // "I owe Kim 100 for lunch" was noted, and is no expense by itself.
  const [bought, ...rest] = new Set(theyPaid || over ? [] : mine.entries.map(e => (e.receiptId ? '' : thingIn(e.note))));
  const isBought = bought && !rest.length && !IS_LOAN.test(bought);
  const about = more?.state === 'asked' ? 'What you noted yourself is settled' : `All settled with ${who}`;
  return ctx.reply([
    `${left ? `✅ Noted ${money(ctx, settled.settled)}. Still open with ${who}: ${money(ctx, left)}.` : `✅ ${about} (${money(ctx, settled.settled)}).`}${note ? `\n${note}` : ''}`,
    more?.state === 'asked' && repaidLines(ctx, more).join('\n'),
    over && `That is *${money(ctx, over)} more* than was open. What is it?`,
    isBought && `_Did you log ${bought} already? If not, add it._`,
    balances,
  ].filter(Boolean).join('\n\n'), [
    ...(isBought ? [{ id: cut(`count:out:${settled.settled}:${bought.charAt(0).toUpperCase()}${bought.slice(1)}`, 256), title: '💸 Count as spent' }] : []),
    ...(over ? [
      { id: `cmd:${theyPaid ? `i owe ${who}` : `${who} owes me`} ${over}`, title: theyPaid ? '🤝 I owe it back' : '🤝 They owe it back' },
      { id: `count:${theyPaid ? 'in' : 'out'}:${over}:${who}`, title: theyPaid ? '💰 Money received' : '💸 Count as spent' },
    ] : []),
    ...(more && !isBought ? spentButton(more) : []),
  ]);
}

/** "The medical aid paid 600 back", while nothing is open with them. */
async function paidBack(ctx, person, text) {
  // A shop that pays back is a refund.
  if (NOT_A_PERSON.test(person) || findMerchant(person, { isName: true })) return false;
  const [entry, ...more] = parseQuickAdd(`received from ${person} ${text}`, ctx) || [];
  if (entry?.type !== 'income' || !entry.merchant || more.length) return false;
  return saveEntries(ctx, [entry], { note: `I had nothing open with ${entry.merchant}, so it counts as money received.` });
}

/** What "Sam paid 150 for lunch" is about, if a person paid. A shop or a bank card pays for nobody. */
function paidBy(ctx, person, text) {
  if (NOT_A_PERSON.test(person) || findMerchant(person, { isName: true }) || paymentMethod(person)) return null;
  const [first, ...more] = parseQuickAdd(text, ctx) || [];
  if (!first || [first, ...more].some(e => e.type !== 'expense' || e.currency !== first.currency)) return null;
  const what = more.length ? listOf([first, ...more].map(e => e.merchant.toLowerCase())) : thingIn(clean(extractAmount(text)?.rest || '').replace(/^for\s+/i, ''));
  return {
    name: /^(?:my|the|our)\s/i.test(person) ? person.toLowerCase() : person.charAt(0).toUpperCase() + person.slice(1), what: cut(what, 100).trim() || 'shared expense', isOne: !more.length,
    currency: first.currency, amount: round2(more.reduce((n, e) => n + e.amount, first.amount)),
  };
}

/** "Sam paid for lunch 150" could be read two ways, so it asks. */
function paidForMe(ctx, person, text) {
  const isSomeone = /^(?:he|she|they|someone|somebody)$/i.test(person);
  const paid = paidBy(ctx, isSomeone ? 'Sam' : person, text);
  if (!paid) return false;
  if (isSomeone) {
    return ctx.refuse(`🤝 Who paid? If they paid for you, send for example *I owe Sam ${typed(ctx, paid)} for ${paid.what}*.\nIf it was your own money, just send *${paid.what} ${typed(ctx, paid)}*.`);
  }
  const [owed, own] = [`I owe ${paid.name} ${typed(ctx, paid)} for ${paid.what}`, paid.isOne ? `${paid.what} ${typed(ctx, paid)}` : cut(text, 250)];
  return ctx.refuse(`🤝 If ${paid.name} paid for you, send *${owed}*.\nIf it was your own money, just send *${own}*.`, [
    { id: `cmd:${owed}`, title: '🤝 I owe it back' }, { id: `log:${own}`, title: '💸 My own money' },
  ]);
}

/** "Sam and I paid 300 for dinner": who put the money down decides who owes what. */
function paidTogether(ctx, person, text) {
  const paid = paidBy(ctx, person, text);
  if (!paid?.isOne) return false;
  const { name, what } = paid;
  const half = typed(ctx, { ...paid, amount: round2(paid.amount / 2) });
  return ctx.refuse(`🤝 ${formatMoney(paid.amount, paid.currency || ctx.user.currency)} for ${what}: did you each pay half, or did you or ${name} pay all of it?`, [
    { id: `log:${what} ${half}`, title: '💸 Half each' },
    { id: `cmd:${what} ${typed(ctx, paid)} split with ${name}`, title: '🤝 I paid it all' },
    { id: `cmd:I owe ${name} ${half} for ${what}`, title: '🤝 They paid it all' },
  ]);
}

// ── Splitting a new expense ──────────────────────────────────────────────────

/** The one expense in "split 300 pizza with Sam". */
function sharedExpense(ctx, what) {
  const parsed = parseQuickAdd(what.replace(/\b(?:the\s+)?bill\b/i, ' '), ctx);
  if (!parsed || parsed.length !== 1) return null;
  const [entry] = parsed;
  entry.merchant ||= 'Shared expense';
  return entry;
}

/** @param {string} names - "Sam and Alex", "2 housemates", or with `between` also "3 people", who are then everyone */
async function splitNew(ctx, expense, names, { between = false } = {}) {
  // A head count: the names come after.
  const count = names.match(/^(\d{1,2})(\s+(?:other\s+|of\s+)?\p{L}+)?$/u);
  if (count) return between || count[2] ? splitWays(ctx, expense, Number(count[1]) + (between ? 0 : 1)) : false;
  const { people, about, what } = readPeople(names, ctx.today);
  const first = sharedExpense(ctx, `${expense} ${about}`);
  if (!first || !people.length || people.some(name => /\d/.test(name))) return false;
  if (what && first.merchant === 'Shared expense') first.merchant = what.charAt(0).toUpperCase() + what.slice(1);
  first.category ||= matchCategory(first.merchant, ctx.custom);
  return saveEntries(ctx, [first], { people });
}

/** "split 300 3 ways": save it, then ask who the others are. */
async function splitWays(ctx, what, ways) {
  const first = ways >= 2 && ways <= 50 ? sharedExpense(ctx, what) : null;
  if (!first) return false;
  await saveEntries(ctx, [first]);
  const saved = await prisma.receipt.findFirst({ where: { userId: ctx.user.id }, orderBy: { createdAt: 'desc' } });
  await setSession(ctx.user.phone, 'split', { id: saved.id, ways });
  return ctx.reply(`🤝 Split ${ways} ways, so ${money(ctx, round2(saved.homeTotal / ways))} each. Who with? Send the names, like *Sam and Alex*.`);
}

// ── The list ─────────────────────────────────────────────────────────────────

const people = (pattern, handler) => [new RegExp(`^${pattern}$`, 'iu'), handler];

export const PEOPLE_COMMANDS = [
  [/^(?:owed|debts?|ious?|who owes(?: me| what)?|(?:what|how much) do i owe(?: \S+){0,3}|(?:how much |what )?(?:does|do) \S+(?: \S+)? owe (?:me|us)|do i owe(?: \S+){0,3})\??$/i, owed],
  [/^(?:(?:show\s+)?(?:my\s+|open\s+)*(?:claims?|reimbursements?)|what can i claim(?: back)?|who pays? me back)\??$/i, claims],
  people(`${I}(?:lent|loaned|borrowed out)\\s+${PERSON}\\s+(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1, moves: true })),
  people(`${I}(?:lent|loaned)\\s+${SUM}\\s+to\\s+${PERSON}(?:\\s+(for\\s.+))?`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: 1, moves: true })),
  people(`${THEY}owes\\s+me\\s+(.+)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1 })),
  people(`${I}borrowed\\s+${SUM}\\s+from\\s+${PERSON}(?:\\s+(for\\s.+))?`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: -1, moves: true })),
  [/^(?:i\s+|we\s+)?(?:have\s+|just\s+)*(?:got|get|take|took|taken|receive|received)\s+(?:out\s+)?((?=.*\d)(?=.*\bloan\b).+)$/i, (ctx, m) => tookLoan(ctx, m[1])],
  [/^((?:new\s+|personal\s+|cash\s+)?loan\s+(?=.*\d)(?=(?:.*\s)?from\s).+)$/i, (ctx, m) => tookLoan(ctx, m[1])],
  [new RegExp(`^(?:i\\s+)?(?:re)?paid\\s+(?:back\\s+)?${SUM}\\s+(?:back\\s+)?(?:on|off|of|to|towards|into|for)\\s+(?:the|my|our)\\s+(?:(\\S+)\\s+)?loan$`, 'i'), (ctx, m) => paidLoan(ctx, m[1], m[2])],
  [new RegExp(`^(?:my\\s+|the\\s+)?loan\\s+(?:(?:re)?payment|instal?ment)\\s+(?:of\\s+)?${SUM}$`, 'i'), (ctx, m) => paidLoan(ctx, m[1])],
  people(`${I}${PAID}\\s+(?:back\\s+)?${SUM}(?:\\s+back)?\\s+to\\s+${PERSON}(?:\\s+back)?`, (ctx, m) => settle(ctx, m[2], m[1], -1)),
  people(`(?:i|we)\\s+(?:(?:still|also)\\s+)?owe\\s+${SUM}\\s+to\\s+${PERSON}(?:\\s+(for\\s.+))?`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: -1 })),
  people(`(?:i|we)\\s+(?:(?:still|also)\\s+)?owe\\s+${PERSON}\\s+(.+)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: -1 })),
  people(`(?:settle|settled)(?:\\s+(?:up\\s+)?(?:with\\s+)?)${PERSON}(?:\\s+(.*\\d.*))?`, async (ctx, m) => (await settle(ctx, m[1], m[2])) || ctx.reply(`There is nothing open with ${m[1]}. Send *owed* to see the list.`)),
  people(`${PERSON}\\s+(?:and|&)\\s+(?:i|me)\\s+paid\\s+(.*\\d.*)`, (ctx, m) => paidTogether(ctx, m[1], m[2])),
  people(`(?:i|me)\\s+(?:and|&)\\s+${PERSON}\\s+paid\\s+(.*\\d.*)`, (ctx, m) => paidTogether(ctx, m[1], m[2])),
  people(`${THEY}paid\\s+for\\s+(.*\\d.*)`, (ctx, m) => paidForMe(ctx, m[1], m[2])),
  people(`${THEY}(?:${PAID}|refunded|reimbursed)(?:\\s+(?:me|it|this))?(?:\\s+back)?${ALL}(?:\\s+the)?(?:\\s+(.*\\d.*?))?(?:\\s+back)?`,
    // "Sam paid 300 for the fridge" may have been in a shop, also when R 300 is what Sam owes.
    (ctx, m) => settle(ctx, m[1], m[2], 1, { bySum: /\s(?:me|back)\b/i.test(m[0]) })),
  people(`${THEY}paid\\s+${SUM}\\s+for\\s+(.+)`, (ctx, m) => paidForMe(ctx, m[1], `${m[2]} for ${m[3]}`)),
  people(`${THEY}(?:(?:repaid|reimbursed)(?:\\s+me)?|paid(?:\\s+me)?\\s+back|paid(?=.*\\sback$))\\s+(.*\\d.*?)(?:\\s+back)?`, (ctx, m) => paidBack(ctx, m[1], m[2])),
  people(`${I}got\\s+(?:my\\s+|the\\s+)?(.*\\d.*?)\\s+back\\s+from\\s+${PERSON}`, (ctx, m) => settle(ctx, m[2], m[1], 1)),
  people(`${I}${PAID}(?:\\s+back)?\\s+${PERSON}(?:\\s+back)?${ALL}(?:\\s+(?:his|her|their|the|back))*(?:\\s+(.*\\d.*))?`, (ctx, m) => settle(ctx, m[1], m[2], -1)),
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(with|between)\s+(.+)$/i, (ctx, m) => (/^\d{1,2}\s*ways?$|^the\s+r?\s?[\d.,]+(?:\s+one)?$/i.test(m[1]) ? false : splitNew(ctx, m[1], m[3], { between: /^between$/i.test(m[2]) }))],
  [/^(.*\d.*?)[\s,]+(?:split|shared?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(.*\d.*?)[\s,]+(?:(?:we|i)\s+)?(?:split|shared?|(?:went\s+)?(?:half(?:-half)?|halves|50\s?\/\s?50))(?:\s+(?:it|this|that|equally|evenly|50\s?\/\s?50))?\s+(with|between)\s+(.+)$/i, (ctx, m) => splitNew(ctx, m[1], m[3], { between: /^between$/i.test(m[2]) })],
];
