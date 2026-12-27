// "Undo" takes back what the last message did, whatever that was. Each action
// leaves a note on how to reverse it (ctx.done). Without a note we ask first,
// because guessing could delete something that was right.

import { UserError } from '../utils/errors.js';
import { formatMoney } from '../utils/money.js';
import { formatDay, toYmd } from '../utils/dates.js';
import { cut } from '../utils/text.js';
import { categoryEmoji, categoryLabel } from '../config/categories.js';
import { removeBudget, setBudget } from '../services/budgets.js';
import { deleteAccount, deleteTransfer, listAccounts, restoreBalance, updateAccount, withCards } from '../services/accounts.js';
import { removeCategory } from '../services/categories.js';
import { claimEntry, deleteDebt, dropShares, restoreDebts, restoreShares, sharesOf } from '../services/debts.js';
import { deleteEntry, deleteTogether, latestEntry, updateEntry } from '../services/expenses.js';
import { contribute, deleteGoal } from '../services/goals.js';
import { joinParts, slipParts } from '../services/parts.js';
import { rhythm, toPay } from '../services/recurring.js';
import { reopenWith, takeBackPayment } from '../services/repayments.js';
import { bringBack } from '../services/restore.js';
import { deleteRule, learnRule } from '../services/rules.js';
import { deleteTrip } from '../services/trips.js';
import { updateUser } from '../services/userService.js';
import { saysUndo } from './corrections.js';
import { accountLine, asSlip, cardLines, dividedCard, entryButtons, entryCard, entryLine, owedText, plural } from './messages.js';

const SHOWN = 10; // of what comes back at once

/** The earlier values of whatever changed, in the form updateEntry() takes. */
export function restorePatch(before, after) {
  const day = date => (date ? toYmd(date) : null);
  const read = e => ({
    type: e.type, merchant: e.merchant, total: e.total, currency: e.currency, date: day(e.date), category: e.category,
    paymentMethod: e.paymentMethod, accountId: e.accountId, note: e.note, tags: e.tags, tip: e.tip, isBusiness: e.isBusiness, taxCategory: e.taxCategory,
    warrantyUntil: day(e.warrantyUntil), returnBy: day(e.returnBy), isPrivate: !e.householdId,
    items: e.items?.map(({ name, quantity, unitPrice, total, category }) => ({ name, quantity, unitPrice, total, category })),
  });
  const now = read(after);
  return Object.fromEntries(Object.entries(read(before)).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(now[key])));
}

/** @param {import('../services/expenses.js').Deleted} removed @returns {string|null} null when there was nothing */
function removedText(ctx, { entries, moved, bills: { gone = [], changed = [], open = [] } = {} }) {
  const moves = moved > 0 && `${plural(moved, 'transfer')} between your accounts`;
  const what = !entries.length ? moves && `🗑️ Removed ${moves}.`
    : entries.length === 1 && !moves ? `🗑️ Removed: ${entryLine(entries[0], ctx.user, ctx.today, ctx.custom)}`
      : `🗑️ Removed ${plural(entries.length, 'entry', 'entries')}, ${formatMoney(entries.reduce((n, e) => n + e.homeTotal, 0), ctx.user.currency)} in total${moves ? `, and ${moves}` : ''}.`;
  const byItself = b => b.autoLog && entries.some(e => e.recurringId === b.id && e.source === 'recurring');
  return [
    what, ...changed.map(b => `↩️ ${b.merchant} is back as it was.`), ...gone.map(b => `↩️ ${b.merchant} is no longer tracked.`),
    ...open.map(b => `🔁 ${b.merchant} is due on ${formatDay(b.nextDue, { today: ctx.today })} again${b.paidSoFar > 0 ? `, with ${formatMoney(toPay(b), b.currency)} to go` : ''}.${
      byItself(b) ? ' I won\'t log this one by myself again, so tell me when you paid it.' : ''}`),
  ].filter(Boolean).join('\n') || null;
}

const backButton = kept => (kept ? [{ id: `back:${kept}`, title: '↩️ Bring it back' }] : undefined);

/** Say what was removed. "Undo" brings it back, and so does the button. */
export async function replyRemoved(ctx, removed, text = removedText(ctx, removed) || 'That is no longer there.') {
  const messageId = await ctx.reply(text, backButton(removed.kept));
  await (removed.kept ? ctx.done('removed', { kept: removed.kept, messageId }) : ctx.done('final'));
}

/** What was undone on a bill is done again. */
function changedAgain({ before, merchant, amount, currency, active, autoLog, nextDue, ...bill }, today) {
  if (!active) return `🛑 ${merchant} is off your list again.`;
  if (autoLog !== before.autoLog) return autoLog ? `🤖 I log ${merchant} by myself again.` : `🔔 I remind you about ${merchant} again.`;
  return `🔁 ${merchant} is changed again: ${formatMoney(amount, currency)} ${rhythm(bill)}, next one ${formatDay(nextDue, { today })}.`;
}

/**
 * What was deleted comes back.
 * @returns {Promise<Result|null>} null when it is gone for good
 */
async function broughtBack(ctx, kept) {
  const { user, today, custom } = ctx;
  const back = await bringBack(user, kept).catch(err => { if (isGone(err)) return null; throw err; });
  if (!back) return null;
  const { entries, moved, batchId, bills, changed, same, goal, category, trip, account } = back;
  if (account) {
    const itself = (await listAccounts(user)).find(a => a.id === account.id);
    return { note: { kind: 'balance', id: account.id }, text: `↩️ *Back again*\n${accountLine(itself, user.currency)}` };
  }
  if (goal) return { note: { kind: 'goal', id: goal.id }, text: `↩️ The goal *${goal.name}* is back, with ${formatMoney(goal.saved, user.currency, { decimals: 0 })} of ${formatMoney(goal.target, user.currency, { decimals: 0 })} saved.` };
  if (category) return { note: { kind: 'category', key: category.name }, text: `↩️ *${categoryLabel(category.name)}* is back, and so is what was in it.` };
  if (trip) return { note: { kind: 'trip', id: trip.id }, text: `↩️ The trip${trip.destination ? ` to ${trip.destination}` : ''} is back: ${trip.km} km.` };
  const isPaid = entries.length + moved > 0;
  const billLines = [
    ...bills.map(b => `🔁 ${b.merchant} is on your list of bills again.`),
    ...changed.map(b => (isPaid ? `🔁 Counts as your ${b.merchant} bill again.${b.active ? ` Next one: ${formatDay(b.nextDue, { today })}.` : ''}` : changedAgain(b, today))),
    ...same.map(b => `🔁 ${b.merchant} changed since then, so I left it as it is now.`),
  ].join('\n');
  const added = bills.map(({ id }) => ({ id }));
  if (!isPaid) {
    const again = [...added, ...changed.map(({ id, before }) => ({ id, before }))];
    return { note: again.length ? { kind: 'bills', bills: again } : { kind: 'undone' }, text: billLines || '👍 That is how it is already.' };
  }
  const note = { kind: 'back', ...(moved ? { batchId } : { ids: entries.map(e => e.id) }), ...(entries.length === 1 && { about: entries[0].id }), bills: added };
  if (entries.length === 1 && !moved) {
    const open = (await sharesOf(user, entries[0].id)).filter(d => !d.settledAt && !d.isClaim);
    const owed = open.length && `🤝 ${owedText(open, user.currency).replace(/^./, c => c.toUpperCase())} again.`;
    return { note, entries, buttons: entryButtons(entries[0]).slice(1), text: [entryCard(entries[0], { user, today, custom, title: '↩️ *Back again*' }), owed, billLines].filter(Boolean).join('\n\n') };
  }
  const lines = [
    `↩️ *Back again*${entries.length ? `: ${plural(entries.length, 'entry', 'entries')}, ${formatMoney(entries.reduce((n, e) => n + e.homeTotal, 0), user.currency)} in total` : ''}`,
    ...entries.slice(0, SHOWN).map(e => entryLine(e, user, today, custom)), entries.length > SHOWN && `… and ${entries.length - SHOWN} more`,
    moved && `🔁 ${plural(moved, 'transfer')} between your accounts`,
  ].filter(Boolean).join('\n');
  return { note, entries, text: [lines, billLines].filter(Boolean).join('\n\n') };
}

/** Say what came of it, and note how to take that back again. */
async function answer(ctx, { text, note, entries = [], kept, buttons = backButton(kept) }) {
  const messageId = await ctx.reply(text, buttons);
  await Promise.all([ctx.remember(messageId, entries), ctx.done(note.kind, { ...note, messageId })]);
}

/**
 * Put back what was deleted, and show it.
 * @param {string|null} [kept] - as the service gave it; otherwise what went last
 */
export async function replyBack(ctx, kept = null) {
  const back = await broughtBack(ctx, kept);
  await (back ? answer(ctx, back) : ctx.reply("There is nothing left of that to bring back. I keep what you delete for 7 days. Send *recent* to see what is there now."));
}

/** Take back what one message added. Bills are noted as { id }, plus the earlier row in `before` when the bill already existed. */
async function removeTogether(ctx, what) {
  const removed = await deleteTogether(ctx.user, what);
  const text = removedText(ctx, removed);
  return text && { text, kept: removed.kept };
}

/** The money that moved along with an action. Someone may have removed it on the dashboard. */
async function dropTransfer(user, id) {
  if (id) await deleteTransfer(user, id).catch(err => { if (err.code !== 'NOT_FOUND') throw err; });
}

const isGone = err => err instanceof UserError && err.code === 'NOT_FOUND';

/**
 * @typedef {Object} Result - of taking something back
 * @property {string} text - what to say about it
 * @property {string} [kept] - what was deleted for it, and can come back
 * @property {Object} [note] - what "undo" does next, when that is known
 * @property {Object[]} [entries] - what the message shows
 * @property {Object[]} [buttons]
 */

/**
 * One entry again of a slip that was divided.
 * @param {{ id: string, parts: string[]|null, before?: Object|null }} note - parts: only these; before: what the entry itself was
 */
export async function putTogether(ctx, { id, parts, before }) {
  const { user, today, custom } = ctx;
  const joined = await joinParts(user, id, parts);
  const entry = before ? (await updateEntry(user, id, before, { learn: false, today })).entry : joined;
  return `↩️ Together again.\n${entryLine(entry, user, today, custom)}`;
}

/** Bills that were added one after the other are taken back in one step. */
const inOneStep = notes => notes.reduce((list, note) => {
  const before = list.at(-1);
  const isNext = note.kind === 'bills' && before?.kind === 'bills' && !note.bills.some(b => before.bills.some(other => other.id === b.id));
  return isNext ? [...list.slice(0, -1), { ...before, bills: [...note.bills, ...before.bills] }] : [...list, note];
}, []);

// How to reverse each kind of action. Gives a Result, or only its text; nothing when it is gone already.
const REVERSE = {
  entries: (ctx, { batchId, bills }) => removeTogether(ctx, { batchId, bills }),
  bills: (ctx, { bills }) => removeTogether(ctx, { bills }),
  /** What was deleted comes back... */
  removed: (ctx, { kept }) => broughtBack(ctx, kept),
  undone: (ctx, { kept }) => (kept ? broughtBack(ctx, kept) : null),
  /** ...and goes again. */
  back: (ctx, { ids, batchId, bills }) => removeTogether(ctx, { ids, batchId, bills }),
  async change(ctx, { id, before, rule, shares, transfer }, { isOneOfMany } = {}) {
    const { user, today, custom } = ctx;
    const { entry } = await updateEntry(user, id, before, { learn: false, today });
    await dropTransfer(user, transfer);
    if (shares) Object.assign(entry, await restoreShares(user, id, shares));
    if (rule?.previous) await learnRule(user.id, entry.merchant, rule.previous);
    else if (rule) await deleteRule(user.id, rule.id);
    if (isOneOfMany) return `↩️ ${entryLine(entry, user, today, custom)}`;
    const parts = entry.slipId === id ? await slipParts(user, entry) : undefined;
    return entryCard(entry, { user, today, custom, parts, title: '↩️ *Changed back*' });
  },
  async split(ctx, { id, before }) {
    if (before) return restoreShares(ctx.user, id, before).then(() => '↩️ It is shared the way it was before.');
    return (await dropShares(ctx.user, id, { isClaim: false })).length ? '↩️ No longer split. Nobody owes you for it.' : null;
  },
  /** What everybody pays back of each part of a slip. */
  async shares(ctx, { parts }) {
    for (const { id, debts } of parts) await restoreShares(ctx.user, id, debts);
    return '';
  },
  async claim(ctx, { id, before }) {
    if (before) {
      const { person, amount } = await claimEntry(ctx.user, id, before);
      return `↩️ Back to what it was: ${person} pays back ${formatMoney(amount, ctx.user.currency)}.`;
    }
    return (await dropShares(ctx.user, id, { isClaim: true })).length ? '↩️ No longer claimed. It counts as your own spending again.' : null;
  },
  parts: putTogether,
  async balance(ctx, { id, before }) {
    if (!before) {
      const { name, kept } = await deleteAccount(ctx.user, id);
      return { text: `↩️ Removed the account ${name}.`, kept };
    }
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
  async settle(ctx, { person, undo, payment, transfers, bills }) {
    if (payment) await takeBackPayment(ctx.user, { ...payment, person });
    if (undo) await reopenWith(ctx.user, undo);
    for (const id of transfers) await dropTransfer(ctx.user, id);
    if (bills) await deleteTogether(ctx.user, { bills }); // the reminder is as it was
    return `↩️ Open again with ${person}. Send *owed* to see the list.`;
  },
  async 'written-off'(ctx, { person, rows }) {
    await restoreDebts(ctx.user, rows);
    return `↩️ Back on the list with ${person}. Send *owed* to see it.`;
  },
  /** Everything one message did, the last thing first. */
  async several(ctx, { list, about }) {
    let lines = [];
    for (const { kind, isSilent, ...data } of inOneStep([...list].reverse())) {
      const result = await REVERSE[kind](ctx, data, { isOneOfMany: true }).catch(err => { if (isGone(err)) return null; throw err; });
      lines.unshift({ kind, text: isSilent ? null : result?.text ?? result });
    }
    // The parts of one slip are shown together.
    const [slip, ...parts] = about ? await slipParts(ctx.user, { slipId: about }) : [];
    if (parts.length) lines = [{ text: `↩️ *Changed back*\n${dividedCard(slip, parts, ctx)}` }, ...lines.filter(({ kind }) => kind !== 'change')];
    // What is in an account changed again with each thing that was taken back after it.
    const ids = new Set(list.filter(({ kind, before }) => kind === 'balance' && before).map(({ id }) => id));
    const accounts = ids.size ? (await listAccounts(ctx.user)).filter(a => ids.has(a.id)) : [];
    const old = accounts.map(a => accountLine(a, ctx.user.currency).split(':')[0]);
    const texts = lines.map(({ text }) => text).filter(Boolean).join('\n').split('\n').filter(line => !old.some(name => line.startsWith(`${name}:`)));
    return [...new Set(texts), ...accounts.map(a => accountLine(a, ctx.user.currency))].join('\n') || null;
  },
  async goal(ctx, { id }) {
    const { name, kept } = await deleteGoal(ctx.user, id);
    return { text: `↩️ Removed the goal ${name}.`, kept };
  },
  async category(ctx, { key }) {
    const removed = await removeCategory(ctx.user.id, key);
    return removed && { text: `↩️ Removed the category ${categoryLabel(key)}.`, kept: removed.kept };
  },
  async rule(ctx, { merchant, category }) {
    await learnRule(ctx.user.id, merchant, category);
    return `↩️ *${merchant}* is always ${categoryLabel(category)} again.`;
  },
  async settings(ctx, { before }) {
    await updateUser(ctx.user, before);
    if (!('monthlyIncome' in before)) return '↩️ Set back to what it was.';
    return `↩️ Your monthly income is ${before.monthlyIncome ? `back at ${formatMoney(before.monthlyIncome, ctx.user.currency, { decimals: 0 })}` : 'not set any more'}.`;
  },
  async saving(ctx, { id, amount }) {
    const goal = await contribute(ctx.user, id, -amount);
    return `↩️ Taken back. ${goal.name} stands at ${formatMoney(goal.saved, ctx.user.currency, { decimals: 0 })}.`;
  },
  async budget(ctx, { id, before, others = [] }) {
    for (const one of [{ id, before }, ...others]) await (one.before ? setBudget(ctx.user, one.before) : removeBudget(ctx.user, one.id));
    if (others.length) return `↩️ Those ${others.length + 1} budgets are as they were before.`;
    return before ? `↩️ The budget is back at ${formatMoney(before.amount, ctx.user.currency, { decimals: 0 })}.` : '↩️ Budget removed.';
  },
  trip: async (ctx, { id }) => ({ text: '↩️ Trip removed.', kept: (await deleteTrip(ctx.user, id)).kept }),
  // Things that cannot be brought back, so "undo" does not touch something else.
  final: (_ctx, { text }) => text || "I can't bring that back. Please add it again.",
};

/**
 * Reverse a noted action.
 * @param {{ quiet?: boolean, isDelete?: boolean }} [options] - quiet: say nothing, and return whether it worked;
 *   isDelete: they said "delete that", so a following "undo" brings it back
 */
export async function reverse(ctx, { kind, ...data }, { quiet = false, isDelete = false } = {}) {
  let result = null;
  try {
    result = await REVERSE[kind]?.(ctx, data);
  } catch (err) {
    if (!isGone(err)) throw err;
  }
  if (quiet) return Boolean(result);
  if (!result) await ctx.reply('That is no longer there.');
  else {
    // Another "undo" is about what came before it. "Undo undo" does it again, and so does the button.
    const { text = result, kept, note = isDelete && kept ? { kind: 'removed', kept } : { kind: 'undone', kept, said: data.said, ...(kind !== 'back' && { about: data.about }), ...(kind === 'several' && { ids: data.ids }) }, ...rest } = result;
    await answer(ctx, { text, note, kept, ...rest });
  }
  return true;
}

/** Whether "undo" has something to take back. */
export const isReversible = note => Boolean(note) && !['failed', 'asked', 'undone', 'removed', 'final'].includes(note.kind);

/**
 * Before a corrected message is read, what the first one did goes.
 * @returns {Promise<boolean>} false when that is not there any more
 */
export async function makeWay(ctx, note) {
  if (!(await reverse(ctx, note, { quiet: true }))) return false;
  Object.assign(ctx, { last: null, was: note.said });
  return true;
}

/**
 * "I owe Kim 250", "it was 80", "undo": then it is 250 again, and not nothing.
 * @returns {Promise<string|null>} what they said before the correction, to read again. Null when nothing was corrected
 */
export async function beforeCorrection(ctx, note, text) {
  if (!note.was || !saysUndo(text) || !(await reverse(ctx, note, { quiet: true }))) return null;
  Object.assign(ctx, { last: null, prefix: '↩️ *Back to how it was*' });
  return note.was;
}

/** Someone said "undo" (or "delete that") straight after an action. */
export async function undoLast(ctx, note, text) {
  const isDelete = !saysUndo(text);
  // Nothing came of the last message, or that one took something away, and they want something else to go as well.
  if (['failed', 'asked', 'undone'].includes(note.kind) || (note.kind === 'removed' && isDelete)) return askWhatToUndo(ctx);
  // "Delete that" after a change means the expense, not the change. Of a slip that was divided: all of it, or a part?
  if (isDelete && note.about && ['change', 'parts', 'several'].includes(note.kind)) {
    const [slip, ...parts] = await slipParts(ctx.user, { slipId: note.about });
    if (parts.length) return askToDelete(ctx, slip);
    if (note.kind === 'change') return replyRemoved(ctx, await deleteEntry(ctx.user, note.about));
  }
  return reverse(ctx, note, { isDelete });
}

/** "Cancel", "that was a mistake", when no question is open: it takes back what was just done, or asks. */
export async function cancel(ctx) {
  const { last } = ctx;
  if (isReversible(last)) return undoLast(ctx, last, 'undo');
  return last?.kind === 'failed' ? ctx.reply('👍 OK, nothing saved.') : askWhatToUndo(ctx);
}

/** No idea what "undo" is about: show the newest expense and ask. */
export async function askWhatToUndo(ctx) {
  const entry = await latestEntry(ctx.user);
  if (!entry) return ctx.reply('There is nothing recent to undo. Reply *undo* to one of my messages to remove an older expense.');
  return askToDelete(ctx, entry, 'Remove');
}

export const MOST_TO_REMOVE = 9; // as many as fit in a button

/** Shows what goes before anything is removed. */
export async function askToRemove(ctx, entries, more = '') {
  const { user, today, custom } = ctx;
  const shown = entries.slice(-MOST_TO_REMOVE);
  await ctx.ask(`Remove these ${shown.length}?\n${shown.map(e => entryLine(asSlip(e), user, today, custom)).join('\n')}${more}`, [
    { id: `these:${shown.map(e => e.id).join(',')}`, title: shown.length === 2 ? '🗑️ Remove both' : `🗑️ Remove all ${shown.length}`, also: '(?:delete|remove|undo|scrap)(?: (?:them|both|all|everything|these|those))?(?: of them)?', isYes: true },
    { id: `ed:${shown.at(-1).id}:delete`, title: 'Only the last one', also: '(?:only )?the last(?: one)?' },
    { id: 'never-mind', title: 'Keep them', also: 'keep(?: (?:them|it|all|everything))?.*', isNo: true },
  ]);
  return true;
}

/** Names and amounts are easily mixed up, so this shows which one it is first. */
export async function askToDelete(ctx, entry, word = 'Delete', more = '') {
  const { user, today, custom } = ctx;
  const parts = entry.slipId ? await slipParts(user, entry) : [];
  const lines = (parts.length ? parts : [entry]).map(e => entryLine(e, user, today, custom)).join('\n');
  const yes = { also: `(?:delete|remove|scrap|drop${word === 'Remove' ? '|undo' : ''})(?: (?:it|that|this|all))?(?: (?:one|of it))?|all(?: of it)?`, isYes: true };
  const instead = { id: `edit:${entry.id}`, title: '✏️ Edit instead' };
  if (parts.length < 2) return ctx.ask(`${word} this one?\n${lines}${more}`, [{ id: `ed:${entry.id}:delete`, title: `🗑️ ${word}`, ...yes }, instead]);
  // A slip that was divided: all of it, or only what was taken out of it.
  const part = parts.find(p => p.id === entry.id && p !== parts[0]) || parts[1];
  return ctx.ask(`${word} all of this slip?\n${lines}${more}`, [
    { id: `these:${entry.slipId}`, title: `🗑️ ${word} all of it`, ...yes },
    { id: `ed:${part.id}:delete`, title: cut(`Only ${categoryEmoji(part.category, custom)} ${formatMoney(part.total, part.currency, { decimals: 0 })}`, 20) }, instead,
  ]);
}
