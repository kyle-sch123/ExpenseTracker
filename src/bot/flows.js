// Short conversations: the bot asked something and waits for the answer. Also
// the buttons that are not about one entry (bills, imports, erasing data).

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { diffDays, extractDate, formatDay, nth, relativeDay, toYmd } from '../utils/dates.js';
import { listOf } from '../utils/text.js';
import { clearSession, setSession, takeSession } from '../services/conversationState.js';
import { ownEntry } from '../services/expenses.js';
import { deleteSlips } from '../services/parts.js';
import { commitImport } from '../services/importer.js';
import {
  answerSuggestion, deleteRecurring, listRecurring, ownRecurring, rhythm, updateRecurring,
} from '../services/recurring.js';
import { billsInButton } from '../services/reminders.js';
import { findAccount, kindNamed, listAccounts } from '../services/accounts.js';
import { claimEntry, dropShares, openDebts } from '../services/debts.js';
import { deleteTrip } from '../services/trips.js';
import { deleteUser } from '../services/userService.js';
import { handleAccountAction } from './accounts.js';
import { handleAdminAction } from './admin.js';
import { dueThen, isWhen, moveBill, newBill, payBills, skipOne, workThen } from './bills.js';
import { redo } from './bringBack.js';
import { PAID_CARD, answerCard } from './cards.js';
import { IS_NO, IS_OK, IS_YES, chosenButton, sumSaid, withoutDoubt } from './answers.js';
import { isNoPurchase } from './clauses.js';
import { leaveNow, ownBudget, runCommand } from './commands.js';
import { isUndo, parseCorrection, parseNamedChange, readDivision, saysUndo } from './corrections.js';
import { spellOut } from './emoji.js';
import { answerEdit, answerSlip, applyChange, askWhatFor, claimFor, dueNote, evenly, handleEntryAction, saveEntries, savedTogether, shareNote, splitAs } from './entries.js';
import { followUpOn, sameWithPerson } from './followUps.js';
import { asBills } from './headings.js';
import { readInvited } from './invited.js';
import { changeByName } from './named.js';
import { plural } from './messages.js';
import { RELATIVE, canBeName } from './names.js';
import { eachTime, payingOff } from './owed.js';
import { paydayAfter } from './payday.js';
import { answerLender, gotBack, gotShare, notGotBack, paidByOther, shareSaid } from './people.js';
import { answerTripPurpose, isRoute } from './trips.js';
import { beforeCorrection, makeWay, replyRemoved, reverse, undoLast } from './undo.js';
import { amountsIn, extractAmount, findAmount, looksLikeQuestion, parseQuickAdd, paymentMethod, takePrivate } from './quickAdd.js';

// These always mean the command, even while the bot is waiting for an answer.
const LEAVES_FLOW = /^(?:\/?(?:help|menu|hi|hello|summary|recent|bills?|budgets?|goals?|dashboard|settings|export|review|categories|household|undo|left|owed|debts|claims|accounts|balance|trips|today))$/i;
// So do these, with more words after them.
const IS_COMMAND = /^(?:(?:please\s+)?remind\s+(?:me|us)|don'?t\s+forget|reminders?|(?:show|export|search|delete)\s+\S|(?:bill|budget|balance|goal)\s+\S.*\d)/i;
// While a question is open these only close it. ("stop" by itself otherwise stops the summaries.)
const CLOSES = new RegExp("^(?:(?:ok|oh|ag|eish|sorry|haha)[\\s,]+)*(?:cancel|no|nope|no thanks|never ?mind|nvm|nothing|stop|skip|(?:leave|skip|forget|ignore|drop) (?:it|that|this|about it)(?: (?:for now|then|please|pls))?"
  + "|(?:i )?(?:don'?t|do not|can'?t|can ?not) (?:know|remember|recall)|i(?:'ve| have)? forgot(?: what(?: it was)?(?: for)?)?|dunno|idk|no (?:idea|clue)|not (?:sure|now)|(?:it )?(?:doesn'?t|does not) matter|whatever"
  + "|(?:maybe )?later|i(?:'?ll| will) (?:(?:tell|let|send) (?:you|u)(?: know)?|check|look|do it) ?(?:later|tomorrow|soon|now)?|nee|los dit|los maar|ek weet nie|ek onthou nie|vergeet dit)[.!]*$", 'i');
const LEFT_AS_IT_IS = '👍 OK, I left it as it is.';
const CLOSED = { default: '👍 OK, nothing saved.', asked: LEFT_AS_IT_IS, import: null, wipe: '👍 Nothing was erased.', edit: LEFT_AS_IT_IS, parts: LEFT_AS_IT_IS, slip: LEFT_AS_IT_IS, split: '👍 OK, not split.', claim: '👍 OK, no claim.', lender: '👍 OK, I left it.', sum: '👍 OK, I left it.', which: LEFT_AS_IT_IS, 'bill-day': '👍 OK, the date stays as it is.', bill: '👍 OK, I left it.', card: '👍 OK, I left it.' };

/** "60", "R60" or "it was 60": an amount and nothing else. */
function onlyAmount(ctx, text) {
  const money = extractAmount(text);
  if (money && !money.rest) return money;
  const fix = parseCorrection(text, ctx);
  const keys = fix?.action === 'patch' ? Object.keys(fix.patch) : [];
  return keys.includes('total') && keys.every(k => k === 'total' || k === 'currency') ? { amount: fix.patch.total, currency: fix.patch.currency || null } : null;
}

/** "45", "R45", "45 rand", "about 45 cash yesterday": an amount with at most how and when it was paid. */
function amountAnswer(ctx, text) {
  const parsed = parseQuickAdd(text, ctx);
  const money = parsed?.length === 1 && !parsed[0].merchant ? extractAmount(text.replace(/^(?:about|around|only|just|roughly|maybe)\s+/i, '')) : null;
  if (!money || money.before.trim()) return null;
  const words = extractDate(money.after, ctx.today).rest.trim().replace(/^(?:paid\s+)?(?:(?:with|by|on|in|via)\s+)?(?:my\s+)?/i, '').trim();
  return !words || paymentMethod(words) ? parsed[0] : null;
}

/** "120 for lunch", when it was asked what the rent was. "5500 for my room" is about the rent. */
function isAnotherThing(ctx, text, about) {
  const thing = text.match(/^\D{0,3}\d\S*\s+(?:rands?\s+)?for\s+(?:(?:the|a|an|my|some)\s+)*(\p{L}[^\d]*?)[.!]*$/iu)?.[1];
  const category = thing && (matchCategory(thing, ctx.custom, { exact: true }) || findMerchant(thing, { isName: true })?.category);
  return Boolean(category) && category !== matchCategory(about, ctx.custom) && !about.toLowerCase().includes(thing.toLowerCase());
}

const STILL_OPEN = '📸 _Your slip still needs its total. Send only the amount for that, like *120*._';
const CLOCKS_DIFFER_MS = 500; // nobody reads a question and answers it within a second

/** Whether it is about something else than the slip that was asked about. What they sent before the question is, unless it is only an amount. */
function isAboutElse(ctx, { askedAt }, text) {
  const entries = parseQuickAdd(text, ctx);
  if (entries?.some(e => e.type === 'income' || e.recurring) || isNoPurchase(text)) return true;
  return ctx.sentAt.getTime() + CLOCKS_DIFFER_MS < askedAt && !onlyAmount(ctx, text);
}

// "300 split with Sam", "640, we shared it"
const AMOUNT_TO_SHARE = /^r?\s?\d[\d\s.,]*\s+(?:and\s+)?(?:(?:i|we)\s+)?(?:split|shared?|halves)\b/i;

// "It's not a payment", "no amount", "free", "just a reminder": the answer to what something costs, when it costs nothing.
const NO_PAYMENT = /^(?:(?:it'?s|its|it\s+is|that'?s|this\s+is|there\s+is|there'?s)\s+)?(?:(?:not|no|isn'?t)\s+(?:a\s+|an\s+|any\s+)?(?:payment|bill|amount|money|cost|price|charge)|nothing\s+to\s+pay|(?:for\s+)?free|(?:just|only)\s+(?:a\s+)?reminder|(?:it\s+)?(?:costs?|is)\s+nothing|r?\s?0+|gratis|mahala|niks)[.!]*$/i;
const NOT_FOR_MONEY = '👍 No problem, I left it. I can only remind you of things to pay, like *remind me to pay the plumber 850 on friday*.';

// When something must be paid? "No reminder", and for the rest of a price also "that was all".
const NO_REMINDER = /^(?:no[\s,.]+)?(?:(?:no|without)\s+(?:a\s+)?reminders?(?:\s+(?:needed|necessary|please|thanks|for\s+(?:this|that|it)))?|(?:do\s*n[o']?t|no\s+need\s+to)\s+remind(?:\s+me)?(?:\s+(?:about|of)\s+(?:it|that|this))?)[.!]*$/i;
const ALL_PAID = /^(?:no[\s,.]+)?(?:(?:(?:it|that)(?:\s*['’]?s|\s+is|\s+was)\s+)?(?:all|everything|(?:all\s+|fully\s+)?paid(?:\s+(?:in\s+full|already|up))?)|nothing(?:\s+(?:more|left|else))?|no\s+more|(?:(?:it|that)(?:\s*['’]?s|\s+is|\s+was)\s+|(?:i|they)\s+(?:got|gave(?:\s+me)?)\s+)?(?:(?:an?|the)\s+)?(?:on\s+)?(?:discount|special|sale|promotion|offer))[.!]*$/i;

const IS_THAT_ONE = /^(?:yes|ja|y|(?:(?:yes|ja)[\s,]+)?(?:please\s+)?(?:change|correct|fix|update|edit)(?:\s+(?:it|that|this))?|(?:that|the\s+same)(?:\s+one)?)[.!]*$/i;
const IS_ANOTHER = /^(?:(?:it'?s\s+)?(?:an?\s+)?(?:another|new|second|different|other)(?:\s+one)?|(?:add|save|log)(?:\s+(?:it|that|this|both|another))?(?:\s+(?:one|too|as\s+well))?|both)[.!]*$/i;

const EVENLY = /^(?:(?:just\s+)?(?:(?:the\s+)?same|equal(?:ly)?|even(?:ly)?|half(?:\s+(?:and\s+)?half)?|50\s?[/-]\s?50)(?:\s+(?:(?:for|to)\s+)?(?:each|both|all|them))*)[.!]*$/i;

// ── Answers ──────────────────────────────────────────────────────────────────

const STEPS = {
  /** After "expense": "lunch 120" is read as usual, "lunch" alone gets asked what it cost. */
  async expense(ctx, _data, text) {
    if (extractAmount(text) || looksLikeQuestion(text) || text.split(/\s+/).length > 6) return false;
    await setSession(ctx.user.phone, 'how-much', { what: text, asked: true });
    await ctx.reply(`How much was the ${text.toLowerCase()}? Just the amount is fine, like *120*.`);
    return true;
  },

  async 'what-for'(ctx, pending, typed) {
    const again = async change => { await askWhatFor(ctx, { ...pending, ...change }); return true; };
    const text = spellOut(typed, ctx.custom) || withoutDoubt(typed); // "🍕" says what it was, and "🍕 120" is a new expense
    if (IS_YES.test(text)) return again({});
    // "it was 60" corrects the amount that was asked about; "yesterday" and "cash" add to it.
    const money = onlyAmount(ctx, text);
    if (money) return again({ amount: Math.sign(pending.amount) * money.amount, currency: money.currency || pending.currency });
    const day = extractDate(text, ctx.today);
    if (day.date && !day.rest.trim()) return again({ date: day.date });
    if (paymentMethod(text)) return again({ paymentMethod: paymentMethod(text) });
    const hidden = takePrivate(text);
    if (hidden.isPrivate && !hidden.rest) return again({ isPrivate: true });
    if (looksLikeQuestion(text)) { await setSession(ctx.user.phone, 'what-for', pending); return false; }
    if (!/\p{L}/u.test(text)) return again({}); // "0" is not a name
    if (extractAmount(text) && parseQuickAdd(text, ctx)) return false; // a new expense, or another amount
    const parsed = parseQuickAdd(`R${Math.abs(pending.amount)} ${text}`, ctx);
    if (parsed?.length !== 1 || !parsed[0].merchant) return false;
    const [entry] = parsed;
    // "I got 200" and then "lunch" was bought. "Mom" and "a gift" are where it came from.
    const isBought = pending.mayBeSpent && entry.type === 'expense' && entry.category && entry.category !== 'gifts' && !RELATIVE.test(entry.merchant);
    await saveEntries(ctx, [{
      ...entry,
      unsure: false,
      amount: pending.amount,
      currency: pending.currency,
      type: pending.type === 'income' && !isBought ? 'income' : entry.type,
      date: entry.date !== ctx.today ? entry.date : pending.date,
      paymentMethod: entry.paymentMethod || pending.paymentMethod,
      accountId: entry.accountId ?? pending.accountId,
      tags: [...new Set([...(pending.tags || []), ...entry.tags])],
      isBusiness: entry.isBusiness || pending.isBusiness,
      isPrivate: entry.isPrivate || pending.isPrivate,
      note: entry.note || pending.note,
      ...(pending.recurring && { recurring: pending.recurring }),
    }]);
    return true;
  },

  /** "coffee" was looked up; "45" right after it is what the coffee cost. */
  async 'how-much'(ctx, { what, asked }, text) {
    if (isAnotherThing(ctx, text, what)) return false;
    // "45", "45 cash yesterday", and after being asked also "it was 45". Anything else is a new message.
    const { said, note } = asked && !amountAnswer(ctx, text) ? sumSaid(text) : { said: text };
    const answer = amountAnswer(ctx, said);
    const money = answer || (asked && onlyAmount(ctx, said));
    if (!money || (!asked && parseCorrection(text, ctx))) return false; // "it was 50" is about the last expense
    const entries = parseQuickAdd(`${what} ${money.amount}`, ctx);
    if (entries?.length !== 1 || !entries[0].merchant) return false;
    const notes = [entries[0].note, note].filter(Boolean).join(', ');
    await saveEntries(ctx, [{
      ...entries[0], unsure: false, currency: money.currency, ...(notes && { note: notes }), ...(answer && { date: answer.date, paymentMethod: answer.paymentMethod, tags: answer.tags, isBusiness: answer.isBusiness }),
    }]);
    return true;
  },

  /** "Should it be R 90, or is this another one?" (named.js) */
  async which(ctx, { id, said, text: first }, text) {
    if (IS_THAT_ONE.test(text)) return handleEntryAction(ctx, `as:${id}:${said}`);
    if (IS_ANOTHER.test(text)) return handleAction(ctx, `log:${first}`);
    return false;
  },

  edit: (ctx, data, text) => answerEdit(ctx, data, text),
  /** What a slip without a readable total cost: "120", "120 at Spar". "Got paid 24000" is another thing, and the slip still needs its total. */
  async slip(ctx, data, text) {
    ctx.openSlip = null;
    if (!isAboutElse(ctx, data, text) && await answerSlip(ctx, data, text)) return true;
    ctx.openSlip = data;
    if (/\d/.test(text) && !looksLikeQuestion(text)) ctx.prefix = STILL_OPEN;
    return false;
  },

  /** Who shares the cost, equally or as `sum` that they pay together. */
  async split(ctx, { id, ways, sum }, text) {
    if (looksLikeQuestion(text) || parseCorrection(text, ctx) || parseNamedChange(text, ctx)) return false; // names, not a new message
    const names = text.replace(/^(?:(?:(?:it'?s|it\s+(?:is|was)|only|just|with|by|and)\s+)+)/i, '');
    const split = parseCorrection(`split with ${names}`, ctx);
    // "Sam 200, Lebo 150" says what each of them pays, and "lunch 200" is a new expense.
    const isNames = split?.action === 'split' && split.people.length && (!/\d/.test(text) || split.people.every(name => canBeName(name) && !matchCategory(name, ctx.custom) && !findMerchant(name, { isName: true })));
    if (!isNames) return false;
    const entry = await ownEntry(ctx.user, id);
    await ctx.reply(await (sum && !split.shares ? shareNote(ctx, entry, split.people.map(person => ({ person, amount: round2(sum / split.people.length) }))) : splitAs(ctx, entry, { ...split, ways: split.ways || ways })));
    return true;
  },

  /** "How much did Sam pay?" The amount completes the sentence, and that is read as usual. */
  async sum(ctx, { before, after }, text) {
    if (isAnotherThing(ctx, text, `${before} ${after}`)) return false;
    const { said: plain, note } = sumSaid(text);
    const isPlain = onlyAmount(ctx, plain) || amountAnswer(ctx, plain);
    const sum = isPlain ? plain : text;
    const isAmount = isPlain || onlyAmount(ctx, text) || AMOUNT_TO_SHARE.test(sum) || (shareSaid(text.toLowerCase()) && !IS_YES.test(text));
    return Boolean(isAmount) && `${before} ${sum} ${after}${isPlain && /^(?:in|ex)cl/i.test(note || '') ? ` (${note})` : ''}`.trim();
  },

  /** "Who is the loan from?" */
  lender: (ctx, data, text) => (/\d/.test(text) || text.split(/\s+/).length > 5 || looksLikeQuestion(text) || parseCorrection(text, ctx) ? false : answerLender(ctx, data, text)),

  /** "Who pays it back?" A name, also with an amount: "Discovery 800". */
  async claim(ctx, { id, ...asked }, text) {
    // "Discovery 800" is who pays how much of it, and "coffee 45" a new expense.
    const thing = !/^(?:claim|from)\b/i.test(text) && extractAmount(text) && parseQuickAdd(text, ctx)?.[0];
    if (thing && thing.type === 'expense' && thing.category && !['insurance', 'health'].includes(thing.category)) return false;
    const said = parseCorrection(/^(?:claim|from)\b/i.test(text) ? text.replace(/^from\b/i, 'claim from') : `claim from ${text}`, { ...ctx, replying: true });
    if (said?.action !== 'claim' || !said.person || text.split(/\s+/).length > 5) return false;
    await claimFor(ctx, await ownEntry(ctx.user, id), { ...asked, ...said });
    return true;
  },

  /** How much of a slip goes to each category: "200 and 150", "groceries 200, the rest pets", "the same". */
  async parts(ctx, { id, places }, text) {
    if (looksLikeQuestion(text)) return false;
    const entry = await ownEntry(ctx.user, id);
    const amounts = amountsIn(text, ctx.today);
    const areOnlyAmounts = amounts.length > 0 && amounts.every(a => !a.name) && [places.length, places.length - 1].includes(amounts.length);
    const said = EVENLY.test(text) ? evenly(places, Math.abs(entry.total))
      : areOnlyAmounts ? places.map(({ name }, i) => (amounts[i] ? `${name} ${amounts[i].amount}` : `the rest ${name}`)).join(', ') : text;
    const change = readDivision(`divide it: ${said}`, ctx);
    const isOneOfThem = p => places.some(place => place.category === p.category && place.isBusiness === p.isBusiness);
    if (!change?.list?.every(isOneOfThem)) return false; // "coffee 45" is a new expense
    return applyChange(ctx, entry, change, text);
  },

  'bill-day': async (ctx, { id }, text) => moveBill(ctx, await ownRecurring(ctx.user, id), text),

  /** What a new bill costs, or when it is due. "8000 every month" answers both. */
  async bill(ctx, { text: about, once, asks, others, isRest }, text) {
    if (looksLikeQuestion(text)) return false;
    if (asks === 'amount' && NO_PAYMENT.test(text)) { await ctx.reply(NOT_FOR_MONEY); return true; }
    if (asks === 'day') {
      if (NO_REMINDER.test(text) || (isRest && ALL_PAID.test(text))) { await ctx.reply(CLOSED.bill); return true; }
      if (isRest && IS_YES.test(text)) { // "is it still to be paid?"
        await setSession(ctx.user.phone, 'bill', { text: about, once, asks, isRest });
        await ctx.reply('🔔 On which day? For example *friday*, *the 25th* or *payday*.');
        return true;
      }
      if (!isWhen(text, ctx.today)) return false;
      const when = /^\d+$/.test(text) ? `on the ${text}th` : text;
      return others ? [about, ...others].map(one => `must pay ${one} ${when}`).join('\n') : newBill(ctx, `${about} ${when}`, { once });
    }
    const { said } = sumSaid(text);
    const money = onlyAmount(ctx, said) || extractAmount(said);
    if (!money || (money.rest && !isWhen(money.rest, ctx.today))) return false;
    return newBill(ctx, `${money.currency || ''} ${money.amount} ${about} ${money.rest || ''}`.trim(), { once });
  },

  card: (ctx, data, text) => (looksLikeQuestion(text) ? false : answerCard(ctx, data, text)),

  async import(ctx, { rows }, text) {
    if (IS_YES.test(text) || /^(?:y|(?:please\s+)?(?:save|import|add|log)(?:\s+(?:it|them|all|these|those|everything))*)$/i.test(text)) return finishImport(ctx, rows);
    if (IS_NO.test(text) || /^n$/i.test(text)) return finishImport(ctx, null);
    return false;
  },

  async wipe(ctx, _data, text) {
    if (!/^erase everything$/i.test(text)) return false;
    return wipe(ctx, true);
  },
};

// What "it was 3500" can change straight after it was set, by sending the same words with the new number.
const REDO = new Set(['budget', 'goal', 'debt', 'settle', 'saving', 'trip', 'bills', 'balance', 'transfer', 'card']);

/** The words of the last message with its amount replaced, or null when that is not what `text` asks. */
async function sameWithAmount(ctx, note, text) {
  const { kind, said } = note;
  const redo = note.redo || kind === 'failed'; // there is nothing to take back first
  if (!said || ctx.replyTo || !(REDO.has(kind) || redo)) return null;
  const plain = kind === 'trip' ? text.replace(/(?<=\d)\s*(?:kms?|k'?s|kilomet\w+)[.!]*$/i, '') : text;
  const money = onlyAmount(ctx, plain);
  if (!money || (plain === text && extractAmount(text)?.rest === '')) return null; // a bare number is not a correction
  const km = kind === 'trip' ? said.match(/\d+(?:[.,]\d+)?(?=\s*(?:km|kms|kilomet|k's))/i) : null;
  const old = km ? { before: said.slice(0, km.index), after: said.slice(km.index + km[0].length) } : findAmount(said);
  if (!old) return null;
  if (!redo && !(await makeWay(ctx, note))) {
    await ctx.reply('I could not change that one. Please send it again with the right amount.');
    return true;
  }
  const currency = money.currency || old.currency;
  return `${old.before}${money.amount}${currency && currency !== ctx.user.currency ? ` ${currency}` : ''}${old.after}`;
}

const ONE_MORE = /^(?:(?:and|then|i|we|had|got|bought)\s+)*(another(?:\s+one)?|one\s+more|(?:the\s+)?same\s+(?:thing\s+)?again)(?:\s+(?:of|for|at|was))*(?:\s+(\S*\d.*?))?[.!\s]*$/i;
/** "Another one", "another one for 46 yesterday", after one purchase: all of that once more. */
async function oneMore(ctx, note, said) {
  const { date, rest } = extractDate(said, ctx.today);
  const [, which, sum] = (!ctx.replyTo && note.kind === 'entries' && !(date > ctx.today) && rest.trim().match(ONE_MORE)) || [];
  const money = sum && onlyAmount(ctx, sum);
  if (!which || (sum ? !money : /^another$/i.test(which))) return false;
  const [entry, ...others] = await savedTogether(ctx);
  if (!entry || others.length || entry.type !== 'expense' || entry.total <= 0 || entry.recurringId) return false;
  const { merchant, category, note: about, paymentMethod, accountId, isBusiness, taxCategory, tags } = entry;
  await saveEntries(ctx, [{
    type: 'expense', amount: money?.amount || entry.total, currency: money?.currency || entry.currency, date: date || ctx.today, isAnother: true,
    merchant, category, categoryIsExplicit: true, note: about, paymentMethod, accountId, isBusiness, taxCategory, tags,
    isPrivate: Boolean(ctx.user.householdId && !entry.householdId),
  }]);
  return true;
}

const REMIND_ME = /^(?:(?:please|and|can\s+you)\s+)*remind\s+me(?:\s+to\s+(?:re)?pay(?:\s+(?:him|her|them|it|that|back))*)?\s+(\S.*)$/i;
/** "I pay him 350 a month", "I pay 4200 a month on it", "remind me on friday": right after they said what they owe. Gives what to read in its place. */
async function payItBack(ctx, note, text) {
  const { paid, when } = (['balance', 'debt'].includes(note.kind) && eachTime(text)) || {};
  const day = note.kind === 'debt' && text.match(REMIND_ME)?.[1];
  if (!paid && !(day && isWhen(day, ctx.today))) return null;
  if (note.kind === 'balance') {
    const account = (await listAccounts(ctx.user)).find(a => a.id === note.id);
    return account?.kind === 'loan' ? `bill ${account.name} ${paid}${when}` : null;
  }
  const open = (await openDebts(ctx.user)).find(p => p.person === note.person);
  if (!(open?.amount < 0)) return null;
  if (!paid) return `must pay ${open.person} ${day}`;
  // A store account is better kept like a loan: then what they pay off counts as spent, and what they buy on it adds to it.
  const isNew = open.entries.length === 1 && payingOff(open.person, String(-open.amount), paid, when);
  if (!isNew || !(await makeWay(ctx, note))) return `bill ${open.person} ${paid}${when}`;
  return isNew.join('\n');
}

const SUM_IN = /^(?:(?:and|also|plus|en|i|have|then)\s+)*(\S*\d\S*(?:\s\d{3})*)\s+(?:in|on)\s+(?:my\s+|the\s+)?(\D{2,30})$/i;
const NAME_AND_SUM = /^(?:(?:and|also|plus|en|then|my|the)\s+)*(\D{2,30}?)\s+(?:is\s+|has\s+)?(\S*\d\S*(?:\s\d{3})*)$/i;
// "Paid credit card 3000", "moved to savings 500", "new wallet 300": something was done or bought.
const DONE = /^(?:balance|(?:re)?pa(?:id|y)|settled?|spent|bought|got|gave|sent|took|mov|transfer|with?dr|drew|deposit|saved?\b|sav(?:e|ing)\b|put|add|used|swiped|top|new|open|clos|remov|delet|limit|budget)|\b(?:to|from|into|for|with|at|by|payment|fees?|charges|interest)\b/i;
/** "FNB account has 18400 in it", and then "savings 15000" or "and 15000 in savings": the next account that they start to follow. */
function nextBalance(ctx, note, text) {
  if (note.kind !== 'balance') return null;
  const [, sum, name] = text.match(SUM_IN) || (([, n, s]) => [null, s, n])(text.match(NAME_AND_SUM) || []);
  if (!sum || DONE.test(name) || !kindNamed(name.trim()) || findAccount(ctx.accounts, name)) return null;
  return `balance ${name.trim()} ${sum}`;
}

/** "My bills are 8000 a month." "Which ones are they?" "Rent 5000, gym 450": what to read in its place. */
function theseBills({ buttons }, text) {
  const list = buttons?.find(b => b.id.startsWith('list:'));
  return list ? asBills(text, list.id.slice(5)) : null;
}

/** "Yesterday" and nothing more, or a day further back. */
function isDay(ctx, text) {
  const { date, rest } = extractDate(text, ctx.today);
  return Boolean(date) && date <= ctx.today && !/[\p{L}\d]/u.test(rest);
}

/** The answer to a question that came with buttons, when it is typed. A string is what to read in its place. */
async function answerTyped(ctx, { kind, buttons, messageId, last, replyTo, isLookUp }, text) {
  if (!buttons || (ctx.replyTo && ctx.replyTo !== messageId)) return false;
  const isWaiting = ['failed', 'asked'].includes(kind);
  const button = chosenButton(buttons, text, { isWaiting });
  const chosen = button?.kept || button?.id;
  if (chosen?.startsWith('say:')) {
    if (replyTo) ctx.replyTo = replyTo;
    return chosen.slice(4);
  }
  const isLeft = chosen === 'never-mind';
  if (chosen && !isLeft) return handleAction(ctx, chosen);
  // "Did you pay it, or does it come back every month?" "Yes." Then it asks again.
  const choices = buttons.filter(b => b.title);
  if (IS_YES.test(text) && (isWaiting || !IS_OK.test(text)) && choices.length > 1 && !choices.some(b => b.isYes || b.isNo)) {
    const which = `🤔 Which one? Tap a button, or type ${listOf(choices.map(b => `*${b.title.replace(/^[^\p{L}\p{N}]+/u, '').toLowerCase()}*`), 'or')}.`;
    const typed = buttons.filter(b => !b.title);
    await (kind === 'failed' ? ctx.refuse(which, choices, { typed }) : ctx.ask(which, choices, { typed, replyTo }));
    return true;
  }
  if (isLookUp && last && isUndo(text)) { await undoLast(ctx, last, text); return true; }
  // "Not yet" is what they say about a bill (bills.js).
  if (!isLeft && (!isWaiting || !(CLOSES.test(text) || (IS_NO.test(text) && !/^not yet/i.test(text)) || (kind === 'asked' && isUndo(text))))) return false;
  await ctx.reply(isLeft ? LEFT_AS_IT_IS : CLOSED[kind] || CLOSED.default);
  if (last) await setSession(ctx.user.phone, 'done', last);
  return true;
}

/** Whether it changes what was said before. "Credit card", after the day it is due, asks about the card and is not how something was paid. */
const changesIt = change => ['patch', 'ask'].includes(change?.action) && !(change.onlyNow && (change.patch.paymentMethod || 'accountId' in change.patch || change.patch.addNote));

/**
 * Use a message as the answer to an open question.
 * @returns {Promise<boolean|string>} false when there is none, or it was not an answer.
 *   A string is the message to read in its place: the last one with a corrected amount, or what the answer stands for.
 */
export async function continueFlow(ctx, text) {
  const session = await ctx.takeOpen(); // a step that wants another try opens it again
  if (!session) return false;
  if (session.step === 'done') {
    const { invites, openSlip, ...done } = session.data;
    session.data = done;
    if (openSlip && !ctx.replyTo && extractAmount(text)?.rest === '' && await answerSlip(ctx, openSlip, text)) return true;
    const invited = invites && !ctx.replyTo && (readInvited(invites, text) || (invites.kind === 'balance' && nextBalance(ctx, { kind: 'balance' }, text)));
    if (done.kind === 'none') return invited || false; // they did nothing before that answer
    const { messageId } = session.data;
    ctx.last = session.data;
    if (invited) return invited;
    const again = session.data.kind === 'undone' && await redo(ctx, session.data, text);
    if (again) return again;
    const chosen = session.data.kind === 'asked' && await answerTyped(ctx, session.data, text); // "delete it" is a yes here
    if (chosen) return chosen;
    if (isUndo(text) && !(ctx.replyTo && ctx.replyTo !== messageId)) {
      const before = await beforeCorrection(ctx, session.data, text);
      if (before) return before;
      await undoLast(ctx, session.data, text);
      return true;
    }
    const answered = await answerTyped(ctx, session.data, text);
    if (answered) return answered;
    if (session.data.asksDay && !ctx.replyTo && isDay(ctx, text)) return `${session.data.asksDay} ${text}`;
    // "I earn 24500", and then "paid on the 25th"
    const payday = 'monthlyIncome' in (session.data.before || {}) && !(ctx.replyTo && ctx.replyTo !== messageId) && paydayAfter(text);
    if (payday) return `payday is the ${nth(payday)}`;
    if (!(ctx.replyTo && ctx.replyTo !== messageId) && await dueThen(ctx, session.data, text)) return true;
    const { patch = {} } = (!(ctx.replyTo && ctx.replyTo !== messageId) && parseCorrection(text, ctx)) || {};
    if ('isBusiness' in patch && Object.keys(patch).length === 1 && await workThen(ctx, session.data, patch.isBusiness)) return true;
    const monthly = !(ctx.replyTo && ctx.replyTo !== messageId) && (await payItBack(ctx, session.data, text) || nextBalance(ctx, session.data, text));
    if (monthly) return monthly;
    const bills = !(ctx.replyTo && ctx.replyTo !== messageId) && theseBills(session.data, text);
    if (bills) return bills;
    const other = await sameWithAmount(ctx, session.data, text) || await sameWithPerson(ctx, session.data, text) || await oneMore(ctx, session.data, text);
    if (other) return other;
    // "Make it private" after a budget is about that budget.
    if (session.data.kind === 'budget' && !ctx.replyTo && parseCorrection(text, ctx)?.patch?.isPrivate) {
      await ownBudget(ctx, session.data);
      return true;
    }
    // "That was yesterday" after moving money must not change the expense before it.
    const paid = text.match(/^paid\s+(.+)$/i)?.[1].toLowerCase(); // "bill credit card 3000", "paid credit card"
    const isPayment = PAID_CARD.test(text) || (paid && session.data.said?.toLowerCase().includes(paid));
    const failed = session.data.kind === 'failed';
    if (failed && !ctx.replyTo && await answerTripPurpose(ctx, session.data.said, text)) return true;
    if ((failed || (session.data.kind === 'several' && !session.data.ids) || REDO.has(session.data.kind)) && session.data.said && !ctx.replyTo && !isPayment && !isRoute(text) && changesIt(parseCorrection(text, ctx))) {
      await setSession(ctx.user.phone, 'done', session.data);
      const how = failed ? 'Nothing was saved, so please send all of it again.' : 'Send *undo*, and then all of it again the right way.';
      await ctx.reply(`Do you mean *${session.data.said}*? ${how}\n_To change an expense, reply to the message about it._`);
      return true;
    }
    return false;
  }
  const { last } = session.data || {}; // a question about an entry keeps what was done before it
  const isUndone = saysUndo(text);
  if (last && isUndone && !ctx.replyTo) {
    await undoLast(ctx, last, text);
    return true;
  }
  ctx.last = last;
  const step = STEPS[session.step];
  const deletesIt = session.step === 'edit' && isUndo(text) && !isUndone; // what they are changing
  const data = session.data || {};
  if (session.step === 'slip') ctx.openSlip = data;
  if (!step || (!deletesIt && (LEAVES_FLOW.test(text) || IS_COMMAND.test(text)))) return false;
  const open = session.step !== 'how-much' || data.asked; // a lookup is not a question
  const isAnswer = session.step === 'card' && /^nothing$/i.test(text); // is owed on it
  if (open && CLOSED[session.step] !== null && CLOSES.test(text) && !isAnswer) {
    ctx.openSlip = null;
    await ctx.reply(CLOSED[session.step] || CLOSED.default);
    return true;
  }
  return step(ctx, data, text);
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
  const line = r => (r.moveWith
    ? `• ${formatDay(r.date, { today })} 🔁 ${r.type === 'income' ? 'from' : 'to'} ${r.moveName}: ${money(r.amount)}`
    : `• ${formatDay(r.date, { today })} ${r.merchant}: ${r.type === 'income' ? '+' : ''}${money(r.amount)}`);
  const moves = chosen.filter(r => r.moveWith).length;
  const leftOut = preview.rows.length - chosen.length;
  return ctx.reply([
    `📥 *${chosen.length} transactions*, ${formatDay(days[0], { today })} – ${formatDay(days[days.length - 1], { today })}`,
    `Spent: ${money(preview.spent)}\nReceived: ${money(preview.received)}`,
    chosen.slice(0, 5).map(line).join('\n') + (chosen.length > 5 ? `\n…and ${chosen.length - 5} more` : ''),
    moves > 0 && `🔁 ${plural(moves, 'of these moves', 'of these move')} between your own accounts, which is not spending.`,
    leftOut > 0 && `${leftOut} left out: already logged, or a transfer between your own accounts.`,
    'Save them? To change something first, use Import on your dashboard.',
  ].filter(Boolean).join('\n\n'), [
    { id: 'import:yes', title: `✅ Save ${chosen.length}` }, { id: 'import:no', title: 'Cancel' },
  ]);
}

/** Save the rows, or drop them when `rows` is null. */
async function finishImport(ctx, rows) {
  if (!rows) { await ctx.reply('👍 Nothing was saved.'); return true; }
  const { batchId, count, moved, bills } = await commitImport(ctx.user, rows);
  const saved = [(count > 0 || !moved) && plural(count, 'transaction'), moved > 0 && `${plural(moved, 'transfer')} between your accounts`].filter(Boolean).join(' and ');
  await ctx.reply(`✅ Saved ${saved}.${bills.length ? `\n🔁 Paid with these: ${bills.join(', ')}.` : ''}`, [
    { id: `undo:${batchId}`, title: '↩️ Undo all' }, { id: 'cmd:summary', title: '📊 This month' },
  ]);
  await ctx.done('entries', { batchId });
  return true;
}

// ── Erasing data ─────────────────────────────────────────────────────────────

async function wipe(ctx, confirmed) {
  if (!confirmed) { await ctx.reply('👍 Nothing was erased.'); return true; }
  await deleteUser(ctx.user);
  await ctx.reply('🗑️ Everything is erased, including your slips and your account. Goodbye, and thank you for trying it.');
  return true;
}

// ── Buttons ──────────────────────────────────────────────────────────────────

async function handleBill(ctx, action, id) {
  const { user, today } = ctx;
  if (action === 'del') {
    const bill = await deleteRecurring(user, id);
    return replyRemoved(ctx, bill, `↩️ ${bill.merchant} is no longer tracked. Past payments stay.`);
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
    return bill.active ? skipOne(ctx, bill) : ctx.reply(`👍 ${bill.merchant} is off your list already.`);
  }
  if (action === 'once' || action === 'repeat') {
    const changed = await updateRecurring(user, id, { remaining: action === 'once' ? 1 : null });
    await ctx.done('bills', { bills: [{ id, before: bill }] });
    return ctx.reply(`${action === 'once' ? '🔔' : '🔁'} *${changed.merchant}*: ${formatMoney(changed.amount, changed.currency)} ${rhythm(changed)}\n${dueNote(ctx, changed)}`);
  }
  if (action !== 'paid') return null;
  if (!bill.active && bill.remaining === 0) return ctx.reply(`👍 ${bill.merchant} is already paid.`);
  // The button stays on the screen, so it can be pressed after "paid netflix".
  if (bill.lastPaidAt && diffDays(today, toYmd(bill.lastPaidAt)) <= 3 && toYmd(bill.nextDue) > today) {
    return ctx.reply(`👍 You already logged ${bill.merchant} (${relativeDay(bill.lastPaidAt, today, { inline: true })}). Next one: ${formatDay(bill.nextDue, { today })}.`);
  }
  return payBills(ctx, [bill]);
}

async function handleSeveralBills(ctx, ids) {
  const { user, today } = ctx;
  const bills = billsInButton(await listRecurring(user), ids)
    .filter(b => !(b.lastPaidAt && diffDays(today, toYmd(b.lastPaidAt)) <= 3 && toYmd(b.nextDue) > today));
  return bills.length ? payBills(ctx, bills) : ctx.reply('👍 Those are already logged.');
}

async function handleSuggestion(ctx, answer, key) {
  const bill = await answerSuggestion(ctx.user, key, answer === 'yes', ctx.today);
  if (!bill) return ctx.reply('That one is already sorted. Send *bills* to see what I track.');
  if (answer === 'yes') await ctx.done('bills', { bills: [{ id: bill.id }] });
  return ctx.reply(answer === 'yes'
    ? `🔁 I'm tracking *${bill.merchant}*: ${formatMoney(bill.amount, bill.currency)} ${rhythm(bill)}, next due ${formatDay(bill.nextDue, { today: ctx.today })}.`
    : `👍 I won't ask about ${bill.merchant} again.`);
}

/** The button under an answer to several things at once. How to take them back is only known until they do something else. */
async function undoSeveral(ctx, key) {
  const session = await takeSession(ctx.user.phone);
  const note = session?.step === 'done' ? session.data : session?.data?.last;
  if (note?.key === key) return reverse(ctx, note);
  if (session) await setSession(ctx.user.phone, session.step, session.data);
  return ctx.reply("I can't take that back all at once any more. Send *recent* for your expenses, or *owed* for who owes what, and change them there.");
}

/** Money that was not logged at the time, or that only moved: count it after all. */
async function countAnyway(ctx, how, value) {
  const [amount, ...name] = value.split(':');
  const merchant = name.join(':') || 'Cash';
  const income = how === 'in';
  await saveEntries(ctx, [{
    type: income ? 'income' : 'expense', amount: Number(amount), merchant, date: ctx.today, category: matchCategory(merchant, ctx.custom, { income }),
    // It left the account already, except for cash that was taken out to pay with.
    ...(how === 'cash' ? { paymentMethod: 'Cash' } : { accountId: null }),
  }]);
}

/** Handle a tapped button or a row chosen from a menu. */
export async function handleAction(ctx, id) {
  if (id.startsWith('cmd:')) return await runCommand(ctx, id.slice(4)) || await changeByName(ctx, id.slice(4)) === true;
  if (id.startsWith('adm:')) return handleAdminAction(ctx, id);
  if (id.startsWith('log:')) { // these words, as an expense
    const entries = parseQuickAdd(id.slice(4), ctx);
    if (entries) await saveEntries(ctx, entries);
    return Boolean(entries);
  }
  if (await handleEntryAction(ctx, id)) return true;

  const [kind, action, ...rest] = id.split(':');
  const value = rest.join(':');
  try {
    switch (kind) {
      case 'bill': await handleBill(ctx, action, value); return true;
      case 'bills': await handleSeveralBills(ctx, value.split(',')); return true;
      case 'suggest': await handleSuggestion(ctx, action, value); return true;
      case 'import': {
        const session = await takeSession(ctx.user.phone);
        if (action === 'yes' && session?.step !== 'import') {
          await ctx.reply('That import is no longer open. Please send the file again.');
          return true;
        }
        return finishImport(ctx, action === 'yes' ? session.data.rows : null);
      }
      case 'several': await undoSeveral(ctx, action); return true;
      case 'these': await replyRemoved(ctx, await deleteSlips(ctx.user, action.split(','))); return true;
      case 'on': { // "on:<entry>:20 off"
        const done = await followUpOn(ctx, action, value);
        return typeof done === 'string' ? runCommand(ctx, done) : done;
      }
      case 'acct': await handleAccountAction(ctx, action, value); return true;
      case 'count': await countAnyway(ctx, action, value); return true;
      case 'paid-by': await paidByOther(ctx, action, value); return true;
      case 'got': await gotShare(ctx, action, Number(rest[0]), rest.slice(1).join(':')); return true;
      case 'repaid': await gotBack(ctx, id); return true;
      case 'unrepaid': await notGotBack(ctx, id.slice(2)); return true;
      case 'claim': { // the undo button: "drop:<entry>", or "back:<entry>:<amount>:<person>" for the claim it replaced
        const [entryId, amount, ...name] = value.split(':');
        await clearSession(ctx.user.phone);
        if (action === 'back') {
          const claim = await claimEntry(ctx.user, entryId, { person: name.join(':'), amount: Number(amount) });
          await ctx.reply(`↩️ Back to what it was: ${claim.person} pays back ${formatMoney(claim.amount, ctx.user.currency)}.`);
          return true;
        }
        const dropped = await dropShares(ctx.user, entryId, { isClaim: true });
        await ctx.reply(dropped.length ? '↩️ No longer claimed. It counts as your own spending again.' : 'There is no open claim on this one any more.');
        return true;
      }
      case 'leave': await leaveNow(ctx, action); return true;
      case 'never-mind': await ctx.reply(LEFT_AS_IT_IS); return true;
      case 'closed': await ctx.reply('That question is no longer open. Please send it again.'); return true;
      case 'trip': await replyRemoved(ctx, await deleteTrip(ctx.user, value), '↩️ Trip removed.'); return true;
      case 'wipe': {
        // Only while the question is open, so an old button cannot erase anything.
        const session = await takeSession(ctx.user.phone);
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
