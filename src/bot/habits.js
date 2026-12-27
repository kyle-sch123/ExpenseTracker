// What somebody usually spends: "I spend about 3000 a month on groceries", "my expenses are 12000 a month".
// Nothing was bought, so nothing is saved. What differs from month to month is worth a limit, and what is always the same is a bill.

import { categoryLabel, isIncomeCategory } from '../config/categories.js';
import { addDays, fromYmd } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { IS_THEIR_PAY } from './aboutMe.js';
import { typed } from './amounts.js';
import { EACH_MONTH, PAID_IT, onADay, otherSum, paidOn } from './answers.js';
import { newBill, paidOrMonthly } from './bills.js';
import { lastOne, tryCorrection } from './entries.js';
import { clean } from './messages.js';
import { ABOUT, ALWAYS_THE_SAME, PER, SAYS_WHAT, SUM, monthlyKind, per, readRate, usualCategory } from './monthly.js';
import { extractAmount } from './quickAdd.js';

const EVERYTHING = /^(?:(?:total|monthly|average|usual|normal|regular|living|household)\s+)*(?:expenses?|spending|costs|outgoings)$/i;
// "My bills are 8000 a month": of each one by itself they can be reminded.
const SEVERAL = /^(?:(?:all|total|monthly|regular)\s+)*(?:bills|debit\s+orders|subscriptions|fixed\s+(?:costs|expenses))$/i;
const OWN_PAY = /^(?:(?:monthly|weekly|net+|gross|take[\s-]?home|total|basic)\s+)*(?:income|salary|pay|wages?)$/i;
const OFTEN = '(?:(?:usually|normally|generally|typically|mostly|probably|always|only|just|on\\s+average)\\s+)*';
export const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
export const DAYS_A_WEEK = new RegExp(`[\\s,]*\\b(?:(?:for|and)\\s+)?([1-7]|${NUMBERS.join('|')})\\s+(?:days?|times)\\s+(?:a|per|every|each)\\s+week\\b`, 'i');
const MOSTLY = '(?:usually|normally|generally|typically|mostly|on\\s+average)';

/**
 * @param {{ what?: string, sum: string, per: string, isPrice?: boolean, isVague?: boolean, isShort?: boolean }} said - isPrice: "my gym costs 450 a
 *   month". isVague: "I usually spend 300 on airtime". isShort: "lunch 50 a day", which may be what they bought today
 */
async function habit(ctx, { what = '', sum, per, isPrice, isVague, isShort }) {
  const amount = extractAmount(sum);
  if (!amount || amount.rest) return false;
  const name = clean(what);
  if (/^(?:how\s+(?:much|many)|what|who|which|where|when)\b|\b(?:limit|max(?:imum)?|cap|budget|goal|target)$/i.test(name) || IS_THEIR_PAY.test(name)) return false;
  if (/^(?:it|that|this)$/i.test(name)) {
    const entry = await lastOne(ctx);
    return Math.abs(entry?.total) === amount.amount && per !== 'day' ? tryCorrection(ctx, `it's ${per}ly`) : false;
  }
  if (SEVERAL.test(name)) {
    const rhythm = `${per === 'day' ? 'dai' : per}ly`;
    return ctx.refuse(`👍 Good to know. Nothing was paid now, so I saved nothing.\nWhich ones are they? Send for example *rent 5000, gym 450*, and I remind you of each.`, [
      { id: `say:bill ${name} ${typed(ctx, amount)} ${rhythm}`, title: '🔁 Keep it as one', isYes: true, also: '(?:keep |save )?(?:it |them )?(?:as )?one(?: bill)?' }, { id: 'never-mind', title: 'No', isNo: true },
    ], { typed: [{ id: `list:${rhythm}` }] });
  }
  if (OWN_PAY.test(name)) return false; // "my income is 25000 a month"
  const isAll = !name || EVERYTHING.test(name);
  const category = isAll ? null : usualCategory(name, ctx.custom);
  const today = isShort && per === 'day' && { id: `log:${name} ${typed(ctx, amount)}`, title: '✅ I paid it today', also: `${PAID_IT}|today|just today` };
  if (today && !category) {
    return ctx.refuse(`👍 Good to know. Do you pay *${formatMoney(amount.amount, amount.currency || ctx.user.currency)}* for *${name}* on most days, or was it just now? I count what you pay on the day itself.`, [
      today, { id: 'never-mind', title: 'On most days', isNo: true, also: '(?:on )?most.*|(?:almost )?(?:every|each) (?:work ?|week ?)?day|daily|usually|always' },
    ]);
  }
  const isFixed = !today && (!category || ALWAYS_THE_SAME.has(category) || isIncomeCategory(category) || /\b(?:loan|bond|mortgage|instal?ments?|repayments?|lease|contract|fees?)$/i.test(name));
  if (!isAll && isFixed && isVague) return paidOrMonthly(ctx, `${name} ${typed(ctx, amount)}`);
  if (!isAll && isFixed) return isPrice && per !== 'day' ? newBill(ctx, `${name} ${typed(ctx, amount)} ${per}ly`) : false;

  const limit = `${typed(ctx, amount)} a ${per}`;
  const label = category && categoryLabel(category);
  return ctx.refuse(`👍 Good to know. Nothing was bought, so I saved nothing.\nShall I make *${formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: 0 })} a ${per}* your limit${label ? ` for *${label}*` : ' for everything together'}? Then I warn you when you get close to it.`, [
    { id: `say:budget ${label ? `${label.toLowerCase()} ` : ''}${limit}`, title: '🎯 Yes, set it', isYes: true },
    ...(today ? [today] : []),
    ...(isAll || per === 'day' ? [] : [{ id: `say:bill ${name} ${typed(ctx, amount)} ${per}ly`, title: '🔁 It is a fixed bill', also: "(?:it'?s |it is )?(?:a )?(?:fixed |monthly |weekly )?bill" }]),
    { id: 'never-mind', title: 'No', isNo: true },
  ], { typed: [otherSum(`budget ${label ? `${label.toLowerCase()} ` : ''}%s a ${per}`, per)] });
}

/** "Groceries 3000 a month", "lunch 50 a day", "taxi 40 a day, 5 days a week": what they usually spend. Not when it is always the same: "gym 450 a month". */
function rate(ctx, text) {
  const days = text.match(DAYS_A_WEEK);
  const { what, sum, per: often } = readRate(days ? text.replace(days[0], ' ').trim() : text) || {};
  if (!what) return false;
  if (often !== 'day') return !days && monthlyKind(what) === 'limit' && habit(ctx, { what, sum, per: often, isShort: true });
  if (isIncomeCategory(usualCategory(what, ctx.custom))) return false;
  const amount = days && extractAmount(sum);
  if (!amount) return habit(ctx, { what, sum, per: often, isShort: true });
  const times = NUMBERS.indexOf(days[1].toLowerCase()) + 1 || Number(days[1]);
  return habit(ctx, { what, sum: typed(ctx, { ...amount, amount: round2(amount.amount * times) }), per: 'week', isShort: true });
}

const DAYS_SO_FAR = ctx => fromYmd(ctx.today).getUTCDay() || 7; // of this week, which starts on a monday
/** "Lunch 50 every day this week": that can be three days or five. */
function eachDay(ctx, what, sum, which) {
  const amount = extractAmount(sum);
  const name = clean(what).replace(/^\p{Ll}/u, c => c.toUpperCase());
  if (!amount || amount.rest || !name || SAYS_WHAT.test(name)) return false;
  const isLast = /^last$/i.test(which);
  const [soFar, one] = [DAYS_SO_FAR(ctx), typed(ctx, amount)];
  const when = isLast ? ` ${addDays(ctx.today, -soFar - 2)}` : ''; // the friday
  const days = (isLast ? [5, 6, 7] : [soFar, soFar - 1, soFar - 2]).filter(n => n > 1);
  const inFull = n => formatMoney(round2(n * amount.amount), amount.currency || ctx.user.currency, { decimals: 0 });
  return ctx.refuse(`🤔 *${name}*, ${inFull(1)} a day: on how many days ${isLast ? 'last' : 'this'} week?${days.length ? '\n_Is it another number? Just send it, like *4*._' : ''}`, [
    ...days.slice(0, isLast ? 3 : 2).map(n => ({ id: `log:${name} ${n} x ${one}${when}`, title: `${n} days: ${inFull(n)}` })),
    ...(isLast ? [] : [{ id: `log:${name} ${one}`, title: 'Only today', also: '(?:just )?(?:today|once|one|1)(?: day)?' }]),
  ], { typed: [{ id: `log:${name} %s x ${one}${when}`, fill: '(?:(?:only|just|about|on|for)\\s+)*([2-7])(?:\\s+(?:work(?:ing)?\\s?|week\\s?)?days?)?' }] });
}

const COMES_IN = /\b(?:money|allowance|tips?|wages?|commission|stipend|pay|per\s+diem)\b/i;
/** "I get 50 pocket money a day": on how many days of a week? "I get 20 bread a day" is what they buy. */
function getsPerDay(ctx, sum, what) {
  const amount = extractAmount(sum);
  if (!amount || amount.rest || /^from\b/i.test(what)) return false;
  const name = clean(what);
  if (!COMES_IN.test(name)) return habit(ctx, { what: name, sum, per: 'day', isShort: true });
  const say = n => `say:i get ${typed(ctx, { ...amount, amount: round2(n * amount.amount) })} ${name.toLowerCase()} a week`;
  return ctx.refuse(`💰 On how many days a week do you get that *${formatMoney(amount.amount, amount.currency || ctx.user.currency)}*? Then I know what comes in.\n_Is it another number? Just send it, like *3*._`, [
    { id: say(5), title: '5 days a week' }, { id: say(7), title: 'Every day', also: 'all week|the whole week|daily|7(?: days?)?' },
  ], { typed: [1, 2, 3, 4, 5, 6].map(n => ({ id: say(n), also: `(?:${n}|${NUMBERS[n - 1]})(?: days?)?(?: (?:a|per) week)?` })) });
}

/** "Rent 8500; taxi 1200; uber 800": what comes back as a bill, and what can have a limit, by category. Null when a part can't be read. */
function sortedOut(ctx, said) {
  const list = said.split(/\s*;\s+/).map(one => {
    const amount = extractAmount(one);
    return { amount, name: clean(amount?.rest) };
  });
  if (list.some(one => !one.name)) return null;
  const [bills, limits] = [[], new Map()];
  for (const one of list) {
    const category = monthlyKind(one.name) === 'limit' ? usualCategory(one.name, ctx.custom) : null;
    if (!category || isIncomeCategory(category)) { bills.push(one); continue; }
    const label = categoryLabel(category);
    limits.set(label, { ...one.amount, amount: one.amount.amount + (limits.get(label)?.amount || 0) });
  }
  const inFull = ({ amount, currency }) => formatMoney(amount, currency || ctx.user.currency, { decimals: 0 });
  return {
    list, bills, limits,
    lines: [...bills.map(({ name, amount }) => `🔁 ${name.replace(/^./, c => c.toUpperCase())}: *${inFull(amount)}*`), ...[...limits].map(([label, amount]) => `🎯 ${label}: *${inFull(amount)}*`)].join('\n'),
    budget: `budget ${[...limits].map(([label, amount]) => `${label.toLowerCase()} ${typed(ctx, amount)}`).join(', ')}`,
  };
}

/** "Limits? groceries 4000; petrol 1500", from "I spend 4000 a month on groceries and 1500 on petrol" (aboutMe.js). "Limits a week?" is for a week. */
async function askLimits(ctx, said, often = 'month') {
  const { limits, bills, lines, budget } = sortedOut(ctx, said) || {};
  if (!limits || bills.length) return false;
  const isOne = limits.size === 1;
  return ctx.refuse(`👍 Good to know. ${ctx.isPart ? 'That is what you usually spend, so I logged nothing for it' : 'Nothing was bought, so I saved nothing'}.\nShall I make ${isOne ? 'this your limit' : 'these your limits'} for a ${often}? Then I warn you when you get close.\n${lines}`, [
    { id: `say:${budget}${often === 'month' ? '' : ` a ${often}`}`, title: `🎯 Yes, set ${isOne ? 'it' : 'them'}`, isYes: true }, { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

/** "Per month? rent 8500; groceries 4000", from somebody who tells what they earn. Is that for a month, or was it paid just now? */
async function askPerMonth(ctx, said) {
  const { list, limits, bills, lines, budget } = sortedOut(ctx, said) || {};
  if (!list) return false;
  const [these, them] = list.length > 1 ? ['these', 'them'] : ['this', 'it'];
  const question = `🤔 Do you pay ${these} every month, or did you pay ${them} just now?\n${lines}`;
  const monthly = [...bills.map(({ name, amount }) => `bill ${name} ${typed(ctx, amount)} monthly`), ...(limits.size ? [budget] : [])].join('\n');
  const paid = list.map(({ name, amount }) => `${name} ${typed(ctx, amount)}`);
  const then = bills.length ? 'I remind you of what has a 🔁 (or type *every month on the 25th*). What has a 🎯 becomes a limit' : `I make ${limits.size > 1 ? 'these your limits' : 'this your limit'}`;
  return ctx.refuse(`${question}\n\n_Every month: ${then}, and I warn you when you get close to it._`, [
    { id: `say:${monthly}`, title: '🔁 Every month', also: EACH_MONTH },
    { id: `log:${paid.join('\n')}`, title: `✅ I paid ${them}`, also: PAID_IT },
  ], { typed: [...(bills.length ? [onADay(monthly)] : []), paidOn(paid)] });
}

// "I pay 450 a month for the gym" is a bill, and what is paid by the day is not.
const SPEND = '(?:spend|use|need|pay(?=.*\\b(?:day|daily)\\b))';
const EACH_DAY = '(?:(?:a|per|each|every)\\s+(?:work(?:ing)?\\s?|week\\s?)?day|daily)';
// These lists can be longer than other commands.
export const HABIT_LISTS = [
  [/^limits(?: a (week))?\? (.+)$/i, (ctx, m) => askLimits(ctx, m[2], m[1]?.toLowerCase())],
  [/^per month\? (.+)$/i, (ctx, m) => askPerMonth(ctx, m[1])],
];
export const HABIT_COMMANDS = [
  ...HABIT_LISTS,
  [/^(?=[^\d]{2,45}\d)(?=.*\b(?:(?:a|per|each|every)\s+(?:day|week|month)|daily|weekly|monthly)\b)(.{5,120})$/i, (ctx, m) => rate(ctx, m[1])],
  [new RegExp(`^(?:(?:my|our)\\s+)?([^\\d]{2,40}?)[\\s:]+${ABOUT}${SUM}\\s+${EACH_DAY}[\\s,]+(this|last)\\s+week$`, 'i'), (ctx, m) => eachDay(ctx, m[1], m[2], m[3])],
  [new RegExp(`^(?:i|we)\\s+(?:spent|paid|used)\\s+${ABOUT}${SUM}\\s+${EACH_DAY}\\s+(?:on|for)\\s+(.+?)[\\s,]+(this|last)\\s+week$`, 'i'), (ctx, m) => eachDay(ctx, m[2], m[1], m[3])],
  [new RegExp(`^(?:i|we)\\s+(?:spent|paid|used)\\s+${ABOUT}${SUM}\\s+${EACH_DAY}\\s+(this|last)\\s+week\\s+(?:on|for)\\s+(.+)$`, 'i'), (ctx, m) => eachDay(ctx, m[3], m[1], m[2])],
  [new RegExp(`^(?:i|we)\\s+${OFTEN}(?:get|receive|make)\\s+${ABOUT}${SUM}\\s+([^\\d]{2,30}?)\\s+${EACH_DAY}$`, 'i'), (ctx, m) => getsPerDay(ctx, m[1], m[2])],
  [new RegExp(`^(?:i|we)\\s+${OFTEN}${SPEND}\\s+${OFTEN}${ABOUT}${SUM}\\s+${PER}(?:\\s+(?:on|for)\\s+(.+))?$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], per: per(m[2], m[3]), what: m[4] })],
  [new RegExp(`^(?:i|we)\\s+${OFTEN}${SPEND}\\s+${OFTEN}${ABOUT}${SUM}\\s+(?:on|for)\\s+(.+?)\\s+${PER}$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], what: m[2], per: per(m[3], m[4]) })],
  // "I usually spend 300 on airtime"
  [new RegExp(`^(?:i|we)\\s+(?:${MOSTLY}\\s+(?:spend|pay)|(?:spend|pay)\\s+${MOSTLY})\\s+${ABOUT}${SUM}\\s+(?:on|for)\\s+(.+)$`, 'i'), (ctx, m) => habit(ctx, { sum: m[1], what: m[2], per: 'month', isVague: true })],
  [new RegExp(`^(?:(?:my|our|the)\\s+)?([^\\d]{2,40}?)\\s+(is|are|costs?|comes?\\s+to|adds?\\s+up\\s+to)\\s+(?:(?:me|us)\\s+)?${OFTEN}${ABOUT}${SUM}\\s+${PER}$`, 'i'),
    (ctx, m) => habit(ctx, { what: m[1], sum: m[3], per: per(m[4], m[5]), isPrice: true })],
];
