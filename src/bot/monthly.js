// What people pay every month is of two kinds. The rent is the same each time: a bill, with a reminder.
// Groceries are about as much: a limit, with a warning. Nothing here looks in the database.

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';

/** The same every month, so its price is a fact about it. "The plumber is 850" is a purchase. */
const IS_FIXED = new RegExp('(?:\\b(?:rent|rental|lease|levy|levies|rates|wi-?fi|internet|fibre|electricity|water|lights|utilities|insurance|assurance|medical\\s+aid|hospital\\s+plan|gym|creche|day\\s?care|aftercare'
  + '|(?:school|varsity|university|college|gym|club|tuition|membership)\\s+fees|subscriptions?|memberships?|contract|instal?ments?|repayments?|(?:car|vehicle|house|home|bond|loan)\\s+payments?|policy|policies|premiums?|debit\\s+orders?|bills|(?:fixed|monthly)\\s+(?:costs|expenses|payments)|annuity|alimony|child\\s+(?:support|maintenance)'
  + '|(?:cell\\s?|tele)?phone\\s+bill|domestic|gardener|nanny|netflix|showmax|dstv|spotify|tithes?|pocket\\s+money|(?:veg(?:gie|etables?)?|fruit|meal|snack|wine|coffee)\\s+(?:box|club)|(?:bus|train|gautrain|weekly|monthly|season)\\s+(?:ticket|pass|card)|school\\s+(?:transport|bus|lunch(?:es)?)|lift\\s?club)|^maintenance)$', 'i');
export const IS_LOAN = /\b(?:loan|bond|mortgage)$/i;
const IS_CAR = /^(?:car|vehicle|bakkie)$/i;
/** What is paid here does not differ much from month to month. */
export const ALWAYS_THE_SAME = new Set(['home', 'utilities', 'airtime', 'subscriptions', 'insurance', 'education', 'health', 'fees', 'savings']);
const DAY_BY_DAY = new Set(['groceries', 'dining', 'gas']);
const OFTEN = new Set([...DAY_BY_DAY, 'transport']);
const A_BOTTLE = 50; // "water is 15"

/** Whether it has a fixed price each month, by its name alone. */
export const isFixed = (name, sum = Infinity) => IS_LOAN.test(name) || IS_CAR.test(name) || (IS_FIXED.test(name) && !(/^water$/i.test(name) && sum < A_BOTTLE));

/**
 * @param {string} name - of what they pay every month
 * @returns {'bill'|'limit'|null} null when nothing says which of the two
 */
export function monthlyKind(name) {
  if (isFixed(name)) return 'bill';
  const category = matchCategory(name);
  if (category) return ALWAYS_THE_SAME.has(category) ? 'bill' : 'limit';
  // "Uber 800" differs too. At a clothing shop it is the account that is paid off.
  const shop = findMerchant(name, { isName: true });
  return shop && (OFTEN.has(shop.category) ? 'limit' : 'bill');
}

export const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s+(?:usd|eur|gbp|euros?|dollars?|pounds?))?)';
export const ABOUT = '(?:(?:about|around|roughly|approximately|approx\\.?|more\\s+or\\s+less|up\\s+to)\\s+)?';
export const PER = '(?:(?:a|per|each|every)\\s+(day|week|month)|(daily|weekly|monthly))(?:\\s+on\\s+average)?';
const PERIOD = { daily: 'day', weekly: 'week', monthly: 'month' };
/** What PER found: "day", "week" or "month". */
export const per = (a, b) => (a || PERIOD[b.toLowerCase()]).toLowerCase();

const RATE = new RegExp(`^(?:(?:my|our)\\s+)?([^\\d]{2,40}?)[\\s:]+(?:(?:is|are)\\s+)?${ABOUT}${SUM}\\s+${PER}[.!]*$`, 'i');
// These do say what it is: a bill, a plan, somebody else's money.
export const SAYS_WHAT = new RegExp("\\b(?:owes?|paid|pays?|paying|bought|spen[dt]|got|gets?|gave|gives?|sen[dt]|len[dt]|borrow\\w*|earns?|receives?|remind|move[ds]?|transfer\\w*|change|make|makes|set|add|delete|remove|cancel\\w*|stop|skip"
  + "|bills?|budgets?|limits?|goals?|sav(?:e|ed|ing|ings)|subscriptions?|debit|memberships?|contract|plan|premium|instal\\w*|loan|bond|card|account|how|what|when|who|which|where|why|if|salary|wages?|income|and|or|en)\\b|[,;&?]", 'i');

/** "Groceries 3000 a month", "taxi 40 daily": what, how much and how often. Null when it says by itself what it is, like "paid" or "budget". */
export function readRate(text) {
  const [, what, sum, a, b] = text.match(RATE) || [];
  return what && !SAYS_WHAT.test(what) ? { what, sum, per: per(a, b) } : null;
}

/** Bought every few days, so that it would count twice as a bill. "I pay 1200 a month for transport" may well be one. */
export const isDayByDay = name => DAY_BY_DAY.has(usualCategory(name));

/** "Food 3500 a month" is what goes to the supermarket, although "food 85" was a meal. */
export const usualCategory = (name, custom) => (/^(?:the\s+)?(?:food|kos)$/i.test(name) ? 'groceries' : matchCategory(name, custom) || findMerchant(name, { isName: true })?.category || null);
