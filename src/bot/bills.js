// Chat about bills: what is due, marking them paid, and reminders of what must
// be paid once.

import { nanoid } from 'nanoid';
import { categoryEmoji } from '../config/categories.js';
import { merchantKey, normalizeMerchant } from '../config/merchants.js';
import { formatMoney, round2 } from '../utils/money.js';
import { MONTHS, addDays, addMonths, diffDays, extractDate, formatDay, nearestMonthDay, nth, relativeDay, toYmd, weekStart, wordNumber } from '../utils/dates.js';
import { cut, listOf } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import { accountKind } from '../services/accounts.js';
import {
  dueBetween, findRecurring, isBillFor, isOnce, listRecurring, monthlyCost, paymentsSince, rhythm, shiftDue, skipRecurring, toPay, updateRecurring,
} from '../services/recurring.js';
import { MOST_IN_BUTTON, billLine, cardsToPay, reminded } from '../services/reminders.js';
import { PAY_OFF_COMMANDS, paysCard } from './accounts.js';
import { EACH_MONTH, PAID_IT, onADay, paidOn } from './answers.js';
import { billName, dueNote, findNamed, justNow, knownBill, knownNote, saveBill, saveEntries } from './entries.js';
import { cardLines, clean, money, plural } from './messages.js';
import { PERSON, PRONOUN, canBeName, whoItIs } from './names.js';
import { ON_PAYDAY, PAYDAY, PAY_THEN } from './payday.js';
import { paysBack, whatIOwe } from './people.js';
import { extractAmount, extractFrequency, extractPayment, looksLikeQuestion, parseQuickAdd, readBillDay, takeSource } from './quickAdd.js';
import { askToDelete } from './undo.js';

const EXAMPLE = '*remind me to pay the plumber 850 on friday*';

export async function showBills(ctx) {
  const { today } = ctx;
  const bills = await listRecurring(ctx.user);
  const cards = (await cardsToPay(ctx.user, bills, today)).map(c => `💳 *${c.name}*: ${cardLines({ statement: c.statement }, ctx).join('. ')}`);
  if (!bills.length && cards.length) return ctx.reply(cards.join('\n'), [{ id: 'cmd:balance', title: '🏦 All accounts' }]);
  if (!bills.length) return ctx.invite(`🔁 No bills yet. Add one like this: *bill netflix 199 monthly on the 5th*, and I remind you the day before. Something to pay once: ${EXAMPLE}.${ctx.user.householdId ? '\n_Everyone in a household keeps their own bills, so those of the others are not here._' : ''}`, 'bill');
  const line = b => [
    `${categoryEmoji(b.category, ctx.custom)} *${b.merchant}*: ${formatMoney(b.amount, b.currency)} ${rhythm(b)}${b.isBusiness ? ' 💼' : ''}`,
    `${toYmd(b.nextDue) < today ? 'was due' : 'due'} ${relativeDay(b.nextDue, today, { inline: true })}`,
    b.paidSoFar > 0 && `${formatMoney(toPay(b), b.currency)} still to pay`,
    b.remaining && !isOnce(b) && `${plural(b.remaining, 'payment')} left`,
  ].filter(Boolean).join(', ');
  const name = bills[0].merchant.toLowerCase();
  const out = bills.filter(b => b.type === 'expense');
  const income = bills.filter(b => b.type === 'income');
  const month = out.reduce((n, b) => n + monthlyCost(b), 0);
  const week = dueBetween(out, today, addDays(today, 7));
  return ctx.reply([
    month > 0 ? `🔁 *Bills: ${money(ctx, month, 0)} a month*` : '🔁 *Bills*',
    out.map(line).join('\n'),
    cards.length && cards.join('\n'),
    income.length && `💰 *Money coming in*\n${income.map(line).join('\n')}`,
    week.length && `Due in the next 7 days: *${money(ctx, week.reduce((n, d) => n + d.homeAmount, 0), 0)}*`,
    `_Send *paid ${name}*, *skip ${name}* or *stop ${name}*._`,
  ].filter(Boolean).join('\n\n'));
}

/** Paying somebody back, or paying off a credit card, is no new spending. */
const isPaidOff = async (ctx, bill, payment, options) => (await paysBack(ctx, bill, payment, options)) || paysCard(ctx, bill, payment);

/**
 * Log a payment for each of these bills. Also used by the buttons.
 * @param {Object} [payment.source] - where the money came from, as takeSource() read it
 */
export async function payBills(ctx, bills, payment = {}) {
  const { amount, currency, date = ctx.today, isPart, isAnother, source: { rest, from, paymentMethod, ...source } = {} } = payment;
  if (bills.length === 1 && await isPaidOff(ctx, bills[0], payment)) return;
  const [texts, list, bought] = [[], [], []];
  const quietly = { ...ctx, reply: async text => { texts.push(text); }, done: async (kind, data) => { list.push({ kind, ...data }); } };
  for (const bill of bills) if (bills.length === 1 || !(await isPaidOff(quietly, bill, payment, { mayAsk: false }))) bought.push(bill);

  // What was paid back and what was spent are one answer, and one thing to undo.
  const key = nanoid(8);
  const undo = { id: `several:${key}`, title: '↩️ Undo all' };
  const together = !list.length ? ctx : {
    ...ctx, done: (kind, data) => ctx.done('several', { key, list: [...list, { kind, ...data }] }),
    reply: (text, buttons) => ctx.reply(text, buttons?.map(b => (b.id.startsWith('undo:') ? undo : b))),
  };
  if (!bought.length) {
    await ctx.done('several', { key, list });
    await ctx.reply(texts.join('\n\n'), [undo]);
    return;
  }
  await saveEntries(together, bought.map(bill => ({
    type: bill.type, amount: amount ?? toPay(bill), currency: currency || bill.currency, merchant: bill.merchant,
    category: bill.category, categoryIsExplicit: true, paymentMethod: paymentMethod || bill.paymentMethod, note: from, date, bill, isPart, isAnother, ...source,
  })), { note: texts.join('\n\n') || undefined });
}

// ── Questions ────────────────────────────────────────────────────────────────

/** "On the 1st", "this week", "tomorrow" → the days that are meant, `end` not included. Null when it is no time ahead. */
function daysAhead(text, today) {
  const said = clean(text).replace(/^(?:on|in|by|for|during)\s+/i, '');
  const monthStart = `${today.slice(0, 7)}-01`;
  if (!said || /^(?:soon|next|the next (?:week|7 days|seven days))$/i.test(said)) return { start: today, end: addDays(today, 8), label: 'in the next 7 days' };
  if (/^this week$/i.test(said)) return { start: today, end: addDays(weekStart(today), 7), label: 'for the rest of this week' };
  if (/^next week$/i.test(said)) return { start: addDays(weekStart(today), 7), end: addDays(weekStart(today), 14), label: 'next week' };
  if (/^(?:this month|the rest of (?:this|the) month|before month[- ]?end)$/i.test(said)) return { start: today, end: addMonths(monthStart, 1), label: 'for the rest of this month' };
  if (/^next month$/i.test(said)) return { start: addMonths(monthStart, 1), end: addMonths(monthStart, 2), label: 'next month' };
  const day = readBillDay(said);
  const read = day ? null : extractDate(said, today, { future: true });
  const start = day ? nearestMonthDay(day, today, true) : read.date >= today && !read.rest ? read.date : null;
  return start ? { start, end: addDays(start, 1), label: `on ${formatDay(start, { today, weekday: true })}` } : null;
}

/** "What comes off on the 1st?", "what is coming off this week?": the bills due then. */
async function comingOff(ctx, when) {
  const days = daysAhead(when || '', ctx.today);
  if (!days) return false;
  const bills = (await listRecurring(ctx.user)).filter(b => b.type === 'expense');
  if (!bills.length) return showBills(ctx);
  // What is overdue belongs to today, and not to a day further on.
  const due = dueBetween(bills, ctx.today, days.end).filter(d => d.date >= days.start || days.start === ctx.today);
  if (!due.length) return ctx.reply(`👍 Nothing comes off ${days.label}. Send *bills* to see all ${bills.length}.`);
  const line = d => `• ${formatDay(d.date, { today: ctx.today })}: *${d.bill.merchant}* ${formatMoney(d.amount, d.bill.currency)}${d.overdue ? ' (was due)' : ''}${d.bill.paymentMethod === 'Debit order' ? ', debit order' : ''}`;
  return ctx.reply(`📅 *${money(ctx, due.reduce((n, d) => n + d.homeAmount, 0))} comes off ${days.label}*\n\n${due.slice(0, 15).map(line).join('\n')}${due.length > 15 ? `\n… and ${due.length - 15} more` : ''}`, [{ id: 'cmd:bills', title: '🔁 All bills' }]);
}

const KINDS = [
  [/debit|debiet/i, 'debit orders', b => b.paymentMethod === 'Debit order'],
  [/sub/i, 'subscriptions', b => b.category === 'subscriptions'],
];

/** "How much are my debit orders?": what they come to in a month. */
async function costPerMonth(ctx, word) {
  const bills = (await listRecurring(ctx.user)).filter(b => b.type === 'expense' && monthlyCost(b) > 0);
  const [, name, isOne] = KINDS.find(([said]) => said.test(word)) || [];
  const chosen = isOne ? bills.filter(isOne) : bills;
  // Subscriptions that are not on the list as bills may still be found in what was spent.
  if (name === 'subscriptions' && !chosen.length) return false;
  if (!bills.length) return showBills(ctx);
  // Which bills leave by debit order is often not said, so then all of them are shown.
  const shown = chosen.length ? chosen : bills;
  const title = chosen.length && name ? `Your ${name}` : 'Your bills';
  const line = b => `• *${b.merchant}*: ${formatMoney(b.amount, b.currency)} ${rhythm(b)}`;
  return ctx.reply([
    `🔁 *${title}: ${money(ctx, shown.reduce((n, b) => n + monthlyCost(b), 0))} a month*`,
    shown.slice(0, 20).map(line).join('\n') + (shown.length > 20 ? `\n… and ${shown.length - 20} more` : ''),
    !chosen.length && name && `_I can't tell which of these are ${name}, so this is all of them._`,
  ].filter(Boolean).join('\n\n'));
}

const SHARES = { half: 2, third: 3, quarter: 4 };
const SHARE = /^(?:an?\s+|the\s+)?(half|third|quarter)\s+/i; // "half the rent", "a third of the rent"
const WHAT_IS_LEFT = /^(?:the\s+)?(?:rest|remainder|balance|remaining(?:\s+(?:amount|part|balance))?|outstanding(?:\s+(?:amount|balance))?|other\s+half|last\s+(?:part|bit))(?:\s+|$)/i;
const LINK = '(?:(?:the|my|our|for|of|on|off|to|towards?|against|part|some|a|as|full|whole|entire|deposit|more|extra|another|again)\\s+)+';
const TAIL = '(?:\\s+(?:bill|debit order|subscription|(?:part\\s+)?payment|deposit|for|of|on|off|to|towards?|in\\s+full))+';
const SAYS_PART = /\b(?:of|towards?|part|some|more|extra|another|again)\s/i;
const SAYS_ALL = /^off\s|\b(?:full|whole|entire)\s|\sin\s+full$/i;
// When and how it went, which is not a part of the name: "paid november rent", "paid rent late", "rent for december".
const MONTH = `(?:this\\s+month|${MONTHS.map(m => `${m.slice(0, 3)}(?:${m.slice(3)})?`).join('|')})(?:'?s)?`;
const ASIDES = new RegExp(`^(?:(?:just|already|finally|now|${MONTH})(?:\\s+|$))+|(?:(?:^|\\s+)(?:late|already|now|finally|at\\s+last|on\\s+time|early|(?:for|of)\\s+${MONTH}))+$`, 'gi');
const THAT_ONE = /^(?:it|that|this|that\s+one|this\s+one|it\s+all|all\s+of\s+it)?$/i;
const ALL_OF_THEM = /^(?:both|them|those|(?:them|those)\s+(?:all|both)|(?:all|both)\s+of\s+(?:them|those))$/i;
const SEVERAL = /\s*(?:,|&|\+|\band\b)\s*/i;
// A payment this close to the bill is for that bill, also without its name.
const ABOUT_AS_MUCH = 0.35;

/** The bill with this name. "Gym" may be "Gym membership", but "gym shoes" is not "Gym". */
export async function billCalled(user, name, amount) {
  const bill = name && await findRecurring(user, name).catch(err => {
    // Several with that name: the amount may tell which.
    const fitting = err.bills?.filter(b => [b.amount, toPay(b)].includes(amount));
    if (fitting?.length === 1) return fitting[0];
    throw err;
  });
  return bill && `${merchantKey(bill.merchant)} `.startsWith(`${merchantKey(name)} `) ? bill : null;
}

/** "Rent and gym": each of them a bill, or null. "Rates and taxes" may be one. */
async function billsCalled(user, name, amount) {
  const one = await billCalled(user, name, amount).catch(err => { if (SEVERAL.test(name)) return null; throw err; });
  const names = one ? [] : name.split(SEVERAL).map(part => part.replace(/^(?:the|my|our)\s+/i, '')).filter(Boolean);
  if (names.length < 2 || names.length > 10) return one ? [one] : null;
  const bills = [];
  for (const part of names) bills.push(await billCalled(user, part));
  return bills.every(Boolean) && new Set(bills.map(b => b.id)).size === bills.length ? bills : null;
}

// Said again within days, and without an amount, it is likely the same payment. Instalments and weekly bills can follow each other closely.
const SAME_PAYMENT_DAYS = 3;
const isLogged = (bill, day) => bill.lastPaidAt && !(bill.paidSoFar > 0) && (toYmd(bill.lastPaidAt) === day
  || (bill.remaining === null && bill.frequency !== 'weekly' && toYmd(bill.nextDue) > day && Math.abs(diffDays(day, toYmd(bill.lastPaidAt))) <= SAME_PAYMENT_DAYS));

// "Paid cash", "paid by card", "paid from savings": how, and not what.
const SAYS_HOW = /^(?:with|by|from|via|using|out\s+of|in\s+cash|cash|kontant|eft)\b/i;

async function paid(ctx, text) {
  if (looksLikeQuestion(text)) return false;
  const { date, rest } = extractDate(text, ctx.today);
  // "Paid my FNB credit card": that is what they paid, and not how.
  const whole = normalizeMerchant(rest).replace(/^(?:my|the|our) /, '');
  const card = ctx.accounts.find(a => accountKind(a.kind).owed && normalizeMerchant(a.name) === whole);
  // "Paid sars 12000 from savings": where it came from is not part of the name.
  const from = takeSource(` ${rest}`, ctx.accounts.filter(a => a !== card));
  // "Paid rent with my card": how it was paid is not part of the name either.
  const left = from.rest.trim();
  const alone = SAYS_HOW.test(rest) && (left ? extractPayment(`x ${left}`) : { method: null, rest: 'x' });
  const isOnlyHow = alone && alone.rest === 'x';
  if (isOnlyHow) {
    // About what they logged last, unless a reminder came after it.
    const [entry, { due, sentAt }] = await Promise.all([justNow(ctx), reminded(ctx.user, ctx.today)]);
    if (entry && !(due.length && sentAt > entry.createdAt)) return false;
  }
  const how = isOnlyHow ? { ...alone, rest: '' } : extractPayment(left);
  const source = { ...from, ...(how.method && { paymentMethod: how.method }) };
  const said = extractAmount(how.rest);
  const words = clean(said ? said.rest : how.rest).replace(ASIDES, '');
  // "Half the rent", "the rest of the plumber": the bill tells how much that is.
  const share = SHARES[words.match(SHARE)?.[1].toLowerCase()];
  const isRest = !share && WHAT_IS_LEFT.test(words);
  const about = words.replace(share ? SHARE : isRest ? WHAT_IS_LEFT : /^$/, '');
  const link = about.match(new RegExp(`^${LINK}`, 'i'))?.[0] || '';
  const called = about.slice(link.length).replace(new RegExp(`${TAIL}$`, 'i'), '');
  // "Half of the credit card": there the card is what they paid, and not how.
  const name = how.method === 'Credit card' && /^(?:the|my|our)$/i.test(called) ? how.method : called;
  const isAll = !share && !isRest && SAYS_ALL.test(words);
  const payment = { currency: said?.currency, date: date || ctx.today, source };
  if (THAT_ONE.test(name) || ALL_OF_THEM.test(name)) {
    if (share) return false; // half of what?
    if (!isRest) return (await paidReminded(ctx, { ...payment, amount: said?.amount, isAll: ALL_OF_THEM.test(name), isBoth: /\bboth\b/i.test(name) })) ?? (said ? false : whichBill(ctx));
    const [begun, ...others] = (await listRecurring(ctx.user)).filter(b => b.paidSoFar > 0);
    return begun && !others.length ? payBills(ctx, [begun], { ...payment, amount: said?.amount, isAnother: true }) : false;
  }
  const ofCard = card && (await listRecurring(ctx.user)).find(b => isBillFor(b, card));
  const bills = ofCard ? [ofCard] : await billsCalled(ctx.user, name, said?.amount);
  if (!bills) {
    if (said || !(share || isRest) || !name || name.split(' ').length > 3) return false;
    return ctx.reply(`How much did you pay? I don't have a bill called *${cut(name, 40)}* to work it out from. Send it like *${cut(name, 40)} 4500*.`);
  }
  if (bills.length > 1) {
    if (said || share) return false; // one amount for several bills says too little
    const open = bills.filter(b => !isLogged(b, payment.date));
    return open.length ? payBills(ctx, open, payment) : ctx.reply('👍 Those are logged as paid already.');
  }
  const [bill] = bills;
  // "Paid off the fridge": all that is left of it, and not one instalment.
  const isPlan = bill.planLeft > 0 && bill.remaining > 0;
  const amount = said?.amount ?? (share ? round2(bill.amount / share) : isAll && isPlan ? bill.planLeft : undefined); // none: all that is left for this time
  if (!said && !(isAll && isPlan) && isLogged(bill, payment.date)) {
    return ctx.reply(`👍 You already logged ${bill.merchant} for ${relativeDay(bill.lastPaidAt, ctx.today, { inline: true })}. Send *paid ${bill.merchant.toLowerCase()} ${bill.amount}* to log it again.`);
  }
  const isPart = isAll ? false : Boolean(share) || SAYS_PART.test(link) || undefined;
  return payBills(ctx, [bill], { ...payment, amount, isPart, isAnother: isRest || /\b(?:another|more|extra|again)\b/i.test(link) });
}

// ── After a reminder ─────────────────────────────────────────────────────────

/**
 * "Paid", "done", "paid it yesterday": about the reminder that went out last.
 * @param {{ isLoose?: boolean, isAll?: boolean, isBoth?: boolean }} said - isLoose: words that can be about anything, such as "done";
 *   isAll: "paid those"; isBoth: "paid both", which is only for two
 * @returns {Promise<true|null>} null when no reminder is waiting for an answer
 */
async function paidReminded(ctx, { amount, isLoose = false, isAll = false, isBoth = false, ...payment } = {}) {
  const { due, paid: logged } = await reminded(ctx.user, ctx.today);
  if (due.length === 1) {
    const [{ bill }] = due;
    // "Paid 500" may be something else, unless it is about what the bill costs.
    if (amount && Math.abs(amount - toPay(bill)) > toPay(bill) * ABOUT_AS_MUCH) return null;
    await payBills(ctx, [bill], { ...payment, amount });
    return true;
  }
  if (amount || !(due.length || (logged.length && !isLoose))) return null;
  if (!due.length) {
    await ctx.reply(`👍 ${logged.map(b => b.merchant).join(' and ')} ${logged.length > 1 ? 'are' : 'is'} logged as paid already.`, [{ id: 'cmd:bills', title: 'Show bills' }]);
    return true;
  }
  if (isAll && (!isBoth || due.length === 2)) {
    await payBills(ctx, due.map(d => d.bill), payment);
    return true;
  }
  await askWhichPaid(ctx, due);
  return true;
}

/** The name of a bill, typed instead of tapped. */
const byName = bills => bills.slice(0, 20).map(({ merchant }) => ({ id: `say:paid ${merchant.toLowerCase()}`, title: merchant, also: `(?:the |my )?${merchant.toLowerCase().replace(/[^\p{L}\d\s]/gu, '.')}(?: bill)?` }));

/** Several are due: which of them? */
function askWhichPaid(ctx, due) {
  const titles = due.map(d => cut(`✅ ${d.bill.merchant}`, 20));
  const all = { id: `bills:paid:${due.map(d => d.bill.id.slice(-8)).join(',')}`, title: due.length === 2 ? '✅ Both' : `✅ All ${due.length}`, also: `(?:${due.length === 2 ? 'both|' : ''}all)(?: of (?:them|it))?|everything` };
  const each = due.length === 2 && new Set(titles).size === 2 ? due.map((d, i) => ({ id: `bill:paid:${d.bill.id}`, title: titles[i] })) : [{ id: 'cmd:bills', title: 'Show bills' }];
  const total = formatMoney(round2(due.reduce((n, d) => n + d.amount, 0)), due[0].bill.currency);
  const sameMoney = due.every(d => d.bill.currency === due[0].bill.currency);
  return ctx.ask(`Which did you pay?\n${due.map(d => billLine(d, ctx.today)).join('\n')}${sameMoney ? `\nTogether: ${total}` : ''}\n\n_Or send it like *paid ${due[0].bill.merchant.toLowerCase()}*._`, [...each, all], { typed: byName(due.map(d => d.bill)) });
}

/** "Paid", and no reminder that it can be about. False for someone without bills. */
async function whichBill(ctx) {
  const bills = (await listRecurring(ctx.user)).filter(b => b.type === 'expense');
  if (!bills.length) return false;
  // The only one that is late or due now is likely the one, so that is one tap.
  const due = dueNow(ctx, bills);
  if (due.length > 1 && due.length <= MOST_IN_BUTTON) return askWhichPaid(ctx, due);
  const typed = byName(bills);
  if (due.length === 1) return ctx.ask(`Do you mean this one?\n${billLine(due[0], ctx.today)}`, [{ id: `bill:paid:${due[0].bill.id}`, title: '✅ Paid', isYes: true }, { id: 'cmd:bills', title: 'Show bills' }], { typed });
  return ctx.ask(`Which bill did you pay? Send its name, like *${bills[0].merchant.toLowerCase()}*.`, [{ id: 'cmd:bills', title: 'Show bills' }], { typed });
}

/** What they have to pay about now, or had to already. Each bill once. */
const dueNow = (ctx, bills) => dueBetween(bills.filter(b => b.type === 'expense'), ctx.today, addDays(ctx.today, 2))
  .filter((d, i, list) => list.findIndex(o => o.bill.id === d.bill.id) === i);

/** "Not yet", about a bill: nothing changes, and they hear how to say it later. */
async function notYet(ctx, isPayment) {
  const { due: told } = await reminded(ctx.user, ctx.today);
  const due = told.length ? told : dueNow(ctx, await listRecurring(ctx.user));
  if (!due.length && ctx.last?.kind === 'asked') return ctx.reply('👍 OK, I left it as it is.');
  if (!due.length) return isPayment ? wasNotPaid(ctx, '') : false;
  const names = due.map(d => d.bill.merchant);
  return ctx.reply(`👍 OK, ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} stay` : `${names[0]} stays`} on your list. Send *paid ${names[0].toLowerCase()}* when it is done.`);
}

const HEARD_OF_IT = 10; // days in which they notice that a debit order did not go off

/**
 * "Rent is not paid yet", "the gym debit order bounced": what was logged for it can go again. Otherwise it is still on the list.
 * @param {string} said - which one. Without a name: the payment that was logged last
 * @param {{ byBank?: boolean }} [how] - byBank: the bank did not pay it, which can happen to any expense
 */
async function wasNotPaid(ctx, said, { byBank = false } = {}) {
  const name = clean(said).replace(/^(?:the|my|our)\s+/i, '').replace(/(?:^|\s+)(?:it|that|this|(?:debit\s*order|debietorder|bill|payment)s?)$/i, '');
  const bill = name && await billCalled(ctx.user, name).catch(() => null);
  if (name && !bill && !byBank) return false;
  const since = addDays(ctx.today, -HEARD_OF_IT);
  const logged = name && !bill ? [(await findNamed(ctx, { name, date: null, amount: null }, { days: HEARD_OF_IT }))?.entry].filter(Boolean) : await paymentsSince(ctx.user, since, bill?.id);
  if (!name && logged.length > 1 && toYmd(logged[0].date) === toYmd(logged[1].date)) {
    const [one, two] = logged;
    return ctx.reply(`Which one was not paid? Send its name, like *${one.merchant.toLowerCase()} bounced* or *${two.merchant.toLowerCase()} bounced*.`);
  }
  if (logged.length) return askToDelete(ctx, logged[0], 'Remove', logged[0].recurringId ? '\n\n_Then it is still to be paid._' : '');
  return bill ? billStatus(ctx, bill.merchant) : false;
}

// ── Money coming in ──────────────────────────────────────────────────────────

const salariesOf = async user => (await listRecurring(user)).filter(b => b.type === 'income' && b.category === 'salary');

/** "Payday is the 25th": the day of the salary on the list, or a new one. */
async function payday(ctx, said) {
  const day = readBillDay(said);
  if (!day) return false;
  const [salary, ...others] = await salariesOf(ctx.user);
  if (others.length) return ctx.reply(`Which one? Send for example *move ${salary.merchant.toLowerCase()} to the ${nth(day)}*.`, [{ id: 'cmd:bills', title: 'Show bills' }]);
  if (salary) return moveBill(ctx, salary, said);
  const words = `monthly on the ${nth(day)}`;
  if (ctx.user.monthlyIncome) return newBill(ctx, `salary ${ctx.user.monthlyIncome} ${words}`);
  await setSession(ctx.user.phone, 'bill', { text: `salary ${words}`, once: false, asks: 'amount', name: 'Salary' });
  await ctx.reply('💰 How much do you get then? Just the amount is fine, like *24500*, and I expect it every month.');
  return true;
}

// "Getting paid on friday", "my salary comes early this month, on the 23rd", "salary 24500 comes on friday"
const WAGE = '(?:salary|pay|wages?)';
const PAID_ON = new RegExp(`^(?:(?:(?:i|we)(?:\\s*['’](?:m|re|ll)|\\s+(?:am|are|will|only))*\\s+)?(?:get|getting|be\\s+getting|receive|receiving)\\s+(?:paid|(?:my|our|the)\\s+${WAGE}(?:\\s+(?<got>\\S*\\d\\S*))?)`
  + `|(?:(?:my|our|the)\\s+)?(?:${WAGE}|pay\\s?day)(?:\\s+(?:of\\s+)?(?<sum>\\S*\\d\\S*))?\\s+(?:is|comes?|(?:is\\s+)?coming|lands?|arrives?|will\\s+(?:be|come|land)))`
  + '(?:[\\s,]+(?:in|early|late|only|again|this|next(?=\\s+month\\b)|month|time|be|paid|to|me))*[\\s,]+(?:on\\s+)?(?<when>\\p{L}.*|\\d.*)$', 'iu');

/** The next salary comes on another day than usual, or it is one that I don't know yet. */
async function salaryOn(ctx, { got, sum = got, when }) {
  if (!isWhen(when, ctx.today) || extractDate(when, ctx.today, { future: true }).date <= ctx.today) return false;
  if (sum) return newBill(ctx, `salary ${sum} ${when}`, { once: true });
  const [salary, ...others] = await salariesOf(ctx.user);
  if (others.length) return ctx.reply(`Which one? Send for example *move ${salary.merchant.toLowerCase()} to ${when}*.`, [{ id: 'cmd:bills', title: 'Show bills' }]);
  if (salary) return moveBill(ctx, salary, when);
  await setSession(ctx.user.phone, 'bill', { text: `salary ${when}`, once: true, asks: 'amount', name: 'Salary' });
  await ctx.reply('💰 How much do you get then? Just the amount is fine, like *24500*, and I expect it.');
  return true;
}

/** What they earn now, for the one salary on their list. @returns {Promise<{ bill: Object, before: Object }|null>} null when there is nothing to change */
export async function salaryIsNow(user, amount) {
  const salaries = await salariesOf(user);
  const [before] = salaries;
  if (salaries.length !== 1 || before.frequency !== 'monthly' || before.interval > 1 || before.currency !== user.currency || before.amount === amount) return null;
  return { bill: await updateRecurring(user, before.id, { amount }), before };
}

const PAY_WORD = '(?:salary|pay|wages?|pay\\s?che(?:ck|que)|salaris|loon)';
const GOT_PAID = new RegExp(`^(?:i\\s+)?(?:(?:just\\s+)?(?:got|received)\\s+(?:my\\s+)?${PAY_WORD}|(?:just\\s+)?got\\s+paid|(?:my\\s+)?${PAY_WORD}\\s+(?:is\\s+in|(?:just\\s+)?came\\s+(?:in|through)|(?:has\\s+)?(?:arrived|landed)))(?:\\s+(.+))?$`, 'i');

/** "Got my salary", "salary is in", "i got paid 24500 today": the salary on the list came in, or else a salary is saved. */
async function gotPaid(ctx, text) {
  const { date, rest } = extractDate(text, ctx.today);
  const said = extractAmount(rest);
  if (clean(said ? said.rest : rest).replace(ASIDES, '')) return false; // "got paid 200 by sam" is something else
  const income = (await listRecurring(ctx.user)).filter(b => b.type === 'income');
  const salaries = income.filter(b => b.category === 'salary');
  const expected = salaries.length ? salaries : income;
  const day = date || ctx.today;
  if (expected.length > 1) {
    const titles = new Set(expected.map(b => cut(b.merchant, 20)));
    if (expected.length > 3 || titles.size < expected.length) return ctx.reply(`Which one came in? Send it like *paid ${expected[0].merchant.toLowerCase()}*.`, [{ id: 'cmd:bills', title: 'Show bills' }]);
    return ctx.ask('Which one came in?', expected.map(b => ({ id: `bill:paid:${b.id}`, title: cut(b.merchant, 20) })));
  }
  const [bill] = expected;
  if (bill) {
    // Twice the same pay within days is far more often said twice than paid twice.
    if (isLogged(bill, day) && (!said || said.amount === bill.amount)) {
      return ctx.reply(`👍 You already logged ${bill.merchant} for ${relativeDay(bill.lastPaidAt, ctx.today, { inline: true })}.${said ? ` Is this another one? Then send *${bill.merchant.toLowerCase()} ${said.amount}*.` : ''}`);
    }
    return payBills(ctx, [bill], { amount: said?.amount, currency: said?.currency, date: day });
  }
  if (said) return saveEntries(ctx, [{ type: 'income', amount: said.amount, currency: said.currency, merchant: /wage/i.test(ctx.said) ? 'Wages' : 'Salary', category: 'salary', date: day }]);
  await setSession(ctx.user.phone, 'how-much', { what: 'salary', asked: true });
  return ctx.reply('💰 How much came in? Just the amount is fine, like *24500*.\n_Send *salary 24500 monthly on the 25th* and I expect it every month._');
}

const LONG_AGO = 10; // days: what came in longer ago than that would have been told before

/** "Salary 24500 on the 25th", said on the 11th: the one that comes every month, or the last one? */
async function payThen(ctx, { name, sum, day }) {
  const { today, user } = ctx;
  const nthDay = readBillDay(day);
  const last = nthDay && nearestMonthDay(nthDay, today);
  if (!last || diffDays(today, last) <= LONG_AGO || (await listRecurring(user)).some(b => b.type === 'income' && merchantKey(b.merchant) === merchantKey(name))) return false;
  const what = `${clean(name).toLowerCase()} ${sum}`;
  await ctx.refuse(`💰 Does *${what}* come in every month on the ${nth(nthDay)}, or did you get it on ${formatDay(last, { today })}?`, [
    { id: `say:bill ${what} monthly on the ${nth(nthDay)}`, title: '🔁 Every month', also: EACH_MONTH },
    { id: `log:${what} on ${formatDay(last)}`, title: `✅ On ${formatDay(last, { today })}`, also: `(?:only )?(?:on |that |the )*(?:${formatDay(last, { today })}|last (?:month|one)|only that one|once)|(?:i )?(?:already )?(?:got|received) it(?: .*)?` },
  ]);
  return true;
}

// ── Several, and questions about one ─────────────────────────────────────────

/** "Paid all my bills": what that would be, to say yes to. */
async function paidAll(ctx) {
  const { today } = ctx;
  const bills = (await listRecurring(ctx.user)).filter(b => b.type === 'expense');
  if (!bills.length) return false;
  // What is due up to the end of this month, or in the week from now when that is further. Each bill once.
  const end = [addMonths(`${today.slice(0, 7)}-01`, 1), addDays(today, 8)].sort().pop();
  const due = dueBetween(bills, today, end).filter((d, i, list) => list.findIndex(o => o.bill.id === d.bill.id) === i);
  if (!due.length) return ctx.reply(`👍 Nothing is due before ${formatDay(end, { today })}. Send *bills* to see what comes next.`);
  if (due.length > MOST_IN_BUTTON) return ctx.reply(`That is ${due.length} bills, which is more than I can tick off at once. Please send them by name, like *paid ${due[0].bill.merchant.toLowerCase()}*.`);
  const sameMoney = due.every(d => d.bill.currency === due[0].bill.currency);
  const total = sameMoney ? formatMoney(round2(due.reduce((n, d) => n + d.amount, 0)), due[0].bill.currency) : money(ctx, due.reduce((n, d) => n + d.homeAmount, 0));
  return ctx.ask(`Did you pay all of these? Together: *${total}*\n${due.map(d => billLine(d, today)).join('\n')}\n\n_Not all of them? Send them by name, like *paid ${due[0].bill.merchant.toLowerCase()}*._`, [
    { id: `bills:paid:${due.map(d => d.bill.id.slice(-8)).join(',')}`, title: due.length === 1 ? '✅ Yes, paid' : `✅ Yes, all ${due.length}`, also: 'all(?: of them)?|everything|both', isYes: true }, { id: 'cmd:bills', title: 'Show bills' },
  ]);
}

/**
 * "Did i pay rent?", "when is gym due?": what the list says about one bill.
 * @param {(bill: Object) => string} [byAnother] - says who else at home paid it, in place of when they paid it themselves
 */
export async function billStatus(ctx, name, byAnother = () => '') {
  const bill = await billCalled(ctx.user, clean(name).replace(/^(?:the|my|our)\s+|\s+(?:bill|yet|already|this\s+month)$/gi, '')).catch(() => null);
  if (!bill) return false;
  const { today } = ctx;
  const price = `${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}`;
  const paid = bill.type === 'income' ? 'received' : 'paid';
  const other = byAnother(bill);
  const last = other || (bill.lastPaidAt ? `Last ${paid}: ${relativeDay(bill.lastPaidAt, today, { inline: true })}.` : `Nothing is logged as ${paid} for it yet.`);
  const isLate = toYmd(bill.nextDue) < today;
  const due = bill.type === 'income' ? 'expected' : 'due';
  const next = bill.paidSoFar > 0 ? `${formatMoney(bill.paidSoFar, bill.currency)} is paid so far, *${formatMoney(toPay(bill), bill.currency)}* is still to pay. It ${isLate ? 'was' : 'is'} due ${relativeDay(bill.nextDue, today, { inline: true })}.`
    : isLate ? `⚠️ It was ${due} ${relativeDay(bill.nextDue, today, { inline: true })}, and that one is not logged.` : `Next ${due}: ${relativeDay(bill.nextDue, today, { inline: true })}.`;
  return ctx.reply(`${categoryEmoji(bill.category, ctx.custom)} *${bill.merchant}*: ${price}\n${last}\n${next}`, other ? [
    { id: cut(`cmd:skip ${bill.merchant}`, 256), title: '⏭️ Skip this one' }, { id: `bill:paid:${bill.id}`, title: '✅ I paid it too' },
  ] : [
    { id: `bill:paid:${bill.id}`, title: bill.type === 'income' ? '✅ Received today' : '✅ Paid today' }, { id: `bill:day:${bill.id}`, title: '📅 Change day' },
  ]);
}

/** "Move gym to the 15th": another day for a bill on the list. False when it is no bill, or no day. */
async function movedBill(ctx, name, when) {
  const isDay = readBillDay(when) || !extractDate(when, ctx.today, { future: true }).rest.trim(); // "28 january", and not "650 from january"
  if ((extractAmount(when) && !isDay) || !isWhen(when, ctx.today)) return false;
  const bill = await billCalled(ctx.user, clean(name).replace(/^(?:the|my|our)\s+|\s+(?:bill|due\s+date|date|day)$/gi, '')).catch(() => null);
  return bill ? moveBill(ctx, bill, when) : false;
}

/** "gym is now 650", "change netflix to 229": a tracked bill gets a new amount. False when there is no such bill. */
export async function changeBill(ctx, name, text, { exact = false } = {}) {
  const amount = extractAmount(text);
  const called = clean(name).replace(/^(?:the|my)\s+|\s+(?:bill|subscription|debit order)$/gi, '');
  const bill = amount && !amount.rest && await findRecurring(ctx.user, called);
  if (!bill || (exact && merchantKey(bill.merchant) !== merchantKey(called))) return false;
  const updated = await updateRecurring(ctx.user, bill.id, { amount: amount.amount, ...(amount.currency && { currency: amount.currency }) });
  if (updated.amount === bill.amount && updated.currency === bill.currency) {
    await ctx.reply(`👍 *${bill.merchant}* is ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)} already.`);
    return true;
  }
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  await ctx.reply(`🔁 *${updated.merchant}* is now ${formatMoney(updated.amount, updated.currency)} ${rhythm(updated)} (was ${formatMoney(bill.amount, bill.currency)}).`);
  return true;
}

const WEEKDAY = /^(?:(?:on|to|every|each)\s+)*(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?s?$/i;

/**
 * When a bill is due that moves to another day, and which day of the month that is when it comes back then.
 * "The 28th" is the one nearest to when it is due now: what was paid already is not asked for again.
 */
function dayOf(text, today, bill) {
  const day = readBillDay(text);
  const next = day ? nearestMonthDay(day, today, true) : extractDate(text, today, { future: true }).date;
  if (!next || isOnce(bill) || !(day || (bill.frequency === 'weekly' && WEEKDAY.test(text)))) return { day, nextDue: next };
  const due = toYmd(bill.nextDue);
  // The car licence of June stays in June.
  const inItsMonth = day && nearestMonthDay(day, `${due.slice(0, 7)}-01`, true);
  if (inItsMonth >= next && (bill.frequency === 'yearly' || bill.interval > 1)) return { day, nextDue: inItsMonth };
  const around = [-1, 0, 1].map(n => (day ? nearestMonthDay(day, addMonths(`${due.slice(0, 7)}-01`, n), true) : addDays(next, 7 * (Math.round(diffDays(due, next) / 7) + n))));
  const far = ymd => (ymd < due ? diffDays(due, ymd) - 1 : diffDays(ymd, due)); // about as far: the earlier one
  return { day, nextDue: [next, ...around.filter(ymd => ymd > next)].reduce((best, ymd) => (far(ymd) < far(best) ? ymd : best)) };
}

/**
 * Another due date: "the 25th", "month end", "friday".
 * @returns {Promise<boolean>} false when the text is no day
 */
export async function moveBill(ctx, before, typed) {
  const { user, today } = ctx;
  const text = await withPayday(ctx, typed);
  const { nextDue, day } = dayOf(text, today, before);
  if (!nextDue) return false;
  const bill = await updateRecurring(user, before.id, { nextDue, ...(day && { anchorDay: day }) });
  await ctx.done('bills', { bills: [{ id: bill.id, before }] });
  await ctx.reply(`📅 *${bill.merchant}*: ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}\n${dueNote(ctx, bill)}`);
  return true;
}

// "On the 1st", "they are all due on the 25th", "it goes off every month on the 1st"
const DUE_THEN = /^(?:(?:and|but|it|they|that|those|these|all|both|each|is|are|(?:it|that)['’]?s|they['’]?re|of\s+(?:them|these|those)|comes?|goes|go|gets?|off|out|due|paid|payable|(?:every|each)\s+month|monthly)[\s,]+)+(?=\S)/i;
/**
 * The day that is typed right after a bill was saved, or after several.
 * @param {Object} note - what the last message did
 * @returns {Promise<boolean>} false when it is no day ahead, or was not about bills
 */
export async function dueThen(ctx, note, text) {
  const ids = billsIn(note);
  const when = await withPayday(ctx, text.replace(DUE_THEN, ''));
  if (!ids.length || extractAmount(when)?.rest === '' || !isWhen(when, ctx.today)) return false;
  const bills = (await listRecurring(ctx.user)).filter(b => ids.includes(b.id));
  if (!bills.length) return false; // deleted since
  const days = bills.map(bill => dayOf(when, ctx.today, bill));
  if (days.some(({ nextDue }) => !nextDue || nextDue < ctx.today)) return false;
  const moved = [];
  for (const [i, { nextDue, day }] of days.entries()) moved.push(await updateRecurring(ctx.user, bills[i].id, { nextDue, ...(day && { anchorDay: day }) }));
  await ctx.done('bills', { bills: bills.map(before => ({ id: before.id, before })) });
  const areTogether = days.every(({ nextDue }) => nextDue === days[0].nextDue);
  const line = bill => `📅 *${bill.merchant}*: ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}${areTogether ? '' : `, due ${relativeDay(bill.nextDue, ctx.today, { inline: true })}`}`;
  await ctx.reply([...moved.map(line), areTogether && dueNote(ctx, moved[0])].filter(Boolean).join('\n'));
  return true;
}

/**
 * "For work", "not for work": about the bills that were saved just now, or "adobe is for work".
 * @param {{ ids?: string[], name?: string }} which
 * @returns {Promise<boolean>} false when there is no such bill
 */
export async function markForWork(ctx, { ids, name }, isBusiness) {
  const called = name && await billCalled(ctx.user, clean(name).replace(/^(?:the|my|our)\s+|\s+(?:bill|subscription|debit order)$/gi, ''));
  const bills = (called ? [called] : ids ? (await listRecurring(ctx.user)).filter(b => ids.includes(b.id)) : []).filter(b => b.type !== 'income');
  if (!bills.length) return false;
  for (const { id } of bills) await updateRecurring(ctx.user, id, { isBusiness });
  await ctx.done('bills', { bills: bills.map(before => ({ id: before.id, before })) });
  const [names, areMore] = [listOf(bills.map(b => `*${b.merchant}*`)), bills.length > 1];
  await ctx.reply(isBusiness ? `💼 ${names} ${areMore ? 'are' : 'is'} for work now. Each payment counts as a business expense by itself.` : `👍 ${names} ${areMore ? 'are' : 'is'} not for work any more.`);
  return true;
}

/** The bills that the last message was about, also when it did several things. */
const billsIn = note => (note.kind === 'bills' ? note.bills.map(b => b.id) : note.kind === 'several' && !note.ids?.length ? note.list.filter(one => one.kind === 'bills').flatMap(one => one.bills.map(b => b.id)) : []);
/** "For work", right after a bill was saved. @returns {Promise<boolean>} false when it was not about bills */
export const workThen = (ctx, note, isBusiness) => markForWork(ctx, { ids: billsIn(note) }, isBusiness);

/** "Water bill 450 due 7 jan" is still to be paid. "Rent is due on the 3rd" moves the rent that is on the list. */
async function stillDue(ctx, name, when) {
  if (looksLikeQuestion(`${name} due ${when}`) || /\b(?:owes?|lent|borrowed)\b|^(?:the\s+)?(?:amount|total|balance|payment|what|how|when|is|are|it|they|that|those|these|all|both)\b/i.test(name)) return false;
  const amount = extractAmount(`${name} ${when}`);
  if (!amount && !isWhen(when, ctx.today)) return false;
  const bill = !amount && (await listRecurring(ctx.user)).find(b => merchantKey(b.merchant) === merchantKey(clean(name)));
  if (bill) return moveBill(ctx, bill, when);
  return newBill(ctx, `${name} ${when}`, { once: !readBillDay(when) });
}

async function skipBill(ctx, name) {
  const bill = await findRecurring(ctx.user, name).catch(err => { if (SEVERAL.test(name)) return null; throw err; });
  if (bill) return skipOne(ctx, bill);
  // "Skip rent and gym"
  const bills = SEVERAL.test(name) && await billsCalled(ctx.user, name);
  if (!bills) return false;
  const skipped = [];
  for (const one of bills) skipped.push(await skipRecurring(ctx.user, one.id));
  await ctx.done('bills', { bills: bills.map(before => ({ id: before.id, before })) });
  return ctx.reply(`⏭️ Skipped:\n${skipped.map(next => (next.active ? `• ${next.merchant}. Next one: ${formatDay(next.nextDue, { today: ctx.today })}.` : `• ${next.merchant} is off your list.`)).join('\n')}`);
}

/** Skip this due date. What had to be paid once is then off the list. */
export async function skipOne(ctx, bill) {
  const next = await skipRecurring(ctx.user, bill.id);
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  return ctx.reply(next.active ? `⏭️ Skipped ${bill.merchant}. Next one: ${formatDay(next.nextDue, { today: ctx.today })}.` : `👍 ${bill.merchant} is off your list.`);
}

export async function stopBill(ctx, name) {
  const amount = extractAmount(name);
  const words = clean(amount ? amount.rest : name).replace(/^reminders?\s+(?:(?:for|about|of)\s+)?/i, '');
  const bill = await findRecurring(ctx.user, words.replace(/^(?:the|my)\s+|\s+(?:bill|subscription|debit order|membership|contract|reminder)$/gi, ''));
  if (!bill) return false;
  // "cancel gym membership 300" may also be a fee that was paid, so it asks first.
  if (amount) {
    return ctx.ask(`Stop tracking *${bill.merchant}* (${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)})?\nIf the ${money(ctx, amount.amount)} is something you paid, send it like *${bill.merchant.toLowerCase()} fee ${amount.amount}*.`, [
      { id: `cmd:stop ${bill.merchant}`.slice(0, 200), title: '🛑 Stop it', isYes: true }, { id: 'never-mind', title: 'Keep it', isNo: true },
    ]);
  }
  if (isOnce(bill)) return skipOne(ctx, bill);
  await updateRecurring(ctx.user, bill.id, { active: false });
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  const saving = bill.category === 'subscriptions' ? ` If you cancelled it, that saves ${money(ctx, monthlyCost(bill) * 12, 0)} a year.` : '';
  return ctx.reply(`🛑 Stopped tracking ${bill.merchant}.${saving} Past payments stay.`);
}

async function autoBill(ctx, name) {
  const bill = await findRecurring(ctx.user, name);
  if (!bill) return false;
  const updated = await updateRecurring(ctx.user, bill.id, { autoLog: !bill.autoLog });
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  return ctx.reply(updated.autoLog
    ? `🤖 I will log ${bill.merchant} by myself on the day it is due.`
    : `👍 I will remind you about ${bill.merchant} instead of logging it.`);
}

// ── Reminders ────────────────────────────────────────────────────────────────

/** Whether a text only says when: "friday", "every month on the 1st", "on payday". */
export function isWhen(text, today) {
  const day = text.replace(/^(?:by|before)\s+(?=\S)/i, '');
  return !extractDate(day, today, { future: true }).rest || extractFrequency(day)?.rest === '' || Boolean(readBillDay(day)) || day.match(ON_PAYDAY)?.index === 0;
}

/** "The couch 3000 on payday" with the day of the salary on the list. As it was when that is not known. */
async function withPayday(ctx, text) {
  const said = text.match(ON_PAYDAY);
  const [salary] = said ? await salariesOf(ctx.user) : [];
  if (!salary) return text;
  let due = toYmd(salary.nextDue);
  while (due <= ctx.today) due = shiftDue(salary, due);
  return `${text.slice(0, said.index)} ${said.groups.often && salary.frequency === 'monthly' ? `monthly on the ${nth(salary.anchorDay)}` : `on ${formatDay(due)}`}`.trim();
}

export const whenDue = names => `When must ${listOf(names.map(name => `*${name}*`))} be paid? For example *friday*, *3 january* or *every month on the 1st*.`;

/**
 * "Rent 8000 on the 1st", "the plumber 850 on friday". Asks for what is missing.
 * @param {{ once?: boolean }} [options] - once: a day without a rhythm means a single payment
 * @returns {Promise<boolean>} false when it names nothing to pay
 */
export async function newBill(ctx, typed, { once = false } = {}) {
  const { user, today, custom } = ctx;
  const dated = await withPayday(ctx, typed);
  const [text, isOnPayday] = [dated.replace(ON_PAYDAY, ''), ON_PAYDAY.test(dated)];
  // "Tomorrow at 10" is a time, and not ten rand. A "credit card payment" is for the card.
  const said = text.replace(/\b(credit\s?card)\s+(?:(?:re)?payment|bill|statement)\b/i, '$1').replace(/\s+at\s+\d{1,2}(?:[:h.]\d{2})?(?:\s?(?:am|pm|o'?clock))?(?=\s|$)/i, ' ').trim();
  const read = words => {
    const parsed = parseQuickAdd(words, { today, custom, asBill: true, once });
    return parsed?.length === 1 && parsed[0].merchant ? parsed[0] : null;
  };
  const entry = read(said);
  const named = entry || read(`R1 ${said}`);
  if (!named) return false;

  // "Remind me to pay rent tomorrow" must not turn the monthly rent into a single payment.
  const name = billName(named);
  // "I pay him 500 a month"
  if (PRONOUN.test(name)) {
    const theirs = await whatIOwe(ctx, name);
    const say = who => `${once ? 'must pay' : 'bill'} ${said.replace(new RegExp(`\\b${name}\\b(?:\\s+back\\b)?`, 'i'), who)}`;
    if (theirs) return newBill(ctx, say(theirs.person).replace(/^(?:must pay|bill)\s+/, ''), { once });
    await ctx.refuse('🤔 Who do you mean? Just the name is fine, like *Sam*.', null, { typed: whoItIs(say('%s')) });
    return true;
  }
  if (/^(?:card|cash|eft|online|debit\s+order)$/i.test(name)) return false; // "subscription 450 card" has no name yet
  const known = (once || !entry || entry.recurring.remaining === 1) && await knownBill(user, named);
  if (known) {
    const { note, buttons } = knownNote(ctx, known, entry?.amount);
    await ctx.reply(note, buttons);
    return true;
  }

  const ask = async (asks, question) => {
    await setSession(user.phone, 'bill', { text: once && isOnPayday ? `${said} once` : said, once, asks, name });
    await ctx.reply(question);
    return true;
  };
  // "Must pay him back on friday": how much that is, stands on the list of who owes whom.
  const at = said.toLowerCase().indexOf(name.toLowerCase());
  const owed = !entry && named.type === 'expense' && at >= 0 && await whatIOwe(ctx, name);
  if (owed) return newBill(ctx, `${owed.person} ${owed.amount} ${said.slice(0, at)}${said.slice(at + name.length).replace(/^\s+back\b/i, '')}`, { once: true });
  if (!entry) return ask('amount', named.type === 'income' ? `How much is your *${name}*? Just the amount is fine, like *2100*.` : `How much is *${name}*? A guess is fine: when you pay, you tell me what it really was.`);
  const { isGuess, date, day } = entry.recurring;
  if (isOnPayday) return ask('day', `I don't know when your payday is. On which day must *${name}* be paid? For example *the 25th*.`);
  if (once && isGuess && !date && !day) return ask('day', whenDue([name]));

  const { bill, note, buttons } = await saveBill(ctx, entry);
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill.earlier }] });
  await ctx.reply(note, buttons);
  return true;
}

/**
 * What is left of a price, see partPaid.js: when must that be paid?
 * @param {{ isSure: boolean }} options - isSure: false when it may have been a discount
 */
async function askRest(ctx, sum, what, { isSure }) {
  const { amount, currency } = extractAmount(sum) || {};
  if (!amount) return false;
  const rest = formatMoney(amount, currency || ctx.user.currency);
  await setSession(ctx.user.phone, 'bill', { text: `${what} ${sum} once`, once: true, asks: 'day', name: what, isRest: true });
  const then = { id: cut(`cmd:must pay ${what} ${sum} once month end`, 256), title: '📅 At month end' };
  await (isSure ? ctx.reply(`🔔 When must the other *${rest}* be paid? For example *friday*, *the 25th* or *payday*.`, [then, { id: 'never-mind', title: '🔕 No reminder' }])
    : ctx.reply(`🤔 Is the other *${rest}* still to be paid? Then tell me when, like *friday*, *the 25th* or *payday*.`, [{ id: 'never-mind', title: '✅ That was all' }, then]));
  return true;
}

/** "Paid the plumber 500, balance 350": is that on the bill, or in the bank? */
async function askIfOwed(ctx, sum, what) {
  const { amount, currency } = extractAmount(sum) || {};
  if (!amount) return false;
  return ctx.ask(`🤔 Is the *${formatMoney(amount, currency || ctx.user.currency)}* what you still have to pay, or what is in your bank?`, [
    { id: cut(`cmd:rest? ${sum} of ${what}`, 256), title: '🔔 Still to pay', also: '(?:i |we )?(?:still )?(?:(?:have |need )?to (?:be )?pa(?:y|id)|owe(?: (?:it|that|them|him|her))?|owing|outstanding|open)(?: (?:it|that|them|him|her))?|(?:on )?(?:the|that|their) bill|the rest' },
    { id: `cmd:balance ${sum}`, title: '🏦 In my bank', also: '(?:(?:what is |it is )?(?:in|on) )?(?:my |the )?(?:bank|account)(?: account| balance)?' },
    { id: 'never-mind', title: '👍 Leave it out', isNo: true },
  ]);
}

const IN_MONTHS = /\b(?:to\s+pay\s+|payable\s+|paid\s+)?in\s+(\d{1,2}|two|three|four|five|six|nine|ten|twelve)\s+(?:months|mnths|mths|maande)\b(?!\s+time)/i;
/** "Tv 4999 at Makro in 6 months": paid off in six parts, or all of it by then? */
export async function askIfInParts(ctx, text, entry) {
  const [found, count] = (entry.recurring?.remaining === 1 && entry.type === 'expense' && text.match(IN_MONTHS)) || [];
  if (!found) return false;
  const [parts, sum] = [wordNumber(count), formatMoney(entry.amount, entry.currency || ctx.user.currency)];
  if (parts === 1) return false;
  await ctx.refuse(`🤔 Do you pay the *${sum}* off in ${parts} payments, or all of it on ${formatDay(entry.recurring.date)}?`, [
    { id: cut(`say:${text.replace(IN_MONTHS, `over ${parts} months`)}`, 256), title: `🔁 ${parts} payments`, isYes: true, also: '(?:every|each|a|per) month|monthly|(?:in |over )?(?:payments|instal+ments|parts)(?: .*)?|pay(?:ing)? (?:it )?off.*|\\S+ (?:payments|months)' },
    { id: cut(`log:${text}`, 256), title: '🔔 All at once', also: '(?:just )?once|one payment|all(?: of it)?(?: then)?|then|later' },
  ]);
  return true;
}

const ON_A_DAY = /\b(?:every|each|monthly|weekly|on\s+the\s+\d{1,2}(?:st|nd|rd|th)|(?:a|per)\s+(?:week|month))\b/i;
const THEIR_BILL = [
  new RegExp(`^(?:(?:we|i)\\s+pay\\s+)?(?<what>\\p{L}[^\\n]*\\d.*?)[\\s,;.]+(?:(?:and|but)\\s+)?(?!(?:i|we)\\s)${PERSON.replace('(', '(?<who>')}\\s+(?:always\\s+|usually\\s+)?pays\\s+(?:for\\s+)?(?:it|that|this)[.!]*$`, 'iu'),
  new RegExp(`^${PERSON.replace('(', '(?<who>')}\\s+(?:always\\s+|usually\\s+)?pays\\s+(?:for\\s+)?(?<what>(?:the|our)\\s+\\p{L}[^\\n]*\\d.*?)[.!]*$`, 'iu'),
];
/** "We pay rent 8500 on the 1st, Mpho pays it", "Mpho pays the rent 8500 every month": who, and what. Null when it says something else. */
export function readTheirBill(text) {
  const said = THEIR_BILL.map(pattern => text.match(pattern)?.groups).find(Boolean);
  return said && ON_A_DAY.test(said.what) && canBeName(said.who) ? said : null;
}
/** Somebody else pays it every month: is it for this list at all? */
async function theirBill(ctx, text) {
  const { who, what } = readTheirBill(text) || {};
  if (!who) return false;
  const bill = what.replace(/^(?:the|our)\s+/i, '');
  const [entry, ...more] = parseQuickAdd(bill, { today: ctx.today, custom: ctx.custom, asBill: true }) || [];
  if (!entry?.merchant || more.length || entry.type !== 'expense') return false;
  return ctx.refuse(`🔁 *${who.replace(/^\p{Ll}/u, c => c.toUpperCase())}* pays *${billName(entry)}*, so it belongs on their own list: they can send me *${bill}* and get the reminder. Do you want it on your list as well?`, [
    { id: cut(`cmd:bill ${bill}`, 256), title: '🔁 Yes, remind me', isYes: true }, { id: 'never-mind', title: '👍 No, it is theirs', isNo: true },
  ]);
}

async function addBill(ctx, text) {
  if (/^(?:(?:this|that|it)\s+)?to\b/i.test(text)) return false; // "bill this to Acme" is a claim
  return (await newBill(ctx, text)) || ctx.invite('Tell me the name, the amount and when. For example: *bill netflix 199 monthly on the 5th*', 'bill');
}

/** "Bills: rent 8500; netflix 199": paid just now, or what they pay every month? */
export async function paidOrMonthly(ctx, said) {
  const list = said.split(/\s*;\s*/);
  const isOne = list.length === 1;
  const question = `🤔 Did you pay ${isOne ? 'this, or does it' : 'these, or do they'} come back every month?\n${list.map(one => `• ${one.replace(/^./, c => c.toUpperCase())}`).join('\n')}`;
  const monthly = list.map(one => `bill ${one} monthly`).join('\n');
  const buttons = [
    { id: `log:${list.join('\n')}`, title: `✅ I paid ${isOne ? 'it' : 'them'}`, also: PAID_IT },
    { id: `say:${monthly}`, title: '🔁 Every month', also: EACH_MONTH },
  ];
  // "Both" of two bills may be about the two.
  const typed = [onADay(monthly), paidOn(list), isOne && { id: `say:${monthly}\npaid ${said}`, also: '(?:yes )?both' },
    { id: 'never-mind', also: 'not yet|neither|(?:i )?(?:did not|didn.?t|have not|haven.?t)(?: (?:pay|paid)(?: (?:it|them))?)?(?: yet)?' }].filter(Boolean);
  await ctx.refuse(question, buttons, { typed });
  return true;
}

// ── Reminders ────────────────────────────────────────────────────────────────

const TO_DO = /^(.*?)\b(?:to|about|that|of|for|om|aan)\s+(.+)$/i;
const MUST = '(?:(?:i|we)\\s+(?:must|have\\s+to|need\\s+to|should)\\s+)?';
const PAY = new RegExp(`^${MUST}(?:pay|settle|renew|buy|get|top\\s?up)(?:\\s+(?:for|off))?\\s+`, 'i');

/** "Remind me to pay rent tomorrow". For anything that is not about money: what it can do instead. */
async function askedToRemind(ctx, text) {
  // "Remind me on friday to pay the plumber", "remind me tomorrow about rent": the day comes first.
  const m = text.match(TO_DO);
  const when = m?.[1].trim();
  const said = m && (!when || isWhen(when, ctx.today)) ? `${m[2]} ${when}`.trim() : text;
  const isMoney = PAY.test(said) || Boolean(extractAmount(said)) || /^(?:about|of|for|aan|the|my|our)\b|\bte\s+betaal\b/i.test(text);
  const what = said.replace(PAY, '').replace(/\s+te\s+betaal\b/i, '').replace(/^(?:the|my|our|die)\s+/i, '').replace(/\s+(?:is|are)\s+(?=due\b|on\b)/i, ' ');
  return (isMoney && await newBill(ctx, what, { once: true }))
    || ctx.reply(`🔔 I remind you of what must be paid. For example ${EXAMPLE}, or *remind me to pay rent every month on the 1st*.`);
}

// ── The list ─────────────────────────────────────────────────────────────────

const A_BILL = "(?:no[,.!]?\\s+)?(?:the\\s+|my\\s+|our\\s+)?([\\p{L} '&-]{2,40}?)";
const NOT = "(?:\\s+(?:still\\s+)?(?:not|never)|n['’]?t)";
const SO_REMOVE_IT = "(?:[\\s,.;:-]+(?:(?:so|please|and|then)\\s+)*(?:delete|remove|undo|scrap|cancel|reverse|take)(?:\\s+[\\p{L}'&-]+){0,4})?[.!]*$";
const NOT_PAID = new RegExp(`^${A_BILL}\\s+(?:is|are|was|were|has|have)${NOT}(?:\\s+(?:yet|been|actually))*\\s+(?:paid|debited|(?:gone|come|taken)\\s+(?:off|out|through))(?:\\s+(?:yet|this\\s+month))*${SO_REMOVE_IT}`, 'iu');
const DID_NOT_PAY = new RegExp(`^(?:no[,.!]?\\s+)?(?:(?:i|we)\\s+)?(?:have|did)${NOT}(?:\\s+(?:yet|even|actually))*\\s+pa(?:y|id)\\s+(?:for\\s+)?(?:the\\s+|my\\s+|our\\s+)?([\\p{L} '&-]{2,40}?)(?:\\s+(?:yet|this\\s+month|today))*${SO_REMOVE_IT}`, 'iu');
const BOUNCED = new RegExp(`^${A_BILL}\\s+(?:did${NOT}\\s+(?:go|come)\\s+(?:off|out|through)|(?:(?:has|was|got|is|just)\\s+)*(?:bounced|failed|reversed|returned\\s+unpaid))(?:\\s+(?:yet|again|today|yesterday|this\\s+month|by\\s+the\\s+bank))*${SO_REMOVE_IT}`, 'iu');

export const BILL_COMMANDS = [
  [/\spays\s/i, (ctx, m) => theirBill(ctx, m.input)],
  [/^bills:\s+(.*\d.*)$/i, (ctx, m) => paidOrMonthly(ctx, m[1])],
  [/^holds\? (.+?) of (.+)$/i, (ctx, m) => askIfOwed(ctx, m[1], m[2])],
  [/^(rest|discount)\? (.+?) of (.+)$/i, (ctx, m) => askRest(ctx, m[2], m[3], { isSure: m[1] === 'rest' })],
  [/^(?:what(?:'?s|\s+is|\s+are)?|which(?:\s+\p{L}+){0,2}|how\s+much)\b[^\d?]{0,30}?\b(?:com(?:es?|ing)|go(?:es|ing)?)\s+(?:off|out)(?:\s+(?:of\s+)?my\s+(?:account|bank))?(?:\s+(.+?))?\??$/iu, (ctx, m) => comingOff(ctx, m[1])],
  [/^(?:how\s+much|what)\s+(?:are|is|do)\s+(?:all\s+)?(?:my|our|the)\s+(debit\s+orders?|debietorders?|subscriptions?|subs|bills|recurring\s+payments)(?:\s+(?:cost(?:ing)?|come\s+to|add\s+up\s+to|in\s+total|altogether|together|me|us|a\s+month|per\s+month|monthly|each\s+month|every\s+month))*\??$/i, (ctx, m) => costPerMonth(ctx, m[1])],
  [/^(?:total|sum)\s+(?:of\s+)?(?:all\s+)?(?:my\s+|our\s+)?(debit\s+orders?|subscriptions?|subs|bills)(?:\s+(?:a|per)\s+month)?\??$/i, (ctx, m) => costPerMonth(ctx, m[1])],
  [/^(?:show\s+)?(?:me\s+)?(?:my\s+|the\s+)?(?:upcoming\s+)?(?:bills?|subscriptions?|subs|recurring|debit orders?|reminders?)$/i, showBills],
  // "Bill at Nando's 450" was a meal.
  [/^(?:add\s+)?(?:a\s+)?(?:bill|subscription|debit order|recurring)\s*:?\s+(?!at\s)(.+)$/i, (ctx, m) => addBill(ctx, m[1])],
  [/^(?:(?:(?:what|which)(?:'?s|\s+is|\s+are|\s+bills?)?\b.*?|how\s+much\b.*?)\b(?:due|(?:(?:still\s+)?(?:have|need)|left)\s+to\s+pay|must\s+(?:i|we)(?:\s+still)?\s+pay|coming\s+up)|upcoming|due)\b(?:\s+(?:is|are|still|this|next|in|the|coming|for|week|month|today|tomorrow|now|soon|\d+|days))*\??$/i, showBills],
  // "I must pay the plumber 850 on friday" is a plan.
  [/^(?:(?:i|we)\s+)?(?:still\s+)?(?:must|(?:have|need)\s+to|should)\s+(?:still\s+)?pay\s+(?:(?:for|off)\s+)?(?:the\s+|my\s+)?(.+?)[.!]*$/i, (ctx, m) => newBill(ctx, m[1], { once: true })],
  [/^(?:the\s+|my\s+)?(.+?)\s+(?:(?:is|are|comes|falls)\s+)?due(?:\s+(?:(?:on|by)\s+)?(.+?))?[.!]*$/i, (ctx, m) => stillDue(ctx, m[1], m[2] || '')],
  // "remind me to pay …", "don't forget the …", "reminder: …"
  [/^(?:please\s+|can\s+you\s+|could\s+you\s+)*(?:(?:remind|herinner)\s+(?:me|us|my|ons)|don'?t\s+(?:let\s+me\s+)?forget|remember(?=\s+to\s)|(?:(?:set|add|create|make|new)\s+)?(?:me\s+)?(?:an?\s+|new\s+)?reminder)\b(?!.*\b(?:pays?|gives?|owes?|sends?)\s+(?:me|us)\b)[\s:,-]*(.*?)[.!]*$/i, (ctx, m) => askedToRemind(ctx, m[1])],
  ...PAY_OFF_COMMANDS,
  [PAYDAY, (ctx, m) => payday(ctx, m.groups.day)],
  [PAY_THEN, (ctx, m) => payThen(ctx, m.groups)],
  [PAID_ON, (ctx, m) => salaryOn(ctx, m.groups)],
  [/^(?:when\s+(?:is|do\s+i\s+get)\s+(?:my\s+)?(?:(?:next\s+)?pay\s?day|(?:next\s+)?salary|paid)|how\s+(?:many\s+days|long)\s+(?:is\s+it\s+)?(?:till?|until)\s+pay\s?day)(?:\s+again)?\??$/i, async ctx => {
    const [salary] = await salariesOf(ctx.user);
    return salary ? billStatus(ctx, salary.merchant) : ctx.reply('💼 I don\'t know that yet. Send *salary 24500 monthly on the 25th*, and I expect it every month.');
  }],
  [GOT_PAID, (ctx, m) => gotPaid(ctx, m[1] || '')],
  [/^(?:i\s+)?(?:(?:have|just)\s+)*paid\s+(?:for\s+)?(?:all|everything|every\s+one)(?:\s+(?:of\s+)?(?:the|my|our))?(?:\s+bills)?$/i, paidAll],
  [/^(?:did|have)\s+(?:i|we)\s+(?:already\s+)?pa(?:y|id)\s+(?:for\s+)?(?:the\s+|my\s+|our\s+)?([^?]{2,40}?)\??$/i, (ctx, m) => billStatus(ctx, m[1])],
  [/^(?:is|was|has)\s+(?:the\s+|my\s+|our\s+)?([^?]{2,40}?)\s+(?:been\s+)?paid(?:\s+(?:yet|already|this\s+month))?\??$/i, (ctx, m) => billStatus(ctx, m[1])],
  [/^when\s+(?:is|are|must\s+i\s+pay|do\s+i\s+pay)\s+(?:the\s+|my\s+|our\s+)?([^?]{2,40}?)(?:\s+(?:due|next\s+due|to\s+be\s+paid|coming\s+off))?\??$/i, (ctx, m) => billStatus(ctx, m[1])],
  [/^(?:change|move|shift)\s+(?:the\s+|my\s+)?(.{2,40}?)\s+(?:to|onto)\s+(.+)$/i, (ctx, m) => movedBill(ctx, m[1], m[2])],
  [/^(?:i\s+)?(?:(?:have|just)\s+)*(?:cancell?ed|stopped)\s+(?:the\s+|my\s+)?(.+)$/i, (ctx, m) => stopBill(ctx, m[1])],
  // "Settled the fridge", "paid off the fridge": all of it.
  [/^(?:i\s+)?(?:(?:have|just)\s+)*settled?\s+(?:up\s+)?(?:the\s+|my\s+)?(?!with\b)([^\d]{2,40})$/i, async (ctx, m) => ((await billCalled(ctx.user, clean(m[1]).replace(/\s+in\s+full$/i, '')).catch(() => null)) ? paid(ctx, `off ${m[1]}`) : false)],
  [/^(?:(?:yes|yep|yeah|ja|ok|okay)[,.!]?\s+)?(?:i(?:'ve|\s+have)?\s+)?(?:(?:just|already)\s+)?paid(?:\s+(?:the\s+|my\s+)?(.+))?$/i, (ctx, m) => paid(ctx, m[1] || '')],
  // "Another 2000 for the rent"
  [/^(?:and\s+)?another\s+(\S*\d.*)$/i, (ctx, m) => paid(ctx, `${m[1].replace(/^(\S+)\s+/, '$1 more ')}`)],
  [/^(?:(?:yes|yep|yeah|ja|ok|okay)[,.!]?\s+)?(?:(?:it'?s|it\s+is|that'?s|all)\s+)?(?:done|sorted)(?:\s+(?:already|now|thanks|thank\s+you))?$/i, async ctx => (await paidReminded(ctx, { isLoose: true })) ?? false],
  [/^(?:no[,.!]?\s+)?(?:not\s+(?:yet|paid(?:\s+yet)?)|(?:i\s+)?(?:have\s?n'?t|did\s?n'?t)\s+pa(?:y|id)(?:\s+(?:it|that))?(?:\s+yet)?|still\s+(?:have\s+|need\s+)?to\s+pay(?:\s+(?:it|that))?)$/i, (ctx, m) => notYet(ctx, /pa(?:y|id)/i.test(m[0]))],
  [NOT_PAID, (ctx, m) => wasNotPaid(ctx, m[1])],
  [DID_NOT_PAY, (ctx, m) => wasNotPaid(ctx, m[1])],
  [BOUNCED, (ctx, m) => wasNotPaid(ctx, m[1], { byBank: true })],
  // "Rent part payment 4500", "part payment of the rent 4500", "half the rent 4500"
  [/^(.{2,40}?)\s+(?:part(?:ial)?|half)[ -]?payment\s+(?:of\s+)?(\S*\d.*)$/i, (ctx, m) => paid(ctx, `${m[1]} ${m[2]}`)],
  [/^(?:part(?:ial)?|half)[ -]?payment\s+(.*\d.*)$/i, (ctx, m) => paid(ctx, m[1])],
  [/^((?:half|part)\s+(?:of\s+)?(?:the\s+|my\s+)?.*\d.*)$/i, (ctx, m) => paid(ctx, m[1])],
  // "Rent is paid", "rent paid yesterday", "rent paid in full"
  [/^(?:the\s+|my\s+)?([\p{L} '&-]{2,40}?)\s+(?:(?:is|was|has\s+been|already)\s+)*paid(\s+[\p{L} ]{2,30})?$/iu, (ctx, m) => paid(ctx, `${m[1]}${m[2] || ''}`)],
  [/^(?:the\s+|my\s+)?(.{2,40}?)\s+(?:is\s+)?(?:now\s+)?(?:due\s+)?(on\s+the\s+\d\S*)(?:\s+now)?$/i, (ctx, m) => movedBill(ctx, m[1], m[2])],
  [/^(?:the\s+|my\s+)?(.+?)\s+(?:is\s+now|now\s+costs|went\s+up\s+to|goes\s+up\s+to|increased\s+to|went\s+down\s+to)\s+(\S*\d.*)$/i, (ctx, m) => changeBill(ctx, m[1], m[2])],
  // "Gym is 480 now"
  [/^(?:the\s+|my\s+)?(.{2,40}?)\s+(?:is|costs)\s+(\S*\d\S*)\s+(?:now|from\s+now(?:\s+on)?)$/i, (ctx, m) => changeBill(ctx, m[1], m[2])],
  [/^skip\s+(?:the\s+)?(.+)$/i, (ctx, m) => skipBill(ctx, m[1])],
  [/^auto(?:[ -]?log)?\s+(.+)$/i, (ctx, m) => autoBill(ctx, m[1])],
];
