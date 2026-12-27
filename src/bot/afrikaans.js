// Enough Afrikaans to read what somebody tells about their money: "ek verdien 22000 per maand", "my huur is 6500".
// Only such a sentence is put in English. "Huur 6500" stays as it is: that is what they call the expense. Pure functions.

const COMES_IN = '(?:salaris|loon|pensioen|toelae|toelaag|betaaldag)';
const PAID_FOR = '(?:huur|salaris|loon|pensioen|(?:kar\\s?)?paaiement|lening|verband|huislening|versekering|medies(?:e(?:\\s+fonds)?)?|krag|elektrisiteit|skoolgeld|begroting|doel|spaargeld|kos|kruideniersware|brandstof)';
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
  [/\bspaargeld\b/gi, 'savings'], [/\bkruideniersware\b/gi, 'groceries'], [/\bkos\b/gi, 'food'], [/\bbrandstof\b/gi, 'fuel'],
];

/** @returns {string} the same text when it tells nothing in Afrikaans */
export const inEnglish = text => (TELLS.test(text) ? ENGLISH.reduce((said, [words, english]) => said.replace(words, english), text) : text);
