// Webhook for Meta's WhatsApp Cloud API.

import { Router } from 'express';
import prisma from '../db.js';
import { announceRequest } from '../bot/admin.js';
import { handleMessage } from '../bot/handler.js';
import { notRegisteredText, welcomeText } from '../bot/messages.js';
import { verifyWhatsappSignature } from '../middleware/whatsappSignature.js';
import {
  changeAddress, checkOnce, findSender, markWelcomed, registerPending, touchInbound,
} from '../services/userService.js';
import { sendText } from '../services/whatsapp.js';
import { todayIn } from '../utils/dates.js';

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
export function readWebhook(body) {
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
  const withId = incoming.filter(i => i.message.id);
  if (!withId.length) return incoming;
  const results = await prisma.$transaction(withId.map(i => (
    prisma.processedMessage.createMany({ data: [{ id: i.message.id }], skipDuplicates: true }))));
  const seen = new Set(withId.filter((_, n) => results[n].count === 0));
  return incoming.filter(i => !seen.has(i));
}

// ── One at a time per person ─────────────────────────────────────────────────
// "coffee 45" and "undo" can arrive within a second and must stay in order.

const queues = new Map();

function enqueue({ message, sender }) {
  const key = sender.waUserId || sender.phone;
  const job = (queues.get(key) || Promise.resolve())
    .then(() => processMessage(message, sender))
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

  let user = await findSender(sender) || await registerPending(sender) || await findSender(sender);
  user = await touchInbound(user, at);
  console.log(`[WhatsApp] ${message.type} from ${user.id} (${user.status})`);

  if (user.status === 'blocked') return undefined;
  if (user.status !== 'active') {
    // Once a day: strangers should not use up the free messages.
    if (await checkOnce(`wait:${user.phone}`, todayIn(user.timezone))) await sendText(user.phone, notRegisteredText());
    return announceRequest(user);
  }
  if (!user.name && sender.name) {
    user = await prisma.user.update({ where: { id: user.id }, data: { name: sender.name.slice(0, 80) } });
  }
  if (!user.welcomed) {
    await sendText(user.phone, welcomeText(user));
    user = await markWelcomed(user);
    if (message.type === 'text' && GREETING.test(message.text?.body?.trim() || '')) return undefined;
  }
  return handleMessage(user, message);
}

export default router;
