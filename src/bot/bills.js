// Chat about bills: what is due, marking them paid, and reminders of what must
// be paid once.

import { categoryEmoji } from '../config/categories.js';
import { merchantKey } from '../config/merchants.js';
import { formatMoney, round2 } from '../utils/money.js';
import { addDays, addMonths, extractDate, formatDay, nearestMonthDay, relativeDay, toYmd, weekStart } from '../utils/dates.js';
import { cut } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import {
  dueBetween, findRecurring, isOnce, listRecurring, monthlyCost, rhythm, skipRecurring, toPay, updateRecurring,
} from '../services/recurring.js';
import { cardsToPay } from '../services/reminders.js';
import { PAY_OFF_COMMANDS } from './accounts.js';
import { billName, dueNote, knownBill, knownNote, saveBill, saveEntries } from './entries.js';
import { cardLines, clean, money, plural } from './messages.js';
import { extractAmount, extractFrequency, looksLikeQuestion, parseQuickAdd, readBillDay, takeSource } from './quickAdd.js';

const EXAMPLE = '*remind me to pay the plumber 850 on friday*';

export async function showBills(ctx) {
  const { today } = ctx;
  const bills = await listRecurring(ctx.user);
  const cards = (await cardsToPay(ctx.user, bills, today)).map(c => `💳 *${c.name}*: ${cardLines({ statement: c.statement }, ctx).join('. ')}`);
  if (!bills.length && cards.length) return ctx.reply(cards.join('\n'), [{ id: 'cmd:balance', title: '🏦 All accounts' }]);
  if (!bills.length) return ctx.reply(`🔁 No bills yet. Add one like this: *bill netflix 199 monthly on the 5th*, and I remind you the day before. Something to pay once: ${EXAMPLE}.${ctx.user.householdId ? '\n_Everyone in a household keeps their own bills, so those of the others are not here._' : ''}`);
  const line = b => [
    `${categoryEmoji(b.category, ctx.custom)} *${b.merchant}*: ${formatMoney(b.amount, b.currency)} ${rhythm(b)}`,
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

/**
 * Log a payment for each of these bills. Also used by the buttons.
 * @param {Object} [payment.source] - where the money came from, as takeSource() read it
 */
export async function payBills(ctx, bills, { amount, currency, date = ctx.today, source: { rest, paymentMethod, ...source } = {} } = {}) {
  await saveEntries(ctx, bills.map(bill => ({
    type: bill.type, amount: amount ?? toPay(bill), currency: currency || bill.currency, merchant: bill.merchant,
    category: bill.category, categoryIsExplicit: true, paymentMethod: paymentMethod || bill.paymentMethod, date, bill, ...source,
  })));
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
const LINK = '(?:(?:the|my|our|for|of|on|off|to|towards?|against|part|some|a|as|full|whole|entire|deposit)\\s+)+';
const TAIL = '(?:\\s+(?:bill|debit order|subscription|(?:part\\s+)?payment|deposit|for|of|on|off|to|towards?|in\\s+full))+';

async function paid(ctx, text) {
  if (looksLikeQuestion(text)) return false;
  const { date, rest } = extractDate(text, ctx.today);
  // "Paid sars 12000 from savings": where it came from is not part of the name.
  const source = takeSource(` ${rest}`, ctx.accounts);
  const said = extractAmount(source.rest);
  const words = clean(said ? said.rest : source.rest);
  // "Half the rent", "the rest of the plumber": the bill tells how much that is.
  const share = SHARES[words.match(SHARE)?.[1].toLowerCase()];
  const isRest = !share && WHAT_IS_LEFT.test(words);
  const name = words.replace(share ? SHARE : isRest ? WHAT_IS_LEFT : /^$/, '').replace(new RegExp(`^${LINK}|${TAIL}$`, 'gi'), '');
  if (!name && isRest) {
    const [begun, ...others] = (await listRecurring(ctx.user)).filter(b => b.paidSoFar > 0);
    return begun && !others.length ? paid(ctx, `${text} of ${begun.merchant}`) : false;
  }
  const bill = name && await findRecurring(ctx.user, name).catch(err => {
    // Several with that name: the amount may tell which.
    const fitting = err.bills?.filter(b => [b.amount, toPay(b)].includes(said?.amount));
    if (fitting?.length === 1) return fitting[0];
    throw err;
  });
  // "paid gym 500" may be for "Gym membership", but "paid gym shoes 500" is not for "Gym".
  if (!bill || !`${merchantKey(bill.merchant)} `.startsWith(`${merchantKey(name)} `)) {
    if (said || !(share || isRest) || !name || name.split(' ').length > 3) return false;
    return ctx.reply(`How much did you pay? I don't have a bill called *${cut(name, 40)}* to work it out from. Send it like *${cut(name, 40)} 4500*.`);
  }
  const amount = said || (share && { amount: round2(bill.amount / share) }) || null; // none: all that is left of it
  if (!said && bill.lastPaidAt && toYmd(bill.lastPaidAt) === (date || ctx.today)) {
    return ctx.reply(`👍 You already logged ${bill.merchant} for ${relativeDay(bill.lastPaidAt, ctx.today, { inline: true })}. Send *paid ${bill.merchant.toLowerCase()} ${bill.amount}* to log it again.`);
  }
  return payBills(ctx, [bill], { amount: amount?.amount, currency: amount?.currency, date: date || ctx.today, source });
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

/**
 * Another due date: "the 25th", "month end", "friday".
 * @returns {Promise<boolean>} false when the text is no day
 */
export async function moveBill(ctx, before, text) {
  const { user, today } = ctx;
  const day = readBillDay(text);
  const nextDue = day ? nearestMonthDay(day, today, true) : extractDate(text, today, { future: true }).date;
  if (!nextDue) return false;
  const bill = await updateRecurring(user, before.id, { nextDue, ...(day && { anchorDay: day }) });
  await ctx.done('bills', { bills: [{ id: bill.id, before }] });
  await ctx.reply(`📅 *${bill.merchant}*: ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}\n${dueNote(ctx, bill)}`);
  return true;
}

/** "Water bill 450 due 7 jan" is still to be paid. "Rent is due on the 3rd" moves the rent that is on the list. */
async function stillDue(ctx, name, when) {
  if (looksLikeQuestion(`${name} due ${when}`) || /\b(?:owes?|lent|borrowed)\b|^(?:the\s+)?(?:amount|total|balance|payment|what|how|when|is|are)\b/i.test(name)) return false;
  const amount = extractAmount(`${name} ${when}`);
  if (!amount && !isWhen(when, ctx.today)) return false;
  const bill = !amount && (await listRecurring(ctx.user)).find(b => merchantKey(b.merchant) === merchantKey(clean(name)));
  if (bill) return moveBill(ctx, bill, when);
  return newBill(ctx, `${name} ${when}`, { once: !readBillDay(when) });
}

async function skipBill(ctx, name) {
  const bill = await findRecurring(ctx.user, name);
  if (!bill) return false;
  return skipOne(ctx, bill);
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
    return ctx.reply(`Stop tracking *${bill.merchant}* (${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)})?\nIf the ${money(ctx, amount.amount)} is something you paid, send it like *${bill.merchant.toLowerCase()} fee ${amount.amount}*.`, [
      { id: `cmd:stop ${bill.merchant}`.slice(0, 200), title: '🛑 Stop it' }, { id: 'cmd:bills', title: 'Keep it' },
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

/** Whether a text only says when: "friday", "every month on the 1st". */
export const isWhen = (text, today) => !extractDate(text, today, { future: true }).rest || extractFrequency(text)?.rest === '' || Boolean(readBillDay(text));

/**
 * "Rent 8000 on the 1st", "the plumber 850 on friday". Asks for what is missing.
 * @param {{ once?: boolean }} [options] - once: a day without a rhythm means a single payment
 * @returns {Promise<boolean>} false when it names nothing to pay
 */
export async function newBill(ctx, text, { once = false } = {}) {
  const { user, today, custom } = ctx;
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
  const known = (once || !entry || entry.recurring.remaining === 1) && await knownBill(user, named);
  if (known) {
    const { note, buttons } = knownNote(ctx, known, entry?.amount);
    await ctx.reply(note, buttons);
    return true;
  }

  const ask = async (asks, question) => {
    await setSession(user.phone, 'bill', { text: said, once, asks });
    await ctx.reply(question);
    return true;
  };
  if (!entry) return ask('amount', `How much is *${name}*? A guess is fine: when you pay, you tell me what it really was.`);
  const { isGuess, date, day } = entry.recurring;
  if (once && isGuess && !date && !day) return ask('day', `When must *${name}* be paid? For example *friday*, *3 january* or *every month on the 1st*.`);

  const { bill, note, buttons } = await saveBill(ctx, entry);
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill.earlier }] });
  await ctx.reply(note, buttons);
  return true;
}

async function addBill(ctx, text) {
  if (/^(?:(?:this|that|it)\s+)?to\b/i.test(text)) return false; // "bill this to Acme" is a claim
  return (await newBill(ctx, text)) || ctx.reply('Tell me the name, the amount and when. For example: *bill netflix 199 monthly on the 5th*');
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

export const BILL_COMMANDS = [
  [/^(?:what(?:'?s|\s+is|\s+are)?|which(?:\s+\p{L}+){0,2}|how\s+much)\b[^\d?]{0,30}?\b(?:com(?:es?|ing)|go(?:es|ing)?)\s+(?:off|out)(?:\s+(?:of\s+)?my\s+(?:account|bank))?(?:\s+(.+?))?\??$/iu, (ctx, m) => comingOff(ctx, m[1])],
  [/^(?:how\s+much|what)\s+(?:are|is|do)\s+(?:all\s+)?(?:my|our|the)\s+(debit\s+orders?|debietorders?|subscriptions?|subs|bills|recurring\s+payments)(?:\s+(?:cost(?:ing)?|come\s+to|add\s+up\s+to|in\s+total|altogether|together|me|us|a\s+month|per\s+month|monthly|each\s+month|every\s+month))*\??$/i, (ctx, m) => costPerMonth(ctx, m[1])],
  [/^(?:total|sum)\s+(?:of\s+)?(?:all\s+)?(?:my\s+|our\s+)?(debit\s+orders?|subscriptions?|subs|bills)(?:\s+(?:a|per)\s+month)?\??$/i, (ctx, m) => costPerMonth(ctx, m[1])],
  [/^(?:show\s+)?(?:me\s+)?(?:my\s+|the\s+)?(?:upcoming\s+)?(?:bills?|subscriptions?|subs|recurring|debit orders?|reminders?)$/i, showBills],
  [/^(?:add\s+)?(?:a\s+)?(?:bill|subscription|debit order|recurring)\s*:?\s+(.+)$/i, (ctx, m) => addBill(ctx, m[1])],
  [/^(?:(?:(?:what|which)(?:'?s|\s+is|\s+are|\s+bills?)?\b.*?|how\s+much\b.*?)\b(?:due|(?:(?:still\s+)?(?:have|need)|left)\s+to\s+pay|must\s+(?:i|we)(?:\s+still)?\s+pay|coming\s+up)|upcoming|due)\b(?:\s+(?:is|are|still|this|next|in|the|coming|for|week|month|today|tomorrow|now|soon|\d+|days))*\??$/i, showBills],
  // "I must pay the plumber 850 on friday" is a plan.
  [/^(?:i|we)\s+(?:still\s+)?(?:must|(?:have|need)\s+to|should)\s+(?:still\s+)?pay\s+(?:for\s+)?(?:the\s+|my\s+)?(.+?)[.!]*$/i, (ctx, m) => newBill(ctx, m[1], { once: true })],
  [/^(?:the\s+|my\s+)?(.+?)\s+(?:(?:is|are|comes|falls)\s+)?due(?:\s+(?:(?:on|by)\s+)?(.+?))?[.!]*$/i, (ctx, m) => stillDue(ctx, m[1], m[2] || '')],
  // "remind me to pay …", "don't forget the …", "reminder: …"
  [/^(?:please\s+|can\s+you\s+|could\s+you\s+)*(?:(?:remind|herinner)\s+(?:me|us|my|ons)|don'?t\s+(?:let\s+me\s+)?forget|remember(?=\s+to\s)|(?:(?:set|add|create|make|new)\s+)?(?:me\s+)?(?:an?\s+|new\s+)?reminder)\b[\s:,-]*(.*?)[.!]*$/i, (ctx, m) => askedToRemind(ctx, m[1])],
  ...PAY_OFF_COMMANDS,
  [/^(?:i\s+)?paid\s+(?:the\s+|my\s+)?(.+)$/i, (ctx, m) => paid(ctx, m[1])],
  // "Rent part payment 4500", "part payment of the rent 4500", "half the rent 4500"
  [/^(.{2,40}?)\s+(?:part(?:ial)?|half)[ -]?payment\s+(?:of\s+)?(\S*\d.*)$/i, (ctx, m) => paid(ctx, `${m[1]} ${m[2]}`)],
  [/^(?:part(?:ial)?|half)[ -]?payment\s+(.*\d.*)$/i, (ctx, m) => paid(ctx, m[1])],
  [/^((?:half|part)\s+(?:of\s+)?(?:the\s+|my\s+)?.*\d.*)$/i, (ctx, m) => paid(ctx, m[1])],
  [/^(?:the\s+|my\s+)?([\p{L} '&-]{2,40}?)\s+(?:is\s+)?paid$/iu, (ctx, m) => paid(ctx, m[1])],
  [/^(?:the\s+|my\s+)?(.+?)\s+(?:is\s+now|now\s+costs|went\s+up\s+to|goes\s+up\s+to|increased\s+to|went\s+down\s+to)\s+(\S*\d.*)$/i, (ctx, m) => changeBill(ctx, m[1], m[2])],
  [/^skip\s+(?:the\s+)?(.+)$/i, (ctx, m) => skipBill(ctx, m[1])],
  [/^auto(?:[ -]?log)?\s+(.+)$/i, (ctx, m) => autoBill(ctx, m[1])],
];
