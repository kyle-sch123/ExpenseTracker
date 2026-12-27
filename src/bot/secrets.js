// PINs, one-time codes, passwords and the details of a bank card. They are nobody else's business: a message with one is
// not kept, and Gemini never sees it. What is on somebody's bank account does not go there either.

// Things that are bought: "rolling pin 185", "hair pins 40", "password manager 45".
const PIN_OF = '(?:rolling|hair|bobby|safety|drawing|push|lapel|clothes|sewing|dressmaker\\S*|bowling|tie|enamel|brooch|cotter|split|tent|hinge|locking|steel|metal|gold|silver|badge|curling|nappy|map|thumb|quilting|hat|kilt|cloth)';
const PIN = `(?<!${PIN_OF}[\\s-])pins?(?![\\s-]?(?:cushion|board|badge|ball|wheel|stripe|hole))`;
const PASSWORD = '(?:pass\\s?(?:words?|phrases?)|wagwoorde?)(?!\\s+(?:manager|keeper|vault|book|generator|app|subscription))';
// "Branch code 632005" and "discount code 1234" are no secret, and "code 10 licence 3500" has no code in it.
const CODE = '(?<!\\b(?:branch|post(?:al)?|zip|area|product|item|stock|bar|qr|promo(?:tion)?|discount|voucher|coupon|error|dress|ref(?:erence)?|tax|industry|swift|colou?r|paint|model|size|licen[cs]e|course|project|cost|order|booking|tracking)\\s)(?:codes?|kode)';
const SECRET_CODE = '(?:verification|security|access|confirmation|authori[sz]ation|auth|log[\\s-]?in|sign[\\s-]?in|reset|activation|approval|banking|unlock|alarm|gate|door|safe|entry|wi-?fi|atm|secret|geheime)\\s+(?:codes?|kode|numbers?|nommer|word|woord)';
const ALWAYS = `(?:otp|one[\\s-]time[\\s-](?:pin|password|passcode|code)|pin\\s?(?:codes?|numbers?|no|nr|nommer)|passcodes?|cv[vc]2?|csc|${SECRET_CODE}|inombolo\\s+\\S*mfihlo)`;
const NAMES = `(?:${ALWAYS}|${PIN}|${PASSWORD}|${CODE})`;
const FEW_DIGITS = '\\d(?:[ -]?\\d){2,7}(?![ -]?\\d|[.,]\\d)'; // "4512", "482 913", "1 2 3 4"

const HOLDS = [
  `(?<![\\p{L}\\d])(?:${ALWAYS}|${PIN})(?!\\p{L})[^\\d\\n]{0,25}${FEW_DIGITS}`,
  `(?<![\\p{L}\\d])${CODE}(?:\\s+(?:is|are|was|for\\s+(?:\\p{L}+\\s){0,4}\\p{L}+)){0,3}\\s*[:=]?\\s*\\d{4,8}(?!\\d|[.,]\\d)`,
  `(?<![\\p{L}\\d])${PASSWORD}(?!\\p{L})(?:[^\\d\\n]{0,25}?(?:\\s(?:is|are|was)\\s|\\s?[:=])\\s*\\S|\\s+\\S*\\d)`,
  // "48291 is the code to approve it", "use 482913 to log in"
  `(?<![\\d.,])\\d{3,8}\\s+(?:is|as|=)\\s+(?:[\\p{L}'-]+\\s+){0,4}${NAMES}(?!\\p{L})`,
  '(?<!\\p{L})(?:enter|use|gebruik|type)\\s+(?:the\\s+)?(?:code\\s+)?\\d{4,8}\\s+(?:to|om\\s+te)\\s+(?:log|sign|verify|confirm|approve|complete|activate|reset|register)',
  // The number of a card with when it expires
  '(?<!\\d)\\d(?:[ -]?\\d){12,18}(?!\\d)[^\\d]{0,25}(?:0[1-9]|1[0-2])\\s?[/-]\\s?(?:20)?\\d{2}(?!\\d)',
].map(pattern => new RegExp(pattern, 'iu'));

/** Whether a PIN, a code, a password or the details of a card are in it. What only speaks of one, "I forgot my pin", holds none. */
export const hasSecret = text => HOLDS.some(pattern => pattern.test(text));

const SPEAKS_OF_ONE = new RegExp(`(?<![\\p{L}\\d])(?:${ALWAYS}|${PIN}|${PASSWORD}|${CODE}\\s+is)(?!\\p{L})`, 'iu');
const PHONE = /(?:^|\D)0\d{2}[ -]?\d{3}[ -]?\d{4}(?!\d)|\+27\s?\d/;
export const hasPhone = text => PHONE.test(text);

/** What the bank says is left on an account. */
export const BALANCE = 'avail(?:able)?|beskikba(?:ar|re)|bal(?:ance|ans)?|saldo';
const HAS_BALANCE = new RegExp(`(?<![\\p{L}\\d])(?:${BALANCE})(?![\\p{L}\\d])[^\\d;\\n]{0,25}\\d`, 'iu');
export const hasBalance = text => HAS_BALANCE.test(text);

const ACCOUNT_NUMBER = /\b(?:acc(?:ount|t)?|a\/c|card|rekening)\b\D{0,12}\d(?:[ .-]?\d){5}/i; // longer ones are taken out by longNumbers.js
export const hasAccountNumber = text => ACCOUNT_NUMBER.test(text);

/** PINs, codes, phone numbers, account numbers and balances: not for Gemini. */
export const looksPrivate = text => hasSecret(text) || SPEAKS_OF_ONE.test(text) || hasPhone(text) || hasBalance(text) || hasAccountNumber(text);

// "Paid from my FNB account, balance R 15 234.50", and not "deposit, balance 500 due on friday": that is about the price.
const BALANCE_PART = new RegExp(
  `[\\s,;.&–-]*(?<![\\p{L}\\d])(?:(?:and|with|my|the|new|current|now|en)\\s+){0,5}(?:(?:${BALANCE})(?![\\p{L}\\d])\\s*){1,2}(?:(?:is|now|of|left)\\s+)*[:=]?\\s*(?:r|zar)?\\s?\\d(?:[\\d\\s.,]*\\d)?(?![\\s.,]*\\d)(?!\\s*(?:is\\s+)?(?:due|owing|outstanding|to\\s+pay|to\\s+be\\s+paid|on\\s+\\p{L}|when|by|before|later|next))`, 'iu');
export const withoutBalance = text => text.replace(BALANCE_PART, '').trim();
