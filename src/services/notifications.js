// Outbox for messages the bot sends on its own: reminders, alerts, summaries.
//
// WhatsApp lets a business write freely only within 24 hours of someone's last
// message. Anything outside that window waits here and is added to the bot's
// next reply, so nothing is lost and no paid template is needed.

import prisma from '../db.js';
import { settings } from '../config/settings.js';
import { hourIn, todayIn } from '../utils/dates.js';
import { renew } from './reminders.js';
import { sendButtons, sendText, sentThisMonth } from './whatsapp.js';

const WINDOW_MS = 24 * 3_600_000 - 10 * 60_000; // ten minutes of slack
const QUIET = { from: 21, to: 7 }; // no unprompted messages at night
const RESERVED_SHARE = 0.9; // the last free messages of a month are kept for replies

export function windowIsOpen(user, now = new Date()) {
  return Boolean(user.lastInboundAt) && now - user.lastInboundAt < WINDOW_MS;
}

/**
 * Queue a notice. The key makes it go out once, however often it is queued.
 * @param {Promise[]} [marks] - what to store in the same step, so that there is either all of it or nothing
 */
export async function queueNotice(user, { kind, dedupeKey, body, buttons, expiresAt }, marks = []) {
  const notice = prisma.notice.createMany({
    data: [{ userId: user.id, kind, dedupeKey, body, ...(buttons && { buttons }), expiresAt }],
    skipDuplicates: true,
  });
  const { count } = marks.length ? (await prisma.$transaction([notice, ...marks]))[0] : await notice;
  return count === 1;
}

export const waitingNotices = (user, { now = new Date(), limit = 6, kind } = {}) => prisma.notice.findMany({
  where: { userId: user.id, sentAt: null, ...(kind && { kind }), OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
  orderBy: { createdAt: 'asc' },
  take: limit,
});

/** Take what was waiting for someone, marking it as sent so nobody else sends it. */
export async function claimNotices(user, waiting, { now = new Date() } = {}) {
  if (!waiting.length) return [];
  const mine = await prisma.notice.updateManyAndReturn({
    where: { id: { in: waiting.map(n => n.id) }, sentAt: null }, data: { sentAt: now }, select: { id: true },
  });
  const claimed = [];
  const today = todayIn(user.timezone, now);
  for (const notice of waiting.filter(n => mine.some(m => m.id === n.id))) {
    // A bill that was paid while its reminder waited needs no reminder.
    const current = await renew(user, notice, today);
    if (current) claimed.push(current);
  }
  return claimed;
}

export function releaseNotices(notices) {
  return prisma.notice.updateMany({ where: { id: { in: notices.map(n => n.id) } }, data: { sentAt: null } });
}

/**
 * Send what is waiting, combined into as few messages as possible.
 * @param {{ urgent?: string }} options - a kind that also goes out at night
 */
export async function deliverNotices(user, { now = new Date(), urgent } = {}) {
  if (user.status !== 'active' || !windowIsOpen(user, now)) return 0;
  const hour = hourIn(user.timezone, now);
  if (!urgent && (hour >= QUIET.from || hour < QUIET.to)) return 0;
  if (await sentThisMonth() >= settings.messagesPerMonth * RESERVED_SHARE) return 0;

  const notices = await claimNotices(user, await waitingNotices(user, { now, kind: urgent }), { now });
  const plain = notices.filter(n => !n.buttons);
  const groups = [...(plain.length ? [plain] : []), ...notices.filter(n => n.buttons).map(n => [n])];
  for (const group of groups) {
    try {
      const body = group.map(n => n.body).join('\n\n');
      if (group[0].buttons) await sendButtons(user.phone, body, group[0].buttons);
      else await sendText(user.phone, body);
    } catch (err) {
      console.error(`[Notices] Delivery failed: ${err.message}`);
      await releaseNotices(group);
    }
  }
  return notices.length;
}
