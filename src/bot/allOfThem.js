// What is said about several expenses at once: "both were for work", "make them private", "undo the last two".

import prisma from '../db.js';
import { deleteTogether } from '../services/expenses.js';
import { parseCorrection, withoutSorry } from './corrections.js';
import { askWhichOf, canBeAll, changeAll, purchases, savedTogether } from './entries.js';
import { asSlip, entryLine } from './messages.js';
import { askToDelete, isReversible, replyRemoved, undoLast } from './undo.js';

const OF_THEM = '(?:\\s+of\\s+(?:them|those|these|it))?';
const COUNTED = `(?:(?<both>both)${OF_THEM}|(?:the\\s+|my\\s+)?(?:last|latest|previous)\\s+(?<last>[2-9]|two|three|four|five|six)(?:\\s+(?:expenses|entries|ones|items|things|messages|slips))?)`;
const GROUP = `(?:${COUNTED}|(?:all|each|every(?:thing|\\s?one))${OF_THEM})`;
const ANY = `(?:${GROUP}|them|those|these|they)`;
const NUMBERS = { both: 2, two: 2, three: 3, four: 4, five: 5, six: 6 };
const REMOVE = new RegExp(`^(?:undo|delete|remove|scrap|cancel|drop)\\s+${ANY}$`, 'i');
// [what they say, the same about one of them]
const ABOUT_ALL = [
  [`^${ANY}\\s+(?:were|was|are|is)\\s+(?:both\\s+|all\\s+)?(?<rest>.+)$`, ({ rest }) => `it was ${rest}`],
  [`^(?:(?:i|we)\\s+)?paid\\s+(?:for\\s+)?${ANY}\\s+(?<rest>.+)$`, ({ rest }) => `paid ${rest}`],
  [`^(?<verb>make|mark|keep|set|flag|tag|split|share|change|move|put|hide|claim)\\s+${ANY}(?:\\s+(?<rest>.+))?$`, ({ verb, rest = '' }) => `${verb} it ${rest}`.trim()],
  [`^${GROUP}\\s+(?<rest>.+)$`, ({ rest }) => rest],
  [`^(?<rest>.+?),?\\s+(?:for\\s+)?${GROUP}$`, ({ rest }) => rest],
].map(([words, say]) => [new RegExp(words, 'i'), say]);
export const ALL_OF_THEM = [REMOVE, ...ABOUT_ALL.map(([words]) => words)];

/**
 * @param {string} input
 * @returns {null | { said: string|null, count: number|null, isLast: boolean }} said: the same about one of them, null when they
 *   have to go. count: how many, when they say so. isLast: "the last two", and not "both"
 */
export function readAboutAll(input) {
  const text = withoutSorry(input.trim().replace(/[.!]+$/, '')).plain;
  const isRemoved = text.match(REMOVE);
  for (const [words, say] of isRemoved ? [[REMOVE, () => null]] : ABOUT_ALL) {
    const m = text.match(words);
    const number = (m?.groups.both || m?.groups.last || '').toLowerCase();
    if (m) return { said: say(m.groups), count: NUMBERS[number] || Number(number) || null, isLast: Boolean(m.groups.last) };
  }
  return null;
}

const ABOUT_ENTRIES = new Set(['entries', 'change', 'split', 'claim', 'parts']);
const MOST = 9; // as many as fit in a button

/** The newest purchases, the oldest of them first. */
async function lastOnes({ user }, count, hours = 24) {
  const recent = await prisma.receipt.findMany({
    where: { userId: user.id, source: { notIn: ['import', 'recurring'] }, createdAt: { gte: new Date(Date.now() - hours * 3_600_000) } }, orderBy: { createdAt: 'desc' }, take: count * 5,
  });
  return purchases(recent).slice(0, count).reverse();
}

/** Shows what goes before anything is removed. */
async function askToRemove(ctx, entries, more = '') {
  const { user, today, custom } = ctx;
  const shown = entries.slice(-MOST);
  await ctx.ask(`Remove these ${shown.length}?\n${shown.map(e => entryLine(asSlip(e), user, today, custom)).join('\n')}${more}`, [
    { id: `these:${shown.map(e => e.id).join(',')}`, title: shown.length === 2 ? '🗑️ Remove both' : `🗑️ Remove all ${shown.length}`, also: '(?:delete|remove|undo|scrap)(?: (?:them|both|all|everything|these|those))?(?: of them)?', isYes: true },
    { id: `ed:${shown.at(-1).id}:delete`, title: 'Only the last one', also: '(?:only )?the last(?: one)?' },
    { id: 'never-mind', title: 'Keep them', also: 'keep(?: (?:them|it|all|everything))?.*', isNo: true },
  ]);
}

/** "Delete all", "undo everything": what they logged in the last hour, or everything there is? */
async function askWhich(ctx) {
  const all = '_To erase everything I know, send *delete my data*._';
  const entries = await lastOnes(ctx, MOST, 1);
  if (entries.length > 1) return askToRemove(ctx, entries, `\n\n${all}`);
  if (entries.length) return askToDelete(ctx, entries[0], 'Remove');
  return ctx.refuse(`Which ones? Send *delete last 3*, or the name of one, like *delete coffee*.\n${all}`);
}

/**
 * Change or remove several expenses with one message: the ones that were saved together, or as many as they say.
 * @returns {Promise<boolean|string>} false when it is about something else, and a string when there is only one: what to read in its place
 */
export async function tryAllOfThem(ctx, text) {
  const { user } = ctx;
  const read = readAboutAll(text);
  if (!read) return false;
  const { said, count, isLast } = read;
  const change = said && parseCorrection(said, { ...ctx, replying: true });
  if (said && !['patch', 'split', 'claim'].includes(change?.action)) return false;
  const saved = await savedTogether(ctx);
  // "The last two" of the three that were saved together; and of more than those, whatever came before them.
  const together = isLast && !ctx.replyTo ? (count < saved.length ? saved.slice(-count) : count > saved.length ? await lastOnes(ctx, count) : saved) : saved;
  const isAll = !change || canBeAll(change);
  if (together.length > 1 && (!isAll || (count && count !== together.length))) return change ? askWhichOf(ctx, together, said, { change }) : false;
  if (!isAll) return false;
  const entries = together.length > 1 ? together : count && !isLast && !ctx.replyTo ? await lastOnes(ctx, count) : [];
  if (entries.length < 2) {
    if (count && !ctx.replyTo) return said || 'undo';
    if (change || ctx.replyTo) return false;
    // "Undo all" after a budget or a transfer is about that.
    if (/^undo\b/i.test(text) && isReversible(ctx.last) && !ABOUT_ENTRIES.has(ctx.last.kind)) await undoLast(ctx, ctx.last, 'undo');
    else await askWhich(ctx);
    return true;
  }
  if (change) {
    await changeAll(ctx, entries, change);
    return true;
  }
  const { batchId } = entries[0];
  if (!ctx.replyTo && entries === saved && entries.every(e => e.batchId === batchId)) {
    await replyRemoved(ctx, await deleteTogether(user, { batchId }));
    return true;
  }
  await askToRemove(ctx, entries);
  return true;
}
