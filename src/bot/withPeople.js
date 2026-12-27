// Who shares a bill, the way people say it: "Sam and I split it", "split with Sam and Kim 200 each", "split with Sam (200)".
// The same in the words that the rest of the bot reads: "split with Sam 200 and Kim 200".

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { canBeName } from './names.js';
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

const WAYS = [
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
  asRule(`^(\\D*\\p{L}\\D*\\s${A_SUM}(?:\\s[^\\d,.;]+)?)[\\s,.;]+${POLITE}${SPLIT}\\s+${THE_BILL}(?:\\s+(?:${EVENLY}|please))*$`, (_, front) => (/\s(?:with|between)\s/i.test(front) ? null : `split ${front}`)),
  asRule(`^(\\D*\\p{L}\\D*\\s${A_SUM})[\\s,.;]+(?:(?:we|i)\\s+)?${SPLIT}(?:\\s+(?:${EVENLY}|please))*$`, (_, front) => `split ${front}`),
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
const HAS_CUE = new RegExp(`\\b(?:${SPLIT}|half|halves|dutch|fifty|50|${EACH})\\b`, 'i');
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
