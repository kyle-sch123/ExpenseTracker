// "Can I afford shoes for 800?": what stays to spend this month after that, and whether it fits the budget.

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { listAccounts, together } from '../services/accounts.js';
import { leftToSpend } from '../services/analytics.js';
import { budgetStatus } from '../services/budgets.js';
import { round2 } from '../utils/money.js';
import { cut } from '../utils/text.js';
import { inOwnMoney, typed } from './amounts.js';
import { PAID_IT } from './answers.js';
import { money, paragraphs, plural } from './messages.js';
import { priced } from './plans.js';
import { extractAmount } from './quickAdd.js';

const TIGHT = 0.5; // less than half of what they could spend a day without it

/** The limit it falls under that has the least room for it: that of its category, or the one for everything. */
function limitFor(budgets, category, amount) {
  const [closest] = budgets.filter(b => [category, 'total'].includes(b.category)).sort((a, b) => a.remaining - b.remaining);
  return closest && { ...closest, isOver: amount > closest.remaining };
}

/** What the month looks like with it. */
function verdict(ctx, l, amount, limit) {
  const show = n => money(ctx, n, 0);
  const [after, days] = [round2(l.left - amount), plural(l.daysLeft, 'day')];
  if (after <= 0) {
    if (l.room >= amount && l.forGoals) return `🟠 *Only with money for your goals.* You have ${show(l.room)} after bills, and ${show(l.forGoals)} of that is for your goals.`;
    return l.left > 0 ? `🔴 *Not this month.* You have ${show(l.left)} left to spend, so that is ${show(-after)} too much.`
      : `🔴 *Not this month.* Nothing is left to spend: ${show(round2(l.spent + l.comingBills))} is spent or still due, of ${show(l.expected)} coming in.`;
  }
  const perDay = round2(after / l.daysLeft);
  const stays = `After that you have ${show(after)} left for ${days}: ${show(perDay)} a day instead of ${show(l.perDay)}.`;
  if (limit?.isOver) return `🟠 *There is money for it, but it goes over your budget.* ${stays}`;
  return perDay < l.perDay * TIGHT ? `🟠 *Yes, but then it gets tight.* ${stays}` : `🟢 *Yes.* ${stays}`;
}

async function canAfford(ctx, words) {
  const { user, today, custom } = ctx;
  const thing = priced(words);
  const said = thing?.amount || extractAmount(words);
  if (!(said?.amount > 0) || (!thing && /\p{L}{2}/u.test(said.rest))) return false;
  const [{ amount, note }, l, budgets] = await Promise.all([inOwnMoney(ctx, said), leftToSpend(user, today), budgetStatus(user, today)]);
  if (!l.hasIncome) {
    const accounts = await listAccounts(user);
    if (!accounts.length) return ctx.invite('🤔 I can\'t tell yet, because I don\'t know what comes in. Send for example *my income is 25000*, and ask me again.', 'income');
    const have = together(accounts);
    return ctx.reply(`🏦 You have ${money(ctx, have)} in your accounts, so that leaves ${money(ctx, round2(have - amount))}.\n\n_I don't look at your bills yet. Tell me what comes in, like *my income is 25000*, and I do._`);
  }

  const name = thing?.name || '';
  const limit = limitFor(budgets, name && (matchCategory(name, custom) || findMerchant(name, { isName: true })?.category), amount);
  const budget = limit && `Your ${limit.category === 'total' ? 'total' : `*${limit.label}*`} budget has ${money(ctx, Math.max(0, limit.remaining), 0)} left${limit.isOver ? `, ${money(ctx, round2(amount - Math.max(0, limit.remaining)), 0)} less than that` : ''}.`;
  const [it, sum] = [name.toLowerCase(), typed(ctx, said)];
  return ctx.ask(paragraphs(verdict(ctx, l, amount, limit), budget, note), !name ? [] : [
    { id: cut(`cmd:goal ${it} ${sum}`, 256), title: '🎯 Save up for it', also: '(?:yes )?(?:start )?(?:a )?(?:savings? )?goal|sav(?:e|ing)(?: up)?(?: for (?:it|that|this|them))?' },
    { id: cut(`log:${it} ${sum}`, 256), title: '✅ I bought it', also: `${PAID_IT}|(?:i )?(?:have |already |just )*(?:bought|buy|got|ordered) (?:it|them|that)(?: already| now)?` },
  ], { isLookUp: true });
}

const HAVE = '(?:do\\s+(?:i|we)\\s+(?:still\\s+)?have|have\\s+(?:i|we)\\s+(?:still\\s+)?got|is\\s+there)';
export const AFFORD_COMMANDS = [
  [new RegExp(`^(?:so\\s+|and\\s+)?(?:(?:can|could|should|may|shall)\\s+(?:i|we)\\s+(?:(?:still|really|even|also|maybe)\\s+)*(?:afford|buy|order|spend|get(?!\\s+(?:r\\s?)?\\d))|${HAVE}\\s+(?:(?:enough|money)\\s+)*(?:left\\s+)?(?:for|to\\s+(?:buy|get|spend)))\\s+(.*\\d.*?)\\s*\\?*$`, 'i'), (ctx, m) => canAfford(ctx, m[1])],
];
