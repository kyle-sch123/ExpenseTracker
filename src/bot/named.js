// A change to something that is mentioned by its name: "change coffee to 50", "the
// spar one was 320". Mostly an expense, but a bill, a goal and a budget have names too.

import { diffDays, relativeDay, toYmd } from '../utils/dates.js';
import { formatMoney } from '../utils/money.js';
import { setSession } from '../services/conversationState.js';
import { latestEntry } from '../services/expenses.js';
import { changeBill, markForWork } from './bills.js';
import { changePlan } from './commands.js';
import { parseCorrection, parseNamedChange, withoutSorry } from './corrections.js';
import { applyChange, askIfNew, findNamed, justNow, notOnSlip, notTheirsNote, priceItem, purchases, repliedEntries, replaceWith } from './entries.js';
import { asSlip, entryLine } from './messages.js';
import { FORGOT, parseQuickAdd } from './quickAdd.js';

const RECENT_DAYS = 14; // for what sounds like a correction, but need not be one
const JUST_NOW_DAYS = 3; // "netflix should be 229" is about the payment, and later on about the bill

/** What must change, as if they had replied to the entry. Null when it says something else. */
function readChange(ctx, { said, isRename }) {
  const change = parseCorrection(said, { ...ctx, replying: true }) || (isRename && parseCorrection(`shop: ${said}`, ctx));
  return change && change.action !== 'undo' ? change : null;
}

/** "Lunch was 90", with a lunch of 120 on the same day: that one, or a second lunch? Asks, and returns whether it did. */
async function askWhichOne(ctx, named, change, text) {
  const { total, date } = change.patch || {};
  if (!total || !named.name) return false;
  // "Milk was 38", as an answer to the message about it, or about the milk on the list of just now.
  const replied = await repliedEntries(ctx);
  const answered = replied && await findNamed(ctx, named, { among: purchases(replied) });
  if (answered && answered.by !== 'category') return applyChange(ctx, answered.entry, change, named.said);
  const list = replied ? replied.length === 1 && replied[0] : await justNow(ctx);
  if (list && await priceItem(ctx, list, named.name, total, replied ? null : text)) return true;
  const day = named.date || date || ctx.today;
  // What the last message was about, whatever its day is, or something else of that day.
  const last = list && !named.date && !date ? await findNamed(ctx, named, { among: [list] }) : null;
  const found = last && last.by !== 'category' ? last : await findNamed(ctx, { ...named, date: day }, { days: RECENT_DAYS });
  // "The shoes were 249" can be about the running shoes of just now. "Shoes were 249" is as good a way to log them.
  if (found?.by !== 'name' && !(found?.by === 'words' && /^(?:the|my|our)\s/i.test(text))) return false;
  const entry = asSlip(found.entry); // of a slip that was divided, they know the price of all of it
  const line = entryLine(entry, ctx.user, ctx.today, ctx.custom);
  if (Math.abs(entry.total) === total) {
    if (named.isAsked) return applyChange(ctx, entry, change, named.said);
    await ctx.refuse(`👍 You have this one already:\n${line}\n\nWas there another one?`, [
      { id: `log:${text}`, title: '➕ Another one', also: 'another(?: one)?|new|both', isYes: true }, { id: 'never-mind', title: 'No, the same', also: '(?:it (?:is|was) )?the same(?: one)?', isNo: true },
    ]);
    return true;
  }
  await setSession(ctx.user.phone, 'which', { id: entry.id, said: named.said, text, ...(ctx.last && { last: ctx.last }) }); // "undo" still means what was done before
  await ctx.reply(`🤔 You have this one already:\n${line}\n\nShould it be *${formatMoney(total, change.patch.currency || entry.currency)}*, or is this another one?`, [
    { id: `as:${entry.id}:${named.said}`, title: '✏️ Change it' }, { id: `log:${text}`, title: '➕ Another one' },
  ]);
  return true;
}

/** Say that it is not there. What it would cost is not lost: one tap adds it as a new expense. */
async function notThere(ctx, { name, date, amount, said }, change) {
  const { user, today } = ctx;
  const theirs = await notTheirsNote(ctx, { name, date, amount });
  if (theirs) return ctx.refuse(theirs);
  const what = [name ? `an expense called *${name}*` : `an expense${amount ? ` of *${formatMoney(amount, user.currency)}*` : ''}`, date && `(${relativeDay(date, today, { inline: true })})`].filter(Boolean).join(' ');
  if (change.patch?.total && name) {
    await ctx.refuse(`🤔 I can't find ${what}, so I changed nothing. Is it a new one?`, [
      { id: `log:${name} ${said}`, title: '➕ Add it' }, { id: 'cmd:recent', title: '🕐 Show latest' },
    ]);
  } else await ctx.refuse(`🤔 I can't find ${what}. Send *recent* to see the latest ones, or reply to the message about it.`);
}

/**
 * "Sorry, coffee 50", "I mean takkies 900", "coffee 50*": something was typed wrong, and this is what it should be.
 * @returns {Promise<boolean|string>} a string is what to read in its place, when there is nothing that it corrects
 */
async function putRight(ctx, text) {
  const { plain, corrects, isSorry } = withoutSorry(text.trim());
  if (!corrects) return false;
  if (FORGOT.test(plain)) return plain; // so it is new
  const [said, ...more] = parseQuickAdd(plain, ctx) || [];
  if (!said?.merchant || said.unsure || said.recurring || more.length) return false;
  const replied = await repliedEntries(ctx);
  const last = replied?.length === 1 ? replied[0] : await justNow(ctx);
  const named = { name: said.merchant, date: null, amount: null };
  // The coffee of just now, or the one before the taxi.
  const isIt = by => by && by.by !== 'category' && by;
  const found = (last && isIt(await findNamed(ctx, named, { among: [last] }))) || (!replied && isIt(await findNamed(ctx, named, { days: 1 })));
  const entry = found ? found.entry : last;
  if (!entry || entry.type !== said.type) return plain;
  if (corrects === 'sure' || found || replied) return replaceWith(ctx, entry, said);
  return isSorry ? askIfNew(ctx, entry, said, plain) : plain;
}

/**
 * Change what is mentioned by its name.
 * @returns {Promise<boolean|string>} false when the message is about something else, such as a new expense.
 *   A string is what to read in its place.
 */
export async function changeByName(ctx, text) {
  const named = parseNamedChange(text, ctx);
  const change = named && readChange(ctx, named);
  if (!change) {
    // "Change all to 60" is no expense of R 60.
    if (!/^(?:change|edit|fix|correct|update|set|rename)\s+\D+\s+to\s+(?:r\s?)?\d/i.test(text)) return putRight(ctx, text);
    await ctx.refuse("🤔 I can't tell which expense you mean, so I changed nothing. Say its name, like *change coffee to 50*, or reply to the message about it.");
    return true;
  }
  const { name, said, certainty } = named;
  if (certainty === 'maybe') return askWhichOne(ctx, named, change, text);

  const replied = await repliedEntries(ctx);
  let found;
  if (!name && !named.date && !named.amount) { // "the last one was 50"
    const entry = replied ? replied[0] : await latestEntry(ctx.user);
    found = entry && { entry, by: 'name' };
  } else {
    found = (replied && await findNamed(ctx, named, { among: replied }))
      || await findNamed(ctx, named, { days: certainty === 'sure' ? undefined : RECENT_DAYS })
      || (replied?.length === 1 && { entry: replied[0], by: 'name' });
  }
  const isNamed = found && found.by !== 'category';
  if (!isNamed && name && 'isBusiness' in (change.patch || {}) && await markForWork(ctx, { name }, change.patch.isBusiness)) return true;
  if (certainty !== 'sure') return Boolean(isNamed) && applyChange(ctx, found.entry, change, said);

  if (name && change.patch?.total) {
    const isJustNow = isNamed && diffDays(ctx.today, toYmd(found.entry.createdAt)) <= JUST_NOW_DAYS;
    if (!isJustNow && !replied && await changeBill(ctx, name, said, { exact: isNamed })) return true;
    if (!isNamed && await changePlan(ctx, name, said)) return true;
  }
  if (found && await applyChange(ctx, found.entry, change, said)) return true;
  if (named.place && name) await ctx.refuse(notOnSlip({ item: name, ...named.place }));
  else await notThere(ctx, named, change);
  return true;
}
