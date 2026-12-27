// How people say that they put money away for something they save up for. Pure functions, and no other
// part of the bot: clauses.js and commands.js both read with them.

import { normalizeMerchant } from '../config/merchants.js';

const SUM = '(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s+(?:usd|eur|gbp|euros?|dollars?|pounds?|rand))?)';
const I_PUT = '(?:(?:i|we)\\s+)?(?:(?:have|just|also)\\s+)*(?:(?:puts?|added?|transfer(?:red)?|moved?|sent|send|paid|pay|deposit(?:ed)?|sav(?:e|ed|ing))\\s+)?';
const TOO = '(?:\\s+(?:too|also|as\\s+well|again|today|please|this\\s+month))*[.!]*';
const JAR = '(?:\\s+(?:savings?|fund|goal|pot|jar))';
const NAME = '([^\\d\\n,;]{2,60}?)';

// [pattern, which part is the amount, which is the name]
const PUT_AWAY = [
  [new RegExp(`^${I_PUT}(?:(?:another|an?\\s+extra)\\s+)?${SUM}(?:\\s+(?:more|extra))?\\s+(?:in|into|onto|to|towards?)\\s+${NAME}${TOO}$`, 'iu'), 1, 2],
  [new RegExp(`^${I_PUT}(?:another|an?\\s+extra)\\s+${SUM}\\s+for\\s+${NAME}${TOO}$`, 'iu'), 1, 2],
  [new RegExp(`^${I_PUT}${SUM}\\s+(?:more|extra)\\s+for\\s+${NAME}${TOO}$`, 'iu'), 1, 2],
  [new RegExp(`^${NAME.replace('?)', `?${JAR})`)}\\s+${SUM}${TOO}$`, 'iu'), 2, 1],
  [new RegExp(`^${SUM}\\s+${NAME.replace('?)', `?${JAR})`)}${TOO}$`, 'iu'), 1, 2],
];
const FOR_IT = new RegExp(`^${SUM}\\s+for\\s+${NAME}${TOO}$`, 'iu');

/** What a goal is called, to compare: "my Bali fund" as "bali". */
export const goalKey = said => normalizeMerchant(said.trim().replace(/^(?:for\s+)?(?:(?:my|the|our|a)\s+)?/i, '').replace(new RegExp(`${JAR}$`, 'i'), ''));

/**
 * "1000 into the Bali fund", "holiday fund 500", "another 500 for the holiday".
 * @returns {{ sum: string, name: string, isSure: boolean }|null} isSure: not with "500 for the holiday", which may have been spent on it. Only true when there is a goal called that
 */
export function readPutAway(text) {
  for (const [pattern, sum, name] of PUT_AWAY) {
    const m = text.match(pattern);
    if (m && goalKey(m[name])) return { sum: m[sum], name: m[name], isSure: true };
  }
  const m = text.match(FOR_IT);
  return m && goalKey(m[2]) ? { sum: m[1], name: m[2], isSure: false } : null;
}
