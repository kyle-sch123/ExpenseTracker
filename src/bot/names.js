// How people are named in a message. Pure functions; services/debts.js knows who
// somebody has something open with.

import { findMerchant } from '../config/merchants.js';
import { extractDate, monthNumber } from '../utils/dates.js';
import { paymentMethod } from './quickAdd.js';

// Words after a name that are no surname: "paid Sam cash 50", "Sam still owes me 50".
const NO_SURNAME = [
  'r|zar|rands?|has|have|had|is|are|was|were|still|also|just|already|finally|now|only|again|another|extra|more|about|exactly|all|everything|half|both|each|part|some|rest|everybody|everyone|never',
  'the|an?|his|her|their|my|our|back|for|from|to|on|off|of|in|via|by|with|at|and|or|but|cash|money|eft|card|today|yesterday|tonight|this|that|what|it|me|us|him|them|i|we|debts?|loans?|shares?|payment',
  'owes?|owed|pays?|paid|repaid|gives?|gave|sen[dt]s?|brought|bought|got|covered|treated|returned|refunded|reimbursed|transferred|settled|e-?wallet\\w*|len[dt]|loaned|borrowed|took|fetched|ordered|splits?|shared',
  "too|as|will|won't|wont|can't|cant|cannot|does|doesn't|doesnt|did|didn't|didnt|hasn't|hasnt|isn't|isnt|refuses|must|should|vir|en|skuld|het|betaal|terug|nog|nou",
  '(?:mon|tues|wednes|thurs|fri|satur|sun)day|till?|until+|tot|before|after|since|when|next|last|pay\\s?day|month(?:[\\s-]?end)?',
].join('|');
const NAME = "\\p{L}(?:[\\p{L}'-]*\\p{L})?";
const TITLE = 'mrs|mr|ms|miss|dr|prof|adv|rev|pastor|aunt(?:y|ie)?|uncle|tannie|oom|ouma|oupa|gogo|bra|sis';
/** "Sam", "Sam Jones", "Jan van der Merwe", "Mom's friend", "neighbour Mrs Pillay". */
export const FULL_NAME = `${NAME}(?:\\s(?!(?:${NO_SURNAME})(?![\\p{L}'-]))(?:(?:janse|van|von|den|der|de|du|le|la|di|da|(?:${TITLE})\\.?)\\s)*${NAME})?`;
export const PERSON = `((?:my|the|our)\\s+${FULL_NAME}|${FULL_NAME})`;

/** What they can answer to "who do you mean?": "Naledi", "it was Sam". @param {string} say - what that says, with "%s" for the name */
export const whoItIs = say => [{ id: `say:${say}`, fill: `(?:(?:it\\s+(?:is|was)|with|from|for|to)\\s+)?(?!(?:undo|never|cancel|stop|skip|leave|wait|no|nee|nobody|nothing|help|menu|list|delete|remove)\\b)${PERSON}` }];

const NO_PERSON = new RegExp(`^(?:${[
  'me|us|i|we|you|it|someone|somebody|everyone|everybody|nobody|who|what|which|when|where|why|how',
  'a|an|this|that|these|those|some|all|both|half|money|rent|cash|total|everything|nothing|anything|deposit|balance|split|sharing|tip|discount|refund|from|to|by|on|in|at|with|of|off|about',
  'today|tonight|tomorrow|yesterday|last|next|(?:mon|tues|wednes|thurs|fri|satur|sun)day|now|then|earlier|later|recently|again|once|twice|always|never',
  'too|enough|for|back|and|so|if|ok|okay|yes|no|not|just|also|already|still|finally|only|even|actually|accidentally|probably|maybe|please|plus|sorry|fully|partly',
  'has|have|had|did|does|do|is|are|was|were|should|must|could|would|will(?=\\s)|can|got|get|bought|paid|pay|paying|repay|repaying|spent|sold|ek|ons', // "lent Will 200" 
].join('|')})\\b|^(?:my|the|our)(?:\\s+(?:money|rent|cash|bill|rest|car))?$`, 'i');
/** "He", "them": whoever has something open. */
export const PRONOUN = /^(?:he|she|they|him|her|them|hy|sy|hulle|hom|haar)$/i;
/** Whether this can be somebody at all: "sam" and "my brother", but not "yesterday". */
export const canBeName = said => Boolean(said) && !NO_PERSON.test(said) && !PRONOUN.test(said) && !IS_SENTENCE.test(said);
// "Sam he paid", "Sam still owes": more than a name.
const IS_SENTENCE = /\s(?:he|she|they|i|we|hy|sy|hulle|paid|pays|owes?|owed|gave|gives|sent|got|bought|took|has|had|have|is|are|was|were|will|must|already|still)(?:\s|$)/i;

/** Someone they share a home with, said without a name: "my wife". */
export const PARTNER = /^(?:(?:my|the|our)\s+)?(?:partner|wife|husband|hubby|spouse|girlfriend|boyfriend|fianc[ée]e?|housemate|flatmate|roommate|other half|better half|vrou|man|maat)$/i;
export const EVERYONE = /^(?:every(?:one|body)|each\s+of\s+us|we\s+each|each\s+person|(?:all|both)\s+of\s+us|us(?:\s+(?:all|both))?|(?:we\s+)?all|the\s+(?:others?|rest|family|house|household)|(?:my|our)\s+(?:family|house|household))$/i;
/** Someone who needs no name to be known: "my brother", "mom". */
export const RELATIVE = /^(?:(?:my|our)\s+)?(?:(?:big|little|small|older|younger|best|late|step)[\s-]?)*(?:mo?m(?:my)?|mum(?:my)?|mother|mama|dad(?:dy)?|father|papa|parents|brother|bro|boet(?:ie)?|broer|bhuti|sister|sis(?:i|sy)?|suster|son|daughter|seun|dogter|friends?|mate|buddy|vriend(?:in)?|colleague|cousin|aunt(?:y|ie)?|uncle|oom|tannie|malume|gran(?:ny|dma|dpa|ddad|dmother|dfather)?|ouma|oupa|gogo|mkhulu|neighbou?r|nephew|niece|(?:mother|father|brother|sister)[\s-]in[\s-]law)$/i;

// They pay what is theirs to pay, and never lunch for somebody else.
const PAYS_THEIRS = /^(?:(?:my|the|our)\s+)?(?:kids?|child(?:ren)?|bab(?:y|ies)|toddlers?|kinders?|family|house(?:hold)?|dogs?|cats?|pets?|tenants?|lodgers?|boarders?|huurders?|clients?|customers?|buyers?|kli[eë]nte?|boss|employer|work|company|office|job|insurance|insurer|medical\s+aid|bank|school|sars|government)$/i;
// "Monthly", "term": words around a payment.
const NO_PAYER = /ly$|^(?:car|vehicle|student|study|personal|term|month|week|year|debit|order|invoice|bill|account|delivery|online|instal?ment|payment|late|early|first|second|final|fnb|absa|capitec|nedbank|tyme\w*|investec|discovery|standard bank|bidvest)\b/i;

/** Whether somebody with this name can have paid for them: no shop, no way of paying, no day, and nobody who pays rent. */
export const canPayForMe = (name, today) => canBeName(name) && !PAYS_THEIRS.test(name) && !NO_PAYER.test(name) && !findMerchant(name, { isName: true })
  && !paymentMethod(name.replace(/^(?:my|the|our)\s+/i, '')) && !monthNumber(name) && Boolean(extractDate(name, today).rest);

/** A name the way it is said in a sentence: "Sam", but "my brother". */
export const inSentence = name => (/^(?:my|the|our)\s/i.test(name) ? name.toLowerCase() : name.charAt(0).toUpperCase() + name.slice(1));

/** A rule for the whole message, in which a name can have any letter. */
export const people = (pattern, handler) => [new RegExp(`^${pattern}$`, 'iu'), handler];

export const SUM = '([^\\s\\d]*\\d\\S*(?:\\s\\d{3})*(?:\\s(?:rands?|usd|eur|gbp|dollars?|euros?|pounds?))?)';
/** For a list of words: a sum that is taken word by word. "1 500 500" can be cut up in one way only, so that a long row of them is not slow to read. */
export const SUM_WORD = '(?:[^\\s\\d]*\\d\\S*|rands?|usd|eur|gbp|dollars?|euros?|pounds?)';
export const I = '(?:(?:i|we)\\s+)?(?:(?:have|had|just|also|already|then|still|finally)\\s+)*';
export const THEY = `${PERSON}\\s+(?:(?:has|have|still|also|just|already|finally|now|only|eventually)\\s+)*`;
const EVERY_SO_OFTEN = '(?:(?:a|per|each|every)\\s+(?:day|week|month)|monthly|weekly|p\\.?\\s?m\\.?)';
/** "… and pay 350 a month", "… but he wants 900 interest": said about a debt, and nothing by itself. */
export const ABOUT_A_DEBT = new RegExp(`^(?:(?:i|we|he|she|they|it)\\s+)?(?:(?:now|must|have\\s+to|has\\s+to|will|still|also|only)\\s+)*(?:pay(?:s|ing)?\\s+(?:(?:him|her|them|it|off|back|me|us)\\s+)*\\S*\\d\\S*\\s+${EVERY_SO_OFTEN}`
  + '(?:\\s+(?:back|off|now|(?:on|for)\\s+(?:it|that)|for\\s+(?:the\\s+next\\s+)?\\d+\\s+(?:weeks|months|years?)|(?:until|till)\\s.*))*[\\s.!)]*'
  + '|(?:(?:wants?|charges?|asks?(?:\\s+for)?|adds?|takes?)\\s.*\\b(?:interest|rente)|(?:(?:with|at)\\s+)?\\S*\\d\\S*\\s?(?:%\\s*)?(?:in\\s+)?(?:interest|rente))(?!\\p{L}).*)$', 'iu');
const SENT = "transferred|eft(?:'?d|ed)?|e-?wallet(?:ed|'?d)?|cash\\s?sen[dt]|payshap(?:ped)?";
/** How money changes hands. */
export const PAID = `(?:paid|repaid|gave|sent|returned|brought|dropped|${SENT})`;
