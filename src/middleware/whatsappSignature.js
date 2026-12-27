import crypto from 'node:crypto';
import { settings } from '../config/settings.js';

// Meta signs the exact bytes it sends with the app secret:
//   X-Hub-Signature-256: sha256=<HMAC_SHA256(appSecret, body)>
const HEADER = 'x-hub-signature-256';
const SIGNATURE = /^sha256=[0-9a-f]{64}$/i;

/**
 * Turn away what is not signed at all, before a byte of it is read.
 *
 * Without META_APP_SECRET anyone could write messages in someone else's name, so
 * a live server then takes none. On your own computer they are let through.
 */
export function requireSignature(req, res, next) {
  if (settings.lacksAppSecret) {
    console.error('[WhatsApp] Refused a message: META_APP_SECRET is not set.');
    return res.sendStatus(503); // Meta tries again for days, so nothing is lost
  }
  if (process.env.META_APP_SECRET && !SIGNATURE.test(req.get(HEADER) || '')) {
    console.warn('[WhatsApp] Refused a request without a signature.');
    return res.set('Connection', 'close').sendStatus(403);
  }
  return next();
}

/** For the `verify` of express.json(): it sees the bytes before anything makes sense of them. */
export function checkSignature(req, _res, bytes) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return;
  const expected = crypto.createHmac('sha256', secret).update(bytes).digest();
  const given = Buffer.from(req.get(HEADER).slice('sha256='.length), 'hex');
  if (!crypto.timingSafeEqual(given, expected)) throw new Error('the signature does not fit');
}
