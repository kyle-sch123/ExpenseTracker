// Reminders of what must be paid: what they say, and whether that still holds by
// the time they can go out. Outside WhatsApp's 24 hours one may wait for days.

import { categoryEmoji } from '../config/categories.js';
import prisma from '../db.js';
import { addDays, diffDays, formatDay, fromYmd, relativeDay, todayIn } from '../utils/dates.js';
import { formatMoney } from '../utils/money.js';
import { listAccounts, withCards } from './accounts.js';
import { openWithUser } from './debts.js';
import { dueBetween, isBillFor, isOnce, listRecurring } from './recurring.js';

// The end of an id tells the bills of one person apart, and lets 27 of them fit in a button.
const short = id => id.slice(-8);
export const MOST_IN_BUTTON = 27;
/** The bills that an "all paid" button is about. */
export const billsInButton = (bills, ids) => bills.filter(b => b.active && ids.map(short).includes(short(b.id)));

// ── Bills ────────────────────────────────────────────────────────────────────

/** Due dates to announce on a day: the ones of tomorrow, and a single payment ("on Friday") on the day itself. */
export const dueSoon = (bills, today) => dueBetween(bills.filter(b => !b.autoLog && b.type === 'expense'), today, addDays(today, 2))
  .filter(d => d.date <= today || !isOnce(d.bill));

// A message can be read days after it was written, so it names the day instead of "tomorrow".
export const billLine = ({ bill, amount, date, overdue }, today) =>
  `${categoryEmoji(bill.category)} ${bill.merchant}: ${formatMoney(amount, bill.currency)} (${overdue ? 'was due' : 'due'} ${formatDay(date, { today, weekday: true })})`;

export function billReminder(due, today) {
  if (due.length > 1) {
    return {
      body: `🔔 *Bills due*\n${due.map(d => billLine(d, today)).join('\n')}`,
      buttons: [
        due.length <= MOST_IN_BUTTON && { id: `bills:paid:${due.map(d => short(d.bill.id)).join(',')}`, title: '✅ All paid' }, { id: 'cmd:bills', title: 'Show bills' },
      ].filter(Boolean),
    };
  }
  const [{ bill, date, amount, overdue }] = due;
  return {
    body: `🔔 *${bill.merchant} ${overdue ? 'was' : 'is'} due on ${formatDay(date, { today, weekday: true })}*\n${formatMoney(amount, bill.currency)}${amount < bill.amount ? ' still to pay' : ''}`,
    buttons: [
      { id: `bill:paid:${bill.id}`, title: '✅ Paid' },
      isOnce(bill) && { id: `bill:day:${bill.id}`, title: '📅 Another day' },
      { id: `bill:skip:${bill.id}`, title: isOnce(bill) ? 'Not needed' : 'Skip this one' },
    ].filter(Boolean),
  };
}

// ── Credit cards ─────────────────────────────────────────────────────────────

/** Credit cards with something to pay by a known day. One that is on the list as a bill is left to that. */
export async function cardsToPay(user, bills, today) {
  const own = (await listAccounts(user)).filter(a => a.kind === 'card' && a.dueDay && !bills.some(b => b.active && isBillFor(b, a)));
  return (await withCards(own, today)).filter(c => c.statement.left > 0 && c.statement.dueOn);
}

export function cardReminder(user, { id, name, statement: { dueOn, left, paid, owed } }, today) {
  return {
    body: `💳 *${name} must be paid by ${formatDay(dueOn, { today, weekday: true })}*\n${formatMoney(left, user.currency)}${paid > 0 ? ` of ${formatMoney(owed, user.currency)}` : ''} still to pay, going by what you logged`,
    buttons: [{ id: `acct:pay:${id}:${left}`, title: '✅ I paid that' }, { id: `cmd:balance ${name}`.slice(0, 200), title: '💳 Show the card' }],
  };
}

const CARD_DAYS = 3; // before its due date a card is announced, and again the day before

/** The stage of a card's reminder on a day: "soon", "last" or null for none. */
export function cardStage({ statement: { dueOn } }, today) {
  const days = diffDays(dueOn, today);
  if (days < 0 || days > CARD_DAYS) return null;
  return days > 1 ? 'soon' : 'last';
}

// ── What a reminder is about ─────────────────────────────────────────────────

/** What is still to pay of a reminder of bills, seen from a day. Null when it holds too many to tell. */
function dueIn(notice, bills, day) {
  const ids = notice.buttons[0].id.split(':')[2]?.split(',');
  if (!ids) return null;
  // A bill can be late and due again: then the message is about the day it names.
  const isNamed = d => notice.body.includes(formatDay(d.date, { today: d.date, weekday: true }));
  return [...Map.groupBy(dueSoon(billsInButton(bills, ids), day), d => d.bill.id).values()].map(dates => dates.find(isNamed) || dates[0]);
}

const ANSWER_DAYS = 3; // after that, "paid" by itself is no longer about a reminder

/**
 * What the reminders of the last days were about, so that "paid" by itself can mean it. The
 * notices themselves tell which messages were reminders, also after a restart.
 * @returns {Promise<{ due: Object[], paid: Object[], sentAt?: Date }>} what is still to pay, as dueBetween() gives it and
 *   each bill once, the bills that were paid since, and when the last of them went out
 */
export async function reminded(user, today, now = new Date()) {
  const sent = await prisma.notice.findMany({
    where: { userId: user.id, kind: 'bill', dedupeKey: { startsWith: 'bills:' }, sentAt: { gte: new Date(now - ANSWER_DAYS * 86_400_000) } },
    orderBy: { sentAt: 'desc' }, take: 5,
  });
  if (!sent.length) return { due: [], paid: [] };
  const bills = await listRecurring(user);
  const all = sent.flatMap(notice => dueIn(notice, bills, [notice.dedupeKey.split(':')[1], today].sort().pop()) || []);
  const due = all.filter((d, i) => all.findIndex(o => o.bill.id === d.bill.id) === i);
  const named = billsInButton(bills, sent.flatMap(notice => notice.buttons[0].id.split(':')[2]?.split(',') || []));
  return { due, paid: named.filter(b => b.lastPaidAt && !due.some(d => d.bill.id === b.id)), sentAt: sent[0].sentAt };
}

// ── Once it can go out ───────────────────────────────────────────────────────

/**
 * A waiting notice as it should read now.
 * @returns {Promise<Object|null>} null when everything in it was paid, or taken off the list
 */
export async function renew(user, notice, today) {
  const [about, key, dueOn] = notice.dedupeKey.split(':');
  if (about === 'card') {
    // Seen from its due date, so that it stays about the same statement.
    const card = (await cardsToPay(user, await listRecurring(user), dueOn)).find(c => c.id === key);
    return card?.statement.dueOn === dueOn ? { ...notice, ...cardReminder(user, card, today) } : null;
  }
  if (about === 'bills') {
    const day = [key, today].sort().pop();
    const due = dueIn(notice, await listRecurring(user), day);
    if (!due) return notice; // too many for one button
    return due.length ? { ...notice, ...billReminder(due, day) } : null;
  }
  if (about === 'repaid') { // see repayments.js
    if (!((await openWithUser(user, key))?.amount > 0)) return null;
    // They noted a payment that the other one did not mention. It may well be this one, with another amount.
    const noted = await prisma.notice.findFirst({
      where: { userId: key, dedupeKey: { startsWith: `got:${user.id}:` }, createdAt: { gte: fromYmd(addDays(today, -3)) } }, orderBy: { createdAt: 'desc' },
    });
    if (!noted) return notice;
    const day = relativeDay(fromYmd(todayIn(user.timezone, noted.createdAt)), today, { inline: true });
    return { ...notice, body: `${notice.body}\n_You noted ${formatMoney(Number(noted.dedupeKey.split(':')[2]), user.currency)} from them already (${day}). Only say yes if this is another payment._` };
  }
  return notice;
}
