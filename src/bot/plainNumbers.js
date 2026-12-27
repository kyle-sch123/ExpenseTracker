// How people write what something cost: "petrol 600 at 23.45 per litre", "lunch 85 each for 4", "groceries 350 + 120",
// "coffee 45 and muffin 30 so 75 altogether". The same in the form that quickAdd.js reads. Only what is clear from its shape.

import { parseNumber, round2 } from '../utils/money.js';

const MARK = '(?:(?:r|us\\$|n\\$|[$€£])\\s?)?';
const N = `${MARK}\\d+(?:[.,]\\d+)*(?:\\s\\d{3}(?!\\d))*k?(?:\\s(?:rands?|bucks))?`;
const END = '(?![\\p{L}\\d])';
export const valueOf = said => parseNumber(String(said).replace(/^\D+|\s?(?:rands?|bucks)$|[.,]+$/giu, ''), { dotThousands: true }) || 0;
export const markOf = said => String(said).match(/^(?:r|us\$|n\$|[$€£])/i)?.[0] || '';
// What can stand behind an amount without being a part of it: "350 + 120 cash", and not "640 + 60 tip".
const STOP = '(?=\\s*(?:$|[,;)=]|\\.(?:\\s|$))|\\s+(?:card|cash(?!\\s*back)|eft|debit|credit|tap|online|at|on|from|by|via|in|yesterday|today|tonight|last|this|gister|vandag|paid)(?![\\p{L}]))';

const TIME = "(?:[01]?\\d|2[0-4])(?:[:h][0-5]\\d)?\\s?(?:am|pm|h|o'?clock)?";
const MONTHS = 'jan|feb|mar|apr|may|mei|jun|jul|aug|sep|oct|okt|nov|dec|des';
const NO_DATE = `${END}(?!\\s*(?:st|nd|rd|th|${MONTHS})|[./-]\\d)`;

const LITRES = '(?:l|lt|litres?|liters?)';
const PER_LITRE = `\\s*(?:(?:a|per)\\s+(?:lit(?:re|er)|l)|/\\s?(?:lit(?:re|er)|lt?))${END}`;
const PER_KILO = `\\s*(?:(?:a|per)\\s+(?:kg|kilo)|/\\s?(?:kg|kilo))${END}`;
const AT = '\\s*(?:at|@)\\s*(?:r\\s?)?';
const PRICE = '(\\d{1,3}(?:[.,]\\d{1,3})?)';
const PUMP_PRICE = '(\\d{2}[.,]\\d{1,3})';

const EACH = '(?:each|pp|p/p|per\\s+(?:person|head|night|session|lesson|class|ticket|item)|an?\\s+(?:head|night|session|lesson|class|ticket)|pn|p/n)';
const THEM = '(?:people|persons?|pax|of\\s+us|adults|kids|guests|friends|nights?|sessions?|lessons?|class(?:es)?|tickets?|items?)';
const WHEN = `(?:on\\s+)?(?:(?:last|this)\\s+)?(?:yesterday|today|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})[a-z]*(?:\\s+20\\d{2})?)${END}`;
const IS_WHEN = new RegExp(`(?:^|\\s)${WHEN}$`, 'iu');
const PAID_FOR_LONG = '(?:payments?|re-?payments?|instal+ments?|loan|finance|lease|contract|rent|policy|insurance|subscription|membership|bond|levy)';

const isProduct = (sum, count, one) => valueOf(sum) === round2(Number(count) * valueOf(one));
const SUM_BEFORE = new RegExp(`(${N})\\s+(?:for\\s+)?$`, 'iu');

const TRIP = '(?:(?:private|personal|business|work)\\s+)?(?:trip|drove|drive|travell?ed)\\b';
const rule = (pattern, say) => [new RegExp(pattern, 'giu'), say];
const RULES = [
  // "Coffee 45,lunch 120" and "petrol 600.paid cash", without a space
  rule('(\\d)[,;](?=\\p{L})', '$1, '),
  rule(`(?<=(?:^|\\s)${MARK}\\d+(?:[.,]\\d+)?)\\.(?=\\p{L}{2})(?!${MONTHS})`, '. '),
  // "Parking 20 until 5", "parking 30 from 8 to 5"
  rule(`(\\d)\\s+(?:(?:from|between)\\s+${TIME}\\s*(?:to|till?|until|and|-)|until|till?)\\s+${TIME}${NO_DATE}`, '$1'),
  // "Meeting from 8 to 5 cost 300"
  rule(`(\\p{L})\\s+(?:from|between)\\s+${TIME}\\s*(?:to|till?|until|and|-)\\s+${TIME}${NO_DATE}(?=\\D+\\d)`, '$1'),
  // "Car payment 3100 until december 2028"
  rule(`^(?!.*\\b(?:every|each|per|monthly|weekly|yearly|a\\s+month)\\b)(\\D*\\b${PAID_FOR_LONG}\\b\\D*${N})\\s+(?:until|till?)\\s+(?:the\\s+end\\s+of\\s+)?((?:${MONTHS})[a-z]*(?:\\s+20\\d{2})?)$`, '$1 monthly until $2'),
  // "Internet 900, half for work", "cell phone 600 50% work"
  rule(`^(\\D*\\p{L}\\D*)(${N})[\\s,]+(?:(?:and\\s+|of\\s+which\\s+)?(half|\\d{1,2}\\s?%)\\s+(?:of\\s+(?:it|that|which)\\s+)?(?:(?:is|was)\\s+)?(?:for\\s+)?(?:my\\s+)?(work|business)|for\\s+(?:my\\s+)?(work|business)[\\s,]+(half|\\d{1,2}\\s?%)(?:\\s+of\\s+it)?)$`,
    (found, what, sum, part, use, use2, part2) => `${what}${sum}, ${round2(valueOf(sum) * (parseFloat(part || part2) || 50) / 100)} of it was for ${use || use2}`),
  // "Total 685: petrol 600, lunch 85"
  rule(`^(?:the\\s+)?total\\s+(?:(?:was|is|of|for)\\s+)?(${N})\\s*(?:[:=,–-])\\s*(\\p{L}.*\\d.*)$`, '$2, total $1'),
  // "Taxi 30. How much did I spend today"
  rule('^(.*\\d[\\s,;.]+)((?:and\\s+)?how\\s+much\\s+(?:did|have|has)\\s+(?:i|we)\\s[^?]*)$', '$1$2?'),
  // "Trip to Durban 600km petrol 900", "petrol 900 trip to Durban 600km": the trip, and what it cost
  rule(`^((?:${TRIP}|from\\b)[^\\d]*\\d+(?:[.,]\\d+)?\\s*km)\\s+(?!(?:for|from|to|via|and|with|at|because|about)\\b)(?=\\p{L}[^\\d]*\\d)`, '$1, '),
  rule(`^((?:${TRIP}|from\\b)[^\\d]*\\d+(?:[.,]\\d+)?\\s*km\\b[^\\d,]*?)\\s+(?=(?:petrol|diesel|fuel|tolls?|parking)\\s+(?:(?:was|cost)\\s+)?${N})`, '$1, '),
  rule(`^(\\D*\\p{L}\\D*${N})\\s+(?=${TRIP}\\s+(?:from|to)\\s[^\\d]+\\d+(?:[.,]\\d+)?\\s*km\\b)`, '$1, '),
  // "Tithe 2500 (10%)"
  rule('(\\d)\\s?\\((\\d{1,3}(?:[.,]\\d+)?)\\s?%\\)', '$1 ($2 percent)'),
  // "You bought R50 electricity. Token 1234 5678… Units 21.5"
  rule("^you(?:'ve|\\s+have)?\\s+bought\\s+", 'bought '),
  // "Coffee 45ish", "about 60 or so"
  rule(`(${N})(?:\\s?-?ish|\\s+or\\s+so|\\s+odd|\\s+rand\\s+or\\s+so)(?![\\p{L}])`, '$1'),
  // "KFC 120, I think, and uber 60"
  rule(`(${N})[\\s,]+(?:i\\s+(?:think|guess|believe|reckon|suppose)|if\\s+i\\s+remember(?:\\s+(?:correctly|right))?|or\\s+something(?:\\s+like\\s+that)?)(?=\\s*(?:$|[,;.]|(?:and|&|en)\\s))`, '$1'),
  // "My salary is 22000 paid rent 8500"
  rule(`(\\s(?:is|are|=|earn|make)\\s+${N})\\s+(?=(?:(?:i|we)\\s+)?(?:(?:have|just|already|today)\\s+)*(?:paid|bought|spent)\\s+(?!(?:on|in|by|at|via|with|from|for|today|yesterday|cash|card|eft|already|now|last|this)\\b)\\p{L}[^,;\\d]*\\d)`, '$1, '),
  rule('(\\d.*?)[\\s,;.]+(?:units?\\s*:|(?<!\\d\\s+)units?)\\s*(\\d+(?:[.,]\\d+)?)(?:\\s*kwh)?(?=\\s*(?:$|[.,;]))', '$1 ($2 units)'),
  // "Electricity 65 units 200" and "electricity R200 units 65": one unit costs more than a rand
  rule(`(?<![\\d.,])(${N})\\s+units?\\s+(${N})(?=\\s*(?:$|[.,;]))`, (found, one, other) => {
    const [sum, units] = markOf(one) || (!markOf(other) && valueOf(one) > valueOf(other)) ? [one, other] : [other, one];
    return `${sum} (${units} units)`;
  }),
  // "Groceries 850 incl vat 110.87"
  rule(`(\\d)[\\s,]+((?:(?:incl\\w*\\.?|with)\\s+)?(?:vat|btw)\\s+(?:(?:of|is|was)\\s+)?${N})(?=\\s|$)`, '$1 ($2)'),

  // "Petrol 600 for 25 litres at 23.45 per litre" and "petrol 600 at 23.45 per litre", but "25 litres at 23.45 per litre" is multiplied
  rule(`(\\d{3,}(?:[.,]\\d{1,2})?)[\\s,]+(?:for\\s+)?(\\d+(?:[.,]\\d+)?)\\s?${LITRES}${AT}${PUMP_PRICE}(?:${PER_LITRE})?`, '$1 ($2 l at $3/l)'),
  rule(`(\\d{2,}(?:[.,]\\d{1,2})?)[\\s,]+(?:for\\s+)?(\\d+(?:[.,]\\d+)?)\\s?(?:kg|kilos?)${AT}${PRICE}${PER_KILO}`, '$1 ($2 kg at $3/kg)'),
  rule(`(\\d+(?:[.,]\\d+)?)\\s?${LITRES}(\\s+(?:of\\s+)?(?:petrol|diesel|fuel))?${AT}${PUMP_PRICE}(?:${PER_LITRE})?(?![\\d.,])`, '$2 $1l @ $3'),
  rule(`(\\d+(?:[.,]\\d+)?)\\s?${LITRES}(\\s+(?:of\\s+)?\\p{L}+)?${AT}${PRICE}${PER_LITRE}`, '$2 $1l @ $3'),
  rule(`(\\d+(?:[.,]\\d+)?)\\s?(?:kg|kilos?)(\\s+(?:of\\s+)?\\p{L}+)?${AT}${PRICE}${PER_KILO}`, '$2 $1kg @ $3'),
  rule(`(\\d)[\\s,]+(?:r\\s?)?${PUMP_PRICE}${PER_LITRE}`, '$1 ($2/l)'),
  rule(`(\\d),?${AT}${PRICE}${PER_LITRE}`, '$1 ($2/l)'),
  rule(`(\\d),?${AT}${PRICE}${PER_KILO}`, '$1 ($2/kg)'),

  // "200 for 2 tickets at 100 each", "tickets 200 for 2 at 100 each", "2 tickets at 100 each = 200": the amount, and how they got there
  rule(`^(${N})\\s+for\\s+(\\d{1,2})\\s+(\\p{L}[\\p{L} -]*?)[\\s,]+(?:at\\s+|@\\s*)?(${N})\\s*${EACH}$`, (found, sum, count, things, one) => (isProduct(sum, count, one) ? `paid ${sum} for ${count} ${things} at ${one} each` : found)),
  rule(`^(\\p{L}[\\p{L} -]*?)\\s+(${N})\\s+for\\s+(\\d{1,2})[\\s,]+(?:at\\s+|@\\s*)?(${N})\\s*${EACH}$`, (found, things, sum, count, one) => (isProduct(sum, count, one) ? `${things} ${sum} (${count} x ${one})` : found)),
  rule(`^(\\d{1,2})\\s+(\\p{L}[\\p{L} -]*?)[\\s,]+(?:at\\s+|@\\s*)?(${N})\\s*${EACH}[\\s,=]+(?:(?:so|that'?s|is|total|in\\s+total)\\s+)*(${N})$`, (found, count, things, one, sum) => (isProduct(sum, count, one) ? `${count} ${things} at ${one} each` : found)),
  // "Lent Sam 200 (for petrol)"
  rule(`^((?:(?:i|we)\\s+)?(?:lent|borrowed|gave|owe)\\s.*${N}|\\p{L}.*\\sowes?\\s.*${N})\\s*\\((?:for\\s+)?([^()\\d]{2,60})\\)$`, (found, said, what) => `${said}${IS_WHEN.test(what) ? '' : ' for'} ${what}`),

  // "Lunch 85 each for 4", "tyres 800 each x4", "airbnb 800 pn 3 nights", "lunch 4 people 85 each", "taxi 18 twice", "taxi 18 each way"
  rule(`(?<=\\p{L}[\\s,]+)(?:for\\s+)?(\\d{1,2})\\s+${THEM}[\\s,]+(?:at\\s+|@\\s*)?(${N})\\s*${EACH}${STOP}`, (found, count, sum, at, line) => (
    // "Sam owes me 200 for 2 tickets at 100 each" says it already.
    valueOf(line.slice(0, at).match(SUM_BEFORE)?.[1]) === round2(Number(count) * valueOf(sum)) ? found : `${count} x ${sum}`)),
  rule(`(${N})\\s*${EACH}[\\s,]+(?:(?:for|x|times)\\s*)?(\\d{1,2})(?:\\s*x)?(?:\\s+${THEM})?${STOP}`, '$2 x $1'),
  rule(`(${N})\\s+(?:twice|each\\s+way)${STOP}`, '2 x $1'),
  rule(`(${N})\\s+(\\d{1,2})\\s+times${STOP}`, '$2 x $1'),

  // "Fridge 6000 in 12 payments of 550": what is paid is the payments.
  rule(`(?<=\\p{L})\\s+${N}[\\s,]+(?:(?:in|over|as|with|on|paid\\s+(?:off\\s+)?in)\\s+)?(?=\\d{1,2}\\s+(?:(?:equal|monthly|easy)\\s+)*(?:payments|instal+ments)\\s+of\\s+(?:r\\s?)?\\d)`, ' '),
  // "Spent 500 of my salary" is spent, and not earned.
  rule(`^((?:i|we)\\s+)?(?:have\\s+|just\\s+)?(?:spent|used|blew|wasted)\\s+(${N})\\s+(?:of|from)\\s+(?:my|our)\\s+(?:salary|wages?|pay|bonus|income)(?=\\s|$)`, '$1spent $2'),
];

// ── Worked out ───────────────────────────────────────────────────────────────

const NOT_ADDED = /^(?:delete|remove|undo|cancel|scrap|drop|erase|change|edit|show|find|search|compare|merge|combine|swap|both|trip|drove)\b|\b(?:between|aged?|ages|size|grade|gr|numbers?)\b/iu;
const PLUS = '\\s*(?:\\+|\\bplus\\b)\\s*';
const SUMS = [
  // "Groceries 350 + 120", "350 + 120 groceries". Not "640 + 60 tip".
  new RegExp(`(?<![\\p{L}\\d.,+])${N}(?:${PLUS}${N})+${STOP}|^${N}(?:${PLUS}${N})+(?=\\s+(?!(?:for\\s+)?(?:the\\s+|a\\s+)?tip\\b|km\\b|kids?\\b|adults?\\b)\\p{L})`, 'giu'),
  // "Groceries 350 and 120 card"
  new RegExp(`(?<=\\p{L}\\s+)${N}(?:\\s+(?:and|&|en)\\s+${N})+(?=\\s*$|\\s+(?:card|cash(?!\\s*back)|eft|yesterday|today|tonight|gister|vandag)(?![\\p{L}]))`, 'giu'),
];
// "Groceries 470 (350 + 120)", "350 + 120 (470)": the amount, and how they got there.
const EXPLAINED = [
  new RegExp(`(?<![\\p{L}\\d.,+])(?<value>${N})\\s*\\(\\s*=?\\s*(?<how>${N}(?:(?:${PLUS}|\\s+(?:and|&|en)\\s+)${N})+)\\s*\\)`, 'giu'),
  new RegExp(`(?<![\\p{L}\\d.,+])(?<how>${N}(?:${PLUS}${N})+)\\s*\\(\\s*=?\\s*(?<value>${N})\\s*\\)`, 'giu'),
];
const PERCENT = new RegExp(`(?<![\\d.,])(\\d{1,3}(?:[.,]\\d+)?)\\s?(?:%|percent)\\s+of\\s+(${N})${STOP}`, 'giu');

const PARTS = /\s*(?:\+|\bplus\b|\band\b|&|\ben\b)\s*/i;

/**
 * What they left for us to add up.
 * @returns {Array<{ said: string, how: string, value: number, mark: string }>} how: the sum as they wrote it
 */
export function sumsIn(typed) {
  if (NOT_ADDED.test(typed)) return [];
  const explained = [];
  const line = EXPLAINED.reduce((text, pattern) => text.replace(pattern, (...found) => {
    const [said, { value, how }] = [found[0], found.at(-1)];
    const adds = round2(how.split(PARTS).reduce((n, part) => n + valueOf(part), 0)) === valueOf(value);
    if (adds) explained.push({ said, how, value: valueOf(value), mark: markOf(value) || markOf(how) });
    return ' '.repeat(said.length); // what does not add up is left as it is
  }), typed);
  const found = SUMS.flatMap((pattern, i) => [...line.matchAll(pattern)].map(({ 0: said, index }) => {
    if (i && /[,;&]|(?<!\p{L})(?:and|en)(?!\p{L})/iu.test(line.slice(0, index))) return null; // "Sam and Lerato owe me 200 and 300"
    const parts = said.split(PARTS);
    const values = parts.map(valueOf);
    const marks = [...new Set(parts.map(markOf).filter(Boolean).map(m => m.toLowerCase()))];
    const [least, most] = [Math.min(...values), Math.max(...values)];
    // A phone number, a year, "grade 1 and 2 950", or two currencies
    if (!least || most >= 1e7 || marks.length > 1 || (i && ((least <= 12 && most > 5 * least) || values.every(v => v <= 12 || (v >= 1990 && v < 2050 && Number.isInteger(v)))))) return null;
    return { said, how: said, value: round2(values.reduce((n, v) => n + v, 0)), mark: marks.length ? markOf(parts.find(markOf)) : '' };
  }));
  const parts = [...line.matchAll(PERCENT)].map(([said, percent, whole]) => ({ said, how: said, value: round2(valueOf(percent) * valueOf(whole) / 100), mark: markOf(whole) }));
  return [...explained, ...found.filter(Boolean), ...parts.filter(p => p.value)];
}
const addUp = line => sumsIn(line).reduce((text, { said, value, mark }) => text.replace(said, () => `${mark}${value}`), line);

// ── Lists that say what they add up to ───────────────────────────────────────

const TOTAL = "(?:(?:(?:my|our|the)\\s+)?total(?:ling|led|s)?|in\\s+total|altogether|all\\s+together)";
const SO = "(?:(?:so|that'?s|it'?s|(?:it\\s+|that\\s+|all\\s+)?(?:was|is|came\\s+to|comes\\s+to))\\s+)?";
const LISTS = [
  // "Spar 103 (bread 20, milk 35, eggs 48) card", "spar 103 - bread 20, milk 35, eggs 48"
  `^(?<shop>[^\\d:(,]{2,30}\\s)(?<total>${N})\\s*(?:\\(\\s*(?<list>[^()]+?)\\)(?<rest>\\s+[^()\\d]*)?|[-–=]\\s+(?<listed>[^()]+?))$`,
  // "Paid 685 for petrol 600 and lunch 85"
  `^(?:(?:i|we)\\s+)?(?:paid|spent)\\s+(?<total>${N})\\s+(?:for|on)\\s+(?<list>.+)$`,
  // "Petrol 600, lunch 85 = 685", "coffee 45 and muffin 30 so 75 altogether", "petrol 600 lunch 85 total 685"
  `^(?<list>.*\\d\\S*(?:\\s+tip)?)[\\s,;]*(?<=[\\s,;])(?:and\\s+)?${SO}(?:${TOTAL}|=)\\s*(?:[:=]|is|was)?\\s*(?<total>${N})$`,
  `^(?<list>.*\\d\\S*)[\\s,;]+(?:and\\s+)?${SO}(?<total>${N})\\s+${TOTAL}$`,
  // "Bread 20 and milk 30 makes 50"
  `^(?<list>.*\\d\\S*)[\\s,;]+(?:(?:so|and|that|which|it|all|together)\\s+)*(?:makes?|equals|comes?\\s+to|adds?\\s+up\\s+to)\\s+(?<total>${N})$`,
].map(pattern => new RegExp(pattern, 'iu'));
const BETWEEN = /\s*[,;]\s+|\s+(?:and|&|plus|en)\s+|\s*\+\s*(?=\p{L})|(?<=\d)\s+(?=\p{L})/iu;
const ITEM = new RegExp(`^\\p{L}.*?\\s(${N})$`, 'iu');

/** Only when it adds up. Otherwise it is something else, or there is something to ask. */
function listed(line) {
  for (const pattern of LISTS) {
    const { shop, listed: open, list: said = open, total, rest = '' } = line.match(pattern)?.groups || {};
    if (!said) continue;
    const list = said.replace(/[\s,;.]+$/, '');
    const isTotal = n => Math.abs(n - valueOf(total)) < 0.005;
    const items = list.split(BETWEEN).filter(Boolean);
    const costs = items.map(item => (/\btip\b/i.test(item) ? 0 : valueOf(item.match(ITEM)?.[1] || 0)));
    if (items.length > 1 && costs.every(Boolean) && isTotal(round2(costs.reduce((n, cost) => n + cost, 0)))) return shop ? `${shop}${total}: ${items.join(', ')}${rest}` : `${items.join(', ')}, total ${total}`;
    // "Pizza 180 + 20 tip = 200", "tickets 3 x 25 = 75"
    const numbers = (list.match(new RegExp(N, 'giu')) || []).map(valueOf);
    if (!shop && numbers.length > 1 && (isTotal(numbers.reduce((n, v) => n + v, 0)) || isTotal(numbers.reduce((n, v) => n * v, 1)))) return list;
  }
  return line;
}

/** "Petrol (600) lunch (85)": every amount in brackets. */
function unwrapped(line) {
  const bracketed = new RegExp(`(?<=\\p{L}\\s?)\\(\\s?(${N})\\s?\\)`, 'giu');
  return /\d/.test(line.replace(bracketed, '')) ? line : line.replace(bracketed, ' $1 ');
}

// "Taxi 18 monday, 20 tuesday and 25 wednesday", "taxi monday 18, tuesday 20"
const NEXT = '(?:\\s*[,&]\\s*|\\s+(?:(?:and|en)\\s+)?)'; // one way to read each, and never nothing: "122 jan" is not "1" and "22 jan"
const PER_DAY = [[`${N}\\s+${WHEN}`, `(${N})\\s+(${WHEN})`, 1, 2], [`${WHEN}\\s+${N}`, `(${WHEN})\\s+(${N})`, 2, 1]]
  .map(([one, parts, ...order]) => [new RegExp(`^([^\\d:]*?\\p{L})\\s+(${one}(?:${NEXT}${one})+)$`, 'iu'), new RegExp(parts, 'giu'), ...order]);
function perDay(line) {
  for (const [pattern, one, sum, when] of PER_DAY) {
    const m = line.match(pattern);
    if (m && !IS_WHEN.test(m[1])) return [...m[2].matchAll(one)].map(day => `${m[1]} ${day[sum]} ${day[when]}`).join('\n');
  }
  return line;
}

/** "1. coffee 45 2. lunch 120", all on one line. */
function numbered(line) {
  if (!/^\s*1[.)]\s*\p{L}.*?\d\s+2[.)]\s*\p{L}/u.test(line)) return line;
  let next = 1;
  return line.replace(/(?<=^|\d\s+)(\d{1,2})[.)]\s*(?=\p{L})/gu, (found, n) => (Number(n) === next ? `${next++ > 1 ? '\n' : ''}` : found)).replace(/\s+\n/g, '\n');
}

/** "Coffee 45. Lunch 120" is two things. The "1." in front of a list is none. */
const separate = line => line.replace(/(\dk?)\.\s+(?!(?:units?|token|avail\w*|bal(?:ance)?|ref|vat|how)\b)(?=\p{L}{2}.*\d)/giu, (found, digit, at) => (/\p{L}/u.test(line.slice(0, at)) ? `${digit}, ` : found));

const IS_QUESTION = /\?\s*$|^(?:what|how|who|when|where|which|why|is|are|do|does|did|can|could|should|will|would)\b/iu;
const plainLine = line => (IS_QUESTION.test(line) ? line : addUp(listed(unwrapped(separate(RULES.reduce((said, [words, short]) => said.replace(words, short), line.trim()))))));

/**
 * @param {string} text - on one line, or several
 * @returns {string} the same text when there is nothing to make plain
 */
export const plainNumbers = text => (/\d/.test(text) ? text.split('\n').flatMap(line => perDay(numbered(line)).split('\n')).map(plainLine).join('\n') : text);
