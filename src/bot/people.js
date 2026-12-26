// Chat about money between people: splitting a bill, lending, and what an
// employer, client or medical aid pays back.

import prisma from '../db.js';
import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { inOwnMoney, typed } from './amounts.js';
import { readPeople } from './corrections.js';
import { extractAmount, parseQuickAdd } from './quickAdd.js';
import { formatDay } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { cut } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import { addDebt, nameKey, openDebts, settleDebt } from '../services/debts.js';
import { accountNote, saveEntries } from './entries.js';
import { clean, money, plural } from './messages.js';

// One or two names, or "my brother", "the bank", "my mom's friend".
export const NAME = "[\\p{L}][\\p{L}'-]*";
const PERSON = `((?:my|the|our)\\s+${NAME}(?:\\s${NAME})?|${NAME}(?:\\s${NAME})?)`;
const NOT_A_PERSON = /^(?:me|us|i|we|you|a|an|it|him|her|them|some|money|rent|cash|for|back)\b|^(?:my|the|our)(?:\s+(?:money|rent|cash|bill|rest|car))?$/i;
const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*)';

async function owed(ctx) {
  const people = await openDebts(ctx.user);
  if (!people.length) return ctx.reply('🤝 Nobody owes anybody. Reply *split with Sam* to an expense, or send *lent Sam 200*.');
  const line = p => (p.amount > 0 ? `• *${p.person}* owes you ${money(ctx, p.amount)}` : p.amount < 0 ? `• You owe *${p.person}* ${money(ctx, -p.amount)}` : `• You and *${p.person}* are even`);
  const net = round2(people.reduce((n, p) => n + p.amount, 0));
  return ctx.reply(`🤝 *Who owes what*\n\n${people.map(line).join('\n')}\n\n${net >= 0 ? `Together you get back ${money(ctx, net)}` : `Together you still owe ${money(ctx, -net)}`}\n_Send *settle ${people[0].person}* once it is paid._`);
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
  const { transfer, ...created } = await addDebt(ctx.user, { person, amount: sign * amount, note, moved: moves });
  await ctx.done('debt', { id: created.id, transfer: transfer?.id });
  const total = (await openDebts(ctx.user)).find(p => nameKey(p.person) === nameKey(created.person))?.amount || 0;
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
  const note = `loan${about[1] ? ` for ${about[1]}` : ''}`;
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

/** "Paid 500 on my loan", when the only loan I know of is money they owe somebody. */
async function paidLoan(ctx, text) {
  const loans = (await openDebts(ctx.user)).filter(p => p.amount < 0 && p.entries.some(e => /^loan\b/i.test(e.note || '')));
  return loans.length === 1 ? settle(ctx, loans[0].person, text, -1) : false;
}

/**
 * @param {number} direction - 1: they paid me, so it only settles what they owe me.
 *   -1: I paid them, so it only settles what I owe them. 0: "settle Sam", either way.
 */
async function settle(ctx, person, text = '', direction = 0) {
  // "paid Sam 300 for the tyres" buys something from Sam, whatever is open with him.
  if (direction && /\bfor\b/i.test(text)) return false;
  // "gave Lerato her 300": the last word is not part of the name.
  const name = clean(person).replace(/\s+(?:his|her|their|the|my|back)$/i, '');
  const open = (await openDebts(ctx.user)).find(p => nameKey(p.person) === nameKey(name));
  if (!open || (direction && Math.sign(open.amount) !== direction)) return false;
  const paid = extractAmount(text);
  const { amount, note } = paid ? await inOwnMoney(ctx, paid) : {};
  const { person: who, settled, left, over, undo, transfer } = await settleDebt(ctx.user, open.person, amount);
  await ctx.done('settle', { person: who, undo, transfer: transfer?.id });
  const balances = await accountNote(ctx.user, [transfer?.fromId, transfer?.toId]);
  const theyPaid = open.amount > 0;
  return ctx.reply([
    `${left ? `✅ Noted ${money(ctx, settled)}. Still open with ${who}: ${money(ctx, left)}.` : `✅ All settled with ${who} (${money(ctx, settled)}).`}${note ? `\n${note}` : ''}`,
    over && `That is *${money(ctx, over)} more* than was open. What is it?`,
    balances,
  ].filter(Boolean).join('\n\n'), over ? [
    { id: `cmd:${theyPaid ? `i owe ${who}` : `${who} owes me`} ${over}`, title: theyPaid ? '🤝 I owe it back' : '🤝 They owe it back' },
    { id: `count:${theyPaid ? 'in' : 'out'}:${over}:${who}`, title: theyPaid ? '💰 Money received' : '💸 Count as spent' },
  ] : undefined);
}

/** "The medical aid paid 600 back", while nothing is open with them. */
async function paidBack(ctx, person, text) {
  // A shop that pays back is a refund.
  if (NOT_A_PERSON.test(person) || findMerchant(person, { isName: true })) return false;
  const [entry, ...more] = parseQuickAdd(`received from ${person} ${text}`, ctx) || [];
  if (entry?.type !== 'income' || !entry.merchant || more.length) return false;
  return saveEntries(ctx, [entry], { note: `I had nothing open with ${entry.merchant}, so it counts as money received.` });
}

/** "Sam paid for lunch 150" could be read two ways, so it shows how to say it. */
function paidForMe(ctx, person, text) {
  if (NOT_A_PERSON.test(person)) return false;
  const amount = extractAmount(text);
  const what = clean(amount ? amount.rest : text);
  const sum = amount ? typed(ctx, amount) : '150';
  const name = person.charAt(0).toUpperCase() + person.slice(1);
  return ctx.refuse(`🤝 If ${name} paid for you, send *I owe ${name} ${sum}${what ? ` for ${what}` : ''}*.\nIf it was your own money, just send *${what || 'lunch'} ${sum}*.`);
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
  people(`(?:i\\s+)?(?:lent|loaned|borrowed out)\\s+${PERSON}\\s+(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1, moves: true })),
  people(`(?:i\\s+)?(?:lent|loaned)\\s+${SUM}\\s+to\\s+${PERSON}(?:\\s+(for\\s.+))?`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: 1, moves: true })),
  people(`${PERSON}\\s+owes\\s+me\\s+(.+)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1 })),
  people(`(?:i\\s+)?borrowed\\s+${SUM}\\s+from\\s+${PERSON}(?:\\s+(for\\s.+))?`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: -1, moves: true })),
  [/^(?:i\s+|we\s+)?(?:have\s+|just\s+)*(?:got|get|take|took|taken|receive|received)\s+(?:out\s+)?((?=.*\d)(?=.*\bloan\b).+)$/i, (ctx, m) => tookLoan(ctx, m[1])],
  [/^((?:new\s+|personal\s+|cash\s+)?loan\s+(?=.*\d)(?=(?:.*\s)?from\s).+)$/i, (ctx, m) => tookLoan(ctx, m[1])],
  [new RegExp(`^(?:i\\s+)?(?:re)?paid\\s+(?:back\\s+)?${SUM}\\s+(?:back\\s+)?(?:on|off|of|to|towards|into|for)\\s+(?:the|my|our)\\s+(?:\\S+\\s+)?loan$`, 'i'), (ctx, m) => paidLoan(ctx, m[1])],
  [new RegExp(`^(?:my\\s+|the\\s+)?loan\\s+(?:(?:re)?payment|instal?ment)\\s+(?:of\\s+)?${SUM}$`, 'i'), (ctx, m) => paidLoan(ctx, m[1])],
  people(`(?:i\\s+)?(?:paid|repaid|gave|sent|returned)\\s+${SUM}(?:\\s+back)?\\s+to\\s+${PERSON}(?:\\s+back)?`, (ctx, m) => settle(ctx, m[2], m[1], -1)),
  people(`i\\s+(?:still\\s+)?owe\\s+${SUM}\\s+to\\s+${PERSON}(?:\\s+(for\\s.+))?`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: -1 })),
  people(`i\\s+(?:still\\s+)?owe\\s+${PERSON}\\s+(.+)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: -1 })),
  people(`(?:settle|settled)(?:\\s+(?:up\\s+)?(?:with\\s+)?)${PERSON}(?:\\s+(.*\\d.*))?`, async (ctx, m) => (await settle(ctx, m[1], m[2])) || ctx.reply(`There is nothing open with ${m[1]}. Send *owed* to see the list.`)),
  people(`${PERSON}\\s+paid\\s+for\\s+(.*\\d.*)`, (ctx, m) => paidForMe(ctx, m[1], m[2])),
  people(`${PERSON}\\s+(?:has\\s+)?(?:paid|repaid|returned|gave|sent|refunded|reimbursed)(?:\\s+(?:me|it|this))?(?:\\s+back)?(?:\\s+the)?(?:\\s+(.*\\d.*?))?(?:\\s+back)?`, (ctx, m) => settle(ctx, m[1], m[2], 1)),
  people(`${PERSON}\\s+(?:has\\s+)?(?:(?:repaid|reimbursed)(?:\\s+me)?|paid(?:\\s+me)?\\s+back|paid(?=.*\\sback$))\\s+(.*\\d.*?)(?:\\s+back)?`, (ctx, m) => paidBack(ctx, m[1], m[2])),
  people(`(?:i\\s+)?got\\s+(?:my\\s+|the\\s+)?(.*\\d.*?)\\s+back\\s+from\\s+${PERSON}`, (ctx, m) => settle(ctx, m[2], m[1], 1)),
  people(`(?:i\\s+)?(?:paid|repaid|gave)(?:\\s+back)?\\s+${PERSON}(?:\\s+back)?(?:\\s+(?:his|her|their|the))?(?:\\s+(.*\\d.*))?`, (ctx, m) => settle(ctx, m[1].replace(/\s+back$/i, ''), m[2], -1)),
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(with|between)\s+(.+)$/i, (ctx, m) => (/^\d{1,2}\s*ways?$|^the\s+r?\s?[\d.,]+(?:\s+one)?$/i.test(m[1]) ? false : splitNew(ctx, m[1], m[3], { between: /^between$/i.test(m[2]) }))],
  [/^(.*\d.*?)[\s,]+(?:split|shared?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(.*\d.*?)[\s,]+(?:(?:we|i)\s+)?(?:split|shared?|(?:went\s+)?(?:half(?:-half)?|halves|50\s?\/\s?50))(?:\s+(?:it|this|that|equally|evenly|50\s?\/\s?50))?\s+(with|between)\s+(.+)$/i, (ctx, m) => splitNew(ctx, m[1], m[3], { between: /^between$/i.test(m[2]) })],
];
