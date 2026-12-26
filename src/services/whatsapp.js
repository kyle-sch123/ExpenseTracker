// Meta WhatsApp Cloud API client.
//
// Since October 2026 Meta gives each number 1,000 free replies a month, so the
// bot answers with one message wherever it can, counts what it sends, and stops
// at the limit.

import prisma from '../db.js';
import { MAX_FILE_MB, settings } from '../config/settings.js';
import { todayIn } from '../utils/dates.js';
import { MB, takeTurns } from '../utils/limiter.js';
import { remember } from '../utils/turns.js';

const LIMITS = { text: 4096, body: 1024, button: 20, rowTitle: 24, rowDescription: 72, listButton: 20 };
const TIMEOUT_MS = 30_000;

const clip = (text, max) => {
  const chars = [...String(text)];
  return chars.length <= max ? String(text) : `${chars.slice(0, max - 1).join('')}…`;
};

/** People can hide their phone number; they are then addressed by WhatsApp's own id. */
export function recipient(address) {
  return /^\d+$/.test(address) ? { to: address } : { recipient: address };
}

async function graph(path, options = {}, attempt = 1) {
  const retry = async () => {
    await new Promise(resolve => setTimeout(resolve, 500 * attempt));
    return graph(path, options, attempt + 1);
  };
  let res;
  try {
    res = await fetch(`${settings.graphBase}/${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, ...options.headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // Not retried after a timeout: the message may have gone out already.
    if (err.name !== 'TimeoutError' && attempt < 3) return retry();
    throw err;
  }
  if (res.ok) return res.json();
  if ((res.status >= 500 || res.status === 429) && attempt < 3) return retry();
  const detail = await res.json().catch(() => ({}));
  const error = new Error(`WhatsApp API ${res.status}: ${detail.error?.message || 'unknown error'}`);
  error.status = res.status;
  error.metaCode = detail.error?.code;
  throw error;
}

const sentKey = () => ({ phone: 'wa:sent', date: todayIn('UTC').slice(0, 7) });

/** Messages sent this calendar month, looked up once per message that is answered. */
export const sentThisMonth = () => remember('sent', async () => {
  const row = await prisma.usageDaily.findUnique({ where: { phone_date: sentKey() } });
  return row?.count || 0;
});

const count = change => prisma.usageDaily.upsert({
  where: { phone_date: sentKey() },
  update: { count: { increment: change } },
  create: { ...sentKey(), count: Math.max(change, 0) },
}).catch(err => console.warn('[WhatsApp] Could not count message:', err.message));

/** Send any message. Returns its id. At the month's limit only the admin still gets answers. */
async function send(to, message) {
  const isAdmin = to === String(process.env.ADMIN_PHONE || '').replace(/\D/g, '');
  if (!isAdmin && await sentThisMonth() >= settings.messagesPerMonth) {
    throw Object.assign(new Error('The messages of this month are used up'), { code: 'MONTH_LIMIT' });
  }
  const counted = count(1); // while it is on its way
  try {
    const data = await graph(`${process.env.WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...recipient(to), ...message }),
    });
    return data?.messages?.[0]?.id || null;
  } catch (err) {
    await counted;
    await count(-1);
    throw err;
  } finally {
    await counted;
  }
}

export function sendText(to, text) {
  return send(to, { type: 'text', text: { body: clip(text, LIMITS.text), preview_url: false } });
}

/** Up to three buttons: [{ id, title }]. Longer text goes out without them. */
export function sendButtons(to, text, buttons) {
  if (!buttons?.length || [...text].length > LIMITS.body) return sendText(to, text);
  return send(to, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text },
      action: {
        buttons: buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: clip(b.title, LIMITS.button) } })),
      },
    },
  });
}

/** A menu of up to ten rows: [{ id, title, description }]. */
export function sendList(to, text, buttonLabel, rows) {
  return send(to, {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: clip(text, LIMITS.text) },
      action: {
        button: clip(buttonLabel, LIMITS.listButton),
        sections: [{
          rows: rows.slice(0, 10).map(r => ({
            id: r.id,
            title: clip(r.title, LIMITS.rowTitle),
            ...(r.description && { description: clip(r.description, LIMITS.rowDescription) }),
          })),
        }],
      },
    },
  });
}

/** A button that opens a web page. Keeps a long private link out of the text. */
export function sendLink(to, text, label, url) {
  return send(to, {
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      body: { text: clip(text, LIMITS.body) },
      action: { name: 'cta_url', parameters: { display_text: clip(label, LIMITS.button), url } },
    },
  });
}

export async function sendDocument(to, { buffer, filename, mimeType, caption }) {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  form.append('file', new Blob([buffer], { type: mimeType }), filename);
  const { id } = await graph(`${process.env.WHATSAPP_PHONE_ID}/media`, { method: 'POST', body: form });
  return send(to, { type: 'document', document: { id, filename, ...(caption && { caption: clip(caption, LIMITS.body) }) } });
}

/** Blue ticks plus "typing…" while a reply is prepared. Costs no message. */
export async function showTyping(messageId) {
  if (!messageId) return;
  await graph(`${process.env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', status: 'read', message_id: messageId, typing_indicator: { type: 'text' },
    }),
  }).catch(err => console.warn('[WhatsApp] Typing indicator failed:', err.message));
}

/**
 * Download a photo, voice note or document someone sent, and work on it. Big
 * files wait for each other, so they never fill up the memory together.
 */
export async function withMedia(mediaId, work) {
  const { url, mime_type: mimeType, file_size: size } = await graph(mediaId);
  if (size > MAX_FILE_MB * MB) throw Object.assign(new Error('File too large'), { code: 'TOO_LARGE' });
  return takeTurns(size || MB, async () => {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Media download failed with ${res.status}`);
    return work({
      buffer: Buffer.from(await res.arrayBuffer()),
      mimeType: (mimeType || res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim(),
    });
  });
}
