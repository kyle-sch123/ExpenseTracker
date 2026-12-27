// Timed work: bill reminders, summaries, clean-up. There is no separate worker
// on the free plan, so this runs every few minutes from the keep-alive ping and
// from a timer. A row in JobRun makes sure each job happens once per period.

import prisma from '../db.js';
import { formatMoney } from '../utils/money.js';
import { addDays, addMonths, formatDay, fromYmd, hourIn, monthRange, toYmd, todayIn, weekStart } from '../utils/dates.js';
import { answering } from '../utils/turns.js';
import { categoryEmoji } from '../config/categories.js';
import { settings } from '../config/settings.js';
import { byCategory, costOf, loadEntries, previousPeriod, purchases, totals } from './analytics.js';
import { budgetStatus, describeBudget } from './budgets.js';
import { customCategories } from './categories.js';
import { payCardBill } from './accounts.js';
import { createEntry, repairExchangeRates } from './expenses.js';
import { deliverNotices, queueNotice } from './notifications.js';
import { dueBetween, listRecurring, ownRecurring, rhythm, suggestRecurring, toPay } from './recurring.js';
import { KEPT_DAYS, eraseRemoved } from './removed.js';
import { billLine, billReminder, cardReminder, cardStage, cardsToPay, dueSoon } from './reminders.js';
import { sentThisMonth } from './whatsapp.js';

const MORNING = 7;
const SUMMARY_HOUR = 8;

/**
 * Run `job` unless it already ran for this key. When it failed it is done again with the next ping, and when it
 * was cut off, by a restart for example, after ten minutes. So a job must be able to go over what is already there.
 */
async function once(key, job) {
  const mine = await prisma.$queryRaw`
    INSERT INTO "JobRun" ("id") VALUES (${key})
    ON CONFLICT ("id") DO UPDATE SET "createdAt" = now() WHERE NOT "JobRun"."isDone" AND "JobRun"."createdAt" < now() - interval '10 minutes'
    RETURNING "id"`;
  if (!mine.length) return false;
  try {
    await job();
  } catch (err) {
    console.error(`[Jobs] ${key} failed:`, err.message);
    await prisma.jobRun.deleteMany({ where: { id: key } });
    return false;
  }
  await prisma.jobRun.update({ where: { id: key }, data: { isDone: true } });
  return true;
}

// ── Daily ────────────────────────────────────────────────────────────────────

/** What is left to pay on a credit card: three days before it is due, and again the day before. */
async function remindCards(user, today, bills) {
  for (const card of await cardsToPay(user, bills, today)) {
    const stage = cardStage(card, today);
    if (!stage) continue;
    const { dueOn } = card.statement;
    const key = name => `card:${card.id}:${dueOn}:${name}`;
    // The first one may still be waiting.
    if (stage === 'last') await prisma.notice.deleteMany({ where: { userId: user.id, dedupeKey: key('soon'), sentAt: null } });
    await queueNotice(user, { kind: 'bill', dedupeKey: key(stage), ...cardReminder(user, card, today), expiresAt: fromYmd(addDays(dueOn, 1)) });
  }
}

async function remindBills(user, today) {
  const bills = await listRecurring(user);

  // Bills that log themselves, including days the service was down.
  for (const { bill: { id }, date } of dueBetween(bills.filter(b => b.autoLog), addDays(today, -30), addDays(today, 1))) {
    const bill = await ownRecurring(user, id); // the payment before this one changed it
    if (!bill.active || toYmd(bill.nextDue) > date) continue; // they were faster
    // Once for each date: who deletes such a payment does not want it back the next day.
    await once(`bill:${bill.id}:${date}:logged`, async () => {
      const amount = toPay(bill);
      if (!(await payCardBill(user, bill, { date, due: date }))) {
        await createEntry(user, {
          type: bill.type, amount, currency: bill.currency, merchant: bill.merchant,
          category: bill.category, categoryIsExplicit: true, paymentMethod: bill.paymentMethod, date,
        }, { source: 'recurring', today, bill, due: date });
      }
      await queueNotice(user, {
        kind: 'bill', dedupeKey: `logged:${bill.id}:${date}`, expiresAt: fromYmd(addDays(today, 7)),
        body: `🔁 Logged ${bill.merchant}: ${formatMoney(amount, bill.currency)}`,
      });
    });
  }

  if (!user.reminders) return;
  await remindCards(user, today, bills);

  // One reminder per due date: the day before, or later when that was not possible.
  const due = dueSoon(bills, today).map(d => ({ ...d, id: `bill:${d.bill.id}:${d.date}` }));
  const told = await prisma.jobRun.findMany({ where: { id: { in: due.map(d => d.id) } }, select: { id: true } });
  const fresh = due.filter(d => !told.some(t => t.id === d.id)).filter((d, i, all) => all.findIndex(o => o.bill.id === d.bill.id) === i); // the next date gets its own reminder
  if (!fresh.length) return;
  await queueNotice(user, {
    kind: 'bill', dedupeKey: `bills:${today}`, ...billReminder(fresh, today), expiresAt: fromYmd(addDays([today, fresh.at(-1).date].sort().pop(), 4)),
  }, [prisma.jobRun.createMany({ data: fresh.map(d => ({ id: d.id, isDone: true })), skipDuplicates: true })]);
}

/** Warranties that end in 30 days or a week, and return dates 3 days ahead. */
async function remindDates(user, today) {
  if (!user.reminders) return;
  const soon = await prisma.receipt.findMany({
    where: {
      userId: user.id,
      OR: [
        { warrantyUntil: { in: [fromYmd(addDays(today, 30)), fromYmd(addDays(today, 7))] } },
        { returnBy: { in: [fromYmd(addDays(today, 3)), fromYmd(addDays(today, 1))] } },
      ],
    },
  });
  for (const e of soon) {
    const isReturn = e.returnBy && toYmd(e.returnBy) >= today && toYmd(e.returnBy) <= addDays(today, 3);
    const until = toYmd(isReturn ? e.returnBy : e.warrantyUntil);
    await queueNotice(user, {
      kind: 'warranty',
      dedupeKey: `${isReturn ? 'return' : 'warranty'}:${e.id}:${today}`,
      body: isReturn
        ? `↩️ Last day to return *${e.merchant}* (${formatMoney(e.total, e.currency)}): ${formatDay(until, { today, weekday: true })}`
        : `🛠️ The warranty on *${e.merchant}* (${formatMoney(e.total, e.currency)}, ${formatDay(e.date)}) ends on ${formatDay(until)}`,
      expiresAt: fromYmd(addDays(until, 1)),
    });
  }
}

// ── Summaries ────────────────────────────────────────────────────────────────

const change = (now, before) => {
  if (!(before > 0)) return '';
  const percent = Math.round((now - before) / before * 100);
  if (percent === 0) return ' (same as before)';
  return ` (${percent > 0 ? '▲' : '▼'} ${Math.abs(percent)}%)`;
};

/** What the whole household spent, or null for someone on their own. */
const sharedSpending = async (user, range) => (user.householdId ? totals(await loadEntries(user, { ...range, view: 'home' })).spent : null);

async function weeklySummary(user, today) {
  const start = addDays(weekStart(today), -7);
  const end = weekStart(today);
  const week = { start: fromYmd(start), end: fromYmd(end) };
  const [entries, before, together, budgets, bills, custom, review] = await Promise.all([
    loadEntries(user, { ...week, view: 'me' }),
    loadEntries(user, { start: fromYmd(addDays(start, -7)), end: fromYmd(start), view: 'me' }),
    sharedSpending(user, week),
    budgetStatus(user, today),
    listRecurring(user),
    customCategories(user.id),
    prisma.receipt.count({ where: { userId: user.id, needsReview: true } }),
  ]);
  if (!entries.length && !before.length && !together) return null; // nothing to say
  const money = n => formatMoney(n, user.currency, { decimals: 0 });
  const now = totals(entries);
  const due = dueBetween(bills.filter(b => b.type === 'expense'), today, addDays(today, 7));
  const cards = (await cardsToPay(user, bills, today)).filter(c => c.statement.dueOn < addDays(today, 7));
  const tight = budgets.filter(b => b.percent >= 80);
  return [
    `📊 *Your week* (${formatDay(start, { today })} – ${formatDay(addDays(end, -1), { today })})`,
    `Spent: *${money(now.spent)}*${change(now.spent, totals(before).spent)}${now.income ? `\nReceived: ${money(now.income)}` : ''}${together ? `\n👪 Household together: ${money(together)}` : ''}`,
    byCategory(entries).slice(0, 4).map(c => `${categoryEmoji(c.key, custom)} ${c.label}: ${money(c.total)}`).join('\n'),
    tight.length && tight.slice(0, 3).map(b => describeBudget(b, user.currency, custom)).join('\n'),
    due.length + cards.length > 0 && `🔔 *Due this week*\n${[
      ...cards.map(({ name, statement: { left, dueOn, isLate } }) => `💳 ${name}: ${formatMoney(left, user.currency)} (${isLate ? 'was due' : 'due'} ${formatDay(dueOn, { today, weekday: true })})`),
      ...due.slice(0, 5).map(d => billLine(d, today)),
    ].join('\n')}`,
    review && `🔎 ${review} ${review === 1 ? 'entry needs' : 'entries need'} a check. Send *review*.`,
    '_Send *stop summary* to switch this off._',
  ].filter(Boolean).join('\n\n');
}

async function monthlySummary(user, today) {
  const [year, month] = addMonths(`${today.slice(0, 7)}-01`, -1).split('-').map(Number);
  const range = monthRange(year, month);
  const before = previousPeriod(range, 'month', today);
  const [entries, earlier, together, budgets, custom] = await Promise.all([
    loadEntries(user, { ...range, view: 'me' }),
    loadEntries(user, { start: before.start, end: before.end, view: 'me' }),
    sharedSpending(user, range),
    budgetStatus(user, today, toYmd(range.start).slice(0, 7)),
    customCategories(user.id),
  ]);
  if (!entries.length && !together) return null;
  const money = n => formatMoney(n, user.currency, { decimals: 0 });
  const now = totals(entries);
  const kept = budgets.filter(b => b.percent <= 100).length;
  const [largest] = purchases(entries.filter(e => e.type === 'expense' && !e.recurringId)).sort((a, b) => costOf(b) - costOf(a)); // the rent is no news
  return [
    `🗓️ *${formatDay(range.start).split(' ').slice(1).join(' ')} in short*`,
    `Spent: *${money(now.spent)}*${change(now.spent, totals(earlier).spent)}${now.income ? `\nReceived: ${money(now.income)}\n${now.net >= 0 ? `Kept: ${money(now.net)}` : `Short: ${money(-now.net)}`}` : ''}${together ? `\n👪 Household together: ${money(together)}` : ''}`,
    byCategory(entries).slice(0, 5).map(c => `${categoryEmoji(c.key, custom)} ${c.label}: ${money(c.total)} (${c.share}%)`).join('\n'),
    largest && `Biggest: ${largest.merchant}, ${money(costOf(largest))}`,
    budgets.length && `🎯 ${kept} of ${budgets.length} budgets kept`,
    'Send *report last month* for the full PDF.',
  ].filter(Boolean).join('\n\n');
}

/** Ask once about an expense that seems to repeat. */
async function offerRecurring(user, today) {
  const [found] = await suggestRecurring(user, today);
  if (!found) return;
  await queueNotice(user, {
    kind: 'bill',
    dedupeKey: `suggest:${found.key}`,
    body: `🔁 *${found.merchant}* (${formatMoney(found.amount, found.currency)}) looks like a bill that comes ${rhythm(found)}. Shall I keep track of it and remind you?`,
    buttons: [
      { id: `suggest:yes:${found.key}`, title: '✅ Track it' },
      { id: `suggest:no:${found.key}`, title: 'No thanks' },
    ],
    expiresAt: fromYmd(addDays(today, 14)),
  });
}

// ── Clean-up ─────────────────────────────────────────────────────────────────

export async function cleanUp(now = new Date()) {
  const ago = days => new Date(now - days * 86_400_000);
  const today = toYmd(now);
  await eraseRemoved({ createdAt: { lt: ago(KEPT_DAYS) } });
  await prisma.$transaction([
    prisma.processedMessage.deleteMany({ where: { createdAt: { lt: ago(14) } } }), // Meta retries for up to 7 days
    prisma.messageRef.deleteMany({ where: { createdAt: { lt: ago(90) } } }),
    prisma.session.deleteMany({ where: { updatedAt: { lt: ago(2) } } }),
    prisma.notice.deleteMany({ where: { createdAt: { lt: ago(120) } } }),
    prisma.jobRun.deleteMany({ where: { createdAt: { lt: ago(400) } } }),
    prisma.usageDaily.deleteMany({ where: { date: { lt: addMonths(today, -13).slice(0, 7) } } }),
    prisma.household.deleteMany({ where: { members: { none: {} }, createdAt: { lt: ago(1) } } }), // the last two left at the same moment
  ]);
}

// ── Entry point ──────────────────────────────────────────────────────────────

async function runFor(user, now) {
  const today = todayIn(user.timezone, now);
  const hour = hourIn(user.timezone, now);
  if (hour >= MORNING) {
    await once(`day:${user.id}:${today}`, async () => {
      await remindBills(user, today);
      await remindDates(user, today);
    });
  }
  const monday = weekStart(today);
  // Until Wednesday, in case the service was down on Monday.
  if (user.summaries && (today > monday || hour >= SUMMARY_HOUR) && today <= addDays(monday, 2)) {
    await once(`week:${user.id}:${monday}`, async () => {
      const body = await weeklySummary(user, today);
      if (body) await queueNotice(user, { kind: 'weekly', dedupeKey: `weekly:${monday}`, body, expiresAt: fromYmd(addDays(monday, 6)) });
      await offerRecurring(user, today);
    });
  }
  if (user.summaries && Number(today.slice(8)) <= 3 && hour >= SUMMARY_HOUR) {
    await once(`month:${user.id}:${today.slice(0, 7)}`, async () => {
      const body = await monthlySummary(user, today);
      if (body) await queueNotice(user, { kind: 'monthly', dedupeKey: `monthly:${today.slice(0, 7)}`, body, expiresAt: fromYmd(`${today.slice(0, 7)}-15`) });
    });
  }
  await deliverNotices(user, { now });
}

/** Tell everyone once when the month's messages are nearly used up. */
async function announceQuiet(users, now) {
  const month = toYmd(now).slice(0, 7);
  if (await sentThisMonth() < settings.messagesPerMonth * 0.9) return;
  await once(`quiet:${month}`, async () => {
    for (const user of users) {
      await queueNotice(user, {
        kind: 'quota', dedupeKey: `quiet:${month}`, expiresAt: fromYmd(addMonths(`${month}-01`, 1)),
        body: "🤫 This month's free WhatsApp replies are nearly used up. I keep saving everything you send, but may stop answering until the 1st. Your dashboard always works.",
      });
    }
  });
}

async function runAll(now) {
  await once(`daily:${toYmd(now)}`, async () => {
    await cleanUp(now);
    await repairExchangeRates();
  });
  const users = await prisma.user.findMany({ where: { status: 'active' } });
  await announceQuiet(users, now);
  for (const user of users) {
    // One person's trouble is not everyone's.
    await answering(() => runFor(user, now)).catch(err => console.error(`[Jobs] ${user.id} failed:`, err.message));
  }
}

let running = null;

/** Do whatever is due now. Safe to call as often as you like: a call during a run joins it. */
export function runDueJobs(now = new Date()) {
  running ||= runAll(now)
    .catch(err => console.error('[Jobs] Run failed:', err.message))
    .finally(() => { running = null; });
  return running;
}

/** The run that is going on, if any, to wait for before stopping. */
export const currentRun = () => running;

/** Run jobs every few minutes for as long as the service is up. */
export function startScheduler() {
  const timer = setInterval(() => runDueJobs(), Math.max(1, settings.keepAliveMinutes || 5) * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
