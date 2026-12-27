// Works out what one incoming WhatsApp message wants, and answers it.
//
// The cheap and certain readings come first: an open question, a command, a
// correction, a typed expense. Only what none of them understands goes to AI.

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { MAX_FILE_MB, settings } from '../config/settings.js';
import { decodeText } from '../utils/csv.js';
import { extractDate } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { wordsToDigits } from '../utils/numberWords.js';
import { answering, hasChanged } from '../utils/turns.js';
import { formatMoney } from '../utils/money.js';
import { cut, listOf, withoutRuns } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import { interpretText, interpretVoice } from '../services/gemini.js';
import { previewCsv } from '../services/importer.js';
import { answerQuestion, parseQuestion, queryFromAi } from '../services/questions.js';
import { SLIP_TYPES, processSlip } from '../services/slips.js';
import { checkDailyLimit, isAdmin } from '../services/userService.js';
import { withMedia } from '../services/whatsapp.js';
import { runAdminCommand } from './admin.js';
import { tryAllOfThem } from './allOfThem.js';
import { IS_NO, IS_YES } from './answers.js';
import { asQuestion } from './asked.js';
import { tryBankMessage } from './bankMessages.js';
import { askIfInParts } from './bills.js';
import { askIfForGoal, runCommand } from './commands.js';
import { createContext } from './context.js';
import { isAboutLast } from './corrections.js';
import { askWhatFor, repliedEntries, replyWithSlip, saveEntries, tryCorrection } from './entries.js';
import { tryFact } from './facts.js';
import { continueFlow, handleAction, offerImport } from './flows.js';
import { tryCashBack, tryDiscount, tryFollowUp, tryReturned } from './followUps.js';
import { takeNumbers } from './longNumbers.js';
import { changeByName } from './named.js';
import { PRONOUN } from './names.js';
import { answerQuestionAtHome, askAboutPerson, askSum, askWhoGotIt } from './people.js';
import { sumsIn } from './plainNumbers.js';
import { inPlainWords } from './plainWords.js';
import { tryPlan } from './plans.js';
import { hasAccountNumber, hasBalance, hasSecret, looksPrivate } from './secrets.js';
import { severalThings } from './several.js';
import { amountsIn, findAmount, isSentence, looksLikeQuestion, parseQuickAdd, paymentMethod, saysDivision, takePrivate, titleCase } from './quickAdd.js';
import { isPhrase, isWhatTheySaid, needsYes } from './theirWords.js';

// Longer than any amount, so without one there is nothing to save.
const ONLY_A_NUMBER = '🔢 I see a phone or account number there, but no amount. With one I can save it, like *airtime 50 for 082 555 0100*.';
const HAS_A_SECRET = '🔒 That looks like a PIN or a code, so I left it alone and did not keep it. Was it something you paid for? Then send it without the code.';
const ABOUT_A_BALANCE = "🏦 I didn't get that. To tell me what is on your account, send for example *balance 5000*. For something you paid, send *checkers 120*.";
const HINT = "🤔 I didn't get that. Tell me what you spent (*coffee 45*), send a slip, or ask *how much on groceries this month?*\n\nSend *help* to see everything.";
const IS_THANKS = /^(?:ok(?:ay)?|k|sure|👍)\b|^👍/iu; // also said when nothing was asked
const TOO_LONG = "📜 That's more than I can read in one go. Please send it in shorter parts.";
const MAX_TEXT = 4000;
const NUMBER_WORDS = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|honderd|duisend|vyftig|twintig|tien)\b/i;

/** Answer one message from an active user. Throws only when nothing was done with it yet. */
export const handleMessage = (user, message, options) => answering(async () => {
  const ctx = await createContext(user, message);
  try {
    await respond(ctx, message);
  } catch (err) {
    if (!(err instanceof UserError)) console.error(`[Bot] ${message.type} message failed:`, err.code ? `${err.code} ${err.message}` : err);
    const answer = hasChanged() ? ctx.reply(explainLate(err)) : ctx.refuse(explain(err));
    await answer.catch(e => console.error('[Bot] Could not send the error reply:', e.message));
  }
  await ctx.finish().catch(err => console.error('[Bot] Could not finish an answer:', err.message)); // it was answered, so not once more
}, options);

function explain(err) {
  if (err instanceof UserError) return `⚠️ ${err.message}`;
  switch (err.code) {
    case 'NOT_A_RECEIPT': return "🤔 That doesn't look like a slip or invoice. Send a photo that shows the whole slip, or type it, like *lunch 120*.";
    case 'TOO_LARGE': return `📦 That file is too big for me. The limit is ${MAX_FILE_MB} MB.`;
    case 'QUOTA_EXCEEDED':
    case 'NOT_CONFIGURED':
    case 'AI_ERROR': return "⏳ I can't read that right now. Short messages like *coffee 45* always work, or try again later.";
    default: return '❌ Something went wrong on my side. Please try again in a minute.';
  }
}

/** It went wrong after something was saved. Who only hears "try again" sends it once more, and has it twice. */
const explainLate = err => (err instanceof UserError ? `⚠️ ${err.message}\n\n_What came before that is saved. Send *recent* to see it._`
  : '⚠️ Something went wrong on my side, but I had saved it already. Send *recent* to check before you send it again.');

async function respond(ctx, message) {
  switch (message.type) {
    case 'text': return handleText(ctx, message.text?.body);
    case 'button': return handleText(ctx, message.button?.text);
    case 'interactive': {
      const choice = message.interactive?.button_reply || message.interactive?.list_reply;
      if (!choice) return;
      let { id } = choice;
      if (/^(?:say|kept):/.test(id)) {
        const open = await ctx.takeOpen();
        const button = open?.data?.buttons?.find(b => b.id === id);
        if (open?.step === 'done') ctx.last = open.data;
        // It is about what the question was about, which is not always the last expense.
        if (button) ctx.replyTo = open.data.replyTo || null;
        else if (!(await repliedEntries(ctx))) ctx.replyTo = null;
        if (id.startsWith('kept:')) id = button?.kept || 'closed';
        if (id.startsWith('say:')) return readText(ctx, id.slice(4), { mayAsk: false }); // a whole sentence, as if they had typed it
      }
      if (!(await handleAction(ctx, id))) await ctx.reply(HINT);
      return;
    }
    case 'image': return handleSlip(ctx, message.image, 'photo');
    case 'document': return handleDocument(ctx, message.document);
    case 'audio': return handleVoice(ctx, message.audio);
    case 'reaction':
    case 'sticker':
    case 'system': return; // nothing to answer
    default: await ctx.reply('🙈 I can read text, photos of slips, PDFs, bank statements (CSV) and voice notes.');
  }
}

/** None of its words are kept, whatever we were waiting for. A question that is open stays open. */
async function leaveSecret(ctx) {
  const open = await ctx.takeOpen();
  ctx.said = 'the message with a code';
  if (!open || open.step === 'done') { await ctx.refuse(HAS_A_SECRET); return; }
  await setSession(ctx.user.phone, open.step, open.data);
  await ctx.reply(HAS_A_SECRET);
}

/**
 * @param {Object} [heard] - what Gemini made of a voice note; its transcript is the text
 */
async function handleText(ctx, input, heard) {
  const typed = withoutRuns(String(input || '')).replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
  if (!typed) return;
  const isTooLong = typed.length > MAX_TEXT;
  if (isTooLong && !heard) { await ctx.reply(TOO_LONG); return; }
  if (hasSecret(typed)) { await leaveSecret(ctx); return; }
  if (isTooLong) { // of a long voice note we take what Gemini made of it
    ctx.said = typed;
    if (!(await useInterpretation(ctx, heard, 'voice'))) await ctx.reply(TOO_LONG);
    return;
  }
  const instead = !heard && await tryBankMessage(ctx, typed);
  if (instead === true) return;
  const inDigits = wordsToDigits(typed);
  const text = instead || asQuestion(inPlainWords(inDigits));
  if (text !== inDigits) ctx.sums = inDigits.split('\n').flatMap(sumsIn);
  const answer = await continueFlow(ctx, text);
  if (answer !== true) await readText(ctx, answer || text, { heard }); // `answer`: what to read in its place
}

/** What is asked with the answer, as far as it matters: "coffee -45" is how some write what they spent, and others what they got back. */
const isStillOpen = ({ isMinus, isSomeDay }, _, { length }) => (isMinus && length === 1 ? '_Did you get this money back? Reply *refund*._'
  : isSomeDay ? `_Which day was ${length > 1 ? 'that' : 'it'}? Reply for example *tuesday*._` : null);

/** "Got 2300, coffee 45": the coffee is saved, and what has no name is left out. */
async function saveNamed(ctx, entries, source) {
  const unnamed = entries.filter(e => !e.merchant && (e.type !== 'income' || e.recurring));
  const named = entries.filter(e => !unnamed.includes(e));
  const sums = unnamed.length > 6 ? `${unnamed.length} of the amounts` : `the ${listOf(unnamed.map(e => `*${formatMoney(Math.abs(e.amount), e.currency || ctx.user.currency)}*`))}`;
  const leftOut = unnamed.length > 0 && `🤔 I didn't get what ${sums} ${unnamed.length > 1 ? 'were' : 'was'} for. Please send ${unnamed.length > 1 ? 'them' : 'that'} again with a name, like *plumber ${Math.abs(unnamed[0].amount)}*.`;
  if (!named.length) return ctx.refuse(leftOut);
  return saveEntries(ctx, named, { source, note: [named.map(isStillOpen).find(Boolean), leftOut].filter(Boolean).join('\n\n') || null });
}

/**
 * What our own rules make of it.
 * @param {{ source?: string, heard?: Object, isSaid?: boolean }} [how] - heard: what Gemini made of a voice note.
 *   isSaid: Gemini put it in these words, so what does not fit is left alone
 * @returns {Promise<null | { text: string, entries: Object[]|null, hasNumber: boolean, save: Function }>} null when it was answered
 */
// "Bought shoes at Mr Price", "had lunch at Nando's", "went to Spar": what they got, and not for how much.
const GOT_SOMETHING = /^(?:(?:i|we|ek|ons)\s+)?(?:(?:have|just|also|already|finally|het)\s+)*(?:(paid|bought|ordered|betaal|gekoop)|got|had|ate|drank|took|filled\s+up|(went\s+to|was\s+at|stopped\s+at|popped\s+in(?:to)?))\s+(?!(?:no|nothing|niks|too|so|a\s+lot|enough|more|less|it|that|this|them|him|her|me|us|back|already|late|early|attention)\b)(?=\p{L})/iu;
const COSTS_MONEY = new Set(['groceries', 'dining', 'gas', 'transport', 'shopping', 'airtime', 'pharmacy', 'entertainment', 'gifts']);
// "Lunch at Nando's", "petrol for the car", "uber to work", "new shoes": the thing or the shop by itself.
const A_THING = /^(?:(?:an?|the|my|our|some|new|just|only)\s+)*(\p{L}[\p{L}'& -]*?)(?:\s+(?:at|from|with|for|to)\s+\p{L}.*)?$/iu;
const NOT_YET = /\b(?:tomorrow|next|later|soon|when|if)\b/i;

async function askHowMuch(ctx, text) {
  if (ctx.replyTo || /\d/.test(text) || looksLikeQuestion(text) || NOT_YET.test(text)) return false;
  const said = extractDate(text, ctx.today).rest.trim();
  const [found, isPaid, isVisit] = said.match(GOT_SOMETHING) || [];
  const thing = !found && said.match(A_THING)?.[1];
  const isShop = thing && findMerchant(thing, { isName: true });
  const [entry, ...others] = ((found || isShop || (thing && matchCategory(thing, ctx.custom, { exact: true }))) && parseQuickAdd(`${text} 120`, ctx)) || [];
  if (!entry?.merchant || others.length || entry.unsure || entry.isOdd || entry.type !== 'expense') return false;
  if (isVisit ? !findMerchant(entry.merchant, { isName: true }) : !isPaid && !isShop && !COSTS_MONEY.has(entry.category)) return false;
  await askSum(ctx, 'How much was it?', text);
  return true;
}

const MOST_READINGS = 6; // of one message: "debit order vodacom 299" becomes another sentence, and that can become one more

async function followRules(ctx, input, how = {}) {
  const { source = 'text', heard, isSaid, read = [] } = how;
  // What a rule says to read in the place of this, unless that goes around in a circle.
  const canRead = next => typeof next === 'string' && next !== input && !read.includes(next) && read.length < MOST_READINGS;
  const readThis = next => followRules(ctx, next, { ...how, read: [...read, input] });
  const { user } = ctx;
  // "Paid Sam 200 on 0821234567": the number is a note for an expense, and in the way of anything else.
  const numbers = takeNumbers(input);
  const text = numbers && findAmount(numbers.rest) ? numbers.rest : input;
  ctx.said = text;
  if ((IS_YES.test(text) || IS_NO.test(text)) && !IS_THANKS.test(text) && await answerQuestionAtHome(ctx, IS_YES.test(text))) return null;
  if (!heard && !isSaid && isAdmin(user) && await runAdminCommand(ctx, input)) return null;
  if (/\bcash[\s-]?back\b/i.test(text) && await tryCashBack(ctx, text)) return null;
  if (/\d.*\b(?:off|cheaper|discount|voucher|coupon)\b/i.test(text) && !ctx.replyTo && await tryDiscount(ctx, text)) return null;
  const same = await tryAllOfThem(ctx, text);
  if (same === true) return null;
  if (canRead(same)) return readThis(same);
  const division = saysDivision(text, ctx);
  if (canRead(division)) return readThis(division); // people in the place of categories
  if (await severalThings(ctx, text, { source })) return null;
  // Someone who replies to a message, or says "undo", means an earlier expense.
  const followed = ctx.replyTo ? await tryFollowUp(ctx, text) : null;
  if (followed === true) return null;
  if (!followed && (ctx.replyTo || isAboutLast(text, ctx)) && await tryCorrection(ctx, text)) return null;
  if (!followed && (await tryReturned(ctx, text) || await runCommand(ctx, text))) return null;
  // These two can say what to read in its place.
  const instead = followed || (followed === null && await tryFollowUp(ctx, text)) || await tryCorrection(ctx, text) || await changeByName(ctx, text) || await tryFact(ctx, text) || await tryPlan(ctx, text);
  if (instead === true) return null;
  if (canRead(instead)) return readThis(instead);

  const entries = parseQuickAdd(input, ctx);
  // A transcript is read by Gemini, except bills: those need dates our own parser knows best.
  if (heard && !entries?.some(e => e.recurring) && await useInterpretation(ctx, heard, source)) return null;
  // "Gave her 100", "I pay him 350 a week", "paid him 500 for the garden"
  for (const e of entries || []) if (PRONOUN.test(e.merchant || '') && (e.note || entries.length === 1)) Object.assign(e, { merchant: e.note && titleCase(e.note), note: null });
  // "Groceries 350 + 120" is 470, and says how.
  for (const e of entries || []) e.note ??= ctx.sums?.find(s => s.value === Math.abs(e.amount))?.how || null;
  const save = async () => {
    if (entries.length === 1 && !entries[0].merchant) await askWhatFor(ctx, entries[0]);
    else if (entries.length === 1 && !heard && (await askAboutPerson(ctx, text, entries[0]) || await askIfForGoal(ctx, text, entries[0]) || await askIfInParts(ctx, text, entries[0]))) return;
    else await saveNamed(ctx, entries, source);
  };
  if (entries && !entries.some(e => e.isOdd || (e.unsure && !heard))) { await save(); return null; }
  if (!entries && await askHowMuch(ctx, text)) return null;
  const query = entries ? null : parseQuestion(text, ctx);
  if (query) { await ctx.reply(await answerQuestion(user, query, ctx)); return null; }
  return { text, entries, hasNumber: Boolean(numbers) && text === input, save };
}

/**
 * What somebody says, when it answers no question.
 * @param {{ heard?: Object, mayAsk?: boolean }} [how] - mayAsk: whether Gemini may have a look when we do not understand it
 */
async function readText(ctx, input, { heard, mayAsk = !heard } = {}) {
  const left = await followRules(ctx, input, { heard, source: heard ? 'voice' : 'text' });
  if (!left) return;
  const { text, entries, hasNumber, save } = left;
  // Our own reading is better than none, unless it is a sentence that we took for a name.
  const useOurs = async () => await askWhoGotIt(ctx, text) || (entries.some(e => e.isOdd) ? askIfSpent(ctx, text, entries) : save());
  // PINs, codes and long numbers stay here.
  if (mayAsk && !looksPrivate(text) && !hasNumber && /\d|\S\s+\S/.test(text)) {
    try {
      const read = await askGemini(ctx, text);
      if (read && await useInterpretation(ctx, read, 'text')) return;
      if (!read && entries) { await useOurs(); return; }
    } catch (err) {
      if (entries) { await useOurs(); return; }
      if (/\d/.test(text) || looksLikeQuestion(text) || NUMBER_WORDS.test(text) || text.split(/\s+/).length >= 5) throw err; // else the hint says more
    }
  }
  if (entries?.some(e => e.merchant) && !hasNumber && !looksPrivate(text)) { await askWhoGotIt(ctx, text) || await askIfSpent(ctx, text, entries); return; }
  if (hasNumber) { await ctx.reply(ONLY_A_NUMBER); return; }
  if (hasBalance(text)) { await ctx.refuse(ABOUT_A_BALANCE); return; }
  if (hasAccountNumber(text) && !hasSecret(text)) { await ctx.reply(ONLY_A_NUMBER); return; }
  if (looksPrivate(text)) { await leaveSecret(ctx); return; }
  await (findAmount(text) ? ctx.refuse(HINT) : ctx.reply(HINT));
}

/** An amount in a sentence that nobody understands: they say whether they spent it, or which one. */
async function askIfSpent(ctx, text, entries) {
  const show = ({ amount, currency }) => formatMoney(Math.abs(amount), currency || ctx.user.currency);
  const which = whichOfThem(ctx, text, entries);
  if (which) {
    const [{ date, paymentMethod }] = entries;
    const line = a => [a.name, `${a.amount}${a.currency ? ` ${a.currency}` : ''}`, paymentMethod?.toLowerCase(), date !== ctx.today && `on ${date}`].filter(Boolean).join(' ');
    const titled = a => [`${a.name} ${show(a)}`.trim(), show(a)].find(title => title.length <= 20) || `${a.amount}`;
    const all = which.every(a => a.name) && { id: `log:${which.map(line).join('\n')}`, title: which.length > 2 ? '✅ All of them' : '✅ Both', also: 'both|all(?: of (?:it|them))?|everything', isYes: true };
    return ctx.refuse('🤔 I\'m not sure what you mean, so I saved nothing. What did you spend?', [
      ...(all && all.id.length <= 200 ? [all] : []), ...which.map(a => ({ id: cut(`log:${line(a)}`, 200), title: titled(a), also: `(?:only |just )?(?:the )?(?:r ?)?${a.amount}` })), { id: 'never-mind', title: 'Nothing', also: 'neither|none(?: of them)?', isNo: true },
    ]);
  }
  const sums = listOf(entries.map(e => `*${show(e)}*`));
  const did = entries.every(e => e.type === 'income') ? 'get' : 'spend';
  const again = text.length <= 250 ? text : entries.map(e => `${e.merchant} ${e.amount}${e.currency ? ` ${e.currency}` : ''}`).join('\n');
  if (again.length > 250) return ctx.refuse(HINT);
  return ctx.refuse(`🤔 I'm not sure what you mean, so I saved nothing. Did you ${did} ${sums}?`, [
    { id: `log:${again}`, title: '✅ Yes, save it', also: `i ${did === 'get' ? 'got' : 'spent'} it${entries.length === 1 ? `|(?:r ?)?${entries[0].amount}` : ''}`, isYes: true }, { id: 'never-mind', title: 'No', isNo: true },
  ]);
}

/** The amounts to choose from, when we did not know what to do with one of them. Null when there is no doubt about how much it was. */
function whichOfThem(ctx, text, entries) {
  const found = amountsIn(text, ctx.today);
  const amounts = found.filter((a, i) => !a.isTotal && found.findIndex(b => b.amount === a.amount) === i);
  const isUsed = amount => entries.some(e => Math.abs(e.amount) === amount);
  // An amount that is not in the text was worked out from what is: "450 less 50".
  const isClear = amounts.length < 2 || amounts.length > 4 || amounts.every(a => isUsed(a.amount)) || entries.some(e => e.type === 'income' || !found.some(a => a.amount === Math.abs(e.amount)));
  return isClear ? null : amounts.map(a => ({ ...a, name: a.name.length > 30 || isSentence(a.name) ? '' : a.name.replace(/\s+/g, ' ') }));
}

/** Null when someone used up their AI calls for the day. */
async function askGemini(ctx, text) {
  const { allowed } = await checkDailyLimit(ctx.user, 'message');
  if (!allowed) return null;
  ctx.typing();
  return interpretText(text, { today: ctx.today, currency: ctx.user.currency, custom: ctx.custom });
}

/**
 * Gemini put it in the words of the bot: "split with Sam". Our own rules carry that out, or ask first when it holds
 * something that they did not say.
 * @returns {Promise<boolean>} whether that was understood
 */
async function doAsSaid(ctx, lines, source) {
  const [text, typed, prefix] = [lines.join('\n'), ctx.said, ctx.prefix];
  const isTheirs = isWhatTheySaid(text, typed, ctx.custom);
  if (needsYes(text) || !isTheirs) {
    if (text.length > 250 || (!isTheirs && !needsYes(text) && !lines.every(isPhrase))) return false;
    const [id, about] = await Promise.all([
      ctx.ask(`🤔 Do you mean this?\n${lines.map(line => `*${line}*`).join('\n')}`, [{ id: `say:${text}`, title: '✅ Yes', isYes: true }, { id: 'never-mind', title: 'No', isNo: true }], { replyTo: ctx.replyTo }),
      repliedEntries(ctx),
    ]);
    if (about) await ctx.remember(id, about);
    return true;
  }
  // They see how it was read, unless the answer says it all: "bills".
  if (/\d|\S\s+\S/.test(text)) ctx.prefix = [prefix, `💬 _${lines.join('_\n💬 _')}_`].filter(Boolean).join('\n');
  if (!(await followRules(ctx, text, { source, isSaid: true }))) return true;
  Object.assign(ctx, { said: typed, prefix });
  return false;
}

/** Act on what Gemini understood. Returns false when that was nothing. */
async function useInterpretation(ctx, read, source) {
  if (read.say.length) return doAsSaid(ctx, read.say, source);
  const entries = read.entries.filter(e => Number.isFinite(Number(e.amount)) && Number(e.amount) !== 0);
  if (entries.length) {
    const { isPrivate } = takePrivate(ctx.said);
    await saveEntries(ctx, entries.map(e => ({
      type: e.type, amount: e.amount, currency: e.currency, merchant: e.merchant || e.note, category: e.category,
      note: e.merchant ? e.note : null, paymentMethod: paymentMethod(e.payment_method) || e.payment_method,
      ...(e.paid_back_by && { claimFrom: e.paid_back_by }), isPrivate: isPrivate || Boolean(e.keep_private), date: e.date && e.date <= ctx.today ? e.date : ctx.today,
      ...(e.repeats && e.repeats !== 'none' && {
        recurring: { frequency: e.repeats, interval: Math.max(1, Math.round(e.repeats_every) || 1), ...(e.date > ctx.today && { date: e.date, day: Number(e.date.slice(8)) }) },
      }),
    })), { source });
    return true;
  }
  if (read.query?.metric === 'left') return runCommand(ctx, 'left');
  const query = queryFromAi(read.query, ctx);
  if (!query) return false;
  await ctx.reply(await answerQuestion(ctx.user, query, ctx));
  return true;
}

async function handleSlip(ctx, media, source) {
  const { allowed, limit } = await checkDailyLimit(ctx.user, 'slip');
  if (!allowed) { await ctx.reply(`📷 That's ${limit} slips today, which is the most I can read in a day. Please send the rest tomorrow, or type them.`); return; }
  ctx.typing();
  const result = await withMedia(media.id, file => processSlip(ctx.user, {
    ...file, caption: media.caption?.trim(), source, today: ctx.today,
  }));
  if (result.kind === 'statement') await offerImport(ctx, result.preview);
  else await replyWithSlip(ctx, result);
}

async function handleDocument(ctx, doc) {
  const name = doc?.filename || '';
  const type = (doc?.mime_type || '').split(';')[0].trim();
  if (/\.csv$/i.test(name) || /csv|comma-separated/i.test(type)) {
    ctx.typing();
    await offerImport(ctx, await withMedia(doc.id, ({ buffer }) => previewCsv(ctx.user, decodeText(buffer))));
  } else if (SLIP_TYPES.has(type)) {
    await handleSlip(ctx, doc, type === 'application/pdf' ? 'pdf' : 'photo');
  } else if (/\.(?:xlsx?|ofx|qif)$/i.test(name)) {
    await ctx.reply('📄 I can read bank statements as *CSV* or *PDF*. Please download it in one of those formats and send it again.');
  } else {
    await ctx.reply('📄 I can read photos, PDFs, and bank statements as CSV.');
  }
}

async function handleVoice(ctx, audio) {
  const { allowed } = await checkDailyLimit(ctx.user, 'message');
  if (!allowed) { await ctx.reply(`🎙️ I can listen to ${settings.aiMessagesPerDay} voice notes a day, and that's the limit for today. Typing still works.`); return; }
  ctx.typing();
  const heard = await withMedia(audio.id, ({ buffer, mimeType }) => interpretVoice({
    base64: buffer.toString('base64'), mimeType, today: ctx.today, currency: ctx.user.currency, custom: ctx.custom,
  }));
  if (!heard.transcript && !heard.entries.length && !heard.query && !heard.say.length) {
    await ctx.reply("🎙️ I couldn't make out what you said. Please try again, a bit closer to the phone.");
    return;
  }
  const transcript = (heard.transcript || '').replace(/[*_~`]+/g, ' ').trim();
  if (transcript) ctx.prefix = `🎙️ _${cut(transcript, 200)}_`;
  await handleText(ctx, transcript || 'voice note', heard);
}
