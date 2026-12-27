// Enough Afrikaans to read what somebody tells about their money: "ek verdien 22000 per maand", "my huur is 6500".
// Only such a sentence is put in English. "Huur 6500" stays as it is: that is what they call the expense. Pure functions.

const COMES_IN = '(?:salaris|loon|pensioen|toelae|toelaag|betaaldag)';
const PAID_FOR = '(?:huur|salaris|loon|pensioen|(?:kar\\s?)?paaiement|lening|verband|huislening|versekering|medies(?:e(?:\\s+fonds)?)?|krag|elektrisiteit|skoolgeld|begroting|doel|spaargeld|kos|kruideniersware|brandstof)';
// "Begroting kruideniersware 5000", "doel vakansie 20000", "spaar 1000 vir vakansie"
const ORDERS = /^(?:(?:stel|maak|nuwe|my|ons|'n)\s+)*(?:begroting|doel(?:wit)?)\s+(?:vir\s+)?\p{L}[^\n]*\d|^(?:(?:ek|ons)\s+)?(?:(?:wil|gaan)\s+)?(?:nog\s+)?spaar\s[^\n]*(?:\d|\svir\s)/iu;
const WILL_SAVE = /^(?:(?:ek|ons)\s+)?(?:wil|gaan|moet|sal|probeer(?:\s+om)?)\s+(?:nog\s+)?(\S*\d\S*(?:\s\d{3})*)(\s+(?:per|elke)\s+maand)?\s+(?:vir\s+([^\d\n]+?)\s+)?(?:te\s+)?spaar(?:\s+vir\s+([^\d\n]+))?$/i;
const SAVED = /^(?:(?:ek|ons)\s+)?het\s+(?:nog\s+)?(\S*\d\S*(?:\s\d{3})*)\s+(?:vir\s+([^\d\n]+?)\s+)?gespaar(?:\s+vir\s+([^\d\n]+))?$/i;
const TELLS = new RegExp(`(?:^|[\\s,.;])(?:(?:ek|ons)\\s+(?:verdien|kry|betaal|spandeer)\\s(?=[^,;\\n]*\\d)|(?:my|ons|die)\\s+${PAID_FOR}\\s+is\\s|${COMES_IN}\\s+(?:[^,;\\n]*\\s)?(?:kom|is)\\s[^,;\\n]*\\d)`, 'i');

const ENGLISH = [
  [/\bons(?=\s+(?:verdien|kry|betaal|spandeer))/gi, 'we'], [/\bons\b/gi, 'our'], [/\bek\b/gi, 'i'], [/\bdie\b/gi, 'the'],
  [/\bverdien\b/gi, 'earn'], [/\bkry\b/gi, 'get'], [/\bbetaal\b/gi, 'pay'], [/\bspandeer\b/gi, 'spend'],
  // "Salaris 31000 kom die 25ste in", "kom op die 25ste in", "kom in op die 25ste"
  [/\bkom\s+(?:in\s+)?(?:op\s+)?(?:the|die)\s+(\d{1,2})(?:ste|de)(?:\s+in)?\b/gi, 'comes in on the $1th'], [/\b(?:the|die)\s+(\d{1,2})(?:ste|de)\b/gi, 'the $1th'],
  [/\b(?:per|elke)\s+maand\b|\bmaandeliks\b/gi, 'every month'], [/\bop\s+(?:the|die)\s+(\d{1,2})(?:ste|de)\b/gi, 'on the $1th'],
  [/\ben\b/gi, 'and'], [/\bvir\b/gi, 'for'], [/\bop\b/gi, 'on'],
  [/\bbetaaldag\b/gi, 'payday'], [/\bpensioen\b/gi, 'pension'], [/\b(?:toelae|toelaag)\b/gi, 'grant'],
  [/\bhuur\b/gi, 'rent'], [/\b(?:salaris|loon)\b/gi, 'salary'], [/\bkar\s?paaiement\b/gi, 'car payment'], [/\bpaaiement\b/gi, 'instalment'],
  [/\b(?:huislening|verband)\b/gi, 'bond'], [/\blening\b/gi, 'loan'], [/\bversekering\b/gi, 'insurance'], [/\bmedies(?:e(?:\s+fonds)?)?\b/gi, 'medical aid'],
  [/\b(?:krag|elektrisiteit)\b/gi, 'electricity'], [/\bskoolgeld\b/gi, 'school fees'], [/\bbegroting\b/gi, 'budget'], [/\bdoel\b/gi, 'goal'],
  [/\bdoelwit\b/gi, 'goal'], [/\bspaar\b/gi, 'save'], [/\bspaargeld\b/gi, 'savings'], [/\bkruideniersware\b/gi, 'groceries'], [/\bkos\b/gi, 'food'], [/\bbrandstof\b/gi, 'fuel'],
];

// "Moet die huur 5200 vrydag betaal", "wil skoene koop vir 800", "netflix 199 gekanselleer": a plan, or something that is over.
// Only the verb is put in front, in English: that is how plans.js and bills.js know them.
const START = '(^|(?:[;\\n]|[,.](?!\\d))\\s*|\\s(?:en|and)\\s+)(?:(?:ek|ons)\\s+)?';
const THING = '((?:(?!\\s(?:en|and)\\s)(?:[^,;.\\n]|[,.](?=\\d)))+?)';
const THINGS = '((?:[^,;.\\n]|[,.](?=\\d))+?)'; // "melk 30 en brood 20"
const END = '(?=\\s*(?:$|[;\\n]|[,.](?!\\d)|\\s(?:en|and)\\s))';
const PLANS = [
  [`${START}(?:moet|sal|gaan)\\s+(?:nog\\s+)?${THING}\\s+betaal${END}`, '$1must pay $2'],
  [`${START}(?:wil|moet|sal|gaan|beplan\\s+om)\\s+(?:(?:nog|graag)\\s+)*${THINGS}\\s+(?:te\\s+)?koop(?:\\s+(?:vir\\s+)?(\\S*\\d[^,;\\n]*?))?${END}`, (found, start, thing, sum) => `${start}want to buy ${thing}${sum ? ` ${sum}` : ''}`],
  [`${START}het\\s+${THING}\\s+nodig(?:\\s+(\\S*\\d[^,;\\n]*?))?${END}`, (found, start, thing, sum) => `${start}need ${thing}${sum ? ` ${sum}` : ''}`],
  [`${START}(?:het\\s+)?(?:my\\s+)?${THING}\\s+(?:(?:is|reeds|klaar)\\s+)*gekanselleer${END}`, '$1cancelled $2'],
].map(([words, english]) => [new RegExp(words, 'gi'), english]);
const PLANNED = /\b(?:betaal|koop|nodig|gekanselleer)\b/i;

const replaceAll = (text, rules) => rules.reduce((said, [words, english]) => said.replace(words, english), text);

/** @returns {string} the same text when it tells nothing in Afrikaans */
export function inEnglish(text) {
  if (TELLS.test(text) || ORDERS.test(text)) return replaceAll(text, ENGLISH);
  if (WILL_SAVE.test(text)) return text.replace(WILL_SAVE, (_, sum, monthly, before, behind) => `i want to save ${sum}${monthly ? ' a month' : ''}${before || behind ? ` for ${before || behind}` : ''}`);
  if (SAVED.test(text)) return text.replace(SAVED, (_, sum, before, behind) => `saved ${sum}${before || behind ? ` for ${before || behind}` : ''}`);
  return PLANNED.test(text) ? replaceAll(text, PLANS) : text;
}
