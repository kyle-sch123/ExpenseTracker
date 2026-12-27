// Who shares a bill, the way people say it: "Sam and I split it", "split with Sam and Kim 200 each", "split with Sam (200)".
// The same in the words that the rest of the bot reads: "split with Sam 200 and Kim 200".

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { PERSON, canBeName } from './names.js';
import { paymentMethod } from './quickAdd.js';

const A_SUM = '(?:(?:r|us\\$|n\\$|[$€£])\\s?)?\\d[\\d.,]*(?:\\s\\d{3}(?!\\d))*';
const EACH = '(?:each|a\\s?piece|pp|p\\/p|per\\s+(?:person|head))';
const SPLIT = '(?:split|shared?|halved)';
const THE_BILL = '(?:it|that|this|the\\s+(?:bill|costs?))';
const BETWEEN = '(?:between|among(?:st)?)';
const EVENLY = '(?:equally|evenly|fifty[\\s-]fifty|50\\s?[/-]\\s?50|between\\s+us)';
const POLITE = '(?:(?:and|we|i|please|let\'?s)\\s+)*';
const FRONT = '((?:.*?[\\s,.;](?![\\s,.;])(?<=\\d.*))?)'; // the expense, when it is in the same message
const AND = /\s*,\s*(?:(?:and|&|en)\s+)?|\s+(?:and|&|en)\s+/iu;
const IS_ME = /^(?:me|myself|i|us|mine|ek)$/i;

const NOBODY = /^(?:work|there|here|online|back|(?:dai|week|month|quarter|year)ly|annually|(?:every|per|a)\s.*)$/i;
/** "Uber 200 home, Sam and I split it", "dinner 640 card, …": what stands between the amount and the names is no name. */
const isSomeone = word => canBeName(word) && !NOBODY.test(word) && !paymentMethod(word) && !matchCategory(word) && !findMerchant(word, { isName: true });
const listed = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
const asRule = (pattern, say) => [new RegExp(pattern, 'iu'), say];

/** The others in "Sam, Kim and I". What is no name at the start belongs to the expense in front. Null when these are no people. */
function peopleIn(front, list) {
  const words = list.trim().split(AND).filter(Boolean);
  const others = words.filter(word => !IS_ME.test(word));
  let before = front.replace(/[\s,.;]+$/, '');
  while (before && others.length && !isSomeone(others[0])) before += ` ${others.shift()}`;
  if (!others.length || !others.every(name => isSomeone(name) && name.split(/\s+/).length <= 3)) return null;
  return { before, others: listed(others), isUs: words.some(word => IS_ME.test(word)) };
}
const splitWith = said => said && `${said.before ? `${said.before}, ` : ''}split with ${said.others}`;
/** "Sam and I": one of them is whoever writes. */
const usTogether = (front, list) => [peopleIn(front, list)].filter(said => said?.isUs).map(splitWith)[0];

const COUNT = '(\\d{1,2})';
const OF_US = '\\s+(?:of\\s+us|people|persons|friends|mates|guys|girls)';
const FRIENDS = '\\s+(?:(?:other|of\\s+my|my)\\s+)?(?:friends|mates|others|people|persons|colleagues|guys|girls)';
const TOGETHER = `(?:(?:we|all|both|each|just|then|so|and)\\s+)*${SPLIT}(?:\\s+${THE_BILL})?(?:\\s+(?:${EVENLY}|please))*`;
const inWays = (front, count) => (count > 1 ? `${front}split it ${count} ways` : null);

// "She pays me back", "he'll give it back on friday", "sy betaal my terug"
const PAYS_ME = "(?:(?:he|she|they)(?:['’](?:ll|s|re)|\\s+(?:will|must|should|is|are|has\\s+to|have\\s+to|going\\s+to|gonna|still|also|said))*\\s+(?:(?:pays?|paying|owes?|refunds?|refunding|reimburses?)\\s+(?:me|us)|(?:pays?|paying|gives?|giving)\\s+(?:me\\s+|us\\s+)?(?:it\\s+|that\\s+)?back)"
  + '|(?:hy|sy|hulle)\\s+(?:(?:sal|gaan|moet)\\s+)?(?:betaal|skuld)\\s+(?:my|ons))';
const LATER = '(?:\\s+(?:on|at|by|next|this|tomorrow|tonight|today|later|soon|when|after|before|once|month)\\b[^\\d]*(?:\\d{1,2}(?:st|nd|rd|th))?)?';

// "It was 50, split it" is a correction, and then a split.
const IS_ABOUT_LAST = /^(?:it|that|they|this|total|actually|no)\b/i;

const WAYS = [
  // "Half was hers"
  asRule(`^(half|(?:a|one)\\s+(?:third|quarter|fifth)|\\d{1,2}\\s?%|(?:r\\s?)?\\d[\\d.,]*)(?:\\s+of\\s+(?:it|that|this))?\\s+(?:is|was)\\s+(?:for\\s+)?(?:his|hers|theirs|him|her|them)$`, (_, part) => `their part is ${part}`),
  // "Uber 312 claim"
  asRule(`^(.*\\p{L}.*\\d\\S*)\\s+(?:(?:(?:i|we)\\s+)?(?:must|will|can|to)\\s+)?claim(?:\\s+(?:it|this|that))?(?:\\s+back)?$`, (_, front) => `${front.replace(/[,;.]+$/, '')}, claim it`),
  // "Dischem 312 for my mom, she pays me back"
  asRule(`^((?:.*?\\s)?(?:for|vir)\\s+)${PERSON}(\\s+${A_SUM})?[\\s,.;-]+(?:(?:and|but|en|maar)\\s+)?${PAYS_ME}(?:\\s+(?:for\\s+)?(?:it|that|this|the\\s+money|all(?:\\s+of\\s+it)?|everything))?(?:\\s+(${A_SUM})(?:\\s+of\\s+it)?)?(?:\\s+(?:back|terug))?(?:\\s+(?:for\\s+)?(?:it|that|this))?${LATER}$`,
    (_, front, who, sum = '', part = '') => (canBeName(who.replace(/^(?:my|the|our)\s+/i, '')) ? `${front}${who}${sum.replace(/[.,]+$/, '')}, claim ${part && `${part.replace(/[.,]+$/, '')} `}from ${who}` : null)),
  // "Pub 480, me and 3 friends split it", "there were 4 of us so we split it", "the 4 of us shared it", "split it between 4 of us"
  asRule(`^${FRONT}(?:me|i|myself)\\s+(?:and|&|\\+)\\s+${COUNT}${FRIENDS}\\s+${TOGETHER}$`, (_, front, count) => inWays(front, Number(count) + 1)),
  asRule(`^${FRONT}${COUNT}${FRIENDS}\\s+(?:and|&|\\+)\\s+(?:me|i|myself)\\s+${TOGETHER}$`, (_, front, count) => inWays(front, Number(count) + 1)),
  asRule(`^${FRONT}(?:and\\s+)?(?:(?:there|we)\\s+(?:were|are)|(?:it|there|we)\\s+was(?=\\s+\\d+${OF_US}))\\s+${COUNT}(?:${OF_US})?(?:\\s*[,.;]\\s*|\\s+)(?:(?:so|and|then|we|i|please|let'?s|must)\\s+)*${TOGETHER}$`, (_, front, count) => inWays(front, count)),
  asRule(`^${FRONT}(?<!\\b(?:and|&)\\s+)(?:the\\s+)?${COUNT}${OF_US}\\s+${TOGETHER}$`, (_, front, count) => inWays(front, count)),
  asRule(`^${FRONT}${POLITE}${SPLIT}\\s+(?:${THE_BILL}\\s+)?(?:between|by|among(?:st)?)\\s+(?:the\\s+)?${COUNT}(?:${OF_US})?$`, (_, front, count) => inWays(front, count)),
  // "4 of us shared an uber 120", "me and 3 friends split the uber 120"
  asRule(`^(?:the\\s+)?${COUNT}${OF_US}\\s+(?:(?:we|all|both|each)\\s+)*${SPLIT}\\s+(\\p{L}[^\\d]*\\s${A_SUM})$`, (_, count, what) => (count > 1 ? `split ${what} ${count} ways` : null)),
  asRule(`^(?:me|i|myself)\\s+(?:and|&|\\+)\\s+${COUNT}${FRIENDS}\\s+(?:(?:we|all|both|each)\\s+)*${SPLIT}\\s+(\\p{L}[^\\d]*\\s${A_SUM})$`, (_, count, what) => `split ${what} ${Number(count) + 1} ways`),
  // "Cleaner 300, we all share it", "rent 8500 on the 1st every month, we split it"
  asRule(`^(.*\\d.*?)[\\s,.;]+(?:(?:which|and|that)\\s+)?(?:we\\s+all\\s+${SPLIT}(?:\\s+${THE_BILL})?|(?:${SPLIT})\\s+(?:${THE_BILL}\\s+)?(?:by|between|among(?:st)?|with)\\s+(?:all(?:\\s+of\\s+us)?|us\\s+all|every(?:one|body)))(?:\\s+${EVENLY})?$`, (_, front) => `${front}, split with everyone`),
  asRule(`^(.*\\d.*\\b(?:every|each|monthly|weekly|a\\s+(?:week|month))\\b.*?)[\\s,.;]+(?:(?:which\\s+|and\\s+)?we\\s+(?:both\\s+)?)?${SPLIT}(?:\\s+${THE_BILL})?(?:\\s+${EVENLY})?$`, (_, front) => (/\b(?:i|me|ek|and)$/i.test(front) ? null : `${front}, split with everyone`)),
  asRule(`^we\\s+all\\s+${SPLIT}(?:\\s+${THE_BILL})?(?:\\s+${EVENLY})?$`, () => 'split with everyone'),
  // "Lunch 240 with Sipho and Thabo, split 3 ways"
  asRule(`^(.*\\d\\S*)\\s+with\\s+([^\\d.;]+?)[\\s,.;]+${POLITE}${SPLIT}\\s+(?:${THE_BILL}\\s+)?(\\d{1,2})\\s*ways?$`, (_, front, list, ways) => {
    const said = peopleIn(front, list);
    return said && `${said.before}, split ${ways} ways with ${said.others}`;
  }),
  // "Shared an uber with Lerato, 90 total"
  asRule(`^(?:(?:i|we)\\s+)?(${SPLIT})\\s+(\\p{L}[^\\d,.;]*?)\\s+with\\s+([^\\d.;]+?)(?:\\s*,\\s*|\\s+)(?:(?:it\\s+was|that\\s+was|total(?:\\s+of)?|altogether|came\\s+to)\\s+)?(${A_SUM})(?:\\s+(?:in\\s+)?total|\\s+altogether|\\s+in\\s+all)?$`, (found, split, what, list, sum) => {
    const said = /\btotal|altogether|in all|it was|that was|came to/i.test(found) && !/^(?:it|that|this|the bill)$/i.test(what) && peopleIn('', list);
    return said ? `split ${what} ${sum} with ${said.others}` : null;
  }),
  // "Dinner 640, Sam and I split it", "Sam, Kim and I went halves"
  asRule(`^${FRONT}([^\\d.;]+?)\\s+(?:(?:both|all)\\s+)*(?:${SPLIT}(?:\\s+${THE_BILL})?|went\\s+(?:halves|dutch|fifty[\\s-]fifty|50\\s?[/-]\\s?50)(?:\\s+on\\s+${THE_BILL})?)(?:\\s+${EVENLY})?$`, (_, front, list) => usTogether(front, list)),
  // "We split it, Sam and I"
  asRule(`^${FRONT}we\\s+${SPLIT}\\s+${THE_BILL}[\\s,]+([^\\d.;]+)$`, (_, front, list) => usTogether(front, list)),
  // "Dinner 640 half Sam half me"
  asRule(`^(.*\\d.*?)[\\s,]+half\\s+([^\\d,]+?)[\\s,]+(?:and\\s+)?half\\s+([^\\d,]+)$`, (_, front, one, other) => usTogether(front, `${one}, ${other}`)),
  // "I split it with Sam", "Sam split it with me"
  asRule(`^(?:i|we)\\s+(${SPLIT}\\s+(?:${THE_BILL}\\s+)?(?:with\\s.*|\\d{1,2}\\s*ways?))$`, (_, split) => split),
  asRule(`^${FRONT}([^\\d.;]+?)\\s+${SPLIT}\\s+(?:${THE_BILL}\\s+)?with\\s+me$`, (_, front, list) => usTogether(front, `${list}, me`)),
  asRule(`^([^\\d,.;]+?)\\s+(${SPLIT})\\s+([^\\d,.;]+\\s${A_SUM})\\s+with\\s+me$`, (_, name, split, what) => (isSomeone(name) ? `${split} ${what} with ${name}` : null)),
  // "Sam and I split the uber 200 and dinner 640"
  asRule(`^([^\\d.;]+?)\\s+(?:(?:both|all)\\s+)*(${SPLIT})\\s+([^\\d]+\\d.*)$`, (_, list, split, what) => {
    const said = what.match(/\d[\d.,]*/g).length > 1 && !/\s(?:with|between)\s/i.test(what) && peopleIn('', list);
    return said?.isUs ? `${split} ${what} with ${said.others}` : null;
  }),
  // "Drinks 200 for me and Sam, we split it", "lunch with Sam 200, split it"
  asRule(`^(.*\\d\\S*)\\s+(?:for|with|between)\\s+([^\\d.;]+?)[\\s,.;]+${POLITE}${SPLIT}(?:\\s+${THE_BILL})?(?:\\s+(?:${EVENLY}|please))*$`, (_, front, list) => splitWith(peopleIn(front, list))),
  asRule(`^([^\\d,.;]+?)\\s+with\\s+([^\\d.;]+?)\\s+(${A_SUM})[\\s,.;]+${POLITE}${SPLIT}(?:\\s+${THE_BILL})?(?:\\s+(?:${EVENLY}|please))*$`, (_, what, list, sum) => {
    const said = peopleIn('', list);
    return said && `${what} ${sum}, split with ${said.others}`;
  }),
  asRule(`^(.*\\d.*?[\\s,.;]+)${POLITE}(${SPLIT})\\s+${THE_BILL}\\s+(\\d{1,2}\\s*ways?)$`, (_, front, split, ways) => `${front}${split} ${ways}`),
  // "Dinner 640, split it", "dinner 640 split": who with is asked. "45 banana split" is something to eat.
  asRule(`^(\\D*\\p{L}\\D*\\s${A_SUM}(?:\\s[^\\d,.;]+)?)[\\s,.;]+${POLITE}${SPLIT}\\s+${THE_BILL}(?:\\s+(?:${EVENLY}|please))*$`, (_, front) => (/\s(?:with|between)\s/i.test(front) || IS_ABOUT_LAST.test(front) ? null : `split ${front}`)),
  asRule(`^(\\D*\\p{L}\\D*\\s${A_SUM})[\\s,.;]+(?:(?:we|i)\\s+)?${SPLIT}(?:\\s+(?:${EVENLY}|please))*$`, (_, front) => (IS_ABOUT_LAST.test(front) ? null : `split ${front}`)),
  // "Sam and Kim pay 200 each"
  asRule(`^${FRONT}(\\p{L}[^\\d,]*?\\s(?:and|&|en)\\s+[^\\d,\\s]+)\\s+(?:(?:will|must|should|both|each|still)\\s+)*pay\\s+(?:me\\s+)?(?:back\\s+)?(${A_SUM})\\s*${EACH}$`, (_, front, names, sum) => `${front}${names} owe me ${sum} each`),
  // "Dinner 640 with Sam and Kim 200 each", "dinner 640 split 200 each with Sam and Kim"
  asRule(`^(?!.*\\b${SPLIT}\\b)(.*\\p{L}.*\\s\\S*\\d\\S*)[\\s,]+(with\\s+\\p{L}[^\\d]*\\s${A_SUM}\\s*${EACH})$`, (_, front, people) => `${front} split ${people}`),
  asRule(`^(.*\\b${SPLIT})(?:\\s+${THE_BILL})?\\s+(${A_SUM})\\s*${EACH}\\s+(with\\s+\\p{L}[^\\d]*)$`, (_, split, sum, people) => `${split} ${people} ${sum} each`),
];

const WITH = new RegExp(`^((?:.*\\d.*?[\\s,]+)?${POLITE}${SPLIT}\\s+(?:(?:${THE_BILL}|(?:\\p{L}[^\\d,]*\\s)?${A_SUM})\\s+)?(?:with|${BETWEEN})\\s+)(\\p{L}.*)$`, 'iu');
const AFTER_EXPENSE = new RegExp(`^(.*\\d.*?)([\\s,]+(?:(?:and|we|i)\\s+)*${SPLIT}\\s.*)$`, 'iu');
const WHAT_THEY_PAY = new RegExp(`\\s*\\(\\s*(${A_SUM}(?:\\s*${EACH})?)\\s*\\)`, 'giu');
const HAS_SUM = new RegExp(`^[^\\d]+?\\s(?:${A_SUM})`, 'iu');
const REMARK = /\s*\(([^()]*\p{L}[^()]*)\)/gu;
const SAME_FOR_EACH = [
  new RegExp(`^([^\\d]+?)[\\s,]+(?:(?:at|for|(?:they\\s+)?(?:(?:must|will|each|both|all)\\s+)*(?:pay|owe)(?:\\s+me)?)\\s+)?(${A_SUM})\\s*${EACH}(?:\\s+([^\\d,]+))?(,\\s.*)?$`, 'iu'),
  new RegExp(`^([^\\d]+?)[\\s,]+(?:they\\s+)?each(?:\\s+(?:pays?|owes?)(?:\\s+me)?)?\\s+(${A_SUM})(?:\\s+([^\\d,]+))?(,\\s.*)?$`, 'iu'),
];
// A first look, which costs nothing. In a very long text the rest would take seconds.
const HAS_CUE = new RegExp(`\\b(?:${SPLIT}|half|halves|dutch|fifty|50|${EACH})\\b|\\b(?:for|vir)\\s.*\\s(?:he|she|they|hy|sy|hulle)\\b|\\d.*\\s(?:claim|was|is)\\b`, 'i');
const MOST = 300;
const FIRST_ME = /^(?:me|myself|us)(?:\s*,\s*|\s+(?:and|&|en)\s+)/i;

/**
 * @param {string} typed - one line
 * @returns {string} the same text when nobody shares anything, or when it is plain already
 */
export function withPeople(typed) {
  if (typed.length > MOST || !HAS_CUE.test(typed)) return typed;
  let text = typed;
  for (const [pattern, say] of WAYS) {
    const said = text.match(pattern);
    text = (said && say(...said)) || text;
  }
  const [, split, said] = text.match(WITH) || [];
  if (!said) return text;
  const people = said.replace(WHAT_THEY_PAY, ' $1').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const [, what, how] = split.match(AFTER_EXPENSE) || [null, '', split];
  // "Split with Sam (birthday)" after "dinner 640" is a remark about the dinner.
  const remarks = what ? [...people.matchAll(REMARK)].map(([, remark]) => ` (${remark})`).join('') : '';
  const byName = how.replace(new RegExp(`\\b${BETWEEN}\\s+$`, 'i'), 'with ');
  const [, names, sum, rest, more = ''] = SAME_FOR_EACH.map(pattern => people.replace(REMARK, '').match(pattern)).find(Boolean) || [];
  const all = names?.split(AND).filter(name => name && !IS_ME.test(name)) || [];
  if (all.length) return `${what}${rest ? ` ${rest}` : ''}${remarks}${byName}${listed(all.map(name => `${name} ${sum}`))}${more}`;
  if (byName !== how) {
    // "Split between Sam 200 and Kim 150", and "split between Sam and Kim" about the expense before it
    if (HAS_SUM.test(people)) return `${what}${remarks}${byName}${people.replace(REMARK, '').replace(FIRST_ME, '')}`;
    if (!what && !/\d/.test(text) && !people.split(AND).some(name => IS_ME.test(name))) return `${byName}${people}`;
  }
  return remarks || people !== said ? `${what}${remarks}${how}${what ? people.replace(REMARK, '') : people}` : text;
}
