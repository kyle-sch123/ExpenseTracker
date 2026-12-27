// Cuts a message such as "lent sam 200 and lerato 300, coffee 45" into the things it
// says, and fills in what is left out: "lent lerato 300". several.js then does them.
// Nothing here looks in the database; `look` answers what only that knows.

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { extractDate, findDate } from '../utils/dates.js';
import { round2 } from '../utils/money.js';
import { asQuestion } from './asked.js';
import { isWhen, readTheirBill } from './bills.js';
import { isUndo, readDivision } from './corrections.js';
import { goalKey, readPutAway } from './goals.js';
import { isFixed, monthlyKind, readRate } from './monthly.js';
import { readBalance, readFromSavings, readPartPaid } from './partPaid.js';
import { PAYDAY } from './payday.js';
import { ABOUT_A_DEBT, FULL_NAME, I, PAID, PERSON, SUM, THEY, canBeName, people } from './names.js';
import { readPlan, toBePaid } from './plans.js';
import { extractAmount, isAside, looksLikeQuestion, parseQuickAdd, paymentMethod, readBillDay, readMoney, saysDivision, takeSource, tidyMessage } from './quickAdd.js';
import { isRoute } from './trips.js';

const MOST_WORDS = 200; // characters in one part, as in a command

/**
 * @typedef {Object} Clause
 * @property {'said'|'plain'|'plan'|'holds'|'undo'|'claim'|'shares'|'each'|'ask'} kind - said: for the commands; plain: an expense or money in; plan: not paid, see plans.js;
 *   holds: what is in an account now; claim: somebody pays back the expense in front of it; shares: an expense that several people pay
 *   a part of; each: a sum of several people, which may be for each of them or for all together; ask: a look-up at the end
 * @property {string} text - what it says, with what was left out
 */

const only = source => people(source)[0]; // for a whole part

// ── Money between people ─────────────────────────────────────────────────────

const LENT = '(?:lent|lend|loaned|advanced)(?:\\s+out)?';
const STILL = '(?:(?:still|also|now|only|just|nog)\\s+)*';
const TAIL = '(\\s+.+)?';
const TO_ME = '(?:me|us|my|ons)';
const verbIn = text => text.match(new RegExp(`\\b${PAID}\\b`, 'i'))?.[0] || 'paid';

/** Each rule reads who it is about and how much, and says the same again of somebody else. `theyOwe`: what is left is theirs to pay. `isOwed`: it says so, also of a shop. */
const ABOUT = [
  { theyOwe: true, isDebt: true, isShare: true, isOwed: true, said: only(`${PERSON}\\s+(?:has\\s+|have\\s+)?${STILL}(?:owes?|skuld)\\s+${TO_ME}\\s+(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `${who} owes me ${sum}` },
  { isDebt: true, isOwed: true, said: only(`(?:i|we)\\s+${STILL}owe\\s+${SUM}\\s+(?:to|at)\\s+${PERSON}${TAIL}`), read: m => [m[2], `${m[1]}${m[3] || ''}`], say: (who, sum) => `i owe ${who} ${sum}` },
  { isDebt: true, isOwed: true, said: only(`(?:(?:i|we|ek|ons)\\s+)?${STILL}(?:owe|skuld)\\s+(?:vir\\s+)?${PERSON}\\s+(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `i owe ${who} ${sum}` },
  { theyOwe: true, isDebt: true, said: only(`${I}${LENT}\\s+${SUM}\\s+to\\s+${PERSON}${TAIL}`), read: m => [m[2], `${m[1]}${m[3] || ''}`], say: (who, sum) => `lent ${who} ${sum}` },
  { theyOwe: true, isDebt: true, said: only(`${I}${LENT}\\s+${PERSON}\\s+(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `lent ${who} ${sum}` },
  { theyOwe: true, isDebt: true, said: only(`${THEY}borrowed\\s+(?:from\\s+(?:me|us)\\s+)?${SUM}(?:\\s+(?:from|off)\\s+(?:me|us))?${TAIL}`), read: m => [m[1], `${m[2]}${m[3] || ''}`], say: (who, sum) => `lent ${who} ${sum}` },
  { isDebt: true, said: only(`${I}borrowed\\s+${SUM}\\s+(?:from|off)\\s+${PERSON}${TAIL}`), read: m => [m[2], `${m[1]}${m[3] || ''}`], say: (who, sum) => `borrowed from ${who} ${sum}` },
  { isDebt: true, said: only(`${I}borrowed\\s+from\\s+${PERSON}\\s+(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `borrowed from ${who} ${sum}` },
  { isDebt: true, said: only(`${I}(?:took|got|taken)\\s+(?:out\\s+)?an?\\s+(?:\\p{L}+\\s+)?loan\\s+of\\s+${SUM}\\s+from\\s+${PERSON}${TAIL}`), read: m => [m[2], `${m[1]}${m[3] || ''}`], say: (who, sum) => `got a loan of ${sum} from ${who}` },
  { isDebt: true, said: only(`${THEY}${LENT}\\s+${TO_ME}\\s+(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `${who} lent me ${sum}` },
  { theyOwe: true, said: only(`${I}(?:got|received|gekry)\\s+${SUM}(?:\\s+back)?\\s+(?:from|van)\\s+${PERSON}${TAIL}`), read: m => [m[2], `${m[1]}${m[3] || ''}`], say: (who, sum) => `${who} paid me ${sum}` },
  { isMine: true, said: only(`${I}${PAID}\\s+(?:back\\s+)?${SUM}(?:\\s+back)?\\s+(?:to|vir|aan)\\s+${PERSON}${TAIL}`), read: m => [m[2], `${m[1]}${m[3] || ''}`], say: (who, sum, text) => `${verbIn(text)} ${who} ${sum}` },
  { isMine: true, said: only(`${I}${PAID}\\s+(?:back\\s+)?${PERSON}\\s+(?:back\\s+)?(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum, text) => `${verbIn(text)} ${who} ${sum}` },
  { theyOwe: true, said: only(`${THEY}(?:${PAID}|refunded|reimbursed)\\s+(?:back\\s+)?${TO_ME}\\s+(?:back\\s+)?(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `${who} paid me ${sum}` },
  { theyOwe: true, said: only(`${THEY}(?:${PAID}|refunded|reimbursed)\\s+(?:back\\s+)?(\\S*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `${who} paid ${sum}` },
];

/** Who a part is about: { who, sum, say, … } or null. */
function aboutSomebody(text) {
  for (const { said, read, say, ...rule } of ABOUT) {
    const m = text.match(said);
    const [who, sum] = m ? read(m) : [];
    if (who && canBeName(who)) return { ...rule, who, sum: sum.trim(), say: (name, amount) => say(name, amount, text) };
  }
  return null;
}

/** Whether this can be somebody, and not a thing or a shop: "Lerato 300", but "petrol 300". */
const isSomebody = async (name, { custom }, look) => Boolean(name) && canBeName(name)
  && ((!matchCategory(name, custom) && !findMerchant(name, { isName: true })) || await look.isPerson(name));

// "Sam and Lerato owe me 200 each": [the names, the sum], and how to say it of one of them.
const NAMES = "(\\p{L}[\\p{L}\\s,&'-]*?)";
const BOTH = '(?:(?:both|each|all|have|has|still|just|already)\\s+)*';
const OF_SEVERAL = [
  { isDebt: true, said: only(`${NAMES}\\s+${BOTH}(?:owes?|skuld)\\s+${TO_ME}\\s+(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `${who} owes me ${sum}` },
  { said: only(`${NAMES}\\s+${BOTH}${PAID}\\s+(?:back\\s+)?${TO_ME}\\s+(?:back\\s+)?(.*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `${who} paid me ${sum}` },
  { isDebt: true, said: only(`${I}${LENT}\\s+${NAMES}\\s+(\\S*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `lent ${who} ${sum}` },
  { isDebt: true, said: only(`${I}${LENT}\\s+${SUM}((?:\\s+each)?)\\s+to\\s+(?:each\\s+of\\s+|both\\s+)?${NAMES}((?:\\s+(?:for|each|till?|until|before|by)\\b.*)?)`), read: m => [m[3], `${m[1]}${m[2]}${m[4]}`], say: (who, sum) => `lent ${who} ${sum}` },
  { isDebt: true, said: only(`(?:i|we)\\s+${STILL}owe\\s+${NAMES}\\s+(\\S*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum) => `i owe ${who} ${sum}` },
  { isDebt: true, said: only(`(?:i|we)\\s+${STILL}owe\\s+${SUM}((?:\\s+each)?)\\s+to\\s+(?:each\\s+of\\s+|both\\s+)?${NAMES}((?:\\s+(?:for|each|till?|until|before|by)\\b.*)?)`), read: m => [m[3], `${m[1]}${m[2]}${m[4]}`], say: (who, sum) => `i owe ${who} ${sum}` },
  { isDebt: true, said: only(`${I}borrowed\\s+${SUM}((?:\\s+each)?)\\s+from\\s+(?:each\\s+of\\s+|both\\s+)?${NAMES}((?:\\s+(?:for|each|till?|until|before|by)\\b.*)?)`), read: m => [m[3], `${m[1]}${m[2]}${m[4]}`], say: (who, sum) => `borrowed from ${who} ${sum}` },
  { said: only(`${I}(?:got|received)\\s+${SUM}((?:\\s+each)?)(?:\\s+back)?\\s+from\\s+(?:each\\s+of\\s+|both\\s+)?${NAMES}((?:\\s+(?:for|each|till?|until|before|by)\\b.*)?)`), read: m => [m[3], `${m[1]}${m[2]}${m[4]}`], say: (who, sum) => `${who} paid me ${sum}` },
  { said: only(`${I}${PAID}\\s+(?:back\\s+)?${SUM}((?:\\s+each)?)(?:\\s+back)?\\s+to\\s+(?:each\\s+of\\s+|both\\s+)?${NAMES}((?:\\s+(?:for|each|till?|until|before|by)\\b.*)?)`), read: m => [m[3], `${m[1]}${m[2]}${m[4]}`], say: (who, sum, text) => `${verbIn(text)} ${who} ${sum}` },
  { said: only(`${I}${PAID}\\s+(?:back\\s+)?(?:both\\s+)?${NAMES}\\s+(\\S*\\d.*)`), read: m => [m[1], m[2]], say: (who, sum, text) => `${verbIn(text)} ${who} ${sum}` },
  // "Sam and Lerato paid", "settled with Sam and Lerato": all that is open with them.
  { isAll: true, said: only(`${NAMES}\\s+${BOTH}(?:paid|settled)(?:\\s+(?:me|us|up|back))*`), read: m => [m[1]], say: who => `${who} paid` },
  { isAll: true, said: only(`${I}(?:paid|repaid|settled(?:\\s+up)?\\s+with)\\s+(?:back\\s+)?(?:both\\s+)?${NAMES}`), read: m => [m[1]], say: who => `paid ${who}` },
];
const LISTED = /\s*(?:,|&|\band\b|\ben\b)\s*/i;
const EACH = /(?:^|\s+)(?:each|apiece|elk)(?=\s|$)/i;
const WAS_BOUGHT = /^(?:(?:i|we|have|just|also|already)\s+)*(?:bought|paid|got|had|spent|ordered|grabbed|went|took|ate|drank|saw|need|want)\b/i;
const IS_NAME = only(FULL_NAME);

/** "Sam and Lerato owe me 200 each" as two parts, or as one that has to ask whether it is 200 for each of them. Null when it is something else. */
async function ofSeveral(text, ctx, look) {
  for (const { said, read, say, isDebt, isAll } of OF_SEVERAL) {
    const [list, sum = ''] = (text.match(said) && read(text.match(said))) || [];
    const names = (list || '').split(LISTED).filter(Boolean);
    if (names.length < 2 || !names.every(name => IS_NAME.test(name))) continue;
    if (!(await Promise.all(names.map(name => isSomebody(name, ctx, look)))).every(Boolean)) continue;
    const open = await Promise.all(names.map(name => look.isOpen(name)));
    const one = (who, words) => { const part = say(who, words, text); return { kind: 'said', text: part, about: aboutSomebody(part), isOurs: true }; };
    if (isAll) return open.every(Boolean) ? names.map(who => one(who)) : null;
    if (EACH.test(text) || /\bboth\b/i.test(text)) return names.map(who => one(who, sum.replace(EACH, ' ').replace(/\s+/g, ' ').trim()));
    // "Mom and dad gave me 500" is one gift, as long as nothing is open with them.
    return isDebt || open.some(Boolean) ? [{ ...one(names[0], sum), kind: 'each', text, names, sum, say: (who, amount) => say(who, amount, text) }] : null;
  }
  return null;
}

// ── What else one part can say ───────────────────────────────────────────────

const ACCOUNT = /^(?:my\s+)?(?:savings?|cash|wallet|bank|cheque|current|credit\s?card|card|investments?|emergency\s+fund|\S+\s+(?:loan|card|account))$/i;
const SUM_FIRST = new RegExp(`^${SUM}\\s+`);
const isDay = (text, today) => { const { date, rest } = extractDate(text, today); return Boolean(date) && !/[\p{L}\d]/u.test(rest); };

/** Sentences that can go on without their first words, and what then comes after them: "moved 1000 to savings and 500 to cash". */
const GOES_ON = [
  [/^((?:i\s+)?(?:just\s+)?(?:moved?|transfer(?:red)?|shift(?:ed)?)\s+)\D*\d/i, text => SUM_FIRST.test(text) && /\s(?:to|into)\s+\S/i.test(text)],
  [/^((?:i\s+)?(?:saved?|put|add(?:ed)?)\s+)\D*\d/i, async (text, { custom }, look, before) => {
    const goal = extractAmount(text)?.rest.replace(/^(?:for|to|towards|into|in)\s+(?:the\s+|my\s+)?/i, '');
    // "Save 500 holiday and 200 car": said the same way, so it is a goal too, or should be.
    const isSame = SUM_FIRST.test(text) && /^\D+\s\S*\d\S*\s\D+$/.test(before.text) && !matchCategory(goal, custom) && !findMerchant(goal, { isName: true });
    return Boolean(goal) && (isSame || await look.isGoal(goal));
  }],
  [/^((?:(?:my|the)\s+)?balance\s+)\D*\d/i, (text, { accounts }) => { const name = text.match(/^(\D+?)\s+\S*\d\S*$/)?.[1]; return Boolean(name) && (ACCOUNT.test(name) || accounts.some(a => a.name.toLowerCase() === name.toLowerCase())); }],
  [/^((?:i|we)(?:\s+have|'ve\s+got|\s+have\s+got)\s+)\S*\d/i, text => SUM_FIRST.test(text) && /\s(?:(?:in|on)\s+\S|cash\b)/i.test(text)],
  [/^((?:i\s+)?(?:re)?paid\s+(?:off\s+)?)\S*\d/i, text => SUM_FIRST.test(text) && /\s(?:on|off|to|into)\s+(?:my\s+|the\s+)?(?:\S+\s+)?(?:card|loan|bond|account)$/i.test(text)],
  [/^((?:change|edit|fix|correct|update|set)\s+)\D+\s+to\s+\S/i, text => /^\D+\s+to\s+\S/i.test(text)],
  [/^((?:(?:i\s+)?(?:just\s+)?(?:cancell?ed|stopped)|cancel|stop|delete|remove)\s+)(?!(?:all|it|that)\b)\p{L}/iu, (text, _ctx, look, before) => (before.kind === 'plan' && isFixed(extractAmount(text)?.rest.trim() || text)) || look.isBill(text)],
  [/^((?:(?:i|we)\s+)?(?:still\s+)?(?:must|have\s+to|need\s+to|should)\s+(?:still\s+)?pay\s+|(?:please\s+)?remind\s+me\s+to\s+pay\s+)\D*\d/i, (text, { today }) => /^(?:the|my|our)\s+\D+\d/i.test(text) || (/\d/.test(text) && extractDate(text, today, { future: true }).date > today)],
];

const HOLDS = /^(?:(?:my|the)\s+)?(?:\S+\s+)?balance\s.*\d|^(?:i|we)\s+(?:still\s+)?owe\s+\S*\d\S*(?:\s\d{3})*\s+on\s+\S.*\s(?:account|card|loan|bond)$|^(?:i|we)(?:\s+have|'ve\s+got|\s+have\s+got)\s+\S*\d\S*\s+(?:left\s+)?(?:(?:in|on)\s|cash\b)/i;
const PLANS = /^(?:(?:(?:i|we)\s+)?(?:still\s+)?(?:must|have\s+to|need\s+to|should)\s+(?:still\s+)?pay|(?:please\s+)?remind\s+me\s+to\s+pay)\s.*\d/i;
// "I earn 25000 a month", "I get paid 2300 weekly", "I spend 4000 a month on groceries", "rent is due on friday"
const TOLD = /^(?:(?:i|we)\s+(?:earn|spend)\s.*\d.*\b(?:a|per|each|every)\s+month\b|(?:i|we)\s+(?:earn|make|get\s+paid)\s+[^\s\d]?\s?\d[\d.,\s]*k?\s+(?:weekly|(?:a|per|each|every)\s+(?:week|(?:mon|tues|wednes|thurs|fri|satur|sun)day))$|(?:i|we)\s+(?:want|would\s+like|need|plan|hope)\s+to\s+save\s.*\d|(?:(?:my|our)\s+)(?:\S+\s+)?(?:income|salary|pay|wages?)\s+(?:is|=)\s+\S*\d|(?:my|our)\s+(?:\S+\s+){0,2}(?:budget|goal|target|limit|max(?:imum)?)\s+(?:(?:for|on)\s+(?:\S+\s+){1,3})?(?:is|=)\s+\S*\d|(?:(?:i|we)\s+(?:want|would\s+like|need|plan|hope|have)\s+to\s+)?(?:limit|cap)\s+\D+\s(?:to|at)\s+\S*\d|(?:i|we)\s+(?:want|would\s+like|need|plan)\s+to\s+spend\s.*\d.*\s(?:on|for)\s|(?:per\s+month|limits)\?\s)/i;
const DAYS_OF_BILLS = /^[^\d]{2,40}\son\s+the\s+\d{1,2}(?:st|nd|rd|th)\s*(?:,|;|and\s|en\s)[^\d]{2,40}\son\s+the\s+\d{1,2}(?:st|nd|rd|th)\b/i;
const ON_THE = /^(?:(?:the|my|our)\s+)?([^\d]{2,40}?)\s+(?:is\s+)?on\s+the\s+\d{1,2}(?:st|nd|rd|th)$/i; // "rent on the 1st, gym on the 5th"
const IS_DUE = /^(?:(?:the|my|our)\s+)?[^\d]{2,40}?\s+(?:is|are|falls|comes)\s+due\s+(?:(?:on|by)\s+)?(\S.*)$/i;
const DOES = [
  /^they pay\? /,
  PLANS,
  TOLD,
  PAYDAY,
  /^(?:(?:i|we)\s+)?(?:just\s+)?(?:moved?|transferred|transfer|shift(?:ed)?|deposited|deposit(?=.*\s(?:to|into|in)\s)|withdrew|withdraw|drew|took\s+out|atm)\s.*\d/i,
  /^(?:(?:i|we)\s+)?(?:saved?|put|add(?:ed)?(?=.*\sto\s))\s.*\d/i,
  /^(?:(?:(?:private|personal|business|work)\s+)?(?:trip|drove|drive|travell?ed)\b.*\d|\d+(?:[.,]\d+)?\s*km\s+(?:to|from|for|in)\b)/i,
  /^(?:(?:i\s+)?(?:just\s+)?(?:cancell?ed|stopped)|skip|delete|remove|cancel|stop)\s+(?!all\b|it\b|that\b)\p{L}/iu,
  /^(?:change|edit|fix|correct|update|set)\s+\D+\s+to\s+\S/i,
  /^(?:(?:i|we)\s+)?(?:just\s+)?(?:got|received)\s+(?:paid|my\s+(?:salary|pay|wages?))$|^(?:my\s+)?(?:salary|pay|wages?)\s+(?:came\s+in|is\s+in|landed|arrived)$/i,
];
/** Whether it is about something else than a purchase: money that is moved, lent or there, a trip, a plan. */
export const isNoPurchase = text => HOLDS.test(text) || DOES.some(rule => rule.test(text)) || isRoute(text) || Boolean(aboutSomebody(text));
// "Sam bought lunch 120", "Sam paid 90 for petrol": the things behind it are what Sam bought too.
const THEIRS = only(`${THEY}(?:(?:bought|got|fetched|ordered|covered|treated|sponsored|paid\\s+for)\\s.*\\d.*|paid\\s+\\S*\\d\\S*\\s+for\\s.*)`);
const PAYS = /^(?:(?:i|we)\s+)?(?:(?:have|just|also)\s+)*(?:(?:re)?paid|settled)\s+(?:off\s+)?.*\d/i;
// "Dinner 640 split with Sam", "dinner 640, Sam owes me half", "dinner 600, my share 200"
const SHARED = /(?:^|\s)(?:split|shared?|halved|halves|half[\s-]?half|half\s+each|fifty[\s-]fifty|50\s?[/-]\s?50|dutch|between\s+(?:me|us))\b|\d.*\s(?:(?:owes?|pays?)\s+(?:me|us)|(?:share|part|portion))\b/i;
const WAYS = /\b\d{1,2}\s*ways?\b|\b50\s?[/-]\s?50\b/gi;
// "Paid the rent", "rent is paid", "Sam paid": only something when that is open, or a bill.
const WITHOUT_SUM = [
  /^(?:(?:i|we)\s+)?(?:(?:have|just|already|also)\s+)*(?:paid|repaid|settled(?:\s+(?:up\s+)?with)?)\s+(?:back\s+)?(?:the\s+|my\s+)?([^\d]+?)(?:\s+back)?$/i,
  /^(?:the\s+|my\s+)?([^\d]+?)\s+(?:(?:is|was|has|have|already|just|also)\s+)*(?:paid|settled)(?:\s+(?:me|us|up|back))*$/i,
];
const PAID_IT = only(`${THEY}(?:paid|covered|treated)(?:\\s+(?:it|that|for\\s+(?:it|that|this)))?`);
const ASKS = /^(?:(?:show|send|give)\s+(?:me\s+)?)?(?:(?:my|the)\s+)?(?:summary|overview|left|owed|debts?|claims|balances?|accounts|bills|budgets?|goals|trips|logbook|recent)\??$/i;

// ── What belongs to the part in front of it ──────────────────────────────────

const CLAIM_IT = /^(?:(?:i|we|to|will|must|can|i'll|please|need|have)\s+)*(?:re)?claim(?:\s+(?:it|this|that|back|for\s+it))*$|^(?:claimable|reimbursable|to\s+be\s+(?:claimed|reimbursed)(?:\s+back)?)$/i;
const HOW = /^(?:paid\s+)?(?:(?:by|with|in|via|on|from)\s+)?(?:my\s+|the\s+)?(.+)$/i;
const TAGS = /^#[\p{L}\d_-]+(?:\s+#[\p{L}\d_-]+)*$/u;
const PARTLY = [
  /^(?:(?:with|plus|incl\w*)\s+)?(?:an?\s+)?(?:tip\s+(?:(?:of|was)\s+)?\S*\d\S*|\S*\d\S*\s+(?:rand\s+)?tip)$/i,
  only(`(?:my|(?:the\\s+)?(?:others?'?|rest)|${PERSON}(?:'s?|s))\\s+(?:share|part|half|portion|bit)\\b.*`),
  /^(?:the\s+)?(?:others?|rest|friends?|they)\s+(?:all\s+)?owes?\s+(?:me|us)\b/i,
  /^(?:(?:i|we|will|must|can|i'll|please)\s+)*(?:re)?claim\b/i,
];

/** Nothing by itself: "for work", "cash", "yesterday", "#durban", "tip 60", "my share 200". */
function isBehind(text, { today, accounts }) {
  return isAside(text, today) || isDay(text, today) || TAGS.test(text) || PARTLY.some(rule => rule.test(text))
    || Boolean(paymentMethod(text.match(HOW)?.[1])) || !takeSource(` ${text}`, accounts).rest.trim();
}
/** With a comma in front of these, some rules read a name. */
const isDetail = (text, ctx) => isDay(text, ctx.today) || TAGS.test(text) || Boolean(paymentMethod(text.match(HOW)?.[1])) || !takeSource(` ${text}`, ctx.accounts).rest.trim();

// ── Cutting ──────────────────────────────────────────────────────────────────

// A quick look first, so that a plain message costs nothing.
const HAS_CUE = new RegExp(`(?:\\b(?:did|does|owes?|skuld|borrowed|${LENT}|${PAID}|refunded|reimbursed|got|received|gekry|settled|split|shared?|halved|halves|half|fifty|dutch|moved?|transfer|shift(?:ed)?|deposit(?:ed)?|withdrew|withdraw|drew|took|atm|saved?|put|into|fund|add(?:ed)?|trip|drove|drive|travell?ed|balance|have|got|must|need|should|remind|cancell?ed|cancel|stop(?:ped)?|skip|delete|remove|change|edit|fix|correct|update|set|undo|both|all|each|claim(?:able)?|reimbursable|earn|spend|will|shall|going|gonna|wanna|want|planning|thinking|considering|looking|might|may|could|would|like|paying|settling|saw|seen|spotted|found|quoted?|quotation|estimated?|kwotasie|return(?:ed|ing)|sent|taking|sending|due|summary|overview|left|owed|debts?|accounts?|bills|budgets?|goals?|targets?|limits?|max(?:imum)?|trips|logbook|recent|salary|pay|wages?)|km)\\b|\\?\\s*$`, 'i');
// These read a list by themselves, or have "and" in a name.
const IS_ONE = /^(?:limits(?:\s+a\s+week)?|per\s+month)\?\s|^(?:(?:set|new|add|create|show|my|a|an|the|personal|always)\s+)*(?:budgets?|(?:limit|cap)(?=\s\D*\s)|goals?|bills?|subscriptions?|categor(?:y|ies)|rules?|search|find|compare|export|excel|report|pdf|import|household|join|forget|help|call\s+me|my\s+name|notes?)\b/i;

const SHORT = '(?:dr|mr|mrs|ms|prof|st|no|nr|incl|excl|approx|co|ltd|vs|ave|rd)';
const CUT = new RegExp(`(\\s*\\n\\s*)|(\\s*;\\s*|(?<=[\\p{L}\\d)%])(?<!\\b${SHORT})[.!]\\s+(?=\\S))|(\\s*,\\s+|,(?=\\p{L}))|(\\s+(?:and|en|&|\\+|plus|then)\\s+)`, 'giu');
const JOINS = /^(?:(?:and|en|but|then|also|plus)\s+)+(?=\S)/i;
const [LINE, SENTENCE, COMMA, AND] = [4, 3, 2, 1];

// "Nedbank: R89.90 purchase at Netflix.com on card ending 1234. Available balance R3,400.00" is about one payment.
const FROM_BANK = /\b(?:a\/c|card\s+ending|(?:acc(?:ount)?|card|cheq(?:ue)?)\s?\.{2,}\s?\d|debited|credited|reserved\s+for)\b|^\W*(?:absa|capitec|fnb|investec|nedbank|standard\s+bank|tymebank|discovery\s+bank|bank\s+zero)\s*:/i;

/** "Split dinner 640 and taxi 80 with Sam" as "dinner 640 and taxi 80, both split with Sam" */
const OWED_UNTIL = /^((?:(?:i|we)\s+)?(?:borrowed|owe)\s[^,;\n]*\d[^,;\n]*?)\s+((?:until|till?|by|before|due(?:\s+back)?(?:\s+(?:on|by))?)\s+[^,;\n]{3,25})$/i;
const UNTIL = /^(?:until|till?|by|before|due(?:\s+back)?(?:\s+(?:on|by))?)\s+/i;
const SPLIT_ALL = /^(?:(?:i|we|please)\s+)*(?:split|shared?|halved?)\s+(?:the\s+)?(.*\d.*)\s+((?:with|between)\s+\D+)$/i;
function splitBehind(text, today) {
  // "Borrowed 500 from Sam until friday"
  const [, front, when] = text.match(OWED_UNTIL) || [];
  if (front && isWhen(when.replace(UNTIL, ''), today)) return `${front}, must pay it back ${when.replace(UNTIL, 'by ')}`;
  const [, list, people] = text.match(SPLIT_ALL) || [];
  return list && cutUp(list).filter(p => /\d/.test(p.text)).length > 1 ? `${list}, all split ${people}` : text;
}

// "Groceries 450 (milk and bread), petrol 600": what is between brackets belongs to the thing in front of it.
const ASIDES = /\([^()\n]+\)/g;

/** The pieces of a text: `by` is how strongly each is kept apart from the one before it, and `joint` with what. */
function cutUp(text) {
  const pieces = [];
  let [from, by, joint] = [0, 0, ''];
  const asides = [...text.matchAll(ASIDES)].map(m => [m.index, m.index + m[0].length]);
  const add = end => {
    const piece = text.slice(from, end).trim();
    if (piece) pieces.push({ text: piece.replace(JOINS, ''), by, joint });
    return Boolean(piece);
  };
  for (const m of text.matchAll(CUT)) {
    if (asides.some(([start, end]) => m.index > start && m.index < end - 1)) continue;
    const strength = m[1] ? LINE : m[2] ? SENTENCE : m[3] ? COMMA : AND;
    if (add(m.index) || strength > by) [by, joint] = [strength, m[0]];
    from = m.index + m[0].length;
  }
  add(text.length);
  return pieces;
}

/** What a part is by itself. Without a kind it only says something with the one next to it. `parts`: it is about several people. */
async function readPart(text, ctx, look) {
  const parts = await ofSeveral(text, ctx, look);
  if (parts) return { parts };
  if (canBeName(text.match(THEIRS)?.[1]) && await isSomebody(text.match(THEIRS)[1], ctx, look)) return { kind: 'said', text, isTheirs: true };
  const saved = readPutAway(text);
  if (saved?.isSure && await look.isGoal(goalKey(saved.name))) return { kind: 'said', text };
  const due = toBePaid(text, ctx.today);
  if (due) return { kind: 'said', text: due };
  const entries = parseQuickAdd(text, ctx);
  const isPlain = Boolean(entries?.length) && entries.every(e => e.merchant);
  const about = aboutSomebody(text);
  if (about && (about.isOwed || await isSomebody(about.who, ctx, look))) return about.isMine && isPlain && await look.isBill(about.who) ? { kind: 'plain', text } : { kind: 'said', text, about };
  if (HOLDS.test(text)) return { kind: 'holds', text };
  const plan = readPlan(text, ctx);
  if (plan) return { kind: 'plan', text, plan };
  const [, day] = text.match(IS_DUE) || [];
  const [, bill] = text.match(ON_THE) || [];
  if ((day && isWhen(day, ctx.today)) || (bill && await look.isBill(bill))) return { kind: 'said', text };
  if (DOES.some(rule => rule.test(text)) || isRoute(text) || (SHARED.test(text) && extractAmount(text.replace(WAYS, ' ')))) return { kind: 'said', text };
  // A bill that is paid is found by its name when it is saved.
  if (PAYS.test(text)) return { kind: isPlain && await look.isBill(entries[0].merchant) ? 'plain' : 'said', text };
  const name = WITHOUT_SUM.map(rule => text.match(rule)?.[1]).find(Boolean);
  if (name && (await look.isBill(name) || await look.isOpen(name))) return { kind: 'said', text, isAll: true };
  return isPlain ? { kind: 'plain', text, entries } : { text };
}

const STILL_OWES = /^(?:(?:he|she|they|i)\s+)?(?:still\s+|also\s+)*(?:owes?|skuld)\s+(?:(?:me|us|him|her|them)\s+)?(\S*\d.*)$/i;
const PAID_TOO = /^(?:(?:he|she|they)\s+)?(?:(?:has|have|already|also|just)\s+)*paid\s+(?:me\s+)?(?:back\s+)?(\S*\d\S*(?:\s+(?:back|today|yesterday).*)?)$/i;
const EACH_TIME = '(\\S*\\d\\S*\\s+(?:back\\s+)?(?:(?:a|per|each|every)\\s+(?:month|week)|monthly|weekly)(?:\\s.*)?)';
const THEY_PAY_EACH = only(`(?:(?:he|she|they)(?:'ll|\\s+(?:will|must|can|is|are))?\\s+(?:to\\s+)?(?:re)?pay(?:s|ing)?\\s+|(?:(?:will|must|to)\\s+)*(?:re)?pay(?:s|ing)?\\s+(?=(?:(?:me|us|it)\\s+)*back\\s))(?:(?:me|us|it|back)\\s+)*(?:(?:at|with|in|by)\\s+)?${EACH_TIME}`);
const PAYS_EACH = only(`(?:(?:i|we|and|to|will|must|have\\s+to|need\\s+to|i'll|we'll|i'm|am|are)\\s+)*(?:(?:re)?pay(?:ing)?|(?:re)?payments?(?:\\s+(?:of|are|is))?|instal+ments?(?:\\s+(?:of|are|is))?|at)\\s+(?:(?:it|them|him|her|that)\\s+)?(?:back\\s+|off\\s+)?(?:(?:it|them)\\s+)?(?:(?:at|with|in|by)\\s+)?${EACH_TIME}`);
const PAY_BACK = only(`(?:(?:and|but)\\s+)*(?:(?:i|we)(?:['’]?(?:ll|m|re))?\\s+)?(?:(?:will|must|should|have|need|got|going|am|are|to|gonna|promised)\\s+)*(?:(?:re)?pay(?:ing)?|give|giving|return(?:ing)?|settl(?:e|ing)|due)\\s+(?:(?:off|back|up|all|of|it|that|them|him|her|everything|the\\s+money)\\s+)*(.+)`);
/** "Pay back on friday", "must pay him 5500 by the 5th", after what they owe: the sum and the day. Null when it says no day. */
function payBack(text, sum, today) {
  const when = text.match(PAY_BACK)?.[1];
  if (!when) return null;
  const all = day => `${day}${readBillDay(day) ? ' once' : ''}`; // "by the 5th" is not each month
  if (isWhen(when, today)) return `${sum.replace(/\s+(?:for|vir|at|with)\s.*$/i, '')} ${all(when)}`;
  const [, amount, day] = when.match(new RegExp(`^${SUM}\\s+(?:back\\s+)?(.+)$`, 'i')) || [];
  return amount && isWhen(day, today) ? `${amount} ${all(day)}` : null;
}
const NAME_AND_SUM = only(`${PERSON}(?:\\s+|\\s*[:=]\\s*)(\\S*\\d.*)`);
const NAMES_AND_SUM = only(`${NAMES}\\s+(\\S*\\d.*)`);
const SUM_AND_NAME = only(`${SUM}\\s+(?:back\\s+)?(?:to|from|vir|aan|van)\\s+${PERSON}${TAIL}`);
const IS_SUM = only(SUM);
const ONLY_SUM = only(`(?:another\\s+)?${SUM}(?:\\s+(.+))?`);
// "Dinner 640 split with Sam 200, Kim 150": every one of them with what they pay.
const SPLIT_WITH = /\b(?:split|shared?|halved)\b.*?\s(?:with|between)\s+(\D.*)$/i;
const isInSums = text => { const who = text.match(SPLIT_WITH)?.[1]; return Boolean(who) && cutUp(who).every(({ text: one }) => /^\D+\s\S*\d\S*$/.test(one)); };
const THEM = /\b(?:he|she|they|him|her|them|hy|sy|hom|haar)\b/i;

/** "Lerato 300" after "lent Sam 200" is "lent Lerato 300". Null when a part does not go on with what came before it. */
async function goesOn(text, before, ctx, look) {
  for (const [head, isMore] of GOES_ON) {
    const first = !head.test(text) && before.text.match(head)?.[1];
    if (first && await isMore(text, ctx, look, before)) return `${first}${text}`;
  }
  const { about } = before;
  if (!about) return null;
  const { who, sum, say, theyOwe, isDebt, isOwed } = about;
  // "Borrowed 5000 from Capitec, pay back 650 a month": a bill that makes it smaller, see paysBack() in people.js. What Sam pays back is no income.
  const each = text.match(theyOwe ? THEY_PAY_EACH : PAYS_EACH)?.[1];
  if (each) return theyOwe ? `they pay? ${who}: ${each}` : `must pay ${who} ${each}`;
  const back = isDebt && !theyOwe && payBack(text, sum, ctx.today);
  if (back) return `must pay ${who} ${back}`;
  if (aboutSomebody(text)) return null; // "lent lerato 300" needs no help
  const more = text.match(STILL_OWES)?.[1];
  if (more) return theyOwe ? `${who} still owes me ${more}` : `i still owe ${who} ${more}`;
  const paid = theyOwe && text.match(PAID_TOO)?.[1];
  if (paid) return `${who} paid me ${paid}`;
  const named = THEM.test(text) && text.replace(THEM, who);
  if (named && aboutSomebody(named)) return named;
  const [, name, amount] = text.match(NAME_AND_SUM) || [];
  // "I owe Truworths 2400 and Edgars 1800". After "I owe Sam 200", "Checkers 450" was bought there.
  const isShop = one => Boolean(findMerchant(one, { isName: true }));
  if (name && ((isOwed && !theyOwe && isShop(who) && isShop(name)) || await isSomebody(name, ctx, look))) return say(name, amount);
  const [, list = '', ofThem] = text.match(NAMES_AND_SUM) || [];
  const names = list.split(LISTED);
  if (names.length > 1 && names.every(one => IS_NAME.test(one)) && (await Promise.all(names.map(one => isSomebody(one, ctx, look)))).every(Boolean)) return say(list, ofThem);
  const [, other, person, tail = ''] = text.match(SUM_AND_NAME) || [];
  if (person && await isSomebody(person, ctx, look)) return say(person, `${other}${tail}`);
  const [, again, words = ''] = text.match(ONLY_SUM) || [];
  if (!again) return null;
  // "50 for taxi", "100 today". After "paid Sam 200", "50 for coffee" is a new expense.
  const what = extractDate(words, ctx.today).rest.trim();
  return !what || (/^(?:for|vir)\s/i.test(what) && (theyOwe || isDebt || /\sfor\s/i.test(sum))) ? say(who, text) : null;
}

/** "Dinner 640, Sam owes me 200 and Kim 150": what they pay back is a part of the dinner. Null when it does not fit in it. */
function shareOf(before, clause, ctx) {
  const { who, sum } = clause.about;
  const said = readMoney(sum);
  if (!said || !/^(?:(?:of|for)\s+(?:it|that|this))?$/i.test(said.rest.trim())) return null;
  if (before.kind === 'shares') {
    const left = round2(before.left - said.amount);
    return left >= 0 && clause.kind !== 'each' && (said.currency || null) === before.currency ? { left, shares: [...before.shares, { person: who, amount: said.amount }] } : null;
  }
  const [entry, ...more] = (before.kind === 'plain' && parseQuickAdd(before.text, ctx)) || [];
  if (!entry || more.length || entry.type !== 'expense' || entry.recurring || said.amount > entry.amount || (said.currency || null) !== (entry.currency || null)) return null;
  if (clause.kind === 'each') return { ...clause, expense: before.text };
  return { kind: 'shares', text: `${before.text}, ${clause.text}`, expense: before.text, currency: said.currency || null, left: round2(entry.amount - said.amount), shares: [{ person: who, amount: said.amount }] };
}

// "Groceries 850 and lunch 120, both split with Sam", "…, all for work", "…, claim them from Acme"
const OF_ALL = /^(?:(?:and|but)\s+)?(both|all|each)(?:\s+of\s+(?:them|these|those|it))?(?:\s+(?:is|are|was|were|must\s+be|to\s+be))?\s+(\S.*)$/i;
const DO_TO_ALL = /^(?:(?:please|i|we|and)\s+)*(split|share|claim|keep|make|mark|tag|log)\s+(both|all|them(?:\s+(?:both|all))?|these|everything)(?:\s+of\s+(?:them|these|those))?\s+(?:as\s+|a\s+)?(\S.*)$/i;
function saidOfAll(text) {
  const [, which, words] = text.match(OF_ALL) || [];
  if (words) return { isBoth: /^both/i.test(which), words };
  const [, verb, them, rest] = text.match(DO_TO_ALL) || [];
  return rest ? { isBoth: /both/i.test(them), words: /^(?:split|share|claim)/i.test(verb) ? `${verb} ${rest}` : /^tag/i.test(verb) ? `#${rest.replace(/^#/, '')}` : rest } : null;
}

/** The same words behind each of these parts. Null when one of them does not take them. */
async function addToAll(clauses, words, ctx, look) {
  const list = [];
  for (const clause of clauses) {
    const [entry, ...more] = (clause.kind === 'plain' && parseQuickAdd(clause.text, ctx)) || [];
    const read = await readPart(`${clause.text} ${words}`, ctx, look);
    if (!read.kind || more.length) return null;
    // "Coffee 45 both nice": it must not become a part of the name.
    if (entry && read.kind === 'plain' && parseQuickAdd(read.text, ctx).some(e => e.merchant !== entry.merchant || e.amount !== entry.amount)) return null;
    list.push({ ...clause, ...read, isOurs: true });
  }
  return list;
}

const SPLIT_IT = /^(?:(?:we|i)\s+)?(?:split|shared?|halved|(?:went\s+)?(?:halves|dutch|50\s?[/-]\s?50))\b.*\s(?:with|between)\s/i;
const joined = pieces => pieces.map((p, i) => (i ? p.joint + p.text : p.text)).join('');

/** "Yesterday: coffee 45, lent Sam 200" and "coffee 45, lent Sam 200, yesterday": the day of all of it. */
function sharedDay(text, today) {
  const [head, day] = text.match(/^([^:\n]{3,30}):\s*(?=\S)/) || [];
  if (day && isDay(day, today)) return { day, pieces: cutUp(text.slice(head.length)) };
  const pieces = cutUp(text);
  const isApart = i => pieces.length > 2 && pieces.at(i).by >= COMMA;
  if (isApart(1) && isDay(pieces[0].text, today)) return { day: pieces[0].text, pieces: pieces.slice(1) };
  if (isApart(-1) && isDay(pieces.at(-1).text, today)) return { day: pieces.at(-1).text, pieces: pieces.slice(0, -1) };
  return { pieces };
}

/** "Budget groceries 3000 / petrol 1500": two budgets. With "coffee 45" below it that is an expense. */
function isLimit(line, { custom }) {
  const { amount, rest } = extractAmount(line) || {};
  return amount >= 100 && Boolean(matchCategory(rest, custom, { exact: true }));
}

/**
 * "Goal holiday 10000 / goal car 50000 / coffee 45": what reads a whole line has one of its own.
 * And "monday / coffee 45 / lent sam 200 / tuesday / petrol 600": each day is about what is below it.
 */
async function lineByLine(said, ctx, look) {
  const lines = said.split(/\s*\n\s*/).filter(Boolean);
  if (/^(?:set\s+)?(?:my\s+)?budgets?\b/i.test(lines[0]) && lines.slice(1).every(line => isLimit(line, ctx))) return null;
  const isOwn = line => (IS_ONE.test(line) || TOLD.test(line)) && /\s\S*\d/.test(line);
  const days = lines.filter(line => isDay(line, ctx.today));
  if (lines.length < 2 || !(lines.some(isOwn) || (days.length > 1 && isDay(lines[0], ctx.today)))) return null;
  const clauses = [];
  let day = '';
  for (const line of lines) {
    if (isDay(line, ctx.today)) { day = line; continue; }
    const text = day && !extractDate(line, ctx.today).date ? `${line} ${day}` : line;
    if (isOwn(line)) { clauses.push({ kind: 'said', text }); continue; }
    if (IS_ONE.test(line)) return null; // "budget for food" with a list below it
    const read = await readClauses(text, ctx, look) || [await readPart(text, ctx, look)].flatMap(one => one.parts || [one]);
    clauses.push(...read);
  }
  return clauses.length > 1 && clauses.every(c => c.kind) && clauses.some(c => c.kind !== 'plain') ? clauses : null;
}

/** "Rent 8500 a month, groceries 3000 a month": the rent is a bill, and what differs each time can have a limit. Null without such a limit. */
function withLimits(said, ctx) {
  const parts = cutUp(said).map(({ text }) => ({ text, rate: readRate(text) }));
  const limits = parts.filter(({ rate }) => rate && rate.per !== 'day' && monthlyKind(rate.what) === 'limit');
  if (parts.length < 2 || !limits.length) return null;
  const apart = parts.filter(part => !limits.includes(part));
  if (!apart.every(({ text }) => parseQuickAdd(text, ctx)?.every(e => e.merchant && !e.unsure))) return null;
  // One by the week and one by the month: all by the month.
  const isWeekly = limits.every(({ rate }) => rate.per === 'week');
  const sums = limits.map(({ rate }) => (rate.per === 'month' || isWeekly ? rate.sum : readMoney(rate.sum)?.currency ? null : Math.round(readMoney(rate.sum).amount * 52 / 12)));
  if (sums.some(sum => sum === null)) return null;
  return [...apart.map(({ text }) => ({ kind: 'plain', text })), { kind: 'said', text: `limits${isWeekly ? ' a week' : ''}? ${limits.map(({ rate }, i) => `${rate.what} ${sums[i]}`).join('; ')}` }];
}

const HAS_PARTS = /\d.*\b(?:paid|payed|deposit|down|half|rest|balance|remainder|remaining|owe|owing|outstanding|still|so\s+far|up\s?front|advance|savings|fund)\b|\b(?:paid|gave|put)\b.*\d.*\d|\bhalf\b.*\d/i;
/** "School trip 1500, paid 750 so far", also with other things around it. Null when nothing in it is said like that. */
async function partsOfPrice(said, ctx, look) {
  if (!HAS_PARTS.test(said) || IS_ONE.test(said)) return null;
  const whole = await partOfPrice(said, ctx, look);
  const pieces = whole ? [] : cutUp(said);
  if (pieces.length < 2 || pieces.length > 12) return whole;
  for (let from = 0; from < pieces.length; from++) {
    for (let to = Math.min(pieces.length, from + 4); to > from; to--) {
      const clauses = await partOfPrice(joined(pieces.slice(from, to)), ctx, look);
      if (!clauses) continue;
      const others = [];
      for (const text of [joined(pieces.slice(0, from)), joined(pieces.slice(to))]) others.push(text ? await readClauses(text, ctx, look) || [await readPart(text, ctx, look)].flatMap(one => one.parts || [one]) : []);
      return others.flat().every(c => c.kind) ? [...others[0], ...clauses, ...others[1]] : null;
    }
  }
  return null;
}

const PREPAID = /\b(?:airtime|data|electricity|elec|prepaid|pre-paid|units|gautrain|my\s?citi|rea\s?vaya|areyeng|go\s?george|(?:gift|bus|train|travel|phone)\s?cards?|vouchers?|e-?tag|etolls?)\b/i;
const ON_CREDIT = /\b(?:deposit|lay-?\s?by|loan|bond|debt|fees|account|instal+ments?|owed?)\b/i;
const PAID_AT_ONCE = ['groceries', 'dining', 'gas', 'transport', 'pharmacy', 'entertainment', 'personal'];
/** The balance that is told with a purchase: of the phone ("its own"), of the bank, or of the bill ("?": that has to be asked). */
async function whoseBalance(text, { category, amount }, balance, look) {
  if (balance === null || category === 'airtime' || PREPAID.test(text)) return 'its own';
  const inBank = await look.inBank();
  if (inBank !== null && Math.abs(inBank - amount - balance) <= 0.1 * Math.abs(inBank)) return 'the bank';
  if (ON_CREDIT.test(text) || category === 'fees') return '?';
  return PAID_AT_ONCE.includes(category) || !balance || balance >= 10 * amount ? 'the bank' : '?';
}

/** What was paid of the price of one thing, and what still has to be. Null when it says something else. */
async function partOfPrice(said, ctx, look) {
  const buys = (text, amount) => { const [entry, ...more] = parseQuickAdd(text, ctx) || []; return entry?.type === 'expense' && entry.merchant && !entry.recurring && !more.length && (!amount || entry.amount === amount); };
  const plain = text => ({ kind: 'plain', text, isOurs: true });

  // "Microwave 1200, taking 200 from savings": all of it is spent, and some of it was moved first.
  const saving = readFromSavings(said);
  if (saving && buys(saving.bought)) {
    if (await look.isGoal(saving.from)) return [plain(saving.bought), { kind: 'said', text: `took ${saving.sum} from ${saving.from}` }];
    if (ctx.accounts.some(a => a.kind === 'savings')) return [plain(saving.bought), { kind: 'said', text: `moved ${saving.sum} from ${saving.from}` }];
    return [plain(`${saving.bought} (${saving.sum} from ${saving.from})`)];
  }

  const { bought: thing, sum: left, amount: balance, isBank } = readBalance(said) || {};
  if (thing && buys(thing) && !await look.isBill(parseQuickAdd(thing, ctx)[0].merchant)) {
    const [entry] = parseQuickAdd(thing, ctx);
    const whose = isBank ? 'the bank' : await whoseBalance(thing, entry, balance, look);
    if (whose === 'its own') return [plain(`${thing} (balance ${left})`)];
    return [plain(thing), whose === 'the bank' ? { kind: 'holds', text: `balance ${left}` } : { kind: 'said', isAfter: true, text: `holds? ${left} of ${entry.merchant}` }];
  }

  const part = readPartPaid(said, ctx.today);
  if (!part) return null;
  const { what, where, how, paid, total, rest, sum, when, over, isSure } = part;
  const words = (...list) => list.filter(Boolean).join(' ');
  if (rest && !over && await look.isBill(what)) return [{ kind: 'said', text: words('paid', paid, 'of the', what, how), isOurs: true }];
  const bought = words(what, paid, where, how, rest && `(${where ? `${what}, ` : ''}${paid} of ${total})`);
  if (!buys(bought, readMoney(paid)?.amount)) return null;
  if (!rest) return [plain(bought)];
  if (over) return [plain(words(what, total, 'over', `${over},`, 'deposit', paid, how))];
  return [plain(bought), { kind: 'said', isAfter: true, text: when ? `must pay ${what} ${sum} once ${when}` : `${isSure ? 'rest' : 'discount'}? ${sum} of ${what}` }];
}

/** Reads piece after piece, each with what came before it. */
class Reader {
  clauses = [];

  constructor(ctx, look) { Object.assign(this, { ctx, look }); }

  get last() { return this.clauses.at(-1); }

  /** @param {Object} read - from readPart(); @param {{ by: number, joint: string }} place - where it was in the message */
  add(read, { by, joint }) {
    for (const clause of read.parts || [read]) {
      const { last } = this;
      const share = last && clause.about?.isShare && shareOf(last, clause, this.ctx);
      if (share) this.clauses[this.clauses.length - 1] = { ...last, ...share, about: clause.about };
      else this.clauses.push({ ...clause, by, joint });
    }
  }

  /** It belongs to the part in front of it. Nobody says that much about one thing, and reading it again and again would take minutes. */
  async join({ text, joint }) {
    const added = `${isDetail(text, this.ctx) ? ' ' : joint}${text}`;
    this.isTooLong = this.last.text.length + added.length > MOST_WORDS;
    if (this.isTooLong) return;
    const before = this.clauses.pop();
    if (before.expense) this.clauses.push({ ...before, expense: `${before.expense}${added}` });
    else this.add(await readPart(`${before.text}${added}`, this.ctx, this.look), before);
  }

  /** "Groceries 850 and lunch 120, both split with Sam": puts the same behind each of them. False when it cannot. */
  async addToLast(count, words) {
    const changed = await addToAll(this.clauses.slice(-count), words, this.ctx, this.look);
    if (changed) this.clauses.splice(-count, count, ...changed);
    return Boolean(changed);
  }

  /** How many expenses "split with Sam" can be about: those that are closer to each other than to these words. */
  splitCount({ by }) {
    let count = 1;
    if (this.last.by < by) while (this.clauses.at(-count).by <= by && this.clauses.at(-count - 1)?.kind === 'plain') count++;
    return count;
  }
}

/**
 * The things a message says. Null when that is only one, or a plain list of expenses: others read those.
 * @param {{ today: string, custom: Object[], accounts: Object[] }} ctx
 * @param {{ isPerson, isOpen, isBill, isGoal, isLogged, inBank }} look - each takes a name: somebody they know, somebody with something open, a bill, a goal, an expense of the last days.
 *   Only inBank() does not: what should be in their bank now, or null
 * @returns {Promise<Clause[]|null>}
 */
export async function readClauses(input, ctx, look) {
  const said = tidyMessage(input);
  if (FROM_BANK.test(said) || readDivision(said, ctx) || saysDivision(said, ctx)) return null;
  const apart = (said.includes('\n') && await lineByLine(said, ctx, look)) || withLimits(said, ctx) || await partsOfPrice(said, ctx, look);
  if (apart) return apart;
  if (!(HAS_CUE.test(said) || DAYS_OF_BILLS.test(said)) || IS_ONE.test(said) || readTheirBill(said)) return null;
  const text = splitBehind(said, ctx.today);
  const { today } = ctx;
  const { day, pieces } = sharedDay(text, today);
  if (pieces.length < 2) return null;

  const reader = new Reader(ctx, look);
  for (let i = 0; i < pieces.length; i++) {
    const [piece, next, before] = [pieces[i], pieces[i + 1], reader.last];
    if (reader.isTooLong || piece.text.length > MOST_WORDS) return null;
    if (!before && isUndo(piece.text)) { reader.add({ kind: 'undo', text: piece.text }, piece); continue; }
    if (before && !next && (ASKS.test(piece.text) || looksLikeQuestion(piece.text))) { reader.add({ kind: 'ask', text: asQuestion(piece.text) }, piece); continue; }
    const all = before && saidOfAll(joined(pieces.slice(i)));
    if (all && all.words.length <= MOST_WORDS && (reader.clauses.length > 1 || !all.isBoth) && await reader.addToLast(all.isBoth ? 2 : reader.clauses.length, all.words)) break;
    if (text !== said && all) return null;
    // "Sam and Lerato owe me 200 and 300"
    if (before?.kind === 'each' && IS_SUM.test(piece.text)) {
      const sums = [before.sum, ...pieces.slice(i, i + before.names.length - 1).map(p => p.text)];
      if (sums.length < before.names.length || !sums.slice(1).every(sum => IS_SUM.test(sum))) return null;
      reader.clauses.pop();
      for (const [n, who] of before.names.entries()) reader.add({ ...await readPart(before.say(who, sums[n]), ctx, look), isOurs: true }, n ? pieces[i + n - 1] : before);
      i += sums.length - 2;
      continue;
    }
    if (before?.kind === 'plain') {
      if (CLAIM_IT.test(piece.text)) { reader.add({ kind: 'claim', text: piece.text }, piece); continue; }
      // "Dinner 640, Sam paid": that is about the dinner.
      if (piece.by <= COMMA && PAID_IT.test(piece.text) && await look.isOpen(piece.text.match(PAID_IT)[1])) { reader.clauses.push({ ...reader.clauses.pop(), kind: 'said', text: `${before.text}${piece.joint}${piece.text}` }); continue; }
      if (SPLIT_IT.test(piece.text)) {
        const count = reader.splitCount(piece);
        if (count > 1 && await reader.addToLast(count, piece.text)) continue;
        const [one, other] = [reader.clauses.at(-2), before].map(c => c?.kind === 'plain' && parseQuickAdd(c.text, ctx)[0].merchant);
        if (one && before.by === piece.by) {
          const say = [`, both ${piece.text}`, ` ${piece.text}`].map(end => `${joined(pieces.slice(0, i))}${end}${pieces.slice(i + 1).map(p => p.joint + p.text).join('')}`);
          return [{ kind: 'which', text: piece.text, names: [one, other], say: day ? say.map(words => `${day}: ${words}`) : say }];
        }
      }
    }
    // "Need milk 30, bread 20" is one list. After "coffee 45, need milk 30, petrol 600" the petrol was bought.
    if (before?.plan?.kind === 'wish' && piece.by <= (reader.clauses.length > 1 ? AND : COMMA)) {
      const text = `${before.text}${piece.joint}${piece.text}`;
      const plan = !WAS_BOUGHT.test(piece.text) && readPlan(text, ctx);
      if (plan?.list) { Object.assign(before, { text, plan }); continue; }
    }
    if (before && (isBehind(piece.text, ctx) || (before.about?.isOwed && ABOUT_A_DEBT.test(piece.text)))) { await reader.join(piece); continue; }
    // "Dinner 640 split with Sam 200 and Lerato 150": what each of them pays.
    if (before && piece.by <= COMMA && isInSums(before.text) && await isSomebody(piece.text.match(NAME_AND_SUM)?.[1], ctx, look)) { await reader.join(piece); continue; }

    const read = await readPart((before && await goesOn(piece.text, before, ctx, look)) || piece.text, ctx, look);
    // "Paid Sam and Lerato 200 each", "delete coffee and lunch 85": the name goes with what comes next.
    const name = next && (next.text.match(NAME_AND_SUM)?.[1] || (IS_NAME.test(next.text) && next.text));
    const isListed = next && next.by <= COMMA && ((read.isAll && await isSomebody(name, ctx, look))
      || (/^(?:delete|remove)\s/i.test(piece.text) && (next.by === AND ? !(await look.isBill(piece.text.replace(/^\S+\s+/, '')) && await look.isBill(next.text)) : await look.isLogged(next.text))));
    if (before?.isTheirs && read.kind === 'plain' && piece.by <= COMMA) await reader.join(piece);
    else if ((read.kind || read.parts) && !isListed) reader.add(read, piece);
    else if (before && (!next || piece.by <= next.by)) await reader.join(piece);
    else if (next) pieces[i + 1] = { ...piece, text: `${piece.text}${next.joint}${next.text}` };
    else return null;
  }

  const { clauses } = reader;
  if (reader.isTooLong || clauses.some(c => !c.kind)) return null;
  // "Must pay the plumber 850 and the gardener 300 on friday": both on friday.
  const plans = clauses.filter(c => PLANS.test(c.text));
  const due = plans.length > 1 && !plans.some(c => c.by === LINE) && findDate(plans.at(-1).text, today, { future: true }).found; // on lines of their own each has its own
  const dated = [...(due ? plans.map(c => [c, due]) : []), ...(day ? clauses.filter(c => ['said', 'plain', 'shares', 'each'].includes(c.kind)).map(c => [c, day]) : [])];
  for (const [clause, when] of dated) {
    if (extractDate(clause.text, today, { future: true }).date) continue;
    for (const key of ['text', 'expense', 'sum']) if (clause[key]) clause[key] += ` ${when}`;
  }
  const isOurs = clauses.some(c => c.isOurs || (c.kind === 'shares' && c.shares.length > 1));
  return isOurs || (clauses.length > 1 && clauses.some(c => c.kind !== 'plain')) ? clauses : null;
}
