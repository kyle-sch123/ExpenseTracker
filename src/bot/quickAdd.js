// Reads typed expenses such as "coffee 45" or "R250 petrol at Engen yesterday".
//
// Pure functions, no database and no AI: this handles the everyday messages
// instantly and for free. It only keeps what it is sure about. A message that
// is clearly not spending gives null; one that could be read two ways gets
// `unsure`, and the handler then asks Gemini first.

import { SPAN_OF_TIME, addDays, addMonths, extractDate, findAhead, findDate, nearestMonthDay, readDeadline } from '../utils/dates.js';
import { parseNumber, round2 } from '../utils/money.js';
import { wordsToDigits } from '../utils/numberWords.js';
import { cut } from '../utils/text.js';
import { findMerchant, inOneWord, normalizeMerchant } from '../config/merchants.js';
import { categoryLabel, isIncomeCategory, matchCategory } from '../config/categories.js';
import { spellOut } from './emoji.js';
import { takeNumbers } from './longNumbers.js';

export const PAYMENT_METHODS = ['Cash', 'Card', 'Online', 'EFT'];

const PAYMENT_WORDS = [
  ['Capitec Pay', 'capitec pay'],
  ['PayShap', 'payshap', 'pay shap'],
  ['SnapScan', 'snapscan', 'snap scan'],
  ['Zapper', 'zapper'],
  ['Apple Pay', 'apple pay'],
  ['Google Pay', 'google pay'],
  ['Samsung Pay', 'samsung pay'],
  ['eWallet', 'e-wallet', 'ewallet', 'cash send', 'cashsend', 'send-imali', 'instant money'],
  ['Debit order', 'debit order'],
  ['Store account', 'store account', 'store card', 'on account'],
  ['Voucher', 'gift voucher', 'gift card', 'voucher'],
  ['Loyalty points', 'loyalty points', 'ebucks', 'e-bucks', 'points'],
  ['EFT', 'bank transfer', 'eft', 'transfer'],
  ['Credit card', 'credit card', 'kredietkaart'], // not from the bank yet, so a way of paying of its own
  ['Card', 'debit card', 'cheque card', 'card', 'credit', 'debit', 'visa', 'mastercard', 'amex', 'tap', 'kaart'],
  ['Cash', 'cash', 'kontant'],
  ['Online', 'online'],
];

const CURRENCY_SYMBOLS = { r: 'ZAR', $: 'USD', us$: 'USD', '€': 'EUR', '£': 'GBP', n$: 'NAD' };
const CURRENCY_WORDS = {
  rand: 'ZAR', rands: 'ZAR', bucks: 'ZAR', zar: 'ZAR', r: 'ZAR',
  usd: 'USD', dollar: 'USD', dollars: 'USD', eur: 'EUR', euro: 'EUR', euros: 'EUR',
  gbp: 'GBP', pound: 'GBP', pounds: 'GBP', quid: 'GBP', aud: 'AUD', cad: 'CAD', nzd: 'NZD',
  chf: 'CHF', jpy: 'JPY', yen: 'JPY', cny: 'CNY', inr: 'INR', rupees: 'INR', nad: 'NAD',
  bwp: 'BWP', pula: 'BWP', aed: 'AED', dirham: 'AED', dirhams: 'AED', kes: 'KES', ngn: 'NGN',
  mzn: 'MZN', meticais: 'MZN', zmw: 'ZMW', kwacha: 'ZMW', lsl: 'LSL', szl: 'SZL', thb: 'THB', baht: 'THB',
};

const NUMBER = [
  '\\d{1,3}(?:[ \\u00a0]\\d{3})+(?:[.,]\\d{1,2})?', // 1 299,50
  '\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?', // 1,299.50
  '[1-9]\\d{0,2}(?:\\.\\d{3})+(?:,\\d{1,2})?', // 1.299,50 and 8.500
  '\\d+(?:[.,]\\d{1,2})?',
].join('|');
const CURRENCY_WORD_LIST = Object.keys(CURRENCY_WORDS).sort((a, b) => b.length - a.length).join('|');
// "k" (thousands) and "c" (cents) only count when glued to the number: "2k", "50c", never "2 kotas".
// A number that runs into a letter, a dash or a slash is part of a name, a unit or a date.
const AMOUNT = new RegExp(
  `(?<![\\w.,:/-])([+-])?(US\\$|N\\$|R|\\$|€|£|(?:${CURRENCY_WORD_LIST})\\s)?\\s?(${NUMBER})(?:(k)\\b|(c)\\b)?(?:\\s?(${CURRENCY_WORD_LIST})\\b|\\s?(\\$|€|£))?(?![\\d:/\\p{L}]|[.,]\\d|-[\\d\\p{L}]|\\+(?=\\s|$))`,
  'giu'
);
// Numbers that describe something other than money: "2l milk", "10gb", "x2", "15%".
const UNIT_AFTER = /^\s?(?:%|x\b|kg|kilos?\b|g\b|gr\b|grams?|mg|ml|l\b|lt\b|litres?|liters?|gb|mb|km|kms|cm|mm|m\b|min\b|mins|minutes?\b|hours?|hrs?|days?\b|weeks?\b|months?\b|years?\b|pack\b|packs\b|cases?\b|pcs|pieces?|pc|people|pax|st\b|nd\b|rd\b|th\b|am\b|pm\b|units\b|kwh|ppm\b|ways?\b|stars?\b|degrees\b|sleeps\b)/i;

// "3 nights 2400", "2 adults 1 kid 320", "airbnb 2400 3 nights": how many, next to what it cost.
const COUNTED = '(?:nights?|days?|bottles?|cans?|tins?|loaves|cups?|glasses|plates?|slices?|pieces?|trays?|box(?:es)?|bags?|packs?|packets?|cases?|crates?|rooms?|tickets?|seats?|lines?|games?|rounds?|rides?|lessons?|sessions?|classes|adults?|kids?|child(?:ren)?|people|persons?|guests?|students?|pensioners?|large|medium|small)\\b';
const DISCOUNT = '(?:discount|off|voucher|coupon|(?:xtra\\s+)?savings?|smart\\s+shopper|points|loyalty)';
const IS_DISCOUNT = new RegExp(`^\\s*${DISCOUNT}\\b`, 'i');
const COUNTED_AFTER = new RegExp(`^\\s+${COUNTED}`, 'i');
const ONLY_COUNTS = new RegExp(`^\\D*(?:\\b(?:\\d|1[0-2])\\s+${COUNTED}\\D*)+$`, 'i');
// Numbers that belong to a name. Their digits are hidden before amounts are looked for.
const NAMED_NUMBERS = [
  /\b(?:unleaded|petrol|ulp)\s+9[35]\b|\b9[35]\s+(?:unleaded|octane)\b/gi,
  // "shoes size 7 899", "school fees grade 4 950": the first number says which one, the second what it cost.
  /\b(?:size|grades?|gr|stage|level|term|year|room|flat|unit|house|shop|door|bay|lot|table|gate|block|class|bus|route|platform|channel|episode|season|page|chapter|windows|iphone|galaxy|playstation)\s+(?:[a-z]\s+)?\d{1,3}(?:\s*(?:and|&|to|-)\s*\d{1,3})?(?=\s+(?:r\s?)?\d)/gi,
  /\b(?:stand|erf|plot|policy|account|acc|meter|invoice|order|ref|reference)\s+(?:(?:number|no|nr)\.?\s+)?#?\d{1,9}(?=\s+(?:r\s?)?\d)/gi,
  /\b(?:tray|box|pack|packet|bag|case|crate|set|carton)s?\s+of\s+\d{1,3}\b/gi,
  /\b9[35]\s+petrol\b(?=\s+(?:for\s+)?(?:r\s?)?\d{2,}[\d.,]*\s*(?:$|[,;]))/gi,
  /\bstreetwise\s+\d\b/gi,
  /\b702\s+(?:radio|talk)\b|\bradio\s+702\b|\b94[.,]7\b|\b5\s?fm\b/gi,
  /\b7\s+up\b|\b7\s+eleven\b|\broute\s+66\b|\bxbox\s+360\b|\bsixty\s+60\b|\bformula\s+1\b/gi,
  /\b\d\s+colou?rs?\b/gi,
  /\b(?:card|account|acc|number)\s+ending\s+(?:(?:in|on|with)\s+)?\d{3,4}\b/gi,
  /\b\d\s+for\s+\d\b/gi, // "3 for 2"
  /\b\d{1,2}\s+to\s+\d{1,2}\b/gi, // "9 to 5"
  /\b\d{1,5}[a-z]?\s+(?:\p{L}+\s+){1,2}(?:road|rd|street|str|st|avenue|ave|drive|dr|lane|close|crescent|way|straat|weg)\b/giu,
];
// "bus 201 fare 18", "table 4 dinner 850": next to a real amount, the number after these is a label.
const LABEL_BEFORE = /\b(?:room|flat|unit|stage|grade|size|level|platform|channel|block|erf|class|gate|table|hp|bus|route|job|invoice|quote|order|ref|reference|number|nr|model|version|day|week|episode|season|page|chapter|windows|iphone|galaxy|covid|playstation|stand|erf|plot|units|token)\s+(?:[a-z]\s+)?$/i;
// "House 2 levy 900", "policy 123456 premium 450", but "house 1200 garden 300"
const isLabel = (before, value) => LABEL_BEFORE.test(before) || (value < 100 && /\b(?:house|shop|term|door|lot|bay|year)\s+$/i.test(before)) || (value >= 10_000 && /\b(?:policy|account|acc|contract|member|case)\s+$/i.test(before));

// "dad ewallet me 300": the way it was sent is used as the word for sending it.
const GAVE = '(?:sent|gave|paid|e-?wallet(?:ed)?|transferred|refunded|eft(?:\'?d|ed)?|payshap(?:ped)?|cash\\s?sen[dt]|deposited)';
const INCOME_CUES = new RegExp(`^\\s*\\+|\\b(?:salary|salaris|got paid|been paid|was paid|get paid|received|receive|income|earned|earn|payslip|wages|bonus|13th cheque|commission|dividends?|cashback|sold|payout|paid out|winnings|won|tips|pay ?day)\\b|\\b${GAVE}\\s+(?:me|us)\\b|\\bgot\\s+(?:my|the|our)\\s+[\\p{L}\\s]{2,30}\\s+back\\b|\\bback from\\b|\\bfrom\\s+(?:a\\s+|my\\s+|the\\s+)?(?:customer|client)s?\\b|\\b(?:tenant|lodger|boarder)s?\\b|\\bgot\\s+(?:my|our|the)\\s+(?:\\p{L}+\\s+){0,3}(?:money|payout|pay|wages|share)\\b|\\bdeposit\\s+back\\b`, 'iu');
// "domestic wages", "nanny's salary": what they pay somebody, and not what they earn.
const WAGES_PAID = /\b(?:domestic|maid|housekeeper|cleaner|gardener|garden|nanny|au pair|staff|helper|worker|driver|employee)(?:\s+worker)?(?:'?s)?\s+(?:wages?|salary|pay|bonus)\b/i;
// "got R500 from mom", "got 450 cash for the callout"
const GOT_MONEY = /^(?:(?:i|we)\s+)?(?:just\s+)?(?:got\s+(?:back\s+)?(?:r\s?)?\d[\d.,]*k?\s+(?:rands?\s+|bucks\s+)?(?:back|from|cash|for)\b|made\s+(?:r\s?)?\d)/i;
// "300 from mom", "got money from dad 500": from a person, and nothing that was bought.
const ONLY_MONEY = /^(?:(?:some|my|the)\s+)?(?:money|cash|e-?wallet|rent|maintenance|allowance|pocket\s+money|payment|transfer|deposit|eft|papgeld)?$/i;
// "kids dad paid 1500 maintenance": what somebody else pays is for them.
const PAID_TO_THEM = /^(?!(?:i|we)\b)[\p{L}' -]+\s+paid\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:maintenance|child\s+support|papgeld)$/iu;
// "Thabo paid 500": to me or by me? Read as money in, and ask Gemini.
const SOMEONE_PAID = /^(?!(?:i|we|ive|i've|just)\s)[\p{L}'-]+(?:\s[\p{L}'-]+)?\s+(?:(?:has|have|just|already|finally|also|now)\s+){0,2}(?:paid|returned|gave|sent|transferred)\s+(?:back\s+)?[r$€£]?\s?\d[\d\s.,]*k?(?:\s?(?:rands?|dollars?|euros?|pounds?|usd|eur|gbp))?$/iu;
// "School fees paid 4000" says what was paid. Insurance and a medical aid may have paid out.
const THING_PAID = /^(?!jean\b|.*\b(?:insurance|medical aid|sars|uif|grant)\b)(.+?)\s+(?:(?:just|already|finally)\s+)*paid\s+(?!back\b)/i;
const REFUND_CUES = /\b(?:refund(?:ed)?|money back|returned|took\s+(?:\p{L}+\s+){1,4}back)\b/iu;
// "takealot paid me back 250", "checkers gave 60 back"
const SHOP_PAYS_BACK = /^(.+?)\s+(?:has\s+)?(?:(?:paid|gave|sent)\s(?:.*\s)?back\b|(?:repaid|reimbursed)\b)/i;
const QUESTION = /^(?:what|whats|what's|how|hows|how's|when|where|which|who|whose|why|(?:can|could|should|shall|will|would|may|must|do|does|did|is|are|was|were|have|has)\s+(?:i|we|you|he|she|they|it|my|our|the|there|this)|does|am i|(?:kan|moet|sal|mag)\s+(?:ek|ons|jy|julle)|show me|show my|show all|list|compare|tell me|give me|hoeveel|wat|wanneer|waar)\b|\?\s*$/i;

const SECRET = /\b(?:pin|otp|password|passcode)\b|\bcode\s+is\b|^(?:the\s+)?code\b/i;
const PHONE = /(?:^|\D)0\d{2}[ -]?\d{3}[ -]?\d{4}(?!\d)|\+27\s?\d/;

// Clearly not spending, whatever number is in it. Nothing is saved for these.
const NOT_SPENDING = [
  /^(?:if|what if|suppose|imagine)\b/i, // "if I save 500 a month"
  /\bi wish\b|\bwish i\b/i,
  /\b(?:lend|borrow|give|send|pay) me\b|^i need\b|^(?:please\s+)?(?:lend|send)\b/i, // requests
  /^(?:i\s+)?(?:want|plan|hope|would like|will|must|should|have|need|intend|am going|am planning|am trying)\s+to\b/i, // plans
  /^(?:remind me|don'?t forget|remember to)\b|\bforgot(?:ten)?\s+to\b/i,
  /^(?:save|saved|saving|budget|goal|limit)\b/i,
  /\b(?:lent|loaned|borrowed|owes?)\b/i, // loans have their own commands
  SECRET,
  PHONE,
  /\b(?:is|are|it's|its) now\b|\bprice of\b|\b(?:went|gone|going|goes) up\b|\b(?:a|per) lit(?:re|er)\b/i, // what things cost
  /^test(?:ing)?\b|\btesting$/i,
  /^(?:spend|spent|spending|expenses|total)\b.*\b(?:from|between|since)\b/i, // a question about a period
  /^(?:turning|i'?m|i am|aged?)\s+\d/i,
  /\binterest(?:\s+rate)?\s+(?:is\s+|of\s+|at\s+)?\d{1,2}[.,]\d(?:\s?%|\s*$)/i, // "home loan interest 11.5" is a rate
  /^(?:i|we)(?:'ve\s+got|\s+(?:still\s+|only\s+)?have)\s+(?:r\s?)?\d[\d\s.,]*k?\s+left\b/i, // what they have, not what they spent
  /^(?:room|flat|unit|stage|level|grade|size|day|week|windows|iphone|covid|channel|platform)\s+\d{1,3}\b(?!.*\d)|\bload\s?shedding\b|^stage\s+\d\b/i,
  /\bmy (?:number|address|age|birthday) is\b|^i live\b/i,
  // Corrections of an earlier entry are read in corrections.js. What is left must not become a new expense.
  /^(?:no|nope|nee|not|sorry|oops|actually|i meant|meant|it was|that was|was|should be)\b|\bnot\s+r?\d|\binstead of\b|\bshould (?:be|have been)\b|\bmistake\b|\bwrong\b/i,
  /^(?:change|edit|add|plus)\s+r?\d[\d.,]*(?:\s+(?:to\s+r?\d[\d.,]*|tip))?$/i,
  // "I didn't pay 500", "lunch wasn't 50"
  /^(?:(?:i|we|it|that|this|he|she|they|you)\s+)?(?:(?:(?:was|is|were|are|did|do|does|has|have|had|wo|ca|could|would|should)n'?t|cannot)\b|(?:(?:have|had|did|do|will|am|are)\s+)?(?:not|never)\b)|\b(?:was|is|were|are|did|does)n'?t\s+r?\s?[\d$€£]/i,
  /^(?:(?:no|nope|nee|ja|ag|sorry|oops|eish|askies|jammer)[\s,!.]+)+(?:it|that|dit)\s+(?:was|is)\b/i,
];
// Could be spending, could be something else: a second opinion first.
const WORKED_OUT = new RegExp(`\\d\\s+(?:less|minus)\\s+r?\\s?\\d[\\d.,]*(?:\\s?%|\\s+${DISCOUNT}\\b)|\\btip\\s+(?:(?:of|was|is)\\s+)?\\d[\\d.,]*\\s?%|\\d\\s?%\\s*tip\\b`, 'gi'); // readMoney() works these out
const UNSURE_CUES = [
  /\b(?:withdrew|withdrawal|withdraw|drew|took out|atm)\b(?!\s+(?:fees?|charges?)\b)/i, // moving money is not spending it
  /\b(?:job|quote|quotation)\b/i, // money in or money out?
  /\b(?:less|minus|twice(?! an? (?:week|month|year)))\b|\bcosts\b|\bis always\b/i,
  // "Half of 900", "double what it was". "Half chicken 90" and "double burger 120" are just names.
  /\b(?:double|half)(?![- ]yearly)(?=\s*(?:$|[,.;]|r?\s?\d)|\s+(?:of|the|that|this|what|it|is|was|my|for|from|to|by|with|on)\b)/i,
  /\b(?:because|and then|after that|but)\b/i, // a story
  /\d\s?%/,
  /=\s*(?:r\s?)?\d/i, // a sum that does not add up
];

const FILLER = new Set([
  'i', 'we', 'ive', "i've", 'just', 'have', 'had', 'spent', 'spend', 'spending', 'paid', 'pay', 'paying', 'payed',
  'bought', 'buy', 'buying', 'got', 'get', 'purchased', 'purchase', 'cost', 'costs', 'costing', 'for', 'on', 'of', 'the',
  'a', 'an', 'my', 'our', 'some', 'was', 'were', 'is', 'it', 'its', "it's", 'this', 'that', 'to', 'in', 'with', 'by', 'via', 'using', 'and',
  'at', 'from', 'worth', 'total', 'altogether', 'came', 'about', 'around', 'approx', 'roughly', 'today', 'expense', 'expenses',
  'add', 'log', 'record', 'please', 'pls', 'also', 'then', 'me', 'received', 'receive', 'income', 'earned', 'been',
  'betaal', 'vir', 'gekoop', 'het', 'ek', 'die', "'n", 'refund', 'refunded', 'repaid', 'reimbursed', 'wait', 'gave', 'sent', 'put', 'back',
  'yoh', 'eish', 'haibo', 'sho', 'ngithenge', 'ngikhokhe', 'took', 'transferred', 'into', 'onto', 'towards', 'actually', 'really', 'already',
  'has', 'finally', 'accidentally', 'made', 'again', 'ugh', 'argh', 'thanks', 'thx', 'dankie',
]);

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAY = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday)';
const COUNTS = {
  a: 1, an: 1, one: 1, two: 2, second: 2, '2nd': 2, other: 2, three: 3, third: 3, '3rd': 3, four: 4, fourth: 4, '4th': 4,
  five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const COUNT = `(\\d{1,2}|${Object.keys(COUNTS).filter(w => w.length > 2).join('|')})`;
const count = word => COUNTS[word.toLowerCase()] ?? Number(word);
const every = (frequency, interval, more) => ({ frequency, ...(interval > 1 && { interval }), ...more });
const BASE = { week: 'weekly', month: 'monthly', year: 'yearly' };

// [pattern, match => { frequency, interval?, day?, weekday? }]. `interval` is "every N", left out when 1.
const FREQUENCY_RULES = [
  [new RegExp(`\\b(?:every|each)(?=\\s+(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?${MONTH}\\b)`, 'i'), () => ({ frequency: 'yearly', keep: 'on' })],
  // "By month end" is a deadline for one payment, which dates.js reads.
  [/(?<!\b(?:by|before|until|till)\s+(?:the\s+)?)(?:\b(?:(?:on|at)\s+)?(?:the\s+)?(?:last\s+day|end)\s+of\s+(?:the\s+|every\s+|each\s+)?month\b|\b(?:(?:at|on)\s+)?month[- ]?end\b(?!\s+(?:(?:food|grocery)\s+)?(?:shop(?:ping)?|groceries)\b))/i, () => ({ frequency: 'monthly', day: 31 })],
  [new RegExp(`\\b(?:every|each)\\s+${COUNT}\\s+${WEEKDAY}\\b`, 'i'), m => every('weekly', count(m[1]), { weekday: m[2].toLowerCase() })],
  [new RegExp(`\\b(?:every|each)\\s+${COUNT}\\s+(week|month|year)s?\\b`, 'i'), m => every(BASE[m[2].toLowerCase()], count(m[1]))],
  // "weekly on fridays", "every week on friday" and just "on fridays"
  [new RegExp(`\\b(?:(?:weekly|(?:every|each|once\\s+a)\\s+week)\\s+(?:on\\s+)?(?:a\\s+)?${WEEKDAY}s?|on\\s+${WEEKDAY}s)\\b`, 'i'), m => ({ frequency: 'weekly', weekday: (m[1] || m[2]).toLowerCase() })],
  [/\b(?:fortnightly|bi-?weekly|every\s+fortnight|twice\s+(?:a|per)\s+month|twice\s+monthly)\b/i, () => every('weekly', 2)],
  [/\b(?:quarterly|termly|(?:every|each|per|a)\s+(?:quarter|term))\b/i, () => every('monthly', 3)],
  [/\b(?:twice\s+(?:a|per)\s+year|twice\s+yearly|half[- ]yearly|bi-?annual(?:ly)?|semi-?annual(?:ly)?)\b/i, () => every('monthly', 6)],
  // One bill has one day, so twice a week is a week's worth: `times` multiplies the amount.
  [/\b(?:twice\s+(?:a|per|every)\s+week|twice\s+weekly|two\s+times\s+a\s+week|2\s?x\s+(?:a|per)\s+week)\b/i, () => ({ frequency: 'weekly', times: 2 })],
  [/\bonce\s+(?:a|per|every)\s+(week|month|year)\b/i, m => every(BASE[m[1].toLowerCase()], 1)],
  [/\b(?:is\s+|are\s+)?due\s+(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b(?:\s+(?:of\s+)?(?:the|every|each)\s+month)?(?!\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i, m => ({ frequency: 'monthly', day: Number(m[1]) })],
  [/\b(?:every|each)\s+(?:month\s+)?(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:of\s+)?(?:the\s+|every\s+|each\s+)?month)?\b(?!\s*(?:day|week|month|year))/i, m => ({ frequency: 'monthly', day: Number(m[1]) })],
  [/\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:every|each)\s+month\b/i, m => ({ frequency: 'monthly', day: Number(m[1]) })],
  // "Monthly shopping 3500" is what they bought for the month.
  // "pm" only straight after the amount: "rent 8000 pm". After "at 6" it is a time, which is removed before this.
  [/(?:\b(?:every\s+month|each\s+month|monthly(?!\s+(?:(?:food|grocery)\s+)?(?:shop(?:ping)?|groceries)\b)|per\s+month|(?<!\b(?:for|over)\s+)a\s+month|p\/m)|\/\s?month|(?<=\d\s?)pm)\b(?!\s+ago\b)(?:\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?)?/i, m => ({ frequency: 'monthly', day: m[1] ? Number(m[1]) : null })],
  [new RegExp(`\\b(?:every|each)\\s+${WEEKDAY}\\b`, 'i'), m => ({ frequency: 'weekly', weekday: m[1].toLowerCase() })],
  [/\b(?:every\s+week|each\s+week|weekly(?!\s+(?:(?:food|grocery)\s+)?(?:shop(?:ping)?|groceries)\b)|per\s+week|(?<!\b(?:for|over)\s+)a\s+week|p\/w)\b(?!\s+ago\b)/i, () => ({ frequency: 'weekly' })],
  [/\b(?:every\s+year|each\s+year|yearly|annually|per\s+year|(?<!\b(?:for|over)\s+)a\s+year|per\s+annum|p\.?a\.?|p\/a)\b(?!\s+ago\b)/i, () => ({ frequency: 'yearly' })],
];
const FREQUENCY_WORDS = /\b(?:monthly|every\s+month|each\s+month|per\s+month|a\s+month|p\/m)\b/i;

// "at 6 pm", "14:30", "8pm": a time is not an amount, a shop or a rhythm.
const TIME = /\s*\b(?:at|@|around|by|before|after|until|till)\s+\d{1,2}(?:[:h.]\d{2})?\s?(?:am|pm)\b|\b\d{1,2}[:h]\d{2}(?:\s?(?:am|pm))?\b|\b(?:[1-9]|1[0-2])\s?(?:am|pm)\b/gi;

const STARTS = new RegExp(`\\b(?:(?:next|first)\\s+)?(?:starting|starts?|beginning|begins|from|due|renews?|payable)\\s+(?:on\\s+|from\\s+|in\\s+)?(?=(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\b|${MONTH}\\b|next\\b|tomorrow\\b|today\\b|\\w+day\\b)`, 'i');
const IN_MONTH = new RegExp(`\\b(?:on|in|every|each)\\s+(${MONTH})\\b(?:\\s+(\\d{4}))?`, 'i');
const LEAP_DAY = /\b29(?:th)?\s+(?:of\s+)?feb|\bfeb(?:ruary)?\s+29/i;

const DEADLINE = new RegExp(`\\b(?:by|before)\\s+(?=(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\b|${MONTH}\\b|next\\b|tomorrow\\b|\\w+dag\\b|\\w+day\\b)`, 'i');

/** When a bill is first due: "on 3 march", "starting 1 feb", "in june", "before friday". */
function extractFirstDue(text, today) {
  const plain = text.replace(STARTS, 'on ').replace(DEADLINE, 'on ');
  const dated = extractDate(plain, today, { future: true });
  if (dated.date > today && /\bbefore\s/i.test(text.match(DEADLINE)?.[0] || '')) dated.date = addDays(dated.date, -1);
  // A bill on 29 February stays on the 29th, also when it starts in a year without one.
  if (dated.date) return { ...dated, day: LEAP_DAY.test(plain) ? 29 : Number(dated.date.slice(8)) };
  const month = plain.match(IN_MONTH);
  if (!month) return { date: null, rest: text };
  const { date } = extractDate(`1 ${month[1]} ${month[2] || ''}`, today, { future: true });
  return { date, day: 1, rest: squeeze(plain.replace(month[0], ' ')) };
}

// "gym 500 monthly until June", "ends in December 2027", "till the end of the year": when a bill stops.
const LASTS_UNTIL = /(?:^|[\s,]+)(?:until|till?|up\s+to|(?:and\s+|it\s+|which\s+)?(?:ends|ending))\s+(?:in\s+|on\s+)?(?:the\s+)?/i;
const WHOLE_MONTH = new RegExp(`^(?:end\\s+of\\s+)?(?:next\\s+)?(${MONTH})(?:\\s+(\\d{4}))?(?![\\w'-]|\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?!\\s*rand))`, 'i');
const ITS_WEEKDAY = new RegExp(`^${WEEKDAY}\\s+(?=(?:the\\s+)?\\d)`, 'i'); // "Friday 15 January"
const YEAR_END = /^(?:end\s+of\s+(?:the|this)\s+year|year[- ]end)\b/i;

/** The last day of a bill, taken out of the text: { until: null } when it says none. */
function takeUntil(text, today) {
  const m = text.match(LASTS_UNTIL);
  let after = m ? text.slice(m.index + m[0].length).replace(ITS_WEEKDAY, '') : '';
  let until = null;
  const month = after.match(WHOLE_MONTH);
  const year = after.match(YEAR_END);
  if (year) [until, after] = [`${today.slice(0, 4)}-12-31`, after.slice(year[0].length)];
  else if (month) {
    const { date } = extractDate(`1 ${month[1]} ${month[2] || ''}`, addDays(`${today.slice(0, 7)}-01`, -1), { future: true });
    until = date && addDays(addMonths(date, 1), -1);
    after = after.slice(month[0].length);
  } else {
    const { date, index, found } = findDate(after, today, { future: true });
    if (date && index === 0) [until, after] = [date, after.slice(found.length)];
  }
  return until >= today ? { until, rest: squeeze(`${text.slice(0, m.index)} ${after}`) } : { until: null, rest: text };
}

// "once off", "just once", "a one-time payment"
const ONCE = /\s(?:just\s+|only\s+)?(?:once(?:[- ]?off)?|(?:a\s+)?one[- ](?:time|off)(?:\s+payment)?)(?=[\s,.!]|$)/i;

const DAY_OF_MONTH = new RegExp(`\\b(?:(?:on|due|by)\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)\\b(?!\\s+(?:of\\s+)?${MONTH}\\b)`, 'i');
const MID_MONTH = /\b(?:(?:in\s+the\s+)?mid(?:dle)?(?:\s+of)?(?:\s+the)?[- ]?month)\b/i;

/** The day of the month a bill is due, said as "on the 1st", "3rd" or "mid month". */
function takeBillDay(text) {
  const m = text.match(MID_MONTH) || text.match(DAY_OF_MONTH);
  const day = m && (m[1] ? Number(m[1]) : 15);
  if (!day || day < 1 || day > 31) return { day: null, rest: text };
  return { day, rest: squeeze(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`) };
}

/** "the 1st", "25", "month end", "last day of the month" → 1, 25, 31, 31. Null for anything else. */
export function readBillDay(input) {
  const text = String(input || '').trim().replace(/[.!]+$/, '');
  const plain = text.match(/^(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:of\s+)?(?:every|each|the)\s+month)?$/i);
  if (plain) return Number(plain[1]) >= 1 && Number(plain[1]) <= 31 ? Number(plain[1]) : null;
  const spoken = extractFrequency(text) || takeBillDay(text);
  return spoken.day && !spoken.rest ? spoken.day : null;
}

// "4800 in 10x", "24000 over 10 months", "900 in 4 payments over 6 weeks": a price that is paid in parts.
const PLAIN_PARTS = '(?:(?:equal|monthly|weekly|easy|interest[- ]free)\\s+)*';
const SPREAD = new RegExp(`\\s(?:(?:paid|paying|payable|spread|split)\\s+)?(?:in\\s+(\\d{1,2})\\s*(?:[x×](?![\\p{L}\\d])|${PLAIN_PARTS}(?:payments|instal+ments|parts|terms)\\b)|over\\s+(\\d{1,2})\\s*${PLAIN_PARTS}(months|weeks|payments|instal+ments|terms)\\b)(?:\\s+over\\s+(\\d{1,2})\\s+(months|weeks)\\b)?`, 'iu');
// "6000 on lay-by 6 months", "6 months on terms": bought now, paid off month by month.
const TERMS = "(?:(?:(?:on|op)\\s+)?(?:a\\s+)?(?:lay[- ]?b(?:ye?|uy)|b[êe]rekoop)|on\\s+(?:terms|account|credit))";
// "laybye school shoes 600 3 months", "couch 9000 on account, 24 months": the same, with other words in between.
const TERMS_APART = [new RegExp(`(?:^|\\s)${TERMS}(?=[\\s,.!]|$)`, 'i'), /[\s,]+(?:(?:for|over|in)\s+)?(\d{1,2})\s*(months|weeks)(?=[\s,.!]|$)/i];
const ON_TERMS = new RegExp(`\\s(?:${TERMS}\\s+(?:(?:for|over)\\s+)?(\\d{1,2})\\s*(months|weeks)|(?:(?:for|over)\\s+)?(\\d{1,2})\\s*(months|weeks)\\s+${TERMS})(?=[\\s,.!]|$)`, 'i');
// "480 a month over 10 months": then the amount is one payment, not the whole price.
const ONE_PAYMENT = /\d\s*(?:rand\s+)?(?:(?:a|per|each|every)\s+(?:month|week)|monthly|weekly|p\/?[mw]\b|\/\s?(?:month|week)|each\b)|^\s*(?:i\s+)?spent\b/i;
const PAYMENTS_OF = new RegExp(`\\b(\\d{1,2})\\s*${PLAIN_PARTS}(?:payments|instal+ments)\\s+of\\s+(?=r?\\s?\\d)`, 'i');
const MAX_PARTS = 84;

/**
 * @param {boolean} asBill - "bill car 4500 over 24 months" names what is paid each month, "fridge 6000 over 12 months" the price
 * @returns {{ times: number, isTotal: boolean, isPlain?: boolean, rhythm: Object, rest: string }|null} `isTotal`: the amount is for all
 *   payments together; `isPlain`: it says in how many parts, and not how far apart
 */
function takeSpread(text, asBill) {
  const each = text.match(PAYMENTS_OF);
  if (each && Number(each[1]) > 1) return { times: Number(each[1]), isTotal: false, rhythm: { frequency: 'monthly' }, rest: text.replace(each[0], ' ') };
  const apart = asBill || ON_TERMS.test(text) ? [] : TERMS_APART.map(words => text.match(words));
  if (apart.length && apart.every(Boolean)) {
    const [word, term] = apart;
    return takeSpread(` ${text.replace(word[0], ' ').replace(term[0], ' ')} on terms ${term[1]} ${term[2]}`, asBill);
  }
  const terms = asBill ? null : text.match(ON_TERMS);
  const m = terms || text.match(SPREAD);
  const times = m && Number(terms ? terms[1] || terms[3] : m[1] || (!asBill && m[2]));
  if (!(times > 1 && times <= MAX_PARTS)) return null;
  const rest = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
  if (ONE_PAYMENT.test(rest)) return null;
  // The first of "4 payments over 6 weeks" is now, so the others are two weeks apart.
  const [span, unit] = terms ? [1, terms[2] || terms[4]] : m[4] ? [Math.max(1, Math.round(m[4] / (times - 1))), m[5]] : [1, m[3]];
  const rhythm = /^week/i.test(unit || '') ? { frequency: 'weekly', interval: span } : { frequency: 'monthly', interval: span };
  return { times, isTotal: true, isPlain: !unit, rhythm, rest };
}

const PER_YEAR = /(?<!\b(?:for|over)\s+)\b(?:(?:a|per|each|every)\s+year|yearly|annually|per\s+annum)\b/i;

/**
 * "18000 a year in 4 parts", "18000 a year, paid quarterly": the amount is for the whole year.
 * @param {Object} spoken - from extractFrequency()
 * @param {Object|null} spread - from takeSpread()
 * @returns {null | { times: number, rhythm: Object, remaining: number|null, isOdd: boolean, rest: string }}
 *   `times`: what the amount is divided by; `remaining`: null when the parts fill the year, and so come back every year;
 *   `isOdd`: a number of parts that says little about when they are paid
 */
function partsOfYear(spoken, spread) {
  if (spread) {
    const { times } = spread;
    if (!spread.isPlain || spoken.frequency !== 'yearly' || spoken.interval || times > 12) return null;
    const fills = 12 % times === 0;
    return { times, rhythm: every('monthly', fills ? 12 / times : 1), remaining: fills ? null : times, isOdd: !fills && times < 10, rest: spoken.rest };
  }
  const { frequency, interval = 1, rest } = spoken;
  const m = frequency === 'monthly' && 12 % interval === 0 ? rest.match(PER_YEAR) : null;
  return m ? { times: 12 / interval, rhythm: every('monthly', interval), remaining: null, isOdd: false, rest: squeeze(rest.replace(m[0], ' ')) } : null;
}

const MONTHS_IN = { week: 12 / 52, month: 1, year: 12 };
const INSTALMENTS = /\b(?:for|over)\s+(\d{1,3}|an?|one)\s*(week|month|year|payment|instal?ment|time)s?\b|\b(\d{1,3})\s*(payment|instal?ment|time)s?\b|(?<!\S)[x×]\s?(\d{1,3})(?:\s*(week|month|year|payment|instal?ment|time)s?)?(?![\d.,\p{L}])/iu;
const TIMES = /(\d+(?:[.,]\d{1,2})?)\s*[x×]\s*(\d+(?:[.,]\d{1,2})?)(?![\d.,])/i;

/** "for 12 months", "x 24", "6 payments", "12 x 500": how many payments a bill has. */
function takeInstalments(text, { frequency, interval = 1 }) {
  // "12 x 500" and "500 x 12" are both twelve payments of 500.
  const pair = text.match(TIMES);
  if (pair) {
    const [a, b] = [pair[1], pair[2]].map(n => Number(n.replace(',', '.')));
    const [times, amount] = Number.isInteger(a) && (a < b || !Number.isInteger(b)) ? [a, pair[2]] : [b, pair[1]];
    if (Number.isInteger(times) && times >= 1 && times <= 600) {
      const after = text.slice(pair.index + pair[0].length).replace(/^\s*(?:payments|instal?ments|months)\b/i, ' ');
      return { remaining: times, rest: `${text.slice(0, pair.index)}${amount}${after}` };
    }
  }
  const m = text.match(INSTALMENTS);
  if (!m) return { remaining: null, rest: text };
  const n = Number(m[1] || m[3] || m[5]) || 1; // "for a year"
  const unit = (m[2] || m[4] || m[6] || '').toLowerCase();
  // "weekly for 6 months" is 26 payments; "every 3 months for a year" is 4.
  const each = { weekly: MONTHS_IN.week, monthly: 1, yearly: 12 }[frequency] * interval;
  const remaining = MONTHS_IN[unit] ? Math.max(1, Math.round(n * MONTHS_IN[unit] / each)) : n;
  return { remaining, rest: squeeze(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`) };
}

export function looksLikeQuestion(text) {
  return QUESTION.test(String(text).trim());
}

/** PINs, one-time codes and phone numbers: never an expense, and not for Gemini either. */
export function looksPrivate(text) {
  return SECRET.test(text) || PHONE.test(text);
}

// "huur 8500 elke maand op die 1ste"
const AFRIKAANS_RHYTHM = [
  [/\b(?:elke|iedere)\s+maand\b|\bmaandeliks\b|\bper\s+maand\b/gi, 'every month'], [/\b(?:elke|iedere)\s+week\b|\bweekliks\b/gi, 'every week'],
  [/\b(?:elke|iedere)\s+jaar\b|\bjaarliks\b/gi, 'every year'], [/\bop\s+die\s+(\d{1,2})(?:ste|de)\b/gi, 'on the $1th'],
];
const inEnglish = text => AFRIKAANS_RHYTHM.reduce((s, [words, english]) => s.replace(words, english), text);

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squeeze = s => s.replace(/\s{2,}/g, ' ').trim();

// Digits of a date that says what something is for ("for 3 Jan") stay in the name,
// written with stand-in characters so they are not taken for the amount.
const hide = s => s.replace(/\d/g, d => String.fromCharCode(0xe000 + Number(d)));
const show = s => (s ? s.replace(/[\ue000-\ue009]/g, c => String(c.charCodeAt(0) - 0xe000)) : s);
const ASIDE = /⟦([^⟧]*)⟧/g;
/** "Airtime 50 for 0821234567": that number is a note. Its digits are out of sight until parseSegment() takes it out. */
function setNumbersAside(text) {
  const numbers = takeNumbers(text, note => `⟦${hide(note)}⟧`);
  return numbers && extractAmount(numbers.rest) ? numbers.rest.replace(/\s*[,;:-]\s*(?=⟦)/g, ' ') : text;
}

const SMALL_WORDS = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'my', 'of', 'on', 'or', 'the', 'to', 'with']);

function titleCase(s) {
  let first = true;
  return s.replace(/\S+/g, w => {
    const keep = /[A-Z]/.test(w.slice(1)) || (!first && SMALL_WORDS.has(w));
    first = false;
    return keep ? w : w.charAt(0).toUpperCase() + w.slice(1);
  });
}

// ── Amounts ──────────────────────────────────────────────────────────────────

/** Every number that could be money, with where it stands. */
function scanNumbers(text) {
  const found = [];
  for (const m of text.matchAll(AMOUNT)) {
    const [whole, sign, prefix, digits, k, c, word, symbol] = m;
    const suffix = word || symbol;
    if (/^0\d/.test(digits)) continue; // a phone number or a code
    let value = parseNumber(digits + (k || ''), { dotThousands: true });
    const cents = Boolean(c) && Number.isInteger(value) && value < 100;
    if (cents) value = round2(value / 100);
    if (value === null || value <= 0 || value >= 10_000_000) continue;
    const mark = (prefix || suffix || '').trim().toLowerCase();
    found.push({
      value,
      sign: sign || '',
      currency: CURRENCY_SYMBOLS[mark] || CURRENCY_WORDS[mark] || null,
      marked: Boolean(prefix || suffix || cents),
      index: m.index,
      end: m.index + whole.length,
    });
  }
  return found;
}

const IS_TOTAL = /(?:=|\b(?:total|altogether|in\s+all))\s*[:=]?\s*$/i;

/**
 * Every amount in a sentence that we could not read as a whole, with the words that say what it was for.
 * @returns {Array<{ name: string, amount: number, currency: string|null, isTotal: boolean }>} isTotal: what they add up to
 */
export function amountsIn(typed, today) {
  let text = typed;
  for (let day = findDate(text, today); day.date && day.found; day = findDate(text, today)) text = text.replace(day.found, found => ','.padEnd(found.length));
  const masked = NAMED_NUMBERS.reduce((s, named) => s.replace(named, m => m.replace(/\d/g, '_')), text);
  const all = scanNumbers(masked).filter(t => t.marked || !(UNIT_AFTER.test(text.slice(t.end)) || COUNTED_AFTER.test(text.slice(t.end)) || isLabel(text.slice(0, t.index), t.value)));
  const tokens = all.filter(t => !isCount(t) || all.every(isCount));
  return tokens.map((t, i) => {
    const [before, behind] = [text.slice(tokens[i - 1]?.end ?? 0, t.index).split(/[,;.:](?:\s|$)/).pop(), text.slice(t.end, tokens[i + 1]?.index).split(/[,;.:](?:\s|$)/)[0]];
    const name = cleanName(before.replace(PUNCTUATION, ' ')) || cleanName(behind.replace(PUNCTUATION, ' '));
    return { name: paymentMethod(name) ? '' : titleCase(name), amount: t.value, currency: t.currency, isTotal: i > 0 && IS_TOTAL.test(before) };
  });
}

/** Best money amount in the text: a currency mark wins, otherwise the largest. */
export function extractAmount(text) {
  const found = scanNumbers(text).filter(f => f.marked || !UNIT_AFTER.test(text.slice(f.end)));
  if (!found.length) return null;
  const best = found.find(f => f.marked) || found.reduce((a, b) => (b.value > a.value ? b : a));
  return {
    amount: best.value,
    sign: best.sign,
    currency: best.currency,
    marked: best.marked,
    before: text.slice(0, best.index),
    after: text.slice(best.end),
    rest: squeeze(`${text.slice(0, best.index)} ${text.slice(best.end)}`),
  };
}

/** Where the amount stands in the text, also when it is a zero, which cannot be saved. */
export function findAmount(text) {
  const zero = text.match(/(?<![\d.,:])0+(?:[.,]0+)?(?![\d.,:])/);
  return extractAmount(text) || (zero && { before: text.slice(0, zero.index), after: text.slice(zero.index + zero[0].length) });
}

// "45 thousand", "1.2 million"
// "petrol 24.5l @ 24.49", "meat 2kg @ 120": what was weighed or poured, and the price of one.
const MEASURED = /(\d+(?:[.,]\d{1,3})?)\s?(?:l|lt|litres?|liters?|kg|kilos?|m|metres?|meters?)\s*@\s*$/i;
const PRICE_FOR_ONE = /^\s*(?:an?|per|each|every)\s+(\p{L}+)\s+(?:for\s+)?$/iu;
const isCount = t => !t.marked && !t.product && Number.isInteger(t.value) && t.value <= 12;
const NEXT_WORD = /^\s+(\p{L}[\p{L}'-]+)/u;
const VERBS = /\b(?:sold|ate|had|drank|took|ordered)\b/gi;

/**
 * The amount of one expense, when the text can hold several numbers. Quantities,
 * units, labels and times are set aside; "45 x 2" multiplies; a tip is added.
 * More than one number left over is `unsure`, with the last one as the reading.
 * @returns {null | { amount, sign, currency, marked, rest, tip?, unsure }}
 */
export function readMoney(input) {
  const text = input.replace(/(?<=\d)\s?[x×]\s?(?=\d)/gi, ' x ');
  const masked = NAMED_NUMBERS.reduce((s, named) => s.replace(named, m => m.replace(/\d/g, '_')), text);
  const before = t => text.slice(0, t.index);
  const after = t => text.slice(t.end);
  // "Tip 60", "60 tip". In "dinner 640 tip 60" the tip is the 60.
  const isTip = t => !t.product && (/\btip(?:\s+(?:of|was|is))?\s*$/i.test(before(t)) || /^\s?%?\s*tip\b(?!\s+(?:(?:of|was|is)\s+)?(?:r\s?)?\d)/i.test(after(t)));
  const cuts = [];
  let tokens = scanNumbers(masked);
  const multiply = (i, a, b, end) => tokens.splice(i, 2, {
    ...b, value: round2(a.value * b.value), sign: '', currency: a.currency || b.currency, marked: a.marked || b.marked,
    index: a.index, end, product: true, how: `${a.value} x ${b.value}`,
  });

  for (let i = 0; i < tokens.length - 1; i++) {
    const [a, b] = [tokens[i], tokens[i + 1]];
    const between = text.slice(a.end, b.index);
    const each = after(b).match(/^\s*each\b/i);
    const per = between.match(PRICE_FOR_ONE);
    const unit = per && after(b).match(NEXT_WORD);
    // "45 x 2", "3 @ 25": quantity times price. "Tyres 4 at 800" too, while "lunch for 2 at 12" may be a time.
    if (/^\s*(?:(?:an?|per|each)\s+\p{L}+\s+)?[x×*@]\s*$/iu.test(between) || (/^\s+at\s+$/i.test(between) && isCount(a) && b.value > 12)) multiply(i, a, b, b.end + (each ? each[0].length : 0));
    // "800 a night for 3 nights", "80 an hour 3 hours": the price of one, and how many.
    else if (unit && Number.isInteger(b.value) && unit[1].toLowerCase().replace(/s$/, '') === per[1].toLowerCase().replace(/s$/, '')) multiply(i, a, b, b.end + unit[0].length);
  }
  // "189 less 20 discount", "800 less 10%"
  const reduced = tokens.findIndex((t, i) => tokens[i + 1] && /^\s*(?:less|minus)\s*$/i.test(text.slice(t.end, tokens[i + 1].index)));
  if (reduced >= 0) {
    const [a, b] = [tokens[reduced], tokens[reduced + 1]];
    const percent = after(b).match(/^\s?%/);
    const value = round2(a.value - (percent ? a.value * b.value / 100 : b.value));
    if (value > 0) {
      const why = after(b).slice(percent?.[0].length || 0).match(IS_DISCOUNT);
      tokens.splice(reduced, 2, { ...a, value, currency: a.currency || b.currency, marked: a.marked || b.marked, end: b.end + (percent?.[0].length || 0) + (why?.[0].length || 0), product: true });
    }
  }
  // "Dinner 640 tip 10%": a part of the price, worked out once that is known.
  const inPercent = tokens.length > 1 ? tokens.findIndex(t => /^\s?%/.test(after(t)) && isTip(t)) : -1;
  const [percentTip] = inPercent >= 0 ? tokens.splice(inPercent, 1) : [];
  if (percentTip) cuts.push([percentTip.index, percentTip.end + after(percentTip).match(/^\s?%/)[0].length]);
  // "3 beers at 35 each", "3 pies @ R25", "3 coffees 35 each"
  // And "4 tyres at 800", where a number up to 12 behind "at" may be a time.
  const priced = tokens.findIndex(t => !t.product && (/@\s*$/.test(before(t)) || /^\s*each\b/i.test(after(t)) || (/\bat\s+$/i.test(before(t)) && t.value > 12 && !after(t).trim())));
  const counts = priced > 0 ? tokens.slice(0, priced).filter(isCount) : [];
  const measured = priced >= 0 && !counts.length ? before(tokens[priced]).match(MEASURED) : null;
  if (measured) {
    const [price, quantity] = [tokens[priced], parseNumber(measured[1])];
    tokens[priced] = { ...price, value: round2(quantity * price.value), product: true, how: `${quantity} x ${price.value}`, index: price.index - 1, end: price.end };
  } else if (counts.length === 1) {
    const price = tokens[priced];
    const each = after(price).match(/^\s*each\b/i);
    const at = before(price).search(/(?:\bat\s+|@\s*)$/i);
    tokens[priced] = {
      ...price, value: round2(counts[0].value * price.value), product: true, how: `${counts[0].value} x ${price.value}`,
      index: at < 0 ? price.index : at, end: price.end + (each ? each[0].length : 0),
    };
    tokens = tokens.filter(t => t !== counts[0]);
  }
  const loose = /\beach\b/i.test(text) && !tokens.some(t => t.product);

  // Units ("2l milk", "x 3") and what follows "at": a time, a price per litre, or part of a place name.
  tokens = tokens.filter(t => t.marked || t.product || !(UNIT_AFTER.test(after(t)) || /(?:^|\s)[x×]\s*$/i.test(before(t))));
  tokens = tokens.filter(t => {
    if (t.marked || t.product || !/\bat\s+$/i.test(before(t))) return true;
    if (!/^\s+\p{L}/u.test(after(t)) || /^\s+(?:for|on|with|and)\b/i.test(after(t))) cuts.push([before(t).search(/\bat\s+$/i), t.end]);
    return false;
  });
  if (tokens.length > 1) tokens = tokens.filter(t => t.marked || t.product || !isLabel(before(t), t.value));
  const isHowMany = t => isCount(t) && COUNTED_AFTER.test(after(t));
  tokens = tokens.filter(t => !isHowMany(t));

  const tipped = !percentTip && tokens.length > 1 ? tokens.findIndex(isTip) : -1;
  const [plainTip] = tipped >= 0 ? tokens.splice(tipped, 1) : [];
  if (plainTip) cuts.push([plainTip.index, plainTip.end]);
  const tipIncluded = [percentTip, plainTip].some(t => t && /(?<!\bnot\s+)\bincl\w*\.?\s+(?:a\s+|the\s+)?(?:tip\s+(?:of\s+)?)?$/i.test(before(t)));

  // "2 coffees 90", "90 for 2 coffees": a small number in front of a word counts things.
  if (tokens.length > 1) {
    tokens = tokens.filter(t => {
      if (!isCount(t)) return true;
      const next = after(t).match(NEXT_WORD)?.[1].toLowerCase();
      const name = cleanName(before(t).replace(VERBS, ' ').replace(/[^\p{L}\s']/gu, ' '));
      const leads = !name || Boolean(findMerchant(name, { isName: true })); // "steers 2 burgers 69", and not "apples 8 bananas 12"
      const cued = /\b(?:for|with|of)\s+$/i.test(before(t));
      return !((leads && next && !FILLER.has(next)) || (cued && (next ? !FILLER.has(next) : !after(t).trim())));
    });
  }
  // "sold 20 vetkoek for 200", "burgers 2 for 120": what stands behind "for" at the end is the price of them all.
  if (tokens.length === 2 && /\bfor\s+$/i.test(before(tokens[1])) && !tokens[0].marked && !tokens[0].product && Number.isInteger(tokens[0].value)) {
    const [count, price] = tokens;
    const isLast = !after(price).trim();
    const isBundle = (isLast || /^\s+(?:at|from)\s+\p{L}/iu.test(after(price))) && count.value <= 24 && price.value > 2 * count.value && /\p{L}/u.test(before(count)) && /^\s+for\s+$/i.test(text.slice(count.end, price.index));
    if (isBundle) {
      cuts.push([count.index, count.end]);
      tokens = [{ ...price, how: `${count.value} for ${price.value}` }];
    } else if (isLast && !FILLER.has(after(count).match(NEXT_WORD)?.[1].toLowerCase() ?? 'a')) tokens.shift();
  }
  // "I have 2 kids", "6 eggs": things, not rands.
  if (tokens.length === 1 && isCount(tokens[0]) && /^\s+(?:\p{L}+\s+)?\p{L}{3,}s\b/u.test(after(tokens[0]))) return null;

  const marked = tokens.filter(t => t.marked);
  const plain = tokens.filter(t => !t.marked);
  if (!tokens.length || plain.length > 3) return null; // "lotto numbers 5 12 23 34 41 49"
  const best = marked.length ? marked[marked.length - 1] : plain[plain.length - 1];
  const tip = percentTip ? round2(best.value * percentTip.value / (tipIncluded ? 100 + percentTip.value : 100)) : plainTip?.value;
  const unsure = loose || marked.length > 1 || plain.length > (marked.length ? 0 : 1) || (!best.marked && best.value >= 1_000_000);

  let rest = text;
  for (const [from, to] of [...cuts, [best.index, best.end]].sort((a, b) => b[0] - a[0])) rest = `${rest.slice(0, from)} ${rest.slice(to)}`;
  rest = rest.replace(/[\s,(]*\b(?:(?:(?:not\s+)?incl\w*\.?|excl\w*\.?|with|without|before|no)\s+(?:the\s+|a\s+)?tip|tip\s+(?:not\s+incl\w*|excluded|included))\b[)\s]*$/i, ' ');
  if (tip) rest = rest.replace(/(?:\b(?:(?:not\s+)?incl\w*\.?|excl\w*\.?|plus|and|with|without|before)\s+|\+\s*)?(?:a\s+|the\s+)?\btip\b(?:\s+of\b)?/i, ' ');
  return {
    amount: round2(best.value + (tip && !tipIncluded ? tip : 0)),
    sign: best.sign,
    currency: best.currency,
    marked: best.marked,
    rest: squeeze(rest),
    ...(tip && { tip }),
    ...(best.how && { how: best.how }),
    unsure,
  };
}

// ── Payment ──────────────────────────────────────────────────────────────────

const PAYMENT_PATTERNS = PAYMENT_WORDS.flatMap(([method, ...words]) => words.map(word => {
  const w = escapeRegex(word);
  return {
    method,
    anywhere: [
      new RegExp(`\\s*\\b(?:paid\\s+)?(?:with|by|via|using|on|in|per)\\s+(?:my\\s+|the\\s+)?${w}\\b`, 'i'),
      new RegExp(`(?:^|\\s)${w}\\s*$`, 'i'),
      new RegExp(`^${w}\\b\\s+(?=\\S)`, 'i'),
      new RegExp(`^(?:i\\s+)?paid\\s+${w}\\b\\s+(?=\\S)`, 'i'),
    ],
    afterAmount: new RegExp(`(\\d[kcr]?\\s+)(?:paid\\s+)?${w}\\b`, 'i'),
  };
}));

/** Payment words only count at the edges or after a cue, so "birthday card 45" is safe. */
export function extractPayment(text) {
  if (/\b(?:credit card|loan|card) (?:payment|repayment|bill|debt|instal?ment)\b/i.test(text)) {
    return { method: null, rest: text };
  }
  for (const { method, anywhere } of PAYMENT_PATTERNS) {
    for (const pattern of anywhere) {
      const m = text.match(pattern);
      if (!m) continue;
      const rest = squeeze(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`);
      if (rest) return { method, rest };
    }
  }
  return { method: null, rest: text };
}

/** "coffee 45 card at Vida": the method straight after the amount. */
function paymentAfterAmount(text) {
  for (const { method, afterAmount } of PAYMENT_PATTERNS) {
    const m = text.match(afterAmount);
    if (m) return { method, rest: squeeze(`${text.slice(0, m.index + m[1].length)}${text.slice(m.index + m[0].length)}`) };
  }
  return { method: null, rest: text };
}

/** How it was paid, and the text without those words: "lunch 90 by card", "200 cash for sam". */
export function takePayment(text) {
  const payment = extractPayment(text);
  return payment.method ? payment : paymentAfterAmount(payment.rest);
}

/** The word for a way of paying, by itself: "cash", "card", "eft". */
export function paymentMethod(word) {
  const key = String(word || '').trim().toLowerCase();
  return PAYMENT_WORDS.find(([, ...words]) => words.includes(key))?.[0] || null;
}

const BANK_NAME = /^(?:fnb|absa|capitec|nedbank|tyme\w*|investec|discovery|standard bank|african bank|bidvest|revolut|wise|paypal|shyft)\b/;

/**
 * One of their own accounts, by its name: "groceries 500 from savings", "coffee 45 with my capitec card", "airtime 50 fnb".
 * @param {Object[]} [accounts]
 * @returns {{ accountId?: string, rest: string }}
 */
export function takeAccount(text, accounts = []) {
  const bank = a => normalizeMerchant(a.name).match(BANK_NAME)?.[0];
  const names = accounts
    .filter(a => !paymentMethod(a.name)) // "cash" and "credit card" are ways of paying, and lead to their account
    .flatMap(a => [normalizeMerchant(a.name).replace(/ (?:account|acc|card)$/, ''), accounts.filter(b => bank(b) === bank(a)).length === 1 && bank(a)]
      .filter(Boolean).map(name => ({ name, accountId: a.id })))
    .sort((a, b) => b.name.length - a.name.length);
  for (const { name, accountId } of names) {
    const words = name.split(' ').map(escapeRegex).join('[^a-z0-9]+');
    const kind = '(?:\\s+(?:account|acc|card))';
    const m = text.match(new RegExp(`\\s(?:paid\\s+)?(?:from|out\\s+of|with|by|via|using|into|in|to)\\s+(?:my\\s+|the\\s+)?${words}${kind}?(?=[\\s,.!]|$)`, 'i'))
      || text.match(new RegExp(`\\s(?:(?:on|off)\\s+)?(?:my\\s+|the\\s+)?${words}${kind}(?=[\\s,.!]|$)`, 'i'))
      || text.match(new RegExp(`(?<=\\d)\\s+${words}\\s*$`, 'i'));
    if (m) return { accountId, rest: `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}` };
  }
  return { rest: text };
}

// ── Hidden from the household ────────────────────────────────────────────────

const IT = '(?:it|this|that|them|these|those|both|all|everything)';
const WHOM = '(?:(?:my|the|our)\\s+)?[^\\s\\d,;:.!)]+(?:\\s+[^\\s\\d,;:.!)]+)?';
const KEEP = `(?:keep|make|mark|log|save)\\s+(?:${IT}\\s+|one\\s+)*(?:as\\s+|a\\s+)*`;
// "Private lessons" and "private hospital" say what it was, and not who may see it.
const KIND_OF_PRIVATE = 'schools?|lessons?|tuition|tut(?:or|ori)\\w*|teachers?|class(?:es)?|doctors?|dr|gp|hospitals?|clinics?|nurses?|wards?|rooms?|physio\\w*|dentists?|specialists?|practice|consult\\w*|medical|health\\w*|cars?|drivers?|taxis?|cabs?|shuttles?|transfers?|jets?|charters?|plates?|tours?|guides?|guided|chefs?|cooks?|coach\\w*|train(?:er|ing)|sessions?|part(?:y|ies)|functions?|events?|dining|hire|parking|security|propert(?:y|ies)|beach|game|villas?|cabins?|bank\\w*|clients?|wealth|equity|loans?|label|investigators?|detectives?|college|creche|nursery|sale|skool|lesse?|dokter|hospitaal|kliniek';
const HIDDEN = `(?:please\\s+)?(?:${[
  `(?:${KEEP})?(?:private|privaat)(?!\\s+(?:${KIND_OF_PRIVATE})\\b)(?:\\s+(?:expenses?|purchases?))?`,
  `${IT}(?:'?s|\\s+(?:is|was))\\s+(?:a\\s+|still\\s+|meant\\s+to\\s+be\\s+|supposed\\s+to\\s+be\\s+)*(?:private|privaat|secret|hidden|surprise(?:\\s+for\\s+${WHOM})?)(?=[\\s.!)]*(?:$|[,;:]))`,
  // "Gift 350 secret" and "secret gift 350", but not "Victoria's Secret 500".
  '(?<=\\d(?:\\s?rands?)?[\\s,;:.(–-]*)(?:in\\s+|a\\s+)?(?:secret(?:ly)?|hidden|privately)(?=[\\s.!)]*$)',
  '(?:secret|hidden|surprise)(?=\\s+(?:gifts?|presents?|surprise|expenses?|purchases?)\\b)',
  // "Ring 9000 surprise for Naledi", but not "kinder surprise 25".
  `(?:(?:as\\s+)?a\\s+|(?<!\\bkinder\\s))surprise(?:\\s+for\\s+${WHOM})?(?=[\\s.!)]*$)`,
  `${KEEP}(?:secret|hidden|to\\s+myself)`,
  `hide\\s+${IT}(?:\\s+one)?(?:\\s+from\\s+.+)?`,
  '(?:don\'?t|do\\s+not)\\s+(?:show|share|tell)\\b.*',
  '(?:just|only)\\s+(?:for\\s+)?me(?:\\s+(?:to|can)\\s+see(?:\\s+it)?)?(?=[\\s.!)]*(?:$|:))',
].join('|')})(?:\\s+(?:please|pls))?`;
const IS_PRIVATE = new RegExp(`(?:^|[\\s,;:.([*_#])\\s*(?:(?:and|but)\\s+)?${HIDDEN}(?=[\\s,;:.)\\]*_!]|$)[\\s,;:.)\\]*_!]*`, 'i');
const NOT_PRIVATE = /(?:^|[\s,;:.(])\s*(?:and\s+|but\s+)?(?:(?:it|this|that)(?:'s|\s+is)\s+)?(?:not|no\s+longer)\s+(?:private|privaat)(?:\s+(?:any\s?more|now))?(?=[\s,;:.)!]|$)[\s,;:.)!]*/i;
// "private: gift 350, flowers 200" and "gift 350, flowers 200, keep it private" are about both.
const PRIVATE_FROM_HERE = new RegExp(`^\\s*${HIDDEN}(?:\\s*:|\\s+[–-]\\s)\\s*`, 'i');
const SURPRISE = /\bsurprise\s+(?:part(?:y|ies)|birthday|dinner|lunch|trip|holiday|weekend|visit|for)\b|\S(?<!\bkinder)\s+surprise\s+r?\s?\d/i; // hidden as well, and that is what it is called
const PRIVATE_UP_TO_HERE = new RegExp(`\\s*(?:[,;.]|\\s[–-]\\s)\\s*(?:(?:and|but)\\s+)?${HIDDEN}[\\s.!)]*$`, 'i');

/**
 * Whether the others in their household must not see it: "gift 350 private", "keep it private", "don't tell Sipho".
 * @returns {{ isPrivate: boolean, rest: string }} `rest` is empty when nothing else was said
 */
export function takePrivate(text) {
  const not = text.match(NOT_PRIVATE);
  const m = not || text.match(IS_PRIVATE);
  if (!m) return { isPrivate: SURPRISE.test(text), rest: text };
  const rest = squeeze(`${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`);
  return { isPrivate: !not, rest: /[\p{L}\d]/u.test(rest) ? rest : '' };
}

// ── What the shop promised ───────────────────────────────────────────────────

// [field, the words after which it says how long, the words before which it does]
const PROMISES = [
  ['warrantyUntil', /(?<!\bextended\s)\b(?:warranty|warrantie|guarantee|waarborg)\b/i, null],
  ['returnBy', /\b(?:be\s+(?:returned|exchanged)|(?:return|exchange)(?:able)?(?:\s+(?:it|them))?)\s+(?:by|before|within|in|until|till)\b/i, /\bto\s+(?:return|exchange)(?:\s+(?:it|them))?\b|\b(?:returns?|exchange)\b(?:\s+(?:policy|period))?(?=\s*(?:[,;.)]|$))/i],
];
const SPAN_BEFORE = new RegExp(`(${SPAN_OF_TIME})(?:'s|')?\\s*$`, 'i');
const LEADS_TO_DATE = /^\s*(?:(?:is|of|for|period|valid|lasts?|ends?|expires?|runs|until|till|to|on|by|up)\b\s*|[:=-]\s*)*/i;
// "It comes with a 2 year warranty": words that say nothing without what comes after them.
const LEADS_TO_PROMISE = new Set(['and', 'with', 'has', 'have', 'had', 'got', 'comes', 'came', 'is', 'it', 'its', "it's", 'this', 'that', 'they', 'gave', 'under', 'plus', 'a', 'an', 'the', 'can', 'could', 'may', 'still', 'i', 'we', 'me', 'us', 'incl', 'including', 'includes']);

/**
 * A warranty and a last day to return it, said with the purchase: "tv 8000, 3 year warranty", "shoes 900, return by 15 jan".
 * @returns {null | { warrantyUntil?: string, returnBy?: string, rest: string }} both in their own words, for readDeadline()
 */
export function takePromises(text, today) {
  const found = {};
  let rest = text;
  for (const [field, first, last] of PROMISES) {
    const m = rest.match(first) || (last && rest.match(last));
    if (!m) continue;
    let [before, after] = [rest.slice(0, m.index), rest.slice(m.index + m[0].length)];
    const span = before.match(SPAN_BEFORE);
    if (span) {
      [, found[field]] = span;
      before = before.slice(0, span.index);
    } else {
      after = after.slice(after.match(LEADS_TO_DATE)[0].length);
      const { index, found: said } = findDate(after, today, { future: true });
      const until = first.test(m[0]) && (after.match(new RegExp(`^${SPAN_OF_TIME}`, 'i'))?.[0] || (index === 0 && said));
      if (!until) continue;
      found[field] = until;
      after = after.slice(until.length);
    }
    const words = before.split(/\s+/);
    while (words.length && (!/[\p{L}\d]/u.test(words.at(-1)) || LEADS_TO_PROMISE.has(words.at(-1).toLowerCase().replace(/^[(,;]+|[,;:]+$/g, '')))) words.pop();
    rest = squeeze(`${words.join(' ')} ${after.replace(/^\s*\)/, '')}`);
  }
  return Object.keys(found).length ? { ...found, rest: /[\p{L}\d]/u.test(rest) ? rest : '' } : null;
}

// ── Bills ────────────────────────────────────────────────────────────────────

/**
 * How often something comes back: "monthly", "every 2 weeks", "quarterly",
 * "every second friday", "last day of the month".
 * @returns {null | { frequency: 'weekly'|'monthly'|'yearly', interval?: number, day?: number|null, weekday?: string, rest: string }}
 *   `interval` is "every N" and is left out when it is 1.
 */
export function extractFrequency(input) {
  const text = String(input).replace(TIME, ' '); // "at 6 pm" is not "per month"
  for (const [regex, build] of FREQUENCY_RULES) {
    const m = text.match(regex);
    if (!m) continue;
    const spec = build(m);
    if (spec.day !== undefined && spec.day !== null && (spec.day < 1 || spec.day > 31)) continue;
    const { keep = '', ...frequency } = spec;
    const rest = `${text.slice(0, m.index)} ${keep} ${text.slice(m.index + m[0].length)}`;
    // "monthly, due the 28th" says it twice.
    return { ...frequency, rest: squeeze(frequency.day ? rest.replace(FREQUENCY_WORDS, ' ') : rest) };
  }
  return null;
}

/**
 * What comes with "monthly": how many payments, or until when, on which day, and from when.
 * @param {Object} frequency - from extractFrequency()
 * @param {{ remaining: number|null, rest: string }} [instalments] - when that was read already
 * @returns {{ recurring: Object, rest: string, isOnDay: boolean }}
 */
function readBillDates({ rest: others, ...spec }, today, instalments) {
  const { until, rest } = takeUntil(others, today);
  const times = instalments || takeInstalments(rest, spec);
  const due = spec.frequency === 'monthly' && !spec.day ? takeBillDay(instalments ? rest : times.rest) : { day: null, rest: instalments ? rest : times.rest };
  if (due.day) spec.day = due.day;
  const first = extractFirstDue(due.rest, today);
  return {
    recurring: { ...spec, ...(times.remaining && { remaining: times.remaining }), ...(until && !times.remaining && { until }), ...(first.date && { date: first.date, ...(!spec.day && { day: first.day }) }) },
    rest: first.rest, isOnDay: Boolean(due.day),
  };
}

const NO_RHYTHM = /\b(?:please|pls|now|too|also|as\s+well|from\s+now(?:\s+on)?|always|again)\b|[.,!]/gi;

/** "Monthly on the 1st until June", when that is all it says: how a bill comes back. Null for anything else. */
export function readRhythm(text, today) {
  const frequency = extractFrequency(text);
  if (!frequency || frequency.times) return null;
  const { recurring, rest } = readBillDates(frequency, today);
  return rest.replace(NO_RHYTHM, '').trim() ? null : recurring;
}

// ── One expense ──────────────────────────────────────────────────────────────

const TAX_REFUND = /\b(?:tax|sars|paye|uif)\s+(?:refund|return)\b|\b(?:refund|back)\s+from\s+sars\b|^sars\s+(?:paid|gave|sent|repaid|refunded)\s(?:.*\s)?(?:me|us|back)\b/i;
const PUNCTUATION = /[!?,;:"]+|\.(?=\s|$)|(?:^|\s)[-–—=+*×](?=\s|$)/g;
const PLACE = /(?:^|\s)(?:at|from|@)\s+(?:the\s+)?(.+?)(?=\s+(?:for|on|with)\s|\s*$)/i;
// "mom sent me 500": who it came from. "paid Sam 300 for the tyres": who got it, and what for.
const GIVER = new RegExp(`^(.+?)\\s+${GAVE}\\s+(?:me|us)\\b(?:\\s+back\\b)?\\s*(.*)$`, 'i');
// "tenant paid rent": who paid, and what for.
const PAYER = /^(?!(?:i|we|got|get|was|been|just|have|has)\b)(.+?)\s+paid\s+(?:the\s+|his\s+|her\s+|their\s+)?(.+)$/i;
const PAYEE = /^(?:i\s+)?paid\s+(?!(?:for|the|my|a|an|back)\b)([\p{L}'-]+(?:\s(?!for\b)[\p{L}'-]+)?)\s+for\s+(?:the\s+|a\s+|my\s+)?(.+)$/iu;

// "5000 over 3 months at 10%": the interest is not a shop.
const AT_PERCENT = /\sat\s+\d{1,3}(?:[.,]\d+)?\s?%(?!\s*(?:off|discount|tip|vat))(?:\s+(?:interest|a\s+year|per\s+year|p\.?a\b\.?))?/i;
const AT_READING = /\s(?:at|@)\s+(\d[\d.,]*\s?kms?|(?:r\s?)?\d[\d.,]*\s?\/\s?l(?:itre|iter)?)(?=[\s,.!]|$)/i;
const WITH_VOUCHER = /\s(?:with|using)\s+(?:an?\s+|my\s+)?((?:r\s?)?\d[\d.,]*\s+(?:voucher|coupon|gift\s?card))\b/i;
const FROM_WALLET = /\s(?:out\s+of|from)\s+(?:my|the)\s+(?:wallet|purse|pocket)(?=\s)/i;
// Somebody else pays it back: "claim from Acme", "claim 800 back from Discovery", "bill to the client".
const CLAIM = /[\s,;:-]+(?:(?:i(?:'ll|\s+will|\s+can)\s+|to\s+)?(?:re)?claim(?:\s+(?:it|this|that))?(?:\s+back)?(?:\s+([r$€£]?\s?\d[\d.,]*)(?:\s+of\s+(?:it|this|that))?)?(?:\s+back)?\s+from|(?:bill|charge)(?:\s+(?:it|this|that))?\s+to|(?:to\s+be\s+|will\s+be\s+|gets?\s+)?(?:re-?imbursed|paid\s+back|refunded)\s+by)\s+(?:my\s+|the\s+)?(\p{L}[\p{L}\p{M}&'. -]{0,38}?)\s*[.!]*\s*$/iu;

// The same, told as it is: "uber 240 acme will pay me back", "doctor 800, medical aid pays 600 back", "taxi 90 my work covers it".
// "Covers" and "refunds" are also things people buy, so those need "it" or "me" after them. "Capitec Pay" is no "pays".
const PAYS = '(?:(?:will\\s+pay|pays|(?:is|are)\\s+paying|will\\s+reimburse|reimburses?|(?:is|are)\\s+reimbursing)|(?:will\\s+(?:refund|cover)|refunds?|covers?|(?:is|are)\\s+(?:refunding|covering))(?=\\s+(?:me|us|it|this|that|for)\\b)|will\\s+(?:refund|cover)(?=[\\s.!]*$))';
const SUM_BACK = '([r$€£]?\\s?\\d[\\d.,]*)';
const PAYS_BACK = new RegExp(`(?:(?<=\\d)(?:\\s+(?:rand|bucks))?(?:\\s*[,;:-])?|[,;:-])(?:\\s+(?:but|and))?\\s+(?:my\\s+|the\\s+|our\\s+)?(\\p{L}[\\p{L}\\p{M}&'.-]*(?:\\s[\\p{L}\\p{M}&'.-]+){0,2}?)\\s+${PAYS}(?:\\s+(?:me|us))?(?:\\s+${SUM_BACK}(?:\\s+of\\s+(?:it|this|that))?)?(?:\\s+(?:for\\s+)?(?:it|this|that))?(?:\\s+back)?(?:\\s+${SUM_BACK})?\\s*[.!]*\\s*$`, 'iu');
const NOT_A_PAYER = /^(?:i|we|you|he|she|they|it|who|nobody|no\s+one|someone|somebody|this|that|which|and|but)\b/i;

/**
 * Who pays an expense back, and the text without those words: "laptop 15000, claim from Acme, for work".
 * Null when nobody does, or there is no expense in front of it.
 */
function takeClaim(text) {
  if (!/claim|bill|charge|imburs|pa(?:y|id)|refund|cover/i.test(text)) return null;
  const last = claimAtEnd(text);
  if (last) return last;
  for (const { index } of [...text.matchAll(/[,;]/g)].slice(0, 20)) {
    const claim = claimAtEnd(text.slice(0, index));
    if (claim) return { ...claim, rest: `${claim.rest}${text.slice(index)}` };
  }
  return null;
}

function claimAtEnd(text) {
  const asked = text.match(CLAIM);
  const told = asked ? null : text.match(PAYS_BACK);
  const m = asked || told;
  if (!m || (told && NOT_A_PAYER.test(told[1]))) return null;
  const rest = text.slice(0, m.index);
  if (!extractAmount(rest) || (told && !/\p{L}{2}/u.test(extractAmount(rest).rest))) return null;
  const { amount, currency } = extractAmount((asked ? asked[1] : told[2] || told[3]) || '') || {};
  return { person: titleCase(asked ? asked[2] : told[1]), ...(amount && { amount }), ...(currency && { currency }), rest: `${rest} ` };
}

// What people pay from without keeping it here as an account: [savings, credit card, cash].
const FROM_ELSEWHERE = /\s(?:paid\s+)?(?:(?:from|out\s+of|uit)\s+(?:my\s+|the\s+|our\s+)?(?:(savings?(?:\s+account)?|spaar(?:geld|rekening)|investments?|emergency\s+fund)|(credit\s?card|kredietkaart)|(cash|kontant))|(?:with|using)\s+(?:my\s+|the\s+|our\s+)?(savings?))(?=[\s,.!]|$)/i;

/**
 * Where the money for an expense came from: one of their accounts, or savings, a credit card or cash that they do not keep here.
 * @returns {{ accountId?: string|null, paymentMethod?: string, unkept?: string, rest: string }}
 *   `accountId` null: not out of any account; `unkept`: what they could start to follow
 */
export function takeSource(text, accounts = []) {
  const kept = takeAccount(text, accounts);
  const m = kept.accountId ? null : text.match(FROM_ELSEWHERE);
  if (!m) return kept;
  const rest = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
  const ofKind = kind => accounts.filter(a => a.kind === kind);
  if (m[1] || m[4]) {
    const savings = ofKind('savings');
    return savings.length === 1 ? { accountId: savings[0].id, rest } : { accountId: null, ...(!savings.length && { unkept: 'savings' }), rest };
  }
  const [kind, paymentMethod, unkept] = m[2] ? ['card', 'Credit card', 'credit card'] : ['cash', 'Cash', 'cash'];
  return { paymentMethod, ...(!ofKind(kind).length && { unkept }), rest };
}

// "bond 8500 debit order on the 1st", "comes off on the 25th": it leaves the bank by itself, every month on that day.
// The day needs "on" or "1st", so that the 8500 in "bond debit order 8500" stays the amount.
const DEBIT_DAY = new RegExp(`\\b(?:(?:(?:by|per|via|on|with)\\s+)?debit\\s+order|debietorder|(?:comes|goes|gaan)\\s+(?:off|out|through|af))(?:\\s+(?:my|the)\\s+(?:account|bank))?\\s+(?:(?:on|every|each|op)\\s+(?:the\\s+|die\\s+)?(\\d{1,2})(?:st|nd|rd|th|ste|de)?|(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th|ste|de))\\b(?:\\s+of\\s+(?:the|every|each)\\s+month)?(?!\\s+(?:of\\s+)?${MONTH}\\b)`, 'i');
// "Went off yesterday" has happened: one payment by debit order, and no bill.
const WENT_OFF = /\b(?:came|went)\s+off\b(?:\s+(?:my|the)\s+(?:account|bank))?/i;
const asDebitOrder = text => text
  .replace(DEBIT_DAY, (said, a, b) => (Number(a || b) >= 1 && Number(a || b) <= 31 ? ` debit order every month on the ${a || b}th ` : said))
  .replace(WENT_OFF, ' debit order ');

// "invoice 1500 from the plumber", "paid invoice 1500": a bill that came in, and not work they invoiced.
const INVOICE_IN = /\binvoice\b.*\bfrom\b|^(?:(?:i|we)\s+)?(?:just\s+)?(?:paid|pay|settled)\b.*\binvoice\b/i;

// "Dentist 800 tomorrow" is a plan, "booked a flight 2500 for next friday" is not.
const HAPPENED = /\b(?:paid|spent|bought|got|gave|sent|took|booked|ordered|betaal|gekoop)\b/i;
const BEGINS = /\s(?:starting|starts|beginning|begins|from)\s+(?:on\s+)?$/i;

// "Must pay the plumber", "need to pay aunty", "going to buy a gift": said about what is still to be paid.
const MUST_PAY = /^(?:(?:i|we)\s+)?(?:still\s+)?(?:must|should|(?:have|need|got|going)\s+to|gotta|gonna)\s+(?:still\s+)?(?:pay|buy|get|settle)\s+(?:for\s+)?/i;
// "Pay the plumber 850 on friday" is to be paid, "lunch 85 friday" was eaten.
const TO_BE_PAID = /^\s*(?:still\s+)?(?:to\s+)?pay\s/i;
const UNTIL = /\b(by|before)\s+(?:the\s+)?$/i;

/** The day that is meant when it is sure that it is still to come: "by friday", "this friday", "pay … on the 30th". */
function findDue(text, today, toPay) {
  const due = findDate(text, today, { future: true });
  if (!due.date || due.date <= today) return null;
  const until = text.slice(0, due.index).match(UNTIL);
  // "Electricity bill 1200 on the 20th": a bill with a day later this month. After that day it was paid on it.
  const isBill = /\bbill\b/i.test(text) && /\d/.test(due.found) && due.date.slice(0, 7) === today.slice(0, 7);
  if (!until && !toPay && !isBill && !TO_BE_PAID.test(text) && !/^\s*(?:by|this(?!\s+past))\b/i.test(due.found)) return null;
  if (!until) return due;
  const [found, index] = [text.slice(until.index, due.index + due.found.length), until.index];
  // "Before friday" is thursday at the latest.
  return { found, index, date: /before/i.test(until[1]) ? addDays(due.date, -1) : due.date };
}

/** What is still to be paid, with its date taken out of the text. Null when it may have been paid. */
function takePlan(text, today, toPay) {
  const ahead = HAPPENED.test(text) ? null : findAhead(text, today) || findDue(text, today, toPay);
  if (!ahead) return null;
  const before = text.slice(0, ahead.index);
  if (/\bfor\s+(?:the\s+)?$/i.test(before)) return null; // "tickets 900 for tomorrow"
  const begins = BEGINS.test(before) || /^from\b/i.test(ahead.found);
  return {
    recurring: { frequency: 'monthly', date: ahead.date, day: Number(ahead.date.slice(8)), ...(begins ? { isGuess: true } : { remaining: 1, isPlan: true }) },
    rest: `${begins ? before.replace(BEGINS, ' ') : before} ${text.slice(ahead.index + ahead.found.length)}`,
  };
}

function parseSegment(input, context) {
  const { today, custom, accounts, asBill, once, toPay } = context;
  const { isPrivate, rest: segment } = takePrivate(input);
  let text = ` ${inEnglish(segment)} `.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\bpay day\b/i, 'payday');
  const entry = { type: 'expense', tags: [], note: null, ...(isPrivate && { isPrivate }) };

  text = text.replace(/(^|\s)#([\p{L}\d][\p{L}\d_-]*)/gu, (_, lead, tag) => {
    entry.tags.push(tag.toLowerCase());
    return lead;
  });
  const numbers = [];
  text = text.replace(ASIDE, (_, note) => { numbers.push(show(note)); return ' '; });
  text = text.replace(/\b(?:note|notes)\s*:\s*(.+)$/i, (_, note) => { entry.note = note.trim(); return ''; });
  const promised = asBill ? null : takePromises(text, today);
  if (promised && /\p{L}{2}/u.test(extractAmount(promised.rest)?.rest || '')) {
    const { rest, ...promises } = promised;
    Object.assign(entry, promises);
    text = ` ${rest} `;
  }
  text = text.replace(/\(([^)]*[a-z][^)]*)\)/i, (_, note) => { entry.note ??= note.trim(); return ' '; });

  if (SOME_DAY.test(text)) [text, entry.isSomeDay] = [text.replace(SOME_DAY, ' '), true];
  text = text.replace(/(?<=\s)some\s?time\s+(?=(?:last|this)\s)|(?<=\s(?:last|this)\s+(?:week|month))\s+some\s?time(?=\s)/i, '');

  const business = /\b(?:for (?:work|business|the business)|work expense|business expense)\b|\bbusiness\s*$/i;
  entry.isBusiness = business.test(text) || entry.tags.some(t => t === 'business' || t === 'work');
  // "petrol 600 at 45210km", "at 23.45/l": worth keeping, but no shop. "Checkers 450 with a 100 voucher" is 450 at Checkers.
  for (const aside of [AT_READING, WITH_VOUCHER]) text = text.replace(aside, (_, words) => { entry.note ??= words.trim(); return ' '; });
  text = asDebitOrder(text.replace(business, ' ').replace(TIME, ' ').replace(FROM_WALLET, ' cash ').replace(AT_PERCENT, ' '));

  const spread = takeSpread(text, asBill);
  if (spread) text = spread.rest;
  const isOnce = asBill && ONCE.test(text);
  if (isOnce) text = text.replace(ONCE, ' ');
  const rhythm = extractFrequency(text);
  // In a reminder "end of the month" is the day to pay it, unless it says every month.
  const isDeadline = (once || toPay) && rhythm?.day === 31 && !FREQUENCY_WORDS.test(text) && !/\b(?:every|each)\b/i.test(text);
  const spoken = (isDeadline ? null : rhythm) || (spread && { ...spread.rhythm, rest: text });
  const year = spoken ? partsOfYear(spoken, spread) : null;
  // A bill has no rhythm word of its own: "bill rent 6500 on the 1st" is monthly.
  const frequency = spoken || (asBill ? { frequency: 'monthly', day: null, rest: text } : null);
  const plan = frequency ? null : takePlan(text, today, toPay);
  // Without a day there is nothing to remind them of, and it was not paid either.
  if (toPay && !plan && !frequency) return null;
  if (plan) {
    entry.recurring = plan.recurring;
    text = plan.rest;
  } else if (frequency) {
    const { times, ...spec } = year ? { ...year.rhythm, rest: year.rest } : frequency;
    const { recurring, rest, isOnDay } = readBillDates(spec, today, year || (spread && { remaining: spread.times }));
    const isSingle = isOnce || (once && !spoken && !isOnDay && recurring.date);
    entry.recurring = { ...recurring, ...(isSingle && { remaining: 1 }), ...(!spoken && !isOnce && { isGuess: true }) };
    text = rest;
  } else {
    const dated = findDate(text, today);
    // "for 3 Jan" and days still to come say what it is for, not when it was paid.
    const purpose = dated.date && (dated.date > today || /\bnext\b/i.test(dated.found)
      || (/\bfor\s+(?:the\s+)?$/i.test(text.slice(0, dated.index)) && !/yesterday|today|gister|izolo|last/i.test(dated.found)));
    if (purpose) text = `${text.slice(0, dated.index)}${hide(dated.found)}${text.slice(dated.index + dated.found.length)}`;
    else if (dated.date) { entry.date = dated.date; text = dated.rest; }
  }

  // "flight 3500, claim from Acme"
  const claim = asBill ? null : takeClaim(text);
  if (claim) {
    entry.claimFrom = claim.person;
    if (claim.amount) entry.claimAmount = claim.amount;
    if (claim.currency) entry.claimCurrency = claim.currency;
    text = claim.rest;
  }

  let paidFrom = null;
  if (!entry.recurring) {
    const { rest, paymentMethod, ...source } = takeSource(text, accounts);
    if (rest !== text && extractAmount(rest)) {
      Object.assign(entry, source);
      paidFrom = paymentMethod;
      text = rest;
    }
  }

  const wordsLeft = squeeze(text).split(' ').length;
  let payment = takePayment(squeeze(text));
  // "bill credit card 2000": then it is what the bill is called.
  if (asBill && !readMoney(payment.rest)?.rest) payment = { method: null, rest: squeeze(text) };
  // If removing the payment words also lost the amount, keep the original text.
  const money = readMoney(payment.rest) || readMoney(squeeze(text));
  if (!money) return null;
  entry.paymentMethod = paidFrom || (readMoney(payment.rest) ? payment.method : null);

  const parts = year ? year.times : spread?.isTotal ? spread.times : 1;
  entry.amount = parts > 1 ? round2(money.amount / parts) : money.amount;
  if (frequency?.times && !year) {
    entry.amount = round2(money.amount * frequency.times);
    entry.note ??= 'twice a week'; // it becomes a part of the name of the bill
  }
  if (year ? year.remaining : spread?.isTotal) entry.recurring.total = money.amount;
  entry.currency = money.currency;
  if (money.tip) entry.tip = money.tip;
  // What was multiplied is said with it, so that a wrong reading is seen at once.
  if (money.how && !entry.recurring) entry.note ??= money.how;
  const rest = money.rest.replace(PUNCTUATION, ' ');

  const said = segment.trim();
  const someone = SOMEONE_PAID.test(said) && !matchCategory(said.match(THING_PAID)?.[1] || '', custom);
  // "tax refund" is money in; a refund from a shop is spending that came back.
  const taxBack = TAX_REFUND.test(said);
  // "Acme will refund me" is about who pays it back, and not about a refund.
  const told = claim ? rest : said;
  const isShop = name => Boolean(name && findMerchant(name, { isName: true }));
  const refund = !taxBack && ((!claim && isShop(said.match(SHOP_PAYS_BACK)?.[1]))
    || (!someone && (REFUND_CUES.test(told) || (/\bback from\b/i.test(told) && Boolean(findMerchant(told))))));
  const tidy = squeeze(rest);
  const place = tidy.match(PLACE);
  const fromSomeone = place && /^\s*from\b/i.test(place[0]) && !findMerchant(place[1]) && !matchCategory(place[1], custom)
    && ONLY_MONEY.test(cleanName(tidy.replace(place[0], ' ')));
  if (refund) entry.amount = -entry.amount;
  else if (someone || taxBack || money.sign === '+' || (INCOME_CUES.test(rest) && !WAGES_PAID.test(rest)) || GOT_MONEY.test(said) || fromSomeone || PAID_TO_THEM.test(tidy)) entry.type = 'income';
  if (money.sign === '-' && entry.amount > 0) Object.assign(entry, { type: 'expense', isMinus: true });

  // "lunch at Nando's" → merchant after at/from, the rest describes it.
  const income = entry.type === 'income';
  const known = findMerchant(tidy);
  const giver = income ? tidy.match(GIVER) || (!place && tidy.match(PAYER)) : null;
  const payee = !income && !known && !place ? tidy.match(PAYEE) : null;
  let merchant = null;
  let description = tidy;
  if (giver) {
    merchant = findMerchant(giver[1], { isName: true })?.name || titleCase(cleanName(giver[1]));
    description = giver[2];
  } else if (payee) {
    merchant = titleCase(payee[1]);
    description = payee[2];
  } else if (place) {
    merchant = findMerchant(place[1])?.name || titleCase(cleanName(place[1]));
    description = squeeze(tidy.replace(place[0], ' '));
  } else if (known) {
    merchant = known.name;
    description = removeAlias(tidy, known.alias);
  }
  description = cleanName(!income && INVOICE_IN.test(tidy) ? description.replace(/\binvoice\b/i, ' ') : description);

  const online = description.match(/^(.*\p{L}.*)\s+online$/iu); // "ordered a phone case online for 199"
  if (online && !entry.paymentMethod) [description, entry.paymentMethod] = [online[1], 'Online'];

  const isWage = WAGES_PAID.test(tidy);
  const described = matchCategory(isWage ? description.replace(/\s+(?:wages?|salary|pay|bonus)\b/i, '') : description, custom, { income });
  entry.category =
    described
    || (merchant ? findMerchant(merchant, { isName: true })?.category : null)
    || (merchant ? matchCategory(merchant, custom, { income }) : null)
    || null;
  // "lunch at Spar" says what it was; a learned "Spar is groceries" must not win.
  entry.categoryIsExplicit = Boolean(merchant && described);
  // A shop's own category beats a vague word: "woolies food" is groceries.
  if (known && !place && !giver && !income && !matchCategory(description, custom, { exact: true })) {
    entry.category = known.category;
    entry.categoryIsExplicit = false;
  }
  // "Uber to the gym" is about the ride, and not about the gym.
  if (known?.category === 'transport' && !place && /(?:^|\s)(?:to|from|home|back)(?=\s|$)/i.test(tidy)) Object.assign(entry, { category: known.category, categoryIsExplicit: false });
  // "sassa grant 2180", "tips 320": what the category says about the direction.
  if (taxBack) entry.category = 'other-income';
  if (isIncomeCategory(entry.category)) {
    entry.type = 'income';
    entry.amount = Math.abs(entry.amount);
  }

  entry.merchant = show(merchant || (NO_NAME.test(description) ? null : titleCase(description)) || null);
  // "groceries 250 at Spar": the category already says it.
  const saysNothingNew = [merchant, entry.category?.replace(/-/g, ' '), categoryLabel(entry.category)]
    .some(name => name && normalizeMerchant(name) === normalizeMerchant(description));
  if (merchant && description && !entry.note && !saysNothingNew) entry.note = show(description);
  // Not for a bill: there the note becomes a part of its name.
  if (numbers.length && !entry.recurring) entry.note = [entry.note, ...numbers].filter(Boolean).join(', ');
  entry.tags = [...new Set(entry.tags)];
  // "Tell me about the 7 dwarfs" has a number too. Worth a second opinion.
  const words = description.split(' ').length;
  const vague = words > 6 || (!money.marked && !entry.category && !entry.recurring && words > 4);
  if (!merchant && !entry.recurring && isSentence(description)) entry.isOdd = true;
  if (money.unsure || someone || vague || entry.isOdd || year?.isOdd || wordsLeft > 12 || UNSURE_CUES.some(cue => cue.test(said.replace(WORKED_OUT, ' ')))) entry.unsure = true;
  return entry;
}

// "Overcharged", "it was", "they said". "IT support" and "Will" are names.
const IS_SENTENCE = /(?:^|\s)(?:i|i'm|i've|we|he|she|they|them|him|was|were|is|are|am|had|has|have|did|does|went|came|gave|paid|bought|spent|cost|(?:over)?charged|took|needed|wanted|thought|think|know|knew|said|told|asked|forgot|should|would|could|must|because|when|if|until|still|already|very|which|never|brought|owes?|while|cashed)(?=\s(?!by\s)|$)|\s(?:it|us|will|can|you|so|not|pays)(?=\s|$)/i;

/** More than what something is called: "the plumber overcharged". */
export const isSentence = name => IS_SENTENCE.test(name);

// "The bill was 210", "price 210": what it was for is still to be said.
const NO_NAME = /^(?:price|cost|bill|damage|amount|slip)$/i;

function removeAlias(text, alias) {
  const words = alias.split(' ').map(escapeRegex).join("[^a-z0-9]+(?:and[^a-z0-9]+|n[^a-z0-9]+)?");
  const loose = new RegExp(`\\b${words}\\b(?:'?s\\b)?`, 'i');
  const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (loose.test(plain)) return squeeze(plain.replace(loose, ' '));
  // Spelt with an apostrophe or symbol the alias has lost ("nando's").
  const squashed = plain.replace(/['’&]/g, '');
  return loose.test(squashed) ? squeeze(squashed.replace(loose, ' ')) : text;
}

// "Oh, coffee 50", "ja lunch 80": said before what it is about.
const INTERJECTION = /^(?:(?:oh|ja|yes|yeah|yep|yup|so|hey|plus|ok(?:ay)?|hold\s+on|hang\s+on)\b[\s,!.]*)+(?=\S)/i;
// "Quickly bought airtime", "treated myself to a massage", "went for sushi": how they got it is no part of its name.
const HOW = new RegExp(`^(?:(?:i|we|i've|ive)\\s+)?(?:(?:just|also|then|quickly|finally|ended\\s+up|had\\s+to|needed\\s+to|decided\\s+to|managed\\s+to|went\\s+and)\\s+)*(?:${[
  'bought|buy|buying|purchased|got|get|getting|had|paid|pay|paying|grab(?:bed)?|pick(?:ed)?\\s+up|order(?:ed)?|fetch(?:ed)?|renew(?:ed)?|ate(?:\\s+at)?|drank|been\\s+to|donated(?:\\s+to)?',
  '(?:splurged|splashed\\s+out|blew)(?:\\s+on)?|(?:forked|shelled)\\s+out(?:\\s+for)?|coughed\\s+up(?:\\s+for)?|treated\\s+(?:myself|ourselves|us|(?:the|my)\\s+[^\\s\\d]+)(?:\\s+to)?',
  'went\\s+(?:to|for|out\\s+for)|popped\\s+(?:into|in\\s+(?:at|to)|out\\s+for|by)|stopped\\s+(?:at|by|for)|loaded(?=\\s+(?:some\\s+)?(?:electricity|airtime|data|prepaid))',
].join('|')})(?:\\s+|$)`, 'i');
// "Bread on the way home", "domestic for this week", "tickets for everyone"
const TAIL = /\s+(?:on\s+(?:the|my)\s+way\s+(?:home|back|to\s+work)|(?:for\s+)?this\s+week|for\s+(?:today|every(?:one|body)|all\s+of\s+us|us|me|myself))$/i;
// "The other day", "a few days ago": not today, and which day is still to be said.
const SOME_DAY = /(?<=^|[\s,])(?:the\s+other\s+(?:day|night|week)|(?:(?:a\s+)?few|some|several|(?:a\s+)?couple\s+of)\s+(?:days|weeks)\s+(?:ago|back)|a\s+while\s+(?:ago|back)|some\s?time\s+(?:ago|back)|recently|earlier\s+(?:on\s+)?(?:this|in\s+the)\s+week)(?=$|[\s,])/i;

/** Drop filler words from both ends, keep the ones in the middle. */
function cleanName(text) {
  const words = squeeze(text.replace(ASIDE, ' ')).replace(INTERJECTION, '').replace(/^((?:i|we)\s+)?(?:just\s+)?(?:re)?pa(?:id|y)\s+off\s+/i, '')
    .replace(HOW, '').replace(TAIL, '').split(' ').filter(Boolean);
  while (words.length && FILLER.has(words[0].toLowerCase())) words.shift();
  while (words.length && FILLER.has(words[words.length - 1].toLowerCase())) words.pop();
  return cut(words.join(' ').replace(/^[^\p{L}\d\ue000-\ue009]+|[^\p{L}\d)!'+\ue000-\ue009]+$/gu, ''), 80);
}

// ── Several at once ──────────────────────────────────────────────────────────

// "45 coffee 30 taxi 120 lunch"
const AMOUNTS_FIRST = /^(?:r?\d+(?:[.,]\d{1,2})?\s+\p{L}[\p{L}'-]*(?:\s+\p{L}[\p{L}'-]*){0,2}(?:\s+(?=r?\d)|$)){2,}$/iu;

/** "coffee 45 lunch 120": a list without commas, when every part has its own category or shop, or when it is long. */
function splitRun(typed, custom) {
  const isTurned = AMOUNTS_FIRST.test(typed.trim());
  const line = isTurned ? typed.trim().replace(/(r?\d+(?:[.,]\d{1,2})?)\s+(\D+?)(?=\s+r?\d|$)/gi, '$2 $1') : typed;
  if (NAMED_NUMBERS.some(named => typed.search(named) >= 0)) return null;
  const parts = [];
  let words = [];
  const all = line.trim().split(/\s+/);
  for (const [i, word] of all.entries()) {
    // "electricity 65 units R200": a number with a unit is no amount.
    if (!/^r?\d+(?:[.,]\d{1,2})?$/i.test(word) || UNIT_AFTER.test(` ${all[i + 1] || ''}`)) { words.push(word); continue; }
    if (!words.length) return null;
    parts.push({ name: words.join(' '), amount: word });
    words = [];
  }
  if (words.length || parts.length < 2) return null;
  const isKnown = name => Boolean(matchCategory(name, custom) || findMerchant(name));
  // "meat 420 ice 40 wood 60"
  const isList = !isTurned && parts.length > 2 && parts.some(p => isKnown(p.name)) && parts.every(p => Number(p.amount.replace(/^r|,\d+$/gi, '')) > 12 && /^\p{L}[\p{L}'-]*(?:\s\p{L}[\p{L}'-]*)?$/u.test(p.name) && !isSentence(p.name) && !paymentMethod(p.name));
  const separate = parts.every(({ name, amount }, i) => {
    const next = parts[i + 1]?.name.split(' ')[0] || '';
    const counts = /^\d+$/.test(amount) && Number(amount) <= 12 && /^\p{L}{3,}s$/u.test(next); // "steers 2 burgers 69"
    return !counts && !/\s(?:for|at|of|x)$/i.test(name) && !LABEL_BEFORE.test(`${name} `) && !(isTurned && Number(amount) <= 12) && (isList || isKnown(name));
  });
  return separate ? parts.map(p => `${p.name} ${p.amount}`) : null;
}

/** "Claim 600 from the medical aid", "3 year warranty", "for work", "private": about the expense in front of it. */
export const isAside = (part, today) => /^(?:for\s+)?(?:work|business)$/i.test(part) || !takePrivate(part).rest
  || takePromises(part, today)?.rest === '' || takeClaim(`item 100, ${part}`)?.rest.trim() === 'item 100';

// "petrol 600/lunch 85": a slash between whole items. "5/11" and "23.45/l" are none.
const ITEM = /^\p{L}[\p{L}\s'&-]*\s+r?\d+(?:[.,]\d{1,2})?$/iu;
const SHOP_AT_END = /\s(?:at|@)\s+[^\d,;]+$/i;

function splitSegments(typed, { today, custom }) {
  const slashed = typed.split(/\s*\/\s*/);
  const line = slashed.length > 1 && slashed.every(p => ITEM.test(p)) ? slashed.join(', ') : typed;
  const parts = [];
  // "petrol 600 n lunch 85", while "pick n pay 450" is a shop.
  for (const part of line.split(/\s*[,;]\s+|\s+(?:and|&|plus|en)\s+|\s+\+\s+|(?<=\d)\s+n\s+(?=[a-z])/i).map(s => s.trim()).filter(Boolean)) {
    if (parts.length && isAside(part, today)) parts.push(`${parts.pop()}, ${part}`);
    else parts.push(part);
  }
  if (parts.length < 2) return splitRun(line, custom) || [line];
  const complete = parts.every(p => {
    const money = extractAmount(extractDate(p, today).rest);
    return money && /\p{L}{2,}/u.test(money.rest) && !paymentMethod(money.rest) && !ONLY_COUNTS.test(p); // "zoo 2 adults and 3 kids 320"
  });
  // "petrol 500 and coffee 35 at engen": one shop at the end is where all of it was bought.
  const shop = complete ? parts.at(-1).match(SHOP_AT_END) : null;
  if (shop && findMerchant(shop[0]) && parts.slice(0, -1).every(p => !/\s(?:at|from|@)\s/i.test(p) && !findMerchant(p))) return parts.map((p, i) => (i < parts.length - 1 ? `${p}${shop[0]}` : p));
  if (complete) return parts;

  // "yesterday: coffee 45, lunch 120" or "coffee 45, lunch 120, yesterday"
  const dateOnly = i => {
    const { date, rest } = extractDate(parts[i], today);
    return date && !rest.replace(/[^\p{L}\d]/gu, '');
  };
  if (parts.length > 2 && dateOnly(parts.length - 1)) {
    const head = splitSegments(parts.slice(0, -1).join(', '), { today, custom });
    if (head.length > 1) return [...head.slice(0, -1), `${head[head.length - 1]} ${parts[parts.length - 1]}`];
  }
  return [line];
}

// "checkers 850 of which 200 gifts", "makro 1200, 300 of it was for work"
// "checkers 450 including airtime 100": also a part of the 450, and nothing on top of it.
const OF_WHICH = /^(.*?\d.*?)[\s,;.]+(?:of\s+which\s+(.+)|((?:r\s?)?\d[\d.,]*\s+of\s+(?:it|that|this|which)\s+.+)|incl(?:uding|udes|\.)?\s+(.*\d.*))$/iu;

/** One expense of which parts belong elsewhere, or null. `parts` are for services/parts.js. */
function divided(line, context) {
  const m = line.match(OF_WHICH);
  const head = m && parseSegment(m[1], context);
  if (!head?.merchant || head.type !== 'expense' || head.recurring) return null;
  const parts = (m[2] || m[3] || m[4]).split(/\s*[,;]\s+|\s+(?:and|&|en)\s+/i).map(said => {
    const money = extractAmount(said);
    const name = (money?.rest || '').replace(/^(?:of\s+(?:it|that|this|which)\s+)?(?:(?:was|is|were|are|goes|went)\s+)?(?:(?:for|to|on|a|an|the|my)\s+)*/i, '');
    if (/^(?:work|business)$/i.test(name)) return { amount: money.amount, isBusiness: true };
    const category = money && matchCategory(name, context.custom, { exact: true });
    return category && !isIncomeCategory(category) ? { amount: money.amount, category } : null;
  });
  const sum = round2(parts.reduce((n, p) => n + (p?.amount || 0), 0));
  const elsewhere = parts.some(p => p?.isBusiness || (p && p.category !== head.category));
  if (parts.every(Boolean) && sum < head.amount) return elsewhere ? { ...head, parts, unsure: undefined } : { ...head, note: head.note || cut(m[2] || m[3] || m[4], 80) };
  // "of which 100 was for mom" is no category. It stays one expense, with what they said about it.
  const amounts = (m[2] || m[3] || '').match(/\d[\d.,]*/g) || [];
  return amounts.length === 1 && extractAmount(amounts[0])?.amount < head.amount && !head.unsure ? { ...head, note: head.note || cut(m[2] ? `of which ${m[2]}` : m[3], 80) } : null;
}

/** "lunch 120, R50 tip": the tip belongs to the lunch. */
function foldTips(entries) {
  return entries.reduce((list, e) => {
    const meal = list[list.length - 1];
    if (meal && e.merchant === 'Tip' && !e.category && !e.recurring && meal.type === e.type && !meal.recurring) {
      meal.amount = round2(meal.amount + e.amount);
      meal.tip = round2((meal.tip || 0) + e.amount);
    } else list.push(e);
    return list;
  }, []);
}

/** Give each its date, and work out from there how long a warranty lasts. */
function dated(entries, sharedDate, today) {
  for (const e of entries) {
    e.date ??= sharedDate || today;
    for (const field of ['warrantyUntil', 'returnBy']) if (e[field]) e[field] = readDeadline(e[field], today, e.date);
  }
  return entries;
}

// "hi, coffee 45", "good morning lunch 120", "coffee 45 :)", "please add coffee 45 thanks": politeness is no part of the name.
const GREETING = /^(?:(?:hi|hey|hello|hallo|howzit|heita|sawubona|molo|dumelang?|good\s+(?:morning|afternoon|evening|day)|goeie\s+(?:m[oô]re|middag|naand))\b(?:\s+there\b)?[\s,!.]*)+(?=\S)/i;
const SMILEY = /(?<=\s)[:;=]-?[)(DPp]+(?=\s|$)/g;
// "Oops, forgot to add lunch 80": it is about the lunch. "I forgot to pay the rent 5000" is no payment.
export const FORGOT = /^(?:(?:oh|oops|sorry|ag|eish|actually|wait|no)[\s,!.]+)*(?:i(?:'ve)?\s+)?(?:(?:also|nearly|almost|completely|totally)\s+)*(?:forgot|forgotten)[\s,:]+(?:(?:to\s+(?:add|log|say|mention|send|put\s+in|tell\s+you)(?:\s+about)?|about)\s+)?(?!to\s)(?:(?:the|my|a)\s+)?(?=.*\d)/i;
const THANKS = /[\s,.!]+(?:thanks|thank\s+you|thanx|thx|dankie|ngiyabonga|please|pls)[\s.!]*$/i;
export const tidyMessage = text => inOneWord(text.trim()).replace(GREETING, '').replace(FORGOT, '').replace(SMILEY, ' ').replace(THANKS, '').trim();

// "domestic worker 350 every tuesday and friday": a bill has one rhythm, so these are two bills.
const TWO_DAYS = new RegExp(`\\b((?:every|each)\\s+)${WEEKDAY}s?(?:\\s*(?:,|and|&|en)\\s*${WEEKDAY}s?)(?:\\s*(?:,|and|&|en)\\s*${WEEKDAY}s?)?\\b`, 'i');
function severalDays(segment) {
  const m = segment.match(TWO_DAYS);
  return m ? m.slice(2).filter(Boolean).map(day => segment.replace(m[0], `${m[1]}${day}`)) : [segment];
}

/** "bicycle 1800 on lay-by over 6 months, deposit 300": the deposit is paid now, and what is left of the price in parts. */
function payDeposit(entries) {
  const [plan, deposit] = entries;
  const { total, remaining } = plan?.recurring || {};
  if (entries.length !== 2 || !total || !remaining || deposit.recurring || deposit.type !== 'expense' || !/^deposit$/i.test(deposit.merchant || '') || deposit.amount >= total) return;
  plan.recurring.total = round2(total - deposit.amount);
  plan.amount = round2(plan.recurring.total / remaining);
  Object.assign(deposit, { merchant: `${plan.merchant} deposit`, category: plan.category });
}

const TOTAL_LINE = /^(?:total|totaal|sub ?total|sum|altogether|all together|in total)\s*[:=-]?\s*(.+)$/i;
// "coffee 45 and muffin 30, 75 in total"
const TOTAL_BEHIND = /^(?:so\s+|that'?s\s+|is\s+)?(\S+)\s+(?:in\s+total|total|altogether|all\s+together)$/i;
// "bread 20, milk 35, total 55 at spar": the shop is where the list was bought, and no part of the total.
const SHOP_BEHIND_TOTAL = /([,;]\s*total\s+\S+)(\s+(?:at|@)\s+[^\d,;]+)$/i;

/** A list under the name of a shop is one visit: one entry, with the lines as its items. */
function oneVisit(shop, entries, total, custom) {
  const known = findMerchant(shop, { isName: true });
  const sum = round2(entries.reduce((n, e) => n + e.amount, 0));
  const [first] = entries;
  const clear = entries.every(e => e.type === 'expense' && e.merchant && !e.recurring && !e.unsure);
  const unsure = !known || !clear || (total !== null && Math.abs(total - sum) > 0.005);
  return {
    type: 'expense',
    tags: [...new Set(entries.flatMap(e => e.tags))],
    note: null,
    isBusiness: entries.some(e => e.isBusiness),
    ...(entries.some(e => e.isPrivate) && { isPrivate: true }),
    date: first.date,
    paymentMethod: entries.find(e => e.paymentMethod)?.paymentMethod || null,
    amount: total ?? sum,
    currency: first.currency,
    merchant: known?.name || titleCase(cleanName(shop)) || null,
    category: known?.category || matchCategory(shop, custom) || (new Set(entries.map(e => e.category)).size === 1 ? first.category : null),
    categoryIsExplicit: false,
    items: entries.filter(e => e.merchant).map(e => ({ name: e.merchant, total: e.amount })),
    ...(unsure && { unsure }),
  };
}

/**
 * Parse a message into expenses/income. Returns null when it does not look like
 * one (a question, a command, small talk, a plan, or no amount).
 *
 * @param {string} text
 * @param {{ today: string, custom?: {name:string}[], accounts?: Object[], asBill?: boolean, once?: boolean }} context
 *   accounts: their own, to know them by name;
 *   asBill: the message describes a bill, so without a rhythm it is monthly and
 *   "on the 1st" is the day it is due;
 *   once: a bill with a date but no rhythm is a single payment: "the plumber 850 on friday".
 * @returns {null | Array<{type, amount, currency, merchant, category, categoryIsExplicit, date, paymentMethod, tags, note, isBusiness, isPrivate,
 *   claimFrom, claimAmount, claimCurrency, warrantyUntil, returnBy, recurring, tip, items, unsure}>}
 *   `recurring` is { frequency, interval?, day?, weekday?, remaining?, date?, total?, isGuess?, isPlan? }:
 *   `total` is the price of what is paid in parts; `isGuess`: they did not say how often it comes back;
 *   `isPlan`: a day still to come made it a single payment, "dentist 800 tomorrow".
 *   `unsure` marks a reading that needs a second opinion before it is saved.
 */
export function parseQuickAdd(text, options) {
  const read = readTyped(text, options);
  // "☕ 45" says it with a picture.
  const isNamed = read?.every(e => /\p{L}{2}/u.test(e.merchant || '') && !e.unsure);
  const spelled = isNamed ? null : spellOut(text, options.custom);
  return (spelled && readTyped(spelled, options)) || read;
}

function readTyped(text, { today, custom = [], accounts = [], asBill = false, once = false }) {
  const typed = setNumbersAside(tidyMessage(wordsToDigits(String(text || ''))));
  const toPay = !asBill && MUST_PAY.test(typed);
  const input = toPay ? typed.replace(MUST_PAY, 'pay ') : typed;
  if (!input || looksLikeQuestion(input)) return null;
  // "Acme will pay me back" after an expense asks for nothing.
  const told = asBill ? input : takeClaim(input)?.rest.trim() || input;
  if (!asBill && NOT_SPENDING.some(cue => cue.test(told))) return null;

  let lines = input.split(/\n+/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  if (lines.some(l => l.length > 600)) return null;
  // "keep these private" on a line of its own is about all of them.
  const isAside = l => !takePrivate(l).rest;
  let allPrivate = PRIVATE_FROM_HERE.test(input) || lines.some(isAside);
  if (allPrivate) lines = lines.map(l => l.replace(PRIVATE_FROM_HERE, '')).filter(l => !isAside(l));

  // A first line (or prefix) that is only a date applies to everything below.
  let sharedDate = null;
  const prefix = lines[0]?.match(/^([^:]{3,30}):\s*(.*)$/);
  if (prefix) {
    const { date, rest } = extractDate(prefix[1], today);
    if (date && !rest.trim()) {
      sharedDate = date;
      if (prefix[2]) lines[0] = prefix[2];
      else lines.shift();
    }
  } else if (lines.length > 1) {
    const { date, rest } = extractDate(lines[0], today);
    if (date && !rest.trim()) { sharedDate = date; lines.shift(); }
  }

  // "Checkers / milk 35 / bread 20 / total 55": a shop on top, a total at the bottom.
  let total = null;
  let shop = null;
  const closing = lines.length > 1 ? lines[lines.length - 1].match(TOTAL_LINE) : null;
  const sum = closing && extractAmount(closing[1]);
  if (sum && !sum.rest) { total = sum.amount; lines.pop(); }
  if (lines.length > 1 && !/\d/.test(lines[0]) && lines[0].split(/\s+/).length <= 5) {
    const top = takePrivate(lines.shift());
    allPrivate ||= top.isPrivate;
    shop = top.rest.replace(/[\s:,-]+$/, '');
  }

  // "spar: bread 20, milk 35", "at spar: …": the shop in front of a list.
  // "Spar 103: bread 20, milk 35, eggs 48" says the total with it.
  const front = !shop && lines.length === 1 && !asBill ? lines[0].match(/^(?:at\s+)?([^:\d]{2,30}?)(?:\s+(r?\s?\d[\d.,]*))?:\s*(\S.*[,;].*)$/i) : null;
  if (front && findMerchant(front[1], { isName: true })) {
    [, shop, , lines[0]] = front;
    total ??= front[2] ? extractAmount(front[2])?.amount ?? null : null;
  }
  // "Lunch 205: burger 120, coke 85" is one lunch, when it adds up.
  const plate = front?.[2] && !shop && round2(scanNumbers(front[3]).reduce((n, t) => n + t.value, 0)) === extractAmount(front[2])?.amount
    ? parseSegment(`${front[1]} ${front[2]}`, { today, custom, accounts, asBill, once, toPay }) : null;
  if (plate && !plate.recurring) {
    const items = splitSegments(front[3], { today, custom }).map(s => parseSegment(s, { today, custom, accounts }));
    if (items.length > 1 && items.every(e => e?.merchant && !e.recurring && !e.isOdd)) {
      const said = key => items.find(e => e[key])?.[key];
      return dated([{
        ...plate, date: plate.date || said('date'), paymentMethod: plate.paymentMethod || said('paymentMethod') || null, items: items.map(e => ({ name: e.merchant, total: e.amount })), ...(allPrivate && { isPrivate: true }),
      }], sharedDate, today);
    }
  }

  const bare = lines.map(l => l.replace(PRIVATE_UP_TO_HERE, ''));
  const whole = lines.length === 1 && !asBill ? divided(bare[0], { today, custom, accounts }) : null;
  if (whole) return dated([{ ...whole, ...((allPrivate || bare[0] !== lines[0]) && { isPrivate: true }) }], sharedDate, today);

  const entries = [];
  for (const [i, line] of bare.entries()) {
    // "petrol 600, lunch 85, total 685": the total is a check, and no third expense.
    const listed = line.replace(SHOP_BEHIND_TOTAL, '$2$1');
    const comma = Math.max(listed.lastIndexOf(','), listed.lastIndexOf(';'));
    const last = comma > 0 ? listed.slice(comma + 1).trim() : '';
    const lineSum = extractAmount((last.match(TOTAL_LINE) || last.match(TOTAL_BEHIND))?.[1] || '');
    const lineTotal = lineSum && !lineSum.rest ? lineSum.amount : null;
    const segments = splitSegments(lineTotal === null ? line : listed.slice(0, comma), { today, custom });
    const parsed = segments.flatMap(s => {
      const days = severalDays(s).map(day => parseSegment(day, { today, custom, accounts, asBill, once, toPay }));
      // Two bills with one name would be one bill, so each is called after its day.
      if (days.length > 1) for (const p of days) if (p?.recurring?.weekday) p.note ??= titleCase(p.recurring.weekday);
      return days;
    });
    if (parsed.some(p => !p)) return null;
    if (allPrivate || line !== lines[i]) for (const p of parsed) p.isPrivate = true;
    // One date at the end of a list belongs to the whole list.
    const dated = parsed.filter(p => p.date);
    if (parsed.length > 1 && dated.length === 1 && (parsed[0].date || parsed[parsed.length - 1].date)) {
      for (const p of parsed) p.date ??= dated[0].date;
    }
    const folded = foldTips(parsed);
    if (lineTotal !== null && shop && bare.length === 1) total = lineTotal;
    else if (lineTotal !== null && Math.abs(lineTotal - round2(folded.reduce((n, e) => n + e.amount, 0))) > 0.005) for (const e of folded) e.unsure = true;
    entries.push(...folded);
  }
  if (!entries.length) return null;
  payDeposit(entries);
  // "bread 20, milk 35, discount 10": money off the rest of the list.
  for (const [i, e] of entries.entries()) if (i && e.type === 'expense' && e.amount > 0 && /^(?:discount|off|korting)$/i.test(e.merchant || '')) Object.assign(e, { amount: -e.amount, category: entries[i - 1].category });
  dated(entries, sharedDate, today);
  // "spar 103, bread 20, milk 35, eggs 48": the shop with the sum of what follows is one visit, and not twice the money.
  const [first, ...items] = entries;
  const known = first.note || first.type !== 'expense' ? null : findMerchant(first.merchant, { isName: true });
  // Only what such a shop sells: "checkers 100, lunch 60, taxi 40" are three expenses.
  if (!shop && bare.length === 1 && items.length > 1 && known && items.every(e => e.merchant && (!e.category || e.category === known.category) && !findMerchant(e.merchant, { isName: true }))
    && Math.abs(first.amount - round2(items.reduce((n, e) => n + e.amount, 0))) < 0.005) return [oneVisit(first.merchant, items, first.amount, custom)];
  if (shop) return [oneVisit(shop, entries, total, custom)];
  // Without a shop the total line is only a check on the lines above it.
  if (total !== null && Math.abs(total - round2(entries.reduce((n, e) => n + e.amount, 0))) > 0.005) for (const e of entries) e.unsure = true;
  return entries;
}

/** First due date for a recurring entry, or null when nothing was said about it. */
export function firstDueDate(recurring, today) {
  if (recurring.date) return recurring.date;
  if (recurring.frequency === 'monthly' && recurring.day) return nearestMonthDay(recurring.day, today, true);
  if (recurring.frequency === 'weekly' && recurring.weekday) {
    return extractDate(`this ${recurring.weekday}`, today, { future: true }).date;
  }
  return null;
}
