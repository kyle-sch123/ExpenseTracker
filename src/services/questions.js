// Questions about spending. A question becomes a small, fixed query (by our own
// parser, or by Gemini for harder sentences) and the numbers come from the
// database, so an answer is never made up.

import { formatMoney, round2 } from '../utils/money.js';
import { addDays, extractPeriod, formatDay, fromYmd, isYmd, monthRange, relativeDay, toYmd } from '../utils/dates.js';
import { oneLine } from '../utils/text.js';
import { categoryEmoji, categoryLabel, isIncomeCategory, matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { looksLikeQuestion, paymentMethod } from '../bot/quickAdd.js';
import { byCategory, byMerchant, costOf, loadEntries, monthlyTrend, previousPeriod, purchases, totals } from './analytics.js';

const FILLER = /\b(?:how much|how many|how often|what|whats|what's|did|do|does|have|has|had|i|we|me|my|our|spend|spent|spending|cost|costs|paid|pay|the|a|an|on|at|for|in|to|of|was|is|are|total|altogether|money|go|went|gone|show|all|list|times|time|so far|please|buy|bought|expenses?|purchases?|transactions?|slips?|receipts?|average|on average|per|usually|biggest|largest|highest|most|expensive|top|this|get|got|many|much|been|by|with|using)\b/gi;

// Words people use for more than one category.
const GROUPS = { food: ['groceries', 'dining'], 'food and drink': ['groceries', 'dining'], kos: ['groceries', 'dining'], car: ['gas', 'transport'] };
// Ways of saying a category that are not single words.
const SAID_AS = [[/\b(?:eat(?:ing|en)? out|ate out|uit ?eet)\b/g, 'dining'], [/\bwhat(?:'?s| is| was)\b/g, 'what']];
const BUSINESS = /\b(?:for (?:my |the )?(?:work|business)|(?:work|business)(?: expenses?)?)\b/;

/** The category or categories a word stands for, or null. */
export function findCategories(text, custom = []) {
  const word = String(text || '').trim().toLowerCase();
  const own = custom.some(c => c.name === word);
  return (!own && GROUPS[word]) || matchCategory(word, custom, { exact: true });
}

/**
 * Read common questions without AI: "how much did I spend on fuel last month?"
 * Returns null when the sentence has words left over that we do not understand:
 * guessing that they are a shop gives "nothing found" for a question Gemini can read.
 */
export function parseQuestion(text, { today, custom = [] }) {
  let input = String(text).slice(0, 300).toLowerCase().replace(/[’`]/g, "'").replace(/[?!.]+\s*$/g, '').trim();
  for (const [said, meant] of SAID_AS) input = input.replace(said, meant);
  const looksRight = /\b(?:how much|how many|how often|spend|spent|spending|cost|total|biggest|largest|highest|average|expensive|earn|earned|income|hoeveel|dining)\b/.test(input);
  if (!looksRight) return null;
  if (/\b(?:compare|compared|versus|vs|than|save|afford|should|budget|why|predict|will)\b/.test(input)) return null;
  // "We ended up spending two hundred rand at Spar" tells, it does not ask.
  if (!looksLikeQuestion(text) && (input.split(/\s+/).length > 10 || /\b(?:rands?|bucks|hundred|thousand|honderd|duisend)\b/.test(input))) return null;

  let metric = 'total';
  if (/\b(?:how many|how often)\b/.test(input)) metric = 'count';
  if (/\b(?:average|usually)\b/.test(input)) metric = 'average';
  if (/\b(?:biggest|largest|highest|most expensive|top)\b/.test(input)) metric = 'largest';
  if (/\b(?:earn|earned|income|make|made)\b/.test(input)) metric = 'income';

  const period = extractPeriod(input, today);
  if (period) input = period.rest;
  const query = { metric, ...(period || defaultPeriod(today)) };
  delete query.rest;
  if (BUSINESS.test(input)) { query.business = true; input = input.replace(BUSINESS, ' '); }
  const words = input.replace(/\b(?:earn|earned|income|make|made)\b/g, ' ').replace(FILLER, ' ').replace(/[^\p{L}\d&' -]/gu, ' ').split(/\s+/).filter(Boolean);
  const paid = words.findIndex(w => paymentMethod(w));
  if (paid >= 0) query.paymentMethod = paymentMethod(words.splice(paid, 1)[0]);
  const subject = words.join(' ').replace(/^(?:and|&)\s+|\s+(?:and|&)$/g, '');
  if (!subject) return query;

  const merchant = findMerchant(subject, { isName: true });
  // "transport and fuel": each part its own category.
  const parts = subject.split(/\s+(?:and|&|or)\s+/).map(part => findCategories(part, custom));
  const category = findCategories(subject, custom) || (parts.every(Boolean) ? [...new Set(parts.flat())] : null);
  if (merchant && merchant.alias === subject.replace(/[^a-z0-9 ]/g, '').trim()) query.merchant = merchant.name;
  else if (category) query.category = category;
  else if (merchant) query.merchant = merchant.name;
  else return null;
  return query;
}

function defaultPeriod(today) {
  const [y, m] = today.split('-').map(Number);
  return { ...monthRange(y, m), label: 'this month', kind: 'month' };
}

const describeRange = (from, to) => (from === to ? `on ${formatDay(from)}` : `${formatDay(from)} – ${formatDay(to)}`);

/** Turn Gemini's answer into the same kind of query, checking every field. */
export function queryFromAi(ai, { today }) {
  if (!ai || !ai.metric || ai.metric === 'none') return null;
  const range = (from, to) => {
    if (!isYmd(from) || !isYmd(to) || from > to) return null;
    const [y, m] = from.split('-').map(Number);
    const month = monthRange(y, m);
    const wholeMonth = from.endsWith('-01') && toYmd(month.start) === from
      && (addDays(to, 1) === toYmd(month.end) || (to === today && from.slice(0, 7) === today.slice(0, 7)));
    return {
      ...(wholeMonth ? month : { start: fromYmd(from), end: fromYmd(addDays(to, 1)) }),
      label: wholeMonth && from.slice(0, 7) === today.slice(0, 7) ? 'this month' : describeRange(from, to),
      kind: wholeMonth ? 'month' : 'custom',
    };
  };
  const query = { metric: ai.metric, ...(range(ai.from, ai.to) || defaultPeriod(today)) };
  if (ai.category) query.category = ai.category;
  if (ai.merchant) query.merchant = oneLine(ai.merchant, 80);
  if (ai.item) query.item = oneLine(ai.item, 80);
  if (ai.payment_method) query.paymentMethod = oneLine(ai.payment_method, 40);
  if (ai.business_only) query.business = true;
  if (ai.metric === 'compare') query.compare = range(ai.compare_from, ai.compare_to);
  return query;
}

/** Look the answer up and phrase it for chat. */
export async function answerQuestion(user, query, { today, custom = [] }) {
  const money = n => formatMoney(n, user.currency);
  const { metric, start, end, label } = query;
  const filters = {
    start, end, category: query.category, merchant: query.merchant, item: query.item,
    search: query.search, paymentMethod: query.paymentMethod, business: query.business,
  };
  const subject = [
    query.category && [query.category].flat().map(c => `${categoryEmoji(c, custom)} ${categoryLabel(c)}`).join(' and '),
    query.merchant && `at ${query.merchant}`,
    query.item && `with “${query.item}” on the slip`,
    query.search && `matching “${query.search}”`,
    query.paymentMethod && `paid by ${query.paymentMethod}`,
    query.business && 'for business',
  ].filter(Boolean).join(' ');

  const entries = await loadEntries(user, filters);
  const income = metric === 'income' || isIncomeCategory(query.category);
  const relevant = purchases(entries.filter(e => e.type === (income ? 'income' : 'expense')));
  const sums = totals(entries);
  const title = `${subject ? `${subject}, ` : ''}${label}`;

  if (!relevant.length) return `🔍 Nothing found: ${title}.${query.hint ? `\n\n${query.hint}` : ''}`;
  const line = e => `• ${e.merchant}: ${money(costOf(e))} (${relativeDay(e.date, today)})`;
  const largest = () => [...relevant].sort((a, b) => costOf(b) - costOf(a)).slice(0, 5).map(line).join('\n');

  if (income) {
    return `💰 *${money(sums.income)}* received, ${title}\n\n${relevant.slice(0, 5).map(line).join('\n')}`;
  }
  switch (metric) {
    case 'count':
      return `🧮 *${relevant.length}* ${relevant.length === 1 ? 'expense' : 'expenses'}, ${title}\nTogether ${money(sums.spent)}, ${money(sums.average)} on average.`;
    case 'average': {
      const days = Math.max(1, Math.round((Math.min(end, fromYmd(addDays(today, 1))) - start) / 86_400_000));
      return `📐 *${money(sums.average)}* per expense, ${title}\n${relevant.length} expenses, ${money(sums.spent)} in total, ${money(round2(sums.spent / days))} a day.`;
    }
    case 'largest':
      return `🔝 *Biggest expenses*, ${title}\n\n${largest()}`;
    case 'list':
      return `🧾 *${relevant.length} expenses, ${money(sums.spent)}*, ${title}\n\n${relevant.slice(0, 10).map(line).join('\n')}${relevant.length > 10 ? `\n…and ${relevant.length - 10} more` : ''}`;
    case 'by_merchant':
      return `🏪 *${money(sums.spent)}*, ${title}\n\n${byMerchant(entries).slice(0, 8).map(m => `• ${m.label}: ${money(m.total)} (${m.count}×)`).join('\n')}`;
    case 'by_month': {
      const months = Math.min(12, Math.max(2, Math.round((end - start) / (30.4 * 86_400_000))));
      const trend = await monthlyTrend(user, { months, endMonth: toYmd(new Date(Math.min(end - 1, fromYmd(today)))).slice(0, 7), category: query.category });
      return `📈 *Per month*${subject ? `, ${subject}` : ''}\n\n${trend.map(t => `• ${t.label}: ${money(t.spent)}`).join('\n')}`;
    }
    case 'compare': {
      const other = query.compare || { ...previousPeriod({ start, end }, query.kind, today), label: 'the period before' };
      const before = totals(await loadEntries(user, { ...filters, start: other.start, end: other.end })).spent;
      const difference = round2(sums.spent - before);
      const change = before > 0 ? ` (${difference > 0 ? '+' : ''}${Math.round(difference / before * 100)}%)` : '';
      return `⚖️ ${subject || 'Spending'}\n• ${label}: *${money(sums.spent)}*\n• ${other.label}: ${money(before)}\n\n${difference === 0 ? 'Exactly the same.' : `${money(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'}${change}`}`;
    }
    default: {
      const detail = query.category || query.merchant || query.item || query.search
        ? relevant.slice(0, 5).map(line)
        : byCategory(entries).slice(0, 5).map(c => `${categoryEmoji(c.key, custom)} ${c.label}: ${money(c.total)}`);
      return `💸 *${money(sums.spent)}*, ${title}\n${relevant.length} ${relevant.length === 1 ? 'expense' : 'expenses'}\n\n${detail.join('\n')}`;
    }
  }
}
