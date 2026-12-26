// Short conversations: the bot asked something and waits for the answer. Also
// the buttons that are not about one entry (bills, imports, erasing data).

import { UserError } from '../utils/errors.js';
import { formatMoney } from '../utils/money.js';
import { diffDays, extractDate, formatDay, nearestMonthDay, relativeDay, toYmd } from '../utils/dates.js';
import { settings } from '../config/settings.js';
import { clearSession, getSession, setSession } from '../services/conversationState.js';
import { ownEntry } from '../services/expenses.js';
import { commitImport } from '../services/importer.js';
import {
  answerSuggestion, deleteRecurring, ownRecurring, skipRecurring, updateRecurring,
} from '../services/recurring.js';
import { deleteTrip } from '../services/trips.js';
import { deleteUser } from '../services/userService.js';
import { handleAdminAction } from './admin.js';
import { payBills, runCommand } from './commands.js';
import { answerEdit, answerSlip, handleEntryAction, saveEntries, splitNote } from './entries.js';
import { isUndo, parseCorrection } from './corrections.js';
import { undoLast } from './undo.js';
import { extractAmount, parseQuickAdd } from './quickAdd.js';

// These always mean the command, even while the bot is waiting for an answer.
const LEAVES_FLOW = /^(?:\/?(?:help|menu|hi|hello|summary|recent|bills?|budgets?|goals?|dashboard|settings|export|review|categories|household|undo|stop|left))$/i;

// ── Answers ──────────────────────────────────────────────────────────────────

const STEPS = {
  async expense(ctx, _data, text) {
    if (extractAmount(text)) return false; // the ordinary reading takes it from here
    await setSession(ctx.user.phone, 'expense');
    await ctx.reply('How much was it? For example *lunch 120*, or just *120*. Send *cancel* to stop.');
    return true;
  },

  async 'what-for'(ctx, pending, text) {
    if (extractAmount(text) && parseQuickAdd(text, ctx)?.every(e => e.merchant)) return false; // a new expense
    const parsed = parseQuickAdd(`${Math.abs(pending.amount)} ${text}`, ctx);
    if (parsed?.length !== 1 || !parsed[0].merchant) return false;
    const [entry] = parsed;
    await saveEntries(ctx, [{
      ...entry,
      amount: pending.amount,
      currency: pending.currency || entry.currency,
      type: pending.type === 'income' ? 'income' : entry.type,
      date: /\b(?:yesterday|today|last|on)\b|\d/i.test(text) ? entry.date : pending.date,
      paymentMethod: entry.paymentMethod || pending.paymentMethod,
      tags: [...new Set([...(pending.tags || []), ...entry.tags])],
      isBusiness: entry.isBusiness || pending.isBusiness,
    }]);
    return true;
  },

  /** "coffee" was looked up; "45" right after it is what the coffee cost. */
  async 'how-much'(ctx, { what, asked }, text) {
    const answer = parseQuickAdd(text, ctx);
    if (answer?.length !== 1 || answer[0].merchant) return false;
    if (!asked && parseCorrection(text, ctx)) return false; // "it was 50" is about the last expense
    const entries = parseQuickAdd(`${what} ${text}`, ctx);
    if (entries?.length !== 1 || !entries[0].merchant) return false;
    await saveEntries(ctx, entries);
    return true;
  },

  edit: (ctx, data, text) => answerEdit(ctx, data, text),
  slip: (ctx, data, text) => answerSlip(ctx, data, text),

  async split(ctx, { id, ways }, text) {
    const split = parseCorrection(`split with ${text.replace(/^with\s+/i, '')}`, ctx);
    if (split?.action !== 'split') return false;
    await ctx.reply(await splitNote(ctx, await ownEntry(ctx.user, id), split.people, ways));
    return true;
  },

  async 'bill-day'(ctx, { id }, text) {
    const { today } = ctx;
    const day = text.match(/^(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:of\s+)?(?:every|each)\s+month)?$/i);
    const nextDue = day ? nearestMonthDay(Number(day[1]), today, true) : extractDate(text, today, { future: true }).date;
    if (!nextDue) return false;
    const before = await ownRecurring(ctx.user, id);
    const bill = await updateRecurring(ctx.user, id, { nextDue, ...(day && { anchorDay: Number(day[1]) }) });
    await ctx.done('bills', { bills: [{ id, before }] });
    await ctx.reply(`📅 *${bill.merchant}* is next due ${relativeDay(bill.nextDue, today, { inline: true })}, ${bill.frequency}.`);
    return true;
  },

  async import(ctx, { rows }, text) {
    if (/^(?:yes|y|ok|okay|save|import|ja)$/i.test(text)) return finishImport(ctx, rows);
    if (/^(?:no|n|nee|don't)$/i.test(text)) return finishImport(ctx, null);
    return false;
  },

  async wipe(ctx, _data, text) {
    if (!/^erase everything$/i.test(text)) return false;
    return wipe(ctx, true);
  },
};

/**
 * Use a message as the answer to an open question.
 * @returns {Promise<boolean>} false when there is none, or it was not an answer
 */
export async function continueFlow(ctx, text) {
  const session = await getSession(ctx.user.phone);
  if (!session) return false;
  // Cleared first: a step that wants another try opens the session again.
  await clearSession(ctx.user.phone);
  if (session.step === 'done') {
    const { messageId } = session.data;
    if (!isUndo(text) || (ctx.replyTo && ctx.replyTo !== messageId)) return false;
    await undoLast(ctx, session.data, text);
    return true;
  }
  const step = STEPS[session.step];
  if (!step || LEAVES_FLOW.test(text)) return false;
  return step(ctx, session.data || {}, text);
}

// ── Import ───────────────────────────────────────────────────────────────────

/** Show what was found in a bank statement and ask before saving. */
export async function offerImport(ctx, preview) {
  const { user, today } = ctx;
  const chosen = preview.rows.filter(r => r.include);
  if (!chosen.length) {
    return ctx.reply(preview.rows.length
      ? `📥 I found ${preview.rows.length} transactions, and you already have all of them.`
      : '📥 I found no transactions in that file.');
  }
  await setSession(user.phone, 'import', { rows: chosen.map(({ include, duplicateOf, ...row }) => row) });
  const days = chosen.map(r => r.date).sort();
  const money = n => formatMoney(n, user.currency);
  const line = r => `• ${formatDay(r.date, { today })} ${r.merchant}: ${r.type === 'income' ? '+' : ''}${money(r.amount)}`;
  const leftOut = preview.rows.length - chosen.length;
  return ctx.reply([
    `📥 *${chosen.length} transactions*, ${formatDay(days[0], { today })} – ${formatDay(days[days.length - 1], { today })}`,
    `Spent: ${money(preview.spent)}\nReceived: ${money(preview.received)}`,
    chosen.slice(0, 5).map(line).join('\n') + (chosen.length > 5 ? `\n…and ${chosen.length - 5} more` : ''),
    leftOut > 0 && `${leftOut} left out: already logged, or a transfer between your own accounts.`,
    'Save them? To change something first, use Import on your dashboard.',
  ].filter(Boolean).join('\n\n'), [
    { id: 'import:yes', title: `✅ Save ${chosen.length}` }, { id: 'import:no', title: 'Cancel' },
  ]);
}

/** Save the rows, or drop them when `rows` is null. */
async function finishImport(ctx, rows) {
  if (!rows) { await ctx.reply('👍 Nothing was saved.'); return true; }
  const { batchId, count } = await commitImport(ctx.user, rows);
  await ctx.reply(`✅ Saved ${count} transactions.`, [
    { id: `undo:${batchId}`, title: '↩️ Undo all' }, { id: 'cmd:summary', title: '📊 This month' },
  ]);
  await ctx.done('entries', { batchId });
  return true;
}

// ── Erasing data ─────────────────────────────────────────────────────────────

async function wipe(ctx, confirmed) {
  if (!confirmed) { await ctx.reply('👍 Nothing was erased.'); return true; }
  if (settings.isUnsigned) {
    await ctx.reply('🔒 I cannot do this over WhatsApp right now, because the server cannot check that messages really come from you. Use Settings on your dashboard instead.');
    return true;
  }
  await deleteUser(ctx.user);
  await ctx.reply('🗑️ Everything is erased, including your slips and your account. Goodbye, and thank you for trying it.');
  return true;
}

// ── Buttons ──────────────────────────────────────────────────────────────────

async function handleBill(ctx, action, id) {
  const { user, today } = ctx;
  if (action === 'del') {
    const bill = await deleteRecurring(user, id);
    return ctx.reply(`↩️ ${bill.merchant} is no longer tracked. Past payments stay.`);
  }
  const bill = await ownRecurring(user, id);
  if (action === 'day') {
    await setSession(user.phone, 'bill-day', { id });
    return ctx.reply(`When is ${bill.merchant} due? For example *the 25th*, *friday* or *3 january*.`);
  }
  if (action === 'skip') {
    if (toYmd(bill.nextDue) > today && diffDays(toYmd(bill.nextDue), today) > 10) {
      return ctx.reply(`${bill.merchant} is next due ${formatDay(bill.nextDue, { today })}. Send *skip ${bill.merchant.toLowerCase()}* to skip that one.`);
    }
    const next = await skipRecurring(user, id);
    await ctx.done('bills', { bills: [{ id, before: bill }] });
    return ctx.reply(`⏭️ Skipped. ${bill.merchant} is next due ${formatDay(next.nextDue, { today })}.`);
  }
  if (action !== 'paid') return null;
  // The button stays on the screen, so it can be pressed after "paid netflix".
  if (bill.lastPaidAt && diffDays(today, toYmd(bill.lastPaidAt)) <= 3 && toYmd(bill.nextDue) > today) {
    return ctx.reply(`👍 You already logged ${bill.merchant} (${relativeDay(bill.lastPaidAt, today, { inline: true })}). Next one: ${formatDay(bill.nextDue, { today })}.`);
  }
  return payBills(ctx, [bill]);
}

async function handleSeveralBills(ctx, ids) {
  const { user, today } = ctx;
  const bills = [];
  for (const id of ids) {
    const bill = await ownRecurring(user, id).catch(() => null);
    const paid = bill?.lastPaidAt && diffDays(today, toYmd(bill.lastPaidAt)) <= 3 && toYmd(bill.nextDue) > today;
    if (bill && !paid) bills.push(bill);
  }
  return bills.length ? payBills(ctx, bills) : ctx.reply('👍 Those are already logged.');
}

async function handleSuggestion(ctx, answer, key) {
  const bill = await answerSuggestion(ctx.user, key, answer === 'yes', ctx.today);
  if (!bill) return ctx.reply('That one is already sorted. Send *bills* to see what I track.');
  return ctx.reply(answer === 'yes'
    ? `🔁 I'm tracking *${bill.merchant}*: ${formatMoney(bill.amount, bill.currency)} ${bill.frequency}, next due ${formatDay(bill.nextDue, { today: ctx.today })}.`
    : `👍 I won't ask about ${bill.merchant} again.`);
}

/** Handle a tapped button or a row chosen from a menu. */
export async function handleAction(ctx, id) {
  if (id.startsWith('cmd:')) return runCommand(ctx, id.slice(4));
  if (id.startsWith('adm:')) return handleAdminAction(ctx, id);
  if (await handleEntryAction(ctx, id)) return true;

  const [kind, action, ...rest] = id.split(':');
  const value = rest.join(':');
  try {
    switch (kind) {
      case 'bill': await handleBill(ctx, action, value); return true;
      case 'bills': await handleSeveralBills(ctx, value.split(',')); return true;
      case 'suggest': await handleSuggestion(ctx, action, value); return true;
      case 'import': {
        const session = await getSession(ctx.user.phone);
        await clearSession(ctx.user.phone);
        if (action === 'yes' && session?.step !== 'import') {
          await ctx.reply('That import is no longer open. Please send the file again.');
          return true;
        }
        return finishImport(ctx, action === 'yes' ? session.data.rows : null);
      }
      case 'trip': await deleteTrip(ctx.user, value); await ctx.reply('↩️ Trip removed.'); return true;
      case 'wipe': {
        // Only while the question is open, so an old button cannot erase anything.
        const session = await getSession(ctx.user.phone);
        await clearSession(ctx.user.phone);
        if (action === 'yes' && session?.step !== 'wipe') {
          await ctx.reply('That question has expired. Send *delete my data* if you still want to.');
          return true;
        }
        return wipe(ctx, action === 'yes');
      }
      default: return false;
    }
  } catch (err) {
    if (err instanceof UserError && err.code === 'NOT_FOUND') { await ctx.reply('That is no longer there.'); return true; }
    throw err;
  }
}
