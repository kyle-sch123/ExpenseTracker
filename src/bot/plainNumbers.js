// How people write what something cost: "petrol 600 at 23.45 per litre", "lunch 85 each for 4", "groceries 350 + 120",
// "coffee 45 and muffin 30 so 75 altogether". The same in the form that quickAdd.js reads. Only what is clear from its shape.

import { parseNumber, round2 } from '../utils/money.js';

const MARK = '(?:(?:(?<!\\p{L})r|us\\$|n\\$|[$€£])\\s?)?'; // and not the end of "dinner 85"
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
const THEM = '(?:people|persons?|pax|of\\s+us|adults|kids|guests|friends|nights?|sessions?|lessons?|class(?:es)?|tickets?|items?|of\\s+(?:them|those|these))';
// "5 days 40 a day", "3 hours at 250 an hour". What is said of a week or a month is what they usually spend, see habits.js.
const LONG = '(days?|hours?|hrs?)';
const PER_ONE = '(?:(?:a|per|each|every)\\s+(day)|(?:an|per|each|every)\\s+(hour|hr)|/\\s?(day|hour|hr))';
const isOneOf = (unit, ...said) => said.find(Boolean)?.[0].toLowerCase() === unit[0].toLowerCase();
const WHEN = `(?:(?:on\\s+)?(?:(?:last|this)\\s+)?(?:yesterday|today|(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})[a-z]*(?:\\s+20\\d{2})?)|(?:this|last)\\s+(?:morning|afternoon|evening|night)|tonight|(?:just\\s+)?now)${END}`;
const IS_WHEN = new RegExp(`(?:^|\\s)${WHEN}$`, 'iu');
const PAID_FOR_LONG = '(?:payments?|re-?payments?|instal+ments?|loan|finance|lease|contract|rent|policy|insurance|subscription|membership|bond|levy)';

const GAVE_ON = '(?:(?:i|we)\\s+)?(?:(?:have|just|already)\\s+)*(sent|gave|transferred|handed)(?!\\s+(?:me|us)\\s)';
const MY_PAY = '(?:my|our)\\s+(?:(?:whole|full|entire|last)\\s+)?(?:salary|wages?|pay|bonus|income)';

// "Got 50 change", "my change is 50", "50 change"
const GOT_BACK = `(?:and\\s+|with\\s+)?(?:(?:(?:i|we)\\s+)?(?:got|received|had|have)\\s+(?:back\\s+)?(?:only\\s+)?)?(?:(?:(?:my|the)\\s+)?change\\s+(?:(?:is|was|of|=|:)\\s*)?(${N})|(${N})\\s+(?:in\\s+|back\\s+(?:in\\s+|as\\s+)?)?change(?:\\s+back)?)`;
// Where one thing begins, and where it ends
const START = '^|[,;\\n]\\s*|\\b(?:and|but)\\s+';
const STOPS = '(?=\\s*(?:$|[.!,;\\n]|(?:and|but)\\s))';
// "a month", "on the 1st of every month"
const EVERY_SO_OFTEN = '(?:on\\s+)?(?:the\\s+\\d{1,2}(?:st|nd|rd|th)\\s+(?:of\\s+)?)?(?:(?:a|per|each|every)\\s+(?:month|week|friday|weekend)|monthly|weekly)(?:\\s+on\\s+the\\s+\\d{1,2}(?:st|nd|rd|th))?';

const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const RHYTHM = `(?:weekly|monthly|(?:every|each)\\s+(?:week|month|${WEEKDAY}))`;
const A_MONTH = `(?:${RHYTHM}|(?:a|per)\\s+(?:week|month))`;

const RIDE = '(?:taxi|uber|bolt|indriver?|cab|bus|train|gautrain|metrorail|flights?|ferry|lift|ride|transport)';
const BACK = '(?:back(?:\\s+home)?|home)';
const AND = '(?:\\s*[,;&+]\\s*(?:and\\s+)?|\\s+(?:(?:and|en|then|plus)\\s+)?)';
const bothWays = (sum, other) => `${markOf(sum)}${round2(valueOf(sum) + valueOf(other))}`;

const inRand = cents => `r${(Number(cents) / 100).toFixed(2)}`;
const KM = '(?:kms?|kilomet(?:er|re)s?)';

const isProduct = (sum, count, one) => valueOf(sum) === round2(Number(count) * valueOf(one));
const SUM_BEFORE = new RegExp(`(${N})\\s+(?:for\\s+)?$`, 'iu');

const TRIP = '(?:(?:private|personal|business|work)\\s+)?(?:trip|drove|drive|travell?ed)\\b';
const rule = (pattern, say) => [new RegExp(pattern, 'giu'), say];
const RULES = [
  // "Coffee 45,lunch 120" and "petrol 600.paid cash", without a space
  rule('(\\d)[,;](?=\\p{L})', '$1, '),
  rule(`(?<=(?:^|\\s)${MARK}\\d+(?:[.,]\\d+)?)\\.(?=\\p{L}{2})(?!${MONTHS})`, '. '),
  // "Gum 5 rand and 50 cents", "sweets 50 cents", "3 copies at 50c each"
  rule(`(?<![\\p{L}\\d.,])(?:r\\s?(\\d+)|(\\d+)\\s?(?:rands?|bucks))\\s+(?:(?:and|en)\\s+)?(\\d{1,2})\\s?(?:c|cents?)${END}`, (found, sum, rand, cents) => `r${sum || rand}.${cents.padStart(2, '0')}`),
  rule(`(?<![\\p{L}\\d.,])(\\d{1,3})\\s?cents?${END}(?!\\s+(?:concert|tickets?|show|tour|album|song|cds?)${END})`, (found, cents) => inRand(cents)),
  rule(`(?<![\\p{L}\\d.,])(\\d{1,3})\\s?c(?=\\s*${EACH}${END})`, (found, cents) => inRand(cents)),
  rule(`(\\d\\s*(?:x|@|\\s(?:\\p{L}+\\s+){0,2}at)\\s*)(\\d{1,3})\\s?c${END}`, (found, count, cents) => `${count.replace(/^(\d+)\s+at\s+$/i, '$1 x ')}${inRand(cents)}`),
  // "Drove to Paarl, 52km there and 52 back", "30km to Makro and 30km back", "52 km each way": the whole trip
  rule(`(?<![\\p{L}\\d.,])(\\d+(?:[.,]\\d+)?)\\s?${KM}\\s+(?:there|going|one\\s+way|(to\\s+[^\\d,;()]{2,25}?))${AND}(\\d+(?:[.,]\\d+)?)(?:\\s?${KM})?\\s+(?:(?:coming|going)\\s+)?${BACK}${END}`,
    (found, there, where, back) => `${bothWays(there, back)}km${where ? ` ${where}` : ' there'} and back`),
  rule(`(?<![\\p{L}\\d.,])(\\d+(?:[.,]\\d+)?)\\s?${KM}\\s+(?:each|either|one)\\s+way${END}`, (found, km) => (/one\s+way$/i.test(found) ? found : `${bothWays(km, km)}km there and back`)),
  // "Savings 5000, balance 8000": both say what is in it.
  rule(`^(?:my\\s+|our\\s+)?savings?\\s+(${N})(?=[\\s,;]+(?:and\\s+)?(?:(?:my|the|our)\\s+)?(?:bank\\s+)?balance\\s+${N}${END})`, 'balance savings $1'),
  // "Pub 480, we were 4 so I paid 120": what they paid is their part.
  rule(`^(\\D*\\p{L}\\D*?\\s)(${N})[\\s,;.]+(?:(?:and|we|there)\\s+)*(?:were|was|for|between|split(?:\\s+(?:it|between))?|shared(?:\\s+(?:it|between))?)\\s+(\\d{1,2})(?:\\s+(?:of\\s+us|people|friends|ways))?[\\s,;.]+(?:(?:so|and|then)\\s+)*(?:i\\s+(?:(?:only|just)\\s+)?(?:paid|pay)|my\\s+(?:share|part|bit)\\s+(?:is|was|came\\s+to))\\s+(${N})$`,
    (found, what, sum, count, part) => (Math.abs(valueOf(sum) / Number(count) - valueOf(part)) < 1 ? `${what}${part}` : found)),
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
  // "Groceries 850, paid cash, petrol 600", "rent 8500, paid. Gym 450, paid". Behind a list it is about all of them.
  rule(`(${N}),\\s*(?:(?:i|we|already)\\s+)*paid(?:\\s+(?:(?:by|with|in|on|via)\\s+)?(?:my\\s+)?((?:credit\\s+|debit\\s+)?card|cash|eft|debit|credit))?(?=\\s*(?:$|[,;\\n]|\\.(?:\\s|$)))`, (found, sum, how, at, line) => {
    const isBehindAll = /\d.*\p{L}/u.test(line.slice(0, at)) && !line.slice(at + found.length).trim();
    return `${sum}${!how ? '' : isBehindAll ? `, all paid ${how}` : ` ${how}`}`;
  }),
  // "Dinner 300 with tip 330", "tv 5000, with delivery 5250": the second is what it came to.
  rule(`(?<![\\p{L}\\d.,])(${N})[\\s,]+(?:(?:and|but|so)\\s+)?(?:with|incl(?:uding|\\.)?|plus)\\s+(?:the\\s+)?(tip|delivery|shipping|courier|postage|installation|fitting|fees?|service(?:\\s+(?:fee|charge))?)\\s+(?:(?:it\\s+)?(?:is|was|came\\s+to|comes\\s+to|makes|made)\\s+|[=:]\\s*)?(${N})${STOP}`, (found, sum, what, all) => {
    const more = round2(valueOf(all) - valueOf(sum));
    return more > 0 && more <= valueOf(sum) / 2 ? `${all} ${what.toLowerCase() === 'tip' ? `incl ${more} tip` : `(incl. ${more} ${what})`}` : found;
  }),
  // "Doctor 650 claim from medical aid 500", "doctor 650, claiming 500 from discovery"
  rule(`(?<![\\p{L}\\d.,])(${N})[\\s,]+(?:(?:and|but|of\\s+which|i\\s+(?:can|will)|i\\s*['’]?(?:m|ll)|we\\s*['’]?(?:re|ll))\\s+)*claim(?:ing|ed)?\\s+(?:back\\s+)?from\\s+([^\\d,;.]{3,30}?)\\s+(${N})${STOP}`, '$1, claim $3 from $2'),
  rule(`(?<![\\p{L}\\d.,])(${N})[\\s,]+(?:(?:and|but|of\\s+which|i\\s+(?:can|will)|i\\s*['’]?(?:m|ll)|we\\s*['’]?(?:re|ll))\\s+)*claim(?:ing|ed)\\s+(${N})\\s+(?:of\\s+(?:it|that)\\s+)?(?:back\\s+)?from\\s+(?=\\p{L})`, '$1, claim $2 from '),
  // "Paid a deposit of 1000 for the tv"
  rule(`\\b(paid|gave|put\\s+down)\\s+(?:an?\\s+|the\\s+)?deposit\\s+of\\s+(${N})\\s+(?=(?:for|on|at)\\s)`, '$1 $2 deposit '),
  // "Tithe 2500 (10%)"
  rule('(\\d)\\s?\\((\\d{1,3}(?:[.,]\\d+)?)\\s?%\\)', '$1 ($2 percent)'),
  // "You bought R50 electricity. Token 1234 5678… Units 21.5"
  rule("^you(?:'ve|\\s+have)?\\s+bought\\s+", 'bought '),
  // "Coffee 45ish", "about 60 or so"
  rule(`(${N})(?:\\s?-?ish|\\s+or\\s+so|\\s+odd|\\s+rand\\s+or\\s+so)(?![\\p{L}])`, '$1'),
  // "KFC 120, I think, and uber 60", "coffee 45 maybe"
  rule(`(${N})[\\s,]+(?:maybe|perhaps|probably|i\\s+(?:think|guess|believe|reckon|suppose)|if\\s+i\\s+remember(?:\\s+(?:correctly|right))?|or\\s+something(?:\\s+like\\s+that)?)(?=\\s*(?:$|[,;.]|(?:and|&|en)\\s))`, '$1'),
  // "I'm paid 2300 weekly", "I get paid weekly 2300 on fridays", "I earn every month 23000", in the words that are read
  rule(`^(?:i\\s*['’]?m|i\\s+am|we\\s*['’]?re|we\\s+are)\\s+paid\\s+(?=(?:${RHYTHM}\\s+)?${N}(?!\\s+(?:for|by|from)\\s))`, 'i get paid '),
  rule(`^((?:(?:i|we)\\s+(?:get\\s+paid|earn|make|get)))\\s+(${RHYTHM})[\\s,]+(${N})(?=\\s*(?:$|[,;.]|(?:and|on|after|before|but)\\s))`, '$1 $3 $2'),
  rule(`^((?:(?:i|we)\\s+(?:get\\s+paid|earn|make|get)))\\s+(${N})\\s+(?:weekly|(?:every|each|a|per)\\s+week)\\s+on\\s+(?:a\\s+)?(${WEEKDAY})s?(?![\\p{L}])`, '$1 $2 every $3'),
  // "I earn 23000 a month at the moment", "I earn 23000 a month and 3000 from tutoring"
  rule(`((?:${START})(?:i|we)\\s+(?:earn|make|get\\s+paid)\\s+${N}\\s+${A_MONTH})\\s+(?:at\\s+(?:the\\s+moment|present)|(?:right\\s+)?now|currently|these\\s+days)${STOPS}`, '$1'),
  rule(`((?:${START})(?:i|we)\\s+(?:earn|make|get|get\\s+paid)\\s+${N}\\s+(${A_MONTH})\\s+and\\s+)(${N})(?:\\s+(${A_MONTH}))?(?=\\s+(?:from|with)\\s)`,
    (found, salary, often, sum, rhythm) => `${salary}i get ${sum} ${rhythm || often}`),
  // "I make 3000 a month from tutoring", "we earn 800 a week selling clothes", "I earn an extra 500 a week": money that comes in next to a salary
  rule(`(${START})((?:i|we)\\s+)(?:(?:also|usually|normally|sometimes)\\s+)?(?:make|earn|bring\\s+in|get\\s+paid)\\s+(?:(?:an?\\s+)?(extra)\\s+)?(?:(?:about|around|roughly)\\s+)?(${N})\\s+(?:(extra)\\s+)?(${A_MONTH})(?:\\s+(extra))?`
    + `(?:\\s+(?:(?:from|with|by|as|at|for|through|via)\\s+|(?=\\p{L}+ing\\s?))(?:(?:my|an?|the)\\s+)?(?:doing\\s+)?([^\\d,;.\\n]{3,30}?))?${STOPS}`,
    (found, start, who, extra, sum, extra2, rhythm, extra3, from) => (from || extra || extra2 || extra3 ? `${start}${who}get ${sum} ${rhythm} from ${from || 'extra work'}` : found)),
  // "Madam paid me 350 plus 50 extra", "got paid 350 + 50 bonus": one payment
  rule(`\\b((?:paid|gave|sent)\\s+(?:me|us)|got\\s+paid|(?:i|we)\\s+(?:got|earned|made)|received)\\s+(${N})\\s*(?:\\+|plus|and|with)\\s*(?:(?:an?\\s+)?(extra)\\s+(${N})|(?:an?\\s+)?(${N})\\s+(extra|bonus|tips?|overtime|on\\s+top))${END}`,
    (found, how, sum, extra, more, more2, what) => `${how} ${bothWays(sum, more || more2)} (${valueOf(sum)} + ${valueOf(more || more2)} ${extra || what})`),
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

  // "Taxi 15 there and 18 back", "uber 120 to town and 95 back", "uber to work 80, home 95", "taxi 15 to and 15 from work"
  rule(`(?<![\\p{L}\\d.,])(${N})\\s+(?:there|going(?:\\s+there)?|one\\s+way)${AND}(${N})\\s+(?:(?:coming|going)\\s+)?${BACK}${END}`, (found, sum, back) => `${bothWays(sum, back)} (there and back)`),
  rule(`(?<![\\p{L}\\d.,])(${N})(\\s+for\\s+(?:(?:the|a|an|my)\\s+)?${RIDE})\\s+there${AND}(${N})\\s+(?:coming\\s+)?${BACK}${END}`, (found, sum, ride, back) => `${bothWays(sum, back)}${ride} (there and back)`),
  rule(`(\\b${RIDE}\\s+)(${N})\\s+(to\\s+[^\\d,;()]{2,25}?)${AND}(${N})\\s+(?:coming\\s+)?${BACK}${END}`, (found, ride, sum, where, back) => `${ride}${bothWays(sum, back)} (${where} and back)`),
  rule(`(\\b${RIDE}\\s+(?:there|to\\s+[^\\d,;()]{2,25}?)\\s+)(${N})${AND}(?:(${N})\\s+(?:coming\\s+)?${BACK}${END}|${BACK}\\s+(${N}))`,
    (found, ride, sum, before, after) => `${ride.replace(/\s+there\s+$/i, ' ')}${bothWays(sum, before || after)} (there and back)`),
  rule(`(?<![\\p{L}\\d.,])(${N})\\s+to\\s+and\\s+(${N})\\s+from\\s+([^\\d,;()]{2,25}?)(?=\\s*(?:$|[,;.]))`, (found, sum, back, where) => `${bothWays(sum, back)} (to and from ${where})`),
  rule(`(\\b${RIDE}\\s+(?:${N}\\s+)?)there\\s+and\\s+back${END}`, '$1(there and back)'),

  // "Lunch 85 each for 4", "tyres 800 each x4", "airbnb 800 pn 3 nights", "lunch 4 people 85 each", "taxi 18 twice", "taxi 18 each way"
  rule(`(?<=\\p{L}[\\s,]+)(?:for\\s+)?(\\d{1,2})\\s+${THEM}[\\s,]+(?:at\\s+|@\\s*)?(${N})\\s*${EACH}${STOP}`, (found, count, sum, at, line) => (
    // "Sam owes me 200 for 2 tickets at 100 each" says it already.
    valueOf(line.slice(0, at).match(SUM_BEFORE)?.[1]) === round2(Number(count) * valueOf(sum)) ? found : `${count} x ${sum}`)),
  rule(`(?<=\\p{L}\\s)(\\d{1,2})\\s+(?:at|@)\\s*(${N})\\s*${EACH}${STOP}`, '$1 x $2'), // "copies 3 at 50 each"
  rule(`(${N})\\s*${EACH}[\\s,]+(?:(?:for|x|times)\\s*)?(\\d{1,2})(?:\\s*x)?(?:\\s+${THEM})?${STOP}`, '$2 x $1'),
  rule(`(?<=\\p{L}[\\s,]+)(?:for\\s+)?(\\d{1,2})\\s+${LONG}[\\s,]+(?:(?:at|@|for)\\s+)?(${N})\\s*${PER_ONE}${STOP}`, (found, count, unit, sum, day, hour, short) => (isOneOf(unit, day, hour, short) ? `${count} x ${sum}` : found)),
  rule(`(${N})\\s*${PER_ONE}[\\s,]+(?:(?:for|x|times)\\s*)?(\\d{1,2})\\s+${LONG}${STOP}`, (found, sum, day, hour, short, count, unit) => (isOneOf(unit, day, hour, short) ? `${count} x ${sum}` : found)),
  rule(`(${N})\\s+(?:twice|each\\s+way)${STOP}`, '2 x $1'),
  rule(`(${N})\\s+(\\d{1,2})\\s+times${STOP}`, '$2 x $1'),

  // "Fridge 6000 in 12 payments of 550": what is paid is the payments.
  rule(`(?<=\\p{L})\\s+${N}[\\s,]+(?:(?:in|over|as|with|on|paid\\s+(?:off\\s+)?in)\\s+)?(?=\\d{1,2}\\s+(?:(?:equal|monthly|easy)\\s+)*(?:payments|instal+ments)\\s+of\\s+(?:r\\s?)?\\d)`, ' '),
  // "Paid 500 at PnP, got 50 change": 450 was spent. "PnP 450, my change is 50": the 50 is no expense.
  rule(`^((?:(?:i|we)\\s+)?(?:(?:have|just)\\s+)*(?:paid|gave|handed(?:\\s+over)?|used))\\s+(?:(?:with|them|him|her|the\\s+(?:cashier|till))\\s+)?(${N})(\\s+(?:cash\\s+)?(?:at|for|to|in)\\s+[^\\d,;]+?|\\s+cash)?[\\s,.;]+${GOT_BACK}$`,
    (found, paid, given, where = '', before, after) => { const [sum, change] = [valueOf(given), valueOf(before || after)]; return sum > change ? `paid ${markOf(given)}${round2(sum - change)} (change ${(before || after).trim()})${where}` : found; }),
  rule(`(${N}(?:\\s+(?:cash|card))?(?:\\s+(?:at|from)\\s+[^\\d,;]{2,25}?)?)(?:\\s*[,.;]\\s*|\\s+)${GOT_BACK}(?=\\s*(?:$|[,.;]))`, (found, what, before, after) => `${what} (change ${(before || after).trim()})`),
  // "My target was 300 but I spent 450 at Woolies"
  rule(`^(?:my|our|the)\\s+(?:\\p{L}+\\s+)?(?:target|budget|limit|max(?:imum)?|goal)\\s+(?:was|is)\\s+(?:only\\s+)?${N}[\\s,]+(?:but|and|so)\\s+(?=(?:i|we)\\s+(?:(?:already|still|just|actually|ended\\s+up)\\s+)*(?:spent|paid|bought|spending|paying)\\s.*\\d)`, ''),
  // "I get paid 14500 on the 25th", "I get paid 2300 every friday"
  rule(`(${START})(?:i|we)\\s+(?:always\\s+|usually\\s+)?get\\s+paid\\s+(${N})\\s+(?:every\\s+month\\s+|monthly\\s+|a\\s+month\\s+)?on\\s+(?:the\\s+)?(\\d{1,2}(?:st|nd|rd|th))(?:\\s+(?:of\\s+)?(?:the|every|each)\\s+month)?${STOPS}`, '$1salary $2 monthly on the $3'),
  rule(`(${START})(?:i|we)\\s+(?:always\\s+|usually\\s+)?get\\s+paid\\s+(${N})\\s+(every\\s+(?:(?:second|other|2nd)\\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|two\\s+weeks|2\\s+weeks|fortnight))${STOPS}`, '$1salary $2 $3'),
  // "I make 6000 to 8000 a month": at least the lower one
  rule(`((?:i|we)\\s+(?:earn|make|get|take\\s+home)\\s+)(?:(?:between|from|about|around)\\s+)?(${N})\\s*(?:to|-|–|and|or)\\s*${N}(?=\\s+(?:(?:a|per|each|every)\\s+(?:month|week|day)|monthly|weekly|p\\.?m\\.?)${END})`, '$1$2'),
  // "Paid the remaining balance 4500 to the photographer", "paid the photographer the outstanding balance of 4500"
  rule(`(\\b(?:paid|settled))\\s+(?:off\\s+)?(?:the\\s+|my\\s+)?(?:(?:remaining|outstanding|rest\\s+of\\s+the|full|final|last)\\s+)*(?:balance|remainder|rest|remaining|outstanding\\s+amount)\\s+(?:(?:of|is|was)\\s+)?(${N})\\s+(?=(?:to|for|on|of|at)\\s+\\p{L})`, '$1 $2 '),
  rule(`(\\b(?:paid|settled)\\s+(?:the\\s+|my\\s+)?\\p{L}[^\\d,;]{1,30}?)\\s+the\\s+(?:(?:remaining|outstanding|rest\\s+of\\s+the|full|final|last)\\s+)*(?:balance|remainder|rest|outstanding\\s+amount)\\s+(?:(?:of|is|was)\\s+)?(?=${N}${END})`, '$1 '),
  // "I have a balance of 3200 in my account", "I have 3200 left till payday", "my credit card is maxed out at 15000"
  rule(`((?:i|we)\\s+have\\s+)a\\s+balance\\s+of\\s+(?=${N})`, '$1'),
  rule(`((?:i|we)\\s+(?:only\\s+)?have\\s+(?:only\\s+)?${N}(?:\\s+left)?)\\s+(?:to\\s+last\\s+(?:me\\s+)?)?(?:till?|until)\\s+(?:the\\s+(?:\\d{1,2}(?:st|nd|rd|th)|end\\s+of\\s+(?:the\\s+)?month)|\\d{1,2}(?:st|nd|rd|th)|(?:next\\s+)?pay\\s?day|month[\\s-]?end|(?:next\\s+)?(?:week|month|(?:mon|tues|wednes|thurs|fri|satur|sun)day))${STOPS}`, '$1'),
  rule(`(${START})(?:my\\s+)?([^\\d,;\\n]{0,20}?\\bcredit\\s?card)\\s+is\\s+(?:now\\s+)?(?:maxed(?:\\s+out)?|full)\\s+(?:(?:at|on|with)\\s+)?(${N})${STOPS}`, '$1balance $2 $3'),
  // "Salary 32000 after tax" is what came in.
  rule(`^((?:(?:got|received|my)\\s+)*(?:salary|wages?|pay|bonus|income)${END}.*?)\\s+after\\s+(?:tax|deductions)${END}`, '$1'),
  // "My boyfriend gives me 2000 every month (for groceries)" is what they get.
  rule(`(?<=${START})(?!(?:i|we|it|that|this|which|who)\\s)((?:(?:my|our|the)\\s+)?\\p{L}[\\p{L}'’-]*(?:\\s+(?!(?:and|or)\\s)\\p{L}[\\p{L}'’-]*)?)\\s+(?:(?:always|still|also|now|usually)\\s+)*(?:gives?|sends?|pays?|transfers?|deposits?)\\s+(?:me|us)\\s+(${N})\\s+(?:for\\s+([^\\d,;]{2,30}?)\\s+)?(${EVERY_SO_OFTEN})(?:\\s+for\\s+([^\\d,;\\n]{2,30}?))?${STOPS}`,
    (found, who, sum, what, often, what2) => (/\b(?:boss|work|employer|company|job)$/i.test(who) ? `i earn ${sum} ${often}` : `i get ${sum} ${what || what2 ? `${(what || what2).replace(/^(?:the|my|our)\s+/i, '')} money ` : ''}from ${who} ${often}`)),
  // "Sam gives me 200": it is there. "Sam pays me 200" may still have to come.
  rule(`^((?!(?:i|we|it|that|this|which|who)\\s)(?:(?:my|our|the)\\s+)?\\p{L}[\\p{L}'’-]*)\\s+(give|send)s\\s+(me|us)\\s+(${N})$`, (found, who, does, me, sum) => `${who} ${does === 'give' ? 'gave' : 'sent'} ${me} ${sum}`),
  // "Gave my wife 5000 from my salary", "gave my wife my salary 5000", "sent my salary to my wife 5000"
  rule(`^${GAVE_ON}\\s+([^\\d,]{2,40}?)\\s+(${N})\\s+(?:out\\s+)?(?:of|from)\\s+${MY_PAY}$`, '$1 $3 to $2'),
  rule(`^${GAVE_ON}\\s+([^\\d,]{2,40}?)\\s+${MY_PAY}\\s+(?:of\\s+)?(${N})$`, '$1 $3 to $2'),
  rule(`^${GAVE_ON}\\s+${MY_PAY}\\s+(?:of\\s+)?(?:(${N})\\s+)?to\\s+(?!(?:my\\s+|the\\s+)?(?:\\p{L}+\\s+)?(?:savings?|account|bank|card)${END})([^\\d,]{2,40}?)(?:\\s+(${N}))?$`,
    (found, sent, sum, who, later) => (Boolean(sum) === Boolean(later) ? found : `${sent} ${sum || later} to ${who}`)),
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
    if (m && !IS_WHEN.test(m[1])) return [...m[2].matchAll(one)].map(day => `${m[1]} ${day[sum]} ${/^(?:just\s+)?now$/i.test(day[when]) ? 'today' : day[when]}`).join('\n');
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
