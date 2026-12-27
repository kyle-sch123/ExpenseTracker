// One word at the top that goes for each thing below it: "goals: holiday 10000, car 50000", "they owe me / sam 200 / lerato 300".
// The same again with that word in front of each, which is what the rest of the bot reads. A heading above plain expenses
// ("cash:", "checkers yesterday") is read in quickAdd.js.

import { categoryLabel, matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { monthlyKind, usualCategory } from './monthly.js';
import { loan, onAccount, owed } from './owed.js';
import { markOf, valueOf } from './plainNumbers.js';

const MOST = 20; // things below one heading
const MAX_LENGTH = 1000;

const MINE = '(?:(?:my|our|the|all|new|other|set|add|here\\s+are|these\\s+are)\\s+)*';
const THESE = '(?:\\s+(?:these|those|the\\s+following|all\\s+of\\s+(?:these|those|them)))?';
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';
const RHYTHM = '(monthly|weekly|yearly|annual|annually|every\\s+(?:month|week|year)|fixed|recurring)';
const RHYTHMS = { week: ' weekly', year: ' yearly', annu: ' yearly' };
const everySo = word => RHYTHMS[String(word || '').toLowerCase().replace(/^every\s+/, '').slice(0, 4)] || '';

export const SUM = '(?:(?:r|zar|us\\$|[$€£])\\s?)?\\d[\\d.,]*k?(?:\\s\\d{3}(?!\\d))*';
export const ABOUT = '(?:(?:about|around|roughly|approximately|only|just|currently|now|still)\\s+)*';
export const EVERY_MONTH = '(?:(?:a|per|each|every)\\s+month|monthly|p\\.?\\/?m\\.?)';
export const TAX = '(?:\\s+(?:after|before)\\s+(?:tax|deductions))?';
const NAME_FIRST = new RegExp(`^(\\p{L}[^\\d]*?)[\\s:=-]+(${SUM}(?![\\p{L}\\d]).*)$`, 'iu');
const SUM_FIRST = new RegExp(`^(${SUM})\\s+(?:(?:to|from|for)\\s+)?(\\p{L}[\\p{L}' -]*)$`, 'iu');
/** "Sam 200 for tickets", "200 to Sam": ["Sam", "200 for tickets"] */
export function whoAndSum(item) {
  const [, who, sum] = item.match(NAME_FIRST) || [];
  if (who) return [who, sum];
  const [, first, name] = item.match(SUM_FIRST) || [];
  return name ? [name, first] : null;
}
const ofSomebody = say => item => { const read = whoAndSum(item); return read && say(...read); };
const HAS_SUM = /\p{L}.*\d|\d.*\p{L}/u;
const withSum = say => (item, m) => (HAS_SUM.test(item) ? say(item, m) : null);

// "Rent 8500 on the 1st" comes back, and "rent 8500" may be paid already.
const COMES_BACK = /\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:monthly|weekly|yearly|every|each|annual(?:ly)?)\b/i;

const nameOf = item => item.replace(/(?:(?<!\p{L})[r$€£]\s?)?\d[\d.,\s]*k?/giu, ' ').replace(/\s+/g, ' ').trim();
/** "Monthly: rent 8500, groceries 4000". Groceries are bought day by day, so for them it is a limit. */
const eachMonth = (item, m) => {
  const isLimit = /month/i.test(m[1]) && !/^(?:bill|pay|debit|sub)/i.test(m[2] || '') && !COMES_BACK.test(item) && monthlyKind(nameOf(item)) === 'limit';
  return isLimit ? `budget ${item}` : `bill ${item}${COMES_BACK.test(item) ? '' : everySo(m[1])}`;
};
const ONE_SUM = new RegExp(SUM, 'i');
const billsAndLimits = list => {
  // "Uber 800, taxi 300": a limit is for the category.
  const limits = Map.groupBy(list.filter(line => line.startsWith('budget ')).map(line => line.slice(7)), item => categoryLabel(usualCategory(nameOf(item))).toLowerCase());
  const said = [...limits].map(([label, items]) => {
    const [first, ...more] = items.map(item => item.match(ONE_SUM)[0]);
    return `${label} ${more.length ? `${markOf(first)}${[first, ...more].reduce((sum, one) => sum + valueOf(one), 0)}` : first}`;
  });
  return [...list.filter(line => line.startsWith('bill ')), ...(said.length ? [`budget ${said.join(', ')}`] : [])].join('\n');
};

const ON_LINES = list => list.join('\n');
// "Rent 8500, gym 450 and netflix 199 a month (on the 1st)", "…, all on the 1st": what the last one says at its end goes for all of them.
const EVERY = '(?:(?:a|per|each|every)\\s+(?:month|week|year)|monthly|weekly|yearly)';
const FOR_ALL = new RegExp(`^(?:(.*\\d\\S*)\\s+)?(${EVERY}(?:\\s+on\\s+(?:the\\s+)?\\S+)?|(?:all|each|both)\\s+(?:${EVERY}\\s*)?(?:(?:due\\s+)?on\\s+(?:the\\s+)?\\S+)?)$`, 'iu');
const SAYS_WHEN = new RegExp(`${COMES_BACK.source}|\\b${EVERY}\\b`, 'i');
function forAll(list) {
  const [, last, when] = (!list.slice(0, -1).some(item => SAYS_WHEN.test(item)) && list.at(-1).match(FOR_ALL)) || [];
  return when ? [...list.slice(0, -1), ...(last ? [last] : [])].map(item => `bill ${item} ${when.replace(/^(?:all|each|both)\s+(?:due\s+)?/i, '')}`).join('\n') : null;
}
const billsOf = list => forAll(list) || (list.some(item => SAYS_WHEN.test(item)) ? list.map(item => `bill ${item}`).join('\n') : `bills: ${list.join('; ')}`);
/** "Bill rent 8500, gym 450", and "bill gym 450 monthly, coffee 45": the coffee was bought. */
function billAndOthers(list) {
  const isBill = item => monthlyKind(nameOf(item)) === 'bill';
  const [first, ...others] = list;
  if (!SAYS_WHEN.test(first) && !isBill(first)) return forAll(list);
  return forAll(list) || [`bill ${first}`, ...others.map(item => (SAYS_WHEN.test(item) || (isBill(item) && !SAYS_WHEN.test(first)) ? `bill ${item}` : isBill(item) ? `bills: ${item}` : item))].join('\n');
}

/**
 * "Rent 5000, gym 450", when it was asked which bills they have.
 * @param {string} rhythm - of all of them: "monthly"
 * @returns {string|null} a line for each. Null when it is something else, such as a purchase
 */
export function asBills(text, rhythm) {
  // "Rent is 5000 and gym is 450" was made into "bills: rent 5000; gym 450" already (aboutMe.js).
  const items = itemsOf(withCommas(text.replace(/^(?:bills:|(?:limits|per\s+month)\?)\s+/i, '')));
  if (/\b(?:bought|paid|spent|got)\b/i.test(text) || !items.every(item => HAS_SUM.test(item)) || !items.some(item => monthlyKind(nameOf(item)) === 'bill')) return null;
  return forAll(items) || billsAndLimits(items.map(item => eachMonth(item, [item, rhythm])));
}

// [the heading, what it says of one thing below it, how the things are put together again (each on its own line, unless it says so)]
const HEADINGS = [
  [`${MINE}(?:savings?\\s+)?goals?`, withSum(item => `goal ${item}`)],
  [`${MINE}(?:(?:monthly|new|${MONTH})\\s+)?(?:budgets?(?:\\s+limits?)?|(?:spending\\s+)?limits?)(?:\\s+for\\s+(?:(?:the|this|next)\\s+month|${MONTH}(?:\\s+20\\d\\d)?))?`, withSum(item => item), list => `budget: ${list.join(', ')}`],
  [`${MINE}${RHYTHM}(?:\\s+(bills?|payments?|expenses?|costs?|debit\\s+orders?|subscriptions?))?`, withSum(eachMonth), billsAndLimits],
  [`${MINE}(?:debit\\s+orders?|subscriptions?)`, withSum(item => item), list => forAll(list) || list.map(item => `bill ${item}`).join('\n')],
  [`${MINE}bills?`, withSum(item => item), billsOf],
  [`${MINE}(?:income|earnings|money\\s+(?:in|received)|received|inkomste)`, withSum(item => `received ${item}`)],
  [`${MINE}(?:refunds?|refunded|money\\s+back)`, withSum(item => `refund ${item}`)],
  [`${MINE}(?:(work|business|private|personal)\\s+)?trips?`, (item, m) => (/\d\s?km\b/i.test(item) ? `${m[1] ? `${m[1]} ` : ''}trip ${item}` : null)],
  ['(?:(?:they|these|people|friends|(?:the\\s+)?(?:people|ones)\\s+who|who)\\s+)?(?:(?:all|still|both)\\s+)*owes?\\s+(?:me|us)(?:\\s+money)?|owed\\s+to\\s+(?:me|us)', ofSomebody((who, sum) => `${who} owes me ${sum}`)],
  ['(?:who\\s+)?(?:i|we)\\s+(?:still\\s+)?owe(?:\\s+(?:them|people|money(?:\\s+to)?))?', ofSomebody((who, sum) => `i owe ${who} ${sum}`)],
  [`${MINE}debts?`, ofSomebody(owed)],
  [`${MINE}(?:store|clothing|shop|retail)\\s+(?:accounts?|cards?)`, ofSomebody((who, sum) => `i owe ${who} ${sum}`)],
  [`${MINE}loans`, ofSomebody((who, sum) => loan(who, sum, valueOf(sum)) || `${who} loan ${sum}`), list => (list.every(line => /^(?:balance|i\s+owe)\s/.test(line)) ? list.join('\n') : `bills: ${list.map(line => line.replace(/^balance\s+/, '')).join('; ')}`)],
  ['(?:(?:i|we)\\s+)?lent(?:\\s+(?:out|money(?:\\s+to)?))?', ofSomebody((who, sum) => `lent ${who} ${sum}`)],
  ['(?:(?:i|we)\\s+)?(?:still\\s+)?(?:(?:must|have\\s+to|need\\s+to|to)\\s+(?:still\\s+)?pay|remind\\s+(?:me|us)(?:\\s+(?:to\\s+pay|about|of))?|reminders?|(?:payments?\\s+)?due|upcoming(?:\\s+payments?)?)', withSum(item => `must pay ${item}`), (list, isApart) => list.join(isApart ? '\n' : ', ')], // with commas the day at the end is for all of them
  [`(?:please\\s+)?(?:delete|remove|scrap|erase)${THESE}`, item => item, list => `delete ${list.join(' and ')}`],
].map(([words, say, together = ON_LINES]) => ({ heading: new RegExp(`^(?:${words})(?:\\s*(?::\\s*|\\n\\s*)|\\s+are\\s+)(?=\\S)`, 'iu'), say, together }));

// Without anything in between: "goal holiday 10000, car 50000". Only when each of them has its own amount.
const isAtLeast = (item, least) => (item.match(/\d[\d.,\s]*k?/gi) || []).some(sum => /k$/i.test(sum) || Number(sum.replace(/[.,]\d{1,2}$|\D/g, '')) >= least);
const isBought = item => /\b(?:taxi|uber|bolt|parking|toll)\b/i.test(item) || ['dining', 'groceries', 'gas', 'airtime'].includes(matchCategory(nameOf(item)));
const GOAL_IS = /\bgoal\s+is\s/i;
const SUM_ON = new RegExp(`^(${SUM})(?:\\s+(?:a|per|each|every)\\s+month)?\\s+(?:on|for)\\s+${MINE}(\\p{L}[\\p{L}' &-]*?)(?:\\s+(?:(?:a|per|each|every|this)\\s+month|monthly))?$`, 'iu');
const INLINE = [
  [/^(?:(?:new|set|add|my)\s+)*goals\s+(?=\p{L})/iu, item => `goal ${item}`],
  // "Goal holiday 10000, coffee 45" is a goal and an expense.
  [/^(?:(?:new|set|add|my)\s+)*goal\s+(?!(?:is|are)\s)(?=\p{L}|\S*\d)|^(?=(?:my|our)\s+(?:[^\s,;\d]+\s+){0,2}goal\s+is\s)/iu, (item, i, _, isApart) => (GOAL_IS.test(item) ? item : i === 0 || isAtLeast(item, 1000) || !(isApart || isBought(item)) ? `goal ${item}` : item)],
  [/^(?:(?:new|set|add|my)\s+)*bills\s+(?=\p{L})/iu, item => item, billsOf],
  [/^(?:(?:new|set|add|my)\s+)*bill\s+(?=\p{L})/iu, item => item, billAndOthers],
  // "I want to spend 3000 on groceries and 1500 on petrol" is not spent yet.
  [/^(?:i|we)\s+(?:want|would\s+like|need|plan|hope)\s+to\s+spend\s+(?:(?:at\s+most|only|max(?:imum)?|less\s+than|no\s+more\s+than|under|about|around)\s+)?(?=\S*\d)/iu,
    item => { const [, sum, name] = item.match(SUM_ON) || []; return name ? `${name} ${sum}` : null; }, list => `budget ${list.join(', ')}`],
];
// "Coffee 45, budget groceries 3000 and goal holiday 10000": such a word begins something of its own, and not another purchase.
const BEGINS = '(?:(?:set|add|new|my|a)\\s+)*(?:(?:budgets?|goals?)\\s[^,;]*\\d|(?:my|our)\\s+(?:[^\\s,;\\d]+\\s+){1,2}(?:budget|goal)\\s+is\\s[^,;]*\\d|bills?\\s[^,;]*\\d[^,;]*\\b(?:monthly|weekly|yearly|every|each|\\d{1,2}(?:st|nd|rd|th))\\b)';
const BEFORE_IT = new RegExp(`(?:\\s*[,;]\\s*(?:(?:and|also|then|plus)\\s+)?|\\.\\s+|\\s+(?:and|also|then|plus|&)\\s+)(?=${BEGINS})`, 'giu');
// "Budget groceries 3000, coffee 45", "my limit for petrol is 1500, Sam owes me 200": the second is no limit.
const BUDGET = new RegExp(`^(?:(?:(?:new|set|add|my)\\s+)*budget\\s+(?=\\p{L})|(?:my|our|the)\\s+(?:[^\\s,;\\d]+\\s+){0,2}(?:budget|limits?|max(?:imum)?|target)\\s+(?:(?:for|on)\\s+[^,;\\d]{2,30}?\\s+)?(?:is|are)\\s`
  + `|(?:(?:i|we)\\s+(?:want|would\\s+like|need|plan|hope|have)\\s+to\\s+)?(?:limit|cap)\\s+[^,;\\d]{2,30}?\\s(?:to|at)\\s|(?:i|we)\\s+(?:want|would\\s+like|need|plan)\\s+to\\s+spend\\s)[^\\n]*$`, 'iu');
// "Eating out 80" is, by the name of the category, and "KFC 120" is not.
const isCategory = name => categoryLabel(matchCategory(name)).toLowerCase() === name.toLowerCase();
const isNoLimit = item => (isBought(item) && !isAtLeast(item, 100) && !isCategory(nameOf(item))) || /\b(?:owes?|lent|paid|spent|bought|got|received|remind|today|yesterday|tonight|vandag|gister)\b/i.test(item)
  || (['dining', 'groceries', 'gas'].includes(findMerchant(nameOf(item), { isName: true })?.category) && !isAtLeast(item, 500));
// "Sam 200 and Lerato 300 owe me"
const OWE_ME = /^(.*\d.*?)[\s,]+(?:(?:all|both|each|still)\s+)*owes?\s+(?:me|us)(?:\s+money)?$/isu;

// "I earn 8500 pm rent 2500 food 2000", "my salary is 21000 my rent is 7000"
const NO_COMMA = new RegExp(`((?<![\\p{L}\\d])${SUM}(?:\\s+${EVERY_MONTH})?${TAX})(?<![.,])[^\\S\\n]+(?=(?<mine>(?:my|our)\\s+)?(?<name>\\p{L}[^\\d,;\\n]{1,30}?)\\s+(?<is>(?:is|are|=|costs?)\\s+)?${ABOUT}${SUM}(?![\\p{L}\\d]))`, 'giu');
// "I pay 4500 rent 350 water 1100 electricity"
const SUMS_FIRST = new RegExp(`^(?:i|we)\\s+(?:pay|spend)\\s+${SUM}\\s+\\p{L}`, 'iu');
const NEXT_SUM = new RegExp(`(?<=\\p{L})(?<!\\s(?:pay|spend|paid|spent|bought|got|costs?|and|en|plus|for|on|about|around|roughly|only|just))\\s+(?=${SUM}\\s+\\p{L}[^\\d,;\\n]*(?:$|\\s${SUM}\\s+\\p{L}))`, 'giu');
const NO_NAME = /(?:^|\s)(?:and|en|&|plus|a|an|per|each|every|for|on|at|from|to|with|of|is|was|paid|bought|spent|got|had)(?:\s|$)/i;
/** The commas that they left out between things that are paid every month. */
export function withCommas(text) {
  if (SUMS_FIRST.test(text)) return /[,;\n]|\d[\s.!]*$/.test(text) ? text : text.replace(NEXT_SUM, ', ');
  return text.replace(NO_COMMA, (found, sum, ...more) => { const { mine, name, is } = more.at(-1); return !NO_NAME.test(name) && ((mine && is) || monthlyKind(name)) ? `${sum}, ` : found; });
}

const CUT = /\s*\n\s*|\s*;\s*|,\s+|,(?=\p{L})|\s+(?:and|en|&)\s+/giu;
const BULLET = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/;

/** The things in a list. "Water and lights 1200" is one of them: a part without a number goes with the next, or else with the one in front of it. */
export function itemsOf(list) {
  const pieces = [];
  let from = 0;
  let joint = '';
  for (const m of [...list.matchAll(CUT), { 0: '', index: list.length }]) {
    const text = list.slice(from, m.index).replace(BULLET, '').trim();
    if (text) pieces.push({ text, joint });
    joint = m[0];
    from = m.index + m[0].length;
  }
  const items = [];
  let open = ''; // still without a number
  for (const [i, { text, joint: before }] of pieces.entries()) {
    const isWord = !/\d/.test(text);
    const next = pieces[i + 1];
    const isBehind = isWord && !open && items.length > 0 && (!next || (/\p{L}|&/u.test(before) && !/\p{L}|&/u.test(next.joint)));
    if (isBehind) items[items.length - 1] += `${before.includes('\n') ? ', ' : before}${text}`;
    else if (isWord && next) open += `${open && before}${text}`;
    else { items.push(`${open && `${open}${before}`}${text}`); open = ''; }
  }
  return items;
}

// "Goal holiday 10000 / budget groceries 3000": the second one says by itself what it is.
const HAS_OWN = /^(?:(?:set|add|new|my)\s+)*(?:budgets?|bills?|lent|delete|remove|remind)\s+\p{L}.*\d/iu;

/** @returns {string|null} the same, with what the heading says in front of each thing below it */
function below(text) {
  for (const { heading, say, together } of HEADINGS) {
    const m = text.match(heading);
    if (!m) continue;
    const rest = withCommas(text.slice(m[0].length));
    // Names alone are only a list below "delete", and there each line or comma is one.
    const items = /\d/.test(rest) ? itemsOf(rest) : rest.split(/\s*[\n;,]\s*/).map(item => item.replace(BULLET, '').trim()).filter(Boolean);
    const said = items.length <= MOST ? items.map(item => (together === ON_LINES && HAS_OWN.test(item) ? item : say(item, m))) : [null];
    return said.every(Boolean) ? together(said, rest.includes('\n')) : null;
  }
  return null;
}

// "Coffee / 45 / lunch / R120": each name with its amount below it, or above it.
const ONLY_SUM = new RegExp(`^${SUM}(?:\\s?(?:rands?|bucks))?$`, 'i');
function pairUp(text) {
  const lines = text.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const isSum = lines.map(line => ONLY_SUM.test(line));
  if (lines.length % 2 === 0 && lines.every((line, i) => isSum[i] === (i % 2 === 0) && (isSum[i] || !/\d/.test(line)))) return lines.flatMap((line, i) => (isSum[i] ? [] : [`${line} ${lines[i - 1]}`])).join('\n');
  if (!isSum.includes(true) || !isSum.every((is, i) => !is || (i > 0 && !isSum[i - 1] && !/\d/.test(lines[i - 1])))) return text;
  return lines.reduce((list, line, i) => (isSum[i] ? [...list.slice(0, -1), `${list.at(-1).replace(/\s*[:=-]$/, '')} ${line}`] : [...list, line]), []).join('\n');
}

// "I have 3 debit orders, gym 450, netflix 199 and insurance 1340", "I have loans at African Bank 35000 and Capitec 12000"
const HAVE_SEVERAL = /^(?:i|we)\s+(?:have|have\s+got|got)\s+(?:(?:\d{1,2}|two|three|four|five|six|some|a\s+few|these)\s+)?(loans|debts|bills|goals|subscriptions|debit\s+orders|(?:store|clothing|shop)\s+(?:accounts|cards))(?:\s*[,:\n-]\s*|\s+(?:at|with|from|for|to)\s+)(?=\p{L}.*\d)/iu;

/**
 * @param {string} said - on one line, or several
 * @returns {string} the same text when no heading goes for each of them
 */
export function spreadOut(said) {
  const typed = onAccount(said).replace(HAVE_SEVERAL, '$1: ');
  // "My bills are rent 5500 gym 450" has more than one of them, also without a comma.
  if (typed.length > MAX_LENGTH || !/[\n:,;.]|\s(?:and|also|then|plus|&)\s|^\D*\sare\s+\p{L}\D*\d+\s+\p{L}\D*\d/iu.test(typed)) return typed;
  const own = typed.split(BEFORE_IT);
  if (own.length > 1 && own.every(part => /\d/.test(part))) return own.map(spreadOut).join('\n');
  const text = pairUp(typed);
  const limits = BUDGET.test(text) ? itemsOf(text) : [];
  const others = limits.slice(1).filter(isNoLimit);
  if (others.length) return [spreadOut(limits.filter(item => !others.includes(item)).join(', ')), ...others].join('\n');
  const spread = below(text);
  if (spread) return spread;
  for (const [head, say, together = ON_LINES] of INLINE) {
    const items = head.test(text) ? itemsOf(text.replace(head, '')) : [];
    const said = items.length > 1 && items.length <= MOST && items.every((item, i) => HAS_SUM.test(item) && (i === 0 || !head.test(item))) ? items.map((item, i) => (together === ON_LINES && HAS_OWN.test(item) ? item : say(item, i, items, text.includes('\n')))) : [null];
    const all = said.every(Boolean) && together(said);
    if (all) return all;
  }
  const [, list] = text.match(OWE_ME) || [];
  const people = list ? itemsOf(list).map(whoAndSum) : [];
  if (people.length > 1 && people.every(Boolean)) return people.map(([who, sum]) => `${who} owes me ${sum}`).join('\n');
  const lines = text.split('\n');
  if (lines.length > 1 && lines.every(line => /^(?:delete|remove)\s+(?!(?:all|both|last|my|the\s+last)\b)\S/i.test(line))) return `delete ${lines.map(line => line.replace(/^\S+\s+/, '')).join(' and ')}`;
  return text;
}
