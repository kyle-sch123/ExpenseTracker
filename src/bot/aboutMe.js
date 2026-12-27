// How somebody introduces themselves: "my salary is 25000, my rent is 8500 and I spend 4000 a month on groceries".
// The same on lines that the rest of the bot reads: the income, one question about all that is paid every month, and each
// other thing by itself. One such sentence alone is read in facts.js.

import { nth } from '../utils/dates.js';
import { ABOUT, EVERY_MONTH, itemsOf, SUM, TAX, withCommas } from './headings.js';
import { IS_LOAN, isDayByDay, isFixed, monthlyKind } from './monthly.js';
import { ABOUT_A_DEBT, canBeName } from './names.js';
import { owedAndPaid } from './owed.js';
import { PAYDAY, payOnDay, paydayAfter } from './payday.js';
import { readBillDay } from './quickAdd.js';

const MOST = 20; // things in one message
const A_LOT = 50_000; // that much is what is still owed on a loan, and not what is paid each month
const FOR_A_MONTH = 500; // "groceries 4000" is for a month, and "coffee 45" was bought
const SMALL_FOR_A_MONTH = 100; // the same among others that are for a month

const ON_DAY = '(?:\\s+(?:due\\s+)?(?:on\\s+)?(?:the\\s+)?(?<day>\\d{1,2}(?:st|nd|rd|th))(?:\\s+(?:of\\s+)?(?:the|every|each)\\s+month)?)?';
const RHYTHM = `(?<month>\\s+${EVERY_MONTH})?${ON_DAY}`;
const MINE = '(?:(?:my|our|the)\\s+)*';
const NAME = '(?<name>[^\\d]{2,40}?)';
const AMOUNT = `${ABOUT}(?<sum>${SUM})`;
const I = '(?:(?:i|we)\\s+)?';

const IS_ACCOUNT = /\b(?:savings?|investments?|tfsa|emergency\s+fund|credit\s?card)$/i;

const PAY = '(?:salary|income|pay|wages?|take[\\s-]?home)';
const THEIR_PAY = `(?:(?:net|monthly|take[\\s-]?home)\\s+)*(?:${PAY}|pension|grant|bursary|stipend|commission|bonus)`;
/** "My husband's salary", "my son's bursary", by its name alone. */
export const IS_THEIR_PAY = new RegExp(`['’]s?\\s+${THEIR_PAY}$`, 'i');
const EARNS = new RegExp(`^(?:(?:i|we)\\s+(?:earn|make|(?:take|bring)\\s+home|get\\s+paid)|(?:(?:my|our|monthly|net+|take[\\s-]?home|total)\\s+)+${PAY}\\s+(?:is|are|=))\\s+${AMOUNT}${TAX}${RHYTHM}$`, 'i');
const LOAN_OF = new RegExp(`^(?:i|we)\\s+(?:still\\s+)?(?:have|have\\s+got|got)\\s+(?:an?|the|my)\\s+([^\\d]{0,25}?\\b(?:loan|bond|mortgage))\\s+(?:of|for)\\s+${AMOUNT}(?:\\s+left)?(?:\\s+to\\s+pay(?:\\s+(?:off|back))?)?(?:\\s+(?:at|with|from)\\s+([^\\d]{2,25}))?$`, 'i');
/** "I have a car loan of 200000", "I have a loan of 50000 at Capitec": what is still owed on it, as a line. Null when it is something else. */
export function loanIn(text) {
  const m = text.match(LOAN_OF);
  return m && `balance ${/\s/.test(m[1]) || !m[3] ? m[1] : `${m[3]} ${m[1]}`} ${m.groups.sum}`;
}
const GETS = new RegExp(`^(?:i|we)\\s+(?:get|receive)\\s+${AMOUNT}\\s+${EVERY_MONTH}$`, 'i');
const EARNS_BY_THE_WEEK = new RegExp(`^(?:i|we)\\s+(?:earn|make|get\\s+paid)\\s+${AMOUNT}${TAX}\\s+(?:weekly|(?:a|per|each|every)\\s+(?:week|(?:mon|tues|wednes|thurs|fri|satur|sun)day))$`, 'i');
// Among others that are for a month: "salary 22000, rent 8500, gym 450, all monthly"
const PAY_OF_A_MONTH = new RegExp(`^(?:(?:(?:net+|monthly|take[\\s-]?home)\\s+)*${PAY}|(?:i|we)\\s+(?:get|receive))\\s+${AMOUNT}${TAX}$`, 'i');
const IS_SALARY = new RegExp(`^salary\\s+${AMOUNT}\\s+(?:monthly|weekly|every)\\b`, 'i');
/** "My wife earns 20000", "my mother's pension is 2100", "my husband gets paid 18000 on the 15th": no money of theirs. */
export const OTHERS_EARN = new RegExp(`^(?!(?:it|that|this|which)\\b)((?:(?:my|our|the)\\s+)?\\p{L}[\\p{L}'’-]*(?:\\s+\\p{L}[\\p{L}'’-]*)?)(?:\\s+(?:(?:only|also|now)\\s+)*(?:earns|makes|(?:takes|brings)\\s+home|gets\\s+(?:paid|(?:(?:an?|his|her|their)\\s+)?${THEIR_PAY}\\s+of))|(?:'s?|’s?)\\s+${THEIR_PAY}\\s+(?:is|of))\\s+${AMOUNT}(?:\\s+(?:after|before)\\s+tax)?(?:\\s+${EVERY_MONTH})?`
  + `(?:[\\s,]+(?:and\\s+)?(?:(?:it\\s+)?(?:comes\\s+in|is\\s+paid|(?:he|she|they)\\s+gets?\\s+(?:it|paid))\\s+)?(?:on|at)\\s+(?:the\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)|last\\s+day(?:\\s+of\\s+the\\s+month)?|month[\\s-]?end))?$`, 'iu');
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

// "… and spend 14000", "my expenses are 22000": on everything together.
const EXPENSES = new RegExp(`^(?:(?:my|our|the|total|monthly|average|usual|normal|living|household)\\s+)+(?:expenses|spending|costs|outgoings)\\s+(?:is|are|=|come\\s+to)\\s+${AMOUNT}(?:\\s+${EVERY_MONTH})?$`, 'i');
const SPENDS = new RegExp(`^${I}spend\\s+${AMOUNT}(?:\\s+${EVERY_MONTH})?(?:\\s+(?:of\\s+(?:it|that)|in\\s+total|altogether))?$`, 'i');

// "My limit for water is 500", "my holiday goal is 10000": each has a command of its own.
const IS_LIMIT = /^[^\d]*\b(?:limits?|budgets?|goals?|targets?|max(?:imum)?)\b/i;
// "My expenses are rent 8500, food 3500 and petrol 1500". Of a month, when the sums are that large.
const EXPENSES_ARE = /^(?:my|our)\s+(?:(?:usual|normal|regular|basic|main|(?<month>monthly|fixed))\s+)*(?:expenses|costs|spending|outgoings)\s+(?:are|is|=)\s+(?=\p{L}[^\d\n]*\d)/iu;
// "My rent is 6800 and my groceries about 3500"
const IS_ABOUT = /^((?:(?:my|our)\s+)?\p{L}[^\d,;]{1,29}?)\s+(?=(?:about|around|roughly)\s+\S*\d{3})/iu;
const IS_ASKED = /^(?:bills:|limits\?|per\s+month\?)/i; // what introduced() asks about
const IS_A_BILL = /^(?:(?:set|add|new)\s+)?bill\s+\p{L}/iu; // that is a command of its own
const IS_A_DEBT = /\b(?:owes?|skuld)\s.*\d/i;
const A_FIRST_LOOK = /\b(?:is|are|costs?|earn|make|home|get|pay|paid|spend)\b[^\n,;]*\d|^salary\s\S*\d[^\n,;]*\s(?:monthly|weekly|every)\b/im;
const HELLO = /^(?:hi|hello|hey|hallo|good\s+\w+)\b[^\d]*?[\s,.!]+(?=(?:(?:i|we)\s+(?:earn|make|get|take|bring|pay|spend)|my|our)\s)/i;
const LINK = /^(?:(?:and|also|then|plus|but|so)\s+)+|[\s.!]+$/gi;
const EVERY_MONTH_FIRST = new RegExp(`^(?:${EVERY_MONTH})[\\s,:]+(?=\\p{L})`, 'iu');
const EVERY_MONTH_LAST = new RegExp(`(?<!\\bat\\s\\d{1,2}(?:[:.]\\d\\d)?)\\s${EVERY_MONTH}${ON_DAY}[\\s.!]*$`, 'i');
// "…, all debit orders", "… (all monthly)"
const ALL_MONTHLY = new RegExp(`[\\s,(]+(?:(?:they|these|those)\\s+are\\s+)?(?:all|both)\\s+(?:(?:of\\s+(?:them|these|those)|are|my|our|the)\\s+)*(?:${EVERY_MONTH}|(?:(?:monthly|fixed|regular)\\s+)?(?:debit\\s+orders|bills)|recurring|fixed)[\\s.!)]*$`, 'i');
const PAYS = /^(?:(?:i|we)\s+)?pay\s/i;
const NO_NAME = /^(?:(?:back|off|it|that|this|him|her|them|me|us|you|at|about)(?:\s+|$))+$/i;
const IS_MINE = /^(?:my|our|(?:i|we)\s+(?:pay|spend))\s/i;

// What was bought was bought, whatever it cost: "… and today I bought petrol 800", "the shoes were 900", "1200 at Spar".
const HAPPENED = /\b(?:bought|paid|spent|ordered|grabbed|swiped|got|had|was|were|cost|gekoop|betaal|today|tonight|yesterday|vandag|gister|last\s+night|this\s+(?:morning|afternoon|evening)|just\s+now|(?:on|last)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;
const AT_A_SHOP = /\s(?:at|from)\s+(?!the\s+moment|least|most|home|work)\p{L}/iu;
// So was all of it: "paid: rent 8500, gym 450", "rent is 8500 and lights 400, all paid".
const PAID_FIRST = /^(?:(?:i|we)\s+)?(?:(?:have|just|already|today|yesterday)\s+)*(?:paid|bought|spent)(?:\s+(?:today|yesterday|already))?\s*[:\n]/i;
const PAID_LAST = /[\s,(](?:(?:all|both|i|we|have|has|been|is|are|was|were|already|just)\s+)*paid(?:\s+(?:today|yesterday|already|now|all|both|cash|eft|last\s+night|this\s+(?:morning|week|month)|(?:by|with|on)\s+(?:my\s+)?(?:card|eft)))*[\s.!)]*$/i;

const first = (patterns, text) => patterns.map(pattern => text.match(pattern)).find(Boolean)?.groups;
const toNumber = sum => Number(sum.replace(/\D+$/, '').replace(/[.,]\d{1,2}$|\D/g, '')) * (/k$/i.test(sum) ? 1000 : 1);

/**
 * What one part says: a line for the rest of the bot, a bill, or what they usually spend on something.
 * @param {string} item
 * @param {{ isIntroduction: boolean, isAll: boolean, isPaid: boolean, least: number, before?: object }} context - isAll, isPaid: "every
 *   month" or "paid" is said once for all of them. least: from here on "groceries 4000" is for a month
 */
function read(item, { isIntroduction, isAll, isPaid, least, before }) {
  if (OTHERS_EARN.test(item) || IS_LIMIT.test(item)) return { line: item };
  const loan = loanIn(item);
  if (loan) return { line: loan, isTold: true };
  const income = first(isAll ? [EARNS, GETS, PAY_OF_A_MONTH] : [EARNS, GETS], item);
  if (income) return { line: income.day ? `salary ${income.sum} monthly on the ${income.day}` : `i earn ${income.sum} a month`, isTold: true, earns: !income.day && income.sum };
  if (PAYDAY.test(item)) return { line: item, isTold: true, isPayday: true };
  if (IS_SALARY.test(item) || EARNS_BY_THE_WEEK.test(item)) return { line: item, isTold: true };
  const everything = first(isIntroduction ? [EXPENSES, SPENDS] : [EXPENSES], item);
  if (everything) return { line: `i spend ${everything.sum} a month`, isTold: true };

  const told = first([IS, ...I_PAY], item);
  const { name, sum, day, month, later } = told || first(AND, item) || {};
  if (NO_NAME.test(name)) return { line: item }; // "borrowed 5000 from Sam, pay him back 500 a month"
  const isMine = IS_MINE.test(item);
  const wasBought = isPaid || HAPPENED.test(item) || (!isMine && (AT_A_SHOP.test(item) || (before?.isBought && !day)));
  if (wasBought && !(month || later)) return { line: item, isBought: true };
  if (!name) return { line: item };

  // "I spend 3000 a month on groceries and 300 on airtime": it goes on.
  const isBig = toNumber(sum) >= least;
  const goesOn = !told && Boolean(before?.isTold && before.isMonthly) && (isAll || isBig || !/^\p{L}/u.test(item));
  const isTold = Boolean(told) || goesOn;
  const isMonthly = Boolean(month || later || day) || isAll || goesOn;
  const isPay = PAYS.test(item) || (goesOn && before.isPay);
  const isBalance = (IS_LOAN.test(name) && toNumber(sum) >= A_LOT) || (IS_ACCOUNT.test(name) && IS.test(item));
  if (isTold && isBalance && !isMonthly) return { line: `balance ${name} ${sum}`, isTold };
  const bill = { line: item, bill: `${name} ${sum}`, day, isMonthly, isTold, isPay };
  const isEvery = isTold && isMonthly;
  if (isFixed(name, toNumber(sum)) || (isPay && isEvery && !isDayByDay(name))) return bill;
  // "My groceries are 4000", from somebody who tells what they earn, is what they usually spend. "Coffee is 45" was bought.
  if (!isEvery && !(isIntroduction && (isBig || (isTold && toNumber(sum) >= SMALL_FOR_A_MONTH)))) return { line: item };
  const kind = monthlyKind(name);
  return kind === 'bill' || (!kind && isEvery) ? bill : { line: item, usual: `${name} ${sum}`, sum, name, isMonthly, isTold, isUnclear: !kind };
}

// "My rent is 6800 and my groceries about 3500": nobody buys that much and says what it "is". So these are for a month, all of them.
// From somebody who said who they are, the rent alone is enough: "we are 2 people, rent is 6800, food 4000".
function tellAll(items, isNew) {
  const told = items.map(item => (HAPPENED.test(item) || AT_A_SHOP.test(item) ? null : first([IS, ...I_PAY], item))).map(one => one && { ...one, amount: toNumber(one.sum) });
  const isLarge = one => one?.amount >= FOR_A_MONTH;
  return (isNew || told.every(isLarge)) && told.some(one => isLarge(one) && isFixed(one.name, one.amount));
}

// "Hi, I'm new here. I get paid 14500 …", "we are 2 people, rent is 6800", "I am a teacher and earn 21000 a month"
const TELLS = '(?=(?:(?:i|we)\\s+)?(?:earn|(?:take|bring)\\s+home|get\\s+paid)\\s|(?:i|we)\\s+(?:make|get|pay|spend|have)\\s[^,;\\n]*\\d|(?:my|our)\\s|[^\\d\\s,;][^\\d,;\\n]{1,29}\\s(?:is|are)\\s+\\S*\\d)';
const PEOPLE = '(?:people|persons|of\\s+us|(?:small\\s+)?(?:kids|children)|adults?|teenagers?|dependants?|dependents?)';
const WHO_THEY_ARE = new RegExp(`^(?:(?:i'?m|i\\s+am|we'?re|we\\s+are|my\\s+name(?:\\s+is|'?s)|this\\s+is)\\s+(?!at\\s|in\\s|on\\s|from\\s|\\p{L}+ing\\s)[^\\d\\n,.!;]{2,40}?`
  + `|(?:(?:i|we)\\s+(?:have|am|are)|we'?re|there\\s+are)\\s+(?:a\\s+(?:family|household)\\s+of\\s+)?\\d{1,2}\\s*${PEOPLE}?(?:\\s+[^\\d\\n,.!;]{1,20})?)(?:\\s*[,.!;\\n]+\\s*(?:and\\s+)?|\\s+and\\s+)${TELLS}`, 'iu');
// "I got a raise, my salary is now 27500"
const GOOD_NEWS = new RegExp(`^(?:i|we)\\s+(?:(?:have|just|finally)\\s+)*(?:got|started)\\s+(?:an?|my)\\s+(?:new\\s+)?(?:(?:pay|salary)\\s+)?(?:raise|rise|increase|promotion|job)(?:\\s+(?:at|with)\\s+[^\\d,.!;\\n]{2,25})?(?:\\s*[,.!;\\n]+\\s*(?:and\\s+|so\\s+)?|\\s+(?:and|so)\\s+)${TELLS}`, 'iu');
/** The same without who they are, when they go on to tell something about their money. */
export const aboutTheirMoney = text => (WHO_THEY_ARE.test(text) || GOOD_NEWS.test(text) ? text.replace(WHO_THEY_ARE, '').replace(GOOD_NEWS, '').replace(/^(?=(?:earn|take|bring|get)\s)/i, 'i ') : text);

/**
 * @param {string} text - on one line, or several
 * @param {{ isNew?: boolean }} [options] - isNew: they said who they are in front of it, see aboutTheirMoney()
 * @returns {string|null} what it says, each on a line of its own, or null when it is no introduction
 */
export function introduced(text, { isNew = false } = {}) {
  const { rest, lines } = owedAndPaid(text, canBeName);
  if (lines.length) {
    const others = rest ? (introduced(rest, { isNew }) || rest).split('\n') : [];
    const asks = others.filter(line => IS_ASKED.test(line)); // a question comes last
    return [...others.filter(line => !asks.includes(line)), ...lines, ...asks].join('\n');
  }
  const last = text.match(EVERY_MONTH_LAST);
  const isAll = Boolean(last || text.match(EXPENSES_ARE)?.groups.month) || ALL_MONTHLY.test(text) || EVERY_MONTH_FIRST.test(text);
  if (!(isAll || A_FIRST_LOOK.test(text)) || /\?\s*$/.test(text)) return null;
  const parts = itemsOf(withCommas(text.replace(ALL_MONTHLY, '').replace(EVERY_MONTH_FIRST, '').replace(EXPENSES_ARE, '')).replace(/(?<=[\p{L}\d])[.!]\s+(?=\p{L})/gu, '\n'));
  // "I owe Truworths 2400 and pay 350 a month" is one thing.
  const items = parts.map(item => item.replace(HELLO, '').replace(LINK, '')).map(item => (HAPPENED.test(item) || first([IS, ...I_PAY], item) ? item : item.replace(IS_ABOUT, '$1 is ')))
    .reduce((all, item) => (IS_A_DEBT.test(all.at(-1)) && ABOUT_A_DEBT.test(item) ? [...all.slice(0, -1), `${all.at(-1)}, ${item}`] : [...all, item]), [])
    // "My salary is 24500, I get it on the 25th", "my salary of 24500 comes in on the 25th"
    .map((item, i, all) => { const day = i > 0 && EARNS.test(all[i - 1]) && paydayAfter(item); return day ? `payday is the ${nth(day)}` : payOnDay(item) || item; });
  if (items.length < 2 || items.length > MOST || items.some(item => IS_A_BILL.test(item))) return null;
  const areExpenses = EXPENSES_ARE.test(text);
  const isIntroduction = areExpenses || tellAll(items, isNew) || items.some(item => EARNS.test(item) || EARNS_BY_THE_WEEK.test(item) || GETS.test(item) || IS_SALARY.test(item) || (isAll && PAY_OF_A_MONTH.test(item)));
  const isPaid = PAID_FIRST.test(text) || PAID_LAST.test(text);
  const readAll = least => items.reduce((all, item) => [...all, read(item, { isIntroduction, isAll, isPaid, least, before: all.at(-1) })], []);
  // "I earn 18000. Rent 6500, taxi 1200, airtime 300": the small ones in such a list are for a month too.
  const inList = one => !one.isTold && Boolean(one.bill || one.usual);
  const large = readAll(FOR_A_MONTH);
  const all = isIntroduction && large.filter(inList).length > 1 ? readAll(SMALL_FOR_A_MONTH) : large;
  // "My salary is 14500, payday is the 25th"
  const [pay, ...others] = all.filter(one => one.earns);
  const payday = pay && !others.length && all.find(one => one.isPayday);
  if (payday) {
    all.splice(all.indexOf(payday), 1);
    pay.line = `salary ${pay.earns} monthly on the ${nth(readBillDay(payday.line.match(PAYDAY).groups.day))}`;
  }
  const areBills = all.every(one => one.bill);
  // "Rent 8500, gogo 1500, taxi 1200": gogo is one of those, and "my salary is 22000, gogo 1500" says too little.
  const isUnclear = all.some(one => one.isUnclear) && all.filter(one => (one.bill || one.usual) && !one.isUnclear).length < 2;
  const isMonthly = areExpenses ? all.filter(one => one.bill || one.usual).length > 1 : isAll && areBills;
  if (isUnclear || !(all.some(one => one.isTold) || isMonthly)) return null;

  // "Coffee 45, gym 450, my rent is 8500": only the rent was told, the others were bought.
  const bills = all.filter(one => one.bill && (one.isTold || isIntroduction || areBills));
  const usual = all.filter(one => one.usual);
  const isEvery = bills.some(one => one.isMonthly);
  const asked = [...(isEvery ? [] : bills.map(one => one.bill)), ...usual.map(one => one.usual)];
  const isOneHabit = usual.length === 1 && asked.length === 1 && usual[0].isTold;
  const question = !usual.length ? 'bills:' : asked.length === usual.length && usual.every(one => one.isMonthly) ? 'limits?' : 'per month?';
  const onDay = one => { const day = one.day || last?.groups.day; return day ? ` on the ${day}` : ''; };
  return [
    ...all.filter(one => !bills.includes(one) && !usual.includes(one)).map(one => one.line),
    ...(isEvery ? bills.map(one => `bill ${one.bill} monthly${onDay(one)}`) : []),
    isOneHabit ? `i spend ${usual[0].sum} a month on ${usual[0].name}` : asked.length > 0 && `${question} ${asked.join('; ')}`,
  ].filter(Boolean).join('\n');
}
