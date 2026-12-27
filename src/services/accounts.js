// Where someone's money is: the bank, cash, savings, a credit card or a loan.
//
// They say what an account holds. From that moment on, whatever they log moves it.
// Saying it again puts it right, which is all the "reconciling" there is. Money
// that only moves between accounts is a transfer, and never counts as spending.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { addDays, addMonths, fromYmd, isYmd, nearestMonthDay, toYmd, todayIn } from '../utils/dates.js';
import { forget, inTurn, remember } from '../utils/turns.js';
import { oneLine } from '../utils/text.js';
import { accountKey, findMerchant, normalizeMerchant, shopOfAccount } from '../config/merchants.js';
import { checkOpen, isBillFor, matchPayments, ownRecurring, toPay, withoutPayments } from './recurring.js';
import { keepAccount } from './removed.js';
import { checkRoom } from './room.js';

// `owed`: a balance below zero is normal, so "3500" means 3500 to pay back.
export const ACCOUNT_KINDS = [
  { key: 'bank', label: 'Bank account', emoji: '🏦' },
  { key: 'cash', label: 'Cash', emoji: '💵', payments: ['Cash'] },
  { key: 'savings', label: 'Savings', emoji: '🐷' },
  { key: 'card', label: 'Credit card', emoji: '💳', payments: ['Credit card'], owed: true },
  { key: 'loan', label: 'Loan', emoji: '📄', owed: true },
];
export const accountKind = key => ACCOUNT_KINDS.find(k => k.key === key) || ACCOUNT_KINDS[0];

const KIND_OF = [
  ['card', /\bcredit\b/i],
  ['loan', /\b(?:loan|bond|mortgage|(?:car|vehicle) finance)\b/i],
  ['savings', /\b(?:savings?|saver|investments?|tfsa|money market|fixed deposit|notice deposit|emergency fund)\b/i],
  ['cash', /\b(?:cash|wallet|purse)\b/i],
  ['bank', /\b(?:bank|cheque|current|transactional|debit|fnb|absa|capitec|nedbank|tyme\w*|investec)\b/i],
];
/** The kind of account a name stands for: "home loan" → "loan". Null when it does not sound like one. */
export const kindNamed = name => KIND_OF.find(([, words]) => words.test(name))?.[0] || null;

// Not out of the bank, unless an account says it is for these.
const ELSEWHERE = new Set(['Cash', 'Credit card', 'Voucher', 'Loyalty points', 'Store account']);
// The account everyday payments come from, when nobody says otherwise. Not a credit
// card: whoever keeps only that one here does not pay for everything with it.
const EVERYDAY = ['bank', 'cash'];

const MAX_ACCOUNTS = 20;
const MAX_AMOUNT = 100_000_000;

const notFound = () => new UserError('That account was not found.', { status: 404, code: 'NOT_FOUND' });

function readAmount(value) {
  const amount = value === null || value === '' || value === undefined ? NaN : round2(Number(value));
  if (!Number.isFinite(amount) || Math.abs(amount) >= MAX_AMOUNT) throw new UserError('Please enter a valid amount.');
  return amount;
}

// ── Which account? ───────────────────────────────────────────────────────────

/** Someone's accounts without their current balance, the main one first. `isOnlyCard` is for isBillFor(). */
export const ownAccounts = user => remember(`accounts:${user.id}`, async () => {
  const accounts = await prisma.account.findMany({ where: { userId: user.id }, orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }] });
  const [card, ...others] = accounts.filter(a => a.kind === 'card');
  if (card && !others.length) card.isOnlyCard = true;
  return accounts;
});

/** The account they have at a shop, or the only one when it is no shop that we know: "dress 450 on account". */
export function storeAccount(accounts, merchant) {
  const stores = accounts.filter(a => a.kind === 'loan').map(account => ({ account, shop: shopOfAccount(account.name) || shopOfAccount(`${account.name} account`) })).filter(s => s.shop);
  const shop = findMerchant(merchant, { isName: true })?.name;
  return (shop ? stores.find(s => s.shop === shop) : stores.length === 1 && stores[0])?.account || null;
}

/**
 * The account that a way of paying belongs to, or null.
 * @param {string} [merchant] - where it was bought: "on account" is another account at each shop
 */
export function accountFor(accounts, paymentMethod, merchant) {
  const named = accounts.find(a => a.payments.includes(paymentMethod)) || (paymentMethod === 'Store account' && storeAccount(accounts, merchant));
  return named || (ELSEWHERE.has(paymentMethod) ? null : accounts.find(a => a.isMain)) || null;
}

/**
 * The account for a new or changed entry.
 * @param {string|null} [accountId] - the one they chose; null for none; undefined to go by the payment method
 */
export function chooseAccount(accounts, { accountId, paymentMethod, merchant }) {
  if (accountId === null || accountId === '') return null;
  if (accountId === undefined) return accountFor(accounts, paymentMethod, merchant)?.id || null;
  const chosen = accounts.find(a => a.id === accountId);
  if (!chosen) throw notFound();
  return chosen.id;
}

/** Where an entry belongs after its payment method changed. An account they picked themselves stays. */
export function followPayment(accounts, before, paymentMethod) {
  const { merchant } = before;
  const wasAutomatic = (accountFor(accounts, before.paymentMethod, merchant)?.id || null) === before.accountId;
  const meant = accounts.find(a => a.payments.includes(paymentMethod));
  if (!wasAutomatic) return meant?.id || before.accountId;
  return accountFor(accounts, paymentMethod, merchant)?.id || null;
}

/** Find an account by what someone calls it: its name, a part of it, or its kind. */
export function findAccount(accounts, name) {
  const key = accountKey(name);
  if (!key) return null;
  const named = a => accountKey(a.name);
  const shop = findMerchant(name, { isName: true });
  const ofKind = kind => { const list = accounts.filter(a => a.kind === kind); return list.length === 1 ? list[0] : null; };
  return accounts.find(a => named(a) === key)
    || accounts.find(a => named(a).startsWith(`${key} `) || key.startsWith(`${named(a)} `))
    || (shop?.alias === key && accounts.find(a => shopOfAccount(a.name) === shop.name)) // "woolies"
    || ofKind(ACCOUNT_KINDS.find(k => normalizeMerchant(k.label) === key || k.key === key)?.key)
    || null;
}

const hasName = (account, name) => Boolean(name) && accountKey(name) === accountKey(account.name);

/** "Car loan" and "FNB credit card" are the only one of their kind, when that is just called "Loan" or "Credit card". Null otherwise. */
export function onlyOneOfKind(accounts, name) {
  const kind = ACCOUNT_KINDS.find(k => k.owed && normalizeMerchant(name).endsWith(` ${normalizeMerchant(k.label)}`));
  const [account, ...others] = kind ? accounts.filter(a => a.kind === kind.key) : [];
  return account && !others.length && hasName(account, kind.label) ? account : null;
}

/** The loan that an expense makes smaller, going by the name of the expense or of the bill it pays. Null for none. */
export const loanFor = (accounts, ...names) => accounts.find(a => a.kind === 'loan' && names.some(name => hasName(a, name)))
  || names.map(name => name && onlyOneOfKind(accounts, name)).find(a => a?.kind === 'loan') || null;

// ── Balances ─────────────────────────────────────────────────────────────────

/**
 * Accounts with what they hold now. The instalments of a loan that is also a bill
 * are expenses, so they count here too.
 * @returns {Promise<Object[]>} each with `current`, and `moved`: the change since the balance was set
 */
export async function listAccounts(user) {
  const [accounts, moves] = await Promise.all([
    ownAccounts(user),
    prisma.$queryRaw`
      SELECT a."id", (
        COALESCE((SELECT SUM(CASE WHEN r."type" = 'income' THEN r."homeTotal" ELSE -r."homeTotal" END) FROM "Receipt" r
          WHERE r."accountId" = a."id" AND r."createdAt" > a."balanceAt" AND r."date" >= a."balanceDay"), 0)
        + COALESCE((SELECT SUM(r."homeTotal") FROM "Receipt" r
          WHERE r."loanId" = a."id" AND r."type" = 'expense' AND r."createdAt" > a."balanceAt" AND r."date" >= a."balanceDay"), 0)
        + COALESCE((SELECT SUM(t."amount") FROM "Transfer" t
          WHERE t."toId" = a."id" AND t."createdAt" > a."balanceAt" AND t."date" >= a."balanceDay"), 0)
        - COALESCE((SELECT SUM(t."amount") FROM "Transfer" t
          WHERE t."fromId" = a."id" AND t."createdAt" > a."balanceAt" AND t."date" >= a."balanceDay"), 0)
      )::float8 AS "moved"
      FROM "Account" a WHERE a."userId" = ${user.id}`,
  ]);
  const movedBy = new Map(moves.map(m => [m.id, round2(m.moved)]));
  return accounts.map(a => ({ ...a, moved: movedBy.get(a.id) || 0, current: round2(a.balance + (movedBy.get(a.id) || 0)) }));
}

/**
 * What has to be paid on a credit card and by when, going by what was logged.
 *
 * The day the statement closes still belongs to it, so the last one that closed is
 * from yesterday at the latest. What came in after that day pays it off; what was
 * bought after it is for the next one. A balance that was given after the due date
 * says nothing about the statement before it, so that one counts as done.
 * @returns {Promise<{ closedOn, nextOn, dueOn, owed, paid, left, since, isLate }|null>} without a
 *   closing day it is about all that is owed now; null when neither day is known
 */
async function statementOf(account, today) {
  const { id, current, balanceDay, statementDay, dueDay } = account;
  if (!statementDay && !dueDay) return null;
  if (!statementDay) {
    const owed = Math.max(0, -current);
    return { closedOn: null, nextOn: null, dueOn: nearestMonthDay(dueDay, today, true), owed, paid: 0, left: owed, since: 0, isLate: false };
  }
  const closedOn = nearestMonthDay(statementDay, addDays(today, -1), false);
  const [{ credits, debits }] = await prisma.$queryRaw`
    SELECT COALESCE(SUM(GREATEST(m."amount", 0)), 0)::float8 AS "credits", COALESCE(SUM(GREATEST(-m."amount", 0)), 0)::float8 AS "debits" FROM (
      SELECT CASE WHEN "type" = 'income' THEN "homeTotal" ELSE -"homeTotal" END AS "amount" FROM "Receipt" WHERE "accountId" = ${id} AND "date" > ${fromYmd(closedOn)}
      UNION ALL
      SELECT CASE WHEN "toId" = ${id} THEN "amount" ELSE -"amount" END FROM "Transfer" WHERE ("toId" = ${id} OR "fromId" = ${id}) AND "date" > ${fromYmd(closedOn)}
    ) m`;
  const nextOn = nearestMonthDay(statementDay, today, true);
  const dueOn = dueDay ? nearestMonthDay(dueDay, addDays(closedOn, 1), true) : null;
  if (dueOn && dueOn < today && dueOn < toYmd(balanceDay)) return { closedOn, nextOn, dueOn, owed: 0, paid: 0, left: 0, since: round2(debits), isLate: false };
  const owed = Math.max(0, round2(credits - debits - current)); // as it was on the day it closed
  const left = Math.max(0, round2(owed - credits));
  return { closedOn, nextOn, dueOn, owed, paid: round2(credits), left, since: round2(debits), isLate: Boolean(left && dueOn && dueOn < today) };
}

/** The same accounts. A credit card also gets its `statement`, and what is `free` of its limit. */
export const withCards = (accounts, today) => Promise.all(accounts.map(async a => (a.kind !== 'card' ? a : {
  ...a, statement: await statementOf(a, today), free: a.creditLimit ? round2(a.creditLimit + a.current) : null,
})));

export const together = accounts => round2(accounts.reduce((n, a) => n + a.current, 0));

const MAX_MONTHS = 100 * 12;

/**
 * When a debt is paid off, with the interest added every month.
 * @returns {{ months: number, on: string, interest: number }|{ never: true, atLeast: number }|null}
 *   `never` when the payments do not even cover the interest; null when there is nothing to work with
 */
export function payOff({ current, interest, monthly }, today) {
  if (!(current < 0) || !(monthly > 0)) return null;
  const rate = (interest || 0) / 100 / 12;
  let owed = -current;
  if (owed * rate >= monthly) return { never: true, atLeast: round2(owed * rate) };
  let paid = 0;
  let months = 0;
  while (owed > 0.005 && months < MAX_MONTHS) {
    owed += owed * rate;
    const payment = Math.min(monthly, owed);
    owed -= payment;
    paid += payment;
    months++;
  }
  return owed > 0.005 ? { never: true, atLeast: round2(-current * rate) } : { months, on: addMonths(today, months), interest: round2(paid + current) };
}

// ── Changing accounts ────────────────────────────────────────────────────────

const NUMBERS = [
  ['interest', 200, 'Please enter the interest as a percentage a year, such as 11.75.'],
  ['monthly', MAX_AMOUNT, 'Please enter what you pay off a month.'],
  ['creditLimit', MAX_AMOUNT, 'Please enter the limit as an amount, such as 20000.'],
];
const DAYS = [
  ['statementDay', 'Please enter the day the statement closes as a number from 1 to 31.'],
  ['dueDay', 'Please enter the day it must be paid by as a number from 1 to 31.'],
];

async function readAccount(user, input, accounts, before) {
  const data = {};
  if (input.kind !== undefined || !before) {
    data.kind = input.kind ?? 'bank';
    if (!ACCOUNT_KINDS.some(k => k.key === data.kind)) throw new UserError('Please choose what kind of account it is.');
  }
  if (input.name !== undefined || !before) {
    data.name = oneLine(input.name, 40) || (before ? '' : accountKind(data.kind).label);
    if (!data.name) throw new UserError('Please give the account a name.');
    if (accounts.some(a => a.id !== before?.id && a.name.toLowerCase() === data.name.toLowerCase())) throw new UserError(`You already have an account called ${data.name}.`, { status: 409 });
  }
  if (input.payments !== undefined) {
    data.payments = [...new Set((Array.isArray(input.payments) ? input.payments : []).map(p => oneLine(p, 40)).filter(Boolean))].slice(0, 20);
  } else if (!before) {
    const taken = accounts.flatMap(a => a.payments);
    data.payments = (accountKind(data.kind).payments || []).filter(p => !taken.includes(p));
  }
  for (const [key, most, text] of NUMBERS) {
    if (input[key] === undefined) continue;
    const value = input[key] === null || input[key] === '' ? null : round2(Number(input[key]));
    if (value !== null && !(value >= 0 && value < most)) throw new UserError(text);
    data[key] = value || null;
  }
  for (const [key, text] of DAYS) {
    if (input[key] === undefined) continue;
    const value = input[key] === null || input[key] === '' ? null : Number(input[key]);
    if (value !== null && !(Number.isInteger(value) && value >= 1 && value <= 31)) throw new UserError(text);
    data[key] = value;
  }
  // Another kind of account has no statement.
  if (before && data.kind && data.kind !== 'card') Object.assign(data, { creditLimit: null, statementDay: null, dueDay: null });
  return data;
}

/** One main account, and each way of paying at one account only. */
const keepUnique = (user, { id, isMain, payments }) => [
  ...(isMain ? [prisma.account.updateMany({ where: { userId: user.id, NOT: { id } }, data: { isMain: false } })] : []),
  ...(payments || []).map(payment => prisma.$executeRaw`
    UPDATE "Account" SET "payments" = array_remove("payments", ${payment}) WHERE "userId" = ${user.id} AND "id" <> ${id}`),
];

const said = (user, balance) => ({ balance, balanceAt: new Date(), balanceDay: fromYmd(todayIn(user.timezone)) });

const checkPlace = accounts => { if (accounts.length >= MAX_ACCOUNTS) throw new UserError(`You can keep up to ${MAX_ACCOUNTS} accounts.`); };

/** @param {{ name?, kind?, balance?, payments?, isMain?, interest?, monthly?, creditLimit?, statementDay?, dueDay? }} input */
export const createAccount = inTurn(async (user, input) => {
  const accounts = await ownAccounts(user);
  checkPlace(accounts);
  const data = await readAccount(user, input, accounts, null);
  const main = accounts.find(a => a.isMain);
  // The bank comes before cash, unless they chose the other one themselves.
  const isMain = input.isMain ?? (EVERYDAY.includes(data.kind) && (!main || (data.kind === 'bank' && main.kind !== 'bank')));
  const account = await prisma.account.create({ data: { ...data, isMain: Boolean(isMain), ...said(user, readAmount(input.balance ?? 0)), userId: user.id } });
  await prisma.$transaction(keepUnique(user, account));
  forget();
  return account;
});

/** Change its name, kind or use. A new balance goes through setBalance(). */
export const updateAccount = inTurn(async (user, id, input) => {
  const accounts = await ownAccounts(user);
  const before = accounts.find(a => a.id === String(id));
  if (!before) throw notFound();
  const data = await readAccount(user, input, accounts, before);
  if (input.isMain) data.isMain = true;
  const [account] = await prisma.$transaction([
    prisma.account.update({ where: { id: before.id }, data }),
    ...keepUnique(user, { id: before.id, ...data }),
  ]);
  forget();
  return account;
});

/**
 * Say what an account holds right now.
 * @returns {Promise<{ account: Object, before: Object, expected: number, difference: number }>}
 *   `difference` is what must have come in or gone out without being logged
 */
export const setBalance = inTurn(async (user, id, balance) => {
  const amount = readAmount(balance);
  const before = (await listAccounts(user)).find(a => a.id === String(id));
  if (!before) throw notFound();
  const account = await prisma.account.update({ where: { id: before.id }, data: said(user, amount) });
  forget();
  return { account: { ...account, moved: 0, current: account.balance }, before, expected: before.current, difference: round2(amount - before.current) };
});

/** Undo setBalance(). */
export const restoreBalance = inTurn(async (user, { id, balance, balanceAt, balanceDay }) => {
  const { count } = await prisma.account.updateMany({ where: { id, userId: user.id }, data: { balance, balanceAt: new Date(balanceAt), balanceDay: new Date(balanceDay) } });
  if (!count) throw notFound();
  forget();
  return (await listAccounts(user)).find(a => a.id === id);
});

/**
 * Entries stay; they just no longer belong to an account.
 * @returns {Promise<Object>} the account, and in `kept` what brings it back
 */
export const deleteAccount = inTurn(async (user, id) => {
  const accounts = await ownAccounts(user);
  const account = accounts.find(a => a.id === String(id));
  if (!account) throw notFound();
  const heir = account.isMain && EVERYDAY.map(kind => accounts.find(a => a.kind === kind && a.id !== account.id)).find(Boolean);
  const kept = await keepAccount(user, account);
  await prisma.$transaction([
    ...(kept ? [kept.save] : []),
    prisma.account.delete({ where: { id: account.id } }),
    prisma.transfer.deleteMany({ where: { userId: user.id, fromId: null, toId: null } }),
    ...(heir ? [prisma.account.update({ where: { id: heir.id }, data: { isMain: true } })] : []),
  ]);
  forget();
  return { ...account, kept: kept?.id };
});

/**
 * One that was removed comes back (restore.js).
 * @returns {Promise<{ row: Object, updates: Promise[] }>} the account without what another one is for by now, and what changes at the others
 */
export async function accountBack(user, account) {
  const accounts = await ownAccounts(user);
  checkPlace(accounts);
  if (accounts.some(a => a.name.toLowerCase() === account.name.toLowerCase())) {
    throw new UserError(`You have another account called ${account.name} by now. Give that one a different name first.`, { status: 409 });
  }
  const taken = accounts.flatMap(a => a.payments);
  return {
    row: { ...account, payments: account.payments.filter(p => !taken.includes(p)) },
    updates: account.isMain ? [prisma.account.updateMany({ where: { userId: user.id, NOT: { id: account.id } }, data: { isMain: false } })] : [],
  };
}

// ── Transfers ────────────────────────────────────────────────────────────────

/** The transfers that pay off a card or a loan, each with that account. Its bill, if there is one, is settled too. */
export const payoffsIn = (transfers, accounts) => new Map(transfers.map(t => [t, accounts.find(a => a.id === t.toId)])
  .filter(([, account]) => account && accountKind(account.kind).owed));

/**
 * Record money that only moved.
 * @param {{ from?: string|null, to?: string|null, amount: number, date?: string, note?: string, isPart?: boolean }} input
 *   `from` and `to` are account ids; leave one out for money that came from or went to somewhere else;
 *   `isPart`: whether it is only a part of the bill it pays, when they said so
 * @returns {Promise<Object>} the transfer, and in `bill` what it did to the bill of a card it paid off
 */
export const addTransfer = inTurn(async (user, { from, to, amount, date, note, batchId, isPart }) => {
  const value = readAmount(amount);
  if (!(value > 0)) throw new UserError('Please enter how much moved.');
  const [accounts] = await Promise.all([ownAccounts(user), checkRoom(user, 'transfer')]);
  const own = id => {
    if (!id) return null;
    const account = accounts.find(a => a.id === String(id));
    if (!account) throw notFound();
    return account;
  };
  const [source, target] = [own(from), own(to)];
  if (!source && !target) throw new UserError('Choose which account it came from or went to.');
  if (source === target) throw new UserError('Choose two different accounts.');
  const day = date ? String(date).slice(0, 10) : todayIn(user.timezone);
  if (!isYmd(day) || day < '1990-01-01' || day > '2100-01-01') throw new UserError('Please enter a valid date.');
  const data = {
    userId: user.id, fromId: source?.id || null, toId: target?.id || null, amount: value, date: fromYmd(day),
    note: oneLine(note, 200) || null, ...(batchId && { batchId }),
  };
  const { updates, bills } = await matchPayments(user, [], payoffsIn([data], accounts), { isPart });
  const [transfer] = await prisma.$transaction([prisma.transfer.create({ data, include: { from: true, to: true } }), ...updates]);
  return { ...transfer, bill: bills[0] || null };
});

/**
 * The account that a bill pays off, when what was bought with it counted as spent already: then paying is only
 * moving money. That is a credit card, or a store account of which the old debt is paid. Null for any other bill.
 */
export async function cardOfBill(user, bill) {
  const account = bill.currency === user.currency && (await ownAccounts(user)).find(a => isBillFor(bill, a));
  if (account?.kind !== 'loan') return account?.kind === 'card' ? account : null;
  const [accounts, { _sum: { homeTotal: bought } }] = await Promise.all([
    listAccounts(user),
    prisma.receipt.aggregate({ where: { accountId: account.id, type: 'expense', createdAt: { gt: account.balanceAt } }, _sum: { homeTotal: true } }),
  ]);
  return bought > 0 && -accounts.find(a => a.id === account.id).current <= bought ? account : null;
}

/**
 * Pay such a bill out of the main account.
 * @param {{ amount?: number, date?: string, due?: string, isPart?: boolean }} [payment] - amount: all that is open when it is
 *   left out; due: the due date they saw, see checkOpen()
 * @returns {Promise<Object|null>} the transfer, or null when paying this bill is spending
 */
export const payCardBill = inTurn(async (user, bill, { amount, date, due, isPart } = {}) => {
  const card = await cardOfBill(user, bill);
  if (!card) return null;
  const open = await ownRecurring(user, bill.id); // it may have been paid a moment ago
  checkOpen(open, due);
  return addTransfer(user, { from: (await ownAccounts(user)).find(a => a.isMain)?.id, to: card.id, amount: amount ?? toPay(open), date, isPart });
});

export const listTransfers = (user, { take = 50 } = {}) => prisma.transfer.findMany({
  where: { userId: user.id }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take, include: { from: { select: { name: true } }, to: { select: { name: true } } },
});

export const deleteTransfer = inTurn(async (user, id) => {
  const transfer = await prisma.transfer.findFirst({ where: { id: String(id), userId: user.id }, include: { from: true, to: true } });
  if (!transfer) throw new UserError('That transfer was not found.', { status: 404, code: 'NOT_FOUND' });
  await prisma.$transaction([...(await withoutPayments(user, [transfer])).updates, prisma.transfer.delete({ where: { id: transfer.id } })]);
  return transfer;
});

/**
 * Money paid back or lent goes through the main account, if there is one. Positive: it came in.
 * @param {{ via?: string|null, date?: string }} [how] - via: another account of theirs, such as their cash,
 *   or null for none that they keep here; date: when it was not today
 */
export async function moveThroughMain(user, amount, note, { via, date } = {}) {
  const account = via === null ? null : (await ownAccounts(user)).find(a => (via ? a.id === via : a.isMain));
  if (!account || !amount) return null;
  return addTransfer(user, { [amount > 0 ? 'to' : 'from']: account.id, amount: Math.abs(amount), date, note });
}

/** What the dashboard sees of an account. */
export const accountJson = ({ userId, balanceAt, balanceDay, isOnlyCard, ...account }) => ({ ...account, setOn: toYmd(balanceDay) });
export const transferJson = ({ userId, batchId, recurringId, billChange, bill, from, to, date, ...transfer }) => ({ ...transfer, from: from?.name || null, to: to?.name || null, date: toYmd(date) });
