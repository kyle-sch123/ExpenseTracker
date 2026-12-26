// Commands people can type. Each entry is [pattern, handler]; the first match
// whose handler does not return false wins, so "paid netflix" can fall through
// to "paid 500 at Engen" when there is no such bill.

import prisma from '../db.js';
import { dashboardUrl } from '../config/settings.js';
import { categoryEmoji, categoryLabel, isIncomeCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { formatMoney, round2 } from '../utils/money.js';
import {
  addDays, extractDate, extractPeriod, formatDay, fromYmd, monthRange, relativeDay,
  taxYearOf, toYmd,
} from '../utils/dates.js';
import {
  byCategory, byMerchant, forecast, insights, leftToSpend, loadEntries, previousPeriod, priceHistory, totals,
} from '../services/analytics.js';
import { budgetName, budgetStatus, describeBudget, removeBudget, setBudget } from '../services/budgets.js';
import { addCategory, listCategories, removeCategory } from '../services/categories.js';
import { clearSession, setSession } from '../services/conversationState.js';
import { addDebt, openDebts, settleDebt } from '../services/debts.js';
import { changeCurrency } from '../services/expenses.js';
import { MIME, buildExport, buildLogbook } from '../services/exporter.js';
import { contribute, createGoal, deleteGoal, findGoal, listGoals } from '../services/goals.js';
import {
  createHousehold, getHousehold, joinHousehold, leaveHousehold, memberName,
} from '../services/household.js';
import {
  dueBetween, findRecurring, listRecurring, monthlyCost, rhythm, skipRecurring, toPay, updateRecurring,
} from '../services/recurring.js';
import { applyRuleToPast, deleteRule, learnRule, listRules } from '../services/rules.js';
import { taxYearOverview } from '../services/tax.js';
import { addTrip, currentTaxYear, logbook, recordOdometer } from '../services/trips.js';
import { resetToken } from '../services/userService.js';
import { answerQuestion, findCategories } from '../services/questions.js';
import { goalDeadline } from './corrections.js';
import { extractAmount, looksLikeQuestion, matchCategory, parseQuickAdd } from './quickAdd.js';
import { HELP_MENU, entryLine, helpText } from './messages.js';
import { saveBill, saveEntries, showReview } from './entries.js';

const money = (ctx, n, decimals = 2) => formatMoney(n, ctx.user.currency, { decimals });
const bar = percent => '▓'.repeat(Math.min(10, Math.max(0, Math.round(percent / 10)))) + '░'.repeat(10 - Math.min(10, Math.max(0, Math.round(percent / 10))));
const clean = text => String(text || '').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function currentMonth(today) {
  const [y, m] = today.split('-').map(Number);
  return { ...monthRange(y, m), label: 'this month', kind: 'month', rest: '' };
}

/** The period named in a command, or this month. False when other words are left over. */
function periodOf(ctx, text) {
  if (!clean(text)) return currentMonth(ctx.today);
  const period = extractPeriod(text, ctx.today);
  return period && !clean(period.rest) ? period : false;
}

// ── Overviews ────────────────────────────────────────────────────────────────

async function summary(ctx, period, view) {
  const { user, today, custom } = ctx;
  const { start, end, kind } = period;
  const previous = previousPeriod(period, kind, today);
  const [entries, before, budgets] = await Promise.all([
    loadEntries(user, { start, end, view }),
    loadEntries(user, { start: previous.start, end: previous.end, view }),
    budgetStatus(user, today),
  ]);
  const title = period.label === 'this month' ? formatDay(start).split(' ').slice(1).join(' ') : period.label.replace(/^./, c => c.toUpperCase());
  if (!entries.length) return ctx.reply(`📊 *${title}*\n\n${toYmd(end) > today ? 'Nothing logged yet. Send me something like *coffee 45*.' : 'Nothing was logged then.'}`);

  const sums = totals(entries);
  const old = totals(before).spent;
  const percent = old > 0 ? Math.round((sums.spent - old) / old * 100) : null;
  const versus = kind === 'month' ? (previous.partial ? 'the same days last month' : 'the month before') : 'the period before';
  const categories = byCategory(entries);
  const lines = categories.slice(0, 8).map(c => `${categoryEmoji(c.key, custom)} ${c.label}: ${money(ctx, c.total)} (${c.share}%)`);
  if (categories.length > 8) lines.push(`…and ${categories.length - 8} more`);
  const tight = period.label === 'this month' ? budgets.filter(b => b.percent >= 80).slice(0, 3) : [];
  // Not for a whole household: the bills of the others are theirs.
  const isOwn = !user.householdId || view === 'me';
  const running = period.label === 'this month' && isOwn ? forecast(entries.filter(e => toYmd(e.date) <= today), await listRecurring(user), today) : null;
  const shared = isOwn ? null : sharedLine(ctx, entries, await getHousehold(user));

  return ctx.reply([
    `📊 *${title}*`,
    [
      `Spent: *${money(ctx, sums.spent)}* in ${plural(sums.count, 'expense')}`,
      percent !== null && `${percent > 0 ? '▲' : percent < 0 ? '▼' : '='} ${Math.abs(percent)}% against ${versus}`,
      sums.income > 0 && `Received: ${money(ctx, sums.income)}`,
      running && running.daysLeft > 2 && sums.count >= 5 && `Heading for about ${money(ctx, running.projected, 0)} by month end`,
      shared,
    ].filter(Boolean).join('\n'),
    lines.join('\n'),
    tight.map(b => describeBudget(b, user.currency, custom)).join('\n'),
  ].filter(Boolean).join('\n\n'), [
    { id: 'cmd:compare', title: '⚖️ Compare' }, { id: 'cmd:export', title: '📤 Excel' }, { id: 'cmd:dashboard', title: '🌐 Dashboard' },
  ]);
}

function sharedLine(ctx, entries, household) {
  const names = new Map(household.members.map(m => [m.id, m.id === ctx.user.id ? 'you' : memberName(m)]));
  const spent = entries.filter(e => e.type === 'expense');
  const parts = [...Map.groupBy(spent, e => e.userId)]
    .map(([id, group]) => `${names.get(id) || 'former member'} ${money(ctx, totals(group).spent, 0)}`);
  return parts.length > 1 ? `👪 ${parts.join(', ')}` : null;
}

async function recent(ctx, count = 5) {
  const entries = await loadEntries(ctx.user, {}, { take: Math.min(20, Math.max(1, count)), orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
  if (!entries.length) return ctx.reply('Nothing logged yet. Send me something like *coffee 45*.');
  const id = await ctx.reply(`🕐 *Latest*\n\n${entries.map(e => entryLine(e, ctx.user, ctx.today, ctx.custom)).join('\n')}`);
  return id;
}

async function search(ctx, term) {
  if (term.length < 2) return ctx.reply('Please give me at least two letters, for example *search spar*.');
  const entries = await loadEntries(ctx.user, { search: term });
  if (!entries.length) return ctx.reply(`🔍 Nothing found for "${term}".`);
  const { spent } = totals(entries);
  return ctx.reply(`🔍 *"${term}"*: ${entries.length} found, ${money(ctx, spent)}\n\n${entries.slice(0, 10).map(e => entryLine(e, ctx.user, ctx.today, ctx.custom)).join('\n')}${entries.length > 10 ? `\n…and ${entries.length - 10} more on your dashboard` : ''}`);
}

async function compare(ctx, subject) {
  const { user, today, custom } = ctx;
  const category = subject ? matchCategory(subject, custom, { exact: true }) : null;
  if (subject && !category) return false;
  const now = currentMonth(today);
  const previous = previousPeriod(now, 'month', today);
  const [entries, before] = await Promise.all([
    loadEntries(user, { start: now.start, end: now.end, category }),
    loadEntries(user, { start: previous.start, end: previous.end, category }),
  ]);
  const old = new Map(byCategory(before).map(c => [c.key, c.total]));
  const current = new Map(byCategory(entries).map(c => [c.key, c.total]));
  const rows = [...new Set([...current.keys(), ...old.keys()])]
    .map(key => ({ key, now: current.get(key) || 0, then: old.get(key) || 0 }))
    .sort((a, b) => Math.abs(b.now - b.then) - Math.abs(a.now - a.then));
  if (!rows.length) return ctx.reply('There is nothing to compare yet.');
  const sign = n => `${n > 0 ? '▲' : n < 0 ? '▼' : '='} ${money(ctx, Math.abs(n), 0)}`;
  const [a, b] = [totals(entries).spent, totals(before).spent];
  return ctx.reply(`⚖️ *This month against the same days last month*\n${money(ctx, a, 0)} and ${money(ctx, b, 0)} (${sign(round2(a - b))})\n\n${rows.slice(0, 8).map(r => `${categoryEmoji(r.key, custom)} ${categoryLabel(r.key)}: ${money(ctx, r.now, 0)}, was ${money(ctx, r.then, 0)} (${sign(round2(r.now - r.then))})`).join('\n')}`);
}

async function left(ctx) {
  const l = await leftToSpend(ctx.user, ctx.today);
  if (!l.hasIncome) return ctx.reply('I need to know what comes in first. Send for example *my income is 25000*, or log it with *salary 25000*.');
  const rows = [
    `Income: ${money(ctx, l.expected, 0)}`, `Spent: ${money(ctx, l.spent, 0)}`,
    l.comingBills && `Bills to come: ${money(ctx, l.comingBills, 0)}`, l.forGoals && `For your goals: ${money(ctx, l.forGoals, 0)}`,
  ].filter(Boolean).join('\n');
  if (l.left > 0) return ctx.reply(`💵 *${money(ctx, l.left, 0)} left to spend*\nThat is ${money(ctx, l.perDay, 0)} a day for ${plural(l.daysLeft, 'day')}.\n\n${rows}`);
  return ctx.reply(l.room >= 0
    ? `🟠 *${money(ctx, l.room, 0)} left, but not enough for your goals*\nThey ask for ${money(ctx, l.forGoals, 0)} this month.\n\n${rows}`
    : `🔴 *${money(ctx, -l.room, 0)} over your income this month*\n\n${rows}`);
}

/** "Am I on track?": where the month is heading, against the budget or the income. */
async function onTrack(ctx) {
  const { user, today, custom } = ctx;
  const { start, end } = currentMonth(today);
  const [bills, budgets, l] = await Promise.all([listRecurring(user), budgetStatus(user, today), leftToSpend(user, today)]);
  const total = budgets.find(b => b.category === 'total');
  // One person's income says nothing about what a whole household spends.
  const entries = await loadEntries(user, { start, end, view: total?.shared ? 'home' : 'me' });
  const { projected } = forecast(entries.filter(e => toYmd(e.date) <= today), bills, today);
  if (!projected) return ctx.reply('Nothing logged this month yet, so I cannot tell. Send me something like *coffee 45*.');
  const limit = total?.limit || (l.hasIncome ? l.expected : 0);
  const who = total?.shared ? 'Together you' : 'You';
  const heading = `${who} are heading for about ${money(ctx, projected, 0)} by month end`;
  const room = round2(limit - projected);
  const verdict = limit > 0
    ? `${room >= 0 ? '🟢 *Yes.*' : '🟠 *Not quite.*'} ${heading}, ${money(ctx, Math.abs(room), 0)} ${room >= 0 ? 'under' : 'over'} your ${total ? 'budget' : 'income'} of ${money(ctx, limit, 0)}.`
    : `📈 ${heading}. Set a limit with *budget total 15000* and I can tell you if that is on track.`;
  const ahead = budgets.filter(b => b.category !== 'total' && (b.percent >= 100 || b.spent > b.expected * 1.1)).slice(0, 4);
  return ctx.reply([
    verdict,
    ahead.length && `*Going faster than planned*\n${ahead.map(b => describeBudget(b, user.currency, custom)).join('\n')}`,
    l.hasIncome && l.left > 0 && `💵 ${money(ctx, l.left, 0)} left to spend, ${money(ctx, l.perDay, 0)} a day.`,
  ].filter(Boolean).join('\n\n'));
}

async function showInsights(ctx) {
  const notes = await insights(ctx.user, { today: ctx.today });
  return ctx.reply(notes.length ? `💡 *Worth knowing*\n\n${notes.map(n => `• ${n.text}`).join('\n')}` : '💡 I need a bit more history first. Keep logging and ask again in a week or two.');
}

// ── Budgets ──────────────────────────────────────────────────────────────────

const TOTAL_WORDS = /^(?:total|overall|everything|all|month|monthly|per month|spending|total spending|whole month|)$/i;

function budgetCategory(ctx, text) {
  const name = clean(text).replace(/^(?:for|of|to|on)\s+|\s+(?:to|of|at|is|=)$/gi, '');
  if (TOTAL_WORDS.test(name)) return 'total';
  const key = matchCategory(name, ctx.custom, { exact: true });
  return key && !isIncomeCategory(key) ? key : null;
}

async function showBudgets(ctx, only) {
  const budgets = (await budgetStatus(ctx.user, ctx.today)).filter(b => !only || b.category === only);
  if (!budgets.length) {
    return ctx.reply(only
      ? `There is no budget for ${budgetName(only)} yet. Set one with *budget ${budgetName(only).toLowerCase()} 3000*.`
      : '🎯 No budgets yet. Set one like this: *budget groceries 3000* or *budget total 15000*. I will warn you at 80% and 100%.');
  }
  return ctx.reply(`🎯 *Budgets this month*\n\n${budgets.map(b => `${describeBudget(b, ctx.user.currency, ctx.custom)}\n${bar(b.percent)}${b.carried ? ` (${b.carried > 0 ? '+' : '-'}${money(ctx, Math.abs(b.carried), 0)} from before)` : ''}`).join('\n\n')}`);
}

async function budget(ctx, text) {
  const personal = /^(?:my|personal)\s+/i.test(text);
  const rollover = /\broll(?:s|ing)?[ -]?over\b/i.test(text);
  const input = text.replace(/^(?:my|personal)\s+/i, '').replace(/\b(?:with\s+|no\s+)?roll(?:s|ing)?[ -]?over\b/i, '').replace(/\b(?:a|per|every|each|\/)\s*month\b|\bmonthly\b/i, ' ');
  const amount = extractAmount(input);
  const category = budgetCategory(ctx, amount ? amount.rest : input);
  if (!category) {
    const name = clean(amount ? amount.rest : input);
    return ctx.reply(`I don't have a category called "${name}". Send *categories* to see them, or *add category ${name}* first.`);
  }
  if (!amount) return showBudgets(ctx, category);
  const { earlier, ...saved } = await setBudget(ctx.user, {
    category, amount: amount.amount, ...(rollover && { rollover: !/\bno\s+roll/i.test(text) }), ...(personal && { shared: false }),
  });
  const status = (await budgetStatus(ctx.user, ctx.today)).find(b => b.id === saved.id);
  const before = earlier && {
    category, amount: earlier.amount, rollover: earlier.rollover, shared: Boolean(earlier.householdId),
    carry: { carryFrom: earlier.carryFrom, carried: earlier.carried },
  };
  await ctx.done('budget', { id: saved.id, before });
  return ctx.reply(`🎯 *Budget set${status.shared ? ' for the household' : ''}*\n${describeBudget(status, ctx.user.currency, ctx.custom)}${status.rollover ? '\nWhat you do not use moves to next month.' : ''}`);
}

async function dropBudget(ctx, text) {
  const category = budgetCategory(ctx, text);
  const match = category && (await budgetStatus(ctx.user, ctx.today)).find(b => b.category === category);
  if (!match) return ctx.reply('I could not find that budget. Send *budgets* to see them.');
  await removeBudget(ctx.user, match.id);
  await ctx.done('final', { text: `Send *budget ${match.label.toLowerCase()} ${match.amount}* to set it again.` });
  return ctx.reply(`🗑️ Removed the budget for ${match.label}.`);
}

// ── Bills ────────────────────────────────────────────────────────────────────

async function showBills(ctx) {
  const { today } = ctx;
  const bills = await listRecurring(ctx.user);
  if (!bills.length) return ctx.reply('🔁 No bills yet. Add one like this: *bill netflix 199 monthly on the 5th*. I will remind you the day before.');
  const line = b => [
    `${categoryEmoji(b.category, ctx.custom)} *${b.merchant}*: ${formatMoney(b.amount, b.currency)} ${rhythm(b)}`,
    `${toYmd(b.nextDue) < today ? 'was due' : 'due'} ${relativeDay(b.nextDue, today, { inline: true })}`,
    b.paidSoFar > 0 && `${formatMoney(toPay(b), b.currency)} still to pay`,
    b.remaining && `${plural(b.remaining, 'payment')} left`,
  ].filter(Boolean).join(', ');
  const out = bills.filter(b => b.type === 'expense');
  const income = bills.filter(b => b.type === 'income');
  const month = out.reduce((n, b) => n + monthlyCost(b), 0);
  const week = dueBetween(out, today, addDays(today, 7));
  return ctx.reply([
    `🔁 *Bills: ${money(ctx, month, 0)} a month*`,
    out.map(line).join('\n'),
    income.length && `💰 *Regular income*\n${income.map(line).join('\n')}`,
    week.length && `Due in the next 7 days: *${money(ctx, week.reduce((n, d) => n + d.homeAmount, 0), 0)}*`,
    '_Send *paid netflix*, *skip netflix* or *stop netflix*._',
  ].filter(Boolean).join('\n\n'));
}

async function addBill(ctx, text) {
  const parsed = parseQuickAdd(text, { today: ctx.today, custom: ctx.custom, asBill: true });
  if (!parsed || parsed.length !== 1 || !parsed[0].merchant) return ctx.reply('Tell me the name, the amount and when. For example: *bill netflix 199 monthly on the 5th*');
  const { bill, note, buttons } = await saveBill(ctx, parsed[0]);
  // Instalments: kept here for as long as saveBill does not store them itself.
  const { remaining } = parsed[0].recurring;
  if (remaining && bill.remaining !== remaining) await updateRecurring(ctx.user, bill.id, { remaining });
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill.earlier }] });
  return ctx.reply(remaining && !/stops after/.test(note) ? `${note}\nIt stops after ${remaining} payments.` : note, buttons);
}

/** Log a payment for each of these bills. Also used by the buttons. */
export async function payBills(ctx, bills, { amount, currency, date = ctx.today } = {}) {
  await saveEntries(ctx, bills.map(bill => ({
    type: bill.type, amount: amount ?? toPay(bill), currency: currency || bill.currency, merchant: bill.merchant,
    category: bill.category, categoryIsExplicit: true, paymentMethod: bill.paymentMethod, date, bill,
  })));
}

async function paid(ctx, text) {
  if (looksLikeQuestion(text)) return false;
  const { date, rest } = extractDate(text, ctx.today);
  const amount = extractAmount(rest);
  const name = clean(amount ? amount.rest : rest).replace(/^(?:the|my|for)\s+|\s+(?:bill|debit order|subscription|for|of)$/gi, '');
  const bill = name && await findRecurring(ctx.user, name).catch(err => {
    // Several with that name: the amount may tell which.
    const fitting = err.bills?.filter(b => [b.amount, toPay(b)].includes(amount?.amount));
    if (fitting?.length === 1) return fitting[0];
    throw err;
  });
  // "paid gym 500" may be for "Gym membership", but "paid gym shoes 500" is not for "Gym".
  if (!bill || !`${merchantKey(bill.merchant)} `.startsWith(`${merchantKey(name)} `)) return false;
  if (!amount && bill.lastPaidAt && toYmd(bill.lastPaidAt) === (date || ctx.today)) {
    return ctx.reply(`👍 You already logged ${bill.merchant} for ${relativeDay(bill.lastPaidAt, ctx.today, { inline: true })}. Send *paid ${bill.merchant.toLowerCase()} ${bill.amount}* to log it again.`);
  }
  return payBills(ctx, [bill], { amount: amount?.amount, date: date || ctx.today });
}

/** "gym is now 650", "change netflix to 229": a tracked bill gets a new amount. */
async function changeBill(ctx, name, text) {
  const amount = extractAmount(text);
  const bill = amount && !amount.rest && await findRecurring(ctx.user, clean(name).replace(/^(?:the|my)\s+|\s+(?:bill|subscription|debit order)$/gi, ''));
  if (!bill) return false;
  const updated = await updateRecurring(ctx.user, bill.id, { amount: amount.amount });
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  return ctx.reply(`🔁 *${updated.merchant}* is now ${formatMoney(updated.amount, updated.currency)} ${updated.frequency} (was ${formatMoney(bill.amount, bill.currency)}).`);
}

async function skipBill(ctx, name) {
  const bill = await findRecurring(ctx.user, name);
  if (!bill) return false;
  const next = await skipRecurring(ctx.user, bill.id);
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  return ctx.reply(`⏭️ Skipped ${bill.merchant}. Next one: ${formatDay(next.nextDue, { today: ctx.today })}.`);
}

async function stopBill(ctx, name) {
  const amount = extractAmount(name);
  const bill = await findRecurring(ctx.user, clean(amount ? amount.rest : name).replace(/^(?:the|my)\s+|\s+(?:bill|subscription|debit order|membership|contract)$/gi, ''));
  if (!bill) return false;
  // "cancel gym membership 300" may also be a fee that was paid, so it asks first.
  if (amount) {
    return ctx.reply(`Stop tracking *${bill.merchant}* (${formatMoney(bill.amount, bill.currency)} ${bill.frequency})?\nIf the ${money(ctx, amount.amount)} is something you paid, send it like *${bill.merchant.toLowerCase()} fee ${amount.amount}*.`, [
      { id: `cmd:stop ${bill.merchant}`.slice(0, 200), title: '🛑 Stop it' }, { id: 'cmd:bills', title: 'Keep it' },
    ]);
  }
  await updateRecurring(ctx.user, bill.id, { active: false });
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill }] });
  const saving = bill.category === 'subscriptions' ? ` If you cancelled it, that saves ${money(ctx, monthlyCost(bill) * 12, 0)} a year.` : '';
  return ctx.reply(`🛑 Stopped tracking ${bill.merchant}.${saving} Past payments stay.`);
}

/** "delete coffee", "remove 45": show the latest one and ask, because names and amounts are easily mixed up. */
async function deleteByName(ctx, name) {
  const amount = /^(?:r\s?)?\d[\d\s.,]*$/i.test(name) ? extractAmount(name)?.amount : null;
  const key = merchantKey(name.replace(/^(?:the|my)\s+(?:last\s+)?|\s+one$/gi, ''));
  if (!key && !amount) return false;
  const recentOnes = await prisma.receipt.findMany({ where: { userId: ctx.user.id }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 200 });
  const entry = amount
    ? recentOnes.find(e => Math.abs(e.total) === amount)
    : recentOnes.find(e => merchantKey(e.merchant) === key) || recentOnes.find(e => merchantKey(e.merchant).includes(key))
      || recentOnes.find(e => e.note && merchantKey(e.note) === key); // "delete lunch" for "lunch at Nando's"
  if (!entry) return amount ? ctx.reply(`I could not find an entry of ${money(ctx, amount)}. Send *recent* to see the latest ones.`) : stopBill(ctx, name);
  return ctx.reply(`Delete this one?\n${entryLine(entry, ctx.user, ctx.today, ctx.custom)}`, [
    { id: `ed:${entry.id}:delete`, title: '🗑️ Delete' }, { id: `edit:${entry.id}`, title: '✏️ Edit instead' },
  ]);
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

// ── Goals ────────────────────────────────────────────────────────────────────

const goalLine = (ctx, g) => [
  `${g.completedAt ? '🎉' : '🐖'} *${g.name}*: ${money(ctx, g.saved, 0)} of ${money(ctx, g.target, 0)} (${g.percent}%)`,
  bar(g.percent),
  g.perMonth && `${money(ctx, g.perMonth, 0)} a month to get there by ${formatDay(g.deadline)}`,
  g.overdue && `The date was ${formatDay(g.deadline)}`,
].filter(Boolean).join('\n');

async function showGoals(ctx) {
  const goals = await listGoals(ctx.user, ctx.today);
  if (!goals.length) return ctx.reply('🐖 No savings goals yet. Start one like this: *goal holiday 10000 by december*');
  return ctx.reply(`🐖 *Goals*\n\n${goals.map(g => goalLine(ctx, g)).join('\n\n')}\n\n_Add to one with *save 500 ${goals[0].name.toLowerCase()}*._`);
}

async function goal(ctx, text) {
  const by = text.match(/\s+(?:by|before|until|in)\s+(.+)$/i);
  const deadline = by ? goalDeadline(by[1], ctx.today) : null;
  const amount = extractAmount(deadline ? text.slice(0, by.index) : text);
  const name = clean(amount?.rest).replace(/^(?:(?:for|a|an|my|of|the)\s+)+|\s+(?:for|of)$/gi, '');
  if (!amount || !name) {
    const existing = amount ? null : await findGoal(ctx.user, text);
    if (existing) return showGoals(ctx);
    return ctx.reply('Tell me what for and how much. For example: *goal holiday 10000 by december*');
  }
  const known = await findGoal(ctx.user, name, { exact: true });
  const saved = await createGoal(ctx.user, { name: name.charAt(0).toUpperCase() + name.slice(1), target: amount.amount, ...(deadline && { deadline }) });
  await (known ? ctx.done('final', { text: `Send *goal ${name} ${known.target}* to set it back.`, redo: true }) : ctx.done('goal', { id: saved.id }));
  const [status] = (await listGoals(ctx.user, ctx.today)).filter(g => g.id === saved.id);
  return ctx.reply(`🎯 *Goal set*\n${goalLine(ctx, status)}\n\n_Add to it with *save 500 ${saved.name.toLowerCase()}*._`);
}

/** Put money into a goal, or take it out. `loose` wording ("put 200 petrol") only counts when the goal exists. */
async function save(ctx, text, sign = 1, loose = false) {
  const amount = extractAmount(text);
  if (!amount) return false;
  const said = clean(amount.rest);
  const name = said.replace(/^(?:for|to|towards|into|in|from|my|the)\s+/gi, '').replace(/^(?:my|the|a)\s+/i, '');
  const goals = await listGoals(ctx.user, ctx.today);
  const target = name ? await findGoal(ctx.user, name) : (goals.filter(g => !g.completedAt).length === 1 ? goals[0] : null);
  if (!target) {
    // "saved 200 on groceries" and "save 20% at Checkers" are about a bargain, not a goal.
    if (sign < 0 || /^(?:on|at|by|with|when|if|using|a|per|every|each)\b/i.test(said) || /%/.test(text)) return false;
    if (loose && !/^(?:in|into|towards|to|aside)\b/i.test(said)) return false;
    if (!name) return ctx.reply(goals.length ? `Which goal? For example *save ${amount.amount} ${goals[0].name.toLowerCase()}*.` : '🐖 You have no savings goal yet. Start one like this: *goal holiday 10000 by december*');
    return ctx.reply(`🐖 There is no goal called "${name}" yet. Start it with *goal ${name} 10000*, then *save ${amount.amount} ${name}* adds to it.`);
  }
  const updated = await contribute(ctx.user, target.id, sign * amount.amount);
  await ctx.done('saving', { id: target.id, amount: sign * amount.amount });
  const [status] = (await listGoals(ctx.user, ctx.today)).filter(g => g.id === target.id);
  return ctx.reply(`${updated.justCompleted ? '🎉 *You reached your goal!*' : `✅ ${sign > 0 ? 'Added' : 'Took out'} ${money(ctx, amount.amount)}`}\n${goalLine(ctx, status)}`);
}

async function dropGoal(ctx, name) {
  const found = await findGoal(ctx.user, name);
  if (!found) return ctx.reply('I could not find that goal. Send *goals* to see them.');
  await deleteGoal(ctx.user, found.id);
  await ctx.done('final');
  return ctx.reply(`🗑️ Removed the goal ${found.name}.`);
}

// ── Splitting and lending ────────────────────────────────────────────────────

// One or two names, or "my brother", "the bank", "my mom's friend".
const NAME = "[\\p{L}][\\p{L}'-]*";
const PERSON = `((?:my|the|our)\\s+${NAME}(?:\\s${NAME})?|${NAME}(?:\\s${NAME})?)`;
const NOT_A_PERSON = /^(?:me|us|i|we|you|a|an|it|him|her|them|some|money|rent|cash|for|back)\b|^(?:my|the|our)(?:\s+(?:money|rent|cash|bill|rest|car))?$/i;

async function owed(ctx) {
  const people = await openDebts(ctx.user);
  if (!people.length) return ctx.reply('🤝 Nobody owes anybody. Reply *split with Sam* to an expense, or send *lent Sam 200*.');
  const line = p => (p.amount > 0 ? `• *${p.person}* owes you ${money(ctx, p.amount)}` : p.amount < 0 ? `• You owe *${p.person}* ${money(ctx, -p.amount)}` : `• You and *${p.person}* are even`);
  const net = round2(people.reduce((n, p) => n + p.amount, 0));
  return ctx.reply(`🤝 *Who owes what*\n\n${people.map(line).join('\n')}\n\n${net >= 0 ? `Together you get back ${money(ctx, net)}` : `Together you still owe ${money(ctx, -net)}`}\n_Send *settle ${people[0].person}* once it is paid._`);
}

async function debt(ctx, person, text, sign) {
  const amount = extractAmount(text);
  if (!amount || !person || NOT_A_PERSON.test(person)) return false;
  const note = clean(amount.rest).replace(/^for\s+/i, '');
  const created = await addDebt(ctx.user, { person, amount: sign * amount.amount, note });
  await ctx.done('debt', { id: created.id });
  const total = (await openDebts(ctx.user)).find(p => p.person.toLowerCase() === created.person.toLowerCase())?.amount || 0;
  return ctx.reply(`🤝 Noted${note ? `: ${note}` : ''}. ${total > 0 ? `${created.person} owes you *${money(ctx, total)}*.` : total < 0 ? `You owe ${created.person} *${money(ctx, -total)}*.` : `You and ${created.person} are even.`}`);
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
  const open = (await openDebts(ctx.user)).find(p => p.person.toLowerCase() === name.toLowerCase());
  if (!open || (direction && Math.sign(open.amount) !== direction)) return false;
  const result = await settleDebt(ctx.user, name, extractAmount(text)?.amount);
  await ctx.done('settle', { person: result.person, ids: result.ids, added: result.added });
  return ctx.reply(result.left ? `✅ Noted ${money(ctx, result.settled)}. Still open with ${result.person}: ${money(ctx, result.left)}.` : `✅ All settled with ${result.person} (${money(ctx, result.settled)}).`);
}

/** "Sam paid for lunch 150" could be read two ways, so it shows how to say it. */
function paidForMe(ctx, person, text) {
  if (NOT_A_PERSON.test(person)) return false;
  const amount = extractAmount(text);
  const what = clean(amount ? amount.rest : text);
  const name = person.charAt(0).toUpperCase() + person.slice(1);
  return ctx.reply(`🤝 If ${name} paid for you, send *I owe ${name} ${amount ? amount.amount : '150'}${what ? ` for ${what}` : ''}*.\nIf it was your own money, just send *${what || 'lunch'} ${amount ? amount.amount : '150'}*.`);
}

/** The one expense in "split 300 pizza with Sam". */
function sharedExpense(ctx, what) {
  const parsed = parseQuickAdd(what.replace(/\b(?:the\s+)?bill\b/i, ' '), ctx);
  if (!parsed || parsed.length !== 1) return null;
  const [entry] = parsed;
  entry.merchant ||= 'Shared expense';
  return entry;
}

async function splitNew(ctx, what, names) {
  // "with 2 housemates": a head count, the names come after.
  const others = names.match(/^(\d{1,2})\s+(?:other\s+)?\p{L}+$/u);
  if (others) return splitWays(ctx, what, Number(others[1]) + 1);
  const first = sharedExpense(ctx, what);
  if (!first) return false;
  const people = names.replace(/\s+for\s+(.+)$/i, (_, note) => { first.merchant = first.merchant === 'Shared expense' ? note.charAt(0).toUpperCase() + note.slice(1) : first.merchant; return ''; })
    .split(/\s*(?:,|&|\+|\band\b)\s*/i).map(clean).filter(Boolean);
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

// ── Travel ───────────────────────────────────────────────────────────────────

/** "45km from office to Sandton for client meeting yesterday" */
function parseTrip(input, today, { bare = false } = {}) {
  const { date, rest } = extractDate(input, today);
  const km = rest.match(/(\d+(?:[.,]\d+)?)\s*(?:km|kms|kilomet(?:er|re)s?|k's)\b/i);
  if (!km) return null;
  let text = clean(`${rest.slice(0, km.index)} ${rest.slice(km.index + km[0].length)}`).replace(/\s{2,}/g, ' ');
  // "5km run entry 150" and "10 km taxi 30" are expenses that mention a distance.
  if (bare && /\d/.test(text)) return null;
  const isBusiness = !/\b(?:private|personal)\b/i.test(text);
  text = text.replace(/\b(?:private|personal|business|work|trip|drive|drove|travell?ed)\b/gi, ' ').replace(/\s{2,}/g, ' ').trim();
  const trip = { km: Number(km[1].replace(',', '.')), date: date || today, isBusiness };
  const route = text.match(/^(?:from\s+(.+?)\s+)?to\s+(.+?)(?:\s+(?:for|because|re|about)\s+(.+)|\s*[:,-]\s*(.+))?$/i);
  if (route) {
    trip.origin = clean(route[1]) || null;
    trip.destination = clean(route[2]);
    trip.reason = clean(route[3] || route[4]) || null;
  } else {
    trip.reason = clean(text.replace(/^(?:for|:|-)\s*/i, '')) || null;
  }
  return trip;
}

const RATE_NOTE = 'I do not know the SARS rate for this tax year yet, so this uses the last one.';

async function trip(ctx, text, options) {
  const parsed = parseTrip(text, ctx.today, options);
  if (!parsed) return false;
  const saved = await addTrip(ctx.user, parsed);
  await ctx.done('trip', { id: saved.id });
  const year = await logbook(ctx.user, currentTaxYear(ctx.user));
  const missing = saved.isBusiness && [!saved.origin && 'where from', !saved.destination && 'where to', !saved.reason && 'the reason'].filter(Boolean);
  return ctx.reply([
    `🚗 *${saved.km} km* ${saved.isBusiness ? 'for business' : 'private'} (${relativeDay(saved.date, ctx.today)})`,
    [saved.origin, saved.destination].filter(Boolean).join(' → '),
    saved.reason,
    saved.isBusiness && `Worth ${formatMoney(saved.km * saved.ratePerKm)} at R ${saved.ratePerKm.toFixed(2)} per km. This tax year: ${year.businessKm} km, ${formatMoney(year.claimValue)}.${year.isRateMissing ? ` ${RATE_NOTE}` : ''}`,
    missing?.length && `SARS also wants ${missing.join(' and ')}. For example: *trip 45km from office to Sandton for client meeting*`,
  ].filter(Boolean).join('\n'), [{ id: `trip:del:${saved.id}`, title: '↩️ Undo' }, { id: 'cmd:export logbook', title: '📤 Logbook' }]);
}

async function showLogbook(ctx) {
  const range = currentTaxYear(ctx.user);
  const book = await logbook(ctx.user, range);
  if (!book.trips.length) return ctx.reply('🚗 No trips yet. Send for example *trip 45km from office to Sandton for client meeting*.');
  return ctx.reply([
    `🚗 *Travel logbook, ${taxYearOf(ctx.today)} tax year*`,
    `Business: *${book.businessKm} km*, worth ${formatMoney(book.claimValue)}\nPrivate: ${book.privateKm} km${book.isRateMissing ? `\n${RATE_NOTE}` : ''}`,
    book.trips.slice(-5).reverse().map(t => `• ${formatDay(t.date, { today: ctx.today })}: ${t.km} km${t.destination ? ` to ${t.destination}` : ''}${t.reason ? ` (${t.reason})` : ''}`).join('\n'),
    !book.opening && 'SARS wants your odometer reading on the first and last day of the tax year. Send *odometer 45210*.',
  ].filter(Boolean).join('\n\n'), [{ id: 'cmd:export logbook', title: '📤 Excel' }]);
}

// ── Exports ──────────────────────────────────────────────────────────────────

async function sendExport(ctx, format, text = '') {
  let rest = text;
  if (/\bpdf\b/i.test(rest)) { format = 'pdf'; rest = rest.replace(/\bpdf\b/i, ' '); }
  rest = rest.replace(/\b(?:excel|xlsx|csv|as|to|my|expenses|data|everything|spreadsheet)\b/gi, ' ');
  if (/\b(?:logbook|trips?|travel|mileage)\b/i.test(rest)) {
    const range = currentTaxYear(ctx.user);
    const file = await buildLogbook(ctx.user, { ...range, label: `${taxYearOf(ctx.today)} tax year` });
    return ctx.document({ ...file, caption: `🚗 ${plural(file.count, 'trip')}` });
  }
  const period = periodOf(ctx, rest);
  if (!period) return false;
  const label = period.label === 'this month' ? formatDay(period.start).split(' ').slice(1).join(' ') : period.label;
  const file = await buildExport(ctx.user, format, { ...period, label });
  return ctx.document({ ...file, caption: `📤 ${label}: ${file.count} ${file.count === 1 ? 'entry' : 'entries'}${format === 'xlsx' ? '. The slips themselves are on your dashboard under Reports.' : ''}` });
}

async function tax(ctx, text) {
  const year = Number(text?.match(/20\d{2}/)?.[0]) || taxYearOf(ctx.today) - (/last|previous/i.test(text || '') ? 1 : 0);
  const t = await taxYearOverview(ctx.user, year);
  return ctx.reply([
    `🗂️ *${year} tax year* (1 March ${year - 1} to end February ${year})`,
    [
      `💼 Business: *${money(ctx, t.business.total)}* in ${plural(t.business.count, 'expense')}, VAT ${money(ctx, t.business.vat)}`,
      ...t.others.map(o => `🗂️ ${o.label}: ${money(ctx, o.total)}`),
      t.travel.km > 0 && `🚗 Travel: ${t.travel.km} km, worth ${formatMoney(t.travel.value)}${t.travel.isRateMissing ? `. ${RATE_NOTE}` : ''}`,
    ].filter(Boolean).join('\n'),
    [
      t.withoutSlip && `⚠️ ${t.withoutSlip} of these have no slip attached.`,
      t.withoutInvoice && `⚠️ ${t.withoutInvoice} above ${formatMoney(t.fullInvoiceAbove, 'ZAR', { decimals: 0 })} lack a VAT or invoice number.`,
    ].filter(Boolean).join('\n'),
    'Reply *for work* or *tax medical* to an expense to include it. SARS wants records kept for 5 years.',
  ].filter(Boolean).join('\n\n'), [{ id: `cmd:export tax year ${year}`, title: '📤 Excel' }, { id: `cmd:report tax year ${year}`, title: '📄 PDF' }]);
}

// ── Categories and rules ─────────────────────────────────────────────────────

async function showCategories(ctx) {
  const all = await listCategories(ctx.user.id);
  return ctx.reply(`🏷️ *Categories*\n\n${all.filter(c => c.type === 'expense').map(c => `${c.emoji} ${c.label}${c.custom ? ' (yours)' : ''}`).join('\n')}\n\n_Add your own with *add category kids*._`);
}

async function newCategory(ctx, text) {
  const emoji = text.match(/\p{Extended_Pictographic}(?:\ufe0f|\u200d\p{Extended_Pictographic})*/u)?.[0];
  const created = await addCategory(ctx.user.id, text.replace(emoji || '', ''), { emoji });
  return ctx.reply(`${created.emoji} Added *${categoryLabel(created.name)}*. Use it like this: *${categoryLabel(created.name).toLowerCase()} 200*`);
}

async function dropCategory(ctx, name) {
  const removed = await removeCategory(ctx.user.id, name);
  return ctx.reply(removed
    ? `🗑️ Removed ${categoryLabel(removed.key)}.${removed.moved ? ` ${plural(removed.moved, 'expense')} moved to Other.` : ''}`
    : 'You can only remove categories you added yourself. Send *categories* to see them.');
}

async function addRule(ctx, merchant, name) {
  const category = matchCategory(name, ctx.custom, { exact: true });
  if (!category || isIncomeCategory(category) || clean(merchant).split(' ').length > 5) return false;
  const rule = await learnRule(ctx.user.id, findMerchant(merchant, { isName: true })?.name || merchant.charAt(0).toUpperCase() + merchant.slice(1), category);
  if (!rule) return false;
  const count = await applyRuleToPast(ctx.user.id, rule);
  await ctx.done('final', { text: `Send *forget ${rule.merchant}* to drop that rule.` });
  return ctx.reply(`🧠 Got it: *${rule.merchant}* is always ${categoryLabel(category)}.${count ? ` I also moved ${plural(count, 'older expense')}.` : ''}`);
}

async function showRules(ctx) {
  const rules = await listRules(ctx.user.id);
  return ctx.reply(rules.length
    ? `🧠 *What I learned*\n\n${rules.map(r => `• ${r.merchant} → ${categoryLabel(r.category)}`).join('\n')}\n\n_Forget one with *forget ${rules[0].merchant}*._`
    : '🧠 No rules yet. Correct a category and I will remember it, or send *uber is always transport*.');
}

async function forget(ctx, name) {
  const rule = (await listRules(ctx.user.id)).find(r => r.match === merchantKey(name));
  if (!rule) return false;
  await deleteRule(ctx.user.id, rule.id);
  return ctx.reply(`👍 Forgot the rule for ${rule.merchant}.`);
}

// ── Household ────────────────────────────────────────────────────────────────

function inviteText(household) {
  return `Ask them to send me this: *join ${household.inviteCode}*\nPeople who are new here also need the admin's approval first.`;
}

async function household(ctx) {
  const home = await getHousehold(ctx.user);
  if (!home) return ctx.reply('👪 Share expenses and budgets with your family or housemates. Start with *create household*, or send *join CODE* if someone invited you.');
  const range = currentMonth(ctx.today);
  const entries = await loadEntries(ctx.user, { start: range.start, end: range.end, view: 'home' });
  const shared = entries.filter(e => e.type === 'expense');
  const line = m => `• ${memberName(m)}${m.id === ctx.user.id ? ' (you)' : ''}: ${money(ctx, totals(shared.filter(e => e.userId === m.id)).spent)}`;
  return ctx.reply(`👪 *${home.name}* this month: ${money(ctx, totals(shared).spent)}\n${home.members.map(line).join('\n')}\n\n*Invite someone*\n${inviteText(home)}\n\n_Mark something as *private* to keep it to yourself. *leave household* stops sharing._`);
}

async function join(ctx, code) {
  const home = await joinHousehold(ctx.user, code);
  return ctx.reply(`👪 You joined *${home.name}*. What you log from now on is shared; what you logged before stays yours. Reply *private* to keep something to yourself.`);
}

// ── Settings and data ────────────────────────────────────────────────────────

async function settingsText(ctx) {
  const { user } = ctx;
  return ctx.reply(`⚙️ *Settings*

Currency: *${user.currency}* (change with *currency USD*)
Time zone: *${user.timezone}*
Income: *${user.monthlyIncome ? money(ctx, user.monthlyIncome, 0) : 'not set'}* (*my income is 25000*)
Weekly and monthly summary: *${user.summaries ? 'on' : 'off'}* (*${user.summaries ? 'stop' : 'start'} summary*)
Reminders: *${user.reminders ? 'on' : 'off'}* (*${user.reminders ? 'stop' : 'start'} reminders*)

*reset link* makes a new dashboard link and stops the old one.
*my data* sends you a copy of everything. *delete my data* erases it.`);
}

const update = (ctx, data) => prisma.user.update({ where: { id: ctx.user.id }, data });
const NOT_A_NAME = /^(?:later|maybe|back|now|soon|today|tonight|tomorrow|please|pls|when|if|asap|on|at|after|before|in|a|an|the|crazy|old|stupid|lazy)\b|\b(?:later|please|back|asap|tomorrow|tonight)$/i;

async function setIncome(ctx, text) {
  const amount = extractAmount(text);
  if (!amount) return false;
  await update(ctx, { monthlyIncome: amount.amount });
  ctx.user.monthlyIncome = amount.amount;
  return ctx.reply(`💰 Monthly income set to *${money(ctx, amount.amount, 0)}*. Send *left* to see what you can still spend.`);
}

async function myData(ctx) {
  const file = await buildExport(ctx.user, 'xlsx', { start: fromYmd('1990-01-01'), end: fromYmd('2100-01-01'), label: 'all my data' }, { view: 'me' })
    .catch(err => { if (err.code === 'EMPTY') return null; throw err; });
  if (!file) return ctx.reply('There is nothing stored apart from your number and settings.');
  return ctx.document({ ...file, mimeType: MIME.xlsx, caption: '🗂️ Everything you logged. For the slips and all other data, open your dashboard: Settings, Your data.' });
}

async function priceOf(ctx, item) {
  const lines = await priceHistory(ctx.user, item);
  if (!lines.length) return ctx.reply(`🏷️ I haven't seen "${item}" on a slip yet. Prices come from the slips you send me.`);
  const own = lines.filter(l => l.currency === ctx.user.currency);
  const shown = own.length ? own : lines;
  const best = [...shown].sort((a, b) => a.price - b.price)[0];
  return ctx.reply(`🏷️ *${item}*, ${lines.length}× on your slips\nLowest: *${formatMoney(best.price, best.currency)}* at ${best.merchant} (${formatDay(best.date, { today: ctx.today })})\n\n${shown.slice(0, 8).map(l => `• ${formatMoney(l.price, l.currency)}: ${l.name}, ${l.merchant} (${formatDay(l.date, { today: ctx.today })})`).join('\n')}`);
}

async function warranties(ctx) {
  const entries = await prisma.receipt.findMany({
    where: { userId: ctx.user.id, OR: [{ warrantyUntil: { gte: fromYmd(ctx.today) } }, { returnBy: { gte: fromYmd(ctx.today) } }] }, orderBy: { warrantyUntil: 'asc' }, take: 20,
  });
  if (!entries.length) return ctx.reply('🛠️ No warranties yet. Reply *warranty 2 years* to a slip and I will remind you before it ends.');
  return ctx.reply(`🛠️ *Warranties and returns*\n\n${entries.map(e => `• *${e.merchant}* (${formatMoney(e.total, e.currency)}): ${[e.warrantyUntil && `warranty until ${formatDay(e.warrantyUntil)}`, e.returnBy && toYmd(e.returnBy) >= ctx.today && `return by ${formatDay(e.returnBy, { today: ctx.today })}`].filter(Boolean).join(', ')}`).join('\n')}`);
}

async function topShops(ctx) {
  const range = currentMonth(ctx.today);
  const shops = byMerchant(await loadEntries(ctx.user, { start: range.start, end: range.end })).slice(0, 10);
  if (!shops.length) return ctx.reply('Nothing logged this month yet.');
  return ctx.reply(`🏪 *Where your money went this month*\n\n${shops.map((s, i) => `${i + 1}. ${s.label}: ${money(ctx, s.total)} (${s.count}×)`).join('\n')}`);
}

// ── The list ─────────────────────────────────────────────────────────────────

const COMMANDS = [
  [/^(?:hi|hello|hey|hallo|start|menu|sawubona|molo|howzit)$/i, ctx => ctx.list(`👋 Hi${ctx.user.name ? ` ${ctx.user.name}` : ''}! Tell me what you spent (*coffee 45*), send a slip, or pick something here.`, 'Menu', HELP_MENU)],
  [/^(?:help|commands|\?|hulp)$/i, ctx => ctx.reply(helpText())],
  [/^(?:thanks|thank you|thx|ta|dankie|ok|okay|cool|nice|great|perfect|👍|🙏)$/i, () => true], // no reply needed

  [/^(?:(my)\s+)?(?:summary|overview|totals?|opsomming)(?:\s+(?:for\s+|of\s+)?(.+))?$/i, (ctx, m) => {
    const period = periodOf(ctx, m[2]);
    return period ? summary(ctx, period, m[1] ? 'me' : undefined) : false;
  }],
  [/^(?:recent|latest|last)(?:\s+(\d{1,2}))?$/i, (ctx, m) => recent(ctx, Number(m[1]) || 5)],
  [/^(?:search|find|soek)\s+(.+)$/i, (ctx, m) => search(ctx, clean(m[1]))],
  [/^compare(?:\s+(.+))?$/i, (ctx, m) => compare(ctx, m[1])],
  [/^(?:left|what'?s left|left to spend|safe to spend|how much (?:can i (?:still )?spend|(?:money )?do i (?:still )?have(?: left)?|(?:is )?left|money is left)|can i still spend|(?:what'?s |what is )?my balance|balance)\??$/i, left],
  [/^(?:(?:am i|are we)(?: still)? on track|on track|how (?:am i|are we) doing|forecast)\??$/i, onTrack],
  [/^(?:insights?|tips?)$/i, showInsights],
  [/^(?:top|shops|top shops|merchants)$/i, topShops],
  [/^(?:review|check|to check)$/i, ctx => showReview(ctx)],

  [/^budgets?$/i, ctx => showBudgets(ctx)],
  [/^(?:remove|delete|stop|clear|cancel)\s+(?:(.+?)\s+budget|budget\s+(?:for\s+)?(.+))$/i, (ctx, m) => dropBudget(ctx, m[1] || m[2])],
  [/^(?:set\s+)?(?:a\s+)?(?:(my|personal)\s+)?budget\s+(.+)$/i, (ctx, m) => budget(ctx, `${m[1] || ''} ${m[2]}`.trim())],
  [/^(?:set\s+)?((?:my\s+)?[\p{L} &-]+?)\s+budget\s+(?:to\s+|of\s+|is\s+)?(\S.*)$/iu, (ctx, m) => (extractAmount(m[2]) ? budget(ctx, `${m[1]} ${m[2]}`) : false)],

  [/^(?:bills?|subscriptions?|subs|recurring|debit orders?)$/i, showBills],
  [/^(?:add\s+)?(?:a\s+)?(?:bill|subscription|debit order|recurring)\s*:?\s+(.+)$/i, (ctx, m) => addBill(ctx, m[1])],
  [/^remind me to pay\s+(.+)$/i, (ctx, m) => addBill(ctx, m[1])],
  [/^(?:i\s+)?paid\s+(?:the\s+|my\s+)?(.+)$/i, (ctx, m) => paid(ctx, m[1])],
  [/^(?:the\s+|my\s+)?([\p{L} '&-]{2,40}?)\s+(?:is\s+)?paid$/iu, (ctx, m) => paid(ctx, m[1])],
  [/^(?:change|update|set)\s+(?:the\s+|my\s+)?(.+?)\s+to\s+(\S*\d.*)$/i, (ctx, m) => changeBill(ctx, m[1], m[2])],
  [/^(?:the\s+|my\s+)?(.+?)\s+(?:is\s+now|now\s+costs|went\s+up\s+to|goes\s+up\s+to|increased\s+to|went\s+down\s+to)\s+(\S*\d.*)$/i, (ctx, m) => changeBill(ctx, m[1], m[2])],
  [/^skip\s+(?:the\s+)?(.+)$/i, (ctx, m) => skipBill(ctx, m[1])],
  [/^auto(?:[ -]?log)?\s+(.+)$/i, (ctx, m) => autoBill(ctx, m[1])],

  [/^(?:goals?|how much have i saved(?: so far| up)?)\??$/i, showGoals],
  [/^(?:remove|delete|cancel|stop)\s+(?:goal\s+(.+)|(.+?)\s+goal)$/i, (ctx, m) => dropGoal(ctx, m[1] || m[2])],
  [/^(?:new\s+|add\s+|set\s+)?(?:a\s+)?(?:savings?\s+)?goal\s*:?\s+(.+)$/i, (ctx, m) => goal(ctx, m[1])],
  // Plans are goals and budgets, not spending: "i want to save 10000 for a holiday by december".
  [/^(?:i\s+)?(?:want|would like|need|plan|hope|am trying|'m trying)\s+to\s+save\s+(?:up\s+)?(.*\d.*)$/i, (ctx, m) => goal(ctx, m[1])],
  [/^(?:i\s+am\s+|i'm\s+)?saving\s+(?:up\s+)?for\s+(.*\d.*)$/i, (ctx, m) => goal(ctx, m[1])],
  [/^(?:limit|cap)\s+(?:my\s+)?(.+?)\s+(?:to|at)\s+(\S*\d.*)$/i, (ctx, m) => budget(ctx, `${m[1]} ${m[2]}`)],
  [/^(?:i\s+)?(?:want|would like|need|plan|am trying|'m trying)\s+to\s+spend\s+(?:a\s+)?(?:max(?:imum)?|at\s+most|no\s+more\s+than|only|less\s+than|under)?\s*(?:of\s+)?(\S*\d\S*(?:\s\d{3})*)\s+(?:on|for)\s+(.+)$/i, (ctx, m) => budget(ctx, `${m[2]} ${m[1]}`)],
  [/^(?:save|saved)\s+(.+)$/i, (ctx, m) => save(ctx, m[1])],
  [/^put\s+(.+)$/i, (ctx, m) => save(ctx, m[1], 1, true)],
  [/^add\s+(.*\d.*?)\s+to\s+(.+)$/i, (ctx, m) => save(ctx, `${m[1]} ${m[2]}`, 1, true)],
  [/^(?:withdraw|take|took)\s+(.+?)\s+(?:out\s+)?(?:of|from)\s+(.+)$/i, (ctx, m) => save(ctx, `${m[1]} ${m[2]}`, -1)],

  [/^(?:owed|debts?|ious?|who owes(?: me| what)?|(?:what|how much) do i owe(?: \S+){0,3}|(?:how much |what )?(?:does|do) \S+(?: \S+)? owe (?:me|us)|do i owe(?: \S+){0,3})\??$/i, owed],
  [new RegExp(`^(?:i\\s+)?(?:lent|loaned|borrowed out)\\s+${PERSON}\\s+(.*\\d.*)$`, 'iu'), (ctx, m) => debt(ctx, m[1], m[2], 1)],
  [new RegExp(`^(?:i\\s+)?(?:lent|loaned)\\s+(\\S*\\d\\S*(?:\\s\\d{3})*)\\s+to\\s+${PERSON}(?:\\s+(for\\s.+))?$`, 'iu'), (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, 1)],
  [new RegExp(`^${PERSON}\\s+owes\\s+me\\s+(.+)$`, 'iu'), (ctx, m) => debt(ctx, m[1], m[2], 1)],
  [new RegExp(`^(?:i\\s+)?borrowed\\s+(\\S*\\d\\S*(?:\\s\\d{3})*)\\s+from\\s+${PERSON}(?:\\s+(for\\s.+))?$`, 'iu'), (ctx, m) => debt(ctx, m[2], `${m[1]} ${m[3] || ''}`, -1)],
  [new RegExp(`^i\\s+owe\\s+${PERSON}\\s+(.+)$`, 'iu'), (ctx, m) => debt(ctx, m[1], m[2], -1)],
  [new RegExp(`^(?:settle|settled)(?:\\s+(?:up\\s+)?(?:with\\s+)?)${PERSON}(?:\\s+(.*\\d.*))?$`, 'iu'), async (ctx, m) => (await settle(ctx, m[1], m[2])) || ctx.reply(`There is nothing open with ${m[1]}. Send *owed* to see the list.`)],
  [new RegExp(`^${PERSON}\\s+paid\\s+for\\s+(.*\\d.*)$`, 'iu'), (ctx, m) => paidForMe(ctx, m[1], m[2])],
  [new RegExp(`^${PERSON}\\s+(?:paid|repaid|returned|gave|sent)(?:\\s+me)?(?:\\s+back)?(?:\\s+the)?(?:\\s+(.*\\d.*?))?(?:\\s+back)?$`, 'iu'), (ctx, m) => settle(ctx, m[1], m[2], 1)],
  [new RegExp(`^(?:i\\s+)?got\\s+(?:my\\s+|the\\s+)?(.*\\d.*?)\\s+back\\s+from\\s+${PERSON}$`, 'iu'), (ctx, m) => settle(ctx, m[2], m[1], 1)],
  [new RegExp(`^(?:i\\s+)?(?:paid|repaid|gave)(?:\\s+back)?\\s+${PERSON}(?:\\s+back)?(?:\\s+(?:his|her|their|the))?(?:\\s+(.*\\d.*))?$`, 'iu'), (ctx, m) => settle(ctx, m[1].replace(/\s+back$/i, ''), m[2], -1)],
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(?:with|between me and|between)\s+(.+)$/i, (ctx, m) => (/^\d{1,2}\s*ways?$/i.test(m[1]) ? false : splitNew(ctx, m[1], m[2]))],
  [/^(.*\d.*?)\s+split\s+with\s+(.+)$/i, (ctx, m) => splitNew(ctx, m[1], m[2])],

  [/^((?:(?:private|personal|business|work)\s+)?(?:trip|drove|drive|travell?ed)\s*:?\s+.+)$/i, (ctx, m) => trip(ctx, m[1])],
  [/^(\d+(?:[.,]\d+)?\s*km\b.*)$/i, (ctx, m) => trip(ctx, m[1], { bare: true })],
  [/^(?:trips|logbook|log ?book|mileage|travel logbook)$/i, showLogbook],
  [/^odo(?:meter)?\s*(?:is|reading)?\s*:?\s*([\d\s.,]+)(?:\s*km)?(?:\s+(?:on\s+)?(.+))?$/i, async (ctx, m) => {
    const date = m[2] ? extractDate(m[2], ctx.today).date : ctx.today;
    const saved = await recordOdometer(ctx.user, m[1].replace(/[\s,]/g, ''), date || ctx.today);
    return ctx.reply(`🚗 Odometer noted: *${saved.reading.toLocaleString('en-US')} km* on ${formatDay(saved.date)}.`);
  }],

  [/^(?:export|excel|spreadsheet|download)(?:\s+(.+))?$/i, (ctx, m) => sendExport(ctx, 'xlsx', m[1])],
  [/^(?:report|pdf)(?:\s+(.+))?$/i, (ctx, m) => sendExport(ctx, 'pdf', m[1])],
  [/^(?:tax|sars|vat)(?:\s+(?:year|report|summary))?(?:\s+(?:for\s+)?((?:last|previous|this)(?:\s+year)?|20\d{2}))?$/i, (ctx, m) => tax(ctx, m[1])],

  [/^categories$/i, showCategories],
  [/^(?:add|new|create)\s+category\s+(.+)$/i, (ctx, m) => newCategory(ctx, m[1])],
  [/^(?:remove|delete)\s+category\s+(.+)$/i, (ctx, m) => dropCategory(ctx, m[1])],
  [/^rules?$/i, showRules],
  [/^(.+?)\s+(?:is|are|goes|go)\s+always\s+(?:in\s+|under\s+|to\s+)?(.+)$/i, (ctx, m) => addRule(ctx, m[1], m[2])],
  [/^always\s+(?:file\s+|put\s+)?(.+?)\s+(?:as|under|in)\s+(.+)$/i, (ctx, m) => addRule(ctx, m[1], m[2])],
  [/^forget\s+(?:(?:the\s+)?rule\s+(?:for\s+)?)?(.+)$/i, (ctx, m) => forget(ctx, m[1])],

  [/^(?:household|family|share|members)$/i, household],
  [/^(?:create|start|new)\s+(?:a\s+)?(?:household|family)(?:\s+(.+))?$/i, async (ctx, m) => {
    const home = await createHousehold(ctx.user, m[1]);
    return ctx.reply(`👪 *${home.name}* is ready. What you log from now on is shared with everyone in it.\n\n${inviteText(home)}`);
  }],
  [/^join\s+([a-z0-9]{8})$/i, (ctx, m) => join(ctx, m[1])],
  [/^leave\s+(?:the\s+|my\s+)?(?:household|family)$/i, async ctx => {
    const home = await leaveHousehold(ctx.user);
    return ctx.reply(`👋 You left ${home.name}. Your own expenses came with you and are no longer shared.`);
  }],

  [/^prices?\s+(?:of\s+|for\s+)?(.+)$/i, (ctx, m) => (extractAmount(m[1]) ? false : priceOf(ctx, clean(m[1])))],
  [/^(?:warranty|warranties|returns)$/i, warranties],
  [/^import$/i, ctx => ctx.reply('📥 Send me your bank statement here as a *PDF* or *CSV* file, or upload it on your dashboard. I show you what I found before anything is saved.')],

  [/^(?:dashboard|link|website|web)$/i, ctx => ctx.link('🌐 Your private dashboard. Anyone with this link can see your expenses, so keep it to yourself.', 'Open dashboard', dashboardUrl(ctx.user))],
  [/^(?:reset|new|change)\s+(?:dashboard\s+)?link$/i, async ctx => {
    const user = await resetToken(ctx.user);
    return ctx.link('🔒 Here is your new dashboard link. The old one no longer works.', 'Open dashboard', dashboardUrl(user));
  }],
  [/^settings$/i, settingsText],
  [/^(?:(?:my|expected|monthly)\s+)+(?:income|salary|pay)\s*(?:is|=|:)?\s*(.+)$/i, (ctx, m) => setIncome(ctx, m[1])],
  [/^(?:income|salary)\s+is\s+(.+)$/i, (ctx, m) => setIncome(ctx, m[1])],
  [/^i\s+(?:earn|make|get paid)\s+(\S*\d.*?)\s+(?:a|per|every|each)\s+month$/i, (ctx, m) => setIncome(ctx, m[1])],
  [/^(?:set\s+|change\s+)?currency\s+(?:to\s+)?([a-z]{3})$/i, async (ctx, m) => {
    const user = await changeCurrency(ctx.user, m[1]);
    return ctx.reply(`💱 Everything is now shown in *${user.currency}*, converted at the rate on each day.\nYour income, budgets, goals and what people owe went over at today's rate, so give them a look: *budgets*, *goals*, *settings*.`);
  }],
  [/^(?:set\s+)?time ?zone\s+([a-z]+\/[a-z_/-]+)$/i, async (ctx, m) => {
    try { new Intl.DateTimeFormat('en', { timeZone: m[1] }); } catch { return ctx.reply('I don\'t know that time zone. Use a name such as *Africa/Johannesburg*.'); }
    await update(ctx, { timezone: m[1] });
    return ctx.reply(`🕐 Time zone set to *${m[1]}*.`);
  }],
  [/^(stop|start)\s+(?:the\s+)?(?:weekly\s+|monthly\s+)?summar(?:y|ies)$/i, async (ctx, m) => {
    const on = m[1].toLowerCase() === 'start';
    await update(ctx, { summaries: on });
    return ctx.reply(on ? '📊 Summaries are on: every Monday and on the 1st.' : '🔕 No more summaries. Send *start summary* to get them back.');
  }],
  [/^(stop|start)\s+reminders?$/i, async (ctx, m) => {
    const on = m[1].toLowerCase() === 'start';
    await update(ctx, { reminders: on });
    return ctx.reply(on ? '🔔 Reminders are on.' : '🔕 No more reminders. Send *start reminders* to get them back.');
  }],
  [/^stop$/i, async ctx => {
    await update(ctx, { reminders: false, summaries: false });
    return ctx.reply('🔕 I will only answer when you write to me. Send *start summary* or *start reminders* to change that.');
  }],
  // Only a name fits here: "call me on 082…" and "call me later" are not one.
  [new RegExp(`^(?:my name is|call me)\\s+(${NAME}(?:\\s${NAME})?)$`, 'iu'), async (ctx, m) => {
    if (/^call me\b/i.test(m[0]) && NOT_A_NAME.test(m[1])) return false;
    await update(ctx, { name: clean(m[1]).slice(0, 40) });
    return ctx.reply(`👋 Nice to meet you, ${clean(m[1]).slice(0, 40)}.`);
  }],
  [/^(?:export\s+)?(?:my data|all my data)$/i, myData],
  [/^(?:delete|erase|remove)\s+(?:all\s+)?my\s+(?:data|account)$|^forget me$/i, async ctx => {
    await setSession(ctx.user.phone, 'wipe');
    return ctx.reply('⚠️ This erases *everything*: all expenses, slips, budgets, goals and your account. It cannot be undone.\n\nSend *my data* first if you want a copy.', [
      { id: 'wipe:yes', title: '🗑️ Erase everything' }, { id: 'wipe:no', title: 'Keep my data' },
    ]);
  }],

  [/^(?:expense|add|new expense|uitgawe)$/i, async ctx => {
    await setSession(ctx.user.phone, 'expense');
    return ctx.reply("💸 What did you spend? Send it in one go, like *lunch at Nando's 120 card*, or just the amount.");
  }],
  [/^cancel$/i, async ctx => {
    await clearSession(ctx.user.phone);
    return ctx.reply('👍 Cancelled.');
  }],

  [/^(?:remove|delete)\s+(.+)$/i, (ctx, m) => deleteByName(ctx, m[1])],
  [/^(?:stop|cancel|unsubscribe(?:\s+from)?)\s+(.+)$/i, async (ctx, m) => (await stopBill(ctx, m[1])) || ctx.reply(`I don't track a bill called "${m[1]}". Send *bills* to see them.`)],

  // A period by itself: "last week", "november", "today"
  [/^.{3,40}$/, (ctx, m) => {
    const period = extractPeriod(/^(?:week|month|year)$/i.test(m[0]) ? `this ${m[0]}` : m[0], ctx.today);
    // "24/7" and "10/10" are not dates here.
    return period && !clean(period.rest) && !/\d{1,2}(?:st|nd|rd|th)\b|^\d{1,2}\/\d{1,2}$/i.test(m[0]) ? summary(ctx, period) : false;
  }],
  // "groceries" or "fuel last month" without an amount: show that category
  // A bare year is an amount here ("groceries 2000"); a year needs "in" to be a period.
  [/^[\p{L} &'-]{3,40}(?:\s(?:in|for|during)\s20\d{2})?$/u, async (ctx, m) => {
    const period = extractPeriod(m[0], ctx.today);
    const category = findCategories(period ? period.rest : m[0], ctx.custom);
    if (!category) return false;
    const hint = 'To log one now, just send the amount, like *45*.';
    const answer = await answerQuestion(ctx.user, { metric: 'total', category, ...(period || { ...currentMonth(ctx.today), hint }) }, ctx);
    // It may also be an expense without its amount, so a number right after it logs one.
    if (!period) await setSession(ctx.user.phone, 'how-much', { what: m[0], asked: answer.endsWith(hint) });
    await ctx.reply(answer);
    return true;
  }],
];

/** Only the patterns, for checks on how fast they are. */
export const COMMAND_PATTERNS = COMMANDS.map(([pattern]) => pattern);

/**
 * Run the command in a message, if there is one.
 * @returns {Promise<boolean>} whether it was handled
 */
export async function runCommand(ctx, input) {
  const text = clean(input).replace(/^\//, '').replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ');
  if (!text || text.length > 200) return false;
  for (const [pattern, handler] of COMMANDS) {
    const match = text.match(pattern);
    if (match && await handler(ctx, match) !== false) return true;
  }
  return false;
}
