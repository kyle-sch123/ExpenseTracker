// How somebody introduces themselves: "my salary is 25000, my rent is 8500 and I spend 4000 a month on groceries".
// The same on lines that the rest of the bot reads: the income, one question about all that is paid every month, and each
// other thing by itself. One such sentence alone is read in facts.js.

import { matchCategory } from '../config/categories.js';
import { itemsOf, SUM } from './headings.js';

const MOST = 20; // things in one message
const A_LOT = 50_000; // that much is what is still owed on a loan, and not what is paid each month
const FOR_A_MONTH = 500; // "groceries 4000" is for a month, and "coffee 45" was bought

const ABOUT = '(?:(?:about|around|roughly|approximately|only|just|currently|now|still)\\s+)*';
const EVERY_MONTH = '(?:(?:a|per|each|every)\\s+month|monthly|p\\.?\\/?m\\.?)';
const ON_DAY = '(?:\\s+(?:due\\s+)?(?:on\\s+)?(?:the\\s+)?(?<day>\\d{1,2}(?:st|nd|rd|th))(?:\\s+(?:of\\s+)?(?:the|every|each)\\s+month)?)?';
const RHYTHM = `(?<month>\\s+${EVERY_MONTH})?${ON_DAY}`;
const MINE = '(?:(?:my|our|the)\\s+)*';
const NAME = '(?<name>[^\\d]{2,40}?)';
const AMOUNT = `${ABOUT}(?<sum>${SUM})`;
const I = '(?:(?:i|we)\\s+)?';

/** The same every month, so its price is a fact about it. "The plumber is 850" is a purchase. */
export const IS_FIXED = new RegExp('\\b(?:rent|rental|lease|levy|levies|rates|wi-?fi|internet|fibre|electricity|water|lights|utilities|insurance|assurance|medical\\s+aid|hospital\\s+plan|gym|creche|day\\s?care|aftercare'
  + '|(?:school|varsity|university|college)\\s+fees|subscriptions?|memberships?|contract|instal?ments?|repayments?|policy|policies|premiums?|debit\\s+orders?|annuity|alimony|maintenance|child\\s+support'
  + '|(?:cell\\s?|tele)?phone\\s+bill|domestic|gardener|nanny|netflix|showmax|dstv|spotify)$', 'i');
/** What is paid here does not differ much from month to month. */
export const ALWAYS_THE_SAME = new Set(['home', 'utilities', 'airtime', 'subscriptions', 'insurance', 'education', 'health', 'fees', 'savings']);
const IS_LOAN = /\b(?:loan|bond|mortgage)$/i;
const IS_ACCOUNT = /\b(?:savings?|investments?|tfsa|emergency\s+fund|credit\s?card)$/i;
const IS_CAR = /^(?:car|vehicle|bakkie)$/i;

const PAY = '(?:salary|income|pay|wages?|take[\\s-]?home)';
const EARNS = new RegExp(`^(?:(?:i|we)\\s+(?:earn|make|(?:take|bring)\\s+home|get\\s+paid)|(?:(?:my|our|monthly|net+|take[\\s-]?home|total)\\s+)+${PAY}\\s+(?:is|are|=))\\s+${AMOUNT}${RHYTHM}$`, 'i');
/** "I have a car loan of 200000" */
export const LOAN_OF = new RegExp(`^(?:i|we)\\s+(?:still\\s+)?(?:have|have\\s+got|got)\\s+(?:an?|the|my)\\s+([^\\d]{0,25}?\\b(?:loan|bond|mortgage))\\s+(?:of|for)\\s+${AMOUNT}(?:\\s+left)?(?:\\s+to\\s+pay(?:\\s+(?:off|back))?)?$`, 'i');
const GETS = new RegExp(`^(?:i|we)\\s+(?:get|receive)\\s+${AMOUNT}\\s+${EVERY_MONTH}$`, 'i');
/** "My wife earns 20000", "Sam's salary is 20000": no money of theirs. */
export const OTHERS_EARN = new RegExp(`^(?!(?:it|that|this|which)\\b)((?:(?:my|our|the)\\s+)?\\p{L}[\\p{L}'’-]*(?:\\s+\\p{L}[\\p{L}'’-]*)?)(?:\\s+(?:(?:only|also|now)\\s+)*(?:earns|makes|(?:takes|brings)\\s+home)|(?:'s?|’s?)\\s+(?:(?:net|monthly|take[\\s-]?home)\\s+)*${PAY}\\s+is)\\s+${AMOUNT}(?:\\s+(?:after|before)\\s+tax)?(?:\\s+${EVERY_MONTH})?$`, 'iu');
const IS = new RegExp(`^${MINE}${NAME}\\s+(?:is|are|costs?(?:\\s+(?:me|us))?)\\s+${AMOUNT}${RHYTHM}$`, 'i');
const I_PAY = [
  new RegExp(`^${I}(?:pay|spend)\\s+${AMOUNT}(?<month>\\s+${EVERY_MONTH})?\\s+(?:(?:for|on|in|towards)\\s+)?${MINE}${NAME}(?<later>\\s+${EVERY_MONTH})?${ON_DAY}$`, 'i'),
  new RegExp(`^${I}(?:pay|spend)\\s+${MINE}${NAME}\\s+(?:of\\s+)?${AMOUNT}${RHYTHM}$`, 'i'),
];
// Behind one of those: "… and 2000 medical aid", "…, gym 450"
const AND = [
  new RegExp(`^(?!(?:i|we|he|she|they|you|it)\\s)${MINE}${NAME}\\s+${AMOUNT}${RHYTHM}$`, 'i'),
  new RegExp(`^${AMOUNT}\\s+(?:(?:for|on)\\s+)?${MINE}${NAME}(?<month>\\s+${EVERY_MONTH})?${ON_DAY}$`, 'i'),
];

const A_FIRST_LOOK = /\b(?:is|are|costs?|earn|make|home|get|pay|spend)\b[^\n,;]*\d/i;
const HELLO = /^(?:(?:hi|hello|hey|hallo|good\s+\w+)\b|(?:i'?m|i\s+am|my\s+name\s+is|this\s+is)\s)[^\d]*?[\s,.!]+(?=(?:(?:i|we)\s+(?:earn|make|get|take|bring|pay|spend)|my|our)\s)/i;
const LINK = /^(?:(?:and|also|then|plus|but|so)\s+)+|[\s.!]+$/gi;
const EVERY_MONTH_FIRST = new RegExp(`^(?:${EVERY_MONTH})[\\s,:]+(?=\\p{L})`, 'iu');
const EVERY_MONTH_LAST = new RegExp(`(?<!\\bat\\s\\d{1,2}(?:[:.]\\d\\d)?)\\s${EVERY_MONTH}${ON_DAY}[\\s.!]*$`, 'i');
const PAYS = /^(?:(?:i|we)\s+)?pay\s/i;
const WAS = /\s(?:was|were|cost)$/i; // "the shoes were 900": bought

const first = (patterns, text) => patterns.map(pattern => text.match(pattern)).find(Boolean)?.groups;
const toNumber = sum => Number(sum.replace(/\D+$/, '').replace(/[.,]\d{1,2}$|\D/g, '')) * (/k$/i.test(sum) ? 1000 : 1);

/**
 * What one part says: a line for the rest of the bot, a bill, or what they usually spend on something.
 * @param {string} item
 * @param {{ isIntroduction: boolean, isAll: boolean, before?: object }} context - isAll: "every month" is said once for all of them
 */
function read(item, { isIntroduction, isAll, before }) {
  if (OTHERS_EARN.test(item)) return { line: item };
  const [, loan, owed] = item.match(LOAN_OF) || [];
  if (loan) return { line: `balance ${loan} ${owed}`, isTold: true };
  const income = first([EARNS, GETS], item);
  if (income) return { line: income.day ? `salary ${income.sum} monthly on the ${income.day}` : `i earn ${income.sum} a month`, isTold: true };
  const told = first([IS, ...I_PAY], item);
  const { name, sum, day, month, later } = told || first(AND, item) || {};
  if (!name || WAS.test(name)) return { line: item };
  // "I spend 3000 a month on groceries and 300 on airtime": it goes on.
  const isBig = toNumber(sum) >= FOR_A_MONTH;
  const goesOn = !told && Boolean(before?.isTold && before.isMonthly) && (isBig || !/^\p{L}/u.test(item));
  const isTold = Boolean(told) || goesOn;
  const isMonthly = Boolean(month || later || day) || isAll || goesOn;
  const isPaid = PAYS.test(item) || (goesOn && before.isPaid);
  const isBalance = (IS_LOAN.test(name) && toNumber(sum) >= A_LOT) || (IS_ACCOUNT.test(name) && IS.test(item));
  if (isTold && isBalance && !isMonthly) return { line: `balance ${name} ${sum}`, isTold };
  const bill = { line: item, bill: `${name} ${sum}`, day, isMonthly, isTold, isPaid };
  if (IS_LOAN.test(name) || IS_FIXED.test(name) || IS_CAR.test(name) || (isPaid && isTold && isMonthly)) return bill;
  if (!(isTold && isMonthly) && !(isIntroduction && (isTold || isBig))) return { line: item };
  // "My groceries are 4000", from somebody who tells what they earn, is what they usually spend.
  const category = matchCategory(name);
  if (ALWAYS_THE_SAME.has(category)) return bill;
  return category ? { line: item, usual: `${name} ${sum}`, sum, name, isMonthly, isTold } : { line: item, isUnclear: true };
}

/**
 * @param {string} text - on one line, or several
 * @returns {string|null} what it says, each on a line of its own, or null when it is no introduction
 */
export function introduced(text) {
  const last = text.match(EVERY_MONTH_LAST);
  const isAll = Boolean(last) || EVERY_MONTH_FIRST.test(text);
  if (!(isAll || A_FIRST_LOOK.test(text)) || /\?\s*$/.test(text)) return null;
  const items = itemsOf(text.replace(EVERY_MONTH_FIRST, '').replace(/(?<=[\p{L}\d])[.!]\s+(?=\p{L})/gu, '\n')).map(item => item.replace(HELLO, '').replace(LINK, ''));
  if (items.length < 2 || items.length > MOST) return null;
  const isIntroduction = items.some(item => EARNS.test(item) || GETS.test(item));
  const all = [];
  for (const item of items) all.push(read(item, { isIntroduction, isAll, before: all.at(-1) }));
  const areBills = all.every(one => one.bill);
  if (all.some(one => one.isUnclear) || !(all.some(one => one.isTold) || (isAll && areBills))) return null;

  // "Coffee 45, gym 450, my rent is 8500": only the rent was told, the others were bought.
  const bills = all.filter(one => one.bill && (one.isTold || isIntroduction || areBills));
  const usual = all.filter(one => one.usual);
  const isEvery = bills.some(one => one.isMonthly);
  const onDay = one => { const day = one.day || last?.groups.day; return day ? ` on the ${day}` : ''; };
  return [
    ...all.filter(one => !bills.includes(one) && !usual.includes(one)).map(one => one.line),
    ...(isEvery ? bills.map(one => `bill ${one.bill} monthly${onDay(one)}`) : []),
    !isEvery && bills.length > 0 && `bills: ${bills.map(one => one.bill).join('; ')}`,
    usual.length === 1 && `i spend ${usual[0].sum} a month on ${usual[0].name}`,
    usual.length > 1 && `limits: ${usual.map(one => one.usual).join('; ')}`,
  ].filter(Boolean).join('\n');
}
