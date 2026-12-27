// Money that is still to come: an invoice that was sent, or what a client is going to pay. It stands on the list of
// bills as something that comes in once, so that the payment ticks it off. Until then it is no income.

import { isIncomeCategory, matchCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { openWith } from '../services/debts.js';
import { isOnce, listRecurring, toPay } from '../services/recurring.js';
import { addDays, findDate, formatDay, relativeDay, toYmd } from '../utils/dates.js';
import { formatMoney } from '../utils/money.js';
import { oneLine } from '../utils/text.js';
import { typed } from './amounts.js';
import { payBills } from './bills.js';
import { saveEntries } from './entries.js';
import { clean } from './messages.js';
import { RELATIVE, SUM } from './names.js';
import { willPay } from './people.js';
import { extractAmount, parseQuickAdd } from './quickAdd.js';

const TERMS = 30; // days to pay, when no day is said
const NUMBER_FIRST = /^(?:(?:no|nr|number)\.?\s*|#\s*)?(?:inv[\w/-]*)?\d[\w/-]*\s+(?=(?:to|aan|for)\s.*\d)/i; // "invoice 1043 to Acme 8500"
const VAT = /[\s,(]+(?:incl\w*\.?|excl\w*\.?|ex|with|plus)\s+(?:of\s+)?(?:vat|btw|tax)\b\)?/gi;
const IN_DAYS = /[\s,(]+(?:(?:due|payable|to\s+be\s+paid|terms?)\s+)?(?:(?:with)?in\s+|net\s+)?(\d{1,3})[\s-]+days?(?:\s+(?:terms|from\s+now))?\)?/i;
const DUE = /[\s,(]+(?:(?:and|it'?s|which\s+is|is)\s+)*(?:due|payable|to\s+be\s+paid|must\s+be\s+paid|expected)(?:\s+(?:on|by|before|around|for))?(?=[\s,)]|$)/i;

/** What an invoice, or somebody who is going to pay, says: how much, who, and by when. */
function readExpected(ctx, text) {
  let due = null;
  const words = ` ${text.trim().replace(NUMBER_FIRST, '')}`.replace(VAT, ' ').replace(IN_DAYS, (found, days) => { due = addDays(ctx.today, Number(days)); return ' '; });
  const { date, rest } = findDate(words, ctx.today, { future: true });
  const said = extractAmount((date ? rest : words).replace(DUE, ' '));
  if (!said) return { who: oneLine(clean(words).replace(/^(?:to|aan)\s+/i, ''), 40) };
  const left = clean(said.rest).replace(/\s+(?:on|by|before|due)$/i, '');
  const [, to] = left.match(/\b(?:to|aan|from)\s+(.+?)(?:\s+for\s+.+)?$/i) || left.match(/^(?:(?:for|an?|the|my)\s+)*(.+?)(?:\s+for\s+.+)?$/i) || [];
  const who = oneLine((to || '').replace(/^(?:(?:for|an?|the|my)\s+)+/i, '').replace(/\s+for$/i, ''), 40);
  return { who, said, date: due || date };
}

/** Put it on the list, as something that comes in once. */
async function expect(ctx, { who, said, date }, note) {
  const known = matchCategory(who, ctx.custom, { income: true });
  const category = isIncomeCategory(known) ? known : RELATIVE.test(who) ? 'other-income' : 'freelance';
  const name = who.replace(/^\p{Ll}/u, c => c.toUpperCase());
  const isSecond = (await listRecurring(ctx.user)).some(b => b.active && b.merchant.toLowerCase() === name.toLowerCase());
  return saveEntries(ctx, [{
    type: 'income', merchant: isSecond ? `${name} ${formatDay(date).replace(/ \d{4}$/, '')}` : name, amount: said.amount, currency: said.currency, category,
    recurring: { frequency: 'monthly', interval: 1, remaining: 1, date },
  }], { note });
}

/** "Invoiced Acme 15000, due 30 Nov": asked for, and not there yet. */
async function invoiced(ctx, text) {
  const read = readExpected(ctx, text);
  if (!read.said || !read.who) {
    const name = read.who ? read.who.replace(/^\p{Ll}/u, c => c.toUpperCase()) : 'Acme';
    return ctx.refuse(`🧾 ${read.said ? 'Who is that invoice for' : 'How much is that invoice'}? Send it for example like this: *invoiced ${name} ${read.said ? typed(ctx, read.said) : 15000} due 30 nov*. Then I expect the money, and it counts as income once it is paid.`);
  }
  // Without a day in front of them, "yesterday" is when it was sent.
  const isSoon = read.date > ctx.today;
  const paid = `*${read.who.toLowerCase()} paid me ${typed(ctx, read.said)}*`;
  return expect(ctx, { ...read, date: isSoon ? read.date : addDays(read.date || ctx.today, TERMS) },
    `🧾 _An invoice is no income yet. Once it is paid, send ${paid}.${isSoon ? '' : ` I took ${TERMS} days: is it due sooner, just send the day.`}_`);
}

/** "Invoice Acme 8500": sent, paid, or one that they have to pay? */
function whichInvoice(ctx, text) {
  const { who, said } = readExpected(ctx, text);
  if (!said || !who || /\b(?:from|van|paid|fees?)\b/i.test(text) || findMerchant(who, { isName: true })) return false;
  const [name, sum] = [who.toLowerCase(), typed(ctx, said)];
  return ctx.refuse(`🧾 Did you send that invoice of *${formatMoney(said.amount, said.currency || ctx.user.currency)}*, or did you get it from ${who}?`, [
    { id: `say:invoiced ${text}`, title: '📤 I sent it', also: 'sent|sent it|i did|(?:it )?(?:is )?(?:mine|from me)|not paid yet' },
    { id: `log:received ${sum} from ${name}`, title: '✅ Sent, and paid', also: '(?:it )?(?:is |was )?paid(?: already)?|they paid(?: (?:it|me))?' },
    { id: `log:${name} ${sum}`, title: '💸 I paid theirs', also: 'i paid(?: (?:it|them))?|i got it|(?:it )?(?:is |was )?(?:from )?(?:them|theirs)' },
  ]);
}

const IS_BUSINESS = /\b(?:pty|ltd|cc|inc|group|agency|studios?|holdings|trading|enterprises?|solutions?|services?|consult\w*|media|designs?|schools?|church|college|university|municipality|department|cafe|restaurant|hotel|lodge|clinic|firm|company|clients?|customers?|tenants?)\b/i;
/** "Karoo Coffee" is no friend: what they pay is for work. */
const isBusiness = (ctx, who) => IS_BUSINESS.test(who) || (/\s/.test(who) && !RELATIVE.test(who) && Boolean(matchCategory(who, ctx.custom)));

/** "Expecting 5000 from Karoo Coffee on 30 Nov". "Waiting for 300 from Sam" is about what Sam owes. */
async function expecting(ctx, text, { isWaiting = false } = {}) {
  const read = readExpected(ctx, text);
  if (/\b(?:refund|money\s+back|back)\b/i.test(text)) {
    const shop = findMerchant(text)?.name.toLowerCase();
    return read.said && shop ? ctx.refuse(`👍 I saved nothing yet. Once it is in, send *${shop} refund ${typed(ctx, read.said)}*, and it comes off what you spent.`) : false;
  }
  if (!read.said || !read.who || findMerchant(read.who, { isName: true })) return false;
  // What is on the list already, or a friend who still has to pay.
  if ((await openWith(ctx.user, read.who))?.amount > 0 || (isWaiting && !isBusiness(ctx, read.who))) return willPay(ctx, read.who, typed(ctx, read.said));
  const date = read.date >= ctx.today ? read.date : addDays(ctx.today, TERMS);
  return expect(ctx, { ...read, date }, `_Once it is in, send *${read.who.toLowerCase()} paid me ${typed(ctx, read.said)}*.${read.date ? '' : ` I took ${TERMS} days: does it come sooner, just send the day.`}_`);
}

/** "I worked 3 days at 350 a day", which reads as "3 x 350": is that paid already? */
function worked(ctx, text) {
  const [entry, ...more] = parseQuickAdd(text, ctx) || [];
  if (!entry || more.length || entry.unsure || entry.amount <= 0) return false;
  const [who, sum] = [(entry.merchant || 'work').toLowerCase().replace(/^(?:overtime|shifts?|days?)$/, 'work'), typed(ctx, entry)];
  const day = entry.date < ctx.today ? ` ${entry.date}` : '';
  return ctx.refuse(`💰 *${formatMoney(entry.amount, entry.currency || ctx.user.currency)}*${entry.note ? ` (${entry.note})` : ''}: did you get it already, or is it still to come?`, [
    { id: `log:received ${sum} from ${who}${day}`, title: '✅ I got it', also: '(?:(?:they|he|she) )?(?:already )?paid(?: (?:me|already))*|i (?:have |already )*(?:got|received) it(?: already)?', isYes: true },
    { id: `say:expecting ${sum} from ${who}`, title: '⏳ Still to come', also: 'still.*|not (?:yet|paid)(?: .*)?|(?:they|he|she) (?:still )?(?:must|have to|has to|will) pay.*|(?:it is )?to come', isNo: true },
  ], { typed: [{ id: `say:expecting ${sum} from ${who} on %s`, fill: '(?:(?:not yet|still to come|it comes|i get it|they pay|i get paid)[\\s,]+)?(?:on\\s+)?((?:(?:next|this)\\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)|month\\s?end))' }] });
}

/** "Karoo Coffee will pay me 5000 on 30 Nov". What a friend will pay is what they owe. */
const willPayMe = (ctx, who, words) => (isBusiness(ctx, who) ? expecting(ctx, `${words} from ${who}`) : false);

const expected = async user => (await listRecurring(user)).filter(b => b.active && b.type === 'income' && isOnce(b));
const clientOf = bill => bill.merchant.replace(/ \d{1,2} [A-Z][a-z]{2}$/, ''); // "Acme 30 Nov" is the second one of Acme

/** "Karoo Coffee paid 10000", "Karoo Coffee paid the invoice", when I expect that. */
async function hasPaid(ctx, who, sum, words = '') {
  const key = merchantKey(who.replace(/^(?:the|my|our)\s+/i, ''));
  const open = (await expected(ctx.user)).filter(b => merchantKey(clientOf(b)) === key);
  if (!open.length) return false;
  if (sum) {
    const [entry, ...more] = parseQuickAdd(`received ${sum} from ${clientOf(open[0])}${words}`, ctx) || [];
    if (!entry || more.length) return false;
    const apart = b => Math.abs(toPay(b) - entry.amount);
    const [bill] = open.filter(b => b.currency === (entry.currency || ctx.user.currency)).sort((a, b) => apart(a) - apart(b));
    return saveEntries(ctx, [{ ...entry, category: bill?.category || entry.category, ...(bill && { bill }) }]);
  }
  const { date, rest } = findDate(words, ctx.today);
  if (clean(rest)) return false;
  if (open.length === 1) return payBills(ctx, open, date ? { date } : {});
  return ctx.refuse(`🧾 Which one did ${clientOf(open[0])} pay?`, open.slice(0, 3).map(b => ({ id: `bill:paid:${b.id}`, title: formatMoney(toPay(b), b.currency) })));
}

/** "Expecting 500": from whom? */
const expectingFromWhom = (ctx, sum, when) => ctx.refuse(`💰 Who do you expect the *${sum.trim()}* from? Send it for example like this: *expecting ${sum.trim()} from Acme${when || ' on friday'}*.`);

async function showExpected(ctx) {
  const open = await expected(ctx.user);
  if (!open.length) return ctx.reply('🧾 I expect no money. Did you send an invoice? Tell me like this: *invoiced Acme 15000 due 30 nov*. Once it is paid, it counts as income.');
  const line = b => `• *${b.merchant}*: ${formatMoney(toPay(b), b.currency)}, ${toYmd(b.nextDue) < ctx.today ? 'was expected' : 'expected'} ${relativeDay(b.nextDue, ctx.today, { inline: true })}`;
  return ctx.reply(`🧾 *Still to come in*\n${open.map(line).join('\n')}\n\n_Is one paid? Send for example *${open[0].merchant.toLowerCase()} paid*._`);
}

const SENT = '(?:i\\s+|we\\s+)?(?:(?:have|just)\\s+)*';
const EXPECT = "(?:(?:i|we)(?:\\s*['’]?m|\\s*['’]?re|\\s+am|\\s+are)?\\s+)?(?:(?:still|also)\\s+)*(expecting|expect|awaiting|waiting\\s+(?:for|on)|(?:getting|receiving|(?:(?:i|we)['’]ll|will|should|(?:going|supposed|due)\\s+to|gonna)\\s+(?:get|receive|be\\s+(?:getting|receiving)))(?:\\s+(?:back|paid|(?:my|the|a|an?\\s+other)\\s+money))?)\\s+(?:(?:an?|the|my)\\s+)?(?:(?:payment|deposit|transfer|eft)\\s+(?:of\\s+)?)?";
const WILL = "(?:will|must|should|is\\s+going\\s+to|are\\s+going\\s+to|has\\s+to|is\\s+supposed\\s+to|to)";
export const INCOME_COMMANDS = [
  [new RegExp(`^${SENT}invoiced\\s+(.+)$`, 'i'), (ctx, m) => invoiced(ctx, m[1])],
  [new RegExp(`^${SENT}(?:sent|send|emailed|gave|issued|raised|made|wrote)\\s+([^\\d]{1,40}?\\s+)?(?:an?\\s+|the\\s+|my\\s+)?(?:invoice|faktuur)\\b(.*)$`, 'i'), (ctx, m) => invoiced(ctx, `${m[1] || ''}${m[2]}`)],
  [/^(?:(?:new|sent)\s+)?(?:invoice|faktuur)\s+(?=.*\d)(?=.*\b(?:to|aan)\s)(.+)$/i, (ctx, m) => invoiced(ctx, m[1])],
  [/^(?:(?:show|list|my|our|the|all|open|unpaid|outstanding|pending|what|which|are|do|i|have|expected)\s+)*(?:invoices|expected\s+(?:income|payments|money))(?:\s+(?:are|do|i|have|still|open|unpaid|outstanding))*\??$/i, showExpected],
  [/^(?:invoice|faktuur)\s+(\p{L}.*\d.*)$/iu, (ctx, m) => whichInvoice(ctx, m[1])],
  [/^(?:(?:i|we)\s+)?(?:(?:have|also|just)\s+)*worked\s+(?:(?:extra|overtime)\s+)?((?:on|for|at|this|last|\d|r\s?\d|half\s|a\s)[^,;]*)$/i, (ctx, m) => (/\d/.test(m[1]) ? worked(ctx, m[1]) : false)],
  [new RegExp(`^${EXPECT}((?:refund\\s+(?:of\\s+)?)?${SUM}\\s+(?:\\p{L}+\\s+){0,2}from\\s+.+|(?:refund\\s+)?from\\s+\\D.*\\d.*)$`, 'iu'), (ctx, m) => expecting(ctx, m[2], { isWaiting: /wait/i.test(m[1]) })],
  [new RegExp(`^${EXPECT}${SUM}((?:\\s+(?:on|by|in|next|this|tomorrow|before)\\b.*)?)$`, 'i'), (ctx, m) => expectingFromWhom(ctx, m[2], m[3])],
  [new RegExp(`^${EXPECT}([^\\d]{2,40}?)\\s+${WILL}\\s+(?:pay|send|transfer|eft)\\s+(?:(?:me|us)\\s+)?(\\S*\\d.*)$`, 'i'), (ctx, m) => expecting(ctx, `${m[3]} from ${m[2]}`, { isWaiting: /wait/i.test(m[1]) })],
  [new RegExp(`^([^\\d,]{2,40}?)\\s+${WILL}\\s+(?:pay|send|transfer|eft)\\s+(?:me|us)\\s+(\\S*\\d.*)$`, 'i'), (ctx, m) => willPayMe(ctx, m[1], m[2])],
  [new RegExp(`^([^\\d,]{2,40}?)\\s+(?:(?:has|have|just|finally|already|now)\\s+)*(?:paid|settled|deposited)(?:\\s+(?:me|us))?(?:\\s+(?:the|their|his|her|my|our|that)\\s+(?:invoice|bill|account))?(?:\\s+${SUM})?(\\s+\\D.*|\\s+on\\s.*)?$`, 'i'), (ctx, m) => hasPaid(ctx, m[1], m[2], m[3])],
  [new RegExp(`^${SENT}(?:received|got)\\s+${SUM}\\s+from\\s+([^\\d,]{2,40}?)(\\s+(?:for|on|by|via|in|today|yesterday|last|this)\\b.*)?$`, 'i'), (ctx, m) => hasPaid(ctx, m[2], m[1], m[3])],
];
