// Works out what one incoming WhatsApp message wants, and answers it.
//
// The cheap and certain readings come first: an open question, a command, a
// correction, a typed expense. Only what none of them understands goes to AI.

import { MAX_FILE_MB, settings } from '../config/settings.js';
import { decodeText } from '../utils/csv.js';
import { UserError } from '../utils/errors.js';
import { wordsToDigits } from '../utils/numberWords.js';
import { answering, hasChanged } from '../utils/turns.js';
import { cut } from '../utils/text.js';
import { interpretText, interpretVoice } from '../services/gemini.js';
import { previewCsv } from '../services/importer.js';
import { answerQuestion, parseQuestion, queryFromAi } from '../services/questions.js';
import { SLIP_TYPES, processSlip } from '../services/slips.js';
import { checkDailyLimit, isAdmin } from '../services/userService.js';
import { withMedia } from '../services/whatsapp.js';
import { runAdminCommand } from './admin.js';
import { tryAllOfThem } from './allOfThem.js';
import { IS_NO, IS_YES } from './answers.js';
import { runCommand } from './commands.js';
import { createContext } from './context.js';
import { isAboutLast } from './corrections.js';
import { askWhatFor, replyWithSlip, saveEntries, tryCorrection } from './entries.js';
import { continueFlow, handleAction, offerImport } from './flows.js';
import { tryCashBack, tryDiscount, tryFollowUp, tryReturned } from './followUps.js';
import { takeNumbers } from './longNumbers.js';
import { changeByName } from './named.js';
import { answerQuestionAtHome, askAboutPerson } from './people.js';
import { severalThings } from './several.js';
import { findAmount, looksLikeQuestion, looksPrivate, parseQuickAdd, paymentMethod, takePrivate } from './quickAdd.js';

// Longer than any amount, so without one there is nothing to save.
const ONLY_A_NUMBER = '🔢 I see a phone or account number there, but no amount. With one I can save it, like *airtime 50 for 082 555 0100*.';
const HAS_A_SECRET = '🔒 That looks like a PIN or a code, so I left it alone and did not keep it. Was it something you paid for? Then send it without the code.';
const HINT = "🤔 I didn't get that. Tell me what you spent (*coffee 45*), send a slip, or ask *how much on groceries this month?*\n\nSend *help* to see everything.";
const IS_THANKS = /^(?:ok(?:ay)?|k|sure|👍)\b|^👍/iu; // also said when nothing was asked
const TOO_LONG = "📜 That's more than I can read in one go. Please send it in shorter parts.";
const MAX_TEXT = 4000;
const NUMBER_WORDS = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|honderd|duisend|vyftig|twintig|tien)\b/i;

/** Answer one message from an active user. Never throws. */
export const handleMessage = (user, message) => answering(async () => {
  const ctx = await createContext(user, message);
  try {
    await respond(ctx, message);
  } catch (err) {
    if (!(err instanceof UserError)) console.error(`[Bot] ${message.type} message failed:`, err.code ? `${err.code} ${err.message}` : err);
    const answer = hasChanged() ? ctx.reply(explainLate(err)) : ctx.refuse(explain(err));
    await answer.catch(e => console.error('[Bot] Could not send the error reply:', e.message));
  }
  await ctx.finish().catch(err => console.error('[Bot] Could not finish an answer:', err.message)); // it was answered, so not once more
});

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
      if (choice?.id.startsWith('say:')) { // a whole sentence, as if they had typed it
        await ctx.takeOpen();
        return readText(ctx, choice.id.slice(4));
      }
      if (choice && !(await handleAction(ctx, choice.id))) await ctx.reply(HINT);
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

/**
 * @param {Object} [heard] - what Gemini made of a voice note; its transcript is the text
 */
async function handleText(ctx, input, heard) {
  const typed = String(input || '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
  if (!typed) return;
  if (typed.length > MAX_TEXT && !heard) { await ctx.reply(TOO_LONG); return; }
  const text = wordsToDigits(typed);
  const answer = await continueFlow(ctx, text);
  if (answer !== true) await readText(ctx, answer || text, heard); // `answer`: what to read in its place
}

/** What somebody says, when it answers no question. */
async function readText(ctx, input, heard) {
  const { user } = ctx;
  // "Paid Sam 200 on 0821234567": the number is a note for an expense, and in the way of anything else.
  const numbers = takeNumbers(input);
  const text = numbers && findAmount(numbers.rest) ? numbers.rest : input;
  ctx.said = text;
  if ((IS_YES.test(text) || IS_NO.test(text)) && !IS_THANKS.test(text) && await answerQuestionAtHome(ctx, IS_YES.test(text))) return;
  if (!heard && isAdmin(user) && await runAdminCommand(ctx, input)) return;
  if (/\bcash[\s-]?back\b/i.test(text) && await tryCashBack(ctx, text)) return;
  if (/\d.*\b(?:off|cheaper|discount|voucher|coupon)\b/i.test(text) && !ctx.replyTo && await tryDiscount(ctx, text)) return;
  const same = await tryAllOfThem(ctx, text);
  if (same) return same === true ? undefined : readText(ctx, same, heard);
  if (await severalThings(ctx, text, { source: heard ? 'voice' : 'text' })) return;
  // Someone who replies to a message, or says "undo", means an earlier expense.
  const followed = ctx.replyTo ? await tryFollowUp(ctx, text) : null;
  if (followed === true) return;
  if (!followed && (ctx.replyTo || isAboutLast(text)) && await tryCorrection(ctx, text)) return;
  if (!followed && (await tryReturned(ctx, text) || await runCommand(ctx, text))) return;
  // These two can say what to read in its place.
  const instead = followed || (followed === null && await tryFollowUp(ctx, text)) || await tryCorrection(ctx, text) || await changeByName(ctx, text);
  if (instead) return instead === true ? undefined : readText(ctx, instead, heard);

  const entries = parseQuickAdd(input, ctx);
  // A transcript is read by Gemini, except bills: those need dates our own parser knows best.
  if (heard && !entries?.some(e => e.recurring) && await useInterpretation(ctx, heard, 'voice')) return;
  const save = async () => {
    if (entries.length === 1 && !entries[0].merchant) await askWhatFor(ctx, entries[0]);
    else if (entries.length === 1 && !heard && await askAboutPerson(ctx, text, entries[0])) return;
    // "Coffee -45" is how some write what they spent, and others what they got back.
    else await saveEntries(ctx, entries, { source: heard ? 'voice' : 'text', ...(entries.length === 1 && entries[0].isMinus && { note: '_Did you get this money back? Reply *refund*._' }) });
  };
  if (entries && (heard || !entries.some(e => e.unsure))) return save();
  const query = entries ? null : parseQuestion(text, ctx);
  if (query) { await ctx.reply(await answerQuestion(user, query, ctx)); return; }

  // PINs, codes and long numbers stay here.
  const hasNumber = numbers && text === input;
  const worthAsking = !looksPrivate(text) && !hasNumber && (/\d/.test(text) || looksLikeQuestion(text) || NUMBER_WORDS.test(text) || text.split(/\s+/).length >= 5);
  if (!heard && worthAsking) {
    try {
      const read = await askGemini(ctx, text);
      if (read && await useInterpretation(ctx, read, 'text')) return;
      if (!read && entries) return save();
    } catch (err) {
      if (!entries) throw err; // our own reading is better than none
      return save();
    }
  }
  if (hasNumber) { await ctx.reply(ONLY_A_NUMBER); return; }
  if (looksPrivate(text)) { ctx.said = 'the message with a code'; await ctx.refuse(HAS_A_SECRET); return; } // none of its words are kept
  await (findAmount(text) ? ctx.refuse(HINT) : ctx.reply(HINT));
}

/** Null when someone used up their AI calls for the day. */
async function askGemini(ctx, text) {
  const { allowed } = await checkDailyLimit(ctx.user, 'message');
  if (!allowed) return null;
  ctx.typing();
  return interpretText(text, { today: ctx.today, currency: ctx.user.currency, custom: ctx.custom });
}

/** Act on what Gemini understood. Returns false when that was nothing. */
async function useInterpretation(ctx, read, source) {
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
  if (!heard.transcript && !heard.entries.length && !heard.query) {
    await ctx.reply("🎙️ I couldn't make out what you said. Please try again, a bit closer to the phone.");
    return;
  }
  const transcript = (heard.transcript || '').replace(/[*_~`]+/g, ' ').trim();
  if (transcript) ctx.prefix = `🎙️ _${cut(transcript, 200)}_`;
  await handleText(ctx, transcript || 'voice note', heard);
}
