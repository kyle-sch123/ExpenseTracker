// Chat about money between people: lending, paying back, who paid for whom, and
// what an employer, client or medical aid pays back. Sharing a new expense is in sharing.js.

import { isIncomeCategory, matchCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { inOwnMoney, typed } from './amounts.js';
import { ABOUT_A_DEBT, I, PAID, PERSON, PRONOUN, SUM, THEY, canBeName, canPayForMe, inSentence, people } from './names.js';
import { parseQuickAdd, readMoney, takePayment, takeSource, paymentMethod } from './quickAdd.js';
import { addDays, findDate, formatDay, relativeDay } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { capital, cut, listOf } from '../utils/text.js';
import { accountFor, accountKind, listAccounts, moveThroughMain, together } from '../services/accounts.js';
import { setSession } from '../services/conversationState.js';
import {
  addDebt, asListed, housemateCalled, housematesOf, isCalled, isKnown, lastSettled, nameKey, openDebts, openWith, openWithAny, openWithUser, whoIs, writeOffDebt,
} from '../services/debts.js';
import { ownEntry, updateEntry } from '../services/expenses.js';
import { findRecurring, listRecurring, tickOff, toPay } from '../services/recurring.js';
import { denyPayment, openQuestions, owedAtHome, repayAtHome, settleWith } from '../services/repayments.js';
import { accountNote, justNow, quietly, replySeveral, saveEntries, shareNote } from './entries.js';
import { accountLine, billNote, clean, money, paragraphs, plural } from './messages.js';
import { storeOf } from './owed.js';

const idsOf = (...rows) => rows.filter(Boolean).map(row => row.id);

// ── Reading ──────────────────────────────────────────────────────────────────

// Words around an amount that say nothing about what it was for: "another 200", "200 more", "300 in total".
const EXTRA = '(?:another|again|extra|more|back|terug|also|still|now|nou|nog|in\\s+total|total|altogether|all\\s+together|so\\s+far|exactly|only|just|about|around|(?:as|on)\\s+(?:a\\s+)?loan)';
const AROUND = new RegExp(`^(?:${EXTRA}(?:\\s+|$))+|(?:(?:^|\\s+)${EXTRA})+$`, 'gi');
// "200 of the 500": the first number is the one that counts.
const OF_ALL = /(\d)\s+(?:out\s+)?of\s+(?:the|that|my|his|her|their)\s+(?:r\s?)?\d[\d.,]*/i;
const NOT_WHEN = /\b(?:for|until|till|tot|by|before|due|next|vir|teen|(?:pays?|paying|gives?|giving|returns?|returning)(?:\s+(?:me|us|it|that|the\s+money))*\s+back(?:\s+(?:r\s?)?\d[\d.,]*)?)\s+(?:the\s+|die\s+)?$/i;
const AGREED = /\b(?:until|till?|tot|by|before|due|back(?:\s+(?:r\s?)?\d[\d.,]*)?)\s+(?:the\s+)?$/i;
/** "Until friday" says nothing any more after two weeks. */
function withTheDay(note, today) {
  const { date, index, found } = findDate(note, today, { future: true });
  if (!(date > today) || !AGREED.test(note.slice(0, index))) return note;
  return `${note.slice(0, index)}${/^on\s/i.test(found) ? 'on ' : ''}${formatDay(date, { today, weekday: true })}${note.slice(index + found.length)}`;
}

/**
 * What is said around an amount that changed hands: "another 200 cash for lunch yesterday".
 * @returns {{ amount?: number, currency?: string|null, note: string, how: { via?: string|null, date?: string } }}
 *   note: what it was for; how: from or to which of their accounts and on what day, for moveThroughMain()
 */
function readSum(ctx, words = '') {
  let text = ` ${words} `.replace(OF_ALL, '$1');
  const how = {};
  const day = findDate(text, ctx.today);
  // "Until friday" and "for 3 jan" are about what was agreed.
  if (day.date && day.date <= ctx.today && !NOT_WHEN.test(text.slice(0, day.index))) {
    text = ` ${day.rest} `;
    if (day.date < ctx.today) how.date = day.date;
  }
  const { accountId, paymentMethod: source, rest } = takeSource(text.replace(/\sinto\s/i, ' from '), ctx.accounts);
  // "200 for the birthday card" is not paid by card.
  const [, head, purpose] = clean(rest).match(/^(.*?)((?:^|\s)(?:for|vir)\s.*)?$/i);
  const paid = source ? { method: source, rest: head } : paymentMethod(head) ? { method: paymentMethod(head), rest: '' } : takePayment(head);
  if (accountId !== undefined) how.via = accountId;
  else if (paid.method) how.via = accountFor(ctx.accounts, paid.method)?.id ?? null;
  const left = `${paid.rest} ${purpose || ''}`;
  // "5000, paying me back 500 a month": the first one is what changed hands
  const [, first = left, after = ''] = left.match(/^(.*?\d.*?)[,;]\s+(\D*\d.*)$/) || [];
  const sum = readMoney(first);
  const about = `${sum ? sum.rest : first} ${after}`.replace(/^[\s,;.:-]+/, '').replace(/\s+/g, ' ');
  const note = clean(withTheDay(about, ctx.today)).replace(AROUND, '').replace(/^(?:for|vir)\s+/i, '').replace(AROUND, '').trim();
  return { ...(sum && { amount: sum.amount, currency: sum.currency }), note, how };
}

// What can be said in place of an amount: "paid me everything", "paid his share", "paid half", "paid some of it".
const OF_IT = '(?:\\s+of\\s+(?:it|that|this|the\\s+money|what\\s+.+))?';
const ALL = new RegExp(`^(?:(?:in\\s+)?full|fully|everything|(?:(?:it|that)\\s+)?all${OF_IT}|it|that|up|(?:(?:the|his|her|their|my|all)\\s+)*(?:lot|rest|(?:full|whole)\\s+(?:amount|thing)|other\\s+half|share|part|portion|debt|money|cash|loan|balance|remainder|remaining(?:\\s+\\w+)?|outstanding(?:\\s+\\w+)?)|(?:his|her|their|my)\\s+half|what\\s+(?:he|she|they|i)\\s+owed?s?(?:\\s+(?:me|him|her|them|us))?|alles)(?:\\s+in\\s+full)?$`, 'i');
const HALF = new RegExp(`^(?:(?:about|only|just|the)\\s+)*half${OF_IT}(?:\\s+(?:so\\s+far|already|now))?$|^(?:die\\s+)?helfte$`, 'i');
const PART = new RegExp(`^(?:(?:only|just|a)\\s+)*(?:some|something|part|bit|little|portion)${OF_IT}(?:\\s+(?:so\\s+far|already))?$`, 'i');
/** How much of it, when no amount is said. Null when the words are about something else. */
export const shareSaid = words => (!words || ALL.test(words) ? 'all' : HALF.test(words) ? 'half' : PART.test(words) ? 'part' : null);

/** "Dinner" without "the" in front of it. */
const thingIn = words => (words || '').replace(/^(?:(?:the|my|our|his|her|their|an?)\s+)+/i, '');
const isSameThing = (one, other) => {
  const [a, b] = [one, other].map(words => `${merchantKey(thingIn(words))} `);
  return Boolean(a.trim() && b.trim()) && (a.startsWith(b) || b.startsWith(a));
};

/**
 * "Paid Sam 300 for the tyres" buys something from Sam, whatever is open with them. "Paid Sam 300 for dinner"
 * does not when dinner is what is open, or exactly R 300.
 * @param {boolean} [bySum] - whether the right amount is enough
 */
function paysFor({ user }, text, { amount, entries }, bySum = true) {
  const what = text.match(/\b(?:for|vir)\s+(.+)$/i)?.[1];
  if (!what) return true;
  const said = bySum && readMoney(text);
  const isSum = said && (!said.currency || said.currency === user.currency) && [amount, ...entries.map(e => e.amount)].some(n => Math.abs(n) === said.amount);
  return isSum || entries.some(e => isSameThing(what, e.note));
}

/** Ask for an amount. Only that as the answer finishes the sentence (flows.js). */
export async function askSum(ctx, question, before, after = '') {
  await setSession(ctx.user.phone, 'sum', { before, after, ...(ctx.last && { last: ctx.last }) });
  return ctx.reply(`${question} Just the amount is fine, like *120*.`);
}

// ── What is open ─────────────────────────────────────────────────────────────

/** "You owe Sam R 200.00 (Dinner)", for what a housemate wrote down. */
function theirLine(ctx, { person, amount, waiting, entries }) {
  const about = [...new Set(entries.map(e => e.note))];
  return `You owe *${person}* ${money(ctx, amount)} (${listOf(about.length > 3 ? [...about.slice(0, 2), `${about.length - 2} more`] : about)})${
    waiting ? `. You paid ${waiting < amount ? `${money(ctx, waiting)} of it` : 'it'}, once ${person} confirms that` : ''}`;
}

// "Who owes me?" is about people only.
const OWED_TO_ME = /^who\b|\bowe (?:me|us)\b/i;
/** Loans, cards and store accounts on which something is still to be paid. */
async function owedOnAccounts(ctx) {
  const accounts = ctx.accounts.some(a => accountKind(a.kind).owed) ? (await listAccounts(ctx.user)).filter(a => accountKind(a.kind).owed && a.current < 0) : [];
  return accounts.length && paragraphs(
    `🏦 *Loans, cards and store accounts*\n${accounts.map(a => accountLine(a, ctx.user.currency)).join('\n')}`,
    accounts.length > 1 && `Together: *${money(ctx, -together(accounts))}*`,
  );
}

async function owed(ctx, m) {
  const isToMe = OWED_TO_ME.test(m?.input || '');
  const [everyone, atHome, questions, onAccounts] = await Promise.all([openDebts(ctx.user), owedAtHome(ctx.user), openQuestions(ctx.user), !isToMe && owedOnAccounts(ctx)]);
  const toPay = atHome.find(p => p.waiting < p.amount)?.person;
  const theirs = atHome.length > 0 && `👪 *Noted by your household*\n${atHome.map(p => `• ${theirLine(ctx, p)}`).join('\n')}${
    toPay ? `\n_Send *paid ${toPay.split(' ')[0]}* once you did. It is off this list when ${toPay} confirms it._` : ''}`;
  if (!everyone.length) return ctx.reply(paragraphs(theirs, onAccounts) || '🤝 Nobody owes anybody. Reply *split with Sam* to an expense, or send *lent Sam 200*.');
  const line = p => (p.amount > 0 ? `• *${p.person}* owes you ${money(ctx, p.amount)}` : p.amount < 0 ? `• You owe *${p.person}* ${money(ctx, -p.amount)}` : `• You and *${p.person}* are even`);
  const net = round2(everyone.reduce((n, p) => n + p.amount, 0));
  const asked = stillAsked(ctx, questions, everyone);
  return ctx.reply(paragraphs(
    '🤝 *Who owes what*', everyone.map(line).join('\n'),
    `${net >= 0 ? `Together you get back ${money(ctx, net)}` : `Together you still owe ${money(ctx, -net)}`}\n_Send *settle ${everyone[0].person}* once it is paid._`,
    theirs, onAccounts, asked?.text,
  ), asked?.choices);
}

/** "Sam says they paid you back 200. Did you get it?", as a reminder: the question may have been missed. One that was not sent yet follows by itself. */
function stillAsked(ctx, questions, people) {
  const [asked] = questions.filter(q => q.isSent).map(q => ({ ...q, person: people.find(p => p.housemate === q.from && p.amount > 0)?.person })).filter(q => q.person);
  return asked && {
    text: `❓ ${asked.person} says they paid you back *${money(ctx, asked.amount)}*. Did you get it?`,
    choices: [{ id: asked.id, title: '✅ Yes, tick it off' }, { id: `un${asked.id}`, title: '❌ No' }],
  };
}

/** What an employer, client or medical aid still has to pay back. */
async function claims(ctx) {
  const claimants = (await openDebts(ctx.user))
    .map(p => ({ ...p, open: p.entries.filter(e => e.isClaim) })).filter(p => p.open.length)
    .map(p => ({ ...p, sum: round2(p.open.reduce((n, e) => n + e.amount, 0)), since: p.open.map(e => e.day).sort()[0] }))
    .sort((a, b) => b.sum - a.sum);
  if (!claimants.length) return ctx.reply('🧾 Nothing to claim back. When an employer, client or medical aid pays for something, reply *claim from Acme* to it. It then no longer counts as your spending.');
  return ctx.reply(paragraphs(
    `🧾 *Still to be paid back: ${money(ctx, claimants.reduce((n, p) => n + p.sum, 0))}*`,
    claimants.map(p => `• *${p.person}*: ${money(ctx, p.sum)} for ${plural(p.open.length, 'expense')}, since ${formatDay(p.since, { today: ctx.today })}`).join('\n'),
    `_Send *${claimants[0].person} paid* once the money is in._`,
  ), claimants.map(p => ({ id: `cmd:report claim ${p.person}`, title: cut(`📄 ${p.person}`, 20).trim() }))
    .filter((button, i, all) => all.findIndex(b => b.title === button.title) === i).slice(0, 3));
}

// ── Lending and owing ────────────────────────────────────────────────────────

/** "Sam owes you R 200.00", in bold. */
const standing = (ctx, person, amount) => (amount > 0 ? `${person} owes you *${money(ctx, amount)}*` : amount < 0 ? `You owe ${person} *${money(ctx, -amount)}*` : `You and ${person} are even`);

/**
 * @param {{ sign: number, moves?: boolean, isTotal?: boolean, tip?: string, about?: string }} how - sign 1: they owe me. moves: the money changed hands just now.
 *   isTotal: "Sam still owes me 200" is what it comes to, and not another 200. tip: what else to say. about: the note, when it has a number in it
 * @returns {Promise<*>|false} false when it has no amount, or is about nobody
 */
async function debt(ctx, person, words, { sign, moves = false, isTotal = false, tip, about }) {
  const said = { ...readSum(ctx, words), ...(about && { note: about }) };
  if (!said.amount || !canBeName(person)) return false;
  const { note, how } = said;
  const { amount: stated, note: rate } = await inOwnMoney(ctx, said);
  const [name] = await asListed(ctx.user, [person]);
  const before = isTotal ? await openWith(ctx.user, name) : null;
  const known = sign * round2((before?.entries || []).filter(e => !note || isSameThing(note, e.note)).reduce((n, e) => n + e.amount, 0));
  if (known > 0 && stated <= known) return askWhatIsPaid(ctx, { person: before.person, sign, known, stated, note });

  const amount = known > 0 ? round2(stated - known) : stated;
  const { transfer, ...created } = await addDebt(ctx.user, { person: name, amount: sign * amount, note, moved: moves, how });
  await ctx.done('debt', { id: created.id, person: created.person, transfer: transfer?.id });
  const total = (await openWith(ctx.user, created.person))?.amount || 0;
  const mate = sign < 0 && !moves && housemateCalled(await housematesOf(ctx.user), created.person);
  return ctx.reply(paragraphs(
    `🤝 Noted${note ? `: ${note}` : ''}. ${standing(ctx, created.person, total)}${known > 0 ? `, ${money(ctx, amount)} more than before` : ''}.${rate ? `\n${rate}` : ''}`,
    mate && `_${created.person} does not see this. To have it on their own list, they can send *${(ctx.user.name || 'Sam').trim().split(/\s+/)[0]} owes me ${amount}${note ? ` for ${note}` : ''}*._`,
    await accountNote(ctx.user, [transfer?.fromId, transfer?.toId]), tip,
  ));
}

/**
 * "Has Sam paid me back?", "am I even with Sam?": what is open with them, or when the last of it was settled.
 * @returns {Promise<boolean|string>} false when I don't know that person
 */
export async function howItStands(ctx, said) {
  if (!PRONOUN.test(said) && !canBeName(said)) return false;
  const [people, atHome, questions] = await Promise.all([whoIsOpen(ctx, said, 0), owedAtHome(ctx.user), openQuestions(ctx.user)]);
  const open = people.filter(p => p.amount);
  if (open.length > 1) return askWho(ctx, said, open);
  const [one] = open;
  const asked = one && stillAsked(ctx, questions, [one]);
  if (asked) return ctx.reply(`⏳ ${standing(ctx, one.person, one.amount)}.\n\n${asked.text}`, asked.choices);
  const theirs = atHome.find(p => (one ? p.userId === one.housemate : isCalled(p.person, said)));
  if (one || theirs) {
    const theyOwe = one?.amount > 0;
    const notes = one ? [...new Set(one.entries.filter(e => e.amount > 0 === theyOwe).map(e => e.note).filter(Boolean))] : [];
    const about = notes.length ? ` (${cut(listOf(notes.slice(0, 3)), 120)}${notes.length > 3 ? ', …' : ''})` : '';
    const name = one?.person || theirs.person;
    const isTold = !one && theirs.waiting >= theirs.amount;
    return ctx.reply(paragraphs(one && `⏳ ${standing(ctx, name, one.amount)}${about}. I haven't heard that it is paid.`, theirs && `👪 ${theirLine(ctx, theirs)}, by what they noted.`), [
      !isTold && { id: cut(`cmd:${theyOwe ? `${name} paid me back` : `paid ${name} back`}`, 256), title: theyOwe ? '✅ They paid me' : '✅ I paid them' }, { id: 'cmd:owed', title: '🤝 Who owes what' },
    ].filter(Boolean));
  }
  if (PRONOUN.test(said) || !(await isKnown(ctx.user, said))) return false;
  const day = await lastSettled(ctx.user, said);
  return ctx.reply(`✅ Nothing is open with ${inSentence(await whoIs(ctx.user, said))}.${day ? ` The last of it was settled ${relativeDay(day, ctx.today, { inline: true })}.` : ''}`);
}

/** "Sam still owes me 200", while there is 200 or more on the list. */
async function askWhatIsPaid(ctx, { person, sign, known, stated, note }) {
  const about = note ? ` for ${note}` : '';
  if (stated === known) {
    if (ctx.last) await setSession(ctx.user.phone, 'done', ctx.last); // "undo" still means what came before this
    return ctx.reply(`👍 That is what I have too. ${standing(ctx, person, sign * known)}${about}.`);
  }
  const paid = round2(known - stated);
  const [theirs, own] = [`${person} paid me ${paid}${about}`, `paid ${person} ${paid}${about}`];
  return ctx.refuse(`🤔 I have *${money(ctx, known)}*${about} on the list. ${sign > 0 ? `Did ${person}` : 'Did you'} pay ${money(ctx, paid)} of it back?`, [
    { id: `cmd:${sign > 0 ? theirs : own}`, title: '✅ Yes, that is paid', isYes: true },
    { id: `cmd:${sign > 0 ? `${person} owes me` : `I owe ${person}`} another ${stated}${about}`, title: '➕ No, it is on top', isNo: true },
  ]);
}

/** "Sam will pay me 300 on friday", "remind me that Sam must pay me 300 for the tickets": there is nothing paid yet. */
export async function willPay(ctx, person, words, { isReminder = false } = {}) {
  if (!canPayForMe(person, ctx.today)) return false; // a client who will pay is income
  const said = readSum(ctx, findDate(words, ctx.today, { future: true }).rest);
  if (!said.amount) return false;
  const open = await openWith(ctx.user, person);
  const { amount } = await inOwnMoney(ctx, said);
  const tip = isReminder && '_I send no reminder about money that comes in. *owed* shows who still has to pay._';
  if (open?.amount >= amount) return ctx.reply(paragraphs(`👍 ${standing(ctx, open.person, open.amount)}. Send *${open.person} paid me ${typed(ctx, said)}* once it is in.`, tip));
  return debt(ctx, person, `${typed(ctx, said)}${said.note ? ` for ${said.note}` : ''}`, { sign: 1, isTotal: true, tip });
}

// "I owe Truworths 2400 and pay 350 a month", "3000 (he wants 900 interest)": the first is what is owed, the rest is said about it.
const FIRST_SUM = new RegExp(`^${SUM}[\\s,(]+(?:(?:and|but|en|(plus))\\s+)?(.*\\d.*?)\\)?$`, 'iu');
const INTEREST = new RegExp(`^${SUM}\\s+(?:in\\s+)?(?:interest|rente)$`, 'i');

/** "Sam owes me", "Sam owes me half", "Sam owes me nothing": without an amount. */
async function owes(ctx, person, words, { sign, isTotal }) {
  if (!canBeName(person)) return false;
  const [, first, isPlus, about = ''] = words.match(FIRST_SUM) || [];
  if (ABOUT_A_DEBT.test(about)) {
    const [said, more] = [readMoney(first), isPlus && readMoney(about.match(INTEREST)?.[1] || '')];
    if (said) return debt(ctx, person, typed(ctx, { ...said, amount: round2(said.amount + (more?.amount || 0)) }), { sign, isTotal, about: clean(about) });
  }
  if (/^(?:nothing|zero|0|niks|not\s+a\s+(?:thing|cent))(?:\s+(?:any\s?more|now))?$/i.test(words)) return owesNothing(ctx, person, sign);
  if (isTotal && !readSum(ctx, words).amount) return owed(ctx); // "Sam still owes me"
  return debt(ctx, person, words, { sign, isTotal });
}

/** "Sam doesn't owe me anything any more": paid, or let go? */
async function owesNothing(ctx, person, sign) {
  const open = (await openWithAny(ctx.user, person)).filter(p => Math.sign(p.amount) === sign);
  if (open.length > 1) return askWho(ctx, person, open);
  if (!open.length) return ctx.reply(`👍 That is what I have too: nothing is open with ${inSentence(person)}.`);
  const [{ person: name, amount }] = open;
  return ctx.refuse(`🤝 I still have this on the list: ${standing(ctx, name, amount).replace(/^You/, 'you')}. Was it paid?`, [
    { id: `cmd:settle ${name}`, title: '✅ Yes, it was paid', isYes: true }, { id: `cmd:write off ${name}`, title: '🗑️ No, drop it', isNo: true },
  ]);
}

/** "Borrowed Sam 200": here that can be said either way round. */
async function askWhoLent(ctx, person, words) {
  const said = readSum(ctx, words);
  if (!said.amount || !canBeName(person)) return false;
  const [name, rest] = [inSentence(person), `${typed(ctx, said)}${said.note ? ` for ${said.note}` : ''}`];
  return ctx.refuse(`🤔 Did you lend *${formatMoney(said.amount, said.currency || ctx.user.currency)}* to ${name}, or did you get it from ${name}?`, [
    { id: `cmd:lent ${name} ${rest}`, title: '➡️ I lent it to them' }, { id: `cmd:borrowed ${typed(ctx, said)} from ${name}${said.note ? ` for ${said.note}` : ''}`, title: '⬅️ I got it from them' },
  ]);
}

// What can stand around the word "loan" itself.
const LOAN = /^(?:(?:an?|the|my|new|small|big|personal|cash|short[- ]term|pay\s?day|home|car|student|study|business|bridging)\s+)*loan(?:\s+(?:of|for))*(?:\s+for\s+(.+))?$/i;

// "Loan payment 3000", "loan paid 500"
const NOT_A_LENDER = /\b(?:re-?payments?|payments?|instal+ments?|paid|pay|fees?|interest|statement|insurance|application|approved|declined|today|yesterday)\b/i;
/** "a car loan" → "car loan" */
const kindOfLoan = words => [words.match(/\b(home|car|student|study|business)\s+loan\b/i)?.[1].toLowerCase(), 'loan'].filter(Boolean).join(' ');

/** "Got a loan of 5000 from Capitec": it has to go back, so it is neither income nor spending. */
async function tookLoan(ctx, text) {
  const from = text.match(/\s(?:from|with|at)\s+(.+?)(?=\s+for\s|\s+(?:of\s+)?r?\s?\d|\s*$)/i);
  const said = readMoney(from ? text.replace(from[0], ' ') : text);
  const what = said && clean(said.rest).replace(/\s+/g, ' ');
  const about = what?.match(LOAN);
  // "Took a loan 5000 capitec"
  const [, loan, bank] = (!about && !from && what?.match(/^(.*?\bloan)\s+(\D+)$/i)) || [];
  if (bank && LOAN.test(loan) && !NOT_A_LENDER.test(bank) && canBeName(bank)) return debt(ctx, capital(bank), `${typed(ctx, said)} ${kindOfLoan(loan)}`, { sign: -1, moves: true });
  if (!about) return false;
  const note = `${kindOfLoan(what)}${about[1] ? ` for ${about[1]}` : ''}`;
  const lender = from && clean(from[1]).replace(/^(?:the|my)\s+(?=\p{L})/iu, '');
  if (lender) return debt(ctx, capital(lender), `${typed(ctx, said)} ${note}`, { sign: -1, moves: true });
  return askLender(ctx, said, `${typed(ctx, said)} ${note}`, 'the loan of ');
}

async function askLender(ctx, said, text, what = '') {
  await setSession(ctx.user.phone, 'lender', { text });
  return ctx.reply(`Who ${what ? 'is' : 'did you borrow'} ${what}*${formatMoney(said.amount, said.currency || ctx.user.currency)}* from? For example *Capitec* or *my brother*. It has to go back, so I won't count it as income.`);
}

/** The answer to that. Returns false when it is no name. */
export async function answerLender(ctx, { text }, who) {
  const lender = capital(clean(who).replace(/^(?:from|the)\s+/i, ''));
  return (await debt(ctx, lender, text, { sign: -1, moves: true })) !== false;
}

const IS_LOAN = /^(?:\S+ )?loan\b/i;
// "Till payday", "until the 25th": when it comes back, and not what it was for
const ONLY_WHEN = /^(?:until+|till?|tot|before|by|after|next|end)\s/i;

/** "Paid 500 on my loan", when the only loan I know of is money they owe somebody. "My car loan" has to be called that. */
async function paidLoan(ctx, text, kind = '') {
  const isMeant = ({ person, entries }) => !kind || /^(?:personal|cash|bank|small|big|new|old)$/i.test(kind)
    || [person, ...entries.map(e => e.note || '')].some(words => ` ${nameKey(words)} `.includes(` ${nameKey(kind)} `));
  const loans = (await openDebts(ctx.user)).filter(p => p.amount < 0 && p.entries.some(e => IS_LOAN.test(e.note || '')) && isMeant(p));
  return loans.length === 1 ? settle(ctx, loans[0].person, text, -1) : false;
}

// ── Paying back ──────────────────────────────────────────────────────────────

/** "Jan paid 100", while two people called Jan have something open. */
async function askWho(ctx, said, open) {
  const text = ctx.said || '';
  const at = text.toLowerCase().indexOf(said.toLowerCase());
  await ctx.refuse(`🤔 ${PRONOUN.test(said) || at < 0 || /^the rest$/i.test(said) ? 'Who do you mean' : `Which ${capital(thingIn(said))}`}? You have something open with ${listOf(open.map(p => `*${p.person}*`))}.`,
    at < 0 ? undefined : open.slice(0, 3).map(p => ({ id: cut(`cmd:${text.slice(0, at)}${p.person}${text.slice(at + said.length)}`, 256), title: cut(p.person, 20).trim() })));
  return true;
}

/** Everybody with something open who can be meant. "He" is whoever owes that much, when nobody was named. */
async function whoIsOpen(ctx, person, direction, amount) {
  if (!PRONOUN.test(person)) return openWithAny(ctx.user, person);
  const open = (await openDebts(ctx.user)).filter(p => (!direction || Math.sign(p.amount) === direction) && !(amount > Math.abs(p.amount)));
  const last = ctx.last?.person && open.find(p => nameKey(p.person) === nameKey(ctx.last.person));
  return last ? [last] : open;
}

/**
 * "Must pay him back on friday": what they owe that person.
 * @returns {Promise<{ person: string, amount: string }|null>} the amount as it can be typed. Null when that is not clear
 */
export async function whatIOwe(ctx, said) {
  if (!PRONOUN.test(said) && !canBeName(said)) return null;
  const [mine, ...others] = await whoIsOpen(ctx, said, -1);
  return mine?.amount < 0 && !others.length ? { person: mine.person, amount: typed(ctx, { amount: Math.abs(mine.amount) }) } : null;
}

/**
 * Tick off what was paid back.
 * @param {number} direction - 1: they paid me, so it only settles what they owe me.
 *   -1: I paid them, so it only settles what I owe them. 0: "settle Sam", either way.
 * @param {{ bySum?: boolean, question?: string, said?: Object }} [options] - see paysFor(); `question` when this is the answer to one;
 *   `said`: what the words say, when that was read already
 * @returns {Promise<*>|false} false when nothing like that is open
 */
async function settle(ctx, person, words = '', direction = 0, { bySum = true, question, said = readSum(ctx, words) } = {}) {
  const isFor = p => (!direction || Math.sign(p.amount) === direction) && paysFor(ctx, words, p, bySum);
  const open = await whoIsOpen(ctx, person, direction, said.amount);
  const [mine, ...others] = open.length > 1 ? open.filter(isFor) : open;
  if (others.length) return askWho(ctx, person, [mine, ...others]);
  if (!mine || (direction && Math.sign(mine.amount) !== direction)) return direction <= 0 && paidAtHome(ctx, person, words);
  const due = Math.abs(mine.amount);
  const { amount, note } = said.amount ? await inOwnMoney(ctx, said) : { amount: sharePaid(said.note, mine) };
  if (amount === null) return false;
  if (amount === 'part') {
    return askSum(ctx, `${direction < 0 ? 'How much did you pay' : `How much did ${mine.person}`} ${direction < 0 ? mine.person : 'pay'}? ${money(ctx, due)} is open.`, direction < 0 ? `paid ${mine.person}` : `${mine.person} paid me`);
  }

  // A housemate can have a list of their own. The money is for the one it fits best, and what is left of it for the other.
  const theirs = mine.amount < 0 && mine.housemate ? (await owedAtHome(ctx.user)).find(p => p.userId === mine.housemate) : null;
  const fit = list => (paysFor(ctx, words, list, false) ? 1 : 0) + (Math.abs(list.amount) === amount ? 2 : 0);
  if (theirs && fit(theirs) > fit(mine)) return paidAtHome(ctx, person, words);
  if (!isFor(mine)) return false;
  const isMore = theirs && (!amount || amount > due);
  const settled = await settleWith(ctx.user, mine.person, isMore ? due : amount, { question, how: said.how });
  if (!settled) return false;
  const more = isMore ? await repayAtHome(ctx.user, theirs.userId, amount && round2(amount - due), { isAnother: ANOTHER.test(words), how: said.how }) : null;

  const { person: who, theyPaid, left, over, undo, transfer } = settled;
  const balances = await accountNote(ctx.user, [transfer?.fromId, transfer?.toId], said.how.date);
  const bill = theyPaid ? null : (await listRecurring(ctx.user)).find(b => isBillTo(b, who));
  const ticked = bill && due >= toPay(bill) ? await tickOff(ctx.user, bill.id, { total: settled.settled, ymd: said.how.date || ctx.today }) : null;
  const mayStop = bill && !left && (ticked?.bill || bill).active;
  // "I owe Kim 100 for lunch" was noted, and is no expense by itself.
  const [bought, ...rest] = new Set(theyPaid || over ? [] : mine.entries.map(e => (e.receiptId ? '' : thingIn(e.note))));
  const isBought = bought && !rest.length && !IS_LOAN.test(bought) && !ONLY_WHEN.test(bought);
  const about = more?.state === 'asked' ? 'What you noted yourself is settled' : `All settled with ${who}`;
  const buttons = [
    // A medical aid often pays only a part.
    ...(left && theyPaid && mine.claims ? [{ id: `cmd:write off ${who}`, title: '🗑️ That is all of it', also: '(?:(?:it|that) is )?(?:it|all)|the rest is mine|no more(?: to come)?' }] : []),
    ...(isBought ? [{ id: cut(`count:out:${settled.settled}:${capital(bought)}`, 256), title: '💸 Count as spent' }] : []),
    ...(over ? [
      { id: `cmd:${theyPaid ? `i owe ${who}` : `${who} owes me`} ${over}`, title: theyPaid ? '🤝 I owe it back' : '🤝 They owe it back' },
      { id: `count:${theyPaid ? 'in' : 'out'}:${over}:${who}`, title: theyPaid ? '💰 Money received' : '💸 Count as spent', also: '(?:(?:an?|my|the) )?(?:gift|present|tip|bonus|extra|interest|treat|thank you|geskenk)|(?:for )?(?:my )?(?:trouble|birthday)' },
    ] : []),
    ...(more && !isBought ? spentButton(more) : []),
    ...(mayStop ? [{ id: `cmd:stop ${bill.merchant}`, title: '🛑 Stop the bill' }] : []),
  ];
  await ctx.done('settle', {
    person: who, undo, payment: more?.undo, transfers: idsOf(transfer, more?.transfer), ...(ticked && { bills: [{ id: bill.id, before: ticked.before }] }), ...(buttons.length && { buttons }),
  });
  return ctx.reply(paragraphs(
    `${left ? `✅ Noted ${money(ctx, settled.settled)}. Still open with ${who}: ${money(ctx, left)}.` : `✅ ${about} (${money(ctx, settled.settled)}).`}${note ? `\n${note}` : ''}`,
    more?.state === 'asked' && repaidLines(ctx, more).join('\n'),
    over && `That is *${money(ctx, over)} more* than was open. What is it?`,
    isBought && `_Did you log ${bought} already? If not, add it._`,
    ticked && billNote(ticked.bill, ctx.today),
    mayStop && `Nothing is open any more. Does the bill of ${formatMoney(bill.amount, bill.currency)} stop too?`,
    balances,
  ), buttons);
}

/** "Remind me to pay Sam 350 every month": a bill that is there to pay somebody back. */
const isBillTo = (bill, person) => bill.type === 'expense' && [bill.merchant, storeOf(bill.merchant)].some(name => name && nameKey(name) === nameKey(person));

/**
 * They owe Sam 2400, and pay the bill "Sam 350 monthly": that is no new spending, and they owe less after it.
 * @param {Object} payment - as for payBills()
 * @returns {Promise<boolean>} false when the bill is for something else
 */
export async function paysBack(ctx, bill, { amount, currency, date = ctx.today, source = {} }, { mayAsk = true } = {}) {
  if ([bill.currency, currency || bill.currency].some(c => c !== ctx.user.currency)) return false;
  const open = (await openDebts(ctx.user)).find(p => p.amount < 0 && isBillTo(bill, p.person));
  if (!open) return false;
  const [due, sum] = [Math.abs(open.amount), amount ?? toPay(bill)];
  if (due < sum) { // the last of it, or wages for someone who is owed for milk as well
    if (amount || !mayAsk) return false;
    await ctx.refuse(`🤝 You still owe ${inSentence(open.person)} *${money(ctx, due)}*. Did you pay that, or the bill of *${money(ctx, sum)}*?`, [
      { id: `cmd:paid ${open.person} ${due}`, title: `🤝 The ${money(ctx, due)}`.length <= 20 ? `🤝 The ${money(ctx, due)}` : '🤝 What I owe' }, { id: `log:${bill.merchant} ${sum}`, title: '🔁 The bill' },
    ]);
    return true;
  }
  const { accountId, paymentMethod: how } = source;
  const via = accountId !== undefined ? { via: accountId } : how ? { via: accountFor(ctx.accounts, how)?.id ?? null } : {};
  return (await settle(ctx, open.person, '', -1, { said: { amount: sum, note: '', how: { ...via, ...(date < ctx.today && { date }) } } })) !== false;
}

/** What "half", "everything" or "for dinner" comes to. Undefined is all of it, "part" is not said, and null is about something else. */
function sharePaid(words, { amount, entries }) {
  const share = shareSaid(words);
  if (share === 'all') return undefined;
  if (share === 'half') return round2(Math.abs(amount) / 2);
  if (share) return share;
  const about = entries.filter(e => isSameThing(words, e.note));
  return about.length ? Math.abs(round2(about.reduce((n, e) => n + e.amount, 0))) || null : null;
}

// "Another 200", "200 again": not the payment they told us about before.
const ANOTHER = /\b(?:another|again|extra)\b/i;

/** "Paid Sam 200", when that is on Sam's list and not on theirs. It is no new spending, because Sam's expense counted in full. */
async function paidAtHome(ctx, person, words) {
  const name = await whoIs(ctx.user, person);
  const open = (await owedAtHome(ctx.user)).find(p => isCalled(p.person, name));
  if (open && !paysFor(ctx, words, open)) return false;
  const said = readSum(ctx, words);
  const share = said.amount ? null : open ? sharePaid(said.note, { ...open, amount: round2(open.amount - open.waiting) }) : shareSaid(said.note) ? undefined : null;
  if (!said.amount && share === null) return false;
  if (share === 'part') return askSum(ctx, `How much did you pay ${open.person}? ${money(ctx, open.amount)} is open.`, `paid ${open.person}`);
  const { amount, note } = said.amount ? await inOwnMoney(ctx, said) : { amount: share };
  const repaid = await repayAtHome(ctx.user, open?.userId || name, amount, { isAnother: ANOTHER.test(words), how: said.how });
  if (!repaid) return false;
  const { state, person: who, paid, transfer, undo } = repaid;
  const another = amount && state !== 'asked' && { id: `cmd:paid ${who} another ${amount}`, title: '➕ Another payment' };
  if (state === 'known') {
    if (ctx.last) await setSession(ctx.user.phone, 'done', ctx.last); // "undo" still means the first time they said it
    return ctx.reply(`👍 You told me that already: ${money(ctx, paid)} paid back to ${who}, who still has to tick it off.`, another && [another]);
  }
  const buttons = [another, ...spentButton(repaid)].filter(Boolean);
  await ctx.done('settle', { person: who, payment: undo, transfers: idsOf(transfer), ...(buttons.length && { buttons }) });
  return ctx.reply(paragraphs([...repaidLines(ctx, repaid), note].filter(Boolean).join('\n'), await accountNote(ctx.user, [transfer?.fromId], said.how.date)), buttons);
}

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
  if (stillOwes && await settle(ctx, open.person, amount, 1, { question }) !== false) return;
  await ctx.reply(stillOwes ? `👍 That one is ticked off already, or taken back. ${open.person} still owes you *${money(ctx, open.amount)}*.` : '👍 That is not open any more, so there is nothing to tick off.');
}

/** "Ben paid his half" of the rent, to them: it is shared with Ben, and Ben has paid. */
export async function gotShare(ctx, id, amount, person) {
  const entry = await ownEntry(ctx.user, id);
  const [name] = await asListed(ctx.user, [person]);
  const list = await quietly(ctx, async quiet => {
    await shareNote(quiet, entry, [{ person: name, amount }]);
    await settle(quiet, name, String(amount), 1);
  });
  // Taking it back leaves nothing open, so "open again with Ben" would be wrong then.
  return replySeveral(ctx, `✅ ${name} paid you back *${money(ctx, amount)}* of *${entry.merchant}*, so it cost you *${money(ctx, round2(Math.abs(entry.homeTotal) - amount))}*.`,
    [entry], list.map(done => (done.kind === 'settle' ? { ...done, isSilent: true } : done)));
}

/** "No": it did not come, or it was another amount. */
export async function notGotBack(ctx, question) {
  const name = await denyPayment(ctx.user, question);
  await ctx.reply(name ? `👍 It stays on the list, and I will tell ${name}. Was it another amount? Send for example *${name.split(' ')[0]} paid 150*.` : '👍 You answered that one already, or it was taken back.');
}

/** "Yes" or "no", typed as the answer to such a question. False when none was asked lately. */
export async function answerQuestionAtHome(ctx, isYes) {
  const asked = (await openQuestions(ctx.user)).filter(q => q.isSent && q.day >= addDays(ctx.today, -2)).at(-1);
  if (!asked) return false;
  await (isYes ? gotBack : notGotBack)(ctx, asked.id);
  return true;
}

/** Money between two who live together, while nothing is open: nobody spent or earned it. False with anybody else. */
async function betweenHousemates(ctx, person, words, direction) {
  const said = readSum(ctx, words);
  // "Gave Lerato 500 for groceries" is money to do that with. "Paid Lerato 80 for a haircut" buys something.
  if (said.note && direction < 0 && /\bpaid\b/i.test(ctx.said || '')) return false;
  const mates = said.amount && canBeName(person) ? await housematesOf(ctx.user) : [];
  const mate = mates.length && housemateCalled(mates, await whoIs(ctx.user, person));
  if (!mate) return false;
  const [name, isIn] = [mate.name.trim(), direction > 0];
  const { amount, note: rate } = await inOwnMoney(ctx, said);
  const about = said.note ? ` for ${said.note}` : '';
  const transfer = await moveThroughMain(ctx.user, direction * amount, `${isIn ? 'Got from' : 'Sent to'} ${name}`, said.how);
  const buttons = [
    { id: cut(`cmd:${isIn ? `I owe ${name}` : `${name} owes me`} ${amount}${about}`, 256), title: isIn ? '🤝 I owe it back' : '🤝 They owe it back' },
    { id: cut(`count:${isIn ? 'in' : 'out'}:${amount}:${said.note && !isIn ? capital(thingIn(said.note)) : name}`, 256), title: isIn ? '💰 Count as received' : '💸 Count as spent' },
  ];
  if (transfer) await ctx.done('transfer', { id: transfer.id, buttons });
  const text = paragraphs(
    `🔁 *${money(ctx, amount)}* ${isIn ? 'from' : 'to'} ${name}${about}. It stays in your household, so it does not count as ${isIn ? 'income' : 'spent'}.${rate ? `\n${rate}` : ''}`,
    transfer && await accountNote(ctx.user, [transfer.fromId, transfer.toId], said.how.date),
  );
  return (transfer ? ctx.reply : ctx.refuse)(text, buttons);
}

/** "Dinner 640", and then "Sam paid". */
function askWhoPaid(ctx, entry, person) {
  const name = inSentence(person);
  return ctx.refuse(`🤝 Did ${name} pay for *${entry.merchant}* (${formatMoney(entry.total, entry.currency)})?`, [
    { id: cut(`paid-by:${entry.id}:${name}`, 256), title: '🤝 Yes, and I owe it', also: 'i owe (?:it|them|him|her).*', isYes: true },
    { id: `ed:${entry.id}:delete`, title: '🎁 Yes, a treat', also: '(?:my |a )?(?:treat|gift|present)' }, { id: 'never-mind', title: '💸 No, I paid', isNo: true },
  ]);
}

/** The first of those: it stays what they spent, but not out of their own account, and they owe it to somebody. */
export async function paidByOther(ctx, id, person) {
  const { entry, before } = await updateEntry(ctx.user, id, { accountId: null }, { learn: false, today: ctx.today });
  const debt = await addDebt(ctx.user, { person, amount: -Math.abs(entry.homeTotal), note: entry.merchant });
  await ctx.done('several', { list: [{ kind: 'change', id, before: { accountId: before.accountId } }, { kind: 'debt', id: debt.id, person: debt.person }] });
  return ctx.reply(paragraphs(`🤝 Noted: ${entry.merchant}. ${standing(ctx, debt.person, (await openWith(ctx.user, debt.person))?.amount || 0)}.`, await accountNote(ctx.user, [before.accountId])));
}

/** "Sam already paid", while Sam owes nothing. False for a name that may be no person. */
async function nothingOpen(ctx, person, words, direction) {
  const said = readSum(ctx, words);
  if (said.amount || !canBeName(person) || !shareSaid(said.note) || findMerchant(person, { isName: true })) return false;
  const isForMe = /\b(?:me|us|back)\b/i.test(ctx.said || '');
  const entry = direction > 0 && !isForMe && await justNow(ctx);
  if (entry && (shareSaid(said.note) !== 'all' || /\bhalf\b/i.test(said.note))) return false; // "Sam paid his half" is about that one (sharing.js)
  if (entry && canPayForMe(person, ctx.today)) return askWhoPaid(ctx, entry, person);
  const isPerson = canPayForMe(person, ctx.today) && (/\b(?:me|us|back|his|her|their|owe[sd]?)\b/i.test(ctx.said || '') || !matchCategory(person, ctx.custom));
  if (!isPerson && !(await isKnown(ctx.user, person))) return false;
  const name = inSentence(await whoIs(ctx.user, person));
  return ctx.reply(direction > 0
    ? `👍 Nothing is open with ${name}, so there is nothing to tick off.\n_Did they pay you something? Send it with the amount, like *${name} paid me 200*._`
    : `👍 You owe ${name} nothing on my list, so there is nothing to tick off.\n_Did you pay them something? Send it with the amount, like *paid ${name} 200*._`);
}

/** Whichever of these it is: a debt that is paid, money that stays in the household, or nothing that was open. */
async function changedHands(ctx, person, words, direction, options) {
  for (const read of [() => settle(ctx, person, words, direction, options), () => betweenHousemates(ctx, person, words, direction), () => nothingOpen(ctx, person, words, direction)]) {
    const result = await read();
    if (result !== false) return result;
  }
  return false;
}

// Words between "Sam paid" and the amount that name no thing.
const FILLING = /(?<![\p{L}'])(?:me|us|it|this|back|the|my|his|her|their|an?|about|around|only|just|exactly|another|extra|some|all|full|in|of|with|by|via|r|zar|rands?|cash|eft|e-?wallet|payment|transfer|deposit|instal?ment|part|first|last|final|rest|remaining|other|half|amount|also|now|ons)(?![\p{L}'])/giu;
/** "Groceries" in "groceries 500", when something is said in front of the amount. */
const thingBefore = words => clean((words.match(/^(\D*?)(?:(?<!\p{L})r\s?|[$€£])?\d/iu)?.[1] || '').replace(FILLING, ' ')).replace(/\s+/g, ' ');

/** "Sam paid me back 200", "Sam paid", "Sam paid me half of it", "Sam paid groceries 200". */
async function theyPaid(ctx, person, words = '') {
  const isToMe = /\b(?:me|us|back|my|ons|terug)\b/i.test(words);
  const thing = thingBefore(words);
  if (thing && !isToMe) {
    // Dinner may be what they owe. Anything else is something they paid for.
    const isOwed = (await openWithAny(ctx.user, person)).some(p => p.amount > 0 && p.entries.some(e => isSameThing(thing, e.note)));
    if (!isOwed) return await isKnown(ctx.user, person) ? paidForMe(ctx, person, words) : false;
  }
  const tail = words.replace(/^(?:(?:me|us|it|this|back|my|ons|terug)(?:\s+|$))+/i, '').replace(/\s+(?:back|terug)$/i, '');
  // "Sam paid 300 for the fridge" may have been in a shop.
  return !isToMe && /\d.*\s(?:for|vir)\s/i.test(words) && /\bpaid\b/i.test(ctx.said || '')
    ? settle(ctx, person, tail, 1, { bySum: false }) : changedHands(ctx, person, tail, 1, { bySum: isToMe });
}

/** "Paid Sam 200", "gave Sam his money back", "paid Sam the rest". */
async function iPaid(ctx, person, words = '') {
  const isBack = /^(?:back|terug|his|her|their)\b|\b(?:back|terug)$/i.test(words);
  const tail = words.replace(/^(?:(?:back|terug)(?:\s+|$))+|\s+(?:back|terug)$/gi, '').replace(/^(?:(?:his|her|their|the)\s+)+(?=\S*\d)/i, '');
  const result = await changedHands(ctx, person, tail, -1);
  if (result !== false || !isBack || !canBeName(person) || findMerchant(person, { isName: true })) return result;
  // "Gave Sam back his 85", while they owe Sam nothing.
  const [entry, ...more] = parseQuickAdd(`paid ${person} ${tail}`, ctx) || [];
  if (entry?.type !== 'expense' || !entry.merchant || more.length) return false;
  return saveEntries(ctx, [entry], { note: `You owed ${inSentence(person)} nothing on my list, so it counts as spent.` });
}

/** "Wifi 250 to Ayesha paid" */
async function paidThemFor(ctx, person, sum, what, isPaid) {
  if (!canBeName(person)) return false;
  if (!isPaid) {
    const { amount } = readMoney(sum) || {};
    const open = [...await openWithAny(ctx.user, person), ...(await owedAtHome(ctx.user)).filter(p => isCalled(p.person, person)).map(p => ({ amount: -Math.abs(p.amount) }))];
    if (!open.some(p => p.amount === -amount)) return false;
  }
  return iPaid(ctx, person, `${sum} for ${what}`);
}

/** "Paid back 50", without a name: to whoever they owe, or by whoever owes them. */
async function paidSomeoneBack(ctx, words) {
  const said = readSum(ctx, words);
  if (!said.amount || said.note) return false;
  const [open, atHome] = await Promise.all([openDebts(ctx.user), owedAtHome(ctx.user)]);
  const mine = [...open.filter(p => p.amount < 0), ...atHome.filter(p => !open.some(other => other.housemate === p.userId && other.amount < 0))];
  const able = mine.length === 1 ? mine : mine.filter(p => said.amount <= Math.abs(p.amount));
  if (able.length) return able.length === 1 ? iPaid(ctx, able[0].person, `back ${words}`) : askWho({ ...ctx, said: `paid them back ${words}` }, 'them', able);
  const theirs = open.filter(p => p.amount >= said.amount).slice(0, 3);
  if (!theirs.length || mine.length) return false;
  const [sum, isOne] = [formatMoney(said.amount, said.currency || ctx.user.currency), theirs.length === 1];
  return ctx.refuse(isOne ? `🤔 Did ${theirs[0].person} pay you *${sum}* back?` : `🤔 Who paid you *${sum}* back?`,
    [...theirs.map(p => ({ id: cut(`cmd:${p.person} paid me back ${words}`, 256), title: isOne ? '✅ Yes' : cut(p.person, 20).trim(), isYes: isOne })),
      ...(theirs.length < 3 ? [{ id: 'never-mind', title: isOne ? 'No' : 'Nobody', isNo: true }] : [])]);
}

/** "Got 200 from Sam", "got my money back from Sam". A shop or an employer is not on the list, so that is money received. */
const gotFrom = (ctx, person, words = '') => changedHands(ctx, person, words.replace(/^(?:(?:back|my|the|an?|paid)\s+)+|\s+(?:back|terug)$/gi, ''), 1);

/** "The medical aid paid 600 back", while nothing is open with them. */
async function paidBack(ctx, person, text) {
  // A shop that pays back is a refund.
  if (!canBeName(person) || findMerchant(person, { isName: true })) return false;
  const [entry, ...more] = parseQuickAdd(`received from ${person} ${text}`, ctx) || [];
  if (entry?.type !== 'income' || !entry.merchant || more.length) return false;
  return saveEntries(ctx, [entry], { note: `I had nothing open with ${entry.merchant}, so it counts as money received.` });
}

/** "Everyone paid", "settle all". @param {number} direction - 1: only what others owe */
async function settleAll(ctx, direction) {
  const open = (await openDebts(ctx.user)).filter(p => p.amount && (!direction || Math.sign(p.amount) === direction));
  if (!open.length) return ctx.reply(direction ? '🤝 Nobody owes you anything.' : '🤝 Nobody owes anybody.');
  const [list, moved] = [[], []];
  for (const { person } of open) {
    const { undo, transfer } = await settleWith(ctx.user, person);
    list.push({ kind: 'settle', person, undo, transfers: idsOf(transfer) });
    moved.push(transfer?.fromId, transfer?.toId);
  }
  await ctx.done('several', { list });
  return ctx.reply(paragraphs(`✅ All settled:\n${open.map(p => `• ${standing(ctx, p.person, p.amount).replace('owes', 'owed').replace('You owe ', 'You owed ')}`).join('\n')}`, await accountNote(ctx.user, moved)));
}

// ── Letting it go ────────────────────────────────────────────────────────────

/** "Forget about Sam's 200", "write off Sam": nobody pays it, so it comes off the list while no money moves. */
async function writeOff(ctx, person, words = '', { isClear = false } = {}) {
  const open = await openWithAny(ctx.user, person);
  if (!open.length && isClear && canBeName(person)) return ctx.reply(`👍 Nothing is open with ${inSentence(person)}, so there is nothing to write off.`);
  if (open.length !== 1) return open.length ? askWho(ctx, person, open) : false;
  const said = readSum(ctx, words);
  const share = said.amount ? null : sharePaid(said.note, open[0]);
  if (!said.amount && (share === null || share === 'part')) return false;
  const { amount } = said.amount ? await inOwnMoney(ctx, said) : { amount: share };
  const { person: name, theyOwed, amount: gone, left, ofExpenses, rows } = await writeOffDebt(ctx.user, open[0].person, amount);
  await ctx.done('written-off', { person: name, rows });
  const lent = theyOwed ? round2(gone - ofExpenses) : 0;
  return ctx.reply(paragraphs(
    `🗑️ Taken off the list: ${theyOwed ? `${name} does not have to pay you *${money(ctx, gone)}*` : `you do not have to pay ${name} *${money(ctx, gone)}*`} any more.${left ? ` Still open with ${name}: ${money(ctx, left)}.` : ''}`,
    theyOwed && ofExpenses > 0 && `${ofExpenses === gone ? 'It' : `${money(ctx, ofExpenses)} of it`} counts as your own spending again.`,
  ), lent > 0 ? [{ id: `count:out:${lent}:${name}`, title: '💸 Count as spent' }] : undefined);
}

/** "Write off the rest", without a name: of whoever paid a part just now, or the only one there is. */
async function writeOffRest(ctx) {
  const open = await openDebts(ctx.user);
  const person = (ctx.last?.kind === 'settle' && ctx.last.person) || (open.length === 1 && open[0].person);
  if (person) return writeOff(ctx, person);
  return open.length ? askWho(ctx, 'the rest', open) : false;
}

/** "Sam won't pay", "the claim was declined": it stays on the list unless they say so. */
async function notPaid(ctx, person) {
  const open = (person ? await openWithAny(ctx.user, person) : (await openDebts(ctx.user)).filter(p => p.claims)).filter(p => p.amount > 0);
  if (open.length !== 1) return open.length ? askWho(ctx, person || 'claim', open) : false;
  const [{ person: name, amount }] = open;
  return ctx.refuse(`⏳ It is still on the list: ${standing(ctx, name, amount)}. Shall I take it off?`, [
    { id: `cmd:write off ${name}`, title: '🗑️ Yes, take it off', isYes: true }, { id: 'never-mind', title: '⏳ No, keep it', isNo: true },
  ]);
}

// ── Who paid for whom ────────────────────────────────────────────────────────

/** What "Sam paid 150 for lunch" is about, if a person paid. A shop or a bank card pays for nobody. */
function paidBy(ctx, person, text) {
  if (!canPayForMe(person, ctx.today)) return null;
  const words = clean(text).replace(/^(?:my|our)\s+/i, '');
  const [first, ...more] = parseQuickAdd(words, ctx) || [];
  if (!first || [first, ...more].some(e => e.type !== 'expense' || e.currency !== first.currency)) return null;
  const { rest, date, found = '' } = findDate(words, ctx.today);
  const what = more.length ? listOf([first, ...more].map(e => e.merchant.toLowerCase())) : thingIn(clean(readMoney(rest)?.rest || '').replace(/^(?:for\s+)?(?:(?:me|us)\s+)?(?:for\s+)?/i, '').replace(/\s+(?:for|at|from|vir)$/i, ''));
  return {
    name: inSentence(person), what: cut(what, 100).trim() || 'shared expense', isOne: !more.length, isNamed: Boolean(what),
    when: date && !more.length ? ` ${found.trim()}` : '',
    currency: first.currency, amount: round2(more.reduce((n, e) => n + e.amount, first.amount)),
  };
}

const PAID_SUM = new RegExp(`^${THEY}paid\\s+${SUM}$`, 'iu');
/** "Acme paid 500", with nothing open: to them, or for them? False when it says something else. */
export async function askWhoGotIt(ctx, text) {
  const [, person, words] = text.match(PAID_SUM) || [];
  const said = person && readMoney(words);
  if (!said || clean(said.rest) || !canBeName(person) || findMerchant(person, { isName: true }) || matchCategory(person, ctx.custom)) return false;
  const [name, sum] = [inSentence(person), typed(ctx, said)];
  await ctx.refuse(`🤔 ${inSentence(person).replace(/^./, c => c.toUpperCase())} paid *${formatMoney(said.amount, said.currency || ctx.user.currency)}*. Did you get that money, or was it for something of yours?`, [
    { id: cut(`say:got ${sum} from ${name}`, 256), title: '💰 I got it', also: '(?:it was |they paid )?(?:to )?me|i got (?:it|that|the money)' },
    ...(canPayForMe(person, ctx.today) ? [{ id: cut(`cmd:I owe ${name} ${sum}`, 256), title: '🤝 I owe it back', also: '(?:it was )?for me|for something of mine' }] : []),
    { id: 'never-mind', title: '🎁 Nothing to log', also: 'neither|nothing|no' },
  ]);
  return true;
}

// "Insurance claim paid 4500 for the geyser", "medical aid paid 450 for the doctor": no friend who has to get it back.
const PAYS_OUT = /^(?:(?:the|my|our)\s+)?(?:(?!(?:the|my|our)\s)\p{L}+\s+){0,2}?(?:insurance|insurer|medical\s+aid|sars|uif|raf|coida)\b/iu;

/** "Sam paid for lunch 150" could be read two ways, so it asks. */
async function paidForMe(ctx, person, text, { bill } = {}) {
  const isSomeone = PRONOUN.test(person) || /^(?:someone|somebody)$/i.test(person);
  const [from] = person.match(PAYS_OUT) || [];
  const paid = paidBy(ctx, isSomeone || from ? 'Sam' : person, text);
  if (!paid) return false;
  if (from) {
    const sum = formatMoney(paid.amount, paid.currency || ctx.user.currency);
    return ctx.refuse(`💰 Did you get the *${sum}* from ${inSentence(from)}, or did they pay it to somebody else?`, [
      { id: `log:received ${typed(ctx, paid)} from ${from}${paid.isNamed ? ` for ${paid.what}` : ''}${paid.when}`, title: '✅ I got it', isYes: true, also: '(?:to )?me|i did|(?:into|in) my (?:bank|account)' },
      { id: 'never-mind', title: 'Paid to them', isNo: true, also: '(?:(?:they )?paid )?(?:it )?(?:to |the )*(?:them|him|her|somebody else|someone else|directly|direct|straight|(?:the )?(?:plumber|doctor|hospital|garage|panel beater|dentist|shop))(?: directly)?' },
    ]);
  }
  if (isSomeone) {
    return ctx.refuse(`🤝 Who paid? If they paid for you, send for example *I owe Sam ${typed(ctx, paid)} for ${paid.what}*.\nIf it was your own money, just send *${paid.what} ${typed(ctx, paid)}*.`);
  }
  const mate = housemateCalled(await housematesOf(ctx.user), await whoIs(ctx.user, person));
  const [owe, own] = [`I owe ${paid.name} ${typed(ctx, paid)}${paid.isNamed ? ` for ${paid.what}` : ''}${paid.when}`, paid.isOne ? `${paid.what} ${typed(ctx, paid)}${paid.when}` : cut(text, 250)];
  return ctx.refuse(paragraphs(
    `🤝 If ${paid.name} paid for you, send *${owe}*.\nIf it was your own money, just send *${own}*.`,
    mate && `👪 Is it for both of you? Then let ${paid.name} send *${own}*, and it counts once for your household.`,
    bill && `🔁 *${bill.merchant}* is on your list of bills. Send *skip ${bill.merchant.toLowerCase()}*, and I leave it for this time.`,
  ), [
    { id: `cmd:${owe}`, title: '🤝 I owe it back' }, { id: `log:${own}`, title: '💸 My own money' }, { id: 'never-mind', title: '🎁 Nothing to log', also: '(?:(?:an?|his|her|their|my) )?(?:treat|gift|present)|nothing|(?:for )?free' },
  ]);
}

/** The same for a message that starts with somebody: only when that can be a person who pays for others. */
async function boughtFor(ctx, person, text, { isForMe = false } = {}) {
  if (PRONOUN.test(person)) return isForMe ? paidForMe(ctx, person, text) : false;
  if (!canPayForMe(person, ctx.today) || (!isForMe && !thingBefore(text))) return false;
  const known = isForMe || await isKnown(ctx.user, person) || !matchCategory(person, ctx.custom);
  return known ? paidForMe(ctx, person, text) : false;
}

/** "Naledi paid the rent", "my mom bought groceries": what did it cost, or is it a bill of theirs? */
async function paidSomething(ctx, person, words) {
  if (/\d/.test(words) || PRONOUN.test(person) || !canPayForMe(person, ctx.today)) return false;
  const { rest, date, found = '' } = findDate(words, ctx.today);
  const what = cut(thingIn(clean(rest).replace(/^(?:for\s+)?(?:(?:me|us)\s+)?(?:for\s+)?/i, '')), 60).trim();
  const bill = what && await findRecurring(ctx.user, what);
  const category = matchCategory(what, ctx.custom);
  if (!bill && (!category || isIncomeCategory(category))) return false; // "Sam paid the rest", "Acme paid the invoice"
  const after = `for ${what}${date ? ` ${found.trim()}` : ''}`;
  if (!bill) return askSum(ctx, `How much did ${inSentence(person)} pay for ${what.toLowerCase()}?`, `${person} paid`, after);
  return paidForMe(ctx, person, `${typed(ctx, bill)} ${after}`, { bill });
}

/** "Sam and I paid 300 for dinner": who put the money down decides who owes what. "300 each" is what each of them paid. */
async function paidTogether(ctx, person, text, { isEach = false } = {}) {
  const each = /\beach\b|\bapiece\b/i;
  if (isEach || each.test(text)) {
    const entries = parseQuickAdd(text.replace(each, ' '), ctx);
    if (!entries || entries.some(e => e.type !== 'expense')) return false;
    return saveEntries(ctx, entries.map(({ unsure, ...e }) => e), { note: '_That is what you paid yourself._' });
  }
  const paid = person && paidBy(ctx, person, text);
  if (!paid?.isOne) return false;
  const { name, what } = paid;
  const half = typed(ctx, { ...paid, amount: round2(paid.amount / 2) });
  return ctx.refuse(`🤝 ${formatMoney(paid.amount, paid.currency || ctx.user.currency)} for ${what}: did you each pay half, or did you or ${name} pay all of it?`, [
    { id: `log:${what} ${half}`, title: '💸 Half each', also: 'each|both|both of us|we (?:both|each) (?:paid|did).*|(?:each )?half|half.half|50.50|halves' },
    { id: `cmd:${what} ${typed(ctx, paid)} split with ${name}`, title: '🤝 I paid it all', also: 'i|me|i did|i paid|i paid (?:for )?(?:it|everything|all)(?: of it)?|mine' },
    { id: `cmd:I owe ${name} ${half} for ${what}`, title: '🤝 They paid it all', also: `(?:they|he|she|${nameKey(name)})(?: (?:did|paid|paid (?:for )?(?:it|everything|all)(?: of it)?))?` },
  ]);
}

// ── A name that no other rule knew ───────────────────────────────────────────

/**
 * "Bongani 85" or "sorted sam 200", when that is somebody with something open, and nothing else explains it:
 * ask before it is saved as an expense with an odd name.
 * @param {Object} entry - what parseQuickAdd() made of it
 * @returns {Promise<boolean>} whether it asked
 */
export async function askAboutPerson(ctx, text, entry) {
  if (entry.category || findMerchant(entry.merchant, { isName: true })) return false;
  const words = ` ${nameKey(text.replace(/[,;:.!?]/g, ' '))} `;
  // "Gift for Sam" and "lunch with Sam" are expenses.
  const isNamed = person => {
    const [first, ...more] = nameKey(person).split(' ');
    return [[first, ...more].join(' '), first].some(name => {
      const at = words.indexOf(` ${name} `);
      return at >= 0 && !/\s(?:for|with|vir|met|and|of|at|by)$/.test(words.slice(0, at));
    });
  };
  const open = (await openDebts(ctx.user)).filter(p => p.amount && !p.claims && isNamed(p.person));
  if (open.length !== 1) return false;
  const [{ person, amount: due }] = open;
  if (due > 0 && /^(?:(?:i|we)\s+)?(?:(?:have|just|also)\s+)*paid\s/i.test(text)) return false; // that was for something
  const sum = typed(ctx, { amount: Math.abs(entry.amount), currency: entry.currency });
  const theyOwe = due > 0;
  await ctx.refuse(`🤔 ${standing(ctx, person, due)}. Is this about that?`, [
    { id: `cmd:${theyOwe ? `${person} paid me ${sum}` : `paid ${person} ${sum}`}`, title: theyOwe ? '✅ They paid me' : '✅ I paid them', isYes: true },
    { id: `cmd:${theyOwe ? `lent ${person} ${sum}` : `borrowed ${sum} from ${person}`}`, title: theyOwe ? '➕ I lent them more' : '➕ I got more' },
    { id: cut(`log:${text}`, 256), title: '💸 Something else', isNo: true },
  ]);
  return true;
}

// ── The list ─────────────────────────────────────────────────────────────────

const LENT = '(?:(?:lent|lend|loaned|advanced)(?:\\s+out)?|borrowed\\s+out)';
const MONEY = '(?:(?:some|a\\s+bit\\s+of|the)\\s+)?(?:money|cash)\\s+';
const LET_GO = '(?:please\\s+)?(?:write|wrote|written|writing)\\s+off|forgive|forgave|waive|let\\s+go\\s+of|skryf\\s+af';
const DECLINED = '(?:declined|rejected|refused|denied|turned\\s+down)';
const DROP = 'forget(?:\\s+about)?|cancel|scrap|drop|clear|delete|remove|wipe';
const IOU = "(?:debts?|loans?|ious?|money|balance|share|part|skuld)";
const STILL = '((?:(?:still|now|also|only|just|actually|nou|nog|steeds)\\s+)*)';
const REMIND = "(?:please\\s+)?(?:remind\\s+(?:me|us)|do\\s*n'?t\\s+(?:let\\s+me\\s+)?forget)\\s+(?:that\\s+)?";
const WILL_PAY = '(?:(?:still|also|only)\\s+)?(?:will|must|should|has\\s+to|have\\s+to|needs?\\s+to|(?:is|are)\\s+(?:going|supposed)\\s+to|promised\\s+to|(?:said|says)\\s+(?:he|she|they)(?:\'ll|\\s+will|\\s+would))\\s+(?:still\\s+)?(?:pay|give|send|transfer|eft|return)\\s+(?:me|us)\\s+(?:back\\s+)?(?:the\\s+)?';
const isTotal = words => /\b(?:still|now|in total|altogether|all together|nou|nog|steeds)\b/i.test(words);
const TAIL = '(?:\\s+(.+))?';
const EACH_OF_US = '(?:(?:have|both|each|just)\\s+)*';

export const PEOPLE_COMMANDS = [
  [/^(?:owed|(?:(?:show|list|what are|see)(?: me)? )?(?:(?:all|of|my|the|open|our) )*(?:debts?|loans)|(?:what|which) (?:debts|loans) do (?:i|we) (?:still )?have|ious?|who owes(?: me| what| us)?(?: money)?|(?:what|how much) do i (?:still )?owe(?: \S+){0,3}|(?:how much |what )?(?:does|do) \S+(?: \S+)? (?:still )?owe (?:me|us)|do i (?:still )?owe(?: \S+){0,3}|does (?:anyone|anybody|someone) (?:still )?owe me(?: anything| money)?)\??$/i, owed],
  [/^(?:(?:show\s+)?(?:my\s+|open\s+)*(?:claims?|reimbursements?)|what can i claim(?: back)?|who pays? me back)\??$/i, claims],

  // "Lent Sam 5000, he pays back 500 a month", see clauses.js
  [/^they pay\? (.+?): (\S+)/, (ctx, m) => ctx.reply(`👍 Each time ${inSentence(m[1])} pays, send *${inSentence(m[1])} paid me ${m[2]}*, and I take it off.`)],
  // Lent, and borrowed.
  people(`${I}${LENT}\\s+(?:${MONEY})?to\\s+${PERSON}\\s+(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1, moves: true })),
  people(`${I}${LENT}\\s+${SUM}\\s+to\\s+${PERSON}${TAIL}`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: 1, moves: true })),
  people(`${I}${LENT}\\s+${PERSON}\\s+(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1, moves: true })),
  people(`${I}(?:gave|give)\\s+${PERSON}\\s+(?:an?\\s+)?loan\\s+(?:of\\s+)?(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1, moves: true })),
  people(`${I}(?:gave|give|sent)\\s+${PERSON}\\s+(.*\\d.*?)\\s+(?:as\\s+a\\s+loan|on\\s+loan|to\\s+borrow)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: 1, moves: true })),
  people(`(?:an?\\s+)?loan\\s+(?:of\\s+${SUM}\\s+)?to\\s+${PERSON}${TAIL}`, (ctx, m) => debt(ctx, m[2], `${m[1] || ''} ${m[3] || ''}`, { sign: 1, moves: true })),
  people(`${THEY}(?:lent|lend|loaned|borrowed|leen|geleen)\\s+(?:me|us|my)\\s+(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: -1, moves: true })),
  people(`${THEY}borrowed\\s+(?:(?:from|off)\\s+(?:me|us)\\s+)?(.*\\d.*?)(?:\\s+(?:from|off)\\s+(?:me|us)(\\s.+)?)?`, (ctx, m) => debt(ctx, m[1], `${m[2]}${m[3] || ''}`, { sign: 1, moves: true })),
  people(`${I}borrowed\\s+(?:${MONEY})?from\\s+${PERSON}\\s+(.*\\d.*)`, (ctx, m) => debt(ctx, m[1], m[2], { sign: -1, moves: true })),
  people(`${I}borrowed\\s+${SUM}\\s+(?:from|off)\\s+${PERSON}${TAIL}`, (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, { sign: -1, moves: true })),
  people(`${I}borrowed\\s+${PERSON}\\s+(.*\\d.*)`, (ctx, m) => askWhoLent(ctx, m[1], m[2])),
  people(`${I}borrowed\\s+${SUM}(?:\\s+(for\\s.+))?`, async (ctx, m) => { const said = readMoney(m[1]); return said ? askLender(ctx, said, `${m[1]} ${m[2] || ''}`.trim()) : false; }),
  [/^(?:i\s+|we\s+)?(?:have\s+|just\s+)*(?:got|get|take|took|taken|receive|received)\s+(?:out\s+)?((?=.*\d)(?=.*\bloan\b).+)$/i, (ctx, m) => tookLoan(ctx, m[1])],
  [/^((?:new\s+|personal\s+|cash\s+)?loan\s+(?=.*\d)(?=(?:.*\s)?from\s).+)$/i, (ctx, m) => tookLoan(ctx, m[1])],
  [new RegExp(`^(?:i\\s+)?(?:re)?paid\\s+(?:back\\s+)?${SUM}\\s+(?:back\\s+)?(?:on|off|of|to|towards|into|for)\\s+(?:the|my|our)\\s+(?:(\\S+)\\s+)?loan$`, 'i'), (ctx, m) => paidLoan(ctx, m[1], m[2])],
  [new RegExp(`^(?:my\\s+|the\\s+)?loan\\s+(?:(?:re)?payment|instal?ment)\\s+(?:of\\s+)?${SUM}$`, 'i'), (ctx, m) => paidLoan(ctx, m[1])],

  // Who owes what.
  people(`${PERSON}\\s+(?:has\\s+|have\\s+)?${STILL}(?:owes?|skuld)\\s+(?:me|us|my|ons)(?:\\s+(.+))?`, (ctx, m) => owes(ctx, m[1], m[3] || '', { sign: 1, isTotal: isTotal(`${m[2]} ${m[3] || ''}`) })),
  people(`${PERSON}\\s+${STILL}owes\\s+(.*\\d.*)`, (ctx, m) => owes(ctx, m[1], m[3], { sign: 1, isTotal: isTotal(`${m[2]} ${m[3]}`) })),
  people(`(?:i|we)\\s+${STILL}owe\\s+${SUM}\\s+(?:to|at)\\s+${PERSON}${TAIL}`, (ctx, m) => owes(ctx, m[3], `${m[2]} ${m[4] || ''}`, { sign: -1, isTotal: isTotal(`${m[1]} ${m[4] || ''}`) })),
  people(`(?:(?:i|we|ek|ons)\\s+)?${STILL}(?:owe|skuld)\\s+(?:vir\\s+)?${PERSON}\\s+(.+)`, (ctx, m) => owes(ctx, m[2], m[3], { sign: -1, isTotal: isTotal(`${m[1]} ${m[3]}`) })),
  people(`${PERSON}\\s+(?:does\\s+not|doesn'?t|no\\s+longer)\\s+owes?\\s+(?:me|us)(?:\\s+(?:anything|a\\s+thing|a\\s+cent|money|it|that|any|more|anymore|now))*`, (ctx, m) => owesNothing(ctx, m[1], 1)),
  people(`(?:i|we)\\s+(?:do\\s+not|don'?t|no\\s+longer)\\s+owe\\s+${PERSON}(?:\\s+(?:anything|a\\s+thing|a\\s+cent|money|it|that|any|more|anymore|now))*`, (ctx, m) => owesNothing(ctx, m[1], -1)),

  people(`${REMIND}${PERSON}\\s+(?:${WILL_PAY}|${STILL}owes?\\s+(?:me|us)\\s+)(.*\\d.*)`, (ctx, m) => willPay(ctx, m[1], m[3], { isReminder: true })),
  people(`${PERSON}\\s+${WILL_PAY}(\\S*\\d\\S*\\s+(?!back$)\\D.*)`, (ctx, m) => willPay(ctx, m[1], m[2])),

  // Settled, or let go.
  people("(?:(?:let's|lets|can\\s+we|we\\s+must|time\\s+to)\\s+)?(?:settle|square)\\s+up", ctx => owed(ctx)), // who with?
  people(`(?:settle|settled|clear)\\s+(?:up\\s+)?(?:with\\s+)?(?:all|every(?:one|body|thing)|it\\s+all)(?:\\s+(?:the\\s+)?(?:debts?|of\\s+them|up))?`, ctx => settleAll(ctx, 0)),
  people('(?:every(?:one|body)|they\\s+all|all\\s+of\\s+them|almal)\\s+(?:(?:has|have|just|already|finally|now|het)\\s+)*(?:paid|settled|betaal)(?:\\s+(?:me|us|up|back|already|now|everything|in\\s+full|their\\s+\\S+))*', ctx => settleAll(ctx, 1)),
  people(`(?:settle|settled)(?:\\s+(?:up\\s+)?(?:with\\s+)?)${PERSON}(?:\\s+(.*\\d.*))?`, async (ctx, m) => (await settle(ctx, m[1], m[2])) || ctx.reply(`There is nothing open with ${m[1]}. Send *owed* to see the list.`)),
  people(`${PERSON}\\s+(?:and|&)\\s+(?:i|me)\\s+are\\s+(?:all\\s+|now\\s+)*(?:even|square|quits|settled(?:\\s+up)?)`, (ctx, m) => settle(ctx, m[1])),
  people(`${PERSON}\\s+is\\s+(?:all\\s+|now\\s+)*(?:settled(?:\\s+up)?|square|paid\\s+up)`, (ctx, m) => settle(ctx, m[1])),
  people(`(?:${LET_GO})\\s+(?:(?:the|all|what)\\s+)*(?:rest|remaining(?:\\s+\\S+)?|it|that|debt)|(?:${DROP})\\s+(?:about\\s+)?the\\s+rest`, writeOffRest),
  people(`(?:${LET_GO})\\s+(?:the\\s+)?${PERSON}(?:'s|s'?)?(?:\\s+${IOU})?(?:\\s+(?:of\\s+)?${SUM})?`, (ctx, m) => writeOff(ctx, m[1], m[2], { isClear: true })),
  people(`(?:${LET_GO}|${DROP})\\s+(?:the\\s+)?${PERSON}\\s+(?:${IOU}(?:\\s+(?:of\\s+)?${SUM})?|${SUM})`, (ctx, m) => writeOff(ctx, m[1], m[2] || m[3])),
  people(`(?:${LET_GO}|${DROP})\\s+(?:the\\s+)?(?:(?:money|rest|what|everything|${SUM})\\s+)(?:that\\s+)?${PERSON}\\s+(?:still\\s+)?owes?(?:\\s+(?:me|us))?`, (ctx, m) => writeOff(ctx, m[2], m[1])),
  people(`(?:${LET_GO}|forget\\s+about|let)\\s+${PERSON}`, (ctx, m) => (/^let\b/i.test(m[0]) ? false : writeOff(ctx, m[1]))),
  people(`${PERSON}\\s+(?:still\\s+)?(?:will\\s+(?:never|not)|won'?t|is(?:\\s+not|\\s+never|n'?t)\\s+going\\s+to|can'?t|cannot|refuses\\s+to|never|did\\s+not|didn'?t|has\\s+not|hasn'?t)\\s+(?:be\\s+able\\s+to\\s+)?(?:re)?(?:pay|paid)(?:\\s+(?:me|us|it|that|back|up|yet|ever|still|the\\s+money))*`, (ctx, m) => notPaid(ctx, m[1])),
  people(`(?:the\\s+|my\\s+)?claim\\s+(?:(?:has|was|is|got|been)\\s+)*${DECLINED}(?:\\s+by\\s+(?:the\\s+)?${PERSON})?`, (ctx, m) => notPaid(ctx, m[1])),
  people(`(?:the\\s+)?${PERSON}\\s+(?:(?:has|have)\\s+)?${DECLINED}(?:\\s+(?:it|that|this|(?:the|my)\\s+(?:claim|rest|request|refund)))?`, (ctx, m) => notPaid(ctx, m[1])),
  people("(?:please\\s+)?(?:do\\s*n'?t|do\\s+not|ca\\s*n'?t|cannot|wo\\s*n'?t|stop)\\s+claim(?:ing)?\\s+(?:back\\s+)?(?:the\\s+)?(?:rest|remainder|balance|remaining\\s+\\S+)", writeOffRest),

  // Together, or by somebody else.
  people(`(?:${PERSON}\\s+(?:and|&)\\s+(?:i|me)|(?:i|me)\\s+(?:and|&)\\s+${PERSON})\\s+${EACH_OF_US}paid\\s+(.*\\d.*)`, (ctx, m) => paidTogether(ctx, m[1] || m[2], m[3], { isEach: /\beach\s+(?:have\s+)?paid\b/i.test(m[0]) })),
  people('we\\s+(?:both\\s+|each\\s+)*paid\\s+(.*\\d.*\\beach\\b.*)', (ctx, m) => paidTogether(ctx, null, m[1])),
  people(`${THEY}(?:paid|bought|got|covered)\\s+(.*\\d.*?)\\s+for\\s+(?:me|us)`, (ctx, m) => boughtFor(ctx, m[1], m[2], { isForMe: true })),
  people(`${THEY}(?:bought|got|fetched|ordered|covered|treated|sponsored|paid\\s+for)\\s+(?:me|us)\\s+(?:(?:to|for|with)\\s+)?(.*\\d.*)`, (ctx, m) => boughtFor(ctx, m[1], m[2], { isForMe: true })),
  people(`${THEY}(?:bought|got|fetched|ordered|covered|sponsored|paid(?:\\s+for)?)\\s+((?:my|our)\\s+.*\\d.*)`, (ctx, m) => (thingBefore(m[2]) ? boughtFor(ctx, m[1], m[2], { isForMe: true }) : false)),
  people(`${THEY}(?:bought|fetched|ordered|covered|sponsored)\\s+(.*\\d.*)`, (ctx, m) => boughtFor(ctx, m[1], m[2])),
  people(`${THEY}got\\s+(.*\\d.*)`, async (ctx, m) => (await isKnown(ctx.user, m[1]) ? boughtFor(ctx, m[1], m[2]) : false)),
  people(`${THEY}paid\\s+for\\s+(.*\\d.*)`, (ctx, m) => paidForMe(ctx, m[1], m[2])),
  people(`(.*\\d[^\\s,]*)[\\s,]+(?:(?:was|is)\\s+)?(?:paid|bought|covered|sponsored)\\s+(?:for\\s+)?by\\s+${PERSON}`, (ctx, m) => boughtFor(ctx, m[2], m[1])),
  people(`(.*\\d[^\\s,]*)[\\s,]+(?:but\\s+)?${THEY}(?:paid(?:\\s+(?:it|that|for\\s+(?:it|that|this|me|us)))?|bought(?:\\s+(?:it|that))?|covered(?:\\s+(?:it|that|me|us))?|treated(?:\\s+(?:me|us))?)`, (ctx, m) => boughtFor(ctx, m[2], m[1])),

  // Paid back.
  people(`${I}(?:(?:paid|gave|sent)\\s+(?:back\\s+${SUM}|${SUM}\\s+back)|repaid\\s+${SUM})((?:\\s+(?:cash|eft|card|now|already|today|yesterday|this\\s+morning|(?:last|on)\\s+\\S+day))*)`, (ctx, m) => paidSomeoneBack(ctx, `${m[1] || m[2] || m[3]}${m[4]}`)),
  people(`(?:(?:(?:ek|ons)\\s+)?het\\s+)?${SUM}\\s+terug\\s*betaal`, (ctx, m) => paidSomeoneBack(ctx, m[1])),
  people(`${I}${PAID}\\s+(?:back\\s+)?(?:the\\s+)?${SUM}(?:\\s+back)?\\s+(?:to|vir|aan)\\s+${PERSON}${TAIL}`, (ctx, m) => iPaid(ctx, m[2], `${m[1]} ${m[3] || ''}`)),
  // "Wifi 250 to Ayesha paid". Without "paid" only when that is what is open with them: "uber 90 to Sam" was a ride.
  people(`(\\p{L}[^\\d]{1,40}?)\\s+${SUM}\\s+(paid\\s+|sent\\s+)?(?:to|vir|aan)\\s+${PERSON}(\\s+(?:is\\s+|was\\s+)?(?:paid|sent|done|betaal))?`, (ctx, m) => paidThemFor(ctx, m[4], m[2], m[1], m[3] || m[5])),
  people(`${SUM}\\s+(\\p{L}[^\\d]{1,40}?)\\s+(paid\\s+|sent\\s+)?(?:to|vir|aan)\\s+${PERSON}(\\s+(?:is\\s+|was\\s+)?(?:paid|sent|done|betaal))?`, (ctx, m) => paidThemFor(ctx, m[4], m[1], m[2], m[3] || m[5])),
  people(`(?:(?:i|we)\\s+)?(?:(?:did|made|sent|done)\\s+)?(?:an?\\s+)?(?:eft|e-?wallet|payment|transfer|payshap|cash\\s?send|instant\\s+payment)\\s+(?:of\\s+${SUM}\\s+)?to\\s+${PERSON}${TAIL}`, (ctx, m) => (/\d/.test(`${m[1]}${m[3]}`) ? iPaid(ctx, m[2], `${m[1] || ''} ${m[3] || ''}`) : false)),
  people(`${THEY}(?:${PAID}|refunded|reimbursed)${TAIL}`, (ctx, m) => theyPaid(ctx, m[1], m[2])),
  people(`${THEY}paid\\s+${SUM}\\s+for\\s+(.+)`, (ctx, m) => paidForMe(ctx, m[1], `${m[2]} for ${m[3]}`)),
  people(`${THEY}(?:(?:repaid|reimbursed)(?:\\s+me)?|paid(?:\\s+me)?\\s+back|paid(?=.*\\sback$))\\s+(.*\\d.*?)(?:\\s+back)?`, (ctx, m) => paidBack(ctx, m[1], m[2])),
  people(`${PERSON}\\s+${SUM}\\s+(?:back|terug)`, (ctx, m) => theyPaid(ctx, m[1], `me ${m[2]}`)),
  people(`${PERSON}\\s+het\\s+(?:vir\\s+)?(?:(?:my|ons)\\s+)?(?:(.*\\d.*?|alles|die\\s+helfte|helfte)\\s+)?(?:terug\\s*)?betaal`, (ctx, m) => theyPaid(ctx, m[1], `me ${m[2] || ''}`.trim())),
  people(`(?:ek|ons)\\s+het\\s+(?:vir\\s+)?${PERSON}\\s+(?:(.*\\d.*?|alles)\\s+)?(?:terug\\s*)?betaal`, (ctx, m) => iPaid(ctx, m[1], m[2])),
  people(`${I}got\\s+paid\\s+(?:back\\s+)?(.*\\d.*?)\\s+(?:back\\s+)?by\\s+${PERSON}${TAIL}`, (ctx, m) => gotFrom(ctx, m[2], `${m[1]} ${m[3] || ''}`)),
  people(`${I}(?:got|received|gekry)\\s+(.*?\\S)\\s+(?:back\\s+)?(?:from|van)\\s+${PERSON}${TAIL}`, (ctx, m) => gotFrom(ctx, m[2], `${m[1]} ${m[3] || ''}`)),
  people(`${SUM}\\s+(?:back\\s+)?from\\s+${PERSON}${TAIL}`, (ctx, m) => settle(ctx, m[2], `${m[1]} ${m[3] || ''}`, 1)),
  people(`${SUM}\\s+(?:back\\s+)?to\\s+${PERSON}${TAIL}`, (ctx, m) => settle(ctx, m[2], `${m[1]} ${m[3] || ''}`, -1)),
  people(`${I}${PAID}(?:\\s+back)?\\s+${PERSON}${TAIL}`, (ctx, m) => iPaid(ctx, m[1], m[2])),
  people(`${THEY}(?:paid|bought|got|covered|treated|sponsored)\\s+(.+)`, (ctx, m) => paidSomething(ctx, m[1], m[2])),
];
