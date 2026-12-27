// Webhook for Meta's WhatsApp Cloud API.

import { Router } from 'express';
import { enqueue, receive } from '../bot/inbox.js';
import { readJson } from '../middleware/json.js';
import { checkSignature, requireSignature } from '../middleware/whatsappSignature.js';

const router = Router();

router.get('/', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (mode === 'subscribe' && process.env.VERIFY_TOKEN && token === process.env.VERIFY_TOKEN) {
    console.log('[WhatsApp] Webhook verified');
    return res.type('text/plain').send(String(challenge ?? ''));
  }
  console.warn('[WhatsApp] Webhook verification failed');
  return res.sendStatus(403);
});

const USUAL_BYTES = 100_000;
let bigOnes = 0;

/** A message is a few kilobytes. Meta may put up to 3 MB in one call, but a stranger must not fill the memory with that. */
function fewBigOnes(req, res, next) {
  if (Number(req.get('content-length')) <= USUAL_BYTES) return next();
  if (bigOnes >= 3) return res.set('Connection', 'close').sendStatus(503);
  bigOnes++;
  res.once('close', () => { bigOnes--; });
  return next();
}

router.post('/', requireSignature, fewBigOnes, readJson({ limit: '3mb', type: () => true, verify: checkSignature }), async (req, res) => {
  let fresh;
  try {
    fresh = await receive(readWebhook(req.body));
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
      const waUserId = message.from_user_id || message.system?.previous_user_id || null;
      const contact = contacts.find(c => (message.from && c.wa_id === message.from) || (waUserId && c.user_id === waUserId))
        || (contacts.length === 1 ? contacts[0] : null);
      if (!message.from && !waUserId) continue;
      incoming.push({ message, sender: { phone: message.from || null, waUserId, name: contact?.profile?.name || null } });
    }
  }
  return incoming;
}

export default router;
