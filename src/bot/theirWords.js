// Gemini says what somebody wants in the sentences of the bot (config/phrases.js), and our own rules carry that out.
// This checks that it holds nothing they did not say themselves: an amount that was made up, or a name from an
// example. Pure functions.

import { EXAMPLE_NAMES, PHRASES } from '../config/phrases.js';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES } from '../config/categories.js';
import { numbersIn } from '../utils/numberWords.js';

const wordsIn = text => (text.toLowerCase().match(/\p{L}[\p{L}\p{M}'’-]*/gu) || []).map(word => word.replace(/['’]s?$/, ''));

// Words of the bot itself. The names in its examples are not among them.
const OWN_WORDS = new Set([
  ...PHRASES.flatMap(([, sentences]) => sentences).flatMap(wordsIn).filter(word => !EXAMPLE_NAMES.includes(word)),
  ...[...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES].flatMap(c => wordsIn(`${c.key} ${c.label}`)),
  ...wordsIn('a an the my our me i we it this that these is are was were be at by in on of off for from to with and or not no all both one last first next'),
  ...wordsIn('today yesterday tomorrow monday tuesday wednesday thursday friday saturday sunday week month year day days weekly monthly yearly every each'),
  ...wordsIn('january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec'),
  ...wordsIn('rand rands card credit debit cash eft online account expense expenses income bill bills budget paid owes owe owed back business personal shop store name amount date note'),
]);

/** "Groceries" and "grocery", "taxis" and "taxi". */
const isAlike = (one, other) => one === other || (Math.min(one.length, other.length) >= 4 && one.slice(0, 4) === other.slice(0, 4));

/**
 * Whether every amount and name in what Gemini says comes from what they typed or said.
 * @param {{ name: string }[]} [custom] - their own categories
 */
export function isWhatTheySaid(said, typed, custom = []) {
  const numbers = numbersIn(typed);
  const words = [...wordsIn(typed), ...custom.flatMap(c => wordsIn(c.name))];
  return numbersIn(said).every(n => numbers.includes(n)) && wordsIn(said).every(word => OWN_WORDS.has(word) || words.some(one => isAlike(one, word)));
}

// "Lent Sam 200" → somebody, some amount, and whatever follows.
const SHAPES = PHRASES.flatMap(([, sentences]) => sentences).map(sentence => new RegExp(`^${sentence.split(' ')
  .map(word => (/\d/.test(word) ? '\\S*\\d\\S*' : EXAMPLE_NAMES.includes(word.toLowerCase()) ? '.+' : word)).join('\\s+')}(?:\\s.+)?$`, 'i'));
/** Whether it has the form of a sentence on the list. */
export const isPhrase = said => SHAPES.some(shape => shape.test(said));

/** What cannot be taken back, or is about more than one thing: they get to see it first. */
export const needsYes = said => /^(?:leave|join|reset|forget|stop$)|\b(?:my\s+data|everything|new\s+link)\b|\ball\s+(?:my|the|of)\b|\b(?:remove|kick|invite)\b.*\bhousehold\b/im.test(said);
