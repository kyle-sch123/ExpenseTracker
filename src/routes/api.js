// REST API behind the dashboard. Every route needs the person's own token.

import express, { Router } from 'express';
import prisma from '../db.js';
import { limitWrites, requireAuth } from '../middleware/auth.js';
import { readJson } from '../middleware/json.js';
import { MAX_FILE_MB, settings } from '../config/settings.js';
import { TAX_CATEGORIES } from '../config/tax.js';
import { PAYMENT_METHODS } from '../bot/quickAdd.js';
import { UserError } from '../utils/errors.js';
import { decodeText } from '../utils/csv.js';
import { addDays, addMonths, fromYmd, isYmd, toYmd, todayIn } from '../utils/dates.js';
import { fileTypeOf } from '../utils/fileType.js';
import { MB, takeTurns } from '../utils/limiter.js';
import { round2 } from '../utils/money.js';
import { oneLine } from '../utils/text.js';
import {
  ACCOUNT_KINDS, accountJson, addTransfer, createAccount, deleteAccount, deleteTransfer, listAccounts, listTransfers, ownAccounts, payCardBill,
  payOff, setBalance, together, transferJson, updateAccount, withCards,
} from '../services/accounts.js';
import { buildWhere, byDay, comingUp, loadEntries, overview, paidBackOf, priceHistory } from '../services/analytics.js';
import { budgetStatus, removeBudget, setBudget } from '../services/budgets.js';
import { addCategory, listCategories, removeCategory } from '../services/categories.js';
import { addDebt, claimEntry, deleteDebt, dropShares, knownPeople, openDebts, splitEntry } from '../services/debts.js';
import {
  changeCurrency, createEntry, deleteBatch, deleteEntry, deleteTogether, ownEntry, resolveReview, updateEntry, visibleTo,
} from '../services/expenses.js';
import { sendPersonalData } from '../services/exporter.js';
import { contribute, createGoal, deleteGoal, listGoals, updateGoal } from '../services/goals.js';
import {
  createHousehold, getHousehold, joinHousehold, memberName, renameHousehold, renewCode,
} from '../services/household.js';
import { commitImport, previewCsv, previewTransactions } from '../services/importer.js';
import { leaveHome, removeMember } from '../services/leaving.js';
import { divideEntry, joinParts, suggestParts } from '../services/parts.js';
import { extractStatement } from '../services/gemini.js';
import {
  answerSuggestion, createRecurring, deleteRecurring, listRecurring, monthlyCost, ownRecurring,
  skipRecurring, suggestRecurring, toPay, updateRecurring,
} from '../services/recurring.js';
import { KEPT_DAYS, eraseNow, listRemoved } from '../services/removed.js';
import { confirmPayment, denyPayment, openQuestions, owedAtHome, repayAtHome, settleWith } from '../services/repayments.js';
import { bringBack } from '../services/restore.js';
import { applyRuleToPast, deleteRule, learnRule, listRules } from '../services/rules.js';
import { SLIP_TYPES, processSlip } from '../services/slips.js';
import { signedUrl } from '../services/storage.js';
import { taxYearOverview } from '../services/tax.js';
import { addTrip, deleteTrip, logbook, recordOdometer } from '../services/trips.js';
import { checkDailyLimit, deleteUser, isAdmin, resetToken, updateUser } from '../services/userService.js';
import { createTicket } from './downloads.js';
import { billJson, entryJson, readFilters, readPage, readPeriod, readTaxYear, removedJson, route } from './helpers.js';

const router = Router();
const readFile = express.raw({ type: () => true, limit: MAX_FILE_MB * MB, inflate: false }); // see middleware/json.js

const UPLOAD_MS = { stalled: 15_000, longest: 150_000 }; // the longest is for a big photo on a slow phone line

/** Receive a file. A phone that lost its connection must not keep everyone behind it waiting. */
const receiveFile = (req, res) => new Promise(resolve => {
  let stalled;
  const goOn = () => { clearTimeout(stalled); stalled = setTimeout(stop, UPLOAD_MS.stalled); };
  const finish = problem => {
    req.off('data', goOn);
    clearTimeout(stalled);
    clearTimeout(longest);
    resolve(problem);
  };
  const stop = () => {
    res.set('Connection', 'close');
    finish(new UserError('The upload stopped halfway. Please try again.', { status: 408 }));
  };
  const longest = setTimeout(stop, UPLOAD_MS.longest);
  goOn();
  req.on('data', goOn);
  readFile(req, res, finish);
});

/** A route that receives a file. Big ones wait for each other before they are read. */
const withUpload = handler => (req, res, next) => takeTurns(Number(req.get('content-length')) || MAX_FILE_MB * MB, async () => {
  const problem = await receiveFile(req, res);
  if (problem) next(problem);
  else await route(handler)(req, res, next);
});

router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(requireAuth);
router.use(limitWrites);
// The database takes no NUL characters.
router.use((req, _res, next) => next(req.url.includes('%00') ? new UserError('That address could not be read.') : undefined));
router.use('/import/commit', readJson({ limit: '3mb' }));
router.use(readJson({ limit: '200kb' }));

const today = req => todayIn(req.user.timezone);

// ── The person ───────────────────────────────────────────────────────────────

async function profile(user) {
  const [categories, household, review, accounts] = await Promise.all([
    listCategories(user.id), getHousehold(user), prisma.receipt.count({ where: { userId: user.id, needsReview: true } }), ownAccounts(user),
  ]);
  const { id, name, currency, timezone, monthlyIncome, summaries, reminders, createdAt } = user;
  return {
    user: { id, name, currency, timezone, monthlyIncome, summaries, reminders, createdAt, isAdmin: isAdmin(user) },
    today: todayIn(timezone),
    categories,
    paymentMethods: [...new Set([...PAYMENT_METHODS, ...accounts.flatMap(a => a.payments)])],
    accounts: accounts.map(({ id, name, kind, isMain, payments }) => ({ id, name, kind, isMain, payments })),
    taxCategories: TAX_CATEGORIES,
    household: household && householdJson(household, user),
    review,
    limits: { slipsPerDay: settings.receiptsPerDay, fileMb: MAX_FILE_MB },
  };
}

const householdJson = (home, user) => ({
  id: home.id, name: home.name, inviteCode: home.inviteCode, isOwner: home.ownerId === user.id,
  members: home.members.map(m => ({ id: m.id, name: memberName(m), isYou: m.id === user.id, isOwner: m.id === home.ownerId })),
});

router.get('/me', route(req => profile(req.user)));

router.patch('/me', route(async req => {
  const { name, monthlyIncome, timezone, summaries, reminders, currency } = req.body || {};
  const data = {};
  if (name !== undefined) data.name = name;
  if (monthlyIncome !== undefined) {
    data.monthlyIncome = monthlyIncome === null || monthlyIncome === '' ? null : Number(monthlyIncome);
    if (data.monthlyIncome !== null && !(data.monthlyIncome >= 0 && data.monthlyIncome < 100_000_000)) throw new UserError('Please enter a valid income.');
  }
  if (timezone !== undefined) {
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new UserError('That time zone is not known.'); }
    data.timezone = String(timezone);
  }
  if (summaries !== undefined) data.summaries = Boolean(summaries);
  if (reminders !== undefined) data.reminders = Boolean(reminders);
  let user = req.user;
  if (currency !== undefined) user = await changeCurrency(user, currency);
  if (Object.keys(data).length) user = await updateUser(user, data);
  return profile(user);
}));

router.post('/me/reset-token', route(async req => ({ token: (await resetToken(req.user)).dashboardToken })));

router.delete('/me', route(async req => {
  if (req.body?.confirm !== 'delete') throw new UserError('Please confirm that everything should be erased.');
  await deleteUser(req.user);
}));

router.get('/me/data', route(async (req, res) => {
  res.set('Content-Disposition', 'attachment; filename="my-expense-data.json"');
  await sendPersonalData(req.user, res);
}));

// ── Overview ─────────────────────────────────────────────────────────────────

router.get('/overview', route(async req => {
  const period = readPeriod(req.query, req.user);
  const { start, end, ...rest } = period;
  const view = req.query.view === 'me' ? 'me' : 'all';
  return {
    period: { ...rest, from: toYmd(start), to: addDays(toYmd(end), -1) },
    ...await overview(req.user, { period, view, today: today(req) }),
  };
}));

/** Spending per day over the past year, for the calendar. */
router.get('/calendar', route(async req => {
  const last = addDays(today(req), 1);
  const first = addMonths(today(req), -12);
  const entries = await loadEntries(req.user, { start: fromYmd(first), end: fromYmd(last), view: req.query.view, type: 'expense' });
  return { from: first, to: today(req), days: byDay(entries) };
}));

router.get('/prices', route(async req => {
  const item = String(req.query.item || '').trim();
  if (item.length < 2) throw new UserError('Please type at least two letters.');
  return { item, prices: await priceHistory(req.user, item) };
}));

router.get('/tax', route(async req => {
  const year = readTaxYear(req.query.year, req.user);
  const { start, end, ...rest } = await taxYearOverview(req.user, year);
  return { ...rest, from: toYmd(start), to: addDays(toYmd(end), -1) };
}));

// ── Entries ──────────────────────────────────────────────────────────────────

const SORTS = {
  newest: [{ date: 'desc' }, { createdAt: 'desc' }],
  oldest: [{ date: 'asc' }, { createdAt: 'asc' }],
  highest: [{ homeTotal: 'desc' }, { date: 'desc' }],
  lowest: [{ homeTotal: 'asc' }, { date: 'desc' }],
  merchant: [{ merchant: 'asc' }, { date: 'desc' }],
  added: [{ createdAt: 'desc' }],
};

router.get('/receipts', route(async req => {
  const { page, limit, skip } = readPage(req.query);
  const filters = readFilters(req.query, req.user);
  const where = buildWhere(req.user, filters);
  const [entries, groups, divided] = await Promise.all([
    prisma.receipt.findMany({
      where, include: { debts: true }, orderBy: Object.hasOwn(SORTS, req.query.sort) ? SORTS[req.query.sort] : SORTS.newest, skip, take: limit,
    }),
    prisma.receipt.groupBy({ by: ['type'], where, _sum: { homeTotal: true, paidBack: true, paidBackHome: true }, _count: true }),
    prisma.receipt.groupBy({ by: ['slipId'], where: { AND: [where, { slipId: { not: null } }] }, _count: true }),
  ]);
  const sums = type => groups.find(g => g.type === type)?._sum || {};
  const total = groups.reduce((n, g) => n + g._count, 0);
  const getBack = paidBackOf(req.user, filters, sums('expense'));
  return {
    entries: entries.map(e => entryJson(e, req.user)),
    page, limit, total, pages: Math.max(1, Math.ceil(total / limit)),
    spent: round2((sums('expense').homeTotal || 0) - getBack),
    received: round2(sums('income').homeTotal || 0),
    getBack,
    dividedSlips: divided.filter(slip => slip._count > 1).length, // each part of one is an entry
  };
}));

/** What the filters can offer: tags and payment methods in use. */
router.get('/filters', route(async req => {
  const where = visibleTo(req.user);
  const [tagged, payments] = await Promise.all([
    prisma.receipt.findMany({ where: { AND: [where, { NOT: { tags: { isEmpty: true } } }] }, select: { tags: true }, take: 5000 }),
    prisma.receipt.groupBy({ by: ['paymentMethod'], where, _count: true }),
  ]);
  const counts = new Map();
  for (const tag of tagged.flatMap(t => t.tags)) counts.set(tag, (counts.get(tag) || 0) + 1);
  return {
    tags: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 50).map(([tag]) => tag),
    paymentMethods: payments.filter(p => p.paymentMethod).sort((a, b) => b._count - a._count).map(p => p.paymentMethod),
  };
}));

const outcome = (req, { entry, duplicate, bill, alerts, learned, shares }) => ({
  entry: entryJson(entry, req.user),
  alerts: (alerts || []).map(text => text.replace(/\*/g, '')), // written for WhatsApp, where * is bold
  ...(duplicate && { duplicate: entryJson(duplicate.entry, req.user) }),
  ...(bill && { bill: billJson(bill) }),
  ...(learned && { learned }),
  ...(shares?.now.length && { shares: shares.now }),
});

// The dashboard names the category itself, so a learned rule must not overrule it.
const fromForm = body => ({ ...body, categoryIsExplicit: Boolean(body?.category) });

router.post('/receipts', route(async (req, res) => {
  // Set by the server only.
  const { filePath, fileHash, fileType, rawJson, isUnread, reviewReasons, ...input } = req.body || {};
  if (!input.merchant) throw new UserError('Please enter a shop or description.');
  const result = await createEntry(req.user, fromForm(input), { source: 'web', today: today(req), findDuplicates: req.query.check === 'true' || 'home' });
  res.status(201);
  return outcome(req, result);
}));

router.post('/receipts/upload', withUpload(async (req, res) => {
  const mimeType = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!SLIP_TYPES.has(mimeType)) throw new UserError('Please choose a photo or a PDF.', { status: 415 });
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new UserError('That file is empty.');
  const { allowed, limit } = await checkDailyLimit(req.user, 'slip');
  if (!allowed) throw new UserError(`You can upload up to ${limit} slips a day. Please try again tomorrow.`, { status: 429 });
  const result = await processSlip(req.user, {
    buffer: req.body, source: mimeType === 'application/pdf' ? 'pdf' : 'photo', today: today(req),
  }).catch(err => {
    if (err.code === 'NOT_A_RECEIPT') throw new UserError("That doesn't look like a slip or invoice.", { status: 422, code: err.code });
    throw err;
  });
  if (result.kind === 'statement') return { kind: 'statement', preview: result.preview };
  res.status(result.kind === 'same-file' ? 200 : 201);
  return { kind: result.kind, reason: result.reason, ...outcome(req, result) };
}));

router.post('/receipts/bulk', route(async req => {
  const { ids, action, patch } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new UserError('Please choose up to 500 entries.');
  if (action === 'delete') {
    const { entries, kept } = await deleteTogether(req.user, { ids });
    return { changed: entries.length, kept };
  }
  let changed = 0;
  for (const id of ids) {
    try {
      if (action === 'reviewed') await resolveReview(req.user, id);
      else {
        const { category, paymentMethod, isBusiness, taxCategory, isPrivate, addTags, date } = patch || {};
        await updateEntry(req.user, id, { category, paymentMethod, isBusiness, taxCategory, isPrivate, addTags, date }, { learn: false, today: today(req) });
      }
      changed++;
    } catch (err) {
      if (err.code !== 'NOT_FOUND') throw err; // someone else's entry in a shared list
    }
  }
  return { changed };
}));

router.get('/receipts/:id', route(async req => {
  const visible = visibleTo(req.user);
  const entry = await prisma.receipt.findFirst({
    where: { AND: [{ id: req.params.id }, visible] }, include: { items: { orderBy: { id: 'asc' } }, debts: true },
  });
  if (!entry) throw new UserError('That expense was not found.', { status: 404 });
  const [original, parts] = await Promise.all([
    entry.duplicateOfId ? prisma.receipt.findFirst({ where: { AND: [{ id: entry.duplicateOfId }, visible] } }) : null,
    entry.slipId ? prisma.receipt.findMany({ where: { AND: [{ slipId: entry.slipId }, visible] }, orderBy: { createdAt: 'desc' } }) : [],
  ]);
  return {
    ...entryJson(entry, req.user),
    ...(original && { duplicateOf: entryJson(original, req.user) }),
    ...(parts.length > 1 && { parts: parts.map(({ id, category, total, isBusiness }) => ({ id, category, total, isBusiness })) }),
    ...(entry.userId === req.user.id && { suggestedParts: suggestParts(entry) }),
  };
}));

router.patch('/receipts/:id', route(async req => {
  const { learn, ...patch } = req.body || {};
  return outcome(req, await updateEntry(req.user, req.params.id, patch, { learn: learn !== false, today: today(req) }));
}));

router.delete('/receipts/:id', route(async req => ({ kept: (await deleteEntry(req.user, req.params.id)).kept })));

/** A link to the slip that works for ten minutes. */
router.get('/receipts/:id/file', route(async req => {
  const entry = await prisma.receipt.findFirst({ where: { AND: [{ id: req.params.id }, visibleTo(req.user)] }, select: { imageUrl: true, fileType: true } });
  const url = entry?.imageUrl ? await signedUrl(entry.imageUrl) : null;
  if (!url) throw new UserError('There is no slip stored for this one.', { status: 404 });
  return { url, type: entry.fileType || (/\.pdf(?:$|\?)/i.test(entry.imageUrl) ? 'application/pdf' : 'image/jpeg') };
}));

router.post('/receipts/:id/resolve', route(async req => {
  const { action } = req.body || {};
  if (!['ok', 'keep', 'delete'].includes(action)) throw new UserError('Please choose what to do with it.');
  if (action === 'delete') return { entry: null, kept: (await deleteEntry(req.user, req.params.id)).kept };
  return { entry: entryJson(await resolveReview(req.user, req.params.id), req.user) };
}));

/** Divide a slip over categories, and make it one entry again. */
router.post('/receipts/:id/parts', route(async req => {
  const { entry, parts, alerts } = await divideEntry(req.user, req.params.id, req.body?.parts, { today: today(req) });
  return { ...outcome(req, { entry, alerts }), parts: parts.map(p => entryJson(p, req.user)) };
}));
router.delete('/receipts/:id/parts', route(async req => ({ entry: entryJson(await joinParts(req.user, req.params.id), req.user) })));

router.post('/receipts/:id/split', route(async req => {
  const people = (Array.isArray(req.body?.people) ? req.body.people : []).map(p => String(p)).slice(0, 20);
  return { shares: await splitEntry(req.user, req.params.id, people, req.body?.ways ? Number(req.body.ways) : undefined) };
}));

/** An employer, a client or the medical aid pays this back. */
const withDebts = async (req, id) => ({ entry: entryJson(await prisma.receipt.findUnique({ where: { id }, include: { items: true, debts: true } }), req.user) });
router.post('/receipts/:id/claim', route(async req => {
  const { person, amount } = req.body || {};
  await claimEntry(req.user, req.params.id, { person, amount });
  return withDebts(req, req.params.id);
}));
router.delete('/receipts/:id/claim', route(async req => {
  const { id } = await ownEntry(req.user, req.params.id);
  if (!(await dropShares(req.user, id, { isClaim: true })).length) throw new UserError('Nobody still has to pay this back.', { status: 404, code: 'NOT_FOUND' });
  return withDebts(req, id);
}));

router.delete('/batches/:id', route(async req => {
  const { entries, moved, kept } = await deleteBatch(req.user, req.params.id);
  return { removed: entries.length, moved, kept };
}));

// ── Deleted, but not erased yet ──────────────────────────────────────────────

router.get('/removed', route(async req => ({ days: KEPT_DAYS, removed: (await listRemoved(req.user)).map(removedJson) })));
router.post('/removed/:id/restore', route(async req => removedJson(await bringBack(req.user, req.params.id))));
router.delete('/removed', route(async req => ({ erased: await eraseNow(req.user) })));
router.delete('/removed/:id', route(async req => ({ erased: await eraseNow(req.user, req.params.id) })));

// ── Budgets ──────────────────────────────────────────────────────────────────

router.get('/budgets', route(async req => {
  const { month } = readPeriod({ month: req.query.month }, req.user);
  return { month, budgets: await budgetStatus(req.user, today(req), month) };
}));
router.put('/budgets', route(async req => {
  const { category, amount, rollover, shared } = req.body || {};
  const saved = await setBudget(req.user, { category, amount, rollover, shared });
  return (await budgetStatus(req.user, today(req))).find(b => b.id === saved.id);
}));
router.delete('/budgets/:id', route(async req => { await removeBudget(req.user, req.params.id); }));

// ── Bills ────────────────────────────────────────────────────────────────────

router.get('/bills', route(async req => {
  const now = today(req);
  const [bills, suggestions] = await Promise.all([listRecurring(req.user, { includeInactive: true }), suggestRecurring(req.user, now)]);
  const active = bills.filter(b => b.active);
  const out = active.filter(b => b.type === 'expense');
  return {
    bills: bills.map(b => ({ ...billJson(b), perMonth: monthlyCost(b), overdue: b.active && toYmd(b.nextDue) < now })),
    perMonth: round2(out.reduce((n, b) => n + monthlyCost(b), 0)),
    upcoming: await comingUp(req.user, active, now, addDays(now, 62)),
    suggestions: suggestions.map(({ entryIds, lastPaidAt, anchorDay, ...s }) => s),
  };
}));
router.post('/bills', route(async (req, res) => {
  const bill = await createRecurring(req.user, req.body || {}, { isNew: true });
  res.status(201);
  return billJson(bill);
}));
router.post('/bills/suggestions', route(async req => {
  const bill = await answerSuggestion(req.user, String(req.body?.key || ''), Boolean(req.body?.accept), today(req));
  if (!bill) throw new UserError('That suggestion is already sorted.', { status: 404 });
  return billJson(bill);
}));
router.patch('/bills/:id', route(async req => billJson(await updateRecurring(req.user, req.params.id, req.body || {}))));
router.delete('/bills/:id', route(async req => ({ kept: (await deleteRecurring(req.user, req.params.id)).kept })));
router.post('/bills/:id/skip', route(async req => billJson(await skipRecurring(req.user, req.params.id))));
router.post('/bills/:id/pay', route(async req => {
  const bill = await ownRecurring(req.user, req.params.id);
  const { amount, date, due, isPart } = req.body || {};
  const said = { ...(isYmd(due) && { due }), ...(typeof isPart === 'boolean' && { isPart }) };
  const transfer = await payCardBill(req.user, bill, { amount, date, ...said });
  if (transfer) return { transfer: transferJson(transfer), bill: transfer.bill && billJson(transfer.bill) };
  return outcome(req, await createEntry(req.user, {
    type: bill.type, amount: amount ?? toPay(bill), currency: bill.currency, merchant: bill.merchant,
    category: bill.category, categoryIsExplicit: true, paymentMethod: bill.paymentMethod, date,
  }, { source: 'web', today: today(req), findDuplicates: 'home', bill, ...said }));
}));

// ── Accounts ─────────────────────────────────────────────────────────────────

async function accountOverview(req) {
  const [all, transfers] = await Promise.all([listAccounts(req.user), listTransfers(req.user, { take: 30 })]);
  const accounts = await withCards(all, today(req));
  return {
    accounts: accounts.map(a => ({ ...accountJson(a), payOff: payOff(a, today(req)) })),
    total: together(accounts), kinds: ACCOUNT_KINDS, transfers: transfers.map(transferJson),
  };
}
router.get('/accounts', route(accountOverview));
router.post('/accounts', route(async (req, res) => {
  const { id } = await createAccount(req.user, req.body || {});
  res.status(201);
  return { id, ...await accountOverview(req) };
}));
router.patch('/accounts/:id', route(async req => {
  const { balance, ...rest } = req.body || {};
  if (Object.keys(rest).length) await updateAccount(req.user, req.params.id, rest);
  const { difference } = balance === undefined ? {} : await setBalance(req.user, req.params.id, balance);
  return { difference, ...await accountOverview(req) };
}));
router.delete('/accounts/:id', route(async req => {
  const { kept } = await deleteAccount(req.user, req.params.id);
  return { kept, ...await accountOverview(req) };
}));
router.post('/transfers', route(async (req, res) => {
  const { from, to, amount, date, note } = req.body || {};
  const { id } = await addTransfer(req.user, { from, to, amount, date, note });
  res.status(201);
  return { id, ...await accountOverview(req) };
}));
router.delete('/transfers/:id', route(async req => { await deleteTransfer(req.user, req.params.id); return accountOverview(req); }));

// ── Goals, debts, travel ─────────────────────────────────────────────────────

const goalJson = goal => ({ ...goal, deadline: goal.deadline ? toYmd(goal.deadline) : null });
const oneGoal = async (req, id) => goalJson((await listGoals(req.user, today(req))).find(g => g.id === id));

router.get('/goals', route(async req => ({ goals: (await listGoals(req.user, today(req))).map(goalJson) })));
router.post('/goals', route(async (req, res) => { res.status(201); return oneGoal(req, (await createGoal(req.user, req.body || {})).id); }));
router.patch('/goals/:id', route(async req => oneGoal(req, (await updateGoal(req.user, req.params.id, req.body || {})).id)));
router.delete('/goals/:id', route(async req => ({ kept: (await deleteGoal(req.user, req.params.id)).kept })));
router.post('/goals/:id/entries', route(async req => {
  const { justCompleted, id } = await contribute(req.user, req.params.id, req.body?.amount);
  return { ...await oneGoal(req, id), justCompleted };
}));

router.get('/debts', route(async req => {
  const [people, atHome, questions, names] = await Promise.all([openDebts(req.user), owedAtHome(req.user), openQuestions(req.user), knownPeople(req.user)]);
  return {
    people: people.map(p => ({
      person: p.person, amount: p.amount, claims: p.claims,
      entries: p.entries.map(({ id, amount, note, receiptId, isClaim, day }) => ({ id, amount, note, receiptId, isClaim, date: day })),
      asked: questions.filter(q => p.amount > 0 && q.from === p.housemate).map(({ id, amount, day }) => ({ id, amount, date: day })),
    })),
    atHome: atHome.map(({ userId, person, amount, waiting, entries }) => ({
      userId, person, amount, waiting, entries: entries.map(({ day, ...e }) => ({ ...e, date: day })),
    })),
    names,
  };
}));
router.post('/debts', route(async (req, res) => {
  const { person, amount, note, moved } = req.body || {};
  res.status(201);
  const debt = await addDebt(req.user, { person, amount, note, moved: moved === true });
  return { id: debt.id, person: debt.person, amount: debt.amount, note: debt.note };
}));
router.post('/debts/settle', route(async req => {
  const { transfer, undo, housemate, theyPaid, ...result } = await settleWith(req.user, req.body?.person, req.body?.amount);
  return { ...result, ...(transfer && { transfer: transferJson(transfer) }) };
}));
router.post('/debts/repaid', route(async req => {
  const repaid = await repayAtHome(req.user, String(req.body?.userId || ''), req.body?.amount);
  if (!repaid) throw new UserError('There is nothing open with them any more.', { status: 404 });
  const { state, person, paid, over, transfer } = repaid;
  return { state, person, paid, over, ...(transfer && { transfer: transferJson(transfer) }) };
}));
// "They say they paid you back. Did you get it?"
router.post('/debts/answer', route(async req => {
  const question = String(req.body?.question);
  const answer = question.startsWith('repaid:') && await (req.body.isRight === true ? confirmPayment : denyPayment)(req.user, question);
  if (!answer) throw new UserError('That was answered already, or taken back.', { status: 404 });
  return { settled: answer.settled || 0, left: answer.left ?? null };
}));
router.delete('/debts/:id', route(async req => { await deleteDebt(req.user, req.params.id); }));

router.get('/trips', route(async req => {
  const year = readTaxYear(req.query.year, req.user);
  const { start, end, ...period } = readPeriod({ taxyear: year }, req.user);
  const book = await logbook(req.user, { start, end });
  const reading = r => r && { ...r, date: toYmd(r.date) };
  return {
    year, ...period, ...book,
    trips: book.trips.map(t => ({ ...t, date: toYmd(t.date) })).reverse(),
    readings: book.readings.map(reading), opening: reading(book.opening), closing: reading(book.closing),
  };
}));
router.post('/trips', route(async (req, res) => { res.status(201); return addTrip(req.user, req.body || {}); }));
router.delete('/trips/:id', route(async req => ({ kept: (await deleteTrip(req.user, req.params.id)).kept })));
router.post('/odometer', route(req => recordOdometer(req.user, req.body?.reading, req.body?.date || undefined)));

// ── Categories and rules ─────────────────────────────────────────────────────

router.get('/categories', route(async req => ({ categories: await listCategories(req.user.id) })));
router.post('/categories', route(async (req, res) => {
  await addCategory(req.user.id, req.body?.name, { emoji: oneLine(req.body?.emoji, 16) || undefined, color: req.body?.color });
  res.status(201);
  return { categories: await listCategories(req.user.id) };
}));
router.delete('/categories/:key', route(async req => {
  const removed = await removeCategory(req.user.id, req.params.key, String(req.query.moveTo || 'other'));
  if (!removed) throw new UserError('That category was not found.', { status: 404 });
  return { ...removed, categories: await listCategories(req.user.id) };
}));

router.get('/rules', route(async req => ({ rules: await listRules(req.user.id) })));
router.post('/rules', route(async (req, res) => {
  const { merchant, category, isBusiness, applyToPast } = req.body || {};
  if (!(await listCategories(req.user.id)).some(c => c.key === category && c.type === 'expense')) throw new UserError('Please choose a spending category.');
  const rule = await learnRule(req.user.id, oneLine(merchant, 120), category, { isBusiness });
  if (!rule) throw new UserError('Please enter the name of a shop.');
  res.status(201);
  return { rule, changed: applyToPast ? await applyRuleToPast(req.user.id, rule) : 0 };
}));
router.delete('/rules/:id', route(async req => { await deleteRule(req.user.id, req.params.id); }));

// ── Household ────────────────────────────────────────────────────────────────

const currentHousehold = async req => {
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  const home = await getHousehold(user);
  return { household: home && householdJson(home, user) };
};
router.get('/household', route(currentHousehold));
router.post('/household', route(async (req, res) => { await createHousehold(req.user, req.body?.name); res.status(201); return currentHousehold(req); }));
router.patch('/household', route(async req => { await renameHousehold(req.user, req.body?.name); return currentHousehold(req); }));
router.post('/household/join', route(async req => { await joinHousehold(req.user, req.body?.code); return currentHousehold(req); }));
router.post('/household/leave', route(async req => { await leaveHome(req.user); return currentHousehold(req); }));
router.post('/household/code', route(async req => { await renewCode(req.user); return currentHousehold(req); }));
router.delete('/household/members/:id', route(async req => { await removeMember(req.user, req.params.id); return currentHousehold(req); }));

// ── Import and export ────────────────────────────────────────────────────────

router.post('/import/preview', withUpload(async req => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new UserError('That file is empty.');
  const type = fileTypeOf(req.body);
  if (type === 'application/pdf') {
    const { allowed, limit } = await checkDailyLimit(req.user, 'slip');
    if (!allowed) throw new UserError(`You can upload up to ${limit} documents a day. Please try again tomorrow.`, { status: 429 });
    const { transactions } = await extractStatement({ base64: req.body.toString('base64'), mimeType: type, today: today(req) });
    return previewTransactions(req.user, transactions, { accountId: req.query.account });
  }
  const flip = req.query.flip === undefined ? undefined : req.query.flip === 'true';
  return previewCsv(req.user, decodeText(req.body), { flipSigns: flip, accountId: req.query.account });
}));
router.post('/import/commit', route(async (req, res) => {
  res.status(201);
  return commitImport(req.user, req.body?.rows, { isPrivate: Boolean(req.body?.isPrivate), accountId: req.body?.accountId });
}));

/** Prepare a download. The address works once, for a minute, and holds no token. */
router.post('/exports', route(async (req, res) => {
  const { format, what, ...query } = req.body || {};
  if (!['xlsx', 'csv', 'pdf', 'zip'].includes(format)) throw new UserError('Please choose a file type.');
  const period = readPeriod(query, req.user);
  const filters = readFilters({ ...query, from: undefined, to: undefined, month: undefined, year: undefined, taxyear: undefined, week: undefined }, req.user);
  res.status(201);
  return { url: createTicket({ user: req.user, format, what: what === 'logbook' ? 'logbook' : 'entries', period, filters }) };
}));

export default router;
