import crypto from 'node:crypto';
import { settings } from '../config/settings.js';

/**
 * Verify Meta's X-Hub-Signature-256 header on incoming webhook POSTs.
 *
 * Meta signs the raw request body with the app secret:
 *   X-Hub-Signature-256: sha256=<HMAC_SHA256(appSecret, rawBody)>
 *
 * Requires req.rawBody (captured via express.json's verify option in server.js).
 * Without META_APP_SECRET anyone could write messages in someone else's name, so
 * a live server then takes none. On your own computer they are let through.
 */
export function verifyWhatsappSignature(req, res, next) {
  if (settings.lacksAppSecret) {
    console.error('[WhatsApp] Refused a message: META_APP_SECRET is not set.');
    return res.sendStatus(503); // Meta tries again for days, so nothing is lost
  }
  const secret = process.env.META_APP_SECRET;
  if (!secret) return next();

  const signature = req.get('x-hub-signature-256');
  if (!signature || !req.rawBody) {
    console.warn('[WhatsApp] Missing signature or raw body — rejecting');
    return res.sendStatus(403);
  }

  const expected = 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(req.rawBody)
    .digest('hex');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    console.warn('[WhatsApp] Invalid webhook signature — rejecting');
    return res.sendStatus(403);
  }

  next();
}
