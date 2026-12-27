// "Undo" takes back what the last message did, whatever that was. Each action
// leaves a note on how to reverse it (ctx.done). Without a note we ask first,
// because guessing could delete something that was right.

import { UserError } from '../utils/errors.js';
import { formatMoney } from '../utils/money.js';
import { toYmd } from '../utils/dates.js';
import { removeBudget, setBudget } from '../services/budgets.js';
import { deleteAccount, deleteTransfer, listAccounts, restoreBalance, updateAccount, withCards } from '../services/accounts.js';
import { claimEntry, deleteDebt, dropShares, restoreDebts, restoreShares } from '../services/debts.js';
import { deleteBatch, deleteEntry, latestEntry, updateEntry } from '../services/expenses.js';
import { contribute, deleteGoal } from '../services/goals.js';
import { joinParts } from '../services/parts.js';
import { deleteRecurring, restoreRecurring } from '../services/recurring.js';
import { reopenWith, takeBackPayment } from '../services/repayments.js';
import { deleteRule, learnRule } from '../services/rules.js';
import { deleteTrip } from '../services/trips.js';
import { accountLine, cardLines, entryCard, entryLine, plural } from './messages.js';

/** The earlier values of whatever changed, in the form updateEntry() takes. */
export function restorePatch(before, after) {
  const day = date => (date ? toYmd(date) : null);
  const read = e => ({
    type: e.type, merchant: e.merchant, total: e.total, currency: e.currency, date: day(e.date), category: e.category,
    paymentMethod: e.paymentMethod, accountId: e.accountId, note: e.note, tags: e.tags, tip: e.tip, isBusiness: e.isBusiness, taxCategory: e.taxCategory,
    warrantyUntil: day(e.warrantyUntil), returnBy: day(e.returnBy), isPrivate: !e.householdId,
  });
  const now = read(after);
  return Object.fromEntries(Object.entries(read(before)).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(now[key])));
}

/** @param {{ entries: Object[], moved?: number }} removed - as deleteBatch() gives it. Null when there was nothing. */
export function removedText(ctx, { entries, moved = 0 }) {
  const moves = moved > 0 && `${moved} ${moved === 1 ? 'transfer' : 'transfers'} between your accounts`;
  if (!entries.length) return moves ? `🗑️ Removed ${moves}.` : null;
  return entries.length === 1 && !moves
    ? `🗑️ Removed: ${entryLine(entries[0], ctx.user, ctx.today, ctx.custom)}`
    : `🗑️ Removed ${plural(entries.length, 'entry', 'entries')}, ${formatMoney(entries.reduce((n, e) => n + e.homeTotal, 0), ctx.user.currency)} in total${moves ? `, and ${moves}` : ''}.`;
}

/** Bills are noted as { id }, plus the earlier row in `before` when the bill already existed. */
async function reverseBills(user, bills) {
  const lines = [];
  for (const { id, before } of bills) {
    lines.push(before
      ? `↩️ ${(await restoreRecurring(user, before)).merchant} is back as it was.`
      : `↩️ ${(await deleteRecurring(user, id)).merchant} is no longer tracked.`);
  }
  return lines.join('\n');
}

/** The money that moved along with an action. Someone may have removed it on the dashboard. */
async function dropTransfer(user, id) {
  if (id) await deleteTransfer(user, id).catch(err => { if (err.code !== 'NOT_FOUND') throw err; });
}

const isGone = err => err instanceof UserError && err.code === 'NOT_FOUND';

// How to reverse each kind of action. Returns the reply.
const REVERSE = {
  async entries(ctx, { batchId, bills = [] }) {
    const removed = await deleteBatch(ctx.user, batchId);
    return [removedText(ctx, removed), bills.length && await reverseBills(ctx.user, bills)].filter(Boolean).join('\n') || null;
  },
  async change(ctx, { id, before, rule, shares }) {
    const { user, today, custom } = ctx;
    const { entry } = await updateEntry(user, id, before, { learn: false, today });
    if (shares) Object.assign(entry, await restoreShares(user, id, shares));
    if (rule?.previous) await learnRule(user.id, entry.merchant, rule.previous);
    else if (rule) await deleteRule(user.id, rule.id);
    return entryCard(entry, { user, today, custom, title: '↩️ *Changed back*' });
  },
  bills: (ctx, { bills }) => reverseBills(ctx.user, bills),
  async split(ctx, { id, before }) {
    if (before) return restoreShares(ctx.user, id, before).then(() => '↩️ It is shared the way it was before.');
    return (await dropShares(ctx.user, id, { isClaim: false })).length ? '↩️ No longer split. Nobody owes you for it.' : null;
  },
  async claim(ctx, { id, before }) {
    if (before) {
      const { person, amount } = await claimEntry(ctx.user, id, before);
      return `↩️ Back to what it was: ${person} pays back ${formatMoney(amount, ctx.user.currency)}.`;
    }
    return (await dropShares(ctx.user, id, { isClaim: true })).length ? '↩️ No longer claimed. It counts as your own spending again.' : null;
  },
  async parts(ctx, { id, parts }) {
    return `↩️ Together again.\n${entryLine(await joinParts(ctx.user, id, parts), ctx.user, ctx.today, ctx.custom)}`;
  },
  async balance(ctx, { id, before }) {
    if (!before) return `↩️ Removed the account ${(await deleteAccount(ctx.user, id)).name}.`;
    return `↩️ Back as it was.\n${accountLine(await restoreBalance(ctx.user, before), ctx.user.currency)}`;
  },
  async card(ctx, { id, before }) {
    await updateAccount(ctx.user, id, before);
    const [card] = await withCards((await listAccounts(ctx.user)).filter(a => a.id === id), ctx.today);
    return `↩️ Back as it was.\n${[accountLine(card, ctx.user.currency), ...cardLines(card, ctx)].join('\n   ')}`;
  },
  async transfer(ctx, { id }) {
    const { amount } = await deleteTransfer(ctx.user, id);
    return `↩️ Taken back: ${formatMoney(amount, ctx.user.currency)} did not move.`;
  },
  async debt(ctx, { id, transfer }) {
    await deleteDebt(ctx.user, id);
    await dropTransfer(ctx.user, transfer);
    return '↩️ Taken off the list.';
  },
  async settle(ctx, { person, undo, payment, transfers }) {
    if (payment) await takeBackPayment(ctx.user, { ...payment, person });
    if (undo) await reopenWith(ctx.user, undo);
    for (const id of transfers) await dropTransfer(ctx.user, id);
    return `↩️ Open again with ${person}. Send *owed* to see the list.`;
  },
  async 'written-off'(ctx, { person, rows }) {
    await restoreDebts(ctx.user, rows);
    return `↩️ Back on the list with ${person}. Send *owed* to see it.`;
  },
  /** Everything one message did, the last thing first. */
  async several(ctx, { list }) {
    const lines = [];
    for (const { kind, ...data } of [...list].reverse()) {
      lines.unshift(await REVERSE[kind](ctx, data).catch(err => { if (isGone(err)) return null; throw err; }));
    }
    // What is in an account changed again with each thing that was taken back after it.
    const ids = new Set(list.filter(({ kind, before }) => kind === 'balance' && before).map(({ id }) => id));
    const accounts = ids.size ? (await listAccounts(ctx.user)).filter(a => ids.has(a.id)) : [];
    const old = accounts.map(a => accountLine(a, ctx.user.currency).split(':')[0]);
    const texts = lines.filter(Boolean).join('\n').split('\n').filter(line => !old.some(name => line.startsWith(`${name}:`)));
    return [...new Set(texts), ...accounts.map(a => accountLine(a, ctx.user.currency))].join('\n') || null;
  },
  async goal(ctx, { id }) { return `↩️ Removed the goal ${(await deleteGoal(ctx.user, id)).name}.`; },
  async saving(ctx, { id, amount }) {
    const goal = await contribute(ctx.user, id, -amount);
    return `↩️ Taken back. ${goal.name} stands at ${formatMoney(goal.saved, ctx.user.currency, { decimals: 0 })}.`;
  },
  async budget(ctx, { id, before, others = [] }) {
    for (const one of [{ id, before }, ...others]) await (one.before ? setBudget(ctx.user, one.before) : removeBudget(ctx.user, one.id));
    if (others.length) return `↩️ Those ${others.length + 1} budgets are as they were before.`;
    return before ? `↩️ The budget is back at ${formatMoney(before.amount, ctx.user.currency, { decimals: 0 })}.` : '↩️ Budget removed.';
  },
  async trip(ctx, { id }) { await deleteTrip(ctx.user, id); return '↩️ Trip removed.'; },
  // Things that cannot be brought back, so "undo" does not touch something else.
  final: (_ctx, { text }) => text || "I can't bring that back. Please add it again.",
};

/**
 * Reverse a noted action.
 * @param {{ quiet?: boolean }} [options] - quiet: say nothing, and return whether it worked
 */
export async function reverse(ctx, { kind, ...data }, { quiet = false } = {}) {
  let text = null;
  try {
    text = await REVERSE[kind]?.(ctx, data);
  } catch (err) {
    if (!isGone(err)) throw err;
  }
  if (quiet) return Boolean(text);
  await ctx.reply(text || 'That is no longer there.');
  return true;
}

/** Someone said "undo" (or "delete that") straight after an action. */
export async function undoLast(ctx, note, text) {
  if (note.kind === 'failed') return askWhatToUndo(ctx); // nothing came of the last message
  // "Delete that" after a change means the expense, not the change.
  if (note.kind === 'change' && !/^undo/i.test(text)) {
    await ctx.reply(removedText(ctx, { entries: [await deleteEntry(ctx.user, note.id)] }));
    return ctx.done('final');
  }
  return reverse(ctx, note);
}

/** No idea what "undo" is about: show the newest expense and ask. */
export async function askWhatToUndo(ctx) {
  const entry = await latestEntry(ctx.user);
  if (!entry) return ctx.reply('There is nothing recent to undo. Reply *undo* to one of my messages to remove an older expense.');
  return ctx.reply(`Remove this one?\n${entryLine(entry, ctx.user, ctx.today, ctx.custom)}`, [
    { id: `ed:${entry.id}:delete`, title: '🗑️ Remove' }, { id: `edit:${entry.id}`, title: '✏️ Edit instead' },
  ]);
}
