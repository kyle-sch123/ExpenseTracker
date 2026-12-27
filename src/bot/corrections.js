// Reads changes to an earlier entry: "it was 50", "category fuel", "paid cash",
// "undo". Pure functions, like quickAdd.js.
//
// Someone who replies to a specific message clearly means that entry, so short
// answers such as "50" or "fuel" are accepted then. Without a reply the wording
// has to be unmistakable, otherwise "coffee 45" could overwrite the last entry:
// a field name needs a cue ("total was 800", "shop: Spar"), because "total 800",
// "shop 450" and "note book 45" are new expenses.

import { SPAN_OF_TIME, addDays, addMonths, daysInMonth, extractDate, extractPeriod, findDate, makeYmd, monthNumber, readDeadline, toYmd } from '../utils/dates.js';
import { accountKey, findMerchant, normalizeMerchant, shopOfAccount } from '../config/merchants.js';
import { categoryLabel, matchCategory } from '../config/categories.js';
import { takeNumbers } from './longNumbers.js';
import { PERSON, canBeName } from './names.js';
import { storeOf } from './owed.js';
import { isForWork, nameOfPlace, readPlace } from './places.js';
import { areClear, extractAmount, extractPayment, partsIn, paymentMethod, readRhythm, takePrivate, takePromises, takeSource } from './quickAdd.js';

const LAST_ONE = '(?:(?:the |my )?last(?: one| expense| entry| thing)?)';
const UNDOING = `(?:undo(?: (?:that|it|this|${LAST_ONE}))?|reverse (?:that|it|this|${LAST_ONE})|take (?:that|it|this) back)`;
const JUST_UNDO = new RegExp(`^(?:please )?${UNDOING}(?: please| pls| asb)?$`, 'i');
const UNDO = new RegExp(`^(?:please )?(?:${UNDOING}|(?:delete|remove|scrap|scratch|cancel|erase|ignore|forget|disregard) (?:that|this|it|${LAST_ONE})(?: one| expense| entry)?|take (?:that|it|this) (?:off|out|away)|delete|remove|verwyder|kanselleer dit)(?: please| pls| asb)?$`, 'i');
// "That was a mistake", "logged it twice": something has to go, and it is nearly always the last one.
const MISTAKE = /^(?:(?:(?:it|that|this)(?:'s|\s+(?:is|was))\s+)?(?:(?:a|my|by|an)\s+)?(?:mistake|accident|error|double|duplicate|wrong\s+one)|(?:i\s+)?(?:logged|sent|added|entered|saved|typed|did)\s+(?:(?:it|that|this)\s+)?(?:twice|double|by\s+(?:mistake|accident))|(?:(?:i|we)\s+)?(?:did\s*n[o'’]?t|did\s+not)\s+(?:(?:actually|end\s+up)\s+)*(?:buy|get|take|order|buying|getting|taking|ordering)\s+(?:it|that|this|them)(?:\s+(?:after\s+all|in\s+the\s+end|actually))?)$/i;

// What people say with a correction: "ag sorry it was 54", "nee dit was 50", "wrong, it was tea".
const SORRY = "nope|nee|ja|sorry|oops|ag|eish|askies|jammer|wait|oh|actually|hold\\s+on|hang\\s+on|(?:(?:it|that)(?:'s|\\s+is|\\s+was)\\s+)?wrong(?=\\s*[,.]|\\s+(?:it|that)\\s+(?:is|was|should)\\b)";
// These leave no doubt that it takes the place of something: "I mean 210", "typo: coffee 50", "210 instead".
const I_MEAN = '(?:i\\s+)?meant|i\\s+mean|i\\s+(?:wanted|was\\s+trying)\\s+to\\s+(?:say|type)|correction(?!\\s+(?:fluid|tape|pen))|typo|rather|my\\s+(?:bad|mistake|fault)(?!\\s+debts?\\b)';
const inFront = no => new RegExp(`^(?:(?:${no}|${SORRY}|${I_MEAN})(?![\\p{L}'])[\\s,!.:]*)+(?=\\S)`, 'iu');
const SOFTENERS = inFront('no(?!\\s+name\\b)');
// "No claim", "no refund" say something themselves.
const PLAIN_SOFTENERS = inFront('no(?=\\s*[,.!]|\\s+(?:it|that|the|i|sorry|wait|not|make|should)\\b)');
const BEHIND = new RegExp(`[\\s,.]+(?:(?:sorry|oops|actually|instead|${I_MEAN})(?![\\p{L}'])[\\s,!.]*)+$`, 'iu');
const STARRED = /^\*\s*([^*]+)$|^([^*]+?)\s*\*$/; // "*210", for what was typed wrong
const CORRECTS = /\b(?:no|nope|nee|sorry|oops|ag|askies|jammer|actually|wait|wrong|instead)\b/i;
const IS_CHANGE = /^(?:no|fix|change|edit|update)\b/i;
const IS_SURE = new RegExp(`(?:^|[\\s,.])(?:${I_MEAN}|instead)(?![\\p{L}'])`, 'iu');
// "Actually 55", "change it to 60", "fix 60". Not "edit petrol", which is about an expense with that name.
const LEAD = /^(?:(?:no|nope|sorry|oops|ag|actually)\b[\s,:]*(?:that|it|last)?\s*(?:to|was|is|should be)?|(?:fix|change|edit|update)\b[\s,:]*(?:(?:that|it|last)\s+)?(?:(?:to|should be)\b|(?=(?:r\s?|[$€£])?\d)))\s*/i;

// "It was 50", "the bill should have been 210".
const IT_WAS = /^(?:it|that|this|the\s+(?:amount|total|price|cost|date|bill|damage|slip))\s*(?:'s|\s(?:(?:was|is)\s+(?:supposed|meant)\s+to\s+(?:be|say)|was|is|should\s+(?:be|say|have\s+been)|(?:must|has\s+to)\s+be|cost|came\s+to))\s+(?:(?:actually|really|only|rather|just)\s+)*(.+)$/i;
const MAKE_IT = /^(?:was|(?:should|must|has\s+to)\s+(?:be|say|have\s+been)|(?:was\s+)?(?:supposed|meant)\s+to\s+(?:be|say)|ma(?:ke|ak)\s+(?:it|that|dit)|dit\s+was|(?:update|change|correct|fix)\s+(?:(?:it|that)\s+)?to)\s+(?:(?:actually|only|rather|just)\s+)*(.+)$/i;
// "The bill was 210" can be how a new expense begins.
const IS_BILL = /^the\s+(?:bill|damage|slip)\b/i;

/**
 * What they say without "sorry" and the like around it.
 * @returns {{ plain: string, corrects: 'sure'|'maybe'|null, isSorry: boolean }} corrects: whether these words say that it corrects
 *   something. isSorry: they do more than ask for attention, as in "wait, lunch 80"
 */
export function withoutSorry(text, softeners = SOFTENERS) {
  const star = text.match(STARRED);
  const starred = (star?.[1] || star?.[2] || text).trim();
  const front = starred.replace(softeners, '');
  const plain = front.replace(BEHIND, '') || front;
  const around = `${starred.slice(0, starred.length - front.length)} ${front.slice(plain.length)}`;
  const corrects = star || IS_SURE.test(around) ? 'sure' : CORRECTS.test(around) || IS_CHANGE.test(starred) ? 'maybe' : null;
  return { plain, corrects, isSorry: Boolean(corrects) && CORRECTS.test(around.replace(/\b(?:wait|ag)\b/gi, '')) };
}
/** "They were 800", of the takkies. */
const aboutOne = text => text.replace(/^(?:they|those|these)\s+(?:were|was|are)\b/i, 'it was').replace(/^they['’]?re\b/i, "it's");

const NUMBER = '(?:(?:r|[$€£])\\s?)?(?:\\d{1,3}(?:\\s\\d{3})+(?:[.,]\\d{1,2})?|\\d[\\d.,]*)k?';
// "was 50 not 45": the first number is right. "45 should be 54", "not 45, 54": the second is.
const FIRST_IS_RIGHT = new RegExp(`^(?:it\\s+|that\\s+)?(?:was\\s+)?(${NUMBER})\\s*,?\\s+not\\s+(${NUMBER})$`, 'i');
const SECOND_IS_RIGHT = new RegExp(`^(?:(${NUMBER})\\s+(?:should\\s+be|should\\s+have\\s+been|must\\s+be)|not\\s+(${NUMBER})\\s*,?(?:\\s+but)?|change\\s+(${NUMBER})\\s+to)\\s+(${NUMBER})$`, 'i');
const IN_ALL = '(?:in\\s+total|total|altogether|all\\s+together|all\\s+in|in\\s+all|(?:with|incl(?:uding|\\.)?)\\s+(?:the\\s+|a\\s+)?tip)';
const PRICE = new RegExp(`^(?:(?:price|cost)\\s*:?\\s*(${NUMBER})|(?:(?:so|that'?s)\\s+)?(?:(${NUMBER})\\s+${IN_ALL}|(?:in\\s+total|altogether|all\\s+together)\\s*[:,]?\\s*(${NUMBER})))$`, 'i');
// "Got it for 800", "only paid 800", "they charged me 800", "800 in the end".
const ONLY = '(?:(?:only|actually|just|then|even)\\s+)*';
const PAID_FOR_IT = new RegExp(`^(?:${[
  `(?:(?:i|we)\\s+)?${ONLY}(?:got|bought|had)\\s+(?:it|them|this|that|those)\\s+for\\s+${ONLY}(${NUMBER})`,
  `(?:(?:i|we)\\s+)?${ONLY}paid\\s+${ONLY}(${NUMBER})\\s+for\\s+(?:it|them|this|that)`,
  `(?:(?:i|we)\\s+)?(?:(?:only|actually|just)\\s+paid|paid\\s+(?:only|just)|ended\\s+up\\s+paying)\\s+(${NUMBER})`,
  `(?:(?:it|that|they|the\\s+\\p{L}+)\\s+)?${ONLY}(?:cost|charged)\\s+(?:me|us)\\s+${ONLY}(${NUMBER})`,
  `(?:i|we)\\s+(?:was|were|got)\\s+${ONLY}charged\\s+(${NUMBER})`,
  `(?:it\\s+)?(?:ended\\s+up\\s+(?:being|at)|came\\s+to)\\s+(${NUMBER})`,
  `(?:in\\s+the\\s+end|after\\s+(?:the\\s+)?discount)\\s+(?:(?:it|that|i|we)\\s+)?(?:(?:was|cost|paid|came\\s+to)\\s+)?(${NUMBER})`,
  `(?:(?:it|that|i|we)\\s+)?(?:(?:was|cost|paid|came\\s+to)\\s+)?(${NUMBER})\\s+(?:in\\s+the\\s+end|(?:after|with)\\s+(?:the\\s+)?discount)`,
].join('|')})$`, 'iu');
const NAMES = /\s*(?:,|&|\+|\band\b|\ben\b)\s*/i;

// "200 of that was gifts", "move 200 to gifts": part of the last amount belongs elsewhere.
const PART_OF_IT = new RegExp(`^(?:and\\s+)?(${NUMBER})\\s+(?:rand\\s+)?of\\s+(?:that|this|it|which)\\s+(.+)$`, 'i');
const MOVE_PART = new RegExp(`^(?:moved?|put|file)\\s+(${NUMBER})(?:\\s+of\\s+(?:that|this|it))?\\s+(?:to|in|into|under|as)\\s+(.+)$`, 'i');
// "move the wine to gifts", "the doll was a gift": a line on the slip.
const MOVE_LINE = /^(?:move|put|file)\s+(?!(?:it|that|this)\b)(?:the\s+|my\s+)?(\D{2,60}?)\s+(?:to|in|into|under|as)\s+(\D+)$/i;
const LINE_WAS = /^(?:the|those|my)\s+(?!(?:category|shop|store|merchant|place|name|amount|total|price|payment|date|day|note|tip|budget|balance)\b)(\D{2,60}?)\s+(?:was|is|were|are)\s+(\D+)$/i;
// "Divide it: groceries 200, pets 150", "split into 200 groceries and 150 gifts", "it was groceries 200, pets 150": all of its parts.
const SLIP = '(?:it|this|that|the\\s+(?:slip|bill|receipt|expense|amount|total|costs?))';
const LIKE_THIS = '(?:into|in|as|between|over|like\\s+(?:this|so)|by\\s+category)';
const DIVIDE_INTO = new RegExp(`^(?:(?:i|we|please|can\\s+you|now)\\s+)*(?:(?:divide|break)(?:\\s+${SLIP})?(?:\\s+(?:up|down))?(?:\\s+${LIKE_THIS})?|(?:split|share)(?:\\s+${SLIP}(?:\\s+up)?(?:\\s+${LIKE_THIS})?|\\s+(?:up\\s+)?(?:into|as)|(?=\\s*[:,])))(?:\\s*[:,]\\s*|\\s+)(?=\\S)`, 'i');
const IT_WAS_PARTS = /^(?:it|that|this)\s+(?:was|is|had)\s*[:,]?\s*(?=\S)/i;

// Who pays something back: "Acme", "my medical aid", "the client".
const WHO = "(?:my\\s+|the\\s+)?(\\p{L}[\\p{L}\\p{M}\\d&'. -]{0,38}?)";
const SOMEONE = /^(?:he|she|they|someone|somebody|it)$/i;
const NO_CLAIM = /^(?:(?:no|not a|remove(?: the)?|delete(?: the)?|drop(?: the)?|cancel(?: the)?|don'?t|do not|undo(?: the)?)\s+claim(?:\s+(?:it|this|that))?|not\s+(?:claimable|billable|reimbursable)|nobody pays (?:it|this|that) back)$/i;
// [pattern, where the name is, where the amount can be]
const CLAIMS = [
  [new RegExp(`^(?:please\\s+)?(?:re)?claim(?:\\s+(?:this|that|it))?(?:\\s+(${NUMBER})(?:\\s+of\\s+(?:this|that|it))?)?(?:\\s+back)?(?:\\s+(?:from|with|at)\\s+${WHO})?(?:\\s+(${NUMBER}))?$`, 'iu'), 2, [1, 3]],
  [new RegExp(`^(?:bill|charge|invoice|expense)(?:\\s+(?:this|that|it))?\\s+to\\s+${WHO}$`, 'iu'), 1, []],
  [/^(?:expense (?:this|that|it)|(?:it's |this is |that's |that was )?(?:claimable|reimbursable|billable))$/i, 1, []],
  [new RegExp(`^${WHO}\\s+(?:(?:pays?|will\\s+pay|is\\s+paying|refunds?|will\\s+refund|reimburses?|will\\s+reimburse|covers?|will\\s+cover)\\s+(?:me\\s+)?(?:(${NUMBER})\\s+(?:of\\s+)?)?(?:for\\s+)?(?:this|that|it)(?:\\s+back)?|(?:pays?|will\\s+pay|is\\s+paying)\\s+(?:me\\s+)?(?:(${NUMBER})\\s+)?back(?:\\s+(${NUMBER}))?)$`, 'iu'), 1, [2, 3, 4]],
];

/** "claim this from Acme", "Acme pays 800 of it back" → { person, amount? }. The person is null when nobody is named. */
function readClaim(text) {
  if (NO_CLAIM.test(text)) return { drop: true };
  for (const [pattern, who, amounts] of CLAIMS) {
    const m = text.match(pattern);
    if (!m) continue;
    const person = m[who]?.trim() || null;
    // "Uber 240 acme will pay me back" is a new expense with its own amount, and not somebody's name.
    if (person && extractAmount(person)) return null;
    if (/^(?:i|we|you|who|nobody)\b|^(?:did|does|do|has|have|is|are|was|were|will|would|should|can|could|must|may|when)\s|\b(?:not|never|won't|doesn't|didn't|don't)\b/i.test(person || '')) return null;
    const said = amounts.map(i => m[i]).find(Boolean);
    const { amount, currency } = extractAmount(said || '') || {};
    return { person: SOMEONE.test(person || '') ? null : person, ...(amount && { amount }), ...(currency && { currency }) };
  }
  return null;
}

/**
 * What a whole slip was, in parts: "divide it: groceries 200, pets 150", "it was half work, half private". People in the place of categories pay a part of it each.
 * @param {string} input
 * @returns {null | { action: 'divide', list: Object[] } | { action: 'split', people: string[], shares: Object[] } | { action: 'unknown-category', name: string }}
 *   list: from partsIn(). Without any amount they have to be asked for.
 */
export function readDivision(input, { custom = [], today }) {
  if (/^(?:split|shared?)\s*:?\s*\n/i.test(input.trim())) return null; // above a list: what is shared with somebody
  const text = withoutSorry(tidy(input.trim().replace(/\s*\n\s*/g, ', ')), PLAIN_SOFTENERS).plain;
  const isAsked = DIVIDE_INTO.test(text);
  const [head] = text.match(DIVIDE_INTO) || text.match(IT_WAS_PARTS) || (/^(?:half|\d{1,3}\s?%)\s/i.test(text) ? [''] : []);
  if (head === undefined || /\b(?:with|between)\s+\p{L}/iu.test(text.slice(head.length))) return null;
  const list = partsIn(text.slice(head.length), { custom, isLoose: isAsked });
  const strange = list.filter(p => p.isStrange);
  const amounts = list.filter(p => p.amount || p.share);
  if (!strange.length) return areClear(list) ? (isAsked || (head ? list.length > 1 : list.length > 1 && !list.some(p => p.amount)) ? { action: 'divide', list } : null) : isAsked && !amounts.length ? { action: 'divide', list } : null;
  if (!isAsked || !amounts.length) return null;
  if (strange.length < list.length) return { action: 'unknown-category', name: strange[0].name };
  if (!list.every(p => p.amount && canBeName(p.name))) return null;
  const { people, shares } = readPeople(list.map(p => `${p.name} ${p.amount}`).join(' and '), today);
  return shares?.length === list.length ? { action: 'split', people, shares } : null;
}

// "Monthly", "make it a monthly bill", "every 3 months", and "make it a bill", which does not say how often.
const IT_IS = "(?:(?:it|this|that)(?:'s|\\s+is)|(?:make|set|mark)\\s+(?:it|this|that)(?:\\s+as)?)\\s+(?:an?\\s+)?";
// "That's what I pay every month", "I pay it monthly", "it comes off every month on the 1st"
const I_PAY_IT = "(?:(?:(?:it|this|that)(?:'s|\\s+is)\\s+)?what\\s+(?:i|we)\\s+(?:always\\s+)?pay|(?:i|we)\\s+(?:always\\s+)?pay\\s+(?:for\\s+)?(?:it|this|that)|(?:it|this|that)\\s+(?:comes?|goes|repeats)(?:\\s+(?:back|off|out))?)\\s+";
const REPEATS = new RegExp(`^(?:(?:${IT_IS}|${I_PAY_IT}|an?\\s+)?((?:every|each|monthly|weekly|yearly|annual(?:ly)?)\\b(?:\\s+\\S+){0,6})|${IT_IS}(?:bill|recurring(?:\\s+(?:bill|expense|payment))?|debit\\s+order))$`, 'i');
// Kept for the tax return, but it does not say as what. "Claim from SARS" is no claim on somebody who pays it back.
const FOR_TAX = /^(?:(?:it|this|that)(?:'s|\s+(?:is|was))\s+)?(?:(?:keep|save|mark|flag|use|claim|file)\s+(?:(?:it|this|that)\s+)?)?(?:(?:back\s+)?(?:for|from|on|against)\s+(?:my\s+|the\s+)?(?:tax(?:es)?(?:\s+return)?|sars)|(?:(?:as\s+)?tax[\s-]+)?deductible)$/i;

const REFUND = /^(?:it was |that was |that's |it's )?(?:a )?refund$/i;
const REFUND_OF = new RegExp(`^(?:it was|that was|that's|it's)\\s+(?:a\\s+)?refund\\s+of\\s+(${NUMBER})$`, 'i');
const isOnly = (said, text) => said.test(withoutSorry(tidy(text), PLAIN_SOFTENERS).plain);
export const isUndo = text => isOnly(UNDO, text);
/** "Undo" itself, and not "delete that". */
export const saysUndo = text => isOnly(JUST_UNDO, text);
/** "Undo", "refund": said by itself this is about the last expense, whatever else the word can mean. */
export const isAboutLast = (text, ctx) => isUndo(text) || isOnly(REFUND, text) || Boolean(readDivision(text, ctx));

const FIELD = '(?:category|date|day|amount|price|total|cost|shop|store|place|name|notes?|payment(?:\\s+method)?|tip)';
// Each field, in the words that parseCorrection() reads.
const FIELD_CUES = [
  [/^cat/i, 'category '], [/^da/i, 'date '], [/^(?:amount|price|total|cost)/i, 'amount '], [/^(?:shop|store|place|name)/i, 'shop: '],
  [/^note/i, 'note: '], [/^payment/i, 'payment '], [/^tip/i, 'tip: '],
];
const cueOf = field => FIELD_CUES.find(([pattern]) => pattern.test(field))[1];

// Something is not right, and what it should be is still to be said: "wrong amount", "the date is wrong", "change the category".
const WRONG = '(?:wrong|incorrect|not\\s+(?:right|correct))';
const WRONG_FIELD = new RegExp(`^(?:(?:(?:it|that|this)(?:'s|\\s+(?:is|was))\\s+)?(?:(?:in\\s+)?the\\s+)?(?:wrong|incorrect)\\s+(${FIELD})|(?:the\\s+)?(${FIELD})\\s+(?:is\\s+|was\\s+)?${WRONG}|(?:change|edit|fix|correct|update)\\s+(?:the\\s+|its\\s+)?(${FIELD}))$`, 'i');
const ALL_WRONG = new RegExp(`^(?:(?:(?:it|that|this)(?:'s|\\s+(?:is|was))\\s+)?${WRONG}|change|edit|fix|(?:change|edit|fix|correct|update)\\s+(?:it|that|this|(?:the\\s+)?last(?:\\s+(?:one|expense|entry))?))$`, 'i');
// "Wrong shop, Checkers": and what it should be.
const WRONG_IS = new RegExp(`^(?:the\\s+)?(?:wrong|incorrect)\\s+(${FIELD})\\s*[,.:;-]\\s*(?:(?:it|that)\\s+(?:was|is|should\\s+be)\\s+|should\\s+be\\s+)?(.+)$`, 'i');
// "It was not groceries", "the amount wasn't 50", "not cash".
const NOT_SO = /^((?:it|that|this|the\s+(?:amount|total|price|date|shop|category))(?:'s|\s+(?:is|was))\s+)?not\s+(.+)$/i;
const INSTEAD = /^(.+?)(?:,\s+(?:but\s+)?|\s+but\s+|\s+rather\s+)(?:(?:it|that)(?:'s|\s+(?:is|was))\s+|rather\s+)?(.+)$/i;
// "Checkers not Spar", "tea, not coffee": the first in place of the second.
const X_NOT_Y = /^(?:(?:it|that)(?:'s|\s+(?:is|was))\s+)?(\D+?)[\s,]+not\s+(\D+)$/i;
// Which question belongs to what they deny.
const DENIED = [['total', 'amount'], ['currency', 'amount'], ['category', 'category'], ['paymentMethod', 'payment'], ['accountId', 'payment'], ['merchant', 'shop'], ['date', 'date']];

const EVENLY = /[\s,(]+(?:50\s*[/-]\s*50|equally|evenly|half(?:[\s-]+half)?|halves|please|pls)\b\)?/gi;
const WAYS = /[\s,(]+(\d{1,2})\s*ways?\b\)?/i;
// Behind the names it can go on about the expense: "Sam, tip 60", "Sam and claim from work", "Sam, it was for work".
const NOT_THEM = [
  /[\s,]+(?:(?:and|&)\s+)?(?:(?:i|we|i'll|to|must|can|will)\s+)*(?:re)?claim(?:ed|able)?\b.*$/i,
  /[\s,]+(?:(?:and|&)\s+)?(?:(?:with|plus|incl\w*)\s+)?(?:an?\s+)?(?:tip\s+(?:(?:of|was)\s+)?(?:r\s?)?\d[\d.,]*%?|(?:r\s?)?\d[\d.,]*%?\s+tip)(?=[\s,]|$)/i,
  /[\s,]+(?:(?:and|&)\s+)?(?:(?:it\s+(?:is|was)|it's)\s+)?(?:for\s+(?:work|business)|business|deductible)\s*$/i,
];
// "Sam 200", "Sam owes 200", "Sam: 200"
const PAYS_WHAT = /\s*(?:[:=]|\s(?:(?:owes?|pays?|gives?|must\s+pay)(?:\s+(?:me|us))?(?:\s+back)?|is|was|for))?\s*$/i;
const IS_PERSON = new RegExp(`^${PERSON}$`, 'iu');

/**
 * Who someone shares with, and what else they said about the expense: "Lerato and Sam yesterday #durban", "Sam for pizza".
 * @returns {{ people: string[], about: string, what?: string, ways?: number, shares?: { person: string, amount: number, currency: string|null }[] }}
 *   shares: when it says what each of them pays, "Sam 200 and Lerato 150"
 */
export function readPeople(text, today) {
  const about = [];
  let names = ` ${text} `;
  const take = (found, said = found) => { names = names.replace(found, ' '); about.push(said.trim()); };
  for (const tag of names.match(/\s#[\p{L}\d_-]+/gu) || []) take(tag);
  const hidden = takePrivate(names);
  if (hidden.isPrivate) { names = ` ${hidden.rest} `; about.push('private'); }
  const { date, found, rest } = findDate(names, today);
  if (date && rest) take(found);
  const place = names.match(/\s(?:at|from)\s+(.+?)\s*$/i);
  if (place && findMerchant(place[1], { isName: true })) take(place[0]);
  for (const said of NOT_THEM) if (said.test(names)) take(names.match(said)[0], names.match(said)[0].replace(/^[\s,]*(?:(?:and|&)\s+)?/i, ''));
  const [inWays, ways] = names.match(WAYS) || [];
  if (ways) names = names.replace(inWays, ' ');
  const paid = extractPayment(names);
  if (paid.method) { names = paid.rest.replace(/[\s,]+(?:(?:and|&)\s+)?(?:i\s+)?paid(?:\s+(?:it|by|with|in))*\s*$/i, ' '); about.push(`by ${paid.method}`); }
  const what = names.match(/\sfor\s+(?:the\s+|an?\s+)?(.+?)\s*$/i);
  if (what) names = names.slice(0, what.index);
  const people = names.replace(EVENLY, ' ').split(NAMES).map(s => s.trim().replace(/^(?:my|with|me)\s+/i, '')).filter(name => name && !/^(?:me|myself|i|us)$/i.test(name));
  const shares = people.map(name => ({ ...extractAmount(name) })).map(({ amount, currency, rest }) => ({ person: rest?.replace(PAYS_WHAT, '').trim(), amount, currency }));
  const isShares = shares.length > 0 && shares.every(s => IS_PERSON.test(s.person || '')); // not "Sam he paid 100 already"
  return { people: isShares ? shares.map(s => s.person) : people, about: about.join(' '), ...(what && { what: what[1] }), ...(ways && { ways: Number(ways) }), ...(isShares && { shares }) };
}

/**
 * "It has a 2 year warranty", "return by 15 jan" → { warrantyUntil }, { returnBy }. Null when it says more than that.
 * @param {string} [from] - the day it was bought, when that is known
 */
export function readPromises(text, today, from = today) {
  const { rest, ...said } = takePromises(text, today) || { rest: text };
  return rest ? null : Object.fromEntries(Object.entries(said).map(([field, until]) => [field, readDeadline(until, today, from)]).filter(([, day]) => day));
}

/** "december", "june next year", "the end of the year", "15 march", "in 6 months" → a date in the future */
export function goalDeadline(input, today) {
  const [thisYear, thisMonth] = today.split('-').map(Number);
  const end = input.trim().match(/^(?:the\s+)?end\s+(?:of\s+)?(?:the\s+|this\s+)?(.+)$|^(month|year)[- ]?end$/i);
  let text = (end?.[1] || end?.[2] || input).trim().replace(/(\S)\s+(?:of\s+)?next\s+year$/i, `$1 ${thisYear + 1}`);
  const lastDay = (y, m) => makeYmd(y, m, daysInMonth(y, m));
  // "By december", said a few days before New Year, means the next one.
  const isSoon = day => day <= addDays(today, 14);
  if (/^next\s+year$/i.test(text)) return lastDay(thisYear + 1, 12);
  if (/^(?:this\s+)?year$/i.test(text)) return isSoon(`${thisYear}-12-31`) ? lastDay(thisYear + 1, 12) : lastDay(thisYear, 12);
  if (end && /^(?:next\s+)?month$/i.test(text)) {
    const first = addMonths(`${today.slice(0, 7)}-01`, /^next/i.test(text) || today === lastDay(thisYear, thisMonth) ? 2 : 1);
    return addDays(first, -1);
  }
  const next = text.match(/^next\s+(\p{L}+)$/iu);
  const isNext = next && monthNumber(next[1]);
  if (isNext) [, text] = next;
  const month = extractPeriod(`in ${text}`, today);
  if (month?.kind === 'month' && !month.rest.trim() && !/\d{1,2}\s*[a-z]/i.test(text.replace(/\d{4}/, ''))) {
    const [year, m] = toYmd(month.start).split('-').map(Number);
    if (/\d{4}/.test(text)) return lastDay(year, m);
    return isSoon(lastDay(year, m)) || (isNext === thisMonth && year === thisYear) ? lastDay(year + 1, m) : lastDay(year, m);
  }
  return readDeadline(text, today);
}

/**
 * @param {string} input
 * @param {{ today: string, custom?: Object[], accounts?: Object[], replying?: boolean }} context
 * @returns {null | { action: 'undo' } | { action: 'split', people: string[], ways?: number, shares?: { person: string, amount: number, currency: string|null }[] }
 *   | { action: 'repeat', recurring: Object } | { action: 'patch', patch: Object }
 *   | { action: 'divide', amount?: number, item?: string, category?: string, isBusiness?: boolean, list?: Object[] } - list: from readDivision()
 *   | { action: 'claim', person?: string|null, amount?: number, currency?: string, drop?: boolean }
 *   | { action: 'ask', field: string|null } | { action: 'mistake' } | { action: 'tax' }}
 *   ask: what it should be, for one field or, without one, for any. mistake: something has to go, or to change. tax: kept for the
 *   tax return, and what for is still to be asked.
 *   A patch can come with `was`, the values that must be there now ("Checkers not Spar"), with `onlyNow`, when it is only about
 *   what was logged a moment ago, with `isSure` ("I mean tea"), and with `isLoose`, for an answer without a word that it should
 *   change something ("petrol 600"). In a patch `thing` is the word that said the category: it can be another name as well, see
 *   namedAfter() in entries.js.
 */
export function parseCorrection(input, { today, custom = [], accounts = [], replying = false }) {
  const whole = tidy(input);
  if (!whole || whole.length > 200) return null;
  // "Sorry, split with Sam", while "no claim" is something they say.
  const text = aboutOne(withoutSorry(whole, PLAIN_SOFTENERS).plain).replace(/\b(with|from)\s*:\s*(?=\S)/i, '$1 ');
  if (UNDO.test(text)) return { action: 'undo' };
  if (MISTAKE.test(text)) return { action: 'mistake' };

  const patch = value => ({ action: 'patch', patch: value });
  let m;

  // "Token 1234 5678 9012 3456 7890", straight after the electricity.
  const numbers = takeNumbers(text);
  if (numbers && !numbers.rest && /\p{L}/u.test(numbers.notes[0])) return { ...patch({ note: numbers.notes.join(', ') }), onlyNow: true };

  // ── Splits and repeats ─────────────────────────────────────────────────────
  // "Share it" can also be said of what was kept private, see applyChange() in entries.js.
  const isShare = /^shared?\b/i.test(text) && { isShare: true };
  if (/^(?:(?:i|we)\s+)?(?:split|shared?)(?:\s+(?:it|this|that|the\s+(?:bill|cost)))$|^split$/i.test(text)) return { action: 'split', people: [], ...isShare };
  if ((m = text.match(/^(?:split|shared?|divided?)\s+(?:(?:this|it|that|the\s+(?:bill|costs?))\s+)?(?:by|in|into)\s+(\d{1,2})(?:\s+(?:parts?|ways?|pieces|people|shares))?$/i)) && m[1] > 1) return { action: 'split', people: [], ways: Number(m[1]) };
  if (/^(?:split|divide)\s+(?:(?:this|it|that|the\s+(?:bill|costs?))\s+)?with\s+(?:every(?:one|body)|the\s+(?:household|family|others|rest)|all\s+of\s+(?:us|them))$/i.test(text)) return { action: 'split', people: ['everyone'] };
  if ((m = text.match(/^(?:split|shared?|divided?)\s+(?:(?:this|it|that|the\s+(?:bill|costs?))\s+)?(?:(\d{1,2})\s*ways?\s*)?(?:with\s+(?!(?:every(?:one|body)|the\s+(?:household|family|others))$)(.+))?$/i)) && (m[1] || m[2])) {
    const { people = [], shares, ways = m[1] } = m[2] ? readPeople(m[2], today) : {};
    const count = m[2]?.match(/^(\d{1,2})\s+(?:(?:other|of\s+my)\s+)?\p{L}+$/u); // "with 2 friends": their names are asked
    const isNames = !count && people.every(name => !/\d/.test(name));
    return { action: 'split', people: isNames ? people : [], ...isShare, ...(isNames && shares && { shares }), ...((ways || count) && { ways: count ? Number(count[1]) + 1 : Number(ways) }) };
  }
  if ((m = text.match(REPEATS))) {
    const recurring = m[1] ? readRhythm(m[1].replace(/^annual(?:ly)?\b/i, 'yearly').replace(/ (?:bill|expense|payment|cost|thing)\b/i, ''), today) : { frequency: 'monthly' };
    if (recurring) return { action: 'repeat', recurring };
  }

  // ── Paid back by someone, or partly something else ─────────────────────────
  if (FOR_TAX.test(text)) return { action: 'tax' };
  const claim = readClaim(text);
  if (claim) return { action: 'claim', ...claim };
  const parts = readDivision(input, { custom, today });
  if (parts) return parts;
  if ((m = text.match(PART_OF_IT) || text.match(MOVE_PART))) {
    const place = readPlace(m[2], custom);
    const { amount } = extractAmount(m[1]) || {};
    if (place && amount) return { action: 'divide', amount, ...place };
    if (m[0].match(PART_OF_IT)) return { action: 'unknown-category', name: nameOfPlace(m[2]) };
  }
  if ((m = text.match(MOVE_LINE) || text.match(LINE_WAS))) {
    const place = readPlace(m[2], custom);
    if (place) return { action: 'divide', item: m[1], ...place };
  }

  // ── One field, named ───────────────────────────────────────────────────────
  if ((m = text.match(/^(?:notes?|add note|remark)\s*:\s*(.+)$/i))) return patch({ note: m[1] });
  if ((m = text.match(/^(?:note|add note|remark)\s+(.+)$/i)) && (replying || !extractAmount(m[1]))) return patch({ note: m[1] });
  if (/^#[\p{L}\d_-]+(?:\s+#[\p{L}\d_-]+)*$/u.test(text)) return patch({ addTags: text.split(/\s+/) });
  if ((m = text.match(/^tags?\s*:?\s+(?:(?:it|this|that)\s+)?(?:(?:as|with)\s+)?(.+)$/i))) {
    const words = m[1].split(/[,\s]+/);
    const tags = words.filter(word => !/^(?:the|an?|as|with|for|and|to)$/i.test(word));
    return patch({ addTags: tags.length ? tags : words });
  }
  if (/^(?:(?:(?:it|that|this)(?:'s| is| was)|mark (?:it )?(?:as )?)\s*)?(?:for )?(?:work|business|a business expense|a work expense|business expense|work expense)$/i.test(text)) {
    return patch({ isBusiness: true });
  }
  if (/^(?:(?:(?:it|that|this)(?:'s| is| was) )?not (?:for )?(?:business|work)|mark (?:it )?(?:as )?personal|(?:it's|it was|that was) (?:personal|private use))$/i.test(text)) return patch({ isBusiness: false });
  const hidden = takePrivate(text);
  if (/^hidden$/i.test(text)) return patch({ isPrivate: true });
  if (!hidden.rest) return patch({ isPrivate: hidden.isPrivate });
  if (/^(?:make|mark)\s+(?:it|this|that)\s+(?:as\s+)?(?:shared|household|public|for everyone)(?:\s+again)?$|^share\s+(?:it|this|that)\s+with\s+(?:everyone|everybody|the\s+(?:household|family|others))$/i.test(text)
    || (replying && /^(?:shared|household|for everyone)$/i.test(text))) return patch({ isPrivate: false });
  if (/^(?:medical|donation|home[- ]office|retirement) (?:for )?(?:tax|sars)$|^(?:for )?(?:tax|sars):?\s+(?:medical|donation|home[- ]office|retirement|travel|business)$/i.test(text)) {
    const key = text.toLowerCase().match(/medical|donation|home[- ]office|retirement|travel|business/)[0].replace(' ', '-');
    return patch({ taxCategory: key });
  }
  const promises = readPromises(text, today);
  if (promises) return Object.keys(promises).length ? patch(promises) : null;
  if (REFUND.test(text)) return patch({ refund: true });
  const back = extractAmount(text.match(REFUND_OF)?.[1] || '');
  if (back) return patch({ refund: true, ...amountPatch(back) });
  if (/^(?:it was |that was |that's |it's )?(?:income|money in)$/i.test(text)) return patch({ type: 'income' });
  if (/^(?:it was |that was |that's |it's )?(?:an expense|expense not income|money out)$/i.test(text)) return patch({ type: 'expense' });
  // "tip 20", "shop 450", "total 800" and "cat food 120" are things people buy.
  // As a correction the field name needs a cue, or a reply to the entry.
  if ((m = text.match(/^(?:the\s+)?tip\s*(was|is|of|:|=)?\s*(.+)$/i)) && (m[1] || replying)) {
    const tip = extractAmount(m[2]);
    if (tip && !tip.rest) return patch({ tip: tip.amount });
  }
  if ((m = text.match(/^(?:category|categorise as|categorize as|cat\s*:|file under|file as|move (?:it |that |this )?to|change (?:it |that |this )?to|(?:change|set) (?:the )?category to|put (?:it |that |this )?(?:in|under)|(?:it |that )?should be (?:in|under))\s*:?\s*(?:the category )?(.+)$/i))
    && (replying || !extractAmount(m[1]))) {
    const category = matchCategory(m[1], custom, { exact: true });
    if (category) return patch({ category });
    if (/^cat|^file|^put/i.test(text)) return { action: 'unknown-category', name: nameOfPlace(m[1]) };
  }
  if ((m = text.match(/^(?:the\s+)?(?:merchant|shop|store|place|name)\s*(is|was|:)?\s*(.+)$/i)) && (m[1] || replying)) return patch({ merchant: shopName(m[2]) });
  if ((m = text.match(/^rename (?:it )?to\s+(.+)$/i))) return patch({ merchant: shopName(m[1]) });
  if ((m = text.match(/^(?:the\s+)?(amount|total|price)\s*(is|was|to|:|=|should be)?\s*(.+)$/i)) && (m[2] || replying || /^amount$/i.test(m[1]))) {
    const money = extractAmount(m[3]);
    if (money && !money.rest) return patch(amountPatch(money));
  }
  if ((m = text.match(/^(?:date|day)\s*(?:is|was|to|:)?\s+(.+)$/i))) {
    const { date, rest } = extractDate(m[1], today);
    if (date && /\d/.test(rest)) return null; // "day care 450 yesterday" is an expense
    return date ? patch({ date }) : null;
  }
  if ((m = text.match(/^(?:payment|paid)\s*(?:method)?\s*(?:is|was|by|with|via|using|:)?\s+(.+)$/i))) {
    // "Paid car loan" is about the loan, "paid with savings" about where it came from.
    const source = /^\w+\s+(?:method\s+)?(?:from|with|by|via|using|is|was)\s/i.test(text) ? sourceOf(m[1], accounts) : null;
    const { method } = extractPayment(`x ${m[1]}`);
    if ((method || source) && !extractAmount(m[1])) return patch(source || { paymentMethod: method });
  }

  const how = readHowPaid(text, { today, accounts });
  if (how) return { ...patch(how), onlyNow: true };

  // ── "was 50 not 45", "45 should be 54" ─────────────────────────────────────
  const { corrects, ...meant } = withoutSorry(whole);
  const plain = aboutOne(meant.plain);
  const right = plain.match(FIRST_IS_RIGHT) || plain.match(SECOND_IS_RIGHT);
  if (right) {
    const [good, bad] = FIRST_IS_RIGHT.test(plain) ? [right[1], right[2]] : [right[4], right[1] || right[2] || right[3]];
    return { ...patch(amountPatch(extractAmount(good))), was: { total: extractAmount(bad)?.amount } };
  }

  // ── "wrong amount", "it was not groceries" ─────────────────────────────────
  const context = { today, custom, accounts };
  if ((m = plain.match(WRONG_IS))) {
    const change = parseCorrection(`${cueOf(m[1])}${m[2]}`, { ...context, replying: true });
    if (change) return change;
  }
  if ((m = plain.match(WRONG_FIELD))) {
    const field = cueOf(m[1] || m[2] || m[3]).replace(/\W+$/, '');
    return { action: 'ask', field: field === 'tip' ? null : field };
  }
  if (ALL_WRONG.test(plain)) return { action: 'ask', field: null };
  if ((m = plain.match(NOT_SO))) {
    const [, isAbout, what] = m;
    const instead = what.match(INSTEAD);
    const change = instead ? inPlaceOf(instead[2], instead[1], context) || parseCorrection(`it was ${instead[2]}`, context) : besideEachOther(what, context);
    if (change) return change;
    if (/^(?:a\s+)?refund(?:ed)?$/i.test(what)) return patch({ refund: false });
    if (isForWork(what)) return patch({ isBusiness: false });
    if (/^(?:income|money in)$/i.test(what)) return patch({ type: 'expense' });
    const fields = readFields(what, context) || {};
    const field = DENIED.find(([key]) => key in fields)?.[1];
    // By itself "not today" need not be about an expense.
    return field && (isAbout || replying || !['shop', 'date'].includes(field)) ? { action: 'ask', field } : null;
  }
  if ((m = plain.match(X_NOT_Y))) {
    const change = inPlaceOf(m[1], m[2], context);
    if (change) return change;
  }

  // ── "it was 50", "actually 55 at Spar yesterday" ───────────────────────────
  m = plain.match(PRICE) || plain.match(PAID_FOR_IT);
  const price = m && extractAmount(m.slice(1).find(Boolean)); // none in "it cost me 0"
  if (price) return { ...patch(amountPatch(price)), onlyNow: true };
  const said = plain.match(IT_WAS) || plain.match(MAKE_IT);
  // "at Vida", sent after "coffee 45".
  const where = /^(?:at|from|@)\s+\S+(?:\s+\S+){0,3}$/i.test(plain) ? plain : null;
  const bare = plain.replace(LEAD, '');
  const lead = bare !== plain ? bare : corrects ? plain : null;
  const rest = said ? said[1] : (lead || where || (replying ? plain : null));
  if (!rest) return null;
  const read = readFields(rest, context);
  const isSure = corrects === 'sure';
  // "I mean takkies", "cofee*": it is called something else.
  if (!read) return isSure && isNameOnly(rest) ? { ...patch({ merchant: shopName(rest) }), onlyNow: true } : null;
  // "no sugar 12", "actually lunch 80": a thing and its price can be a new expense, see named.js.
  const isThingWithPrice = !said && !replying && read.total !== undefined && !/^(?:r\s?)?[\d$€£]|^(?:at|from|on|@)\b/i.test(rest);
  if (isThingWithPrice) return null;
  return { ...patch(read), ...(isSure && { isSure }), ...(IS_BILL.test(plain) && { onlyNow: true }), ...(!said && !lead && !where && { isLoose: true }) };
}

/**
 * "Checkers not Spar", "tea, not coffee": what to change, and in `was` what must be there now. Null when the two are not of one kind.
 * @param {{ today: string, custom: Object[], accounts: Object[] }} context
 */
function inPlaceOf(right, wrong, context) {
  const [read, was] = [right, wrong].map(said => readFields(said, context));
  const isName = fields => Boolean(fields?.merchant || fields?.thing);
  const isAlike = read && was && (Object.keys(read).some(key => key in was) || (isName(read) && isName(was)));
  if (isAlike) return { action: 'patch', patch: read, was };
  // "Takkies, not shoes": then it must be called just that now.
  const name = shopName(wrong);
  return !read && isNameOnly(right) && isNameOnly(wrong) ? { action: 'patch', patch: { merchant: shopName(right) }, was: { merchant: name } } : null;
}

/** "Not Spar Checkers", without anything between the two. */
function besideEachOther(what, context) {
  const words = what.split(' ');
  if (words.length < 2 || words.length > 6 || readFields(what, context)) return null;
  for (let i = 1; i < words.length; i++) {
    const [wrong, right] = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const change = readFields(wrong, context) && readFields(right, context) && inPlaceOf(right, wrong, context);
    if (change) return change;
  }
  return null;
}

// ── By its name: "change coffee to 50" ───────────────────────────────────────

const THE = '(?:(?:the|my|our|that|this|last|latest|previous)(?:\\s+|$))*';
const THING = '(?:one|expense|entry|purchase|slip|receipt|transaction|payment)';
const FIELD_OF = new RegExp(`^${THE}(${FIELD})(?:\\s+(?:of|for|on)\\s+(.+))?$`, 'i'); // "the category", "category of lunch"
const OF_FIELD = new RegExp(`^(.+?)(?:'s)?\\s+(${FIELD})$`, 'i'); // "lunch category", "spar's date"
const NO_NAME = /^(?:i|we|you|he|she|they|it|there|these|those|some(?:one|body|thing)|every(?:one|body|thing)|nothing|anything|all|things?|stuff|what|which|who|where|when|why|how|limit|reminders?|summary|currency|language|time ?zone|link|password|pin)\b/i;

const CHANGE_TO = new RegExp(`^(change|edit|fix|correct|update|set|rename)\\s+(.+?)\\s+(?:from\\s+(${NUMBER})\\s+)?to\\s+(.+)$`, 'i');
const MOVE_TO = /^(?:move|put|file)\s+(\D{2,60}?)\s+(?:to|in|into|under|as)\s+(\D+)$/i;
const MOVE_SUM = /^(?:move|put|file)\s+((?:the|that|my|this)\s+(?:r\s?)?\d[\d.,]*(?:\s+\D{2,40}?)?)\s+(?:to|in|into|under|as)\s+(\D+)$/i; // and "move 500 to savings" is about money
const SHOULD_BE = /^(.+?)\s+(?:should(?:\s+(?:be|have\s+been)|'ve\s+been)|must\s+be|needs?\s+to\s+be)\s+(?:actually\s+)?(.+)$/i;
const NOT_THAT = new RegExp(`^(.+?)\\s+(?:(?:was|is|cost)\\s+)?(${NUMBER})\\s*,?\\s+not\\s+(${NUMBER})$`, 'i');
const WAS = /^(.+?)\s+(?:was|were|is|are|has|had|costs?|came\s+to|comes\s+to)\s+(actually\s+)?(.+)$/i;
const CHANGE = new RegExp(`^(?:change|edit|fix|correct|update|make)\\s+(.+?)\\s+(${NUMBER})$`, 'i');
const CLAIM_IT = new RegExp(`^(?:re)?claim\\s+(?:back\\s+)?(?:(${NUMBER})\\s+(?:of|for|on)\\s+)?(.+?)\\s+(?:back\\s+)?(?:from|with)\\s+(.+)$`, 'i');
const PAYS_FOR = /^(.{2,40}?)\s+(?:(?:will\s+)?(?:pays?|covers?|refunds?|reimburses?)|is\s+paying)\s+(?:me\s+)?(?:back\s+)?(?:for\s+)?((?:the|my)\s+.+?)(?:\s+back)?$/i;
const WARRANTY_OF = /^(?:the\s+)?(?:warranty|guarantee)\s+(?:on|for|of)\s+(.+)$/i;
const RETURN_IT = /^(?:i\s+(?:can|must|have\s+to|need\s+to)\s+)?(?:return|exchange)\s+(?:the\s+|my\s+)?(.+?)\s+((?:by|before|within|until|till)\s+.+)$/i;
const POINTS_BACK = /\b(?:it|last|latest|previous|that|this|one)\b/i;
const SPLIT_IT = /^(split|shared?)\s+(?!with\b)(.+?)\s+(\d{1,2}\s*ways?\b.*|with\s+.+)$/i;
const HIDE_IT = /^hide\s+(.+?)(?:\s+from\s+.+)?$/i;
const SHOW_IT = /^(?:unhide\s+(.+)|(?:show|share)\s+(.+?)\s+(?:to|with)\s+(?:every(?:one|body)|them|us|the\s+(?:household|family|others)))$/i;
const SHARE_IT = /^share\s+(?!(?:.*\s)?(?:with|to)\b)(\D+)$/i;
const TAG_IT = /^tag\s+([^#,]+?)\s+(?:(?:as|with|for)\s+)?(#?[\p{L}\d_-]+)$/iu;
// "Make netflix monthly", "keep the ring private", "mark petrol as business", in the words that parseCorrection() reads.
const MARK_AS = [
  ['(?:not|no\\s+longer)\\s+(?:private|hidden|secret)', () => 'not private'], ['(?:private|hidden|secret|to\\s+myself)', () => 'private'], ['(?:shared|public|visible)', () => 'shared'],
  ['(?:business|work)(?:\\s+expense)?', () => 'for work'], ['personal(?:\\s+expense)?', () => 'mark as personal'],
  ['(?:my\\s+)?(?:tax(?:es)?|sars)', () => 'for tax'],
  ['(monthly|weekly|yearly|annual(?:ly)?|every\\s+\\p{L}+)(?:\\s+(?:bill|expense|payment))?', often => often],
].map(([words, say]) => [new RegExp(`^(?:make|mark|keep|set|flag)\\s+(?!(?:as|for|to)\\s)(.+?)\\s+(?:(?:as|for|to(?:\\s+be)?)\\s+)?(?:an?\\s+)?${words}$`, 'iu'), say]);

/**
 * Which expense someone means: "the spar one", "yesterday's lunch", "the 120", "the last one".
 * @returns {null | { name: string, date: string|null, amount: number|null }} an empty name is the last one, or any with that amount
 */
export function readName(text, today) {
  const { date, rest } = extractDate(tidy(text), today);
  const money = extractAmount(rest);
  const link = '(?:from|at|for|of|on)';
  const name = (money ? money.rest : rest).replace(/^[\s,:'-]+|[\s,:'-]+$/g, '').replace(new RegExp(`\\s+${link}$`, 'i'), '')
    .replace(new RegExp(`^${THE}(?:${THING}\\s+${link}\\s+(?:the\\s+)?)?`, 'i'), '').replace(new RegExp(`(?:^|\\s+)${THING}s?$|^it$`, 'i'), '');
  if (NO_NAME.test(name) || name.split(' ').length > 6 || name.length > 60) return null;
  if (!name && !date && !money && !POINTS_BACK.test(text)) return null; // "payment was 500"
  return { name, date, amount: money?.amount || null };
}

/**
 * A change to something that is mentioned by its name, for when parseCorrection() finds nothing.
 * @returns {null | { name: string, date: string|null, amount: number|null, said: string, certainty: string, isRename?: boolean, isAsked?: boolean, place?: Object }}
 *   said: the change, for parseCorrection() as if they replied to it. certainty: 'sure' when it can only be about
 *   something that is there ("change coffee to 50"), 'likely' when it is about it if there is one ("the lunch was cash"),
 *   and 'maybe' when it may just as well be a new expense ("lunch was 90"). isRename: what it is called now, if it says
 *   nothing else. isAsked: "update lunch 90", which asks for a change. place: where it moves to, for "move the wine to gifts"
 */
export function parseNamedChange(input, { today, custom = [] }) {
  const whole = tidy(input);
  if (!whole || whole.length > 200 || /\?$/.test(whole)) return null;
  const text = withoutSorry(whole).plain.replace(/^(?:(?:please|pls|can you|could you)\s+)+/i, '');
  const about = (what, said, certainty) => {
    const read = readName(what, today);
    const isLast = read && !read.name && !read.date && !read.amount;
    return read && { ...read, said, certainty: isLast ? 'sure' : certainty };
  };
  /** "the date of lunch", "lunch's price", "the category" → what it is about, and which field of it */
  const fieldOf = what => {
    const of = what.match(FIELD_OF);
    const last = of ? null : what.match(OF_FIELD);
    return of ? { name: of[2] || 'it', key: of[1] } : last ? { name: last[1], key: last[2] } : { name: what };
  };
  /** The same as about(), but only that field changes. */
  const aboutField = (what, said, certainty) => {
    // "The rent payment should be 8500" is about the rent, and "the lunch payment was cash" about how it was paid.
    const isPayment = /\bpayment$/i.test(what) && extractAmount(said);
    const { name, key } = isPayment ? { name: what } : fieldOf(what);
    return about(name, `${key ? cueOf(key) : ''}${said}`, certainty);
  };
  let m;

  if ((m = text.match(WARRANTY_OF))) {
    const span = m[1].search(new RegExp(SPAN_OF_TIME, 'i'));
    const at = span >= 0 ? span : findDate(m[1], today, { future: true }).index;
    return at > 0 ? about(m[1].slice(0, at).replace(/(?:\s+(?:is|lasts?|ends?|expires?|runs|valid|until|till|for|on))+\s*$/i, ''), `warranty ${m[1].slice(at)}`, 'sure') : null;
  }
  const promised = takePromises(text, today);
  if (promised?.rest && !extractAmount(promised.rest)) {
    const said = [promised.warrantyUntil && `warranty ${promised.warrantyUntil}`, promised.returnBy && `return by ${promised.returnBy}`];
    return about(promised.rest, said.filter(Boolean).join(' and '), 'sure');
  }

  if ((m = text.match(HIDE_IT))) return about(m[1], 'private', 'sure');
  if ((m = text.match(SHOW_IT))) return about(m[1] || m[2], 'not private', 'sure');
  if ((m = text.match(SHARE_IT))) return about(m[1], 'share it', 'likely');
  if ((m = text.match(TAG_IT))) return about(m[1], `tag ${m[2]}`, 'likely');
  for (const [pattern, say] of MARK_AS) if ((m = text.match(pattern))) return about(m[1], say(m[2]), 'sure');
  if ((m = text.match(RETURN_IT))) return about(m[1], `return ${m[2]}`, 'likely');
  if ((m = text.match(CLAIM_IT))) return about(m[2], `claim ${m[1] || ''} from ${m[3]}`.replace(/\s+/g, ' '), 'sure');
  if ((m = text.match(SPLIT_IT)) && !/^r?\s?\d/i.test(m[2])) return about(m[2], `${m[1]} ${m[3]}`, /^split$/i.test(m[1]) ? 'sure' : 'likely'); // "split 600 with Sam" is new
  if ((m = text.match(PAYS_FOR)) && !NO_NAME.test(m[1])) return about(m[2], `claim from ${m[1]}`, 'likely');
  if ((m = text.match(MOVE_TO) || text.match(MOVE_SUM))) {
    const place = readPlace(m[2], custom);
    if (place?.category === 'savings' && /\d/.test(m[1])) return null;
    const read = place && about(m[1], place.isBusiness ? 'for work' : `category ${nameOfPlace(m[2])}`, 'sure');
    return read && { ...read, place };
  }
  if ((m = text.match(CHANGE_TO))) {
    const [, verb, what, from, to] = m;
    if (/^rename$/i.test(verb)) return about(what, `shop: ${to}`, 'sure');
    const read = aboutField(what, to, 'sure');
    const amount = from && extractAmount(from)?.amount;
    return read && { ...read, ...(amount && { amount }), isRename: read.said === to && !/\d/.test(to) };
  }
  if ((m = text.match(SHOULD_BE))) return aboutField(m[1], m[2], 'sure');
  if ((m = text.match(NOT_THAT))) {
    const read = about(m[1], m[2], 'likely');
    return read && { ...read, amount: extractAmount(m[3])?.amount || null };
  }
  if ((m = text.match(WAS))) {
    const isKnown = new RegExp(`\\b${THING}\\b`, 'i').test(m[1]) && new RegExp(`^${THE}(?:.+\\s)?one\\b`, 'i').test(m[1]);
    const certainty = isKnown ? 'sure' : m[2] || text !== whole || /^not\s/i.test(m[3]) || !extractAmount(m[3]) ? 'likely' : 'maybe';
    return m[1].match(FIELD_OF)?.[2] ? aboutField(m[1], m[3], certainty) : about(m[1], m[3], certainty);
  }
  if ((m = text.match(CHANGE))) {
    const read = about(m[1], m[2], 'maybe');
    return read && { ...read, isAsked: true };
  }
  if ((m = text.match(/^(?:change|edit|fix|correct|update)\s+(\D+)$/i))) {
    const { name, key } = fieldOf(m[1]);
    return about(name, `change ${key ? `the ${key}` : 'it'}`, 'likely'); // to what is still to be asked
  }
  return null;
}

/** What parseCorrection() and parseNamedChange() look at. */
function tidy(input) {
  return String(input || '').trim().replace(/[.!]+$/, '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').replace(/\b(is|was|were)n'?t\b/gi, '$1 not')
    .replace(/\b(that|it)s\b/gi, "$1's").replace(/\bshould(?:'?ve| of)\b/gi, 'should have');
}

// Words for a kind of thing, or for what it was for: "it was a present" leaves the doll its name.
const KIND = /^(?:food|meals?|drinks?|cloth(?:es|ing)|electronics?|hardware|appliances?|medical|school|gifts?|presents?|donations?|charity|birthdays?|weddings?|funerals?|holidays?|hobby|fun|household)$/i;
/** Whether a word names a thing ("juice"), and not only its category ("groceries"). */
const isThing = (text, category) => !KIND.test(text)
  && ![category.replace(/-/g, ' '), categoryLabel(category)].some(label => normalizeMerchant(label).replace(/s$/, '') === normalizeMerchant(text).replace(/s$/, ''));

/** What it was paid with, as a change: "my fnb card", "savings". Null when that is not all there is. */
function sourceOf(what, accounts) {
  const { rest, from, ...source } = takeSource(` with ${what}`, accounts);
  return rest.trim() || !(from || 'accountId' in source) ? null : { ...source, ...(from && { addNote: from }) };
}

const SWIPED = /^(?:(?:i|we)\s+)?(?:swiped|tapped)(?:\s+(?:it|(?:(?:my|the|our)\s+)?(?:card|phone|watch)))?$/i;
const PAID_HOW = /^((?:(?:i|we)\s+)?(?:(?:paid|payed|used|charged|put)\s+)?(?:(?:it|that|this|them)\s+)?(?:(?:is|was|were)\s+)?(?:(?:with|by|via|using|on|in|from|off|out\s+of)\s+)?(?:(?:my|the|our)\s+)?)(\S.*)$/i;
/** "Cash", "on my card", "put it on FNB", "I paid cash yesterday": how it was paid, and nothing else but when. */
export function readHowPaid(input, { today, accounts = [] }) {
  const { date, rest } = extractDate(input, today);
  const when = date ? { date } : {};
  if (SWIPED.test(rest)) return { ...when, paymentMethod: 'Card' };
  const [, cue, what] = rest.match(PAID_HOW) || [];
  if (!what) return null;
  if (/\bon\b/i.test(cue)) {
    // "On account", "put it on my Edgars account": what they owe at the shop.
    const stores = accounts.filter(a => a.kind === 'loan' && shopOfAccount(a.name));
    const store = stores.find(a => accountKey(a.name) === accountKey(what));
    if (store) return { ...when, accountId: store.id, paymentMethod: 'Store account' };
    if (storeOf(what) || (/^(?:account|credit|tick)$/i.test(what) && !/\bmy\b/i.test(cue)) || (stores.length && /^account(?:\s+there)?$/i.test(what))) return { ...when, paymentMethod: 'Store account' };
  }
  const method = paymentMethod(what);
  if (method) return { ...when, paymentMethod: method };
  // "Savings" by itself asks what is in it, and "paid savings" is where the money went.
  const source = /\b(?:with|by|via|using|used|charged|on|in|from|off|of)\b/i.test(cue) || /\s(?:card|app)$/i.test(what) ? sourceOf(what, accounts) : null;
  return source && { ...when, ...source };
}

// "I mean takkies": a few words that can be what something is called, and nothing they want done.
const NO_THING = /^(?:it|that|this|them|these|those|there|here|yes|no|not|nothing|something|the|a|an|i|you|he|she|we|they|show|send|give|tell|stop|help|delete|remove|undo|cancel|scrap|skip|log|add|change|move|split|paid|please|thanks?|ok|okay|wait|never|later|now|and|or|but|to|do|does|did|is|was|were|are|can|could|will|would|should|have|has|had|what|why|when|where|who|how|which|my|your|for|with|without)\b/i;
const isNameOnly = text => /^[\p{L}\p{M}][\p{L}\p{M}'&.-]*(?: [\p{L}\p{M}'&.-]+){0,2}$/u.test(text) && !NO_THING.test(text) && !/ (?:was|is|were|are|do|does|did|not|to|me|you|it)\b/i.test(text);

export const shopName = text => findMerchant(text, { isName: true })?.name || text.charAt(0).toUpperCase() + text.slice(1);
const amountPatch = money => ({ total: money.amount, ...(money.currency && { currency: money.currency }) });

/** Read any mix of amount, date, shop, payment and category. Null when words are left over. */
function readFields(input, { today, custom, accounts }) {
  const fields = {};
  // "50 rand not dollars", "60 for 2": the last words only explain the number.
  let text = input.trim().replace(/\s+not\s+(?:in\s+)?\S+$/i, '').replace(/\s+for\s+\d{1,2}(?:\s+(?:people|of\s+us))?$/i, '')
    .replace(/\s+(?:(?:incl(?:uding|\.)?|with)\s+(?:the\s+|a\s+)?tip|(?:in\s+)?total|altogether|all\s+together|all\s+in|in\s+all)$/i, '');

  const { date, rest } = extractDate(text, today);
  if (date) { fields.date = date; text = rest; }
  const { rest: others, from, ...source } = takeSource(` ${text}`, accounts);
  if (source.accountId || from) { Object.assign(fields, source, from && { addNote: from }); text = others.trim(); }
  const paid = extractPayment(`x ${text}`);
  if (paid.method) { fields.paymentMethod = paid.method; text = paid.rest.replace(/^x\b\s*/, ''); }
  const money = extractAmount(text);
  if (money) { Object.assign(fields, amountPatch(money)); text = money.rest; }

  const isFor = /^(?:for|on|in|as)\s/i.test(text); // "it was for lunch" says what for, and "it was lunch" what
  text = text.replace(/^(?:for|on|in|as|and|not \S+)\s+|\s+(?:for|on|and)$/gi, '').trim();
  const place = text.match(/^(?:at|from|@)\s+(?:the\s+)?(.+)$/i);
  if (place) { Object.assign(fields, { merchant: shopName(place[1]), isPlace: true }); text = ''; } // where, and not what: applyChange() in entries.js
  if (text) {
    const thing = text.replace(/^(?:an?|some)\s+/i, '');
    const category = matchCategory(thing, custom, { exact: true });
    const merchant = findMerchant(text, { isName: true });
    if (category) Object.assign(fields, { category, ...(!isFor && isThing(thing, category) && { thing }) });
    else if (merchant && merchant.alias.length >= text.length - 3) fields.merchant = merchant.name;
    else if (/^(?:in )?(?:us )?dollars?$|^usd$/i.test(text)) fields.currency = 'USD';
    else if (/^(?:in )?euros?$|^eur$/i.test(text)) fields.currency = 'EUR';
    else if (/^(?:in )?pounds?$|^gbp$/i.test(text)) fields.currency = 'GBP';
    else if (/^(?:in )?rands?$|^zar$/i.test(text)) fields.currency = 'ZAR';
    else return null;
  }
  return Object.keys(fields).length ? fields : null;
}
