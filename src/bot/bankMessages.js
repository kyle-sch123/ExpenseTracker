// A message from the bank, pasted into the chat: "FNB:-) R120.00 reserved for purchase @ Checkers from cheq a/c..12
// using card..34. Avail R5000.45. 12Nov 10:45". It is read here, by the words that banks use, and not by Gemini:
// a balance and an account number are nobody else's business.
//
// The layouts of FNB, Absa and Capitec come from messages that people posted. Others are read by the same words.

import { readDate } from '../utils/bankCsv.js';
import { parseNumber } from '../utils/money.js';
import { nameBankLine } from '../services/importer.js';
import { askWhatFor, saveEntries } from './entries.js';
import { askAboutPerson } from './people.js';
import { takeAccount } from './quickAdd.js';

const BANKS = '(?:fnb|rmb|absa|capitec|nedbank|(?:std|standard)\\.?\\s*bank|sbsa|tyme\\s?bank|discovery\\s+bank|bank\\s*zero|investec|african\\s+bank|bidvest|sasfin)';
const IS_BANK = new RegExp(`^\\s*(?:your\\s+)?(${BANKS})(?![\\p{L}\\d])`, 'iu');
const IS_BANK_SAYS = new RegExp(`^\\s*${BANKS}(?:\\s+bank)?\\s*(?::-?\\)|[:;-])`, 'iu');
const ACCOUNT = '(?:a\\/c|acc(?:ount|t)?|card|rek(?:ening)?|kaart)';
const MASKED = new RegExp(`(?<![\\p{L}\\d])${ACCOUNT}(?:\\s+(?:no|number|nr))?\\.?(?:\\s+(?:ending|eindig)(?:\\s+(?:in|with|on|op))?)?[\\s.:*x#-]{0,14}\\d{3,}`, 'iu');
const HIDDEN_NUMBER = new RegExp(`(?:\\.\\.|\\*|(?<![\\p{L}\\d])x+)\\d{3,}|(?<!\\p{L})(?:your|jou)\\s+(?:[\\p{L}]+\\s+){0,3}${ACCOUNT}\\s+(?:\\p{L}+\\s+){0,3}\\d{4}`, 'iu');
const BALANCE = '(?:avail(?:able)?|beskikba(?:ar|re)|bal(?:ance|ans)?|saldo|limit)';
const IS_BALANCE = new RegExp(`(?<![\\p{L}\\d])${BALANCE}(?![\\p{L}\\d])[^\\d;]{0,25}$`, 'iu');
const HAS_BALANCE = new RegExp(`(?<![\\p{L}\\d])${BALANCE}(?![\\p{L}\\d])[^\\d;]{0,25}\\d`, 'iu');
const IS_FEE = /(?<!\p{L})(?:fees?|cost|charges?|koste)(?!\p{L})[^\d;]{0,12}$/iu;
const SUM = /(?<![\p{L}\d.,])([-+])?\s?(r|zar|n\$)\s?([-+])?((?:\d{1,3}(?:[ ,]\s?\d{3})+|\d+)(?:[.,]\d{1,2})?)(?![\d\p{L}])/giu;

const word = words => new RegExp(`(?<![\\p{L}\\d])(?:${words})(?![\\p{L}\\d])`, 'iu');
// No payment: a code, a request, or something still to come.
const HAS_CODE = word('otp|one[- ]time|pin|password|cvv');
const NOT_PAID = word('approve|verify|click|mandate|will\\s+be|upcoming|scheduled\\s+for|sal\\s+(?:word|afgaan)');
const DECLINED = word('declined|unsuccessful|not\\s+(?:successful|approved|authori[sz]ed)|failed|insufficient\\s+funds|rejected|unpaid|afgekeur|onsuksesvol');
const BACK = word('revers(?:ed|al)|refund(?:ed)?|terugbetaal|omgekeer');
const IN = [
  new RegExp(`(?:paid|transferred|t\\/?fer(?:red)?|sent|betaal)\\s+(?:in)?(?:to|na|aan)\\s+(?:your\\s+|jou\\s+)?(?:[\\p{L}-]+\\s+){0,3}${ACCOUNT}`, 'iu'),
  word('credited|received|dep|deposit(?:ed)?|deposito|inbetaling|money\\s+in|paid\\s+in(?:to)?|ontvang|gekrediteer|credit(?!\\s+(?:card|a\\/c|acc|limit|insurance))'),
];
const OUT = word("purchase[ds]?|pur|pos|reserved|paid|pay(?:ment|shap)|debit(?:ed)?|withdr(?:awal|awn|ew)|prepaid|bought|spent|swiped|tapped|money\\s+out|sent|aankoop|gekoop|betaal|betaling|onttrekking|debiet\\p{L}*|fee");
const CASH = word('withdr(?:awal|awn|ew)|onttrekking|atm|cash\\s?send');
const MOVE = new RegExp(`(?<![\\p{L}\\d])from\\s+(?:your\\s+)?(\\p{L}+(?:\\s\\p{L}+)?)\\s+${ACCOUNT}.*?\\sto\\s+(?:your\\s+)?(\\p{L}+(?:\\s\\p{L}+)?)\\s+${ACCOUNT}`, 'iu');
const METHODS = [['Debit order', word('debit\\s+orders?|d\\/o|debicheck|debiet\\s?orders?')], ['PayShap', word('payshap')], ['Card', word('card|purchase[ds]?|pur|pos|swiped|tapped|kaart|aankoop')], ['EFT', word('eft|paid|payment|transfer(?:red)?|prepaid|betaal|betaling')]];

const MONTHS = '(?:jan|feb|mar|apr|may|mei|jun|jul|aug|sep|oct|okt|nov|dec|des)[a-z]*';
const DAY = new RegExp(`(?<![\\p{L}\\d./-])(?:20\\d{2}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}/\\d{1,2}/(?:20)?\\d{2}|\\d{1,2}[\\s-]?${MONTHS}(?:[\\s-]?20\\d{2})?)(?![\\p{L}\\d])`, 'iu');
const AFRIKAANS = [[/mei/i, 'may'], [/okt/i, 'oct'], [/des/i, 'dec']];

// Where a name ends: "@ Checkers Hyper from cheq a/c", "at Netflix.com on card ending 1234".
const OWN = `(?:your|jou|my|the\\s+amount|purchase|cheq\\w*|sav\\w*|current|credit\\s+card|${ACCOUNT})`;
const END = `(?=\\s+(?:from|using|via|ref|avail\\w*|beskikbaar|bought|purchased|to\\s+${OWN}|with\\s+(?:your\\s+)?card|(?:on|op)\\s+(?:your\\s+|the\\s+)?(?:card|\\d)|at\\s+\\d|\\d{1,2}:\\d{2}|\\d{1,2}[\\s/-]?(?:\\d{1,2}/|${MONTHS})|20\\d{2}-)(?![\\p{L}])|[.;,](?:\\s|$)|\\s*[(\\[]|\\s*$)`;
const named = pattern => new RegExp(pattern, 'iu');
const SHOP = named(`@\\s*(.{2,60}?)${END}`);
const REFERENCE = named(`(?<![\\p{L}\\d])ref(?:erence)?(?![\\p{L}])[.:\\s]*(.{2,60}?)${END}`);
const AT = named(`\\sat\\s+(?!\\d)(.{2,60}?)${END}`);
const FOR = named(`\\s(?:for|vir)\\s+(?!\\d|${OWN}(?![\\p{L}]))(.{2,60}?)${END}`);
const TO = named(`\\s(?:to|aan)\\s+(?!${OWN}(?![\\p{L}]))(.{2,60}?)${END}`);
const FROM = named(`\\s(?:from|by|van)\\s+(?!${OWN}(?![\\p{L}]))(.{2,60}?)${END}`);
const BEHIND_DAY = /\/\d{2,4}\s+([^,;]{3,60}?)\s*,/u; // Absa: "Pur, 12/11/26 CHECKERS SANDTON, R300.00"
// "Purchase R45.00 SPAR CAPE TOWN 12/11/2026", "R200 prepaid electricity bought", and "Airtime R50.00 purchased"
const NO_NAME = '(?:reserved|paid|from|was|has|is|on|at|for|to|debit\\p{L}*|credit\\p{L}*|purchase[ds]?|pur|bought|withdr\\p{L}*|payment|deposit\\p{L}*|received|sent|using|a|an|the|you|your|card|reversed|refund\\p{L}*)';
const BEHIND_SUM = named(`^[\\d ,.]*\\s+(?!${NO_NAME}(?!\\p{L}))(\\p{L}.{2,60}?)${END}`);
const BEFORE_SUM = named(`[:;)-]\\s*(?!${NO_NAME}(?!\\p{L}))(\\p{L}[\\p{L} ]{2,30}?)(?:\\s+of)?\\s*$`);
// How it was sent, and no name.
const CHANNEL = /^(?:eft|smart\s?app|online(?:\s+bank\p{L}*)?|internet(?:\s+bank\p{L}*)?|cell\s?phone(?:\s+bank\p{L}*)?|(?:mobile|fnb|capitec|absa)?\s*app|branch|atm|scheduled|payshap|rtc|card|pos|(?:own\s+)?(?:savings|cheque|current)\s+account|.*(?:bank|mobile|own)\s+transfer)$/iu;

/** The shop, the person or the reference in it, without codes: "PM8+CELOB1 02CD" is no name. Null when there is none. */
function nameOf(text, { before, behind }, isIn) {
  const places = isIn ? [[REFERENCE], [FROM], [SHOP], [BEHIND_DAY]] : [[SHOP], [AT], [FOR], [TO], [BEHIND_DAY], [BEHIND_SUM, behind], [BEFORE_SUM, before], [REFERENCE]];
  for (const [pattern, where = text] of places) {
    const said = where.match(pattern)?.[1];
    const name = said && (pattern === REFERENCE ? said.split(/\s+/).filter(w => !/\d/.test(w)).join(' ') : said).replace(/[\s.,:;-]+$/, '');
    if (name && name.replace(/[^\p{L}]/gu, '').length > 2 && !CHANNEL.test(name)) return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return null;
}

/**
 * One message from a bank.
 * @returns {null | { isDeclined: true } | { amount: number, currency: string, isIn: boolean, isBack: boolean, isCash: boolean, moveTo: string|null,
 *   method: string|null, date: string, name: string|null, bank: string|null }} null when it is none, or when it does not say clearly what was paid
 */
export function readBankMessage(text, today) {
  if (text.length > 600 || HAS_CODE.test(text) || NOT_PAID.test(text)) return null;
  const sums = [...text.matchAll(SUM)].map(m => ({
    value: parseNumber(m[4].replace(/\s/g, '')), currency: /\$/.test(m[2]) ? 'NAD' : 'ZAR', sign: m[1] || m[3], before: text.slice(0, m.index), behind: text.slice(m.index + m[0].length),
  }));
  const balances = sums.filter(s => IS_BALANCE.test(s.before));
  const isFromBank = IS_BANK_SAYS.test(text) || (IS_BANK.test(text) && (balances.length || MASKED.test(text))) || (balances.length && MASKED.test(text));
  const [paid, ...more] = sums.filter(s => !balances.includes(s) && !IS_FEE.test(s.before));
  if (!isFromBank || !paid?.value || more.length) return null;
  if (DECLINED.test(text)) return { isDeclined: true };
  const move = text.match(MOVE);
  const isBack = BACK.test(text);
  const isIn = !isBack && !move && paid.sign !== '-' && IN.some(words => words.test(text));
  if (!isIn && !isBack && !move && paid.sign !== '-' && !OUT.test(text)) return null;
  const day = AFRIKAANS.reduce((said, [month, english]) => said.replace(month, english), text.match(DAY)?.[0] || '');
  const date = day && readDate(day, { until: today });
  return {
    amount: paid.value, currency: paid.currency, isIn, isBack, isCash: !isIn && !isBack && !move && CASH.test(text), moveTo: move ? move[2].toLowerCase() : null,
    method: isIn ? null : METHODS.find(([, words]) => words.test(text))?.[0] || null,
    date: date && date <= today ? date : today, name: nameOf(text, paid, isIn), bank: text.match(IS_BANK)?.[1] || null,
  };
}

/** Whether only a bank writes like this, also when it does not say what was paid. "My card 1234" is written by somebody else. */
const isFromBank = text => text.length >= 40 && HAS_BALANCE.test(text) && (IS_BANK_SAYS.test(text) || HIDDEN_NUMBER.test(text));

/** One message, or a few that were pasted together. Null when it is something else, and those that we cannot read are null too. */
function readAll(text, today) {
  const lines = text.split('\n').filter(line => /[\p{L}\d]/u.test(line));
  const each = lines.map(line => readBankMessage(line, today));
  if (each.some(Boolean) && lines.every((line, i) => each[i] || isFromBank(line))) return each;
  const whole = lines.join(' ');
  const read = readBankMessage(whole, today);
  return read || (isFromBank(whole) && !HAS_CODE.test(whole)) ? [read] : null;
}

/**
 * Save what a bank says that was paid or received.
 * @returns {Promise<boolean|string>} false when it is no message from a bank; a string is what to read in its place
 */
export async function tryBankMessage(ctx, text) {
  const read = readAll(text, ctx.today);
  if (!read) return false;
  ctx.said = 'the message from your bank'; // its numbers are not kept
  const paid = read.filter(r => r && !r.isDeclined);
  if (!paid.length) {
    await ctx.refuse(read.some(Boolean) ? '👍 That payment did not go through, so I saved nothing.'
      : "🏦 That looks like a message from your bank, but I can't tell what was paid. Send it in your own words, like *checkers 120*.");
    return true;
  }
  const [first] = paid;
  if (read.length === 1 && (first.isCash || first.moveTo)) return `${first.isCash ? 'withdrew' : 'moved'} R${first.amount}${first.moveTo ? ` to ${first.moveTo}` : ''} on ${first.date}`;
  const entries = paid.filter(r => !r.isCash && !r.moveTo).map(({ amount, currency, isIn, isBack, method, date, name, bank }) => {
    const { merchant, category } = name ? nameBankLine(name, isIn ? amount : -amount, ctx.custom) : { merchant: null, category: null };
    const { accountId } = takeAccount(` 1 from ${bank}`, ctx.accounts);
    return { ...(accountId && { accountId }), type: isIn ? 'income' : 'expense', amount: isBack ? -amount : amount, currency, merchant, category, paymentMethod: method, date, tags: [], note: null, isBusiness: false };
  });
  const [left, unread] = [paid.length - entries.length, read.filter(r => !r).length];
  if (!entries.length) { await ctx.refuse('🏧 Those only moved money, so I saved nothing. Send for example *withdrew 300* or *moved 500 to savings* to keep track of it.'); return true; }
  if (read.length === 1) {
    if (!first.name) { await askWhatFor(ctx, entries[0]); return true; }
    // "Ref.Sam", when Sam owes them: it may be what was open.
    if (!first.isBack && await askAboutPerson(ctx, `${first.isIn ? 'got ' : ''}R${first.amount} ${first.isIn ? 'from' : 'to'} ${first.name} on ${first.date}`, entries[0])) return true;
  }
  await saveEntries(ctx, entries.map(e => ({ ...e, merchant: e.merchant || (e.type === 'income' ? 'Payment received' : e.paymentMethod || 'Payment') })), {
    mayBeThere: true, // logged by hand already, or the same message once more
    note: [left && `_I left out ${left === 1 ? 'one' : left} that only moved money, like cash from an ATM._`, unread && `_I couldn't read ${unread} of them._`].filter(Boolean).join('\n') || null,
  });
  return true;
}
