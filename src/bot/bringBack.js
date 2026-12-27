// "Bring back lunch", "undo the delete", "redo": what someone removed in the last
// days, or took back just now.

import { categoryLabel } from '../config/categories.js';
import { normalizeMerchant } from '../config/merchants.js';
import { formatMoney } from '../utils/money.js';
import { listOf } from '../utils/text.js';
import { accountKind } from '../services/accounts.js';
import { KEPT_DAYS, listRemoved } from '../services/removed.js';
import { extractAmount } from './quickAdd.js';
import { entryLine } from './messages.js';
import { cancel, isReversible, replyBack } from './undo.js';

const SHOWN = 8;
const RECENT_MS = 30 * 60_000;
const IT = '(?:it|that|this|them|those|these|all of (?:it|them)|the last(?: one)?|last(?: one)?|dit)';
const DELETE = '(?:delete|deleting|deletion|remove|removing|removal|undo|undoing)';

/** What one removal took away, by name, to find it and to show it. */
const namesIn = ({ entries, bills, goal, category, trip, account }) => [
  ...[...entries, ...bills].map(e => e.merchant), goal?.name, category && categoryLabel(category.name), trip?.destination, account?.name,
].filter(Boolean);

/** @returns {Promise<boolean>} false when nothing that was removed is called that */
async function bringNamed(ctx, said) {
  const money = extractAmount(said);
  const key = normalizeMerchant((money ? money.rest : said).replace(/^(?:(?:the|my|that)\s+)+|\s+(?:please|again|one|expense|goal|category|account)$/gi, ''));
  if (!key && !money) return false;
  const found = (await listRemoved(ctx.user)).find(r => (!key || namesIn(r).some(name => normalizeMerchant(name).includes(key)))
    && (!money || r.entries.some(e => e.total === money.amount)));
  if (!found) return false;
  await replyBack(ctx, found.id);
  return true;
}

async function showRemoved(ctx) {
  const removed = await listRemoved(ctx.user, { take: SHOWN });
  if (!removed.length) return ctx.reply(`🗑️ You removed nothing in the last ${KEPT_DAYS} days.`);
  const line = ({ entries, moved, bills, goal, category, trip, account }) => {
    if (account) return `${accountKind(account.kind).emoji} The account ${account.name}`;
    if (goal) return `🐖 The goal ${goal.name}`;
    if (category) return `🏷️ The category ${categoryLabel(category.name)}`;
    if (trip) return `🚗 The trip${trip.destination ? ` to ${trip.destination}` : ''}, ${trip.km} km`;
    if (!entries.length && bills.length) return `🔁 ${bills.length === 1 ? 'The bill' : 'The bills'} ${listOf(bills.map(b => b.merchant))}`;
    if (entries.length === 1) return entryLine(entries[0], ctx.user, ctx.today, ctx.custom);
    const names = [...new Set(entries.map(e => e.merchant))];
    const sum = formatMoney(entries.reduce((n, e) => n + e.homeTotal, 0), ctx.user.currency);
    return entries.length ? `📦 ${entries.length} together, ${sum}: ${listOf(names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names)}` : `🔁 ${moved} between your accounts`;
  };
  const example = namesIn(removed[0])[0];
  return ctx.reply(`🗑️ *Removed in the last ${KEPT_DAYS} days*\n\n${removed.map(line).join('\n')}\n\n_Send *bring back ${example ? example.toLowerCase() : 'it'}* to get one back._`);
}

/** "Never mind", when no question is open. */
const neverMind = ctx => ctx.reply(ctx.last?.kind === 'failed' ? '👍 OK, nothing saved.' : `👍 OK.${isReversible(ctx.last) ? '\n_Send *undo* to take back the last thing you did._' : ''}`);

/** The last removal comes back. When that was a while ago, they may mean something else: then this asks. */
async function bringLast(ctx) {
  const [last] = await listRemoved(ctx.user, { take: 1 });
  if (!last || Date.now() - last.removedAt < RECENT_MS) return replyBack(ctx, last?.id);
  return showRemoved(ctx);
}

/** "Redo", "undo undo", "bring it back" */
const isBack = text => BACK.some(pattern => pattern.test(text));

/**
 * The same, straight after "undo".
 * @param {{ kept?: string, said?: string }} undone - what was taken back
 * @returns {Promise<boolean|string>} false when they want something else; a string is what to read in its place
 */
export async function redo(ctx, { kept, said }, text) {
  if (!isBack(text.replace(/[.!]+$/, ''))) return false;
  if (!kept && said) return said;
  await (kept ? replyBack(ctx, kept) : bringLast(ctx));
  return true;
}

const BACK = [
  new RegExp(`^(?:redo|restore|undelete|un-?remove|undo\\s+undo|(?:undo|reverse|cancel|take\\s+back)\\s+(?:(?:the|that|my|last)\\s+)*${DELETE})(?:\\s+${IT})?(?:\\s+(?:please|again))*$`, 'i'),
  new RegExp(`^(?:(?:oops|sorry|no)[\\s,]+)*i\\s+(?:(?:did\\s*n'?t|did\\s+not)\\s+(?:mean|want)\\s+to\\s+${DELETE}\\s+${IT}|(?:deleted|removed)\\s+${IT}\\s+by\\s+(?:mistake|accident))$`, 'i'),
  new RegExp(`^(?:(?:bring|put|give|get|want)(?:\\s+me)?\\s+(?:back\\s+${IT}|${IT}\\s+back)|(?:bring|sit)\\s+dit\\s+terug)(?:\\s+(?:please|again))*$`, 'i'),
];

export const BACK_COMMANDS = [
  [/^cancel$/i, cancel],
  [/^(?:never\s?mind|nvm|no\s+thanks?|no\s+thank\s+you|leave\s+it|los\s+(?:dit|maar))[.!]*$/i, neverMind],
  ...BACK.map(pattern => [pattern, bringLast]),
  [/^(?:restore|undelete|(?:bring|put|get)\s+back)\s+(.{2,60})$/i, (ctx, m) => bringNamed(ctx, m[1])],
  [/^(?:bring|put|get)\s+(.{2,60}?)\s+back(?:\s+please)?$/i, (ctx, m) => bringNamed(ctx, m[1])],
  [/^(?:(?:show|see|list)\s+)?(?:(?:me|my|the|what)\s+)*(?:(?:recently|last)\s+)?(?:deleted|removed)(?:\s+(?:items?|entries|expenses|ones?|things|stuff))?$|^what\s+did\s+i\s+(?:just\s+|recently\s+)?(?:delete|remove)$|^(?:my\s+)?(?:trash|recycle\s+)?bin$|^trash$/i, showRemoved],
];
