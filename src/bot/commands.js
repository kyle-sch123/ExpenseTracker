// Commands people can type. Each entry is [pattern, handler]; the first match
// whose handler does not return false wins, so "paid netflix" can fall through
// to "paid 500 at Engen" when there is no such bill.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { dashboardUrl } from '../config/settings.js';
import { categoryEmoji, categoryLabel, isIncomeCategory, matchCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { formatMoney, round2 } from '../utils/money.js';
import {
  extractPeriod, formatDay, fromYmd, monthRange, taxYearOf, taxYearRange, toYmd,
} from '../utils/dates.js';
import { cut, listOf } from '../utils/text.js';
import {
  byCategory, byMerchant, forecast, insights, leftToSpend, loadEntries, previousPeriod, priceHistory, totals,
} from '../services/analytics.js';
import { budgetName, budgetStatus, describeBudget, removeBudget, setBudget } from '../services/budgets.js';
import { addCategory, listCategories, removeCategory } from '../services/categories.js';
import { setSession } from '../services/conversationState.js';
import { listAccounts, together } from '../services/accounts.js';
import { isCalled, nameKey, openDebts } from '../services/debts.js';
import { changeCurrency } from '../services/expenses.js';
import { MIME, buildExport, buildLogbook } from '../services/exporter.js';
import { contribute, createGoal, deleteGoal, findGoal, listGoals, updateGoal } from '../services/goals.js';
import {
  createHousehold, getHousehold, joinHousehold, memberName,
} from '../services/household.js';
import { leaveHome } from '../services/leaving.js';
import { findRecurring, listRecurring } from '../services/recurring.js';
import { applyRuleToPast, deleteRule, learnRule, listRules } from '../services/rules.js';
import { taxYearOverview } from '../services/tax.js';
import { currentTaxYear } from '../services/trips.js';
import { resetToken, updateUser } from '../services/userService.js';
import { answerQuestion, findCategories } from '../services/questions.js';
import { inOwnMoney, typed } from './amounts.js';
import { PAID_IT, otherSum } from './answers.js';
import { goalDeadline, readName } from './corrections.js';
import { extractAmount, takePrivate } from './quickAdd.js';
import { ACCOUNT_COMMANDS, moved, showAccounts } from './accounts.js';
import { BILL_COMMANDS, paidOrMonthly, salaryIsNow, stopBill } from './bills.js';
import { BACK_COMMANDS } from './bringBack.js';
import { CARD_COMMANDS } from './cards.js';
import { findEachNamed, findNamed, notTheirsNote, showReview } from './entries.js';
import { HELP, HELP_MENU, HELP_TOPIC_MENU, accountLine, clean, entryLines, helpAbout, helpIn, money, plural } from './messages.js';
import { goalKey, readPutAway } from './goals.js';
import { DAYS_A_WEEK, HABIT_COMMANDS, HABIT_LISTS, NUMBERS } from './habits.js';
import { itemsOf } from './headings.js';
import { AFFORD_COMMANDS } from './afford.js';
import { INCOME_COMMANDS } from './income.js';
import { EVERYONE, FULL_NAME, PARTNER } from './names.js';
import { LOOK_UPS } from './lookUps.js';
import { PEOPLE_COMMANDS } from './people.js';
import { nameOfPlace } from './places.js';
import { SHARE_OF_LAST_COMMANDS, SHARING_COMMANDS } from './sharing.js';
import { RATE_NOTE, TRIP_COMMANDS } from './trips.js';
import { askToDelete, askToRemove, replyRemoved } from './undo.js';

const bar = percent => '▓'.repeat(Math.min(10, Math.max(0, Math.round(percent / 10)))) + '░'.repeat(10 - Math.min(10, Math.max(0, Math.round(percent / 10))));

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
  const lines = categories.slice(0, 8).map(c => `${categoryEmoji(c.key, custom)} ${c.label}: ${money(ctx, c.total)}${c.total > 0 ? ` (${c.share}%)` : ''}`);
  if (categories.length > 8) lines.push(`…and ${categories.length - 8} more`);
  const tight = period.label === 'this month' ? budgets.filter(b => b.percent >= 80).slice(0, 3) : [];
  // Not for a whole household: the bills of the others are theirs.
  const isOwn = !user.householdId || view === 'me';
  const running = period.label === 'this month' && isOwn ? forecast(entries.filter(e => toYmd(e.date) <= today), await listRecurring(user), today) : null;
  const shared = isOwn ? null : sharedLine(ctx, entries, await getHousehold(user));

  return ctx.reply([
    `📊 *${title}*`,
    [
      sums.spent < 0 ? `*${money(ctx, -sums.spent)} more came back* than you spent` : sums.count ? `Spent: *${money(ctx, sums.spent)}* in ${plural(sums.count, 'expense')}` : 'Spent: nothing yet',
      percent !== null && `${percent > 0 ? '▲' : percent < 0 ? '▼' : '='} ${Math.abs(percent)}% against ${versus}`,
      sums.income > 0 && `Received: ${money(ctx, sums.income)}`,
      sums.getBack > 0 && `Not counted: ${money(ctx, sums.getBack)} that others pay back`,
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
  const entries = await loadEntries(ctx.user, {}, { withNotes: true, take: Math.min(20, Math.max(1, count)), orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
  if (!entries.length) return ctx.reply('Nothing logged yet. Send me something like *coffee 45*.');
  const id = await ctx.reply(`🕐 *Latest*\n\n${entryLines(entries, ctx.user, ctx.today, ctx.custom).join('\n')}`);
  return id;
}

async function search(ctx, term) {
  if (term.length < 2) return ctx.reply('Please give me at least two letters or digits, for example *search spar*.');
  const entries = await loadEntries(ctx.user, { search: term }, { withNotes: true });
  if (!entries.length) return ctx.reply(`🔍 Nothing found for "${term}".`);
  const { spent } = totals(entries);
  return ctx.reply(`🔍 *"${term}"*: ${entries.length} found, ${money(ctx, spent)}\n\n${entryLines(entries.slice(0, 10), ctx.user, ctx.today, ctx.custom).join('\n')}${entries.length > 10 ? `\n…and ${entries.length - 10} more on your dashboard` : ''}`);
}

/** "Compare with october", "compare groceries in october and november" */
async function comparePeriods(ctx, subject) {
  const periods = [];
  let rest = ` ${subject} `;
  for (let found; periods.length < 2 && (found = extractPeriod(rest, ctx.today)); rest = ` ${found.rest} `) periods.push(found);
  const name = rest.replace(/\b(?:with|to|and|against|vs\.?|versus|in|of|my|the|spending|expenses|month|this)\b/gi, ' ').replace(/[^\p{L}\d&' -]/gu, ' ').trim().replace(/\s+/g, ' ');
  const category = name ? findCategories(name, ctx.custom) : null;
  if (!periods.length || (name && !category)) return false;
  const [other, newest = { ...currentMonth(ctx.today), label: 'this month', kind: 'month' }] = periods.sort((a, b) => a.start - b.start);
  return ctx.reply(await answerQuestion(ctx.user, { metric: 'compare', ...newest, compare: other, ...(category && { category }) }, ctx));
}

async function compare(ctx, subject) {
  const { user, today, custom } = ctx;
  const category = subject ? matchCategory(subject, custom, { exact: true }) : null;
  if (subject && !category) return comparePeriods(ctx, subject);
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

async function left(ctx, { asked } = {}) {
  const l = await leftToSpend(ctx.user, ctx.today);
  const hint = asked === 'balance' ? '\n\n_To see what is in your bank, tell me once: *balance 12000*. I keep it up to date from there._' : '';
  if (!l.hasIncome) return hint ? ctx.invite(`🏦 I don't know your balance yet.${hint}`, 'balance') : ctx.invite('I need to know what comes in first. Send for example *my income is 25000*, or log it with *salary 25000*.', 'income');
  const rows = [
    `Income: ${money(ctx, l.expected, 0)}`, `Spent: ${money(ctx, l.spent, 0)}`,
    l.comingBills && `Bills to come: ${money(ctx, l.comingBills, 0)}`, l.forGoals && `For your goals: ${money(ctx, l.forGoals, 0)}`,
  ].filter(Boolean).join('\n');
  if (l.left > 0) return ctx.reply(`💵 *${money(ctx, l.left, 0)} left to spend*\nThat is ${money(ctx, l.perDay, 0)} a day for ${plural(l.daysLeft, 'day')}.\n\n${rows}${hint}`);
  return ctx.reply(l.room >= 0
    ? `🟠 *${money(ctx, l.room, 0)} left, but not enough for your goals*\nThey ask for ${money(ctx, l.forGoals, 0)} this month.\n\n${rows}${hint}`
    : `🔴 *${money(ctx, -l.room, 0)} over your income this month*\n\n${rows}${hint}`);
}

/** "How much do I have?": what is in their accounts, and what is left to spend when that can be worked out. */
async function have(ctx) {
  const accounts = await listAccounts(ctx.user);
  if (!accounts.length) return left(ctx);
  const l = await leftToSpend(ctx.user, ctx.today);
  const toSpend = !l.hasIncome ? '_Tell me what comes in, like *my income is 25000*, and I also work out what is left to spend this month._'
    : l.left > 0 ? `💵 *${money(ctx, l.left, 0)} left to spend* this month, after bills${l.forGoals ? ' and goals' : ''}. That is ${money(ctx, l.perDay, 0)} a day.`
      : `🟠 Nothing is left to spend this month: ${money(ctx, l.spent + l.comingBills, 0)} is spent or still due, of ${money(ctx, l.expected, 0)} coming in.`;
  return ctx.reply([
    `🏦 *You have ${money(ctx, together(accounts))}*`,
    accounts.map(a => accountLine(a, ctx.user.currency)).join('\n'),
    toSpend,
  ].join('\n\n'));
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

/** The tags of the last year, with what was spent under each. */
async function showTags(ctx) {
  const entries = (await loadEntries(ctx.user, { start: fromYmd(`${Number(ctx.today.slice(0, 4)) - 1}${ctx.today.slice(4)}`) })).filter(e => e.type === 'expense');
  const tags = [...new Set(entries.flatMap(e => e.tags))].map(tag => ({ tag, ...totals(entries.filter(e => e.tags.includes(tag))) })).sort((a, b) => b.spent - a.spent);
  if (!tags.length) return ctx.reply('🏷️ No tags yet. Add one to an expense like this: *lunch 85 #durban*. Then *how much on #durban* adds them up.');
  return ctx.reply(`🏷️ *Your tags*, the last 12 months\n\n${tags.slice(0, 20).map(t => `• #${t.tag}: ${money(ctx, t.spent)} (${t.count}×)`).join('\n')}\n\n_Ask *how much on #${tags[0].tag}* to see what is in one._`);
}

async function showInsights(ctx) {
  const notes = await insights(ctx.user, { today: ctx.today });
  return ctx.reply(notes.length ? `💡 *Worth knowing*\n\n${notes.map(n => `• ${n.text}`).join('\n')}` : '💡 I need a bit more history first. Keep logging and ask again in a week or two.');
}

// ── Budgets ──────────────────────────────────────────────────────────────────

const TOTAL_WORDS = /^(?:total|overall|everything|all|month|monthly|per month|spending|total spending|whole month|)$/i;

const budgetWords = text => clean(text).replace(/^(?:(?:for|of|to|on|is|at|now|the|my|our|=)(?:\s+|$))+|\s+(?:to|of|at|is|now|=|budget)$/gi, '');

/** The category a budget is for. An array when the word stands for several, such as "food". */
function budgetCategory(ctx, text) {
  const name = budgetWords(text);
  if (TOTAL_WORDS.test(name)) return 'total';
  // "My shoe budget": the word that we know is "shoes".
  const key = findCategories(name, ctx.custom) || findCategories(`${name}s`, ctx.custom) || bothCategories(ctx, name);
  return key && ![key].flat().some(isIncomeCategory) ? key : null;
}

/** "Water and lights" is one category, "rent and rates" are two. Null when one of the words is none. */
function bothCategories(ctx, name) {
  const words = name.split(/\s+(?:and|&|en)\s+/i);
  const keys = words.length > 1 ? words.map(word => findCategories(word, ctx.custom) || matchCategory(word, ctx.custom)) : [null];
  if (!keys.every(Boolean)) return null;
  const all = [...new Set(keys.flat())];
  return all.length > 1 ? all : all[0];
}

/** "Food" is groceries and eating out, and a budget is for one category: a guess would watch the wrong one. */
function askWhichBudget(ctx, categories, text, amount) {
  const word = budgetWords(amount.rest);
  // "Food 3000 and petrol" does not have those words next to each other.
  const isThere = new RegExp(`\\b${word}\\b`, 'i').test(text);
  const say = name => (isThere ? text.replace(new RegExp(`\\b${word}\\b`, 'i'), name) : `${name} ${typed(ctx, amount)} ${howOften(text)?.[2] || ''}`.trim());
  const choice = key => ({ id: cut(`cmd:budget ${say(budgetName(key).toLowerCase())}`, 256), title: cut(`${categoryEmoji(key, ctx.custom)} ${budgetName(key)}`, 20) });
  return ctx.refuse(`A budget is for one category, and ${word} can be ${categories.map(key => `*${budgetName(key)}*`).join(' or ')}. Which one is the ${money(ctx, amount.amount, 0)} for?`, categories.slice(0, 3).map(choice));
}

/** "Budget Uber 800": a limit is for a whole category, so it can be for all of Transport. */
function askForAllOf(ctx, shop, amount) {
  const label = budgetName(shop.category);
  const sum = formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: 0 });
  return ctx.refuse(`🎯 A budget is for a whole category, and *${shop.name}* is part of *${label}*. Shall I set *${sum} a month* for all of ${label}?`, [
    { id: `cmd:budget ${label.toLowerCase()} ${typed(ctx, amount)}`, title: '🎯 Yes, set it', isYes: true }, { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

async function showBudgets(ctx, only) {
  const budgets = (await budgetStatus(ctx.user, ctx.today)).filter(b => !only || [only].flat().includes(b.category));
  if (!budgets.length) {
    const name = only && budgetName([only].flat()[0]);
    return ctx.invite(name ? `There is no budget for ${name} yet. Set one with *budget ${name.toLowerCase()} 3000*.`
      : '🎯 No budgets yet. Set one like this: *budget groceries 3000* or *budget total 15000*. I will warn you at 80% and 100%.', 'budget', name ? { name: name.toLowerCase() } : {});
  }
  return ctx.reply(`🎯 *Budgets this month*\n\n${budgets.map(b => `${describeBudget(b, ctx.user.currency, ctx.custom)}\n${bar(b.percent)}${b.carried ? ` (${b.carried > 0 ? '+' : '-'}${money(ctx, Math.abs(b.carried), 0)} from before)` : ''}`).join('\n\n')}`);
}

// How often a limit was meant, and how many times that is in a month.
const A_DAY = 'a day';
const PER_MONTH = [
  [/\b(?:a|per|every|each)\s+month\b|\/\s?month\b|\bmonthly\b/i, 1],
  [/\b(?:a|per|every|each)\s+week\b|\/\s?week\b|\bweekly\b/i, 52 / 12, 'a week'],
  [/\b(?:a|per|every|each)\s+day\b|\/\s?day\b|\bdaily\b/i, 365 / 12, A_DAY],
  [/\b(?:a|per|every|each)\s+year\b|\/\s?year\b|\byearly\b/i, 1 / 12, 'a year'],
];

const howOften = text => PER_MONTH.find(([pattern]) => pattern.test(text));

/** "Groceries 3,000 a month, petrol 600 a week": each part with its category, its amount and how often. Null when it is not a list of those. */
function budgetList(ctx, input) {
  const joined = input.replace(/\s+(?:(?:a|per|every|each)\s+(day|week|month|year)|(dai|week|month|year)ly)\b/gi, (_, a, b) => `/${(a || b).toLowerCase().replace('dai', 'day')}`);
  const parts = itemsOf(joined).flatMap(item => item.split(/(?<=\d\S{0,6})\s+(?=\p{L})/u)).map(part => { const often = howOften(part); return { often, amount: extractAmount(often ? part.replace(often[0], ' ') : part) }; });
  if (parts.length < 2 || !parts.every(({ amount }) => amount?.rest)) return null;
  // "Groceries 800, petrol 600 a week" is about both, and "groceries 800 a week, petrol 1500" is not.
  const forAll = parts.slice(0, -1).some(part => part.often) ? null : parts.at(-1).often;
  const list = parts.map(({ often, amount }) => ({ category: budgetCategory(ctx, amount.rest), amount, often: often || forAll }));
  return list.some(one => typeof one.category === 'string') ? list : null;
}

/** Of a list with one that we can't place nothing is set: then it can be sent again as it is. */
function refuseBudgets(ctx, odd) {
  const why = odd.map(({ category, amount }) => {
    const name = nameOfPlace(budgetWords(amount.rest)).toLowerCase();
    const shop = !category && findMerchant(name, { isName: true });
    if (shop) return `*${name}* is part of *${budgetName(shop.category)}*, and a budget is for all of that.`;
    return category ? `*${name}* can be ${category.map(key => `*${budgetName(key)}*`).join(' or ')}.` : `There is no category called *${name}*. To make one, send *add category ${name}*.`;
  });
  return ctx.refuse(`🤔 I set none of these yet:\n${why.map(line => `• ${line}`).join('\n')}\nPlease send the list again after that.`);
}

/** "I want to spend less on takeaways": that takes a number. */
async function spendLess(ctx, what) {
  const key = matchCategory(what, ctx.custom);
  const name = key ? categoryLabel(key) : clean(what);
  return ctx.refuse(`🎯 Good plan! Send what you want to spend on it at most in a month, for example *budget ${key ? name.toLowerCase() : 'eating out'} 1000*, and I warn you in time.\n_What do I spend on ${name.toLowerCase()}_ shows how much it is now.`, null, { typed: key ? [otherSum(`budget ${name.toLowerCase()} %s`)] : [] });
}

async function budget(ctx, text) {
  const own = takePrivate(text.replace(/^(?:my|personal)\s+(?!care\b)/i, 'private '));
  const personal = own.isPrivate;
  const rollover = /\broll(?:s|ing)?[ -]?over\b/i.test(text);
  const every = howOften(text);
  let input = own.rest.replace(/\b(?:with\s+|no\s+)?roll(?:s|ing)?[ -]?over\b/i, '');
  // "budget 5000 for december": there is one budget, for every month.
  const month = input.match(/\s+(?:for|in)\s+(?!\d)(\S+(?:\s+(?:month|20\d{2}))?)$/i);
  const named = month && extractPeriod(month[0], ctx.today);
  if (named?.kind === 'month' && !clean(named.rest)) input = input.slice(0, month.index);
  const several = budgetList(ctx, input);
  if (every) input = input.replace(every[0], ' ');
  const odd = (several || []).filter(one => typeof one.category !== 'string');
  if (odd.length) return refuseBudgets(ctx, odd);
  const amount = several ? null : extractAmount(input);
  if (!several && !amount && /\s0(?:[.,]0+)?$/.test(input)) return ctx.refuse(`A budget has to be more than zero. To take it away, send *remove budget ${clean(input.replace(/\s0(?:[.,]0+)?$/, ''))}*.`);
  const category = several ? null : budgetCategory(ctx, amount ? amount.rest : input);
  if (!several && !category) {
    const name = nameOfPlace(budgetWords(amount ? amount.rest : input));
    const shop = findMerchant(name, { isName: true });
    if (shop) return amount ? askForAllOf(ctx, shop, { ...amount, amount: Math.round(amount.amount * (every?.[1] || 1)) }) : showBudgets(ctx, shop.category);
    return ctx.refuse(`I don't have a category called "${name}". Send *categories* to see them, or *add category ${name}* first.`);
  }
  if (!several && !amount) return showBudgets(ctx, category);
  if (Array.isArray(category)) return askWhichBudget(ctx, category, text, amount);
  const set = [];
  for (const one of several || [{ category, amount }]) {
    const said = await inOwnMoney(ctx, one.amount);
    const [, perMonth, often] = (several ? one.often : every) || [null, 1];
    const { earlier, ...saved } = await setBudget(ctx.user, {
      category: one.category, amount: perMonth === 1 ? said.amount : Math.round(said.amount * perMonth), ...(rollover && { rollover: !/\bno\s+roll/i.test(text) }), ...(personal && { shared: false }),
    });
    const before = earlier && {
      category: one.category, amount: earlier.amount, rollover: earlier.rollover, shared: Boolean(earlier.householdId),
      carry: { carryFrom: earlier.carryFrom, carried: earlier.carried },
    };
    set.push({ id: saved.id, before, said, often: perMonth === 1 ? null : often });
  }
  const now = await budgetStatus(ctx.user, ctx.today);
  const statuses = set.map(one => now.find(b => b.id === one.id));
  const [first, ...others] = set.map(({ id, before }) => ({ id, before }));
  await ctx.done('budget', { ...first, ...(others.length && { others }) });
  const [status] = statuses;
  return ctx.reply([
    `🎯 *${several ? `${set.length} budgets` : 'Budget'} set${status.shared ? ' for the household' : personal && ctx.user.householdId ? ', only for you' : ''}*`,
    ...statuses.map(b => describeBudget(b, ctx.user.currency, ctx.custom)),
    ...set.map(one => one.said.note),
    status.rollover && 'What you do not use moves to next month.',
    set.some(one => one.often) && `Budgets run by the month, so I turned ${listOf(set.filter(one => one.often).map(one => `${money(ctx, one.said.amount, 0)} ${one.often}`))} into this.`,
    named && 'It holds for every month, until you change it.',
  ].filter(Boolean).join('\n'));
}

/** "Make it private", straight after a budget was set for the household: it becomes theirs alone. */
export async function ownBudget(ctx, { id }) {
  const { user, today, custom } = ctx;
  const shared = (await budgetStatus(user, today)).find(b => b.id === id);
  if (!shared?.shared) return ctx.reply(shared ? `👍 Your budget for ${shared.label} is yours alone already.` : 'That budget is no longer there. Send *budgets* to see them.');
  await removeBudget(user, id);
  const own = await setBudget(user, { category: shared.category, amount: shared.amount, rollover: shared.rollover, shared: false });
  const status = (await budgetStatus(user, today)).find(b => b.id === own.id);
  const again = `*budget ${shared.category === 'total' ? 'total' : shared.label.toLowerCase()} ${shared.amount}*`;
  await ctx.done('final', { text: `Send ${again} to set it for the household again.` });
  return ctx.reply(`🔒 *Budget set, only for you*\n${describeBudget(status, user.currency, custom)}\nThe household no longer has one for ${shared.label}. Send ${again} to share it again.`);
}

/**
 * "Change holiday to 20000", "groceries should be 4000": a goal or a budget with that name gets another amount.
 * @returns {Promise<boolean>} false when there is none
 */
export async function changePlan(ctx, name, amount) {
  if (/^(?:income|salary|pay)$/i.test(name)) await setIncome(ctx, amount);
  else if (await findGoal(ctx.user, name, { exact: true })) await goal(ctx, `${name} ${amount}`);
  else {
    const category = matchCategory(name, ctx.custom, { exact: true });
    if (!category || !(await budgetStatus(ctx.user, ctx.today)).some(b => b.category === category)) return false;
    await budget(ctx, `${name} ${amount}`);
  }
  return true;
}

async function dropBudget(ctx, text) {
  const category = budgetCategory(ctx, text);
  const fitting = category ? (await budgetStatus(ctx.user, ctx.today)).filter(b => [category].flat().includes(b.category)) : [];
  if (fitting.length > 1) return ctx.reply(`Which one: ${fitting.map(b => `*remove budget ${b.label.toLowerCase()}*`).join(' or ')}?`);
  const [match] = fitting;
  if (!match) return ctx.reply('I could not find that budget. Send *budgets* to see them.');
  const { carryFrom, carried } = await removeBudget(ctx.user, match.id);
  await ctx.done('budget', { id: match.id, before: { category: match.category, amount: match.amount, rollover: match.rollover, shared: match.shared, carry: { carryFrom, carried } } });
  return ctx.reply(`🗑️ Removed the budget for ${match.label}.`);
}

// ── Deleting by name ─────────────────────────────────────────────────────────

/** "delete coffee", "remove 45": show the latest one and ask, because names and amounts are easily mixed up. */
async function deleteByName(ctx, said) {
  const named = readName(said, ctx.today);
  if (!named || !(named.name || named.amount || named.date)) return false;
  const { entry, by } = await findNamed(ctx, named) || {};
  const each = !['name', 'words'].includes(by) && await findEachNamed(ctx, said);
  if (each) return deleteEach(ctx, each);
  if (!entry) {
    const stopped = named.name ? await stopBill(ctx, said) : false;
    if (stopped !== false) return stopped;
    if (named.name.split(' ').length > 4) return false; // a sentence, and no name
    const theirs = await notTheirsNote(ctx, named);
    if (theirs) return ctx.reply(theirs);
    const what = named.name ? `an expense or a bill called *${cut(named.name, 60)}*` : `an expense ${named.amount ? `of ${money(ctx, named.amount)}` : 'of that day'}`;
    const answer = `🤔 I can't find ${what}, so nothing was removed. Send *recent* to see the latest ones.`;
    return named.amount ? ctx.refuse(answer) : ctx.reply(answer); // "it was 54" can then be about that amount
  }
  return askToDelete(ctx, entry);
}

/** "Delete coffee, lunch 120 and gym": asks once for all of them, and says what it did not find. */
async function deleteEach(ctx, { entries, missing }) {
  const notes = await Promise.all(missing.map(async name => {
    const bill = await findRecurring(ctx.user, name).catch(() => null);
    if (bill) return `🔁 ${bill.merchant} is a bill: *stop ${bill.merchant.toLowerCase()}* takes it off your list.`;
    const named = readName(name, ctx.today);
    return (named?.name && await notTheirsNote(ctx, named)) || `🤔 I can't find *${cut(name, 40)}*.`;
  }));
  const more = notes.length ? `\n\n${notes.join('\n')}` : '';
  return entries.length > 1 ? askToRemove(ctx, entries, more) : askToDelete(ctx, entries[0], 'Delete', more);
}

/** "Cancel gym" stops a bill. "Cancel lunch", right after it, can only mean the expense. */
async function cancelByName(ctx, said, isExpense) {
  const stopped = await stopBill(ctx, said);
  if (stopped !== false) return stopped;
  const named = isExpense && readName(said, ctx.today);
  const { entry } = (named && (named.name || named.amount) && await findNamed(ctx, named, { days: 1 })) || {};
  if (entry) return askToDelete(ctx, entry);
  return ctx.reply(`I don't track a bill called "${nameOfPlace(said)}". Send *bills* to see them.`);
}

// ── Goals ────────────────────────────────────────────────────────────────────

const goalLine = (ctx, g) => [
  `${g.completedAt ? '🎉' : '🐖'} *${g.name}*: ${money(ctx, g.saved, 0)} of ${money(ctx, g.target, 0)} (${g.percent}%)`,
  bar(g.percent),
  g.perMonth && (g.months > 1 ? `${money(ctx, g.perMonth, 0)} a month to get there by ${formatDay(g.deadline)}` : `${money(ctx, g.remaining, 0)} to go by ${formatDay(g.deadline)}`),
  g.overdue && `The date was ${formatDay(g.deadline)}`,
].filter(Boolean).join('\n');

async function showGoals(ctx) {
  const goals = await listGoals(ctx.user, ctx.today);
  if (!goals.length) return ctx.invite('🐖 No savings goals yet. Start one like this: *goal holiday 10000 by december*', 'goal');
  return ctx.reply(`🐖 *Goals*\n\n${goals.map(g => goalLine(ctx, g)).join('\n\n')}\n\n_Add to one with *save 500 ${goals[0].name.toLowerCase()}*._`);
}

/** "Savings", by itself: the account they keep it in, otherwise what they are saving for. */
function showSavings(ctx) {
  const kept = ctx.accounts.find(a => a.kind === 'savings');
  return kept ? showAccounts(ctx, kept.name) : showGoals(ctx);
}

const DAY_TO_DAY = new Set(['groceries', 'dining', 'gas', 'airtime', 'utilities']);
// "Holiday", "for a new car", as the answer to what they are saving for. Not "thanks" or "budgets".
const WHAT_FOR = "(?!(?:hi|hello|thanks?|ok|okay|yes|no|nothing|cancel|stop|help|menu|undo|left|bills?|budgets?|goals?|summary|recent|owed|show|what|how|when|who|why|export|settings|dashboard|categories|household)\\b)(?:(?:it'?s|it is|that'?s)\\s+)?(?:for\\s+)?(?:(?:a|an|my|our|the)\\s+)?(\\p{L}[\\p{L}'-]*(?:\\s+\\p{L}[\\p{L}'-]*){0,3})";

async function goal(ctx, text) {
  const by = text.match(/\s+(?:by|before|until|in)\s+(.+)$/i);
  const deadline = by ? goalDeadline(by[1], ctx.today) : null;
  const amount = extractAmount(deadline ? text.slice(0, by.index) : text);
  const name = clean(amount?.rest).replace(/^(?:(?:for|a|an|my|our|of|the|is|to|save|have|buy|get)(?:\s+|$))+|(?:\s+(?:for|of|is|to))+$|[\s,;:.=-]+$/gi, '');
  if (/^(?:posts?|keepers?|nets?|kicks?)\b/i.test(name) && !deadline) return false; // bought for a game
  const dated = !amount && deadline && await findGoal(ctx.user, text.slice(0, by.index), { exact: true });
  if (dated) { // "goal holiday by june": another date for the one that is there
    await updateGoal(ctx.user, dated.id, { deadline });
    await ctx.done('final', { text: dated.deadline ? `Send *goal ${dated.name.toLowerCase()} by ${formatDay(dated.deadline)}* to set it back.` : 'That goal had no date before.' });
    const [status] = (await listGoals(ctx.user, ctx.today)).filter(g => g.id === dated.id);
    return ctx.reply(`🎯 *Goal set*\n${goalLine(ctx, status)}`);
  }
  if (!amount || !name) {
    const existing = amount ? null : await findGoal(ctx.user, text);
    if (existing) return showGoals(ctx);
    const what = clean(deadline ? text.slice(0, by.index) : text);
    if (!amount && !what) return ctx.invite('Tell me what for and how much. For example: *goal holiday 10000 by december*', 'goal');
    if (!amount) return ctx.invite(`🎯 How much do you want to save for *${what}*? Send for example *10000${deadline ? '' : ' by december'}*.`, 'goal', { name: what.toLowerCase(), ...(deadline && { by: by[0].trim() }) });
    const sum = `${typed(ctx, amount)}${deadline ? ` by ${formatDay(deadline)}` : ''}`;
    return ctx.refuse(`🎯 What are you saving the *${money(ctx, amount.amount, 0)}* for? Send for example *goal holiday ${sum}*.`, null, { typed: [{ id: `say:goal %s ${sum}`, fill: WHAT_FOR }] });
  }
  // "My target is 3000 for petrol": nobody saves up for that.
  if (!deadline && DAY_TO_DAY.has(matchCategory(name, ctx.custom, { exact: true }))) return budget(ctx, `${name} ${typed(ctx, amount)}`);
  const own = await inOwnMoney(ctx, amount);
  const known = await findGoal(ctx.user, name, { exact: true });
  const saved = await createGoal(ctx.user, { name: name.charAt(0).toUpperCase() + name.slice(1), target: own.amount, ...(deadline && { deadline }) });
  await (known ? ctx.done('final', { text: `Send *goal ${name} ${known.target}* to set it back.`, redo: true }) : ctx.done('goal', { id: saved.id }));
  const [status] = (await listGoals(ctx.user, ctx.today)).filter(g => g.id === saved.id);
  return ctx.reply(`🎯 *Goal set*\n${goalLine(ctx, status)}${own.note ? `\n${own.note}` : ''}\n\n_Add to it with *save 500 ${saved.name.toLowerCase()}*._`);
}

/** "Goal? car 50000", right after there was no goal yet (invited.js) */
async function askIfGoal(ctx, said) {
  const amount = extractAmount(said);
  const name = clean(amount?.rest);
  if (!name) return false;
  return ctx.refuse(`🐖 Do you want to save *${formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: 0 })}* for *${name}*, or did you spend it?`, [
    { id: `say:goal ${said}`, title: '🐖 It is my goal', isYes: true, also: '(?:my |a )?goal|sav(?:e|ing).*' }, { id: `log:${said}`, title: '✅ I spent it', also: `${PAID_IT}|spent(?: it)?` },
  ]);
}

/** "I want to save 2000 a month (for my daughter)": there is no goal yet with an amount of its own. */
async function saveMonthly(ctx, sum, purpose = '') {
  const amount = extractAmount(sum);
  if (!amount || amount.rest) return false;
  const [what, name] = [clean(purpose), clean(purpose).replace(/^(?:my|our|the|an?)\s+/i, '')];
  return ctx.refuse(`🐖 Shall I remind you every month to put away *${formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: 0 })}*${what && ` for ${what.replace(/^my\b/i, 'your').replace(/^our\b/i, 'your')}`}?\n_To save up for something, send for example *goal holiday 10000 by december*._`, [
    { id: `say:bill ${name && `${name} `}savings ${typed(ctx, amount)} monthly`, title: '🔁 Yes, every month', isYes: true, also: '(?:every|each) month|monthly' }, { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

/** "Change the holiday goal to 20000", or "to june next year". */
async function changeGoal(ctx, name, to) {
  const goals = await listGoals(ctx.user, ctx.today);
  const found = name ? await findGoal(ctx.user, name) : goals.length === 1 ? goals[0] : null;
  if (!found) return ctx.refuse(goals.length ? `Which goal? You have ${goals.slice(0, 5).map(g => `*${g.name}*`).join(', ')}.` : '🐖 No savings goals yet. Start one like this: *goal holiday 10000 by december*');
  return goal(ctx, extractAmount(to) && !goalDeadline(to, ctx.today) ? `${found.name} ${to}` : `${found.name} by ${to}`);
}

/** Put money into a goal, or take it out. `loose` wording ("put 200 petrol") only counts when the goal exists. */
async function save(ctx, text, sign = 1, loose = false) {
  const amount = extractAmount(text);
  if (!amount) return false;
  const said = clean(amount.rest);
  const name = said.replace(/^(?:for|to|towards|into|in|from|my|the)\s+/gi, '').replace(/^(?:my|the|our|a)\s+/i, '').replace(/\s+(?:money|fund|goal)$/i, '');
  const goals = await listGoals(ctx.user, ctx.today);
  const target = name ? await findGoal(ctx.user, name) : (goals.filter(g => !g.completedAt).length === 1 ? goals[0] : null);
  if (!target) {
    const sum = await inOwnMoney(ctx, amount);
    if (sign > 0 && name && await moved(ctx, `${typed(ctx, amount)} to ${name}`, { onlyOwn: true }) !== false) return true; // "put 500 in savings"
    // "saved 200 on groceries" and "save 20% at Checkers" are about a bargain, not a goal.
    if (sign < 0 || /^(?:on|at|by|with|when|if|using|a|per|every|each)\b/i.test(said) || /%/.test(text)) return false;
    if (loose && !/^(?:in|into|towards|to|aside)\b/i.test(said)) return false;
    if (!name) return ctx.refuse(goals.length ? `Which goal? For example *save ${typed(ctx, amount)} ${goals[0].name.toLowerCase()}*.` : '🐖 You have no savings goal yet. Start one like this: *goal holiday 10000 by december*');
    return ctx.refuse(`🐖 You have no goal called "${name}" yet. Is *${money(ctx, sum.amount, 0)}* what you want to save up?\n_If you put that away just now, start the goal first with the whole sum, like *goal ${name} 10000*._`, [
      { id: cut(`cmd:goal ${name} ${sum.amount}`, 256), title: '🎯 Yes, start it', isYes: true }, { id: 'never-mind', title: 'No', isNo: true },
    ]);
  }
  const own = await inOwnMoney(ctx, amount);
  const updated = await contribute(ctx.user, target.id, sign * own.amount);
  await ctx.done('saving', { id: target.id, amount: sign * own.amount });
  const [status] = (await listGoals(ctx.user, ctx.today)).filter(g => g.id === target.id);
  // "Used 500 of the holiday money" says that it is gone, but not on what.
  const spent = sign < 0 && loose ? `\n\n_It is out of the goal, but not counted as spent yet. Send what it was for, like *flights ${typed(ctx, amount)}*._` : '';
  return ctx.reply(`${updated.justCompleted ? '🎉 *You reached your goal!*' : `✅ ${sign > 0 ? 'Added' : 'Took out'} ${money(ctx, own.amount)}`}\n${goalLine(ctx, status)}${own.note ? `\n${own.note}` : ''}${spent}`);
}

const goalNamed = async (ctx, said) => (await listGoals(ctx.user, ctx.today)).find(g => goalKey(g.name) === goalKey(said));

/** "Bali 1000" and "500 for the holiday", when Bali or the holiday is a goal: was it saved, or spent? */
async function askIfSaved(ctx, sum, said, text) {
  const amount = extractAmount(sum);
  const goal = amount && await goalNamed(ctx, said);
  if (!goal || goal.completedAt) return false;
  return ctx.refuse(`🐖 Did you put *${formatMoney(amount.amount, amount.currency || ctx.user.currency)}* away for your goal *${goal.name}*, or spend it?`, [
    { id: `say:save ${typed(ctx, amount)} ${goal.name.toLowerCase()}`, title: '🐖 Put it away', isYes: true, also: "(?:(?:i|we)\\s+)?(?:saved?|saving|put|goal|away|(?:into|in|to)\\s+(?:the\\s+|my\\s+)?goal).*" },
    { id: `log:${text}`, title: '✅ I spent it', also: `${PAID_IT}|spent(?: it)?` },
  ]);
}

/** "1000 into the Bali fund". False when there is no goal called that. */
async function putAway(ctx, text) {
  const { sum, name, isSure } = readPutAway(text) || {};
  if (!sum || !extractAmount(sum)) return false;
  if (!isSure) return askIfSaved(ctx, sum, name, text);
  const goal = await goalNamed(ctx, name);
  return goal ? save(ctx, `${sum} ${goal.name}`) : false;
}

// Bought every day: these are no goals, so there is no need to look.
const BOUGHT_DAILY = new Set(['groceries', 'dining', 'gas', 'transport', 'airtime', 'utilities', 'pharmacy']);
/** The same for "bali 1000", as quickAdd.js read it. @returns {Promise<boolean>} whether it was asked */
export async function askIfForGoal(ctx, text, entry) {
  const isPlain = entry.type === 'expense' && !entry.recurring && entry.date === ctx.today && !entry.note && entry.merchant.split(' ').length < 4;
  if (!isPlain || BOUGHT_DAILY.has(entry.category) || findMerchant(entry.merchant, { isName: true })) return false;
  return await askIfSaved(ctx, `${entry.currency || ''}${entry.amount}`, entry.merchant, text) !== false;
}

async function dropGoal(ctx, name) {
  const found = await findGoal(ctx.user, name);
  if (!found) return ctx.reply('I could not find that goal. Send *goals* to see them.');
  return replyRemoved(ctx, await deleteGoal(ctx.user, found.id), `🗑️ Removed the goal ${found.name}.`);
}

// ── Exports ──────────────────────────────────────────────────────────────────

/** What one person still has to pay back, as a file to send them: "claim acme", "claim acme november". */
async function sendClaim(ctx, format, text) {
  const people = (await openDebts(ctx.user)).filter(p => p.amount > 0);
  const period = extractPeriod(text, ctx.today) || { start: fromYmd('2000-01-01'), end: fromYmd('2100-01-01'), label: 'all time', rest: text };
  const name = clean(period.rest).replace(/^(?:for|from|to)\s+/i, '');
  const claims = people.filter(p => p.claims);
  const called = name ? people.filter(p => isCalled(p.person, name)) : claims;
  const person = called.find(p => nameKey(p.person) === nameKey(name)) || (called.length === 1 ? called[0] : null);
  if (!person) {
    const names = claims.map(p => `*${p.person}*`).join(', ');
    return ctx.reply(name ? `Nothing is open with ${name}.${names ? ` I have claims for ${names}.` : ''}` : (names ? `Who is it for? I have claims for ${names}. Send for example *report claim ${claims[0].person}*.` : 'There is nothing to claim back. Reply *claim from Acme* to an expense that somebody else pays back.'));
  }
  const file = await buildExport(ctx.user, format, period, { owedBy: person.person });
  return ctx.document({ ...file, caption: `🧾 For ${person.person}: ${plural(file.count, 'expense')}, ${money(ctx, person.amount)} open. A version with the slips is on your dashboard.` });
}

/** "tax 2026", "tax last year". Without a year it is the one we are in. */
const taxYearIn = (ctx, text = '') => Number(text.match(/\b20\d{2}\b/)?.[0]) || taxYearOf(ctx.today) - (/\b(?:last|previous)\b/i.test(text) ? 1 : 0);

const ALL_TIME = { start: fromYmd('2000-01-01'), end: fromYmd('2100-01-01'), label: 'everything', kind: 'all' };

/**
 * What an export is narrowed to by the words that are no period: a category, a shop or a tag.
 * @returns {{ filters: Object, label: string }|null} null when the words say something else
 */
function exportOnly(ctx, text) {
  const tag = text.match(/(?:^|\s)#([\p{L}\d][\p{L}\d_-]*)/u);
  const words = clean(tag ? text.replace(tag[0], ' ') : text).replace(/^(?:(?:for|of|on|at|from|in)\s+)+/i, '');
  const isForWork = /^(?:work|business)$/i.test(words);
  const category = words && !isForWork && findCategories(words, ctx.custom);
  const shop = words && !category ? findMerchant(words, { isName: true }) : null;
  if (words && !isForWork && !category && shop?.alias !== words.toLowerCase()) return null;
  return {
    filters: { ...(isForWork && { business: true }), ...(tag && { tag: tag[1].toLowerCase() }), ...(category && { category }), ...(shop && { merchant: shop.name }) },
    label: [isForWork && 'for work', category && [category].flat().map(categoryLabel).join(' and '), shop?.name, tag && `#${tag[1].toLowerCase()}`].filter(Boolean).join(', '),
  };
}

const FOR_THE_BOOKS = /\b(?:for|to)\s+(?:(?:my|our|the)\s+)?(?:accountants?|book\s?keepers?|auditors?|tax\s+(?:guy|lady|man|woman|person|consultant|practitioner|advisor|adviser))\b/i;
async function sendExport(ctx, format, text = '') {
  let rest = text;
  if (/^(?:all\s+)?my\s+data$/i.test(clean(rest))) return false; // everything they stored, further down
  if (/\bpdf\b/i.test(rest)) { format = 'pdf'; rest = rest.replace(/\bpdf\b/i, ' '); }
  // "Export for my accountant" says who gets it, and they work with the whole year.
  const isForBooks = FOR_THE_BOOKS.test(rest);
  rest = rest.replace(FOR_THE_BOOKS, ' ').replace(/\bfor\s+(?:my|our|the)\s+(?:own\s+)?(?:records?|files?|admin|archives?|use)\b/i, ' ');
  const claim = rest.match(/\bclaims?\b(.*)$/i);
  if (claim) return sendClaim(ctx, format, claim[1]);
  // The photos are too many files for a chat: the dashboard packs them in one.
  if (/^(?:(?:all|my|the)\s+)*(?:slips|receipts|photos)$/i.test(clean(rest))) {
    return ctx.link('🧾 I cannot send the slips themselves here: they are too many files for a chat. On your dashboard, under Reports, you download them all in one go.', 'Open dashboard', dashboardUrl(ctx.user));
  }
  const asCsv = /\bcsv\b/i.test(rest);
  const everything = /\b(?:everything|all(?:\s+time)?|ever)\b/i.test(rest);
  rest = rest.replace(/\b(?:excel|xlsx|csv|as|to|my|expenses|data|everything|all(?:\s+time)?|ever|spreadsheet)\b/gi, ' ');
  if (/\b(?:logbook|trips?|travel|mileage)\b/i.test(rest)) {
    const range = currentTaxYear(ctx.user);
    const file = await buildLogbook(ctx.user, { ...range, label: `${taxYearOf(ctx.today)} tax year` });
    return ctx.document({ ...file, caption: `🚗 ${plural(file.count, 'trip')}` });
  }
  if (/(?:^|\bfor\s+)(?:my\s+|the\s+)?(?:tax|sars)\b/i.test(rest)) {
    const year = taxYearIn(ctx, rest);
    const file = await buildExport(ctx.user, format, { ...taxYearRange(year), kind: 'taxyear', label: `${year} tax year` }, { tax: true });
    return ctx.document({ ...file, caption: `🗂️ For tax, ${year} tax year: ${plural(file.count, 'expense')}. The slips themselves are on your dashboard under Reports.` });
  }
  const words = clean(rest).replace(/^(week|month|year)$/i, 'this $1');
  const named = extractPeriod(words, ctx.today);
  const only = exportOnly(ctx, named ? named.rest : words);
  if (!only) return false;
  // A tag is for a trip or a party, which does not end with the month.
  const period = named || (everything || only.filters.tag ? ALL_TIME : isForBooks ? { ...currentTaxYear(ctx.user), label: `${taxYearOf(ctx.today)} tax year` } : currentMonth(ctx.today));
  const when = period.label === 'this month' ? formatDay(period.start).split(' ').slice(1).join(' ') : period.label;
  const label = [only.label, when].filter(Boolean).join(', ');
  const file = await buildExport(ctx.user, format, { ...period, label }, only.filters);
  const notes = [
    format === 'xlsx' && 'The slips themselves are on your dashboard under Reports.',
    asCsv && 'This is an Excel file, because a chat cannot carry a CSV. The dashboard has the CSV, under Reports.',
  ].filter(Boolean).join(' ');
  return ctx.document({ ...file, caption: `📤 ${label.replace(/^./, c => c.toUpperCase())}: ${file.count} ${file.count === 1 ? 'entry' : 'entries'}${notes ? `. ${notes}` : ''}` });
}

async function tax(ctx, text) {
  const year = taxYearIn(ctx, text);
  const t = await taxYearOverview(ctx.user, year);
  return ctx.reply([
    `🗂️ *${year} tax year* (1 March ${year - 1} to end February ${year})`,
    [
      t.business.count ? `💼 Business: *${money(ctx, t.business.total)}* in ${plural(t.business.count, 'expense')}, VAT ${money(ctx, t.business.vat)}` : '💼 Business: no expenses marked for work yet',
      t.business.paidBack > 0 && `   ${money(ctx, t.business.paidBack)} of it is paid back by others. If that is not income for you, leave it out.`,
      ...t.others.map(o => `🗂️ ${o.label}: ${money(ctx, o.total)}`),
      t.travel.km > 0 && `🚗 Travel: ${t.travel.km} km, worth ${formatMoney(t.travel.value)}${t.travel.isRateMissing ? `. ${RATE_NOTE}` : ''}`,
    ].filter(Boolean).join('\n'),
    [
      t.withoutSlip && `⚠️ ${t.withoutSlip} of these ${t.withoutSlip === 1 ? 'has' : 'have'} no slip attached.`,
      t.withoutInvoice && `⚠️ ${t.withoutInvoice} above ${formatMoney(t.fullInvoiceAbove, 'ZAR', { decimals: 0 })} ${t.withoutInvoice === 1 ? 'lacks' : 'lack'} a VAT or invoice number.`,
    ].filter(Boolean).join('\n'),
    'Reply *for work* or *tax medical* to an expense to include it. SARS wants records kept for 5 years.',
  ].filter(Boolean).join('\n\n'), [{ id: `cmd:export for tax ${year}`, title: '📤 Excel' }, { id: `cmd:report for tax ${year}`, title: '📄 PDF' }]);
}

// ── Categories and rules ─────────────────────────────────────────────────────

async function showCategories(ctx) {
  const all = await listCategories(ctx.user.id);
  return ctx.reply(`🏷️ *Categories*\n\n${all.filter(c => c.type === 'expense').map(c => `${c.emoji} ${c.label}${c.custom ? ' (yours)' : ''}`).join('\n')}\n\n_Add your own with *add category kids*._`);
}

async function newCategory(ctx, text) {
  const emoji = text.match(/\p{Extended_Pictographic}(?:\ufe0f|\u200d\p{Extended_Pictographic})*/u)?.[0];
  const created = await addCategory(ctx.user.id, text.replace(emoji || '', ''), { emoji });
  await ctx.done('category', { key: created.name });
  return ctx.reply(`${created.emoji} Added *${categoryLabel(created.name)}*. Use it like this: *${categoryLabel(created.name).toLowerCase()} 200*`);
}

async function dropCategory(ctx, name) {
  const removed = await removeCategory(ctx.user.id, name);
  if (!removed) return ctx.reply('You can only remove categories you added yourself. Send *categories* to see them.');
  return replyRemoved(ctx, removed, `🗑️ Removed ${categoryLabel(removed.key)}.${removed.moved ? ` ${plural(removed.moved, 'expense')} moved to Other.` : ''}`);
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
  await ctx.done('rule', { merchant: rule.merchant, category: rule.category });
  return ctx.reply(`👍 Forgot the rule for ${rule.merchant}.`);
}

// ── Household ────────────────────────────────────────────────────────────────

const WHAT_IS_SHARED = 'Shared are expenses and budgets. Bills, accounts, goals and who owes you stay yours alone.';

function inviteText(household) {
  return `Ask them to send me this: *join ${household.inviteCode}*\nPeople who are new here also need the admin's approval first.`;
}

async function household(ctx) {
  const home = await getHousehold(ctx.user);
  if (!home) return ctx.reply(`👪 Share expenses and budgets with your family or housemates. Start with *create household*, or send *join CODE* if someone invited you.\n\n_${WHAT_IS_SHARED}_`);
  const range = currentMonth(ctx.today);
  const entries = await loadEntries(ctx.user, { start: range.start, end: range.end, view: 'home' });
  const shared = entries.filter(e => e.type === 'expense');
  const line = m => `• ${memberName(m)}${m.id === ctx.user.id ? ' (you)' : ''}: ${money(ctx, totals(shared.filter(e => e.userId === m.id)).spent)}`;
  return ctx.reply(`👪 *${home.name}* this month: ${money(ctx, totals(shared).spent)}\n${home.members.map(line).join('\n')}\n\n*Invite someone*\n${inviteText(home)}\n\n_${WHAT_IS_SHARED} Add *private* to an expense to keep it to yourself, like *gift 350 private*. *leave household* stops sharing._`);
}

/** Leaving cannot be undone: what was shared is not shared again by coming back. So this asks first. */
async function askToLeave(ctx) {
  const home = await getHousehold(ctx.user);
  if (!home) return ctx.reply('👪 You are not in a household. Start one with *create household*.');
  const isLast = home.members.length === 1;
  return ctx.ask([
    `Leave *${home.name}*?`,
    isLast ? 'You are the last one in it, so this closes it. Your expenses and its budgets stay with you.'
      : 'You no longer see what the others share. Your own expenses go with you and become private. The shared budgets stay with the others.',
  ].join('\n'), [{ id: `leave:${home.id}`, title: '👋 Leave', isYes: true }, { id: 'leave:no', title: 'Stay', isNo: true }]);
}

/** The answer to that question. An old button is not about a household they joined since. */
export async function leaveNow(ctx, householdId) {
  if (householdId === 'no') return ctx.reply('👍 Nothing changed.');
  if (ctx.user.householdId !== householdId) return ctx.reply('You are no longer in that household.');
  const { name, others, budgets, owes } = await leaveHome(ctx.user);
  await ctx.done('final', { text: others.length ? 'You left the household. To come back you need a new code: ask someone in it to send me *household*.' : 'The household is closed. *create household* starts a new one.' });
  return ctx.reply([
    `👋 You left *${name}*. Your own expenses came with you and are no longer shared.`, ...owes,
    budgets > 0 && (others.length ? 'The shared budgets stay with the others. Send *budget groceries 3000* to set one for yourself.' : 'Its budgets are yours now. Send *budgets* to see them.'),
  ].filter(Boolean).join('\n'));
}

const NO_CODE = '👪 To join a household I need its code. It is in the invitation you got, and you send it like this: *join AB12CD34*.\nNo invitation yet? Ask someone in the household to send me *household*, and they get the code.';

async function join(ctx, code) {
  const home = await joinHousehold(ctx.user, code);
  return ctx.reply(`👪 You joined *${home.name}*. What you log from now on is shared; what you logged before stays yours. Add *private* to keep something to yourself, like *gift 350 private*.\n\n_${WHAT_IS_SHARED}_`);
}

/**
 * "How much did my partner spend?": what each person in the household spent.
 * @returns {Promise<*>|false} false without a household, or when it names somebody who is not in it
 */
async function spentBy(ctx, who, when = '') {
  const home = await getHousehold(ctx.user);
  const period = periodOf(ctx, when.replace(/^(?:so far|in total|altogether)\s*/i, ''));
  if (!home || !period) return false;
  const name = clean(who).replace(/^(?:my|our|the)\s+/i, '').toLowerCase();
  const others = home.members.filter(m => m.id !== ctx.user.id);
  const meant = others.find(m => [memberName(m).toLowerCase(), memberName(m).toLowerCase().split(' ')[0]].includes(name))
    || (others.length === 1 && PARTNER.test(name) ? others[0] : null);
  if (!meant && name && !EVERYONE.test(who) && !PARTNER.test(name)) return false;
  const spending = (await loadEntries(ctx.user, { start: period.start, end: period.end, view: 'home' })).filter(e => e.type === 'expense');
  const spent = m => totals(spending.filter(e => e.userId === m.id)).spent;
  return ctx.reply([
    meant ? `👪 *${memberName(meant)} spent ${money(ctx, spent(meant))}*, ${period.label}` : `👪 *${home.name}*, ${period.label}: ${money(ctx, totals(spending).spent)}`,
    home.members.map(m => `• ${memberName(m)}${m.id === ctx.user.id ? ' (you)' : ''}: ${money(ctx, spent(m))}`).join('\n'),
    '_What somebody marked as private is not in it._',
  ].join('\n\n'));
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

const NOT_A_NAME = /^(?:later|maybe|back|now|soon|today|tonight|tomorrow|please|pls|when|if|asap|on|at|after|before|in|a|an|the|crazy|old|stupid|lazy)\b|\b(?:later|please|back|asap|tomorrow|tonight)$/i;

/** Change something about themselves, so that "undo" sets it back. */
async function setSetting(ctx, data) {
  const before = Object.fromEntries(Object.keys(data).map(key => [key, ctx.user[key]]));
  const user = await updateUser(ctx.user, data);
  await ctx.done('settings', { before });
  return user;
}

// "350 a day, 5 days a week"
/** "I get 350 a day": who works five days a week does not earn that every day of the month. */
function askDays(ctx, said) {
  const say = days => `say:i earn ${typed(ctx, said)} a day, ${days} days a week`;
  return ctx.refuse(`💰 How many days a week do you work for *${formatMoney(said.amount, said.currency || ctx.user.currency)} a day*? Then I know what comes in a month.\n_Is it another number? Just send it, like *3*._`, [
    ...[5, 6].map(days => ({ id: say(days), title: `${days} days a week` })), { id: say(7), title: 'Every day', also: 'all week|the whole week|daily' },
  ], { typed: [{ id: say('%s'), fill: `(?:(?:about|only|usually|mostly|just|i\\s+work)\\s+)*([1-7]|${NUMBERS.join('|')})(?:\\s+days?)?(?:\\s+(?:a|per|every|each)\\s+week)?` }] });
}

/** "I get 350 a day from madam", "I work 3 days a week for 350 a day" */
function dayWage(ctx, text) {
  const days = text.match(DAYS_A_WEEK)?.[0].replace(/^[\s,]+/, '') || '';
  const words = text.replace(days, ' ').replace(/\s+from\s+[^\d,]{2,40}$/i, '').replace(/^\s*(?:for|at)\s+/i, '');
  return setIncome(ctx, [words, days].filter(Boolean).join(', '), { only: true });
}

const TOGETHER = /\b(?:together|combined|between\s+(?:us|the\s+two\s+of\s+us)|as\s+a\s+(?:couple|family)|in\s+total)\b/i;

/** @param {{ only?: boolean }} [options] - only: nothing else may be said, as in "I earn 25000 a month" */
async function setIncome(ctx, text, { only = false } = {}) {
  if (/\b(?:came|come|coming|arrived|landed|received|deposited|cleared|got|went|(?:is|was|been)\s+(?:in|paid)|today|yesterday|this\s+morning|het\s+ingekom)\b/i.test(text)) return false; // it is there: an income to log
  const days = text.match(DAYS_A_WEEK);
  const times = days ? text.replace(days[0], ' ') : text;
  const every = PER_MONTH.find(([pattern]) => pattern.test(times));
  const said = extractAmount(times.replace(every?.[0] || '', ' ').replace(TOGETHER, ' '));
  if (!said || (only && clean(said.rest).replace(/\b(?:after tax|before tax|net|gross|now)\b/gi, '').trim())) return false;
  if (ctx.user.householdId && TOGETHER.test(text)) {
    await ctx.refuse('💰 Everyone at home has their own income here, because *left* looks at what you spend yourself. What do *you* earn? For example: *I earn 25000*');
    return true;
  }
  if (every?.[2] === A_DAY && !days) return askDays(ctx, said);
  const own = await inOwnMoney(ctx, said);
  const workdays = every?.[2] === A_DAY && (NUMBERS.indexOf(days[1].toLowerCase()) + 1 || Number(days[1]));
  const perMonth = workdays ? workdays * 52 / 12 : every?.[1] || 1;
  const amount = perMonth === 1 ? own.amount : Math.round(own.amount * perMonth);
  const before = ctx.user.monthlyIncome;
  await setSetting(ctx, { monthlyIncome: amount });
  ctx.user.monthlyIncome = amount;
  const salary = await salaryIsNow(ctx.user, amount);
  if (salary) await ctx.done('several', { key: nanoid(8), list: [{ kind: 'bills', bills: [{ id: salary.bill.id, before: salary.before }] }, { kind: 'settings', before: { monthlyIncome: before } }] });
  const note = [salary && `I expect that much on ${formatDay(salary.bill.nextDue, { today: ctx.today })} too.`, own.note, perMonth !== 1 && `That is ${money(ctx, own.amount, 0)} ${every[2]}${workdays ? `, ${plural(workdays, 'day')} a week` : ''}.`].filter(Boolean).join(' ');
  const asksDay = perMonth === 1 && !ctx.isPart && !(await listRecurring(ctx.user)).some(b => b.type === 'income'); // the answer is read in flows.js
  return ctx.reply(`💰 Monthly income set to *${money(ctx, amount, 0)}*.${note ? ` ${note}` : ''} Send *left* to see what you can still spend.${asksDay ? '\n_Which day do you get it? Send for example *the 25th*, and I expect it then._' : ''}`);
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
    include: { items: { select: { name: true }, orderBy: { total: 'desc' }, take: 2 } },
  });
  // The shop alone does not say which of the things from there it is.
  const what = e => cut(e.note || e.items.map(i => i.name).join(', '), 60);
  if (!entries.length) return ctx.reply('🛠️ No warranties yet. Reply *warranty 2 years* to a slip and I will remind you before it ends.');
  return ctx.reply(`🛠️ *Warranties and returns*\n\n${entries.map(e => `• *${e.merchant}*${what(e) ? `, ${what(e)}` : ''} (${formatMoney(e.total, e.currency)}): ${[e.warrantyUntil && `warranty until ${formatDay(e.warrantyUntil)}`, e.returnBy && toYmd(e.returnBy) >= ctx.today && `return by ${formatDay(e.returnBy, { today: ctx.today })}`].filter(Boolean).join(', ')}`).join('\n')}`);
}

async function topShops(ctx, count = 10) {
  const range = currentMonth(ctx.today);
  const shops = byMerchant(await loadEntries(ctx.user, { start: range.start, end: range.end })).slice(0, count);
  if (!shops.length) return ctx.reply('Nothing logged this month yet.');
  return ctx.reply(`🏪 *Where your money went this month*\n\n${shops.map((s, i) => `${i + 1}. ${s.label}: ${money(ctx, s.total)} (${s.count}×)`).join('\n')}`);
}

// ── The list ─────────────────────────────────────────────────────────────────

/** "stop reminders", "turn off reminders", "no more reminders", "reminders off". Group 1 or 2 is there when it goes off. */
const onOrOff = what => new RegExp(`^(?:(stop|no(?:\\s+more)?|(?:turn|switch)\\s+off)|start|resume|(?:turn|switch)\\s+on)\\s+(?:the\\s+|my\\s+|all\\s+)?${what}$|^(?:(?:turn|switch)\\s+)?(?:the\\s+|my\\s+)?${what}\\s+(?:(off)|on)$`, 'i');

/** "How do I split a bill?": the help about the first word in it that has any. */
function howTo(ctx, words) {
  if (/\b(?:delete|remove|erase|close|wipe)\b.*\b(?:data|account|everything|profile)\b/i.test(words)) {
    return ctx.reply('🗑️ Send *delete my data*. I ask once more before anything is erased. Want a copy first? Send *my data*.');
  }
  if (/\b(?:stop|mute|silence|pause|(?:turn|switch)(?:ing)?\s+(?:off|on)|start)\b.*\b(?:reminders?|messages?|summar(?:y|ies)|notifications?)\b/i.test(words)) {
    return ctx.reply('🔔 *stop reminders* and *stop summaries* turn them off, and *start reminders* turns them on again. *settings* shows what is on.');
  }
  if (/\b(?:currency|settings?|language|time\s?zone)\b/i.test(words)) return settingsText(ctx);
  const isLogging = /^(?:add|log|record|enter|note|capture|save|track|register|put\s+in|send|tell)\b/i.test(words);
  const about = isLogging && /\b(?:expenses?|purchases?|slips?|receipts?|spending|costs?|income|salary|something|things?|photos?|invoices?|it|this)\b/i.test(words) ? null : helpIn(words);
  if (about) return ctx.reply(about);
  return isLogging ? ctx.list(HELP, 'More', HELP_TOPIC_MENU) : false;
}

const CHANGE = '(?:change|update|set|edit|fix|make|raise|increase|lower|reduce|decrease)';

const COMMANDS = [
  [/^(?:hi|hello|hey|hallo|start|menu|sawubona|molo|howzit)$/i, ctx => ctx.list(`👋 Hi${ctx.user.name ? ` ${ctx.user.name}` : ''}! Tell me what you spent (*coffee 45*), send a slip, or pick something here.`, 'Menu', HELP_MENU)],
  [/^(?:help|commands|\?|hulp)$/i, ctx => ctx.list(HELP, 'More', HELP_TOPIC_MENU)],
  [/^(?:help|hulp)\s+(?:me\s+)?(?:(?:with|about|on|for|met)\s+)?(?:my\s+|the\s+)?([\p{L} ]{3,30})$/iu, (ctx, m) => { const text = helpAbout(m[1].trim()); return text ? ctx.reply(text) : false; }],
  [/^(?:thanks|thank you|thx|ta|dankie|ok|okay|cool|nice|great|perfect|👍|🙏)$/i, () => true], // no reply needed
  [/^(?:(?:good\s?)?(?:night|nite)(?:\s+(?:night|all|everyone|bot))?|sleep\s+(?:well|tight)|goeie\s?nag|slaap\s+lekker)$/i, ctx => ctx.reply('🌙 Good night!')],
  [/^(?:(?:good\s?)?bye+(?:[\s-]bye)?|see\s+(?:you|ya)(?:\s+(?:later|tomorrow|soon|around))?|totsiens|hamba\s+kahle|sala\s+kahle|take\s+care|have\s+an?\s+(?:good|great|nice|lovely|wonderful)\s+(?:day|evening|night|weekend|week|one|holiday|time|trip))$/i, ctx => ctx.reply('👋 Bye! Send me what you spend, whenever it suits you.')],
  [/^(?:(?:merry|happy|blessed|geseënde)\s+(?:christmas|xmas|x-mas|new\s+year(?:'?s)?|holidays?|festive\s+season|easter|diwali|eid|hanukkah|birthday|kersfees|nuwe\s*jaar)(?:\s+(?:and|en)\s+.{3,30})?|season'?s\s+greetings|compliments\s+of\s+the\s+(?:new\s+)?season)$/i, ctx => ctx.reply('🎉 Thank you, the same to you!')],
  [/^(?:(?:who|what)\s+are\s+(?:you|u)|what(?:'?s|\s+is)\s+this(?:\s+(?:bot|app|number|service))?|what\s+(?:can|do|could|else\s+can)\s+(?:you|u|i|it)\s+do(?:\s+(?:here|for\s+me|with\s+(?:this|you|it)))*|what\s+(?:do|can)\s+i\s+(?:say|send|type|ask)(?:\s+(?:here|you))?|how\s+(?:does|do)\s+(?:this|it|you|things)(?:\s+(?:bot|app|thing|all))*\s+work|how\s+(?:do|can|should)\s+i\s+(?:use|start|begin)(?:\s+(?:with|using|this|it|you|the|bot|app))*|(?:get|getting)\s+started|where\s+do\s+i\s+start)\??$/i, ctx => ctx.list(HELP, 'More', HELP_TOPIC_MENU)],
  [/^(?:how\s+(?:do|can|could|would|should|must)\s+(?:i|we|you|one)|how\s+to|(?:can|could)\s+(?:i|we)|is\s+it\s+possible\s+to|explain(?:\s+to\s+me)?(?:\s+how)?(?:\s+to|\s+i)?)\s+([^\d?]{3,80})\??$/i, (ctx, m) => howTo(ctx, m[1])],

  [/^(?:(my)\s+)?(?:summary|overview|totals?|opsomming)(?:\s+(?:for\s+|of\s+)?(.+))?$/i, (ctx, m) => {
    const period = periodOf(ctx, m[2]);
    return period ? summary(ctx, period, m[1] ? 'me' : undefined) : false;
  }],
  [/^(?:recent|latest|last)(?:\s+(\d{1,2}))?$/i, (ctx, m) => recent(ctx, Number(m[1]) || 5)],
  [/^(?:search|find|soek)\s+(.+)$/i, (ctx, m) => search(ctx, clean(m[1]))],
  [/^compare(?:\s+(.+))?$/i, (ctx, m) => compare(ctx, m[1])],
  ...AFFORD_COMMANDS,
  ...LOOK_UPS,
  [/^(?:left|what'?s left|left to spend|safe to spend|how much (?:can i (?:still )?spend|(?:is )?left|money is left)|can i still spend)\??$/i, ctx => left(ctx)],
  [/^(?:how much|what)(?: money)? (?:do (?:i|we)|have (?:i|we)) (?:still |now |got )*(?:have|got)(?: left| now| in total| altogether)*\??$/i, have],
  [/^(?:(?:what'?s |what is )?(?:my |the )?(?:(?:current|account) )*balance)\??$/i, async ctx => (await showAccounts(ctx)) || left(ctx, { asked: 'balance' })],
  [/^(?:(?:am i|are we)(?: still)? on track|on track|how (?:am i|are we) doing|forecast)\??$/i, onTrack],
  [/^(?:insights?|tips?)$/i, showInsights],
  [/^(?:top|shops|top shops|merchants)$/i, ctx => topShops(ctx)],
  [/^top\s+(1?\d|20)(?:\s+(?:shops|merchants|places))?$/i, (ctx, m) => topShops(ctx, Number(m[1]) || 10)],
  [/^(?:top|biggest|largest)\s+(1?\d|20)\s+(?:expenses|purchases)$/i, async (ctx, m) => ctx.reply(await answerQuestion(ctx.user, { metric: 'largest', limit: Number(m[1]), ...currentMonth(ctx.today) }, ctx))],
  [/^(?:(?:my\s+)?daily\s+average|average\s+(?:per|a|each)\s+day|per\s+day)$/i, async ctx => ctx.reply(await answerQuestion(ctx.user, { metric: 'daily', ...currentMonth(ctx.today) }, ctx))],
  [/^(?:my\s+)?(?:hash)?tags$/i, showTags],
  [/^(?:review|check|to check)$/i, ctx => showReview(ctx)],

  [/^budgets?$/i, ctx => showBudgets(ctx)],
  [/^(?:how\s+much\s+)?(?:is\s+left\s+(?:for|of|on|in)\s+([\p{L} &-]{3,30}?)(?:\s+budget)?|([\p{L} &-]{3,30}?)\s+(?:budget|(?:budget\s+)?left))\??$/iu, (ctx, m) => {
    const category = budgetCategory(ctx, m[1] || m[2]);
    return category ? showBudgets(ctx, category) : false;
  }],
  [/^(?:remove|delete|stop|clear|cancel)\s+(?:(.+?)\s+budget|budget\s+(?:for\s+)?(.+))$/i, (ctx, m) => dropBudget(ctx, m[1] || m[2])],
  [new RegExp(`^(?:${CHANGE}\\s+)?(?:the\\s+|our\\s+)?(?:(.+?)\\s+)?budget(?:\\s+(?:for|of|on)\\s+(.+?))?\\s+(?:to|should\\s+be|must\\s+be)\\s+(\\S*\\d.*)$`, 'i'), (ctx, m) => budget(ctx, `${m[1] || ''} ${m[2] || ''} ${m[3]}`.trim())],
  [/^(?:set\s+)?(?:a\s+)?(?:(my|personal)\s+)?budget\s*:?\s+(.+)$/i, (ctx, m) => budget(ctx, `${m[1] || ''} ${m[2]}`.trim())],
  [/^(?:set\s+)?(?!(?:(?:i|we)\s+)?(?:paid|bought|got|ordered|used|spent|paying|took|had)\s)((?:my\s+)?[\p{L} &-]+?)\s+budget\s+(?:to\s+|of\s+|is\s+)?(\S.*)$/iu, (ctx, m) => (extractAmount(m[2]) ? budget(ctx, `${m[1]} ${m[2]}`) : false)],

  ...INCOME_COMMANDS,

  ...CARD_COMMANDS,

  ...HABIT_COMMANDS,

  ...BILL_COMMANDS,

  [/^(?:(?:(?:my|our|the|new|add|set|start|a)\s+)*(?:savings?\s+)?goals?|how much have i saved(?: so far| up)?)\??$/i, showGoals],
  [/^goal\? (.+)$/i, (ctx, m) => askIfGoal(ctx, m[1])],
  [/^(?:my\s+)?(?:savings|spaargeld)$/i, showSavings],
  [/^(?:remove|delete|cancel|stop)\s+(?:goal\s+(.+)|(.+?)\s+goal)$/i, (ctx, m) => dropGoal(ctx, m[1] || m[2])],
  [new RegExp(`^(?:${CHANGE}\\s+)?(?:the\\s+|my\\s+|our\\s+)?(?:(.+?)\\s+)?goal(?:\\s+(?:for|of)\\s+(.+?))?\\s+(?:to|should\\s+be|must\\s+be)\\s+(.+)$`, 'i'), (ctx, m) => changeGoal(ctx, m[1] || m[2] || '', m[3])],
  [/^(?:new\s+|add\s+|set\s+)?(?:a\s+)?(?:savings?\s+)?goal\s*:?\s+(.+)$/i, (ctx, m) => goal(ctx, m[1])],
  [/^(?:my|our|the)\s+(?:(?:savings?|monthly|yearly|money|financial|main|big|new)\s+)*(?:goal|target)\s+(?!.*\bspend)(.*\d.*)$/i, (ctx, m) => goal(ctx, m[1])],
  [/^(?:my|our|the)\s+(?!(?:daily|weekly|steps?|weight|running|reading|fitness|gym|water|sleep|calorie|protein|sales)\b)(\D{2,30}?)\s+(?:savings?\s+)?goal\s+is\s+(?:now\s+)?(\S*\d.*)$/i, (ctx, m) => goal(ctx, `${m[1]} ${m[2]}`)],
  // "My cap is 120" may have been bought.
  [/^(?:(?:my|our|the)\s+)+(?:(?:(?:spending|monthly|total|overall)\s+)+(?:limit|max(?:imum)?|cap)|limit|max(?:imum)?|cap(?=\s+(?:for|on)\s))\s+(?:(?:for|on|is|of|=)\s+)+(.*\d.*)$/i, (ctx, m) => budget(ctx, m[1])],
  // Plans are goals and budgets, not spending: "i want to save 10000 for a holiday by december".
  [/^(?:(?:i|we)\s*)?(?:(?:want|would like|need|plan|hope|am trying|'?m trying|'?re trying)\s+to\s+)?(?:save|put\s+(?:away|aside))\s+(\S*\d\S*(?:\s\d{3})*)\s+(?:(?:a|per|each|every)\s+month|monthly)(?:\s+(?:for|towards)\s+([^\d]{2,30}))?$/i, (ctx, m) => saveMonthly(ctx, m[1], m[2])],
  [/^(?:(?:i|we)\s*)?(?:want|would like|need|plan|hope|am trying|'?m trying|'?re trying)\s+to\s+save\s+(?:up\s+)?(.*\d.*)$/i, (ctx, m) => goal(ctx, m[1])],
  [/^(?:(?:i\s+am|i'?m|we\s+are|we'?re)\s+)?saving\s+(?:up\s+)?for\s+(.*\d.*)$/i, (ctx, m) => goal(ctx, m[1])],
  [/^(?:(?:i|we)\s+(?:want|would like|need|plan|hope|have)\s+to\s+)?(?:limit|cap)\s+(?:my\s+)?(\D+?)\s+(?:to|at)\s+(\S*\d.*)$/i, (ctx, m) => budget(ctx, `${m[1]} ${m[2]}`)],
  [/^limit\s+(?!less\b)(?:my\s+)?(\D+?)\s+(\d\S*(?:\s\d{3})*)$/i, (ctx, m) => budget(ctx, `${m[1]} ${m[2]}`)],
  [/^limit\s+(?:of\s+)?(\S*\d\S*(?:\s\d{3})*)\s+(?:for|on)\s+(\D+)$/i, (ctx, m) => budget(ctx, `${m[2]} ${m[1]}`)],
  [/^(?:i\s+)?(?:want|would like|need|plan|am trying|'m trying)\s+to\s+spend\s+(?:a\s+)?(?:max(?:imum)?|at\s+most|no\s+more\s+than|only|less\s+than|under)?\s*(?:of\s+)?(\S*\d\S*(?:\s\d{3})*(?:\s+(?:a|per|each|every)\s+(?:day|week|month))?)\s+(?:on|for)\s+(.+)$/i, (ctx, m) => budget(ctx, `${m[2]} ${m[1]}`)],
  [/^(?:i\s+|we\s+)?(?:want|would like|need|have|must|am trying|'m trying)\s+to\s+(?:spend\s+less(?:\s+money)?\s+on|cut\s+(?:down|back)\s+on)\s+([^\d]{2,40})$/i, (ctx, m) => spendLess(ctx, m[1])],
  [/^(?:save|saved)\s+(?!the\s+(?:rhinos?|children|planet|ocean|whales?|turtles?|elephants?|bees|animals)\b)(.+)$/i, (ctx, m) => save(ctx, m[1])],
  [/\d/, (ctx, m) => putAway(ctx, m.input)],
  [/^put\s+(.+)$/i, (ctx, m) => save(ctx, m[1], 1, true)],
  [/^add\s+(.*\d.*?)\s+to\s+(.+)$/i, (ctx, m) => save(ctx, `${m[1]} ${m[2]}`, 1, true)],
  [/^(?:withdraw|withdrew|take|took)\s+(.+?)\s+(?:out\s+)?(?:of|from)\s+(.+)$/i, (ctx, m) => save(ctx, `${m[1]} ${m[2]}`, -1)],
  [/^(?:i\s+)?(?:used?|spent|spend)\s+(\S*\d\S*(?:\s\d{3})*)\s+(?:out\s+)?(?:of|from)\s+(.+)$/i, (ctx, m) => save(ctx, `${m[1]} ${m[2]}`, -1, true)],

  ...ACCOUNT_COMMANDS,

  ...SHARE_OF_LAST_COMMANDS,
  ...PEOPLE_COMMANDS,
  ...SHARING_COMMANDS,
  [/^(?:who(?:m)?\s+do\s+(?:i|we)\s+owe|(?:what|how\s+much)\s+(?:does|do)\s+\S+(?:\s\S+)?\s+owe)\??$/i, ctx => runCommand(ctx, 'owed')],

  ...TRIP_COMMANDS,

  [/^(?:export|excel|spreadsheet|download)(?:\s+(.+))?$/i, (ctx, m) => sendExport(ctx, 'xlsx', m[1])],
  [/^(?:report|pdf)(?:\s+(.+))?$/i, (ctx, m) => sendExport(ctx, 'pdf', m[1])],
  [/^(?:tax|sars)(?:\s+(?:year|report|records|return))?\s+(?:as\s+)?(pdf|excel|export|spreadsheet)(?:\s+(.+))?$/i, (ctx, m) => sendExport(ctx, /pdf/i.test(m[1]) ? 'pdf' : 'xlsx', `for tax ${m[2] || ''}`)],
  [/^(?:tax|sars|vat)(?:\s+(?:year|report|summary))?(?:\s+(?:for\s+)?((?:last|previous|this)(?:\s+year)?|20\d{2}))?$/i, (ctx, m) => tax(ctx, m[1])],

  [/^categories$/i, showCategories],
  [/^(?:add|new|create)\s+category\s+(.+)$/i, (ctx, m) => newCategory(ctx, m[1])],
  [/^(?:remove|delete)\s+category\s+(.+)$/i, (ctx, m) => dropCategory(ctx, m[1])],
  [/^rules?$/i, showRules],
  [/^(.+?)\s+(?:is|are|goes|go)\s+always\s+(?:in\s+|under\s+|to\s+)?(.+)$/i, (ctx, m) => addRule(ctx, m[1], m[2])],
  [/^always\s+(?:file\s+|put\s+)?(.+?)\s+(?:as|under|in)\s+(.+)$/i, (ctx, m) => addRule(ctx, m[1], m[2])],
  [/^forget\s+(?:(?:the\s+)?rule\s+(?:for\s+)?)?(.+)$/i, (ctx, m) => forget(ctx, m[1])],

  [/^(?:household|family|share|members)$/i, household],
  [/^(?:(?:create|start|new)\s+(?:a\s+)?(?:household|family)|(?:household|family)\s+(?:create|start|new))(?:\s+(.+))?$/i, async (ctx, m) => {
    const home = await createHousehold(ctx.user, m[1]);
    return ctx.reply(`👪 *${home.name}* is ready. What you log from now on is shared with everyone in it.\n_${WHAT_IS_SHARED}_\n\n${inviteText(home)}`);
  }],
  [/^join\s+(?:(?:with\s+)?code\s+)?([a-z0-9]{8})$/i, (ctx, m) => join(ctx, m[1])],
  [/^(?:(?:i\s+)?(?:want|would like)\s+to\s+)?join(?:\s+(?:an?|the|my|our|your))?(?:\s+(?:household|family|us|code))?$/i, ctx => ctx.reply(NO_CODE)],
  [/^(?:leave|exit|quit)\s+(?:the\s+|my\s+|our\s+)?(?:household|family)$/i, askToLeave],

  [/^(?:how\s+much|what)\s+(?:did|has|have|does|do)\s+(?!(?:i|we|you|it)\s)(.{2,40}?)\s+(?:spend|spent)(?:\s+(.+?))?\??$/i, (ctx, m) => spentBy(ctx, m[1], m[2])],
  [/^who\s+(?:spent|spends)\s+(?:what|how\s+much|the\s+most|more|most)(?:\s+(.+?))?\??$/i, (ctx, m) => spentBy(ctx, '', m[1])],

  [/^prices?\s+(?:of\s+|for\s+)?(.+)$/i, (ctx, m) => (extractAmount(m[1]) ? false : priceOf(ctx, clean(m[1])))],
  [/^(?:warranty|warranties|returns)$/i, warranties],
  [/^import$/i, ctx => ctx.reply('📥 Send me your bank statement here as a *PDF* or *CSV* file, or upload it on your dashboard. I show you what I found before anything is saved.')],

  [/^(?:(?:my|the|open|show|send|give|me)\s+)*(?:dashboard|link|website|web)$/i, ctx => ctx.link('🌐 Your private dashboard. Anyone with this link can see your expenses, so keep it to yourself.', 'Open dashboard', dashboardUrl(ctx.user))],
  [/^(?:reset|new|change)\s+(?:dashboard\s+)?link$/i, async ctx => {
    const user = await resetToken(ctx.user);
    return ctx.link('🔒 Here is your new dashboard link. The old one no longer works.', 'Open dashboard', dashboardUrl(user));
  }],
  [/^settings$/i, settingsText],
  // "Net salary 20000" came in, and "my net salary is 20000" is what they earn.
  [/^(?=[^\d]*\b(?:my|expected|monthly|is)\b)(?:(?:my|expected|monthly|net+|after[\s-]tax|take[\s-]?home)\s+)+(?:income|salary|pay|wages?)\s*(?:is|=|:)?\s*(.+)$/i, (ctx, m) => setIncome(ctx, m[1])],
  [/^my\s+(?:monthly\s+)?(?:take[\s-]?home|net+)\s*(?:is|=|:)\s*(.+)$/i, (ctx, m) => setIncome(ctx, m[1])],
  [/^(?:income|salary)\s+is\s+(.+)$/i, (ctx, m) => setIncome(ctx, m[1])],
  [/^(?:(?:net+|total|monthly)\s+)*income\s+(\S*\d\S*(?:\s\d{3})*\s+(?:(?:a|per|each|every)\s+(?:month|week|year)|monthly|weekly|yearly))$/i, (ctx, m) => setIncome(ctx, m[1], { only: true })],
  [new RegExp(`^${CHANGE}\\s+(?:my\\s+|the\\s+)?(?:(?:monthly|expected)\\s+)*income\\s+to\\s+(\\S*\\d.*)$`, 'i'), (ctx, m) => setIncome(ctx, m[1])],
  [/^(?:i|we)\s+(?:get|earn|make|get\s+paid|am\s+paid|are\s+paid|work)\s+(?=.*\d.*\b(?:a|per|each|every)\s+day\b)(.+)$/i, (ctx, m) => dayWage(ctx, m[1])],
  [/^(?:i|we)\s+(?:earn|make|get paid|take home)\s+(\S*\d.*)$/i, (ctx, m) => setIncome(ctx, m[1], { only: true })],
  [/^(?:set\s+|change\s+)?currency\s+(?:to\s+)?([a-z]{3})$/i, async (ctx, m) => {
    const before = ctx.user.currency;
    const user = await changeCurrency(ctx.user, m[1]);
    await ctx.done('final', { text: `Send *currency ${before}* to go back.` });
    return ctx.reply(`💱 Everything is now shown in *${user.currency}*, converted at the rate on each day.\nYour income, budgets, goals and what people owe went over at today's rate, so give them a look: *budgets*, *goals*, *settings*.`);
  }],
  [/^(?:set\s+)?time ?zone\s+([a-z]+\/[a-z_/-]+)$/i, async (ctx, m) => {
    try { new Intl.DateTimeFormat('en', { timeZone: m[1] }); } catch { return ctx.reply('I don\'t know that time zone. Use a name such as *Africa/Johannesburg*.'); }
    await setSetting(ctx, { timezone: m[1] });
    return ctx.reply(`🕐 Time zone set to *${m[1]}*.`);
  }],
  [onOrOff('(?:weekly\\s+|monthly\\s+)?summar(?:y|ies)'), async (ctx, m) => {
    const on = !m[1] && !m[2];
    await setSetting(ctx, { summaries: on });
    return ctx.reply(on ? '📊 Summaries are on: every Monday and on the 1st.' : '🔕 No more summaries. Send *start summary* to get them back.');
  }],
  [onOrOff('reminders?'), async (ctx, m) => {
    const on = !m[1] && !m[2];
    await setSetting(ctx, { reminders: on });
    return ctx.reply(on ? '🔔 Reminders are on.' : '🔕 No more reminders. Send *start reminders* to get them back.');
  }],
  [/^stop$/i, async ctx => {
    await setSetting(ctx, { reminders: false, summaries: false });
    return ctx.reply('🔕 I will only answer when you write to me. Send *start summary* or *start reminders* to change that.');
  }],
  // Only a name fits here: "call me on 082…" and "call me later" are not one.
  [new RegExp(`^(?:my name is|call me|(?:change|set)\\s+my\\s+name\\s+to)\\s+(${FULL_NAME})$`, 'iu'), async (ctx, m) => {
    if (/^call me\b/i.test(m[0]) && NOT_A_NAME.test(m[1])) return false;
    const { name } = await setSetting(ctx, { name: cut(m[1], 40) });
    return ctx.reply(`👋 Nice to meet you, ${name}.`);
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
  ...BACK_COMMANDS,
  [/^(?:remove|delete|undo)\s+(.+)$/i, (ctx, m) => deleteByName(ctx, m[1])],
  [/^(stop|cancel|unsubscribe(?:\s+from)?)\s+(.+)$/i, (ctx, m) => cancelByName(ctx, m[2], /^cancel$/i.test(m[1]))],

  // A period by itself: "last week", "november", "today"
  [/^.{3,40}$/, (ctx, m) => {
    const said = m[0].replace(/^so far\s+|\s+so far$/i, '');
    const period = extractPeriod(/^(?:week|weekend|month|year)$/i.test(said) ? `this ${said}` : said, ctx.today);
    // "24/7" and "10/10" are not dates here.
    return period && !clean(period.rest) && !/\d{1,2}(?:st|nd|rd|th)\b|^\d{1,2}\/\d{1,2}$/i.test(m[0]) ? summary(ctx, period) : false;
  }],
  // "groceries", "fuel last month" or "show checkers" without an amount: show that category or shop
  [/^(?:divide|break\s+(?:up|down))(?:\s+(?:it|this|that|the\s+(?:slip|bill|receipt|expense)))?(?:\s+up)?$|^(?:divide|break)\s+(?:it|this|that)\s+(?:up|down)$/i,
    ctx => ctx.reply('➗ *divide it: groceries 200, pets 150* puts each part in its own category. To share it with someone, send *split with Sam*.')],
  // A bare year is an amount here ("groceries 2000"); a year needs "in" to be a period.
  [/^(show\s+(?:me\s+)?(?:my\s+)?)?([\p{L} &'-]{3,40}(?:\s(?:in|for|during)\s20\d{2})?)\??$/u, async (ctx, m) => {
    const period = extractPeriod(m[2], ctx.today);
    const words = clean(period ? period.rest : m[2]).replace(/\s+(?:in|for|during)$/i, '');
    const category = findCategories(words, ctx.custom);
    // A shop by itself is an expense without its amount, so it needs "show" or a period.
    const shop = !category && (m[1] || period) ? findMerchant(words, { isName: true }) : null;
    if (!category && shop?.alias !== words.toLowerCase()) return false;
    const hint = 'To log one now, just send the amount, like *45*.';
    const asked = !period && !m[1];
    const answer = await answerQuestion(ctx.user, { metric: 'total', ...(category ? { category } : { merchant: shop.name }), ...(period || { ...currentMonth(ctx.today), ...(asked && { hint }) }) }, ctx);
    // It may also be an expense without its amount, so a number right after it logs one.
    if (asked) await setSession(ctx.user.phone, 'how-much', { what: m[0], asked: answer.endsWith(hint) });
    await ctx.reply(answer);
    return true;
  }],
];

// What can be longer than a sentence. The others only read what is short.
const LONG_LISTS = [
  [/^budget: (.+)$/i, (ctx, m) => budget(ctx, m[1])],
  [/^bills: (.+)$/i, (ctx, m) => paidOrMonthly(ctx, m[1])],
  ...HABIT_LISTS,
  [/^(?:delete|remove) (.+)$/i, (ctx, m) => deleteByName(ctx, m[1])],
];

/** Only the patterns, for checks on how fast they are. */
export const COMMAND_PATTERNS = COMMANDS.map(([pattern]) => pattern);

/**
 * Run the command in a message, if there is one.
 * @returns {Promise<boolean>} whether it was handled
 */
export async function runCommand(ctx, input) {
  const text = clean(input).replace(/^\//, '').replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ')
    // "R 200" and "200 rand" are one word in the patterns, like "R200".
    .replace(/(?<![\p{L}\d])(R|[$€£]) (?=\d)/giu, '$1').replace(/(?<![\p{L}\d.,])(\d[\d.,]*(?: \d{3})*) ?rands?(?!\p{L})/giu, 'R$1');
  if (!text) return false;
  for (const [pattern, handler] of text.length > 200 ? LONG_LISTS : COMMANDS) {
    const match = text.match(pattern);
    if (match && await handler(ctx, match) !== false) return true;
  }
  return false;
}
