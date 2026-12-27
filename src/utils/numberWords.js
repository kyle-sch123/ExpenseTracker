// Amounts that are said or typed in words: "lent Sam two hundred", "lunch one fifty",
// "couch 2 grand". Every rule after this reads digits only.

import { parseNumber } from './money.js';

const UNITS = new Map([
  'one|een', 'two|twee', 'three|drie', 'four|vier', 'five|vyf', 'six|ses', 'seven|sewe', 'eight|agt', 'nine|nege', 'ten|tien', 'eleven|elf', 'twelve|twaalf',
  'thirteen|dertien', 'fourteen|veertien', 'fifteen|vyftien', 'sixteen|sestien', 'seventeen|sewentien', 'eighteen|agtien', 'nineteen|negentien',
].flatMap((words, i) => words.split('|').map(word => [word, i + 1])));
const TENS = new Map([
  'twenty|twintig', 'thirty|dertig', 'forty|fourty|veertig', 'fifty|vyftig', 'sixty|sestig', 'seventy|sewentig', 'eighty|tagtig', 'ninety|negentig',
].flatMap((words, i) => words.split('|').map(word => [word, (i + 2) * 10])));
const HUNDRED = /^(?:hundred|honderd)$/;
const THOUSAND = /^(?:thousand|duisend|grand)$/;
const MILLION = /^(?:million|miljoen|mil)$/;

const WORD = [...UNITS.keys(), ...TENS.keys(), 'hundred', 'honderd', 'thousand', 'duisend', 'grand', 'million', 'miljoen'].join('|');
const DIGITS = '\\d{1,3}(?:[.,]\\d{1,3})?';
const BIG = 'hundred|honderd|thousand|duisend|grand|million|miljoen|mil';
const RUN = new RegExp(`(?<![\\p{L}\\d.,-])(?:(?:a|an|${DIGITS})\\s+(?=(?:${BIG})\\b))?(?:${WORD}|mil)(?:(?:\\s+(?:and|en)\\s+|[\\s-]+)(?:${WORD}))*(?![\\p{L}\\d])`, 'giu');
const MONEY = /^\s*(?:rands?|bucks|zar|dollars?|euros?|pounds?|cents?|km|kms|kilomet\w+|per\s?cent)\b/i;
const VAGUE = /\b(?:few|half|halwe|couple(?:\s+of)?|paar|several|some|many|and\s+a\s+quarter)\s*$/i; // "a few hundred", "eight and a half thousand"
// What can come behind an amount. Behind the name of a place or a thing there is another word: "Fifty Shades 200".
const GOES_ON = /^\s*(?:$|[,.;!?\n)]|(?:for|on|to|from|at|with|and|en|vir|van|by|in|each|cash|card|back|yesterday|today|vandag|gister|more|less|extra|tip|off|split)\b)/i;

// "Two tickets for the rugby at 350 each": how many, in front of the price of one.
const PER_PIECE = /^\s+\p{L}[^,;\n\d]*\s(?:r\s?)?\d[\d.,]*\s*(?:rands?\s+)?(?:each|apiece|a\s+piece|elk)\b/iu;

// "There were four of us", "me and three friends", "split it five ways"
const HOW_MANY = /^\s+(?:of\s+us|(?:other\s+)?(?:people|persons|friends|mates|others|colleagues)|ways?)\b/i;

/** What the words of one run come to, or null when they are no single number: "two three". */
function valueOf(words) {
  let [total, part, last] = [0, 0, Infinity]; // last: how big the word before was, so that "five twenty" is no 25
  for (const word of words) {
    if (/^(?:and|en)$/.test(word)) continue;
    if (/^an?$/.test(word)) { part = 1; continue; }
    if (/^\d/.test(word)) { part = Number(word.replace(',', '.')); continue; }
    if (MILLION.test(word)) { total = (total + (part || 1)) * 1e6; [part, last] = [0, 1e6]; continue; }
    if (THOUSAND.test(word)) { total += (part || 1) * 1000; [part, last] = [0, 1000]; continue; }
    if (HUNDRED.test(word)) { part = (part || 1) * 100; last = 100; continue; }
    const value = TENS.get(word) ?? UNITS.get(word);
    const isTens = TENS.has(word);
    if (isTens && last < 10 && part && part % 100 < 10 && words.includes('en')) part += value; // "vyf en twintig"
    else if (isTens && last < 10 && part < 10) part = part * 100 + value; // "one fifty"
    else if (last <= (isTens ? 90 : 9) || (last < 20 && last > 9)) return null;
    else part += value;
    last = value;
  }
  return total + part;
}

/** Every number in a text, in digits or in words: 60 and 45 in "it was sixty, not 45". */
export const numbersIn = text => [
  ...(text.match(/\d[\d.,]*(?:\s\d{3}(?!\d))*(?:\s?k\b)?/gi) || []).map(n => parseNumber(n.replace(/[.,]+$/, ''))),
  ...(text.match(RUN) || []).map(run => valueOf(run.toLowerCase().split(/[\s-]+/))),
].filter(n => n !== null);

/**
 * The amounts in words as digits. A number that is more likely a part of a name stays: "Three Ships 200".
 * @param {string} text
 */
export function wordsToDigits(text) {
  return text.replace(RUN, (run, at) => {
    const words = run.toLowerCase().split(/[\s-]+/);
    const value = valueOf(words);
    const [before, after] = [text.slice(0, at), text.slice(at + run.length)];
    if (value === null || VAGUE.test(before) || /\d\s*$/.test(before) || /^\s*\d/.test(after)) return run;
    const isBig = words.some(word => HUNDRED.test(word) || THOUSAND.test(word) || MILLION.test(word));
    // "Thousand Hills 300", "the Grand Hotel 900": there is no number in front of these.
    const isName = (isBig && /^\s+west\b/i.test(after) && words.at(-1) === 'grand') || isBig && !words.some(word => /^\d/.test(word) || UNITS.has(word) || TENS.has(word)) && (words.at(-1) === 'grand' ? words.length < 2 : !GOES_ON.test(after));
    if (MONEY.test(after) || (isBig && !isName) || (value <= 12 && (PER_PIECE.test(after) || (value > 1 && HOW_MANY.test(after))))) return `${value}`;
    // "Coffee forty five", "lunch fifteen": the only amount there is. "Dinner for two" has none.
    const isOnly = !/\d/.test(text) && value >= 10;
    return isOnly && GOES_ON.test(after) ? `${value}` : run;
  });
}
