// Chat actions on entries: saving, correcting, the buttons under a message, and
// the review queue.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { capital, cut, listOf } from '../utils/text.js';
import { addDays, extractDate, formatDay, fromYmd, readDeadline, relativeDay, todayIn, toYmd } from '../utils/dates.js';
import {
  EXPENSE_CATEGORIES, INCOME_CATEGORIES, categoryEmoji, categoryLabel, matchCategory,
} from '../config/categories.js';
import {
  categoryOfShop, createEntries, deleteBatch, deleteEntry, latestEntry, ownEntry, payInFull, resolveReview, updateEntry,
} from '../services/expenses.js';
import { askToDelete, askWhatToUndo, cancel, putTogether, replyBack, replyRemoved, restorePatch, reverse } from './undo.js';
import { listAccounts, storeAccount, withCards } from '../services/accounts.js';
import {
  asListed, claimEntry, dropShares, firstName, housemateCalled, housematesOf, isNobodyKnown, lastClaimant, nameKey, rescaleSlip, shareEntry, sharesOf, splitEntry,
} from '../services/debts.js';
import { getHousehold, memberName } from '../services/household.js';
import { divideEntry, slipParts, suggestParts } from '../services/parts.js';
import { createRecurring, dueAfter, isOnce, listRecurring, rhythm, shiftDue } from '../services/recurring.js';
import { applyRuleToPast, deleteRule } from '../services/rules.js';
import { clearSession, getSession, setSession } from '../services/conversationState.js';
import { findMerchant, merchantKey, normalizeMerchant } from '../config/merchants.js';
import { inOwnMoney, typed } from './amounts.js';
import { isUndo, parseCorrection, parseNamedChange, readName, readPromises, shopName } from './corrections.js';
import { readPlace } from './places.js';
import { extractAmount, firstDueDate, isBankName, parseQuickAdd, withoutSource } from './quickAdd.js';
import { accountLine, asSlip, batchCard, billNote, cardLines, dividedCard, entryAmount, entryButtons, entryCard, entryLine, entryLines, owedText, paragraphs, REVIEW_TEXT, strayNote } from './messages.js';


const NEARLY_USED = 0.1; // of the limit of a credit card is left
const MOST_AT_ONCE = 100; // expenses in one message

// Paid from something they do not keep here, or got in there: the bank stays as it is, and this is how to follow it too.
const FOLLOW = {
  savings: isIn => `_That did not ${isIn ? 'go into' : 'come out of'} your bank account. To follow your savings too, send *balance savings 5000* with what is in it._`,
  'credit card': () => '_To follow your credit card too, send *balance credit card 3500* with what you owe on it._',
  cash: () => '_To follow your cash too, send *balance cash 350* with what is in your wallet._',
};
function howToFollow(ctx, what, { type, total }) {
  if (!what || !ctx.accounts.length) return null;
  return FOLLOW[what]?.(type === 'income' || total < 0) || `_To follow your ${what} account too, send *balance ${what.toLowerCase()} 5000* with what is in it._`;
}

/** What they buy at a shop where they may owe something: on their account there, or did this come out of the bank? Null when that is clear. */
function storeNote(ctx, said, { type, merchant, total, currency, paymentMethod, accountId, recurringId }, isOnly) {
  const shop = type === 'expense' && findMerchant(merchant, { isName: true })?.name;
  if (!shop || recurringId) return null;
  if (paymentMethod === 'Store account') {
    return accountId || !ctx.accounts.length ? null
      : `_That did not come out of your bank account. To keep track of what you owe there, send *i owe ${shop.toLowerCase()} ${typed(ctx, { amount: total, currency })}*._`;
  }
  const isOpen = isOnly && !paymentMethod && said.accountId === undefined;
  return isOpen && storeAccount(ctx.accounts, shop) ? `_Did you buy it on your ${shop} account? Then reply *on account*._` : null;
}

/**
 * What is in these accounts now, for people who keep them. Null when none of them is an account.
 * @param {string} [day] - of what moved them, because a balance already holds what came before it
 * @param {{ inFull?: boolean }} [options] - also what is left to pay on a credit card. Without it only a limit that is nearly used up is told.
 */
export async function accountNote(user, ids, day, { inFull = false } = {}) {
  if (!ids.some(Boolean)) return null;
  const today = todayIn(user.timezone);
  const used = (await listAccounts(user)).filter(a => ids.includes(a.id));
  const isOld = day && used.length && used.every(a => toYmd(a.balanceDay) > day);
  const about = (await withCards(used, today)).map(a => {
    const isNearly = a.creditLimit && a.free < a.creditLimit * NEARLY_USED;
    return [accountLine(a, user.currency), ...(inFull || isNearly ? cardLines(inFull ? a : { ...a, statement: null }, { user, today }) : [])].join('\n   ');
  });
  return [...about, isOld && '_That was before you gave me the balance, so it stays the same._'].filter(Boolean).join('\n');
}

/** The accounts whose balance an entry changes: where it was paid from, and the loan it pays off. */
const movesOf = ({ accountId, loanId }) => [accountId, loanId];

// ── Saving ───────────────────────────────────────────────────────────────────

/** Ask what an amount was for when someone sends only a number. */
export async function askWhatFor(ctx, entry) {
  const { type, mayBeSpent, amount, currency, date, paymentMethod, accountId, tags, note, isBusiness, isPrivate, recurring } = entry;
  await setSession(ctx.user.phone, 'what-for', { type, mayBeSpent, amount, currency, date, paymentMethod, accountId, tags, note, isBusiness, isPrivate, recurring });
  const sum = `*${formatMoney(Math.abs(amount), currency || ctx.user.currency)}*${isPrivate && ctx.user.householdId ? ' 🔒' : ''}`;
  if (recurring) return ctx.reply(type === 'income' ? `Where does the ${sum} ${rhythm(recurring)} come from?\n_For example: salary_` : `What is the ${sum} ${rhythm(recurring)} for?\n_For example: gym_`);
  return ctx.reply(type === 'income' ? `Where did the ${sum} come from?\n_For example: salary_`
    : amount < 0 ? `↩️ What did you get the ${sum} back for?\n_For example: takkies, or the name of the shop_` : `What was the ${sum} for?\n_For example: lunch at Nando's_`);
}

/** "Gift for Lerato 350", when Lerato sees the same list. */
async function surpriseNote(user, entry) {
  const words = `${entry.merchant} ${entry.note || ''}`;
  if (!entry.householdId || !(entry.category === 'gifts' || /\b(?:gift|present|surprise|birthday)\b/i.test(words))) return null;
  const { members } = await getHousehold(user);
  const seenBy = members.find(m => m.id !== user.id && firstName(m.name) && ` ${nameKey(words)} `.includes(` ${firstName(m.name)} `));
  return seenBy ? `👀 ${seenBy.name.trim().split(/\s+/)[0]} can see this. Send *private* to hide it.` : null;
}

/**
 * Save what someone typed or said.
 * @param {Object[]} entries - from parseQuickAdd() or Gemini
 * @param {Object} [options]
 * @param {(entry: Object) => Promise<string>} [options.share] - shares it with somebody once it is saved, and tells how
 * @param {string} [options.note] - to say with it
 * @param {boolean} [options.mayBeThere] - whether they may have logged the same purchase themselves
 */
export async function saveEntries(ctx, entries, { source = 'text', share = null, note = null, mayBeThere = false } = {}) {
  const { user, today, custom } = ctx;
  if (entries.length > MOST_AT_ONCE) throw new UserError(`That is ${entries.length} at once, and I take up to ${MOST_AT_ONCE} in one message, so I saved nothing yet. Please send it in shorter parts.`);

  // "netflix 199 monthly" sets up a bill; it does not say it was paid today.
  const bills = entries.filter(e => e.recurring);
  const single = entries.filter(e => !e.recurring);
  const billNotes = [];
  const undoBills = [];
  let billButtons;
  for (const e of bills.filter(b => wasPaidToo(ctx, b))) {
    // "Rent 8500 monthly, paid today": the payment is saved, and it comes back as a bill.
    const { recurring: { date, ...repeats }, ...payment } = e;
    bills.splice(bills.indexOf(e), 1);
    single.push({ ...payment, date: date || today, ...(!(await knownBill(user, e)) && { repeats }) });
  }
  for (const e of bills) {
    const known = e.recurring.isPlan ? await knownBill(user, e) : null;
    const { bill, note, buttons } = known ? knownNote(ctx, known, e.amount) : await saveBill(ctx, e);
    billNotes.push(e.isPrivate && user.householdId ? `${note}\n_🔒 Only you see your bills. What you pay is shared, so reply *private* to the payment._` : note);
    if (bills.length === 1 && !single.length) billButtons = buttons;
    if (!known) undoBills.push({ id: bill.id, before: bill.earlier });
  }
  if (!single.length) {
    if (note) billNotes.push(note);
    if (share) billNotes.push(`_A bill can't be split before it is paid. Once it is, reply for example *split with Sam* to that._`);
    const id = await ctx.reply(billNotes.join('\n\n'), billButtons);
    if (undoBills.length) await ctx.done('bills', { bills: undoBills, messageId: id });
    return id;
  }

  // What is claimed back is in the currency of the expense, unless they said another.
  for (const e of single.filter(s => s.claimAmount)) {
    e.claimCurrency ||= e.currency || user.currency;
    if (e.claimCurrency !== e.currency) e.claimAmount = (await inOwnMoney(ctx, { amount: e.claimAmount, currency: e.claimCurrency })).amount;
  }

  const batchId = nanoid(12);
  const { results, alerts } = await createEntries(user, single.map(({ bill, isPart, isAnother, repeats, ...input }) => ({ input, bill, isPart, isAnother })), { source, batchId, today, findDuplicates: mayBeThere || 'typed' });
  const saved = results.map(r => r.entry);
  const claimed = saved.flatMap((entry, i) => (single[i].claimFrom && entry.type === 'expense'
    ? [claimNote({ person: single[i].claimFrom, amount: entry.paidBack, left: share ? undefined : round2(entry.homeTotal - entry.paidBack) }, entry, user, { isOneOfMany: saved.length > 1 })] : []));
  for (const [i, { repeats }] of single.entries()) {
    if (!repeats) continue;
    const made = await billFrom(ctx, saved[i], repeats);
    billNotes.push(made.note);
    undoBills.push({ id: made.bill.id, before: made.bill.earlier });
  }
  const notes = [note, claimed.join('\n'), ...results.map(r => billNote(r.bill, today)), ...alerts, ...billNotes];

  if (share && saved.length === 1) {
    // It is saved, whatever is wrong with the split.
    notes.unshift(await share(saved[0]).catch(err => { if (err instanceof UserError) return `⚠️ Not split. ${err.message}`; throw err; }));
  }
  const cardOf = entry => entryCard(claimed.length ? { ...entry, paidBack: 0 } : entry, { user, today, custom });
  let card = saved.length === 1 ? cardOf(saved[0]) : batchCard(saved, { user, today, custom });
  if (single[0].parts && saved.length === 1) {
    const divided = await divideNew(ctx, saved[0], single[0].parts);
    if (divided.entry) saved[0] = divided.entry;
    card = divided.card || cardOf(saved[0]); // all of it can be under something else now
    notes.push(divided.note);
  }
  notes.push(await accountNote(user, saved.flatMap(movesOf), saved.map(e => toYmd(e.date)).sort().at(-1)));
  if (saved.length === 1) notes.push(await surpriseNote(user, saved[0]));
  if (ctx.accounts.length) notes.push(...new Set(single.map((e, i) => storeNote(ctx, e, saved[i], saved.length === 1) || howToFollow(ctx, e.unkept, saved[i]))));
  const [duplicate] = results.map(r => r.duplicate).filter(Boolean);
  const buttons = duplicate && duplicateButtons(saved[0].id);
  if (duplicate) notes.unshift(await duplicateNote(ctx, duplicate, { isOneOfMany: saved.length > 1 }));
  const id = saved.length === 1
    ? await ctx.reply(paragraphs(card, notes), buttons || entryButtons(saved[0], { isPart: Boolean(results[0].bill?.part) }))
    : await ctx.reply(paragraphs(card, notes), [
      { id: `undo:${batchId}`, title: '↩️ Undo all' }, { id: 'cmd:summary', title: '📊 This month' },
    ]);
  await Promise.all([ctx.remember([id, ctx.messageId], saved), ctx.done('entries', {
    batchId, bills: undoBills, messageId: id, ...(buttons && saved.length === 1 && { buttons }), ...(single.some(e => e.isSomeDay) && { asksDay: saved.length > 1 ? 'they were' : 'it was' }),
  })]);
  return id;
}

// "Paid by card" and "paid every month" say how and how often, and not that it was paid.
const WAS_PAID = /\bpaid\b(?!\s+(?:by|with|via|per|from|using|in|on|out|into|to|back|every|each|monthly|weekly|yearly|annually)\b)/i;
/** Whether a new bill was said together with a payment of it, on a day that is here already. */
const wasPaidToo = (ctx, { recurring }) => WAS_PAID.test(ctx.said || '') && !recurring.isPlan && !recurring.total && recurring.remaining !== 1 && !(recurring.date > ctx.today);

const billButtonsFor = (bill, { isGuess, isPlan, today }) => [
  // What was not said may also be meant the other way. That is one tap away.
  isPlan ? { id: `bill:paid:${bill.id}`, title: bill.type === 'income' ? '✅ Already got it' : '✅ Already paid' } : isGuess && isOnce(bill) ? { id: `bill:repeat:${bill.id}`, title: '🔁 Every month' }
    : isGuess && toYmd(bill.nextDue) > today ? { id: `bill:once:${bill.id}`, title: '☝️ Just once' }
      : { id: `bill:paid:${bill.id}`, title: bill.type === 'income' ? '✅ Received today' : '✅ Paid today' },
  { id: `bill:day:${bill.id}`, title: '📅 Change day' },
  // This button deletes, so it is only for a bill that is new.
  !bill.earlier && { id: `bill:del:${bill.id}`, title: '↩️ Undo' },
].filter(Boolean);

/** When a bill is due, and when they hear about it: a single payment on the day itself, others the day before. */
export function dueNote({ user, today }, bill) {
  const due = relativeDay(bill.nextDue, today, { inline: true });
  const once = isOnce(bill);
  if (bill.type === 'income') return `${once ? 'Expected' : 'Next expected'}: ${due}.`;
  const line = `${once ? 'Due' : 'Next due'}: ${due}.`;
  if (!user.reminders) return once ? `${line} Your reminders are off: send *start reminders* to get this one.` : line;
  if (once) return due === 'today' ? line : `${line} I will remind you that morning.`;
  return `${line}${due === 'today' ? ' After that I' : ' I'} will remind you the day before.`;
}

/** "Vodacom" with the note "contract" is the bill "Vodacom contract", so "Vodacom fibre" can be another one. */
export const billName = ({ merchant, note }) => (
  /^(?!(?:for|with|on|at|from|to|by|as|via|and|every)\b)[\p{L}\d]+(?: [\p{L}\d]+){0,2}$/iu.test(note || '') ? `${merchant} ${note}` : merchant);

/** The bill on the list with the name of this entry. "Rent 8000 tomorrow" must not add a second rent. */
export async function knownBill(user, entry) {
  if (!entry.merchant) return null;
  const name = billName(entry).toLowerCase();
  return (await listRecurring(user)).find(b => b.type === (entry.type || 'expense') && b.merchant.toLowerCase() === name);
}

/** @param {number} [amount] - what they said it costs */
export function knownNote(ctx, bill, amount) {
  const other = amount && amount !== bill.amount ? `Send *change ${bill.merchant.toLowerCase()} to ${amount}* if that is what it costs now. ` : '';
  return {
    bill,
    note: `👍 *${bill.merchant}* is on your list already: ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}.\n${dueNote(ctx, bill)}\n\n_${other}Is it something else? Then give it another name._`,
    buttons: [{ id: `bill:day:${bill.id}`, title: '📅 Change day' }, { id: 'cmd:bills', title: 'Show bills' }],
  };
}

/** When a bill ends by itself: how many payments, and the day of the last one. */
function endNote(bill, { total }, today) {
  if (!(bill.remaining > 1)) return null;
  const last = Array.from({ length: bill.remaining - 1 }).reduce(ymd => shiftDue(bill, ymd), toYmd(bill.nextDue));
  return `${total ? `That is ${formatMoney(total, bill.currency)} in` : 'It stops after'} ${bill.remaining} payments, the last one on ${formatDay(last, { today })}.`;
}

/** Create a bill from "netflix 199 monthly on the 5th". */
export async function saveBill(ctx, entry) {
  const { user, today } = ctx;
  if (!entry.merchant) throw new UserError('What is the bill called? For example: *bill netflix 199 monthly*');
  const recurring = entry.recurring || { frequency: 'monthly' };
  const nextDue = firstDueDate(recurring, today);
  const single = recurring.remaining === 1;
  const bill = await createRecurring(user, {
    type: entry.type || 'expense', merchant: billName(entry), amount: Math.abs(entry.amount), currency: entry.currency || user.currency,
    ...(entry.category && { category: entry.category }), paymentMethod: entry.paymentMethod, ...(entry.isBusiness && { isBusiness: true }),
    frequency: recurring.frequency, interval: recurring.interval || 1, remaining: recurring.remaining ?? null, until: recurring.until, total: recurring.total,
    ...(nextDue && { nextDue }), ...(recurring.day && { anchorDay: recurring.day }),
  }, { isNew: single });
  const price = b => `${formatMoney(b.amount, b.currency)} ${rhythm(b)}`;
  const was = bill.earlier?.active && price(bill.earlier) !== price(bill) ? ` (was ${price(bill.earlier)})` : '';
  // "Couch 6000 over 3 months" twice may be one couch or two.
  const plan = bill.earlier?.active && bill.earlier.remaining > 1 && bill.remaining > 1 ? bill.earlier : null;
  const note = [
    `${single ? '🔔' : '🔁'} *${bill.merchant}*: ${price(bill)}${was}${bill.isBusiness ? ' · 💼 Business' : ''}`,
    dueNote(ctx, bill),
    endNote(bill, recurring, today),
    plan && `\nIt takes the place of the plan you had for it: ${price(plan)}, ${plan.remaining} payments left. _Is this another one? Send *undo*, and give it its own name, like *second ${bill.merchant.toLowerCase()}*._`,
  ].filter(Boolean).join('\n');
  return { bill, note, buttons: billButtonsFor(bill, { isGuess: recurring.isGuess, isPlan: recurring.isPlan, today }) };
}

/** Reply for a slip that was read from a photo or PDF. */
export async function replyWithSlip(ctx, result, extraIds = []) {
  const { user, today, custom } = ctx;
  if (result.kind === 'same-file') {
    return ctx.reply(`👀 You already sent this slip.\n${entryLine(asSlip(result.entry), user, today, custom)}`, [
      { id: `edit:${result.entry.id}`, title: '✏️ Edit' },
    ]);
  }
  if (result.kind === 'unread') return askAboutSlip(ctx, result, extraIds);
  const { duplicate, bill, alerts, ask, isFromCaption, leftOut } = result;
  const done = ask ? await followCaption(ctx, result.entry, ask).catch(err => {
    if (err instanceof UserError) return { note: err.message };
    throw err;
  }) : {};
  const entry = done.entry || result.entry;
  const card = done.card || entryCard(entry, { user, today, custom });
  const notes = [isFromCaption && "📸 I can't read slips right now, so this is what you wrote with it. The photo is saved.", LEFT_OUT[leftOut], done.note, billNote(bill, today), ...alerts];
  let buttons = entryButtons(entry);
  let warning;
  if (duplicate) {
    warning = await duplicateNote(ctx, duplicate);
    buttons = duplicateButtons(entry.id);
  }
  const strays = duplicate ? [] : suggestParts(entry);
  if (strays.length) {
    notes.push(strayNote(entry, strays, custom));
    const amount = formatMoney(strays.reduce((n, p) => n + p.amount, 0), entry.currency);
    buttons[1] = { id: `divide:${entry.id}`, title: amount.length > 11 ? '➗ Move it' : `➗ Move ${amount}` }; // at most 20 characters
  }
  notes.push(await accountNote(user, movesOf(entry), toYmd(entry.date)), await surpriseNote(user, entry));
  const id = await ctx.reply(paragraphs(card, warning, notes), buttons);
  await Promise.all([ctx.remember([id, ctx.messageId, ...extraIds], [entry]), ctx.done('entries', { batchId: entry.batchId, messageId: id, ...(duplicate && { buttons }) })]);
  return id;
}

/** "Is this a duplicate?", and who has it already. */
async function duplicateNote({ user, today }, { entry }, { isOneOfMany = false } = {}) {
  const what = `${entry.merchant} for ${entryAmount(asSlip(entry), user)}`;
  if (entry.userId === user.id) return `⚠️ *Is this a duplicate?* You already have ${what} on ${formatDay(entry.date, { today })}.`;
  const other = (await getHousehold(user))?.members.find(m => m.id === entry.userId);
  return `⚠️ ${isOneOfMany ? '' : '*Is this a duplicate?* '}${other ? memberName(other) : 'Someone at home'} logged ${what} already.${isOneOfMany ? ' Is it the same one? Send *review* to check.' : ''}`;
}
const duplicateButtons = id => [
  { id: `dup:del:${id}`, title: '🗑️ Remove this one', also: '(?:the )?(?:same|duplicate)(?: one)?|remove(?: it| this)?|delete(?: it| this)?', isYes: true },
  { id: `dup:keep:${id}`, title: 'Keep both', also: 'keep(?: it| them)?|both|(?:an? )?(?:another|different|new|second)(?: one)?', isNo: true },
  { id: `edit:${id}`, title: '✏️ Edit' },
];

const LEFT_OUT = {
  code: '🔒 There was a PIN or a code in what you wrote with it, so I left all of that out.',
  balance: '🔒 I left your balance out of the note.',
};

/** The file is safe, but the amount has to come from the sender. */
async function askAboutSlip(ctx, { entry, reason, leftOut }, extraIds) {
  await setSession(ctx.user.phone, 'slip', { id: entry.id, askedAt: Date.now() });
  const known = entry.merchant === 'Unknown merchant' ? '' : ` from *${entry.merchant}*`;
  const question = reason === 'busy'
    ? "📸 I saved your slip, but I can't read it right now. How much was it, and where?\n_For example: 120 at Spar_"
    : `📸 I saved your slip${known}, but I can't make out the total. How much was it?\n_For example: ${known ? '120' : '120 at Spar'}_`;
  const id = await ctx.reply(paragraphs(question, LEFT_OUT[leftOut]), [{ id: `undo:${entry.batchId}`, title: '🗑️ Delete it' }]);
  await ctx.remember([id, ctx.messageId, ...extraIds], [entry]);
  return id;
}

/** "120 at Spar", as the answer to the question above. */
export async function answerSlip(ctx, { id }, text) {
  const slip = await prisma.receipt.findFirst({ where: { id, userId: ctx.user.id, total: 0 }, select: { id: true } });
  if (!slip) return false; // deleted, or changed on the dashboard
  const change = parseCorrection(text, { ...ctx, replying: true });
  if (change?.action === 'patch') { await applyPatch(ctx, id, change.patch); return true; }
  const parsed = parseQuickAdd(text, ctx);
  if (parsed?.length !== 1) return false;
  await applyPatch(ctx, id, asPatch(ctx, parsed[0]), { learn: false });
  return true;
}

/** A typed expense, as a change to one that is there: only what it says. */
function asPatch(ctx, { amount, currency, merchant, category, paymentMethod, accountId, note, tags, date, tip, isBusiness, isPrivate }) {
  const known = { currency, merchant, category, paymentMethod, accountId, note, tip, isBusiness, isPrivate, addTags: tags.length ? tags : null, date: date === ctx.today ? null : date };
  return { total: amount, ...Object.fromEntries(Object.entries(known).filter(([, value]) => value)) };
}

/** "Coffee 50*" after "tea 45": the new words take the place of what was there. A shop that was named stays, when it sells that. */
export async function replaceWith(ctx, entry, said) {
  const { category, ...patch } = asPatch(ctx, said);
  const isSameShop = findMerchant(entry.merchant, { isName: true }) && !findMerchant(said.merchant, { isName: true }) && [null, entry.category].includes(said.category);
  if (isSameShop) delete patch.merchant;
  else if (merchantKey(said.merchant) !== merchantKey(entry.merchant)) patch.category = category || await categoryOfShop(ctx.user.id, said.merchant) || 'other';
  await priceSlip(ctx, entry, patch) || await applyPatch(ctx, entry.id, withRefund(entry, patch), { learn: false });
  return true;
}

/** A note for "undo". Shares that were there before come back then, to the cent. */
export const splitDone = (ctx, entry, before) => ctx.done('split', { id: entry.id, about: entry.id, ...(before.some(d => !d.isClaim && !d.settledAt) && { before }) });
const splitText = (ctx, shares) => `🤝 Split: ${owedText(shares, ctx.user.currency)}. Send *owed* to see who owes what.`;

/** Split an expense equally with these people, and say who owes what. */
export async function splitNote(ctx, entry, people, ways) {
  const [names, before] = await Promise.all([asListed(ctx.user, people), sharesOf(ctx.user, entry.id)]);
  const shares = await splitEntry(ctx.user, entry.id, names, ways);
  await splitDone(ctx, entry, before);
  return splitText(ctx, shares);
}

/**
 * The same, when they said how much each of them pays.
 * @param {{ person: string, amount: number }[]} said - in their own currency
 * @param {{ instead?: boolean }} [options] - instead: nobody else shares it any more
 */
export async function shareNote(ctx, entry, said, options) {
  const before = await sharesOf(ctx.user, entry.id);
  const names = await asListed(ctx.user, said.map(s => s.person));
  const shares = await shareEntry(ctx.user, entry.id, said.map((s, i) => ({ ...s, person: names[i] || s.person })), options);
  await splitDone(ctx, entry, before);
  return splitText(ctx, shares);
}

/**
 * Share an expense the way they said: equally, or with what each of them pays.
 * @param {{ people: string[], ways?: number, shares?: Object[] }} said - from readPeople() or parseCorrection()
 */
export async function splitAs(ctx, entry, { people, ways, shares }) {
  if (!shares) return splitNote(ctx, entry, people, ways);
  return shareNote(ctx, entry, await Promise.all(shares.map(async s => ({ person: s.person, amount: (await inOwnMoney(ctx, { currency: entry.currency, ...(s.currency && { currency: s.currency }), amount: s.amount })).amount }))));
}

/** @param {{ person: string, amount: number, left?: number }} claim - left: what still counts as spent; not said when it is not known yet */
function claimNote({ person, amount, left }, entry, { currency }, { isOneOfMany = false } = {}) {
  const name = `🧾 ${isOneOfMany ? `${entry.merchant}: ` : ''}*${person}* pays back`;
  if (entry.homeTotal - amount < 0.005) return `${name} all of it, so it does not count as your spending.`;
  const own = left === undefined ? '' : left > 0.004 ? ` The other ${formatMoney(left, currency)} counts as spent.` : ' Nothing of it counts as your spending now.';
  return `${name} *${formatMoney(amount, currency)}* of it.${own}`;
}

/** Somebody else pays an expense back, all of it or a part. Without a name, whoever did so last time. */
export async function claimFor(ctx, entry, { person, amount: said, currency, drop }) {
  const { user, today, custom } = ctx;
  const about = entryLine(entry, user, today, custom);
  if (drop) {
    const [before] = await dropShares(user, entry.id, { isClaim: true });
    if (before) await ctx.done('claim', { id: entry.id, before });
    return ctx.reply(before ? `👍 Nobody pays this back, so it counts as your own spending.\n${about}` : `There is no open claim on this one.\n${about}`);
  }
  const who = person || await lastClaimant(user);
  if (!who) {
    await setSession(user.phone, 'claim', { id: entry.id, amount: said, currency });
    return ctx.reply(`Who pays *${entry.merchant}* back? For example your employer, a client or the medical aid.`);
  }
  // In the currency of the expense, unless they said another.
  const amount = !said ? undefined : currency && currency !== entry.currency ? (await inOwnMoney(ctx, { amount: said, currency })).amount
    : round2(Math.abs(said * entry.homeTotal / entry.total));
  const claim = await claimEntry(user, entry.id, { person: who, amount });
  const id = await ctx.reply(paragraphs(about, `${claimNote(claim, entry, user)}\n_Send *claims* for the list, and *${claim.person} paid* once the money is in._`), [
    { id: claim.replaced ? `claim:back:${entry.id}:${claim.replaced.amount}:${claim.replaced.person}` : `claim:drop:${entry.id}`, title: '↩️ Undo' },
    { id: 'cmd:claims', title: '🧾 All claims' },
  ]);
  await Promise.all([ctx.remember(id, [entry]), ctx.done('claim', { id: entry.id, about: entry.id, before: claim.replaced, messageId: id })]);
}

// ── One slip, several categories ─────────────────────────────────────────────

const bare = word => normalizeMerchant(word).replace(/(?:es|s)$/, '');

/**
 * "200 of that was gifts", "the doll was a gift": parts to take out of a slip, or a
 * change when it is about all of it. Null when it is about something that is not there.
 * @returns {{ parts: Object[] } | { patch: Object } | null}
 */
function readPart(entry, { amount, item, ...place }) {
  if (!item) return Math.abs(amount - Math.abs(entry.total)) < 0.005 ? { patch: place } : { parts: [{ amount, ...place }] };
  const items = entry.items || [];
  const names = item.split(/\s*(?:,|&|\band\b)\s*(?:the\s+)?/i).map(bare).filter(Boolean);
  const isMeant = name => names.some(wanted => ` ${name.split(' ').map(bare).join(' ')} `.includes(` ${wanted} `));
  const found = items.filter(i => isMeant(normalizeMerchant(i.name)));
  // All of it: "the lunch was for work".
  if (found.length ? found.length === items.length : [entry.merchant, entry.note].some(text => text && isMeant(normalizeMerchant(text)))) return { patch: place };
  return found.length ? { parts: [{ items: found.map(i => i.id), ...place }] } : null;
}

/**
 * "Milk was 38", of a list that they typed, like "checkers: bread 20, milk 35". The whole of it changes along.
 * @param {string|null} text - the message, to ask first whether it is something new. Null when there is no doubt
 * @returns {Promise<boolean>} false when it was not on that list
 */
export async function priceItem(ctx, { id }, name, amount, text = null) {
  const entry = await ownEntry(ctx.user, id);
  const items = entry.items || [];
  const isList = ['text', 'voice'].includes(entry.source) && !entry.slipId && items.length > 1 && round2(items.reduce((n, i) => n + i.total, 0)) === Math.abs(entry.total);
  const wanted = bare(name);
  const [item, ...more] = isList ? items.filter(i => ` ${normalizeMerchant(i.name).split(' ').map(bare).join(' ')} `.includes(` ${wanted} `)) : [];
  if (!item || more.length || !(amount > 0)) return false;
  if (text) {
    const line = entryLine(entry, ctx.user, ctx.today, ctx.custom);
    const price = formatMoney(item.total, entry.currency);
    const isNew = { id: cut(`log:${text}`, 256), title: '➕ Something new', also: 'new|another(?: one)?|both' };
    await (item.total === amount
      ? ctx.refuse(`👍 *${item.name}* is on this list already, for ${price}:\n${line}\n\nWas there more?`, [{ ...isNew, isYes: true }, { id: 'never-mind', title: 'No, the same', also: '(?:it (?:is|was) )?the same(?: one)?', isNo: true }])
      : ctx.refuse(`🤔 *${item.name}* was ${price} on this list. Should it be *${formatMoney(amount, entry.currency)}*, or is that something new?\n${line}`, [
        { id: cut(`item:${id}:${amount}:${name}`, 256), title: '✏️ Change it', also: 'yes|(?:it |that )?should be.*', isYes: true }, isNew,
      ]));
    return true;
  }
  const now = items.map(i => (i === item ? { ...i, total: amount, unitPrice: null } : i));
  await applyPatch(ctx, id, withRefund(entry, { total: round2(now.reduce((n, i) => n + i.total, 0)), items: now }), {
    also: async after => ({ text: `${item.name}: *${formatMoney(amount, after.currency)}*` }),
  });
  return true;
}

/** Do that, and show the result. False when there is nothing to do it with. */
async function divideAs(ctx, entry, said) {
  const { share, ...part } = said;
  const read = readPart(await ownEntry(ctx.user, entry.id), part);
  if (read?.patch) await applyPatch(ctx, entry.id, read.patch);
  if (read?.parts) await divide(ctx, entry.id, read.parts, { share });
  return Boolean(read);
}

/**
 * "Groceries 200, pets 150": what goes elsewhere. The part that was under it already stays, and otherwise the first of them takes its place.
 * @param {Object[]} list - from partsIn() in quickAdd.js. One of them can be what is left of it
 * @returns {{ text: string, isOpen?: boolean } | { patch: Object|null, parts: Object[], note: string|false }} text: why it is not done. isOpen: they did not say how much goes where
 */
function partsOver(entry, list) {
  const money = n => formatMoney(n, entry.currency);
  const whole = Math.abs(entry.total);
  const nameOf = p => (p.isBusiness ? 'work' : categoryLabel(p.category || entry.category));
  const open = list.filter(p => !p.amount && !p.share);
  if (open.length > 1) {
    const each = round2(whole / list.length);
    return { text: `➗ How much of the *${money(whole)}* goes to ${listOf(list.map(nameOf))}? Send the amounts in that order, like *${list.map(() => each).join(', ')}*.`, isOpen: true };
  }
  // "Half groceries, half pets" is all of it, whatever it rounds to.
  const isAll = list.every(p => p.share) && Math.abs(list.reduce((n, p) => n + p.share, 0) - 1) < 0.001;
  const rest = open[0] || (isAll ? list.at(-1) : null);
  const amounts = list.map(p => (p === rest ? 0 : p.amount || round2(whole * p.share)));
  let sum = round2(amounts.reduce((n, a) => n + a, 0));
  if (sum > whole) return { text: `🤔 That comes to *${money(sum)}*, and *${entry.merchant}* was ${money(whole)}, so I did not divide it.` };
  if (rest && sum === whole) return { text: `🤔 That is all of the *${money(whole)}* already, so nothing is left for ${nameOf(rest)}. I did not divide it.` };
  if (rest) { amounts[list.indexOf(rest)] = round2(whole - sum); sum = whole; }

  const staysHere = p => (p.category || entry.category) === entry.category && (p.isBusiness ?? entry.isBusiness) === entry.isBusiness;
  const parts = list.map(({ name, share, ...p }, i) => ({ ...p, amount: amounts[i] })).filter(p => !staysHere(p));
  if (!parts.length) return { text: `👍 All of *${entry.merchant}* is under ${categoryLabel(entry.category)} already.` };
  // The entry itself becomes one of the parts, and one that names no category ("the rest is for work") keeps the slip's own.
  const own = parts.findIndex(p => (p.category || entry.category) === entry.category);
  const [{ amount, note, ...patch } = {}] = sum === whole && parts.length === list.length ? parts.splice(Math.max(own, 0), 1) : [];
  return {
    // What a part does not say is as it was on the slip, and not as the first part is now.
    parts: amount ? parts.map(p => ({ ...p, category: p.category || entry.category, isBusiness: p.isBusiness ?? entry.isBusiness })) : parts,
    patch: amount ? { ...patch, ...(note && !entry.note && { note }) } : null,
    note: sum < whole && parts.length < list.length && `The other ${money(round2(whole - sum))} stays under ${categoryLabel(entry.category)}.`,
  };
}

/** Divide all of a slip in one go. */
async function divideOver(ctx, { id }, list) {
  const { user, today } = ctx;
  const entry = await ownEntry(user, id);
  if (entry.slipId) {
    const [main, ...others] = await slipParts(user, entry);
    return ctx.ask(`➗ *${main.merchant}* is divided already. Shall I put it together again? Then you can divide it anew.\n${dividedCard(main, others, ctx)}`, [
      { id: `join:${main.id}`, title: '↩️ Put together', isYes: true }, { id: 'never-mind', title: 'Leave it', isNo: true },
    ]);
  }
  const { text, isOpen, patch, parts, note } = partsOver(entry, list);
  if (isOpen) {
    const places = list.map(({ name, category, isBusiness }) => ({ name, category, isBusiness }));
    const sentId = await ctx.reply(text, [{ id: `say:divide it: ${evenly(places, Math.abs(entry.total))}`, title: '➗ The same for each' }]);
    return Promise.all([setSession(user.phone, 'parts', { id, places }), ctx.remember([sentId], [entry])]);
  }
  if (text) return ctx.reply(text);
  if (!parts.length) return applyPatch(ctx, id, patch);
  const changed = patch && await updateEntry(user, id, patch, { today, learn: false });
  // Putting it together again also joins the notes of the parts.
  const before = { ...(changed && restorePatch(changed.before, changed.entry)), ...(parts.some(p => p.note) && { note: entry.note }) };
  return divide(ctx, id, parts, { before: Object.keys(before).length ? before : null, note });
}
/** The same amount for each of them, in words: "groceries 175, the rest pets". */
export const evenly = (places, whole) => places.map(({ name }, i) => (i < places.length - 1 ? `${name} ${round2(whole / places.length)}` : `the rest ${name}`)).join(', ');

/** Divide a slip that was only just saved. */
async function divideNew(ctx, entry, list) {
  const { user, today } = ctx;
  const { text, isOpen, patch, parts, note } = partsOver(entry, list);
  if (isOpen) return { note: `➗ To divide it, send how much goes where, for example *divide it: ${evenly(list, Math.abs(entry.total))}*.` };
  if (text) return { note: text };
  const main = patch ? (await updateEntry(user, entry.id, patch, { today, learn: false })).entry : entry;
  if (!parts.length) return { entry: main };
  const divided = await divideEntry(user, entry.id, parts, { today });
  return { entry: divided.entry, card: paragraphs(dividedCard(divided.entry, divided.parts, ctx), note) };
}

/** What the caption of a slip asked for: "split with Sam", "claim from Acme", "the doll was a gift". */
async function followCaption(ctx, entry, { action, ...said }) {
  const { user, today } = ctx;
  if (said.list) return divideNew(ctx, entry, said.list);
  if (action === 'split') return { note: said.people.length ? await splitAs(ctx, entry, said) : '🤝 Who do you split it with? Reply for example *split with Sam*.' };
  if (action === 'claim') {
    const person = said.person || await lastClaimant(user);
    if (!person) return { note: '🧾 Who pays it back? Send for example *claim from Acme*.' };
    return { note: claimNote(await claimEntry(user, entry.id, { person, amount: said.amount }), entry, user) };
  }
  const { share, percent, ...part } = said;
  const read = readPart(entry, { ...part, ...((share || percent) && { amount: round2(Math.abs(entry.total) * (share || percent / 100)) }) });
  if (read?.patch) return { entry: (await updateEntry(user, entry.id, read.patch, { today, learn: false })).entry };
  if (!read) return { note: `I can't find "${said.item}" on this slip, so I did not divide it.` };
  const { entry: left, parts } = await divideEntry(user, entry.id, read.parts, { today });
  return { entry: left, card: dividedCard(left, parts, ctx) };
}

/**
 * Move parts of an entry to other categories and show what goes where.
 * @param {{ share?: number, before?: Object|null, note?: string|false }} [options] - before: what the entry itself was, when that changed too
 */
async function divide(ctx, id, input, { share, before = null, note } = {}) {
  const { entry, parts, alerts } = await divideEntry(ctx.user, id, input, { today: ctx.today });
  const ids = parts.map(p => p.id);
  const undo = `join:${entry.id}:${ids.join(',')}${before ? `:${JSON.stringify(before)}` : ''}`;
  const [main, ...others] = await slipParts(ctx.user, entry); // also what went elsewhere before this
  const sentId = await ctx.reply(paragraphs(dividedCard(main, others, ctx), note, alerts), [
    { id: undo.length <= 256 ? undo : `join:${entry.id}`, title: '↩️ Undo' }, { id: `edit:${entry.id}`, title: '✏️ Edit' },
  ]);
  await Promise.all([ctx.remember(sentId, [entry]), ctx.done('parts', { id: entry.id, about: entry.id, parts: ids, share, before, messageId: sentId })]);
}

// ── Finding the entry someone means ──────────────────────────────────────────

/** Entries behind the message being replied to, or null without a (known) reply. */
export async function repliedEntries(ctx) {
  if (!ctx.replyTo) return null;
  const refs = await prisma.messageRef.findMany({
    where: { messageId: ctx.replyTo, userId: ctx.user.id }, include: { receipt: true },
  });
  return refs.length ? refs.map(r => r.receipt) : null;
}

/** A slip that was divided is one purchase. */
export function purchases(entries) {
  const whole = entries.filter(e => !e.slipId || e.slipId === e.id);
  return whole.length ? whole : entries.slice(0, 1);
}

/** What the last message did, also when it asked something after that. */
const lastNote = ctx => (ctx.last?.kind === 'asked' ? ctx.last.last : ctx.last);

/** The entry that "it" is: the one that the last message changed, split or claimed, or else the newest one. */
export async function lastOne(ctx) {
  const { about } = lastNote(ctx) || {};
  return (about && await prisma.receipt.findFirst({ where: { id: about, userId: ctx.user.id } })) || latestEntry(ctx.user);
}

/** Every purchase that they reply to, or that the last message saved or changed: "coffee 45, lunch 120", "both were for work". */
export async function savedTogether(ctx) {
  const replied = await repliedEntries(ctx);
  const { kind, batchId, ids } = lastNote(ctx) || {};
  const where = kind === 'entries' && batchId ? { batchId } : ['several', 'undone'].includes(kind) && ids ? { id: { in: ids } } : null; // also when the last change was undone
  if (replied || ctx.replyTo || !where) return purchases(replied || []);
  return purchases(await prisma.receipt.findMany({ where: { ...where, userId: ctx.user.id }, orderBy: { createdAt: 'asc' } }));
}

/** The expense that "Sam owes me half" is about: the one they reply to, or else the one they sent just now. */
export async function justNow(ctx) {
  const [replied, ...more] = await repliedEntries(ctx) || [];
  if (replied) return more.length || replied.type !== 'expense' ? null : replied;
  const note = lastNote(ctx);
  const last = note?.kind === 'undone' && !note.about ? null : note;
  if (ctx.replyTo || (last && !last.about && !['entries', 'split', 'change', 'back', 'undone'].includes(last.kind))) return null;
  const entry = await lastOne(ctx);
  return entry?.type === 'expense' && (last?.about || Date.now() - entry.createdAt < (last ? 24 * 60 : 10) * 60_000) ? entry : null;
}

/** What they logged in the last days, the newest first. */
const logged = ({ user, today }, days) => prisma.receipt.findMany({
  where: { userId: user.id, date: { gte: fromYmd(addDays(today, -days)) } }, orderBy: [{ createdAt: 'desc' }, { date: 'desc' }], take: 500,
});

/**
 * The newest entry with a name, as readName() read it: called that, with those words in it, or in that category.
 * @param {{ days?: number, among?: Object[]|null }} [options] - days: how long ago it was at most; among: the ones to choose from
 * @returns {Promise<null | { entry: Object, by: 'name'|'words'|'category' }>}
 */
export async function findNamed({ user, today, custom }, { name, date, amount }, { days = 366, among = null } = {}) {
  const all = among || await logged({ user, today }, days);
  const onDay = date ? all.filter(e => toYmd(e.date) === date) : all;
  const ofAmount = amount ? onDay.filter(e => Math.abs(e.total) === amount) : [];
  if (!name) return amount || !onDay.length ? (ofAmount.length ? { entry: ofAmount[0], by: 'name' } : null) : { entry: onDay[0], by: 'name' };

  const key = merchantKey(name);
  const words = normalizeMerchant(name).split(' ').filter(word => !/^(?:and|en)$/.test(word)).map(bare).filter(Boolean);
  const isSeveral = /,|\s(?:and|en|&|\+)\s/i.test(name); // "checkers and coffee" is not Checkers
  const category = matchCategory(name, custom, { exact: true });
  // "Lunch" can be what was paid at Nando's, but "sushi" is not the "Coffee" that is there.
  const isLabel = text => [category, categoryLabel(category)].some(label => normalizeMerchant(label) === normalizeMerchant(text));
  const saysWhat = e => !isLabel(e.merchant) && Boolean(matchCategory(e.merchant, custom, { exact: true }));
  const noteOf = e => (isBankName(name) ? '' : e.note || ''); // there it is only what they paid with
  const hasWords = e => {
    const about = new Set(normalizeMerchant(`${e.merchant} ${noteOf(e)}`).split(' ').map(bare));
    return words.length > 0 && words.every(word => about.has(word));
  };
  const isAlike = {
    name: e => (merchantKey(e.merchant) === key || Boolean(noteOf(e) && merchantKey(noteOf(e)) === key)) && (!isSeveral || hasWords(e)),
    words: e => hasWords(e) || (!isSeveral && key.length > 3 && ` ${merchantKey(e.merchant)}`.includes(` ${key}`)), // "wool"
    category: e => Boolean(category) && e.category === category && (isLabel(name) || !saysWhat(e)),
  };
  // What they remember of the amount may be wrong, so the name decides when it does not fit.
  for (const list of [ofAmount, onDay]) {
    for (const [by, test] of Object.entries(isAlike)) {
      const entry = list.find(test);
      if (entry) return { entry, by };
    }
  }
  return null;
}

const JOINT = /\s*,\s*(?:(?:and|en)\s+)?|\s+(?:and|en|&|\+)\s+/gi;
/**
 * "Coffee 45, water and lights and lunch": what they logged under each of these names. The longest name that fits comes first.
 * @returns {Promise<null|{ entries: Object[], missing: string[] }>} null when it is one name, or none of them is there
 */
export async function findEachNamed(ctx, said, { most = 9 } = {}) {
  const joints = [...said.matchAll(JOINT)];
  if (!joints.length || joints.length >= most) return null;
  const [starts, ends] = [[0, ...joints.map(m => m.index + m[0].length)], [...joints.map(m => m.index), said.length]];
  let left = await logged(ctx, 366);
  const [entries, missing] = [[], []];
  for (let from = 0; from < starts.length; from++) {
    let [entry, to] = [null, ends.length];
    while (!entry && to > from) {
      const named = readName(said.slice(starts[from], ends[--to]), ctx.today);
      const found = named && (named.name || named.amount) && await findNamed(ctx, named, { among: left });
      // "Coffee and lunch" is a kind of thing as well, but here it has to be a name.
      if (found && (to === from || found.by !== 'category')) entry = found.entry;
    }
    if (entry) {
      left = left.filter(e => e.id !== entry.id);
      entries.push(entry);
      from = to;
    } else missing.push(said.slice(starts[from], ends[from]).trim().replace(/^(?:the|my|that|this|last)\s+/i, ''));
  }
  return entries.length ? { entries, missing } : null;
}

/** When what they mean was logged by someone else at home: says so. Null when it was not. */
export async function notTheirsNote(ctx, named) {
  const { user, today } = ctx;
  if (!user.householdId) return null;
  const others = await prisma.receipt.findMany({
    where: { householdId: user.householdId, userId: { not: user.id }, date: { gte: fromYmd(addDays(today, -60)) } }, orderBy: [{ createdAt: 'desc' }, { date: 'desc' }], take: 300,
  });
  const { entry, by } = await findNamed(ctx, named, { among: others }) || {};
  const owner = by && by !== 'category' && (await getHousehold(user))?.members.find(m => m.id === entry.userId);
  return owner ? `👪 ${memberName(owner)} logged this one, so only they can change or remove it:\n${entryLine(asSlip(entry), user, today, ctx.custom)}` : null;
}

const RECENT_MS = 3 * 86_400_000; // for "50 not 45", which can be a few messages back
const goneText = 'That expense is no longer there.';
const unknownMessage = "I can't tell which expense that message was about. Send *recent* to see the latest ones, or change it on your dashboard.";

// ── Corrections ──────────────────────────────────────────────────────────────

/** "Should this one be that, or is that something new?" */
export async function askIfNew(ctx, entry, said, text) {
  const { user, today, custom } = ctx;
  await ctx.refuse(`🤔 Should this one be *${said.merchant}* for *${formatMoney(said.amount, said.currency || entry.currency)}*, or is that something new?\n${entryLine(asSlip(entry), user, today, custom)}`, [
    { id: cut(`is:${entry.id}:${text}`, 256), title: '✏️ Change it', also: 'yes|(?:it |that )?should be.*', isYes: true }, { id: cut(`log:${text}`, 256), title: '➕ Something new', also: 'new|another(?: one)?|both' },
  ]);
  return true;
}

/**
 * "Petrol 600", as an answer to the message about something. It changes what has that name or that price. Otherwise it need not be
 * about it: a message is easily swiped by accident, or just to write.
 * @param {Object|null} change - what parseCorrection() made of it. Null when it says more, like a new expense does.
 * @returns {Promise<boolean|null>} false when it is something new, null when there is no thing with a price in it
 */
async function answerWithThing(ctx, replied, change, text) {
  const [said, ...more] = parseQuickAdd(text, ctx) || [];
  if (!said?.merchant || said.unsure || said.recurring || more.length) return null;
  const all = purchases(replied);
  const found = await findNamed(ctx, { name: said.merchant, date: null, amount: null }, { among: all });
  const ofPrice = all.filter(e => Math.abs(asSlip(e).total) === said.amount);
  const isIt = found && found.by !== 'category';
  if (isIt && change) return applyChange(ctx, found.entry, change, text);
  if (isIt || ofPrice.length === 1) return replaceWith(ctx, isIt ? found.entry : ofPrice[0], said);
  return Boolean(change) && all.length === 1 && all[0].type === said.type && askIfNew(ctx, all[0], said, text);
}

/**
 * Apply a message such as "it was 50" to an earlier entry.
 * @returns {Promise<boolean>} false when the message is not a correction
 */
export async function tryCorrection(ctx, text) {
  const { user } = ctx;
  const replied = await repliedEntries(ctx);
  const change = parseCorrection(text, { ...ctx, replying: Boolean(replied) });
  if (replied && (!change || (change.isLoose && change.patch.total))) {
    const answered = await answerWithThing(ctx, replied, change, text);
    if (answered !== null) return answered;
  }
  if (!change) return false;
  // "Tag petrol durban" is about the petrol, when there is some.
  const named = !ctx.replyTo && change.patch?.addTags?.length > 1 && parseNamedChange(text, ctx);
  const found = named && await findNamed(ctx, named, { days: 14 });
  if (found && found.by !== 'category') return applyChange(ctx, found.entry, parseCorrection(named.said, ctx), named.said);

  const together = ['undo', 'mistake', 'unknown-category'].includes(change.action) ? [] : await savedTogether(ctx);
  if (together.length > 1) {
    const [only, ...more] = change.was ? together.filter(entry => hasBeen(entry, change.was)) : [];
    if (only && !more.length) return applyChange(ctx, only, change, text);
    if (!change.was || replied) return askWhichOf(ctx, together, text, { change });
  }
  if (change.action === 'undo') {
    if (replied?.length === 1) await removeEntry(ctx, replied[0]);
    else if (replied) await replyRemoved(ctx, await deleteBatch(user, replied[0].batchId));
    else if (ctx.replyTo) await ctx.reply(unknownMessage);
    else await askWhatToUndo(ctx);
    return true;
  }
  if (change.action === 'mistake' && !ctx.replyTo) {
    // An expense can also need a change. Whatever else was done goes.
    await (ABOUT_EXPENSE.has(ctx.last?.kind) ? askWhatToUndo(ctx) : cancel(ctx));
    return true;
  }
  const entry = replied ? replied[0] : ctx.replyTo ? null : await entryFor(ctx, change);
  if (entry && change.was && !hasBeen(entry, change.was) && isCalled(change.was)) return false;
  if (!entry && (change.onlyNow || change.was || /^typo\b/i.test(text)) && !ctx.replyTo) return false; // Typo is a shop too
  if (!entry && change.action !== 'unknown-category') {
    await ctx.reply(ctx.replyTo ? unknownMessage : 'There is no recent expense to change. Reply to one of my messages to pick an older one.');
    return true;
  }
  return applyChange(ctx, entry, change, text);
}

const MOST_CHOICES = 10; // in one menu
const MAX_ROW_ID = 200; // characters behind a line of a menu
// What can be true of everything in one message. Each thing has its own price and name.
const OF_ALL = new Set(['date', 'isBusiness', 'isPrivate', 'paymentMethod', 'accountId', 'unkept', 'addNote', 'addTags', 'category', 'taxCategory']);
// So can the shop where they got it.
export const canBeAll = ({ action, patch, people, shares, person, amount, drop }) => (action === 'patch' && Object.keys(patch).every(key => OF_ALL.has(key) || (patch.isPlace && ['merchant', 'isPlace'].includes(key))))
  || (action === 'split' && people.length > 0 && !shares) || (action === 'claim' && Boolean(person) && !amount && !drop);

/**
 * "It was 130" after "coffee 45, lunch 120": which of them, or all?
 * @param {string} text - what they said
 * @param {{ change?: Object, act?: string }} options - change: from parseCorrection(). act: what the buttons do with an entry and the words
 * @returns {Promise<true>}
 */
export async function askWhichOf(ctx, entries, text, { change, act = 'as' } = {}) {
  const names = entries.map(e => cut(e.merchant, 20).trim());
  const titles = new Set(names).size === names.length ? names : entries.map((e, i) => `${cut(names[i], 10).trim()} ${formatMoney(e.total, e.currency, { decimals: 0 })}`);
  const { batchId } = entries[0];
  const all = change && canBeAll(change) && entries.every(e => e.batchId === batchId)
    && { id: `all:${batchId}:${text}`, title: entries.length === 2 ? 'Both of them' : `All ${entries.length}`, also: '(?:for )?(?:both|all|every(?:thing|\\s?one))(?: (?:of )?(?:it|them|\\d+))?' };
  const choices = [...(all ? [all] : []), ...entries.map((e, i) => ({ id: `${act}:${e.id}:${text}`, title: titles[i] }))];
  const canChoose = choices.length <= MOST_CHOICES && new Set(titles).size === titles.length && choices.every(c => c.id.length <= MAX_ROW_ID);
  const lines = entryLines(entries.slice(0, MOST_CHOICES), ctx.user, ctx.today, ctx.custom).join('\n');
  await ctx.ask(`🤔 ${all ? `*${text.charAt(0).toUpperCase()}${text.slice(1)}*: which` : 'Which'} one do you mean?\n${lines}${canChoose ? '' : '\n\nSend it with its name, like *change coffee to 40*.'}`, canChoose ? choices : []);
  return true;
}

/** What a change says, for several entries at once: "Yesterday · Cash · 💼 Business". */
const inWords = ({ date, merchant, paymentMethod, category, isBusiness, isPrivate, addTags, addNote }, { today, custom }) => [
  merchant, date && relativeDay(date, today), paymentMethod, category && `${categoryEmoji(category, custom)} ${categoryLabel(category)}`,
  isBusiness !== undefined && (isBusiness ? '💼 Business' : '👤 Personal'), isPrivate !== undefined && (isPrivate ? '🔒 Private' : '👪 Shared'),
  addTags?.map(tag => `#${tag.replace(/^#/, '')}`).join(' '), addNote && `📝 ${addNote}`,
].filter(Boolean).join(' · ');

const ALONE = '🔒 *Only you see your expenses*, as long as you are not in a household.';

/** Make several changes without a word: gives what was done, to answer and undo it as one. */
export async function quietly(ctx, work) {
  const list = [];
  await work({ ...ctx, last: null, reply: async () => null, remember: async () => {}, done: async (kind, { messageId, ...data }) => { list.push({ kind, ...data }); } });
  return list;
}

const changeOne = (ctx, entry, { action, patch, ...others }) => (action === 'split' ? splitAs(ctx, entry, others)
  : action === 'claim' ? claimFor(ctx, entry, others) : applyPatch(ctx, entry.id, atPlace(entry, patch, ctx.custom), { learn: false }));

/**
 * One answer to several changes, with one "undo".
 * @param {Object[]} list - what quietly() gave
 */
export async function replySeveral(ctx, text, entries, list, buttons = []) {
  const key = nanoid(8);
  const id = await ctx.reply(text, [{ id: `several:${key}`, title: '↩️ Undo' }, ...buttons]);
  const ids = entries.map(e => e.id);
  await Promise.all([ctx.remember(id, entries), ctx.done('several', { key, list, ids, ...(ids.length === 1 && { about: ids[0] }), messageId: id })]);
  return id;
}

/** The same change to several entries, with one answer and one "undo". */
export async function changeAll(ctx, entries, change) {
  const { user, today, custom } = ctx;
  const { action, patch } = change;
  const list = await quietly(ctx, async quiet => { for (const entry of entries) await changeOne(quiet, entry, change); });
  if (!list.length) return ctx.reply(patch && 'isPrivate' in patch && !user.householdId ? ALONE : '👍 *It says that already*');
  const now = await prisma.receipt.findMany({ where: { id: { in: entries.map(e => e.id) } }, orderBy: { createdAt: 'asc' } });
  const texts = entryLines(now, user, today, custom);
  const lines = await Promise.all(now.map(async (entry, i) => {
    const open = action === 'patch' ? [] : (await sharesOf(user, entry.id)).filter(d => !d.settledAt && d.isClaim === (action === 'claim'));
    if (!open.length) return texts[i];
    return `${texts[i]}\n   ${action === 'claim' ? `🧾 *${open[0].person}* pays it back` : `🤝 ${capital(owedText(open, user.currency))}`}`;
  }));
  const words = action === 'patch' ? inWords(patch, ctx) : '';
  return replySeveral(ctx, `✏️ *Updated ${now.length === 2 ? 'both' : `all ${now.length}`}*${words && `: ${words}`}\n${lines.join('\n')}`, now, list);
}

// ── A slip that was divided ──────────────────────────────────────────────────

const OF_EACH_PART = new Set(['isBusiness', 'taxCategory']);
const sumOf = entries => round2(entries.reduce((n, e) => n + Math.abs(e.total), 0));

/** What a divided slip is after a change, with who shares it. */
async function replyWithParts(ctx, entry, list, { isClaim = false } = {}) {
  const [main, ...others] = await slipParts(ctx.user, entry);
  if (!list.length) return ctx.reply('👍 *It says that already*');
  const open = [main, ...others].flatMap(p => p.debts).filter(d => !d.settledAt && d.isClaim === isClaim);
  const each = [...Map.groupBy(open, d => d.person).values()].map(ds => ({ ...ds[0], amount: round2(ds.reduce((n, d) => n + d.amount, 0)) }));
  const shared = each.length && (isClaim ? `🧾 *${each[0].person}* pays all of it back.` : `🤝 Split: ${owedText(each, ctx.user.currency)}. Send *owed* to see who owes what.`);
  return replySeveral(ctx, paragraphs(dividedCard(main, others, ctx), shared), [main], list, [{ id: `edit:${main.id}`, title: '✏️ Edit' }]);
}

/** Give its parts other amounts. Who pays back something of the slip still pays that. */
async function reprice(ctx, parts, work) {
  const list = await quietly(ctx, work);
  // "Undo" starts at the end of the list: once every part has its old amount again, so has everyone's share.
  return list.length && await rescaleSlip(ctx.user, parts) ? [{ kind: 'shares', parts: parts.map(({ id, debts }) => ({ id, debts })) }, ...list] : list;
}

/** They say that all of it was less than what went to other categories. */
function askToJoin(ctx, main, others, amount) {
  const money = n => formatMoney(n, main.currency);
  const total = Math.sign(main.total) * amount;
  return ctx.ask(`⚠️ ${money(sumOf(others))} of *${main.merchant}* went somewhere else, so all of it can't be *${money(amount)}*. Make it one expense of ${money(amount)} again?\n${dividedCard(main, others, ctx)}`, [
    { id: `join:${main.id}::${JSON.stringify({ total })}`, title: '➕ Put together', also: '(?:put|bring) (?:it|them) (?:back )?together(?: again)?|join.*', isYes: true }, { id: 'never-mind', title: 'Leave it', isNo: true },
  ]);
}

/** All of a divided slip came to this. Its main part makes up the difference, unless the other one was "half" of it. */
async function changeWhole(ctx, entry, amount, patch = {}) {
  const [main, ...others] = await slipParts(ctx.user, entry);
  const { kind, about, share } = lastNote(ctx) || {};
  const isShare = kind === 'parts' && about === main.id && share && others.length === 1;
  const other = isShare ? round2(amount * share) : sumOf(others);
  if (other >= amount) return askToJoin(ctx, main, others, amount);
  const list = await reprice(ctx, [main, ...others], async quiet => {
    if (isShare) await applyPatch(quiet, others[0].id, withRefund(others[0], { total: other }));
    await applyPatch(quiet, main.id, withRefund(main, { ...patch, total: round2(amount - other) }));
  });
  return replyWithParts(ctx, main, list);
}

/** One part came to this, and the rest of the slip to more or less. */
async function changePart(ctx, part, amount, patch = {}) {
  const parts = await slipParts(ctx.user, part);
  const [main] = parts;
  const left = round2(sumOf(parts) - sumOf(parts.filter(p => p.id !== part.id && p !== main)) - amount);
  if (!(left > 0)) return ctx.reply(`⚠️ The whole slip is ${formatMoney(sumOf(parts), main.currency)}, so a part of it can't be ${formatMoney(amount, main.currency)}.`);
  const list = await reprice(ctx, parts, async quiet => {
    await applyPatch(quiet, part.id, withRefund(part, { ...patch, total: amount }));
    await applyPatch(quiet, main.id, withRefund(main, { total: left }));
  });
  return replyWithParts(ctx, main, list);
}

/**
 * "It was 700" is about all of a slip that was divided over several categories, and "it was 40" about the small part of it.
 * @param {{ isWorkedOut?: boolean }} options - see applyChange()
 * @returns {Promise<boolean>} false when it was not divided, or when this is not about the price
 */
async function priceSlip(ctx, entry, { total: said, currency, ...patch }, { isWorkedOut } = {}) {
  const isPrice = said > 0 && [undefined, null, entry.currency].includes(currency) && !('refund' in patch);
  const parts = entry.slipId && isPrice ? await slipParts(ctx.user, entry) : [];
  if (parts.length < 2) return false;
  const [main, ...others] = parts;
  const money = n => formatMoney(n, main.currency);
  const isMore = !hasBeen(entry, patch); // more than a new price
  if (isWorkedOut) await replyWithParts(ctx, main, await reprice(ctx, parts, quiet => applyPatch(quiet, entry.id, withRefund(entry, { ...patch, total: said }))));
  else if (entry.id !== main.id) await changePart(ctx, entry, said, patch);
  else if (said >= sumOf(parts) || (isMore && said > sumOf(others))) await changeWhole(ctx, main, said, patch);
  else if (isMore) await askToJoin(ctx, main, others, said);
  else if (others.length === 1 && said <= sumOf(others) && sumOf(others) <= Math.abs(main.total)) await changePart(ctx, others[0], said); // "50 of it was chips", "it was 40"
  else {
    const name = p => cut(`${categoryEmoji(p.category, ctx.custom)} ${categoryLabel(p.category)}${p.isBusiness ? ' 💼' : ''}`, 20);
    await ctx.ask(`🤔 Was *${money(said)}* all of it, or one part?\n${dividedCard(main, others, ctx)}`, [
      { id: `whole:${main.id}:${said}`, title: 'All of it', also: '(?:the )?(?:whole|total|slip|everything|all)(?: (?:slip|thing|lot))?' },
      ...others.map(p => ({ id: `part:${p.id}:${said}`, title: name(p) })),
    ]);
  }
  return true;
}

/**
 * "Split with Sam", "claim from Acme" and "for work" are about every part of a slip that was divided.
 * @returns {Promise<boolean>} false when it was not divided, or when this is about one part
 */
async function changeParts(ctx, entry, change) {
  const { action, patch } = change;
  const isForAll = action === 'patch' ? Object.keys(patch).every(key => OF_EACH_PART.has(key)) : canBeAll(change);
  const parts = entry.slipId && isForAll ? await slipParts(ctx.user, entry) : [];
  if (parts.length < 2) return false;
  const list = await quietly(ctx, async quiet => { for (const part of parts) await changeOne(quiet, part, change); });
  await replyWithParts(ctx, entry, list, { isClaim: action === 'claim' });
  return true;
}

/** Remove an entry that they can see. Of a slip that was divided: all of it, or only a part? */
async function removeEntry(ctx, entry) {
  const isWhole = entry.slipId === entry.id && (await slipParts(ctx.user, entry)).length > 1;
  await (isWhole ? askToDelete(ctx, entry) : replyRemoved(ctx, await deleteEntry(ctx.user, entry.id)));
}

/** What was done with an entry, under its line. A reply to that message is about the same entry. */
export async function replyAbout(ctx, entry, note) {
  await ctx.remember(await ctx.reply(paragraphs(entryLine(entry, ctx.user, ctx.today, ctx.custom), note)), [entry]);
  return true;
}

/**
 * Do what someone said about an entry.
 * @param {Object} change - from parseCorrection(). isWorkedOut: the new amount is for this entry, also when it is a part of a slip
 * @param {string} text - the words it was read from
 * @returns {Promise<boolean>} false when it is about a part of the slip that is not there
 */
export async function applyChange(ctx, entry, change, text) {
  const { user, today, custom } = ctx;
  if (entry && await changeParts(ctx, entry, change)) return true;
  if (change.action === 'mistake') {
    await askToDelete(ctx, entry, 'Remove');
    return true;
  }
  if (change.action === 'unknown-category') {
    await ctx.reply(`I don't have a category called "${change.name}". Send *categories* to see them, or *add category ${change.name}* to make it.`);
    return true;
  }
  if (change.action === 'split') {
    // "Share it", when it was kept private: it can be seen again.
    if (change.isShare && entry.type === 'expense' && user.householdId && !entry.householdId) {
      const housemates = await housematesOf(user);
      if (change.people.every(name => housemateCalled(housemates, name))) return applyChange(ctx, entry, { action: 'patch', patch: { isPrivate: false } }, text);
    }
    if (!change.people.length || await isNobodyKnown(user, change.people)) {
      await setSession(user.phone, 'split', { id: entry.id, ways: change.ways });
      await ctx.reply(`Who are you splitting ${entry.merchant} with?`);
      return true;
    }
    return replyAbout(ctx, entry, await splitAs(ctx, entry, change));
  }
  if (change.action === 'repeat') {
    await repeatEntry(ctx, entry, change.recurring);
    return true;
  }
  if (change.action === 'ask') {
    await (change.field ? askField(ctx, entry, change.field) : showEditMenu(ctx, entry.id));
    return true;
  }
  if (change.action === 'claim') {
    await claimFor(ctx, entry, change);
    return true;
  }
  if (change.action === 'tax') {
    await ctx.ask(`🗂️ What do you keep *${entry.merchant}* for, for your tax?`, [
      { id: `as:${entry.id}:for work`, title: '💼 For work', also: '(?:my |the )?(?:work|business|job)' }, { id: `as:${entry.id}:tax medical`, title: '🩺 Medical', also: 'health|doctor|medicine' },
      { id: `as:${entry.id}:tax donation`, title: '🎁 Donation', also: 'charity' },
    ], { typed: ['home office', 'retirement', 'travel'].map(kind => ({ id: `as:${entry.id}:tax ${kind}`, title: kind })) });
    return true;
  }
  if (change.list) {
    await divideOver(ctx, entry, change.list);
    return true;
  }
  if (change.action === 'divide') {
    const { action, ...part } = change;
    if (await divideAs(ctx, entry, part)) return true;
    if (!ctx.replyTo) return false; // it may be about another expense (named.js)
    await ctx.reply(notOnSlip(part));
    return true;
  }

  const { thing, ...said } = atPlace(entry, change.patch, custom);
  const isRenamed = namedAfter(entry, thing, change, custom);
  const patch = { ...said, ...(isRenamed && { merchant: shopName(thing) }) };
  if (patch.warrantyUntil || patch.returnBy) Object.assign(patch, readPromises(text, today, toYmd(entry.date))); // from the day it was bought
  await priceSlip(ctx, entry, patch, change) || await applyPatch(ctx, entry.id, withRefund(entry, patch), isRenamed || (patch.note && change.patch.isPlace) ? { learn: false } : {});
  return true;
}

const MEAL = /^(?:lunch|dinner|supper|breakfast|brunch|snacks?|take\s?aways?|middagete|aandete|ontbyt)$/i;
/**
 * "It was juice" after "milk 35" changes the name, and not only the category. A shop keeps its name, and so does
 * "Pizza" when it was lunch. "I mean juice" leaves no doubt.
 */
function namedAfter({ merchant }, thing, { isSure }, custom) {
  if (!thing || findMerchant(merchant, { isName: true })) return false;
  return Boolean(isSure || (isNamedAsThing(merchant, custom) && (MEAL.test(merchant) || !MEAL.test(thing))));
}

/** "Milk" and "Cofee", and not the name of a shop. */
const isNamedAsThing = (merchant, custom) => Boolean(!findMerchant(merchant, { isName: true })
  && (matchCategory(merchant, custom, { exact: true }) || (!/\s/.test(merchant) && matchCategory(merchant, custom))));

/** "It was at Spar", after "milk 17": the shop is the name from now on, and the milk its note. */
function atPlace(entry, { isPlace, ...patch }, custom) {
  const wasThing = isPlace && entry.type === 'expense' && !entry.note && !patch.note && isNamedAsThing(entry.merchant, custom);
  return wasThing ? { category: entry.category, ...patch, note: entry.merchant.toLowerCase() } : patch;
}

const ABOUT_EXPENSE = new Set(['entries', 'split', 'change', 'back']);
const isCalled = was => Boolean(was.merchant || was.thing);
/** Whether an entry has these values: from "checkers not spar" that it is Spar now. */
const hasBeen = (entry, { thing, category, merchant = thing, total, date, isPlace, ...others }) => (!merchant || merchantKey(entry.merchant) === merchantKey(merchant))
  && (Boolean(merchant) || !category || entry.category === category) && (!total || Math.abs(entry.total) === total) && (!date || toYmd(entry.date) === date)
  && Object.entries(others).every(([key, value]) => entry[key] === value);

/** Which entry a correction is about, when they reply to none. */
async function entryFor(ctx, { onlyNow, was }) {
  if (onlyNow) return justNow(ctx);
  const latest = await lastOne(ctx);
  if (!was || !latest || hasBeen(latest, was)) return latest;
  const recent = await prisma.receipt.findMany({
    where: { userId: ctx.user.id, source: { notIn: ['import', 'recurring'] }, createdAt: { gte: new Date(Date.now() - RECENT_MS) } }, orderBy: { createdAt: 'desc' }, take: 50,
  });
  return recent.find(entry => hasBeen(entry, was)) || (isCalled(was) ? null : latest); // how it was paid is often not there
}

const placeName = ({ category, isBusiness }) => (isBusiness ? 'for work' : categoryLabel(category).toLowerCase());
export const notOnSlip = part => `I can't find "${part.item}" on that slip. Say how much it was, like *150 of that was ${placeName(part)}*.`;

/** Money that came back is below zero, and stays so when only the amount is corrected. `refund` says whether it is. */
function withRefund(entry, { refund = entry.total < 0, ...patch }) {
  if (patch.total === undefined && refund === entry.total < 0) return patch;
  const amount = Math.abs(patch.total ?? entry.total);
  // "Salary 5000", "that was a refund": then it was not earned either.
  return refund ? { ...patch, total: -amount, ...(entry.type === 'income' && { type: 'expense' }) } : { ...patch, total: amount };
}

/**
 * Change an entry and show the result.
 * @param {{ learn?: boolean, also?: (entry: Object) => Promise<{ text: string, transfer?: string }> }} [options] - also: what comes with
 *   the change, such as cash that was not spent
 */
export async function applyPatch(ctx, id, { unkept, addNote, ...patch }, { learn, also } = {}) {
  const { user, today, custom } = ctx;
  // Another way of paying takes the place of the one in the note: "Absa card", "from savings".
  if (addNote || patch.accountId || ['Cash', 'Credit card', 'Store account'].includes(patch.paymentMethod)) {
    const note = patch.note ?? (await ownEntry(user, id)).note;
    const now = [withoutSource(note), addNote].filter(Boolean).join(', ');
    if (now !== (note || '')) patch = { ...patch, note: now };
  }
  const { entry, before, learned, bill, shares, alerts } = await updateEntry(user, id, patch, { today, learn });
  const parts = entry.slipId && entry.id === entry.slipId ? await slipParts(user, entry) : undefined;
  const earlier = restorePatch(before, entry);
  if (!Object.keys(earlier).length && !before.needsReview) {
    if (ctx.last) await setSession(user.phone, 'done', ctx.last); // "undo" still means what came before this
    const account = 'accountId' in patch && ctx.accounts.find(a => a.id === entry.accountId);
    const title = 'isPrivate' in patch && !user.householdId ? ALONE : account ? `👍 *It is on ${account.name} already*` : '👍 *It says that already*';
    return ctx.remember(await ctx.reply(entryCard(entry, { user, today, custom, title, parts }), entryButtons(entry).slice(1)), [entry]);
  }
  const more = await also?.(entry);
  const lesson = learned && `🧠 From now on I file ${learned.merchant} under ${categoryLabel(learned.category)}.`;
  const balances = ['accountId', 'loanId', 'homeTotal'].some(key => before[key] !== entry[key])
    ? await accountNote(user, [before, entry].flatMap(movesOf), toYmd(entry.date)) : null;
  const split = shares?.now.length && `🤝 ${owedText(shares.now, user.currency).replace(/^./, c => c.toUpperCase())} now.`;
  const sentId = await ctx.reply(
    paragraphs(entryCard(entry, { user, today, custom, title: '✏️ *Updated*', parts }), more?.text, lesson, billNote(bill, today), split, alerts, balances, howToFollow(ctx, unkept, entry)),
    learned ? [
      { id: `past:${learned.id}`, title: 'Fix older ones too' },
      { id: `norule:${learned.id}`, title: 'Only this one' },
      { id: `edit:${entry.id}`, title: '✏️ Edit' },
    ] : [{ id: `revert:${entry.id}`, title: '↩️ Undo' }, ...entryButtons(entry).slice(1)],
  );
  await Promise.all([
    ctx.remember(sentId, [entry]),
    // A slip without an amount cannot go back to having none.
    before.total === 0 ? ctx.done('entries', { batchId: entry.batchId, messageId: sentId })
      : ctx.done('change', { id, about: id, before: earlier, transfer: more?.transfer, rule: learned && { id: learned.id, previous: learned.previous }, shares: shares?.was, messageId: sentId }),
  ]);
}

/** Make a bill of an entry, which counts as its latest payment. */
async function billFrom(ctx, entry, recurring) {
  const paidOn = toYmd(entry.date);
  const anchorDay = recurring.day || Number(paidOn.slice(8));
  const spec = { frequency: recurring.frequency, interval: recurring.interval || 1, anchorDay };
  const said = firstDueDate(recurring, ctx.today);
  const bill = await createRecurring(ctx.user, {
    type: entry.type, merchant: billName(entry), amount: Math.abs(entry.total), currency: entry.currency,
    category: entry.category, paymentMethod: entry.paymentMethod, isBusiness: entry.isBusiness, ...spec,
    // "For 12 months": this was the first of them.
    remaining: recurring.remaining > 1 ? recurring.remaining - 1 : null, until: recurring.until,
    // The 1st that comes in a few days was paid with this; the next one is a month on.
    nextDue: said ? dueAfter(spec, paidOn, said) : shiftDue(spec, paidOn),
  });
  await prisma.$transaction([
    prisma.receipt.update({ where: { id: entry.id }, data: { recurringId: bill.id } }),
    prisma.recurring.update({ where: { id: bill.id }, data: { lastPaidAt: entry.date } }),
  ]);
  const ends = endNote(bill, recurring, ctx.today);
  const note = `🔁 *${bill.merchant}* is now a bill: ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}. Next one: ${formatDay(bill.nextDue, { today: ctx.today })}.${ctx.user.reminders && bill.type === 'expense' ? ' I will remind you the day before.' : ''}${ends ? `\n${ends}` : ''}`;
  return { bill, note };
}

/** Turn an entry into a bill, and say so. */
async function repeatEntry(ctx, entry, recurring) {
  const { bill, note } = await billFrom(ctx, entry, recurring);
  await ctx.reply(note, billButtonsFor(bill, {}).slice(1));
  await ctx.done('bills', { bills: [{ id: bill.id, before: bill.earlier }] });
}

// ── Buttons ──────────────────────────────────────────────────────────────────

/** Categories in the order this person uses them. */
async function rankedCategories(ctx, type) {
  const used = await prisma.receipt.groupBy({
    by: ['category'], where: { userId: ctx.user.id, type }, _count: true, orderBy: { _count: { category: 'desc' } },
  });
  const rank = new Map(used.map((u, i) => [u.category, i]));
  const keys = type === 'income'
    ? INCOME_CATEGORIES.map(c => c.key)
    : [...EXPENSE_CATEGORIES.map(c => c.key), ...ctx.custom.map(c => c.name)];
  return keys.sort((a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99));
}

const PAGE = 9; // a WhatsApp menu holds ten rows; the last one is "More"

/** Ask something about an entry: the next message goes to answerEdit(). "Undo" still means what was done before the question. */
async function openEdit(ctx, question) {
  const session = ctx.last ? null : await getSession(ctx.user.phone);
  const last = ctx.last || (session?.step === 'done' ? session.data : session?.data.last);
  await setSession(ctx.user.phone, 'edit', { ...question, ...(last && { last }) });
}

async function askCategory(ctx, id, page = 0) {
  const entry = await ownEntry(ctx.user, id);
  const keys = await rankedCategories(ctx, entry.type);
  const rows = keys.slice(page * PAGE, (page + 1) * PAGE)
    .map(key => ({ id: `setcat:${id}:${key}`, title: `${categoryEmoji(key, ctx.custom)} ${categoryLabel(key)}` }));
  if (keys.length > (page + 1) * PAGE) rows.push({ id: `cat:${id}:${page + 1}`, title: 'More…' });
  await openEdit(ctx, { id, field: 'category' });
  await ctx.list(`Which category for *${entry.merchant}*? Pick one or type its name.`, 'Categories', rows);
}

const EDIT_FIELDS = {
  amount: { title: '💵 Amount', ask: 'What was the amount?' },
  shop: { title: '🏪 Shop or name', ask: 'What is the shop or description?' },
  date: { title: '📅 Date', ask: 'Which day? For example *yesterday* or *12 dec*.' },
  payment: { title: '💳 Payment', ask: 'How did you pay? For example *cash*, *card* or *EFT*.' },
  note: { title: '📝 Note', ask: 'What should the note say?' },
  split: { title: '🤝 Split or claim back', ask: 'Who shares it, or who pays it back? For example *Sam*, *Sam and Alex*, or *claim from Acme*.' },
  warranty: { title: '🛠️ Warranty', ask: 'How long is the warranty? For example *1 year* or *until 3 march 2028*.' },
};

async function showEditMenu(ctx, id) {
  const entry = await ownEntry(ctx.user, id);
  const rows = [
    ...Object.entries(EDIT_FIELDS).map(([field, { title }]) => ({ id: `ed:${id}:${field}`, title })),
    { id: `ed:${id}:business`, title: entry.isBusiness ? '💼 Not business' : '💼 Mark as business' },
    ctx.user.householdId
      ? { id: `ed:${id}:private`, title: entry.householdId ? '🔒 Make private' : '👪 Share' }
      : { id: `ed:${id}:repeat`, title: '🔁 Happens monthly' },
    { id: `ed:${id}:delete`, title: '🗑️ Delete' },
  ];
  await openEdit(ctx, { id });
  await ctx.list(`What should change?\n${entryLine(entry.slipId === entry.id ? asSlip(entry) : entry, ctx.user, ctx.today, ctx.custom)}`, 'Choose', rows);
}

/** An answer to the menu itself: "the amount", "90", "yesterday", "delete it". "Coffee 45" is a new expense. */
async function answerMenu(ctx, entry, text) {
  const field = parseCorrection(`change the ${text.replace(/^the\s+/i, '')}`, ctx);
  const isNew = parseQuickAdd(text, ctx)?.some(e => e.merchant);
  const change = field?.action === 'ask' ? field : parseCorrection(text, { ...ctx, replying: !isNew });
  if (change?.action !== 'undo') return Boolean(change) && applyChange(ctx, entry, change, text);
  await removeEntry(ctx, entry);
  return true;
}

async function chooseEdit(ctx, id, field) {
  const { user } = ctx;
  const entry = await ownEntry(user, id);
  if (field === 'delete') return removeEntry(ctx, entry);
  if (field === 'business') return applyPatch(ctx, id, { isBusiness: !entry.isBusiness });
  if (field === 'private') return applyPatch(ctx, id, { isPrivate: Boolean(entry.householdId) });
  if (field === 'repeat') return repeatEntry(ctx, entry, { frequency: 'monthly' });
  return EDIT_FIELDS[field] ? askField(ctx, entry, field) : null;
}

/** Ask what a field of an entry should be. The answer goes to answerEdit(). */
async function askField(ctx, entry, field) {
  if (field === 'category') return askCategory(ctx, entry.id);
  await openEdit(ctx, { id: entry.id, field });
  const { ask } = EDIT_FIELDS[field];
  const more = field === 'payment' && ctx.accounts.length > 1 ? ` The name of an account works too, like *${ctx.accounts.at(-1).name}*.` : '';
  return ctx.reply(`${entryLine(entry.slipId === entry.id ? asSlip(entry) : entry, ctx.user, ctx.today, ctx.custom)}\n\n${ask}${more}`);
}

/** The answer to a question from the edit menu. Returns false when it makes no sense. */
export async function answerEdit(ctx, { id, field }, text) {
  const { user, today, custom } = ctx;
  if (!field || isUndo(text)) return answerMenu(ctx, await ownEntry(user, id), text);
  // "Petrol 500" is a new expense, and not how lunch was paid. A shop can have a number in its name.
  const isNew = (parseQuickAdd(text, ctx) || []).some(e => e.merchant && !e.unsure);
  if (isNew && (field === 'payment' || (field === 'category' && !/^(?:r|[$€£])?\s?\d/i.test(text)))) return false; // "200 gifts" is a part of it
  if (isNew && field === 'shop') {
    await ctx.ask(`Is *${cut(text, 100)}* the new name, or a new expense?`, [
      { id: cut(`as:${id}:shop: ${text}`, 256), title: '✏️ The new name', also: '(?:the |its |a )?(?:new )?name' },
      { id: cut(`log:${text}`, 256), title: '➕ A new expense', also: '(?:no )?(?:an? )?(?:new|another)(?: (?:one|expense))?|expense' },
    ]);
    return true;
  }
  const patches = {
    // "coffee 45" is a new expense, not an answer.
    amount: () => { const m = extractAmount(text); return m && !m.rest.replace(/^(?:it )?(?:was|is|should be)$/i, '') && { total: m.amount, ...(m.currency && { currency: m.currency }) }; },
    shop: () => ({ merchant: shopName(text) }),
    date: () => { const { date, rest } = extractDate(text, today); return date && !rest && { date }; },
    payment: () => {
      const { paymentMethod, accountId, unkept, addNote } = parseCorrection(/^(?:from|with|by)\b/i.test(text) ? text : `with ${text}`, { ...ctx, replying: true })?.patch || {};
      if (addNote) return { accountId, unkept, addNote, paymentMethod }; // "FNB card", when that is no account here
      return accountId ? { accountId } : { paymentMethod: paymentMethod || text };
    },
    note: () => ({ note: text }),
    category: () => { const key = matchCategory(text, custom, { exact: true }); return key && { category: key }; },
    warranty: () => null,
  };
  if (field === 'split') {
    const entry = await ownEntry(user, id);
    await clearSession(user.phone);
    const claim = parseCorrection(text, { today, replying: true });
    if (claim?.action === 'claim') { await claimFor(ctx, entry, claim); return true; }
    const split = parseCorrection(/^(?:with|\d+ ways?)\b/i.test(text) ? `split ${text}` : `split with ${text}`, { today });
    if (split?.people.length) await ctx.reply(await splitAs(ctx, entry, split));
    else await applyChange(ctx, entry, { action: 'split', people: [], ways: split?.ways }, text); // asks for the names
    return true;
  }
  let patch = patches[field]?.();
  // Which category? "200 gifts": only that part.
  const part = field === 'category' && !patch ? extractAmount(text) : null;
  const partPlace = part?.rest ? readPlace(part.rest.replace(/^of (?:it|that|this)\s+/i, ''), custom) : null;
  if (partPlace) {
    await clearSession(user.phone);
    await divideAs(ctx, await ownEntry(user, id), { amount: part.amount, ...partPlace });
    return true;
  }
  if (field === 'warranty') {
    const entry = await ownEntry(user, id);
    const until = readDeadline(text, today, toYmd(entry.date));
    patch = until && { warrantyUntil: until };
  }
  if (!patch) return false;
  await clearSession(user.phone);
  const entry = await ownEntry(user, id);
  await priceSlip(ctx, entry, patch) || await applyPatch(ctx, id, withRefund(entry, patch));
  return true;
}

// ── Review queue ─────────────────────────────────────────────────────────────

/** Show the next entry that needs a look, with what to look at. */
export async function showReview(ctx, intro) {
  const { user, today, custom } = ctx;
  const where = { userId: user.id, needsReview: true };
  const [entry, left] = await Promise.all([
    prisma.receipt.findFirst({ where, orderBy: { createdAt: 'desc' }, include: { items: true } }),
    prisma.receipt.count({ where }),
  ]);
  if (!entry) return ctx.reply(paragraphs(intro, '✨ Nothing left to check.'));

  let buttons = [
    { id: `ok:${entry.id}`, title: '✅ Looks right' }, { id: `edit:${entry.id}`, title: '✏️ Edit' }, { id: `rev:del:${entry.id}`, title: '🗑️ Delete' },
  ];
  let question = `Why: ${entry.reviewReasons.map(r => REVIEW_TEXT[r]).filter(Boolean).join('; ') || 'please check it'}.`;
  if (entry.duplicateOfId) {
    const other = await prisma.receipt.findUnique({ where: { id: entry.duplicateOfId } });
    if (other) {
      question = `⚠️ Looks the same as ${entryLine(asSlip(other), user, today, custom)}`;
      buttons = [{ id: `dup:del:${entry.id}`, title: '🗑️ Remove this one' }, { id: `dup:keep:${entry.id}`, title: 'Keep both' }, { id: `edit:${entry.id}`, title: '✏️ Edit' }];
    }
  }
  const id = await ctx.reply(paragraphs(intro, `🔎 *To check: ${left}*`, entryCard({ ...entry, reviewReasons: [] }, { user, today, custom }), question), buttons);
  return ctx.remember(id, [entry]);
}

/** What the last message did, also while a question is open. */
async function lastDone(user) {
  const session = await getSession(user.phone);
  return session?.step === 'done' ? session.data : session?.data?.last;
}

/** Handle a tapped button or menu row about an entry. Returns false if it is not one. */
export async function handleEntryAction(ctx, id) {
  const { user } = ctx;
  const [action, a, b] = id.split(':');
  try {
    switch (action) {
      case 'undo': {
        const note = await lastDone(user);
        // With what else that message did, such as making a bill of it.
        return reverse(ctx, note?.kind === 'entries' && note.batchId === a ? note : { kind: 'entries', batchId: a });
      }
      case 'revert': {
        const note = await lastDone(user);
        if (note?.kind === 'change' && note.id === a) {
          await clearSession(user.phone);
          return reverse(ctx, note);
        }
        await ctx.reply("I can't undo that change any more. Tap *Edit* to change it.");
        return true;
      }
      case 'cat': await askCategory(ctx, a, Number(b) || 0); return true;
      case 'setcat': await clearSession(user.phone); await applyPatch(ctx, a, { category: b }); return true;
      case 'edit': await showEditMenu(ctx, a); return true;
      case 'ed': await chooseEdit(ctx, a, b); return true;
      case 'divide': {
        const strays = suggestParts(await ownEntry(user, a));
        if (strays.length) await divide(ctx, a, strays);
        else await ctx.reply('👍 That slip is already divided.'); // the button stays on the screen
        return true;
      }
      case 'join': {
        const before = id.slice(`join:${a}:${b}:`.length);
        await clearSession(user.phone);
        await ctx.reply(await putTogether(ctx, { id: a, parts: b ? b.split(',') : null, before: before && JSON.parse(before) }));
        return true;
      }
      case 'item': { // "milk was 38", about the milk on a list
        await clearSession(user.phone);
        return priceItem(ctx, { id: a }, id.split(':').slice(3).join(':'), Number(b));
      }
      case 'as': { // "lunch was 90", about the lunch that is there
        const said = id.slice(action.length + a.length + 2);
        await clearSession(user.phone);
        await applyChange(ctx, await ownEntry(user, a), parseCorrection(said, { ...ctx, replying: true }), said);
        return true;
      }
      case 'whole': // "whole:<entry>:700", of a divided slip
      case 'part': {
        await clearSession(user.phone);
        await (action === 'whole' ? changeWhole : changePart)(ctx, await ownEntry(user, a), Number(b));
        return true;
      }
      case 'all': { // "all:<batch>:it was yesterday"
        const said = id.slice(action.length + a.length + 2);
        const entries = purchases(await prisma.receipt.findMany({ where: { userId: user.id, batchId: a }, orderBy: { createdAt: 'asc' } }));
        await clearSession(user.phone);
        if (entries.length) await changeAll(ctx, entries, parseCorrection(said, { ...ctx, replying: true }));
        else await ctx.reply(goneText);
        return true;
      }
      case 'is': { // "is:<entry>:coffee 50": these words in its place
        const [said] = parseQuickAdd(id.slice(action.length + a.length + 2), ctx) || [];
        await clearSession(user.phone);
        return Boolean(said) && replaceWith(ctx, await ownEntry(user, a), said);
      }
      case 'share': { // "share:<entry>:<amount>:<who pays it back>"
        const entry = await ownEntry(user, a);
        await ctx.reply(`${entryLine(entry, user, ctx.today, ctx.custom)}\n\n${await shareNote(ctx, entry, [{ person: id.split(':').slice(3).join(':'), amount: Number(b) }])}`);
        return true;
      }
      case 'full': {
        const bill = await payInFull(user, a);
        await ctx.reply(bill ? billNote(bill, ctx.today) : '👍 That bill is already sorted.');
        return true;
      }
      case 'ok': await resolveReview(user, a); await showReview(ctx, '👍 Marked as right.'); return true;
      case 'back': await replyBack(ctx, a); return true;
      case 'rev': {
        const { kept } = await deleteEntry(user, b);
        await showReview(ctx, '🗑️ Removed.');
        if (kept) await ctx.done('removed', { kept });
        return true;
      }
      case 'dup':
        if (a === 'del') await replyRemoved(ctx, await deleteEntry(user, b), '🗑️ Removed the duplicate.');
        else { await resolveReview(user, b); await ctx.reply('👍 Kept both.'); }
        return true;
      case 'past': {
        const rule = await prisma.merchantRule.findFirst({ where: { id: a, userId: user.id } });
        const count = rule ? await applyRuleToPast(user.id, rule) : 0;
        await ctx.reply(count ? `✅ Moved ${count} older ${rule.merchant} ${count === 1 ? 'expense' : 'expenses'} to ${categoryLabel(rule.category)}.` : 'There were no older ones to change.');
        return true;
      }
      case 'norule':
        await deleteRule(user.id, a);
        await ctx.reply('👍 Only this one, then.');
        await clearSession(user.phone);
        return true;
      default: return false;
    }
  } catch (err) {
    if (err instanceof UserError && err.code === 'NOT_FOUND') { await ctx.reply(goneText); return true; }
    throw err;
  }
}
