// Webhook for Meta's WhatsApp Cloud API.

import { Router } from 'express';
import prisma from '../db.js';
import { announceRequest } from '../bot/admin.js';
import { handleMessage } from '../bot/handler.js';
import { notRegisteredText, welcomeText } from '../bot/messages.js';
import { verifyWhatsappSignature } from '../middleware/whatsappSignature.js';
import {
  answersStranger, changeAddress, findSender, markWelcomed, registerPending, touchInbound, updateUser,
} from '../services/userService.js';
import { sendText } from '../services/whatsapp.js';

const router = Router();
const GREETING = /^(?:hi|hello|hey|hallo|start|help|menu|sawubona|molo|howzit|good (?:morning|day|afternoon|evening))\b[\s!.]*$/i;

router.get('/', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (mode === 'subscribe' && process.env.VERIFY_TOKEN && token === process.env.VERIFY_TOKEN) {
    console.log('[WhatsApp] Webhook verified');
    return res.type('text/plain').send(String(challenge ?? ''));
  }
  console.warn('[WhatsApp] Webhook verification failed');
  return res.sendStatus(403);
});

router.post('/', verifyWhatsappSignature, async (req, res) => {
  const incoming = readWebhook(req.body);
  let fresh;
  try {
    fresh = await claim(incoming);
  } catch (err) {
    // Meta keeps retrying for days, so nothing is lost while the database is down.
    console.error('[WhatsApp] Database unavailable, asking Meta to retry:', err.message);
    return res.sendStatus(503);
  }
  res.sendStatus(200); // before the work: Meta expects an answer within seconds
  for (const item of fresh) enqueue(item);
  return undefined;
});

/** One webhook call can hold several messages, from several people. */
function readWebhook(body) {
  const incoming = [];
  for (const change of (body?.entry || []).flatMap(e => e.changes || [])) {
    const value = change.value || {};
    for (const status of value.statuses || []) {
      if (status.status !== 'failed') continue;
      const error = status.errors?.[0];
      console.warn(`[WhatsApp] A message was not delivered: ${error?.code} ${error?.title || error?.message || ''}`);
    }
    for (const message of value.messages || []) {
      const contacts = value.contacts || [];
      const waUserId = message.from_user_id || null;
      const contact = contacts.find(c => (message.from && c.wa_id === message.from) || (waUserId && c.user_id === waUserId))
        || (contacts.length === 1 ? contacts[0] : null);
      if (!message.from && !waUserId) continue;
      incoming.push({ message, sender: { phone: message.from || null, waUserId, name: contact?.profile?.name || null } });
    }
  }
  return incoming;
}

/** Meta delivers at least once. Keep only what was not handled before. */
async function claim(incoming) {
  const ids = incoming.map(i => i.message.id).filter(Boolean);
  if (!ids.length) return incoming;
  // createMany() would take three trips to a database that may be far away.
  const rows = await prisma.$queryRaw`
    INSERT INTO "ProcessedMessage" ("id") SELECT unnest(${ids}::text[]) ON CONFLICT DO NOTHING RETURNING "id"`;
  const fresh = new Set(rows.map(r => r.id));
  return incoming.filter(i => !i.message.id || fresh.delete(i.message.id)); // once, also when it is in here twice
}

// ── One at a time per person ─────────────────────────────────────────────────
// "coffee 45" and "undo" can arrive within a second and must stay in order.

const queues = new Map();
const PAUSE_MS = 1000;

/** Errors while a message is answered are answered too. Any other means that nothing was done with it yet, and Meta does not send it again. */
async function processOrRetry(message, sender) {
  try {
    return await processMessage(message, sender);
  } catch (err) {
    console.error('[WhatsApp] Trying a message once more:', err.message);
    await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
    return processMessage(message, sender);
  }
}

function enqueue({ message, sender }) {
  const key = sender.waUserId || sender.phone;
  const job = (queues.get(key) || Promise.resolve())
    .then(() => processOrRetry(message, sender))
    .catch(err => console.error('[WhatsApp] Message handling failed:', err))
    .finally(() => { if (queues.get(key) === job) queues.delete(key); });
  queues.set(key, job);
}

/** Wait for messages that are still being answered (at shutdown, and in tests). */
export async function drain() {
  while (queues.size) await Promise.all(queues.values());
}

async function processMessage(message, sender) {
  const at = message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date();
  if (message.type === 'system') return changeAddress(sender, message.system);

  const user = await findSender(sender) || await registerPending(sender) || await findSender(sender);
  console.log(`[WhatsApp] ${message.type} from ${user.id} (${user.status})`);
  // Noted while we work on the answer, so that nobody waits for it.
  const noted = touchInbound(user, at).catch(err => console.error('[WhatsApp] Could not note when someone wrote:', err.message));
  try {
    return await answer(user, message, sender);
  } finally {
    await noted;
  }
}

async function answer(user, message, sender) {
  if (user.status === 'blocked') return undefined;
  if (user.status !== 'active') {
    if (!(await answersStranger(user))) return undefined;
    await sendText(user.phone, notRegisteredText()).catch(err => console.error('[WhatsApp] Could not answer:', err.message));
    return announceRequest(user);
  }
  if (!user.name && sender.name) {
    user = await updateUser(user, { name: sender.name });
  }
  if (!user.welcomed) {
    await sendText(user.phone, welcomeText(user));
    user = await markWelcomed(user);
    if (message.type === 'text' && GREETING.test(message.text?.body?.trim() || '')) return undefined;
  }
  return handleMessage(user, message);
}

export default router;
