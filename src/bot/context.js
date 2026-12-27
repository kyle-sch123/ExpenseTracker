// What a command needs to answer one message: who is asking, what day it is for
// them, and how to reply.

import { nanoid } from 'nanoid';
import prisma from '../db.js';
import { ownAccounts } from '../services/accounts.js';
import { customCategories } from '../services/categories.js';
import { keepSession, setSession, takeSession } from '../services/conversationState.js';
import { claimNotices, releaseNotices, waitingNotices } from '../services/notifications.js';
import { sendButtons, sendDocument, sendLink, sendList, sendText, sentThisMonth, showTyping } from '../services/whatsapp.js';
import { todayIn } from '../utils/dates.js';
import { hasChanged } from '../utils/turns.js';

const MAX_BODY = 1024; // for messages with buttons
const MAX_SAID = 1000; // a longer message is not kept at all: half of it would say something else
const [MAX_ID, MAX_ROW_ID] = [256, 200]; // characters behind a button, and behind a row of a menu

/** What is too long to go behind a button waits in the note about the question, and the button points to it. */
export function fitting(buttons) {
  const most = buttons?.length > 3 ? MAX_ROW_ID : MAX_ID;
  return buttons?.map(b => (b.id.length > most ? { ...b, id: `kept:${nanoid(8)}`, kept: b.id } : b));
}

/**
 * @param {Object} user
 * @param {Object} message - the incoming WhatsApp message
 */
export async function createContext(user, message = {}) {
  const sentAt = message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date();
  const isTyped = message.type === 'text' || message.type === 'button';
  // What every answer needs, all at the same time: the database may be far away.
  const asked = isTyped ? takeSession(user.phone) : undefined;
  const [custom, accounts, waiting, before] = await Promise.all([
    customCategories(user.id), ownAccounts(user), waitingNotices(user), asked, sentThisMonth(),
  ]).catch(async err => {
    // The message gets another try, and that needs the open question again.
    const question = await Promise.resolve(asked).catch(() => null);
    if (question) await keepSession(user.phone, question.step, question.data);
    throw err;
  });
  let open = before;
  const ctx = {
    user,
    messageId: message.id || null,
    replyTo: message.context?.id || null,
    // The day the message was sent. WhatsApp can deliver hours later.
    today: todayIn(user.timezone, sentAt),
    custom,
    accounts, // to know them by name; services/accounts.js has what is in them now
    prefix: null, // e.g. what we heard in a voice note
    said: null, // the typed message being answered
    was: null, // the message that this one corrects, when what it did was taken back for that
    last: null, // what the message before this one did, see ctx.done
    replied: false,
    sentAt,
    openSlip: null, // the question about a slip without a total that this message did not answer
  };

  /** Add queued notices (without buttons) to the end of a reply, to save a message. */
  const withNotices = async (text, limit) => {
    if (ctx.replied) return { text };
    const plain = (await claimNotices(user, waiting)).filter(n => {
      if (n.buttons) ctx.later = [...(ctx.later || []), n];
      return !n.buttons;
    });
    const added = [];
    let result = text;
    for (const notice of plain) {
      if (result.length + notice.body.length + 12 > limit) { await releaseNotices([notice]); continue; }
      result += `\n\n———\n${notice.body}`;
      added.push(notice);
    }
    return { text: result, added };
  };

  const deliver = async (text, limit, send) => {
    const body = ctx.prefix ? `${ctx.prefix}\n\n${text}` : text;
    ctx.prefix = null;
    const { text: full, added = [] } = await withNotices(body, limit);
    ctx.replied = true;
    try {
      return await send(full);
    } catch (err) {
      if (added.length) await releaseNotices(added);
      throw err;
    }
  };

  ctx.reply = (text, buttons) => deliver(text, buttons?.length ? MAX_BODY : 4000, full => (
    buttons?.length ? sendButtons(user.phone, full, buttons) : sendText(user.phone, full)));
  ctx.list = (text, label, rows) => deliver(text, 4000, full => sendList(user.phone, full, label, rows));
  ctx.link = (text, label, url) => deliver(text, MAX_BODY, full => sendLink(user.phone, full, label, url));
  const offer = (text, buttons) => (buttons?.length > 3 ? ctx.list(text, 'Choose', buttons) : ctx.reply(text, buttons)); // no more than three buttons go in a message
  const answers = (buttons, typed = []) => ({ buttons: [...buttons, ...typed] });
  ctx.document = file => { ctx.replied = true; return sendDocument(user.phone, file); };
  ctx.typing = () => showTyping(ctx.messageId);

  /** The open question, or what the message before this one did. Asking for it closes it. */
  ctx.takeOpen = async () => {
    const taken = open === undefined ? await takeSession(user.phone) : open;
    open = null;
    return taken;
  };

  /** What comes after the reply. Notices with their own buttons go out as separate messages. */
  ctx.finish = async () => {
    // Nobody looked at it, or the message only looked something up: "undo" still means what was done before it.
    const left = open || (!hasChanged() && ((ctx.openSlip && { step: 'slip', data: ctx.openSlip }) || (ctx.last && { step: 'done', data: ctx.last })));
    if (left) await keepSession(user.phone, left.step, left.data).catch(err => console.error('[Bot] Could not keep the undo note:', err.message));
    for (const notice of ctx.later || []) {
      await sendButtons(user.phone, notice.body, notice.buttons).catch(async err => {
        console.error('[Notices] Delivery failed:', err.message);
        await releaseNotices([notice]);
      });
    }
  };

  /** Note what this message did, so a following "undo" takes back exactly that (undo.js). */
  // The words are kept too: "it was 3500" sends them again with the new amount (flows.js). `was` is what they said before that.
  ctx.done = (kind, data = {}) => setSession(user.phone, 'done', { kind, ...data, ...(ctx.said?.length <= MAX_SAID && { said: ctx.said }), ...(ctx.was && { was: ctx.was }), ...(ctx.openSlip && { openSlip: ctx.openSlip }) });

  /**
   * Say why nothing was saved, or what to choose from first. "It was 50" is about this message then, and not about
   * whatever went well before it. What is on a button can be typed too, see answers.js. More than three choices go in a menu.
   * @param {{ typed?: Object[] }} [options] - typed: what they can also answer, without a button for it
   */
  ctx.refuse = async (text, choices, { typed } = {}) => {
    ctx.last = null;
    const buttons = fitting(choices);
    await Promise.all([(ctx.said || buttons || typed) && ctx.done('failed', (buttons || typed) && answers(buttons || [], typed)).catch(() => {}), offer(text, buttons)]);
  };

  /**
   * An answer that says what they could send: "No budgets yet. Set one like this…". The next message can be a short form of that
   * (invited.js), and "undo" is still about what was done before it.
   * @param {string} kind - what they are invited to send
   */
  ctx.invite = async (text, kind, about = {}) => {
    const question = await ctx.takeOpen(); // after a tap nobody looked at it yet
    if (question && question.step !== 'done') await setSession(user.phone, question.step, question.data);
    else ctx.last = { ...(question?.data || ctx.last || { kind: 'none' }), invites: { kind, ...about } };
    return ctx.reply(text);
  };

  /**
   * Ask before something is done. "Yes", "no" and what is on a button can be typed too, see answers.js.
   * After "no", another "undo" is about what was done before the question: `last`.
   * @param {{ typed?: Object[], replyTo?: string|null, isLookUp?: boolean }} [options] - typed: as above.
   *   replyTo: the message that their answer is about. isLookUp: it answers them and asks nothing, so "undo" is about what was done before
   */
  ctx.ask = async (text, choices, { typed, replyTo, isLookUp } = {}) => {
    const last = ctx.last?.kind === 'asked' ? ctx.last.last : ctx.last;
    ctx.last = null;
    const buttons = fitting(choices);
    const [id] = await Promise.all([offer(text, buttons), ctx.done('asked', { ...answers(buttons, typed), ...(last && { last }), ...(replyTo && { replyTo }), ...(isLookUp && { isLookUp }) })]);
    return id;
  };

  /** Remember which entries a message was about, so a reply to it can change them. */
  ctx.remember = async (messageIds, entries) => {
    const messages = [].concat(messageIds).filter(Boolean);
    if (messages.length && entries.length) await prisma.$executeRaw`
      INSERT INTO "MessageRef" ("messageId", "receiptId", "userId")
      SELECT m, r, ${user.id} FROM unnest(${messages}::text[]) m, unnest(${entries.map(e => e.id)}::text[]) r ON CONFLICT DO NOTHING`;
  };
  return ctx;
}
