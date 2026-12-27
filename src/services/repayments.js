// Housemates who pay each other back.
//
// Whoever paid a bill keeps the list, so only they tick off what comes back. Often both of them write the
// same payment down. The second one then completes the note of the first, which is a notice with the key
//   repaid:<who paid>:<amount>:<when>       a question to the one who got it, until they answer or note it themselves
//   got:<who got it>:<amount>:<part>:<when> for the one who paid, and never sent: the other one noted it first.
//                                           <part> is what of it was for expenses that both can see

import prisma from '../db.js';
import { addDays, fromYmd, toYmd, todayIn } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { inTurn } from '../utils/turns.js';
import { moveThroughMain } from './accounts.js';
import { housemateCalled, isCalled, openWithUser, reopenDebts, settleDebt } from './debts.js';
import { getHousehold, memberName } from './household.js';
import { queueNotice } from './notifications.js';

const ASKED_DAYS = 14;
const NOTED_DAYS = 3; // how long the other one has to note the same payment
const daysAgo = days => new Date(Date.now() - days * 86_400_000);
const when = () => Date.now().toString(36);
const add = numbers => round2(numbers.reduce((n, x) => n + x, 0));
const amountIn = notice => Number(notice.dedupeKey.split(':')[2]);

/** Take a question or note away, for only one of those who try. Null when it is gone. */
async function take(where) {
  const notice = await prisma.notice.findFirst({ where, orderBy: { createdAt: 'desc' } });
  const isMine = notice && (await prisma.notice.deleteMany({ where: { id: notice.id } })).count === 1;
  return isMine ? Object.fromEntries(Object.entries(notice).filter(([, value]) => value !== null)) : null;
}
const putBack = notices => prisma.notice.createMany({ data: notices, skipDuplicates: true });

/**
 * What someone owes the others in their household, by what those noted themselves: a share of an
 * expense that everybody there can see.
 * @returns {Promise<{ userId: string, person: string, amount: number, waiting: number, asked: Object[], entries: { amount, note, day, receiptId }[] }[]>}
 *   largest first; `waiting` is what they say they paid of it, which the housemate still has to confirm
 */
export async function owedAtHome(user) {
  const household = user.name ? await getHousehold(user) : null;
  if (!household) return [];
  const [shares, questions] = await Promise.all([
    prisma.debt.findMany({
      where: {
        userId: { not: user.id }, isClaim: false, settledAt: null, amount: { gt: 0 },
        receipt: { householdId: household.id, type: 'expense', homeTotal: { gt: 0 } }, user: { householdId: household.id },
      },
      include: { receipt: { select: { merchant: true, date: true } }, user: { select: { name: true, phone: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    }),
    prisma.notice.findMany({
      where: { userId: { in: household.members.map(m => m.id) }, dedupeKey: { startsWith: `repaid:${user.id}:` }, createdAt: { gte: daysAgo(ASKED_DAYS) } },
    }),
  ]);
  // Of two housemates called Sam, "Sam S" is one, and "Sam" could be either.
  const isMe = ({ person, userId }) => housemateCalled(household.members.filter(m => m.id !== userId), person)?.id === user.id;
  return [...Map.groupBy(shares.filter(isMe), share => share.userId)].map(([userId, list]) => {
    // What was asked before an expense was there is not about that one.
    const asked = questions.filter(q => q.userId === userId && list.some(share => share.createdAt <= q.createdAt));
    const inQuestion = list.filter(share => asked.some(q => share.createdAt <= q.createdAt));
    return {
      userId, person: memberName(list[0].user), amount: add(list.map(share => share.amount)),
      asked, waiting: Math.min(add(asked.map(amountIn)), add(inQuestion.map(share => share.amount))),
      entries: list.map(({ amount, receipt, receiptId }) => ({ amount, note: receipt.merchant, day: toYmd(receipt.date), receiptId })),
    };
  }).sort((a, b) => b.amount - a.amount);
}

/**
 * Someone paid a housemate back what that one noted. That is no spending, but it leaves their main account.
 * The housemate is asked, and ticks it off with one tap.
 * @param {string} who - the name of the housemate, or their id
 * @param {number} [amount] - by default all that is still to be paid
 * @param {{ isAnother?: boolean, how?: Object }} [options] - isAnother: "another 200", so not the payment we know of;
 *   how: from which account and when, see moveThroughMain()
 * @returns {Promise<null | { state: string, person: string, about: string[], paid: number, over: number, transfer: Object|null, undo: Object }>}
 *   null when nothing is open. `state` is "asked", "known" when they said the same before, or "ticked" when the
 *   housemate noted it first; `over` is what was paid on top of what was open; `undo` is for takeBackPayment()
 */
export const repayAtHome = inTurn(async (user, who, amount, { isAnother = false, how } = {}) => {
  const others = ((await getHousehold(user))?.members || []).filter(m => m.id !== user.id && (m.id === who || (m.name && isCalled(m.name, who))));
  if (!others.length) return null;
  const given = amount === undefined || amount === null ? null : round2(Number(amount));
  if (given !== null && !(given > 0)) throw new UserError('Please enter an amount.');
  const open = (await owedAtHome(user)).find(p => others.some(m => m.id === p.userId));
  const pay = (sum, person) => moveThroughMain(user, -sum, `Paid back ${person}`, how);

  const noted = !isAnother && (given || !open) && await take({
    userId: user.id, createdAt: { gte: daysAgo(NOTED_DAYS) }, OR: others.map(m => ({ dedupeKey: { startsWith: `got:${m.id}:${given ? `${given}:` : ''}` } })),
  });
  if (noted) {
    const [, id, , part] = noted.dedupeKey.split(':');
    const person = memberName(others.find(m => m.id === id));
    return { state: 'ticked', person, about: [], paid: Number(part), over: round2(amountIn(noted) - part), transfer: await pay(amountIn(noted), person), undo: { noted } };
  }
  if (!open) return null;

  const { person, waiting } = open;
  const about = [...new Set(open.entries.map(e => e.note))];
  const left = round2(open.amount - waiting);
  const today = todayIn(user.timezone);
  const isRepeated = open.asked.some(q => amountIn(q) === given && todayIn(user.timezone, q.createdAt) === today);
  if (!isAnother && (isRepeated || !left)) return { state: 'known', person, about, paid: isRepeated ? given : waiting, over: 0, transfer: null, undo: {} };

  const sum = given ?? left;
  const paid = Math.min(sum, left);
  const asked = paid > 0 ? `repaid:${user.id}:${paid}:${when()}` : null;
  if (asked) {
    await queueNotice({ id: open.userId }, {
      kind: 'household', dedupeKey: asked, expiresAt: fromYmd(addDays(today, ASKED_DAYS)),
      body: `🤝 *${memberName(user)}* says they paid you back *${formatMoney(paid, user.currency)}*. Did you get it?`,
      buttons: [{ id: asked, title: '✅ Yes, tick it off' }, { id: `un${asked}`, title: '❌ No' }, { id: 'cmd:owed', title: '🤝 Who owes what' }],
    });
  }
  return { state: 'asked', person, about, paid, over: round2(sum - paid), transfer: await pay(sum, person), undo: { asked } };
});

/** They did not pay after all. That is too late once the housemate has ticked it off. */
export const takeBackPayment = inTurn(async (user, { asked, noted, person }) => {
  if (asked && !(await take({ dedupeKey: asked }))) {
    throw new UserError(`${person} has ticked that off, so it stays. If that is wrong, ask ${person} to put it back on the list.`, { status: 409 });
  }
  if (noted) await putBack([noted]);
});

// ── The one who gets it ──────────────────────────────────────────────────────

/** What housemates say they paid back and this person has not confirmed. */
export async function openQuestions(user) {
  const notices = await prisma.notice.findMany({ where: { userId: user.id, dedupeKey: { startsWith: 'repaid:' }, createdAt: { gte: daysAgo(ASKED_DAYS) } }, orderBy: { createdAt: 'asc' } });
  return notices.map(q => ({ id: q.dedupeKey, from: q.dedupeKey.split(':')[1], amount: amountIn(q), day: todayIn(user.timezone, q.createdAt), isSent: Boolean(q.sentAt) }));
}

/** "Did you get it?" "No": whoever said they paid hears about it. @returns {Promise<string|null>} their name. Null when it was answered before */
export const denyPayment = inTurn(async (user, question) => {
  const notice = await take({ userId: user.id, dedupeKey: question });
  const payer = notice && await prisma.user.findUnique({ where: { id: question.split(':')[1] } });
  if (!payer) return null;
  await queueNotice(payer, {
    kind: 'household', dedupeKey: `denied:${notice.id}`, expiresAt: fromYmd(addDays(todayIn(payer.timezone), ASKED_DAYS)),
    body: `🤝 *${memberName(user)}* did not tick off the *${formatMoney(amountIn(notice), user.currency)}* you paid back, so it is still on the list. Best to ask them about it.`,
  });
  return memberName(payer);
});

/**
 * Settle with someone, as settleDebt() does. Nobody is asked any more about a payment that is noted now.
 * @param {{ question?: string, how?: Object }} [options] - question: from openQuestions(), when this is the answer to it;
 *   how: through which account and when, see moveThroughMain()
 * @returns {Promise<null | Object>} what settleDebt() gives, with `undo` for reopenWith(). Null when that question was answered before, or taken back
 */
export const settleWith = inTurn(async (user, person, amount, { question, how } = {}) => {
  const answered = question ? [await take({ userId: user.id, dedupeKey: question })] : [];
  if (question && !answered[0]) return null;
  const result = await settleDebt(user, person, amount, how);
  const { housemate, theyPaid, left, undo } = result;
  if (!housemate || !theyPaid) return { ...result, undo: { ...undo, answered } };

  const sum = round2(result.settled + result.over);
  const asked = question && left ? [] : await prisma.notice.findMany({ where: { userId: user.id, dedupeKey: { startsWith: `repaid:${housemate}:` } }, orderBy: { createdAt: 'asc' } });
  for (const { dedupeKey } of left ? asked.filter(q => amountIn(q) === sum).slice(0, 1) : asked) answered.push(await take({ userId: user.id, dedupeKey }));

  // They may still write it down too. Then it is this payment, and no new spending.
  const known = add(answered.filter(Boolean).map(amountIn));
  const shares = await prisma.debt.findMany({ where: { id: { in: [...undo.ids, undo.added].filter(Boolean) }, isClaim: false, receipt: { householdId: user.householdId, type: 'expense' } } });
  const part = round2(Math.min(sum, add(shares.map(d => d.amount))) - known);
  const noted = part > 0 ? `got:${user.id}:${round2(sum - known)}:${part}:${when()}` : null;
  if (noted) {
    await prisma.notice.create({
      data: { userId: housemate, kind: 'household', dedupeKey: noted, sentAt: new Date(), body: `*${memberName(user)}* noted that you paid back *${formatMoney(sum - known, user.currency)}*.` },
    });
  }
  return { ...result, undo: { ...undo, answered: answered.filter(Boolean), noted } };
});

/** "Did you get it?" "Yes": tick it off. @returns {Promise<null | Object>} as settleWith(). Null too when they owe nothing any more */
export async function confirmPayment(user, question) {
  const [, payer, amount] = question.split(':');
  const open = await openWithUser(user, payer);
  return open?.amount > 0 ? settleWith(user, open.person, amount, { question }) : null;
}

/** Undo settleWith(): it is open again, and so is the question it answered. */
export const reopenWith = inTurn(async (user, { answered = [], noted, ...undo }) => {
  await reopenDebts(user, undo);
  if (noted) await prisma.notice.deleteMany({ where: { dedupeKey: noted } });
  await putBack(answered);
});
