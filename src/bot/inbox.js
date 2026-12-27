// Messages that came in over WhatsApp, until they are answered.
//
// Meta sends a message until it hears "200", and then never again. So what we took on stays in
// the database until its answer is out. After a deploy, a crash or a moment without the
// database, the next sweep finds what was left and answers it.

import prisma from '../db.js';
import { answersStranger, changeAddress, findSender, markWelcomed, registerPending, touchInbound, updateUser } from '../services/userService.js';
import { sendText } from '../services/whatsapp.js';
import { cut } from '../utils/text.js';
import { announceRequest } from './admin.js';
import { handleMessage } from './handler.js';
import { notRegisteredText, welcomeText } from './messages.js';

const GREETING = /^(?:hi|hello|hey|hallo|start|help|menu|sawubona|molo|howzit|good (?:morning|day|afternoon|evening))\b[\s!.]*$/i;
const RETRY_AFTER_MS = [1000, 4000, 12_000]; // in line, so that "undo" waits for the "coffee 45" before it
const SWEEP_EVERY_MS = 20_000;
const LEFT_AFTER_S = 60; // without a sign for this long, no server works on it any more
const MAX_TRIES = 2; // a message that stops the server each time must not do so for ever

const queues = new Map(); // by person, the last message in line
const waiting = new Set(); // ids of messages that wait for their turn here
const busy = new Set(); // ids of messages that are being answered
const answered = new Set(); // ids that the database does not know about yet
const notes = new Set(); // what is still on its way to the database
let isClosing = false;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Something to finish before the server stops, but not to wait for now. */
function inBackground(work, what) {
  const note = work.catch(err => console.error(`[Inbox] Could not ${what}:`, err.message)).finally(() => notes.delete(note));
  notes.add(note);
  return note;
}

// ── What came in ─────────────────────────────────────────────────────────────

/**
 * Take on the messages of one call from Meta, and answer them. Throws when the database is
 * away: nothing was taken on then, and Meta has to send them again.
 * @param {{ message: Object, sender: { phone: string|null, waUserId: string|null, name: string|null } }[]} incoming
 */
export async function receive(incoming) {
  const known = incoming.filter(i => i.message.id);
  const fresh = new Set();
  if (known.length) {
    // Meta delivers at least once. createMany() would take three trips to a database that may be far away.
    const rows = await prisma.$queryRaw`
      INSERT INTO "ProcessedMessage" ("id", "content", "seenAt", "createdAt")
      SELECT "id", "content"::jsonb, now(), now() + "place" * interval '1 millisecond'
      FROM unnest(${known.map(i => i.message.id)}::text[], ${known.map(i => JSON.stringify(i))}::text[]) WITH ORDINALITY AS t("id", "content", "place")
      ON CONFLICT DO NOTHING RETURNING "id"`;
    for (const { id } of rows) fresh.add(id);
  }
  // Once, also when it is in there twice.
  return incoming.filter(i => !i.message.id || fresh.delete(i.message.id));
}

/** Answer someone's messages one by one: "coffee 45" and "undo" can arrive within a second. */
export function enqueue(item) {
  const key = item.sender.waUserId || item.sender.phone;
  if (item.message.id) waiting.add(item.message.id);
  const job = (queues.get(key) || Promise.resolve())
    .then(() => work(item))
    .finally(() => { if (queues.get(key) === job) queues.delete(key); });
  queues.set(key, job);
}

/** Wait for messages that are still being answered (at shutdown, and in tests). */
export async function drain() {
  while (queues.size || notes.size) await Promise.all([...queues.values(), ...notes]);
}

/** Never throws. What could not be answered now is left for the next sweep. */
async function work(item) {
  const { id } = item.message;
  waiting.delete(id);
  if (isClosing) return; // the next server answers it
  if (id) busy.add(id);
  try {
    if (item.wasChanging || item.tries > MAX_TRIES) await sayItStopped(item);
    else await answerOrRetry(item);
    if (id) answered.add(id);
  } catch (err) {
    console.error('[Inbox] Could not answer a message, so I try again later:', err.message);
  } finally {
    busy.delete(id);
  }
  if (answered.size) inBackground(noteAnswered(), 'note what was answered');
}

/** Errors while a message is answered are answered too. Any other means that nothing was done with it yet. */
async function answerOrRetry(item) {
  for (const wait of [...RETRY_AFTER_MS, null]) {
    try {
      return await answer(item);
    } catch (err) {
      if (wait === null || isClosing) throw err;
      console.error('[Inbox] Trying a message once more:', err.message);
      await pause(wait);
    }
  }
}

// ── What is left ─────────────────────────────────────────────────────────────

async function noteAnswered() {
  const ids = [...answered];
  if (!ids.length) return;
  await prisma.$executeRaw`UPDATE "ProcessedMessage" SET "content" = NULL, "seenAt" = NULL WHERE "id" = ANY(${ids}::text[])`;
  for (const id of ids) answered.delete(id);
}

/** Sent before the first change, on the first free connection: what the change does is there, so is this. */
const noteChange = id => () => inBackground(prisma.$executeRaw`UPDATE "ProcessedMessage" SET "changedAt" = now() WHERE "id" = ${id}`, 'note that a message changes something');

/** Say that our messages are still being worked on, and take over those that nobody works on. */
export async function sweep() {
  await noteAnswered();
  const ours = [...waiting, ...busy];
  // One of ours can be answered at this very moment: its row has no "seenAt" any more, and stays that way.
  if (ours.length) await prisma.$executeRaw`UPDATE "ProcessedMessage" SET "seenAt" = now() WHERE "id" = ANY(${ours}::text[]) AND "seenAt" IS NOT NULL`;
  if (isClosing) return;
  const left = await prisma.$queryRaw`
    UPDATE "ProcessedMessage" SET "seenAt" = now(), "tries" = "tries" + 1
    WHERE "id" IN (
      SELECT "id" FROM "ProcessedMessage"
      WHERE "seenAt" < now() - ${LEFT_AFTER_S} * interval '1 second' AND "content" IS NOT NULL AND "id" <> ALL(${ours}::text[])
      ORDER BY "createdAt" LIMIT 20 FOR UPDATE SKIP LOCKED
    )
    RETURNING "content", "changedAt", "tries", "createdAt"`;
  if (left.length) console.log(`[Inbox] ${left.length} unanswered message${left.length === 1 ? '' : 's'} from before.`);
  for (const { content, changedAt, tries } of left.sort((a, b) => a.createdAt - b.createdAt)) enqueue({ ...content, wasChanging: Boolean(changedAt), tries });
}

const SPOKEN = { image: 'your photo', audio: 'your voice note', video: 'your video' };
const about = ({ type, text, button, interactive, document }) => {
  const words = text?.body || button?.text || interactive?.button_reply?.title || interactive?.list_reply?.title || document?.filename;
  return SPOKEN[type] || (words ? `*${cut(words.replace(/[*\s]+/g, ' ').trim(), 80)}*` : 'your last message');
};

/** It was cut off after it had changed something, so doing it over could save it twice. */
async function sayItStopped({ message, sender, wasChanging }) {
  const user = await findSender(sender);
  if (user?.status !== 'active' || message.type === 'system') return;
  await sendText(user.phone, wasChanging
    ? `⚠️ I was cut off while I worked on ${about(message)}. Some of it may be saved already, so send *recent* to check before you send it again.`
    : `❌ Something keeps going wrong with ${about(message)}, so I stopped trying. Short messages like *coffee 45* always work.`);
}

/**
 * Look for messages that were left, now and every few seconds.
 * @returns {() => Promise<void>} stops it: finishes what was begun, and leaves the rest to the next server
 */
export function startInbox() {
  isClosing = false;
  const look = () => inBackground(sweep(), 'look for unanswered messages');
  look();
  const timer = setInterval(look, SWEEP_EVERY_MS);
  timer.unref();
  return async () => {
    isClosing = true;
    const ids = [...waiting];
    if (ids.length) inBackground(prisma.$executeRaw`UPDATE "ProcessedMessage" SET "seenAt" = 'epoch' WHERE "id" = ANY(${ids}::text[])`, 'hand over what is waiting');
    await drain();
    clearInterval(timer);
    await noteAnswered().catch(err => console.error('[Inbox] Could not note what was answered:', err.message));
  };
}

// ── The answer ───────────────────────────────────────────────────────────────

async function answer({ message, sender }) {
  const at = message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date();
  if (message.type === 'system') return changeAddress(sender, message.system);

  const user = await findSender(sender) || await registerPending(sender) || await findSender(sender);
  console.log(`[WhatsApp] ${message.type} from ${user.id} (${user.status})`);
  // Noted while we work on the answer, so that nobody waits for it.
  const noted = touchInbound(user, at).catch(err => console.error('[WhatsApp] Could not note when someone wrote:', err.message));
  try {
    return await answerPerson(user, message, sender);
  } finally {
    await noted;
  }
}

async function answerPerson(user, message, sender) {
  if (user.status === 'blocked') return undefined;
  if (user.status !== 'active') {
    if (!(await answersStranger(user))) return undefined;
    await sendText(user.phone, notRegisteredText()).catch(err => console.error('[WhatsApp] Could not answer:', err.message));
    return announceRequest(user, sender);
  }
  if (!user.name && sender.name) {
    user = await updateUser(user, { name: sender.name });
  }
  if (!user.welcomed) {
    await sendText(user.phone, welcomeText(user));
    user = await markWelcomed(user);
    if (message.type === 'text' && GREETING.test(message.text?.body?.trim() || '')) return undefined;
  }
  return handleMessage(user, message, message.id ? { onChange: noteChange(message.id) } : undefined);
}
