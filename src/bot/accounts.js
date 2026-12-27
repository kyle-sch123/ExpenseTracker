// Chat about accounts: what they hold, and money that only moves between them.
// Moving money is not spending it, also for people who keep no accounts here.

import { addDays, extractDate, formatDay, toYmd } from '../utils/dates.js';
import { accountKey, findMerchant, normalizeMerchant, shopOfAccount } from '../config/merchants.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { cut } from '../utils/text.js';
import {
  accountKind, addTransfer, cardOfBill, createAccount, deleteAccount, deleteTransfer, findAccount, kindNamed, listAccounts, onlyOneOfKind, ownAccounts, payOff, setBalance,
  together, withCards,
} from '../services/accounts.js';
import { openWith } from '../services/debts.js';
import { hasPaidBy } from '../services/expenses.js';
import { isBillFor, listRecurring, toPay } from '../services/recurring.js';
import { inOwnMoney, typed } from './amounts.js';
import { readPlace } from './places.js';
import { accountNote, saveEntries } from './entries.js';
import { accountLine, billNote, cardLines, clean, money } from './messages.js';
import { accountAt, storeOf } from './owed.js';
import { extractAmount } from './quickAdd.js';
import { replyRemoved } from './undo.js';

const LEAD = new Set(['my', 'the', 'our', 'a', 'an', 'in', 'into', 'on', 'onto', 'off', 'of', 'to', 'towards', 'from', 'for', 'at', 'is', 'was', 'now', 'still', '=', ':']);
const TAIL = new Set([...LEAD, 'account', 'acc', 'balance', 'left', 'today']);

/** "my savings account" → "savings", "the bank" → "bank", "is" → "" */
function tidy(text) {
  const words = clean(text).split(/\s+/).filter(Boolean);
  while (words.length && LEAD.has(words[0].toLowerCase())) words.shift();
  while (words.length && TAIL.has(words.at(-1).toLowerCase())) words.pop();
  return words.join(' ');
}

const named = text => text.replace(/\b(?:fnb|tfsa|rmb)\b/gi, w => w.toUpperCase()).replace(/^./, c => c.toUpperCase());
// "Paid the car loan" mentions a loan, but it is not what one is called.
const NOT_A_NAME = /^(?:paid|pay|spent|bought|got|gave|sent|took|outstanding|remaining)\b|\d|^(?:\S+\s+){3}\S/i;

/** Whether two short words differ by one letter that is wrong, missing, extra or swapped with the one next to it. */
function isTypoOf(said, word) {
  if (said === word || word.length < 5 || Math.abs(said.length - word.length) > 1) return false;
  let i = 0;
  while (i < said.length && said[i] === word[i]) i++;
  const same = (a, b) => said.slice(a) === word.slice(b);
  return same(i + 1, i + 1) || same(i + 1, i) || same(i, i + 1) || (said[i] === word[i + 1] && said[i + 1] === word[i] && same(i + 2, i + 2));
}

/** "Savngs": the account or the kind of account that was meant by a word nobody knows. */
function misspelt(accounts, name) {
  const key = normalizeMerchant(name);
  const found = accounts.find(a => isTypoOf(key, normalizeMerchant(a.name)));
  if (found || !isTypoOf(key, 'savings')) return found || null;
  return findAccount(accounts, 'savings') || { kind: 'savings', name: 'Savings' };
}

/**
 * "Balance 12000", without a name: the account they pay from, otherwise the bank. Never the only
 * one they happen to keep, because for a credit card, a loan or savings it would say something else.
 */
function unnamed(accounts) {
  const banks = accounts.filter(a => a.kind === 'bank');
  return accounts.find(a => a.isMain) || (banks.length === 1 ? banks[0] : { kind: 'bank', name: 'Bank account' });
}

/**
 * The account someone means. One they do not keep here comes without an `id`.
 * @returns {Object|null} null when it is no account at all, such as "Sam" or "gifts"
 */
function meant(accounts, text) {
  const name = tidy(text);
  if (!name) return unnamed(accounts);
  // "In the bank" with several bank accounts is the main one.
  const found = /^(?:bank|main)$/i.test(name) ? accounts.find(a => a.kind === 'bank') : findAccount(accounts, name);
  if (found) return found;
  const kind = NOT_A_NAME.test(name) ? null : kindNamed(name); // one they do not keep yet
  return kind ? { kind, name: /^bank$/i.test(name) ? 'Bank account' : named(name) } : misspelt(accounts, name);
}

/** What is open on a store account is kept like a loan. Null for another name. */
const onStoreAccount = name => (storeOf(name) ? { kind: 'loan', name: named(accountAt(name)) } : null);

const isOwed = account => Boolean(accountKind(account.kind).owed);
const line = (ctx, account) => accountLine(account, ctx.user.currency);

/** Zero counts too: "balance cash 0". */
function readAmount(text) {
  const nothing = /(?:^|\s)r?\s?0(?:[.,]0+)?(?=\s|$)/i;
  return extractAmount(text) || (nothing.test(text) ? { amount: 0, sign: '', rest: text.replace(nothing, ' ') } : null);
}

const sum = ({ amount, currency }) => ({ amount, currency });

// ── Balances ─────────────────────────────────────────────────────────────────

/** All accounts, or the one with that name. False when there is nothing to show. */
export async function showAccounts(ctx, name = '') {
  const accounts = await listAccounts(ctx.user);
  const one = tidy(name) && meant(accounts, name);
  if (tidy(name) ? !one : !accounts.length) return false;
  if (one && !one.id) {
    return ctx.invite(one.kind === 'cash'
      ? '💵 I have not been counting your cash yet. Send *balance cash 350* with what is in your wallet now, and from there I keep count: cash you pay with comes off, and *withdrew 200* adds to it.'
      : `I don't know what is there yet. Send *balance ${one.name.toLowerCase()} 5000* with the right amount, and I keep track of it.`, 'balance', { name: one.name.toLowerCase() });
  }
  const shown = await withCards(one ? [one] : accounts, ctx.today);
  const about = a => {
    const paid = payOff(a, ctx.today);
    return [
      line(ctx, a),
      ...cardLines(a, ctx),
      paid && (paid.never ? `${money(ctx, a.monthly, 0)} a month does not cover the interest.` : `Paid off by ${formatDay(paid.on).split(' ').slice(1).join(' ')} at ${money(ctx, a.monthly, 0)} a month`),
    ].filter(Boolean).join('\n   ');
  };
  return ctx.reply([
    !one && '🏦 *Your accounts*',
    shown.map(about).join('\n'),
    shown.length > 1 && `Together: *${money(ctx, together(shown))}*`,
    `_Not right? Send *balance ${shown[0].isMain && shown[0].kind === 'bank' ? '' : `${shown[0].name.toLowerCase()} `}5000* with what it really is._`,
  ].filter(Boolean).join('\n\n'), [{ id: 'cmd:left', title: '💵 Left to spend' }]);
}

/** How a new account keeps up with what is logged. */
function keepsUp({ kind, name, isMain }) {
  if (kind === 'cash') return 'What you pay in *cash* comes off it, and *withdrew 300* adds to it.';
  if (kind === 'card') return 'What you pay by *credit card* adds to it, and *paid 2000 on my credit card* pays it off.\nWhen must it be paid? Send *credit card due on the 10th*, and I remind you in time.';
  if (shopOfAccount(name)) return `What you buy there *on account* adds to it, and *paid 500 on ${name.toLowerCase()}* makes it less.`;
  if (isMain) return 'From now on what you log moves it. Send *balance* to see it, and *balance 5000* with the right amount when it is off.';
  return `Send *${accountKind(kind).owed ? 'paid 500 on' : 'moved 500 to'} ${name.toLowerCase()}* when you ${accountKind(kind).owed ? 'pay some of it off' : 'add to it'}, or *balance ${name.toLowerCase()} 5000* when it changed.`;
}

export async function startAccount(ctx, input, balance, { quiet = false, note = null } = {}) {
  const account = await createAccount(ctx.user, { ...input, balance });
  await ctx.done('balance', { id: account.id });
  if (quiet) return account;
  return ctx.reply(`${line(ctx, { ...account, current: account.balance })}${note ? `\n${note}` : ''}\n\n${keepsUp(account)}`, [{ id: `acct:del:${account.id}`, title: '↩️ Undo' }, { id: 'cmd:balance', title: '🏦 All accounts' }]);
}

/**
 * Someone says what an account holds: "balance 12000", "20000 in savings".
 * For a credit card or a loan that is what they owe.
 */
async function hold(ctx, name, text, { owes = false, asksWhich = false } = {}) {
  const said = readAmount(text);
  const account = said && (meant(await listAccounts(ctx.user), `${name} ${said.rest}`) || onStoreAccount(clean(`${name} ${said.rest}`)));
  if (!account || (owes && !isOwed(account))) return false;
  const { amount, note } = await inOwnMoney(ctx, said);
  if (asksWhich && account.kind === 'cash' && !tidy(`${name} ${said.rest}`)) return askCashOrBank(ctx, account, `${said.sign === '-' ? '-' : ''}${amount}`);
  const value = (isOwed(account) ? said.sign !== '+' : said.sign === '-') ? -amount : amount;
  if (!account.id) return startAccount(ctx, account, value, { note });

  const { account: now, before, difference } = await setBalance(ctx.user, account.id, value);
  const { id, balance, balanceAt, balanceDay } = before;
  await ctx.done('balance', { id, before: { id, balance, balanceAt, balanceDay } });
  const holds = `${line(ctx, now)}${note ? `\n${note}` : ''}`;
  if (!difference) return ctx.reply(`${holds}\n\n👍 That is exactly what I had.`);
  const off = money(ctx, Math.abs(difference));
  if (difference > 0) {
    return isOwed(account)
      ? ctx.reply(`${holds}\n\nThat is *${off} less* to pay back than I had.`)
      : ctx.reply(`${holds}\n\nThat is *${off} more* than I had, so money came in that was not logged.`, [{ id: `count:in:${difference}:Money in`, title: '💰 Count as received' }]);
  }
  return ctx.reply(`${holds}\n\nThat is *${off} ${isOwed(account) ? 'more to pay back' : 'less'}* than I had, so something was not logged.`, [
    { id: `count:out:${-difference}:Forgotten expenses`, title: '💸 Count as spent' },
  ]);
}

// "I owe Edgars another 300", "300 more"
const MORE = /\b(?:another|extra|more|again|on\s+top)\b/i;
/** "I owe Truworths 2400": an account of theirs, so that what they buy there on account adds to it. False for a person. */
async function owesShop(ctx, who, sum, more = '') {
  const shop = accountAt(who.replace(MORE, ' ').replace(/\s+(?:an?|about|around|only|just|still|now)(?=\s|$)/gi, ''));
  const said = shop && readAmount(sum);
  if (!said || said.rest || /\d/.test(more)) return false;
  const known = findAccount(await listAccounts(ctx.user), shop);
  const isMore = MORE.test(`${who} ${more}`);
  if (!known || known.current >= 0 || !(isMore || /^(?:for|from)\s/i.test(more))) return hold(ctx, shop, sum, { owes: true });
  const { amount } = await inOwnMoney(ctx, said);
  const total = round2(amount - known.current);
  if (isMore) return hold(ctx, shop, String(total), { owes: true });
  return ctx.refuse(`Is *${money(ctx, amount)}* all that you owe there now, or does it come on top of the ${money(ctx, -known.current)} on your ${known.name}?`, [
    { id: `cmd:balance ${known.name.toLowerCase()} ${total}`, title: '➕ It comes on top', also: '(?:(?:it|that|this) (?:is|comes) )?(?:on top|extra|more|another one|added)(?: of (?:it|that))?' },
    { id: `cmd:balance ${known.name.toLowerCase()} ${amount}`, title: '📄 That is all of it', also: '(?:(?:it|that|this) is )?(?:all|everything|the total|all of it|in total)' },
  ]);
}

/** "How much do I still owe Truworths?" False when that is no account of theirs. */
async function owedThere(ctx, name) {
  const account = findAccount(ctx.accounts.filter(isOwed), accountAt(name) || tidy(name));
  if (account) return showAccounts(ctx, account.name);
  const shop = accountAt(name);
  return shop && !(await openWith(ctx.user, tidy(name))) ? ctx.reply(`👍 I have nothing there that you owe. If there is something, send for example *i owe ${tidy(name).toLowerCase()} 1850*, and I keep track of it.`) : false;
}

/** They only keep their cash here, and "balance" is the word for the bank everywhere else: one of the two is 12,000 off after a guess. */
function askCashOrBank(ctx, cash, amount) {
  return ctx.refuse(`Is ${money(ctx, Number(amount))} what you have in *${cash.name.toLowerCase()}*, or what is in your bank?`, [
    { id: `cmd:balance ${cash.name.toLowerCase()} ${amount}`, title: '💵 In cash' }, { id: `cmd:balance bank ${amount}`, title: '🏦 In the bank' },
  ]);
}

/** "balance bike 900" can be a bike, "balance easy equities 5000" an account. */
async function holdOrAsk(ctx, text, about = '') {
  const answer = await hold(ctx, about, text, { asksWhich: !about });
  const said = answer === false && readAmount(text);
  const name = said && named(tidy(`${about} ${said.rest}`));
  if (!name || (about && NOT_A_NAME.test(name))) return answer;
  const { amount } = await inOwnMoney(ctx, said);
  return ctx.refuse(`Is *${name}* an account that holds ${money(ctx, amount)}, or is that what you paid?`, [
    { id: `acct:new:${amount}:${cut(name, 40)}`, title: '🏦 It is an account' }, { id: cut(`log:${ctx.said || text}`, 256), title: '💸 I paid it' },
  ]);
}

async function addAccount(ctx, text) {
  const said = readAmount(text);
  const name = tidy(said ? said.rest : text);
  if (!name) return ctx.reply('What is it called, and what is in it? For example *add account savings 20000*.');
  const { kind } = meant([], name) || { kind: 'bank' };
  const { amount, note } = await inOwnMoney(ctx, said || { amount: 0 });
  return startAccount(ctx, { kind, name: named(name) }, (isOwed({ kind }) ? -1 : 1) * amount, { note });
}

async function dropAccount(ctx, name) {
  const account = tidy(name) && findAccount(await ownAccounts(ctx.user), tidy(name));
  if (!account) return false;
  return ctx.ask(`Remove the account *${account.name}*? What you logged stays.`, [{ id: `acct:del:${account.id}`, title: '🗑️ Remove it', isYes: true }, { id: 'never-mind', title: 'Keep it', isNo: true }]);
}

// ── Moving money ─────────────────────────────────────────────────────────────

// Why it does not count as spending.
const WHY = {
  card: 'What you bought with it already counted, so paying it off does not.',
  loan: 'You owe that much less now, so it does not count as spent.',
  bank: 'Moving money is not spending it, so it does not count.',
};

/**
 * Note that money moved. The side that is not named is the main account.
 * @param {{ amount: number, currency?: string|null, date?: string|null, from?: Object|null, to?: Object|null, purpose?: string, note?: string, why?: string, isPart?: boolean }} move
 *   accounts as meant() gives them; `note`: how the amount was chosen; `isPart`: of the bill it pays
 */
async function record(ctx, accounts, { date, from, to, purpose, note, why = WHY[to?.kind] || WHY.bank, isPart, ...said }) {
  const { amount, note: rate } = await inOwnMoney(ctx, said);
  const main = accounts.find(a => a.isMain) || null;
  const isCash = to?.kind === 'cash';
  if (!from && main?.id !== to?.id) from = main;
  if (!to && main?.id !== from?.id) to = main;
  if (from && from.id === to?.id && from.id) throw new UserError('That is the same account twice. For example: *moved 500 from savings to bank*');
  const count = isCash
    ? { id: cut(`count:cash:${amount}:${purpose || 'Cash'}`, 256), title: '💸 Count as spent' }
    : { id: `count:out:${amount}:${to ? `${to.name}${to.kind === 'card' ? ' payment' : ''}` : 'Transfer'}`, title: '💸 Count as spent' };

  if (!from?.id && !to?.id) {
    return ctx.refuse([
      isCash ? '💵 Taking out cash is not spending it yet, so I logged nothing. Tell me what you pay with it, like *taxi 30 cash*.'
        : to?.kind === 'card' ? '💳 What you bought with the card already counted, so I logged nothing for paying it off.' : '🔁 Moving money is not spending it, so I logged nothing.',
      to?.kind === 'card' ? '_Want to see what you owe on it? Send *balance credit card 5000* with what it is now._'
        : '_Want me to keep track of what is where? Send *balance 12000* with what is in your bank._',
    ].join('\n\n'), [count]);
  }

  const missing = [from, to].find(a => a && !a.id);
  const transfer = await addTransfer(ctx.user, { from: from?.id, to: to?.id, amount, date, note: missing?.name, isPart });
  await ctx.done('transfer', { id: transfer.id });
  const route = [from && `from ${from.name}`, to && `to ${isCash && !to.id ? 'cash' : to.name}`].filter(Boolean).join(' ');
  return ctx.reply([
    `🔁 *${money(ctx, amount)}* ${route}${date && date !== ctx.today ? ` (${formatDay(date, { today: ctx.today })})` : ''}\n${why}`,
    note || rate,
    await accountNote(ctx.user, [from?.id, to?.id], date || ctx.today, { inFull: true }),
    billNote(transfer.bill, ctx.today),
    missing && !isCash && `_To follow ${missing.name} too, send *balance ${missing.name.toLowerCase()} 5000* with the right amount._`,
  ].filter(Boolean).join('\n\n'), [{ id: `acct:undo:${transfer.id}`, title: '↩️ Undo' }, count]);
}

/**
 * Cash that came out of the till along with an expense. It goes when the expense is undone, because the two belong together.
 * @param {Object} entry - the expense, without the cash
 * @param {number} sum - in the currency of the expense
 * @returns {Promise<{ text: string, transfer?: string }>} what to say about it, and the id of what moved
 */
export async function noteCashBack(ctx, { currency, date, batchId }, sum) {
  const { amount } = await inOwnMoney(ctx, { amount: sum, currency });
  const [main, cash] = [a => a.isMain, a => a.kind === 'cash'].map(is => ctx.accounts.find(is));
  const text = `💵 The *${money(ctx, amount)}* in cash is not spent yet. Tell me what you pay with it, like *taxi 30 cash*.`;
  if (!main && !cash) return { text };
  const { id } = await addTransfer(ctx.user, { from: main?.id, to: cash?.id, amount, date: toYmd(date), note: cash ? null : 'Cash', batchId });
  return { text: [text, cash && await accountNote(ctx.user, [cash.id], toYmd(date))].filter(Boolean).join('\n'), transfer: id };
}

/** The words after "from", "to" and so on, and the text without them. */
function take(text, words) {
  const m = ` ${text} `.match(new RegExp(`\\s(?:${words})\\s+(.+?)(?=\\s+(?:from|out of|to|into|in|for|at)\\s|\\s*$)`, 'i'));
  return m ? { said: m[1], rest: ` ${text} `.replace(m[0], ' ').trim() } : { said: null, rest: text };
}

/** A place that money was moved to or from, and that is no account, category or kind of account: ask, and save nothing. */
function askWhere(ctx, place, said) {
  const name = cut(named(tidy(place)), 40);
  return ctx.refuse(`🤔 I don't know *${name}* as one of your accounts, so I saved nothing.\nIs it an account of yours? Send *balance ${name.toLowerCase()} 5000* with what is in it, and then this again. If you paid somebody, tap below.`, [
    { id: `log:${name} ${typed(ctx, said)}`, title: '💸 I paid it' },
  ]);
}

// "The bank", "my FNB savings account": theirs, also when they do not keep it here. "Sam's account" and "the school account" are not.
const OWN_ACCOUNT = /^(?:(?:my|our|the)\s+)?(?:(?:fnb|absa|capitec|nedbank|tyme\s?bank|investec|(?:standard|african|discovery)\s+bank|bank\s+zero|bank|savings?|cheque|current|investments?|(?:fixed|notice|call)\s+deposit|tax[\s-]free|tfsa|emergency\s+(?:fund|savings))\s*)+(?:account|acc)?$/i;
// "Deposited 500", "banked 500 cash at the atm": what was in their wallet.
const ONLY_CASH = /^(?:\s*\b(?:the|some|my|in|of|cash|money|notes|at|atm|bank|branch|just)\b)*\s*$/i;

/**
 * "500 to savings", "500 from savings to fnb". False when that is not about accounts: "moved 500 to gifts".
 * @param {{ deposit?: string, onlyOwn?: boolean, asks?: boolean }} [options] - deposit: the word that says so, "deposited".
 *   onlyOwn: only to an account of theirs. asks: the words say that money moved between accounts, so a place that is not known is asked about
 */
export async function moved(ctx, text, { deposit, onlyOwn = false, asks = false } = {}) {
  const { date, rest } = extractDate(text, ctx.today);
  const said = readAmount(rest);
  if (!said?.amount) return false;
  const [source, target] = [take(said.rest, 'from|out of').said, take(said.rest, 'to|into|in|onto|towards').said];
  if (deposit && /(?:^|\s)for\s+\S/i.test(said.rest)) return false; // "deposit 5000 for the hall" was paid
  const accounts = await listAccounts(ctx.user);
  const fromCash = deposit && !source && (target || ONLY_CASH.test(said.rest));
  const cash = fromCash ? accounts.find(a => a.kind === 'cash') || (!target && /ed$/i.test(deposit) && { kind: 'cash', name: 'Cash' }) : null;
  if (!source && !target && !cash) return false;
  const [from, to] = [source ? meant(accounts, source) : cash, target && meant(accounts, target)];
  const unknown = source && !from ? source : target && !to ? target : null;
  if (unknown) return asks && tidy(unknown) && !readPlace(unknown, ctx.custom) ? askWhere(ctx, unknown, said) : false;
  if (onlyOwn && !to.id && !OWN_ACCOUNT.test(clean(target))) return false;
  return record(ctx, accounts, { ...sum(said), date, from, to });
}

/** "500", "500 at the atm", "500 from savings", "300 for petrol". False for "took out insurance 500". */
async function withdrew(ctx, text) {
  const { date, rest } = extractDate(text, ctx.today);
  const said = readAmount(rest);
  if (!said?.amount) return false;
  const words = ` ${said.rest} `.replace(/\s(?:from|at|by|in)\s+(?:the\s+|an?\s+)?(?:atm|till)\s/i, ' ').replace(/\s(?:cash|money|out|in)(?=\s)/gi, ' ').trim();
  const source = take(words, 'from|out of');
  const purpose = take(source.rest, 'for');
  const place = take(purpose.rest, 'at');
  if (place.rest) return false;
  const accounts = await listAccounts(ctx.user);
  const from = source.said && meant(accounts, source.said);
  if (source.said && !from) return false;
  return record(ctx, accounts, {
    ...sum(said), date, from, to: accounts.find(a => a.kind === 'cash') || { kind: 'cash', name: 'Cash' }, purpose: purpose.said && named(purpose.said),
  });
}

/** "savings 500", when they keep an account that is called just that. */
async function addToSavings(ctx, name, text) {
  const account = ctx.accounts.find(a => a.kind === 'savings' && normalizeMerchant(a.name) === normalizeMerchant(tidy(name)));
  const { date, rest } = extractDate(text, ctx.today);
  const said = account && readAmount(rest);
  return said?.amount && !said.rest ? record(ctx, ctx.accounts, { ...sum(said), date, to: account }) : false;
}

/** "took 500 out of savings" goes to the main account; "took 50 from my wallet for taxi" is spending, and "took a loan from Capitec" a debt. */
const tookOut = (ctx, text) => (/\bfor\b|\bloan\b.*\sfrom\s/i.test(text) ? false : moved(ctx, text));

// "Paid credit card 300 cash": where it came from, also without "from".
const IN_CASH = /(?<!\b(?:from|of))(?:^|\s)(?:(?:in|with|by)\s+)?cash(?=\s|$)/i;
const paidWith = words => take(IN_CASH.test(words) ? `${words.replace(IN_CASH, ' ')} from cash` : words, 'from|out of');

/** "paid 2000 on my credit card", when that is an account: what was bought with it already counted. */
async function paidOff(ctx, text) {
  const { date, rest } = extractDate(text, ctx.today);
  const said = readAmount(rest);
  if (!said?.amount) return false;
  const accounts = await listAccounts(ctx.user);
  const { said: source, rest: words } = paidWith(said.rest);
  const saved = meant(accounts, take(words, 'to|into|in|onto|towards').said || '-');
  if (saved?.id && saved.kind === 'savings') return record(ctx, accounts, { ...sum(said), date, from: source && meant(accounts, source), to: saved });
  const key = accountKey(tidy(words).replace(/\s+(?:bill|(?:re)?payment|instal?ment)$/i, ''));
  const own = a => accountKey(a.name);
  const shop = findMerchant(key, { isName: true });
  const owed = accounts.filter(isOwed);
  const called = key ? owed.filter(a => own(a) === key || own(a).startsWith(`${key} `) || (shop?.alias === key && shopOfAccount(a.name) === shop.name)) : [];
  const ofKind = owed.filter(a => [a.kind, normalizeMerchant(accountKind(a.kind).label)].includes(key));
  const fitting = called.length ? called : ofKind.length ? ofKind : [onlyOneOfKind(accounts, key)].filter(Boolean);
  if (!fitting.length) return false;
  if (fitting.length > 1) throw new UserError(`Which one do you mean: ${fitting.map(a => `*${a.name}*`).join(' or ')}?`);
  const [account] = fitting;
  const from = source ? meant(accounts, source) : null;
  if (source && !from) return false;

  // The instalment of a loan that is on the list of bills counts as spent, and makes the loan smaller as well.
  if (account.kind === 'loan' && (await listRecurring(ctx.user)).some(b => isBillFor(b, account))) return false;
  return record(ctx, accounts, { ...sum(said), date, from, to: account });
}

const CARD = /^(?:(?:on|off|towards|to)\s+)*(?:(?:my|the|our)\s+)?(?:credit\s?card|kredietkaart)(?:\s+(?:bill|debt|account|(?:re)?payment|statement))?$/i;

/**
 * "Paid my credit card 3000", when the card is no account here. What they buy with it may be logged
 * already: then paying it off would count all of that again.
 */
async function paidCard(ctx, text) {
  const { date, rest } = extractDate(text, ctx.today);
  const said = readAmount(rest);
  const { said: source, rest: words } = paidWith(said?.rest || '');
  if (!said?.amount || !CARD.test(words)) return false;
  const accounts = await listAccounts(ctx.user);
  const from = source ? meant(accounts, source) : null;
  if (source && !from) return false;
  if (await hasPaidBy(ctx.user, 'Credit card', addDays(ctx.today, -45))) return record(ctx, accounts, { ...sum(said), date, from, to: { kind: 'card', name: 'Credit card' } });
  return saveEntries(ctx, [{
    type: 'expense', ...sum(said), merchant: 'Credit card payment', category: 'fees', categoryIsExplicit: true,
    date: date || ctx.today, ...(from?.id && { accountId: from.id }),
  }], { note: '_Do you also tell me what you buy with the card? Then this counts it twice. Send *balance credit card 5000* with what you owe on it, and paying it off no longer counts as spending._' });
}

/**
 * Pay what is left of a card's statement, out of the main account.
 * @param {number} [most] - what a message said there was to pay; some of it may be paid since
 */
export async function payCard(ctx, id, most = Infinity) {
  const accounts = await listAccounts(ctx.user);
  const [card] = await withCards(accounts.filter(a => a.id === id), ctx.today);
  if (!card) return ctx.reply('That card is no longer on your list.');
  if (!card.statement && most === Infinity) return ctx.reply(`How much did you pay? Send it like *paid 2000 on ${card.name.toLowerCase()}*.`);
  const amount = Math.min(most, card.statement ? card.statement.left : Math.max(0, -card.current));
  if (!amount) return ctx.reply([`👍 There is nothing to pay on it now.\n${line(ctx, card)}`, ...cardLines(card, ctx)].join('\n   '));
  // "In full" can also mean all that is owed, and that is not for me to guess.
  const more = Math.round((-card.current - amount) * 100) / 100;
  const note = most !== Infinity || !card.statement ? null
    : `_I took the ${money(ctx, amount)} that was left on your last statement.${more > 0 ? ` If you paid all you owe on the card, send *paid ${more} on ${card.name.toLowerCase()}* for the other ${money(ctx, more)}.` : ' That is all you owe on it.'}_`;
  return record(ctx, accounts, { amount, to: card, note });
}

/**
 * Paying the bill of a credit card moves money to that account: what was bought with it counted already.
 * @param {Object} payment - as for payBills()
 * @returns {Promise<boolean>} false when paying this bill is spending
 */
export async function paysCard(ctx, bill, { amount = toPay(bill), currency, date, isPart, source: { accountId, unkept, paymentMethod } = {} }) {
  const card = await cardOfBill(ctx.user, bill);
  if (!card) return false;
  const elsewhere = unkept || (paymentMethod === 'Cash' && 'cash');
  const from = accountId ? ctx.accounts.find(a => a.id === accountId) : elsewhere ? meant(ctx.accounts, elsewhere) : null;
  await record(ctx, ctx.accounts, { amount, currency, date, from, to: card, why: WHY.card, isPart });
  return true;
}

// ── Buttons ──────────────────────────────────────────────────────────────────

export async function handleAccountAction(ctx, action, value) {
  if (action === 'pay') {
    const [id, amount] = value.split(':');
    return payCard(ctx, id, Number(amount) || undefined);
  }
  if (action === 'new') {
    const [amount, ...name] = value.split(':');
    return addAccount(ctx, `${name.join(':')} ${amount}`);
  }
  if (action === 'undo') {
    const { amount } = await deleteTransfer(ctx.user, value);
    return ctx.reply(`↩️ Taken back: ${money(ctx, amount)} did not move.`);
  }
  const { name, kept } = await deleteAccount(ctx.user, value);
  return replyRemoved(ctx, { kept }, `🗑️ Removed the account ${name}. What you logged stays.`);
}

// ── The list ─────────────────────────────────────────────────────────────────

const OWE = '(?:(?:i|we|ek|ons)\\s+)?(?:(?:still|now|also|only|nog|nou)\\s+)*(?:owe|skuld)';
const HAVE = "(?:i|we)(?:'ve\\s+got|\\s+have\\s+got|(?:\\s+(?:still|only|now))?\\s+have)";
const SUM = '(?:about\\s+|only\\s+)?(\\S*\\d\\S*(?:\\s\\d{3})*(?:\\s+(?:rand|bucks))?)';

export const ACCOUNT_COMMANDS = [
  [/^(?:show\s+)?(?:my\s+|all\s+)*(?:accounts|balances|net\s?worth)\??$/i, async ctx => (await showAccounts(ctx)) || ctx.invite('🏦 I can keep track of what is in your bank, savings and wallet. Send *balance 12000* with what is in your bank now, and *balance savings 20000* for the next one.', 'balance')],
  [/^(?:(?:how\s+much|what)(?:\s+money)?\s+(?:do\s+(?:i|we)\s+(?:still\s+)?(?:have|owe)|have\s+(?:i|we)\s+got|is|is\s+there)\s+(?:left\s+)?(?:in|on)|balance(?:\s+(?:of|in|on))?)\s+([^\d?]+)\??$/i, (ctx, m) => showAccounts(ctx, m[1])],
  [/^how\s+much\s+cash\s+do\s+(?:i|we)\s+(?:still\s+)?have(?:\s+left)?\??$/i, ctx => showAccounts(ctx, 'cash')],
  [/^(?:what'?s\s+|what\s+is\s+)?(?:my\s+|the\s+)?(?!new\b|current\s+balance)([^\d?]{2,30}?)\s+balance\??$/i, (ctx, m) => showAccounts(ctx, m[1])],

  [/^(?:(?:set|update|change|correct)\s+)?(?:the\s+|my\s+)?(?:(?:current|available|actual|real|latest|closing|account|bank)\s+)*balance(?:\s*[:=]\s*|\s+)(.*\d.*)$/i, (ctx, m) => holdOrAsk(ctx, m[1])],
  [/^(?!new\b)(?:(?:set|update|change|correct)\s+)?(\D{2,30}?)\s+balance(?:\s*[:=]\s*|\s+)(.*\d.*)$/i, (ctx, m) => holdOrAsk(ctx, m[2], m[1])],
  // "I have savings of 5000 at Capitec", "savings of 5000", "I have a savings account with 5000"
  [new RegExp(`^(?:${HAVE}\\s+)?(?:an?\\s+|my\\s+|some\\s+)?((?:savings?|spaargeld|investments?|emergency\\s+(?:fund|savings))(?:\\s+account)?)\\s+(?:of|with|worth|totall?ing)\\s+${SUM}(?:\\s+(?:at|with|in)\\s+([^\\d]{2,30}))?$`, 'i'), (ctx, m) => hold(ctx, `${m[3] || ''} ${m[1]}`, m[2])],
  [new RegExp(`^${HAVE}\\s+${SUM}\\s+(?:left\\s+)?(?:in|on)\\s+(.+)$`, 'i'), (ctx, m) => hold(ctx, m[2], m[1])],
  [new RegExp(`^${HAVE}\\s+${SUM}\\s+(?:cash(?:\\s+(?:left|on me))?|on me)$`, 'i'), (ctx, m) => hold(ctx, 'cash', m[1])],
  [new RegExp(`^${HAVE}\\s+${SUM}(?:\\s+left)?$`, 'i'), (ctx, m) => (ctx.accounts.length ? hold(ctx, '', m[1]) : ctx.reply(`Is that what is in your bank? Send *balance ${extractAmount(m[1])?.amount || 5000}*, and I keep track of it from there.`))],
  [new RegExp(`^(?:(?:i|we)(?:'m|'re|\\s+am|\\s+are)\\s+)?(?:overdrawn\\s+(?:by\\s+)?${SUM}|${SUM}\\s+overdrawn)$`, 'i'), (ctx, m) => hold(ctx, 'bank', `-${(m[1] || m[2]).replace(/^r\s?/i, '')}`)],
  [new RegExp(`^there(?:'s|\\s+is)\\s+${SUM}\\s+(?:left\\s+)?(?:in|on)\\s+(.+)$`, 'i'), (ctx, m) => hold(ctx, m[2], m[1])],
  [new RegExp(`^(\\D{2,30}?)\\s+(?:has|holds)\\s+${SUM}(?:\\s+(?:in it|left))?$`, 'i'), (ctx, m) => hold(ctx, m[1], m[2])],
  [new RegExp(`^i\\s+(?:still\\s+)?owe\\s+${SUM}\\s+(?:on|for|off)\\s+(.+)$`, 'i'), (ctx, m) => hold(ctx, m[2], m[1], { owes: true })],
  [new RegExp(`^${OWE}\\s+(?:to\\s+)?(\\D{2,40}?)\\s+${SUM}(?:\\s+(.+))?$`, 'i'), (ctx, m) => owesShop(ctx, m[1], m[2], m[3])],
  [new RegExp(`^${OWE}\\s+${SUM}\\s+(?:to|at)\\s+(\\D{2,40}?)(?:\\s+(for\\s.+))?$`, 'i'), (ctx, m) => owesShop(ctx, m[2], m[1], m[3])],
  [/^(?:how\s+much|what)(?:\s+money)?\s+do\s+(?:i|we)\s+(?:still\s+)?owe\s+(?:to\s+|at\s+)?(\D{2,40}?)\??$/i, (ctx, m) => owedThere(ctx, m[1])],

  [/^(?:add|new|create|open)\s+(?:an?\s+)?account\s*:?\s*(.*)$/i, (ctx, m) => addAccount(ctx, m[1])],
  [/^(?:remove|delete|close)\s+(?:the\s+|my\s+)?account\s+(.+)$/i, (ctx, m) => dropAccount(ctx, m[1])],
  [/^(?:remove|delete|close)\s+(?:the\s+|my\s+)?(.+?)\s+account$/i, (ctx, m) => dropAccount(ctx, m[1])],

  [/^(?:i\s+)?(?:just\s+)?(?:moved?|transfer(?:red)?|shift(?:ed)?|sen[dt]|eft(?:'?e?d)?|(deposit(?:ed)?|banked))\s+(.*\d.*)$/i, (ctx, m) => moved(ctx, m[2], { deposit: m[1], asks: /^(?:i\s+)?(?:just\s+)?(?:mov|shift)/i.test(m[0]) })],
  // "Paid 500 into my FNB account", "put 500 in the bank"
  [/^(?:i\s+)?(?:just\s+)?(?:paid|put)\s+(\S*\d.*?\s(?:in|into|onto)\s+(?:my|our|the)\s+[^\d]+)$/i, (ctx, m) => moved(ctx, m[1], { onlyOwn: true })],
  [/^(?:i\s+)?(?:just\s+)?(?:withdrew|withdraw|drew|took\s+out|(?:cash\s+)?withdrawal(?:\s+of)?|atm)\s+(.*\d.*)$/i, (ctx, m) => withdrew(ctx, m[1])],
  [/^(\S*\d\S*(?:\s\d{3})*)\s+(?:cash\s+)?(?:withdrawal|withdrawn|from\s+(?:the\s+)?atm)(?:\s+(.+))?$/i, (ctx, m) => withdrew(ctx, `${m[1]} ${m[2] || ''}`)],
  [/^(?:i\s+)?(?:take|took)\s+(.*\d.*?\s+(?:out\s+)?(?:of|from)\s+.+)$/i, (ctx, m) => tookOut(ctx, m[1])],
  [/^(?:i\s+)?(?:just\s+)?(?:(?:re)?paid|settled)\s+(?:off\s+)?(.*\d.*)$/i, (ctx, m) => paidCard(ctx, m[1])],
  [/^((?:my\s+)?credit\s?card\s+(?:re)?payment\s.*\d.*)$/i, (ctx, m) => paidCard(ctx, m[1])],
  [/^([^\d\s][^\d]{2,30}?)\s+(\d.*|r\s?\d.*)$/i, (ctx, m) => addToSavings(ctx, m[1], m[2])],
];

/** Before the commands for bills: a card that is paid off is not spending, even when it is a bill too. */
export const PAY_OFF_COMMANDS = [
  [/^(?:i\s+)?(?:re)?paid\s+(?:off\s+|back\s+)?(.*\d.*)$/i, (ctx, m) => paidOff(ctx, m[1])],
  [/^((?:\S+\s+){1,3})(?:(?:re)?payment|instal+ment)\s+(?:of\s+)?(\S*\d.*)$/i, (ctx, m) => paidOff(ctx, `${m[1]} ${m[2]}`)],
];
