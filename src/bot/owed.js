// What somebody still owes, in the words that the rest of the bot reads. A loan, a credit card and what is open at a shop are accounts
// of theirs: "I owe Truworths 2400", what they buy there on account adds to it, and "paid Truworths 350" makes it less.

import { findMerchant, normalizeMerchant, sellsOnAccount } from '../config/merchants.js';
import { parseNumber } from '../utils/money.js';

const IS_ACCOUNT = /\b(?:loan|bond|mortgage|(?:car|vehicle)\s+finance|credit\s?card|overdraft)$/i;
const BANK = '(?:fnb|absa|capitec|nedbank|standard\\s+bank|tyme\\s?bank|investec|discovery|african\\s+bank|bank\\s+zero)(?:\\s+bank)?';
const OF_A_BANK = new RegExp(`^(${BANK})\\s+card$`, 'i');
const LENDS = new RegExp(`^(?:${BANK}|wonga|finchoice|direct\\s+axis)$`, 'i');
const AT_A_STORE = /^(.{2,30}?)(?:\s+(?:store|clothing|shop))?\s+(?:account|card)$/i;
const NO_CREDIT = /\b(?:gift|loyalty|rewards?|savings?|shopper|club|points)$/i;
// The card of a supermarket or a pharmacy gathers points, and the money still leaves the bank. Woolworths has a card to buy on.
const givesPoints = shop => ['groceries', 'pharmacy'].includes(findMerchant(shop, { isName: true })?.category) && !/^wool(?:worths|ies)/i.test(shop);
const ANY_STORE = /^(?:clothing|clothes|store|shop|furniture|retail)\s+(?:account|card)$/i;

/** "Truworths store card" → "truworths", "clothing account" as it is. Null when they do not buy on account there: "Telkom account". */
export function storeOf(name) {
  const said = name.trim().replace(/^(?:my|our|the)\s+/i, '');
  if (ANY_STORE.test(said)) return said;
  const [, shop] = said.match(AT_A_STORE) || [];
  return shop && sellsOnAccount(shop) && !NO_CREDIT.test(shop) && !(/(?<!\bstore )card$/i.test(said) && givesPoints(shop)) ? shop : null;
}

// "I owe Zara 200" is about a person, and "I owe 200 on my Zara account" about the shop.
const ALSO_A_PERSON = /^(?:zara|pandora|mica|markham|dunn)$/i;
/** "Truworths", "my Edgars store card": what the account is called, when that is a shop where they can owe something. */
export function accountAt(name) {
  const said = name.trim().replace(/^(?:my|our|the)\s+/i, '');
  const store = storeOf(said);
  if (ANY_STORE.test(store || '')) return store;
  const shop = findMerchant(store || said, { isName: true });
  return store || (sellsOnAccount(said) && shop.alias === normalizeMerchant(said) && !ALSO_A_PERSON.test(said)) ? `${shop.name} account` : null;
}

const ACCOUNT_WORD = /\s(?:(?:store|shop|clothing|clothes|furniture|retail)\s+)?(?:account|acc|card)(?=[\s,.;!]|$)/i;
const LEADS_THERE = /(?:\s+(?:on|onto|with|using|by|off|from|to|at))?(?:\s+(?:my|our|the))?\s*$/i;
/**
 * "Shoes 450 on my Truworths account": the shop, and the words around it.
 * @returns {{ shop: string|null, before: string, after: string }|null} null when it names no shop where they buy on account; `shop` null: "my clothing account"
 */
export function onStoreAccount(text) {
  const kind = text.match(ACCOUNT_WORD);
  if (!kind) return null;
  const words = text.slice(0, kind.index).split(/(?<=\s)(?=\S)/);
  const without = n => ({ before: words.slice(0, words.length - n).join('').trimEnd().replace(LEADS_THERE, ''), after: text.slice(kind.index + kind[0].length) });
  for (let n = 1; n <= 4 && n < words.length; n++) { // "Mr Price", "Cape Union Mart"
    const shop = words.slice(-n).join('').trim();
    if (/\d/.test(shop) || storeOf(`${shop} account`) !== shop) continue;
    return /card$/i.test(kind[0]) && givesPoints(shop) ? null : { shop, ...without(n) };
  }
  return ANY_STORE.test(kind[0].trim()) ? { shop: null, ...without(0) } : null;
}

/** One of their debts: "Truworths", "2400" */
export function owed(who, sum) {
  const name = who.trim().replace(/^(?:my|our|the)\s+/i, '');
  if (IS_ACCOUNT.test(name)) return `balance ${name} ${sum}`;
  if (OF_A_BANK.test(name)) return `balance ${name.replace(OF_A_BANK, '$1 credit card')} ${sum}`;
  const store = storeOf(name);
  return `i owe ${ALSO_A_PERSON.test(store || '') ? name : store || who} ${sum}`;
}

const MUCH = 10_000; // less than that may be what they pay each month
/** One of their loans: "car", "180000" */
export const loan = (who, sum, amount) => (amount >= MUCH ? owed(IS_ACCOUNT.test(who.trim()) ? who : `${who.trim()} loan`, sum) : null);

const SUM = '(?:(?:r|zar)\\s?)?\\d[\\d.,]*k?(?:\\s\\d{3}(?!\\d))*(?:\\s(?:rands?|bucks))?';
const ON_ACCOUNT = new RegExp(`(?<=^|[,;\\n]\\s*|\\b(?:and|but)\\s+)(?:i|we)\\s+(?:still\\s+)?owe\\s+(${SUM})\\s+(?:on|for|at|in)\\s+(?:my|our|the|an?)\\s+([^\\d,;\\n]{2,30}?\\s)?(account|card)(?:\\s+(?:at|with|from)\\s+([^\\d,;\\n]{2,25}?))?(?=\\s*(?:[.!,;\\n]|$)|\\s+(?:and|but)\\s)`, 'gi');
const PAID_ON = new RegExp(`(?<=^|[,;\\n]\\s*|\\b(?:and|but)\\s+)((?:(?:i|we)\\s+)?(?:(?:have|just|also)\\s+)*paid\\s+)(?:off\\s+)?(${SUM})\\s+(?:off\\s+)?(?:on|to|into|towards|off)\\s+(?:my|our|the)\\s+([^\\d,;\\n]{2,30}?\\s(?:account|card))(?=\\s*(?:[.!,;\\n]|$)|\\s+(?:and|but|today|yesterday|with|by|cash|eft)\\s)`, 'gi');
const OWED = '(?:owing|outstanding|owed|in\\s+(?:the\\s+)?(?:debt|red)|in\\s+arrears|(?:still|left)\\s+to\\s+pay)';
const HOW_MUCH = '(?:(?:is|has|at|of|about|around|still|now|only|a|balance)\\s+)*';
const OWING = [
  [`([^\\d,;\\n]{2,30}?\\s(?:account|card|loan|bond))\\s+${HOW_MUCH}${OWED}\\s+${HOW_MUCH}(${SUM})`, (name, sum) => [name, sum]],
  [`([^\\d,;\\n]{2,30}?\\s(?:account|card|loan|bond))\\s+${HOW_MUCH}(${SUM})\\s+(?:still\\s+)?${OWED}`, (name, sum) => [name, sum]],
  [`(${SUM})\\s+(?:still\\s+)?${OWED}\\s+(?:on|at|to|for)\\s+([^\\d,;\\n]{2,30}?)`, (sum, name) => [name, sum]],
].map(([words, read]) => [new RegExp(`(?<=^|[,;\\n]\\s*|\\b(?:and|but)\\s+)(?:(?:i|we)\\s+(?:still\\s+)?(?:have\\s+|'ve\\s+)?(?:got\\s+)?an?\\s+)?(?:(?:my|our|the)\\s+)?${words}(?=\\s*(?:[.!,;\\n]|$)|\\s+(?:and|but)\\s)`, 'gi'), read]);
/** "Credit card owing 6200", "Woolies store card R3 200 outstanding" */
const owing = text => OWING.reduce((said, [pattern, read]) => said.replace(pattern, (found, ...m) => {
  const [name, sum] = read(...m);
  return IS_ACCOUNT.test(name) || OF_A_BANK.test(name) || accountAt(name) ? owed(name, sum) : found;
}), text);

/** "I owe 1800 on my Truworths account", "I owe 2400 on my account at Edgars", "paid 350 on my Truworths account" */
export const onAccount = text => owing(text).replace(ON_ACCOUNT, (found, sum, name = '', kind, shop) => {
  const said = shop ? `${shop} ${kind}` : `${name}${kind}`;
  return storeOf(said) || OF_A_BANK.test(said) ? owed(said, sum) : found;
}).replace(PAID_ON, (found, paid, sum, name) => (storeOf(name) ? `${paid}${name} ${sum}` : found));

// ── Paid off each month ──────────────────────────────────────────────────────

/**
 * What they owe there, and what they pay off each month. Then it is kept like a loan, which gets smaller with every payment.
 * @returns {string[]|null} the lines for it. Null for a person
 */
export function payingOff(who, owes, pays, when = ' monthly') {
  const [sum, paid] = [owes, pays].map(said => said.replace(/[.,]+$/, ''));
  const said = who.trim().replace(/^(?:my|our|the)\s+/i, '');
  if (/\bcredit\s?card$/i.test(said)) return [`balance ${said} ${sum}`]; // has a day of its own on which it must be paid
  const store = storeOf(said) || (sellsOnAccount(said) && said);
  const shop = store && (findMerchant(store, { isName: true })?.name || store.replace(/\s+(?:account|card)$/i, '')); // "Woolies" is Woolworths, for its bill as well
  const name = IS_ACCOUNT.test(said) ? said : store ? `${shop} account` : LENDS.test(said) ? `${said} loan` : null;
  return name && [IS_ACCOUNT.test(said) || !store ? `balance ${name} ${sum}` : `i owe ${sum} on ${name}`, `bill ${name} ${paid}${when}`];
}

const LOAN = '((?:[^\\d,;.\\n]{1,25}?\\s)?(?:loan|bond|mortgage|(?:car|vehicle)\\s+finance|credit\\s?card))';
const NAME = '([^\\d,;.\\n]{2,30}?)';
const ABOUT = '(?:(?:about|around|roughly|now|still|only|at)\\s+)*';
const REASON = '(?:\\s+(for\\s+[^\\d,;.\\n]{2,30}?))?';
const IT = '(?:it|this|that|them|him|her)';
const PAYS = `(?:(?:i|we)(?:['’]?(?:m|re|ll))?\\s+)?(?:(?:am|are|will|must|have|need|to)\\s+)*(?:(?:re)?pay(?:ing)?|(?:re)?payments?(?:\\s+(?:of|are|is))?|instal+ments?(?:\\s+(?:of|are|is))?)\\s+(?:(?:off|back|${IT})\\s+)*${ABOUT}(${SUM})\\s+((?:a|per|each|every)\\s+(?:month|week)|monthly|weekly|p\\.?m\\.?)(?:\\s+(?:on|for|off|towards)\\s+${IT})?(\\s+on\\s+the\\s+\\d{1,2}(?:st|nd|rd|th))?`;
const everyTime = (rhythm, day = '') => ` ${/week/i.test(rhythm) ? 'weekly' : 'monthly'}${day}`;
const PAY_IT_OFF = `(?:\\s*[,.;\\n]\\s*|\\s+)(?:(?:and|but)\\s+)?${PAYS}`;
const PAY_THAT = new RegExp(`^(?:and\\s+)?${PAYS}[.!]*$`, 'i');
/** "I pay 4200 a month on it", "I pay him 350 a month on the 1st" @returns {{ paid: string, when: string }|null} when: " monthly on the 1st" */
export function eachTime(text) {
  const [, paid, rhythm, day] = text.match(PAY_THAT) || [];
  return paid ? { paid, when: everyTime(rhythm, day) } : null;
}

const OWED_AND_PAID = [
  [`(?:i|we)\\s+(?:still\\s+)?(?:have|have\\s+got|got)\\s+(?:an?|the|my)\\s+${LOAN}\\s+(?:of|for)\\s+${ABOUT}(${SUM})(?:\\s+left)?(?:\\s+(?:at|with|from)\\s+([^\\d,;.\\n]{2,25}?))?`, (name, sum, bank) => [bank && !/\s/.test(name) ? `${bank} ${name}` : name, sum]],
  [`(?:(?:my|our|the)\\s+)?(?:${LOAN}|([^\\d,;.\\n]{2,25}?\\s(?:account|card)))\\s+(?:(?:is|=|stands|balance|owing|outstanding)\\s+)*${ABOUT}(${SUM})`, (loan, account, sum) => [loan || account, sum]],
  [`(?:i|we)\\s+(?:still\\s+)?owe\\s+${ABOUT}(${SUM})\\s+(on|for|at|to)\\s+${NAME}${REASON}`, (sum, link, name, reason) => [name, sum, /^(?:at|to)$/i.test(link), reason]],
  [`(?:i|we)\\s+(?:still\\s+)?owe\\s+${NAME}\\s+${ABOUT}(${SUM})${REASON}`, (name, sum, reason) => [name, sum, true, reason]],
].map(([words, read]) => [new RegExp(`(?<=^|[,;.\\n]\\s*|\\b(?:and|but)\\s+)${words}${PAY_IT_OFF}(?=\\s*(?:$|[.!,;\\n]|(?:and|but)\\s))`, 'i'), read]);

const toNumber = sum => parseNumber(sum.replace(/k$/i, '000').replace(/[^\d.,\s]/g, '').trim());
/** "I owe 5400 on the fridge and pay 450 a month": twelve more times. */
function inParts(what, sum, paid, when) {
  const times = toNumber(sum) / toNumber(paid);
  return Number.isInteger(times) && times > 1 && times <= 120 ? [`bill ${what.trim().replace(/^(?:my|our|the)\s+/i, '')} ${paid}${when} for ${times} ${/weekly/.test(when) ? 'weeks' : 'months'}`] : null;
}

/**
 * "My bond is 950000 and I pay 9800 a month", also among other things.
 * @param {(name: string) => boolean} canBeName - whether that can be a person: names.js
 * @returns {{ rest: string, lines: string[] }} lines: what that says. rest: the text without it
 */
export function owedAndPaid(text, canBeName) {
  let rest = text;
  const lines = [];
  for (const [pattern, read] of OWED_AND_PAID) {
    const [found, ...said] = rest.match(pattern) || [];
    if (!found) continue;
    const [day, rhythm, paid] = [said.pop(), said.pop(), said.pop()];
    const when = everyTime(rhythm, day);
    const [who, sum, isTheirs, reason] = read(...said);
    const both = payingOff(who, sum, paid, when) || (isTheirs
      ? canBeName(who) && [`i owe ${who} ${[sum, reason].filter(Boolean).join(' ')}`, `bill ${who} ${paid}${when}`]
      : inParts(who, sum, paid, when));
    if (!both) continue;
    lines.push(...both);
    rest = rest.replace(found, '').replace(/([,;.])\s*(?:(?:and|but)\s+)?(?=[,;.])/gi, '').replace(/^[\s,;.]*(?:(?:and|but)\s+)?|[\s,;.]*(?:\b(?:and|but))?[\s,;.!]*$/gi, '');
  }
  return { rest, lines };
}
