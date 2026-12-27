import { randomUUID } from 'node:crypto';
import prisma from '../db.js';
import { settings } from '../config/settings.js';
import { todayIn } from '../utils/dates.js';
import { cleanName } from '../utils/text.js';
import { inTurn } from '../utils/turns.js';
import { deleteFiles } from './storage.js';
import { leaveHousehold } from './household.js';
import { eraseRemoved } from './removed.js';
import { queueNotice } from './notifications.js';

const STRANGERS_PER_MONTH = 50;

/**
 * The address we know someone by: their number as digits only, or WhatsApp's
 * own id ("ZA.1349…") for people who hide their number.
 */
export function normalizeAddress(value) {
  const text = String(value || '').trim();
  return /^[A-Z]{2}\.[A-Za-z0-9.]+$/.test(text) ? text : text.replace(/\D/g, '');
}

/**
 * Find someone by an incoming message. Does not create anyone: the admin
 * decides who gets in. Learns WhatsApp's id, so a person is still recognised
 * after hiding their number.
 */
export async function findSender({ phone, waUserId }) {
  let user = waUserId ? await prisma.user.findUnique({ where: { waUserId } }) : null;
  if (!user && phone) {
    user = await prisma.user.findUnique({ where: { phone: normalizeAddress(phone) } });
    if (user && waUserId && !user.waUserId) {
      user = await prisma.user.update({ where: { id: user.id }, data: { waUserId } });
    }
  }
  if (!user && waUserId) user = await prisma.user.findUnique({ where: { phone: waUserId } });
  return user;
}

export function findByAddress(address) {
  const known = normalizeAddress(address);
  return prisma.user.findFirst({ where: { OR: [{ phone: known }, { waUserId: known }] } });
}

export function getUserByToken(token) {
  return token ? prisma.user.findUnique({ where: { dashboardToken: String(token) } }) : null;
}

/** Remember an access request. Returns null when the person is already known. */
export async function registerPending({ phone, waUserId, name }) {
  const address = normalizeAddress(phone || waUserId);
  const { count } = await prisma.user.createMany({
    data: [{ phone: address, waUserId: waUserId || null, name: cleanName(name) || null }], skipDuplicates: true,
  });
  return count ? prisma.user.findUnique({ where: { phone: address } }) : null;
}

/** Set someone's status, creating them if needed (for "invite"). */
export const setStatus = inTurn(async (address, status, name) => {
  const known = await findByAddress(address);
  const data = { status, ...(cleanName(name) && { name: cleanName(name) }) };
  if (known) return prisma.user.update({ where: { id: known.id }, data });
  return prisma.user.create({ data: { phone: normalizeAddress(address), ...data } });
});

/** Change what someone set for themselves: their name, income, time zone, messages. */
export const updateUser = inTurn((user, { name, ...data }) => prisma.user.update({
  where: { id: user.id }, data: { ...data, ...(name !== undefined && { name: cleanName(name) || null }) },
}));

/** Note that someone wrote to us, which opens WhatsApp's 24-hour window. */
export async function touchInbound(user, at) {
  if (user.lastInboundAt >= at) return; // delivered late
  await prisma.user.update({ where: { id: user.id }, data: { lastInboundAt: at }, select: { id: true } });
}

/** WhatsApp tells us when someone moves to another number. */
export async function changeAddress(sender, notice) {
  const next = normalizeAddress(notice?.wa_id || notice?.new_wa_id);
  const user = notice?.type === 'user_changed_number' && next ? await findSender(sender) : null;
  if (!user || await findByAddress(next)) return;
  await prisma.user.update({ where: { id: user.id }, data: { phone: next } });
  console.log(`[Users] ${user.id} moved to another number.`);
  if (isAdmin(user)) {
    await queueNotice(user, {
      kind: 'access', dedupeKey: `moved:${next}`,
      body: '🔑 You have a new number. Please set *ADMIN_PHONE* to it on the server as well. Until then your old number becomes the admin again after a restart.',
    });
  }
}

export function markWelcomed(user) {
  return prisma.user.update({ where: { id: user.id }, data: { welcomed: true } });
}

/** A new token makes every earlier dashboard link stop working. */
export const resetToken = user => updateUser(user, { dashboardToken: randomUUID() });

/** Erase someone and everything stored about them, slips included. */
export const deleteUser = inTurn(async (user) => {
  if (user.householdId) await leaveHousehold(user);
  await eraseRemoved({ userId: user.id }); // with the slips that are still there for it
  const [slips, bills] = await Promise.all([
    prisma.receipt.findMany({ where: { userId: user.id, imageUrl: { not: null } }, select: { imageUrl: true } }),
    prisma.recurring.findMany({ where: { userId: user.id }, select: { id: true } }),
  ]);
  await prisma.$transaction([
    prisma.receipt.deleteMany({ where: { userId: user.id } }),
    prisma.session.deleteMany({ where: { phone: user.phone } }),
    prisma.usageDaily.deleteMany({ where: { phone: { in: [user.phone, `msg:${user.phone}`, `wait:${user.phone}`] } } }),
    prisma.jobRun.deleteMany({ where: { OR: [{ id: { contains: user.id } }, ...bills.map(b => ({ id: { startsWith: `bill:${b.id}:` } }))] } }),
    prisma.user.delete({ where: { id: user.id } }), // the rest goes with it
  ]);
  await deleteFiles(slips.map(s => s.imageUrl));
  // The admin account itself always exists, so the bot stays manageable.
  if (user.role === 'admin') await ensureAdmin();
});

export function listUsers() {
  return prisma.user.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'asc' }] });
}

export const isAdmin = user => user?.role === 'admin';

/** Make the ADMIN_PHONE number the one active admin. Runs at start-up. */
export async function ensureAdmin() {
  const phone = normalizeAddress(process.env.ADMIN_PHONE);
  if (!phone) {
    console.warn('[Users] ADMIN_PHONE is not set, so nobody can approve new people.');
    return null;
  }
  await prisma.user.updateMany({ where: { role: 'admin', NOT: { phone } }, data: { role: 'user' } });
  return prisma.user.upsert({
    where: { phone },
    update: { role: 'admin', status: 'active' },
    create: { phone, role: 'admin', status: 'active', name: 'Admin' },
  });
}

/** Add one to a counter and return where it stands. */
async function countUp(key) {
  const { count } = await prisma.usageDaily.upsert({
    where: { phone_date: key }, update: { count: { increment: 1 } }, create: { ...key, count: 1 },
  });
  return count;
}

/**
 * Whether to answer someone without access. Everyone gets one answer, and a
 * month has room for a few dozen, or strangers could use up the free messages.
 */
export async function answersStranger(person) {
  const { count } = await prisma.usageDaily.createMany({
    data: [{ phone: `wait:${person.phone}`, date: 'once', count: 1 }], skipDuplicates: true,
  });
  return count === 1 && await countUp({ phone: 'strangers', date: todayIn('UTC').slice(0, 7) }) <= STRANGERS_PER_MONTH;
}

/**
 * Count one use of something limited per person per day.
 * @param {'slip'|'message'} kind
 */
export async function checkDailyLimit(user, kind) {
  const limit = kind === 'slip' ? settings.receiptsPerDay : settings.aiMessagesPerDay;
  const count = await countUp({ phone: kind === 'slip' ? user.phone : `msg:${user.phone}`, date: todayIn(user.timezone) });
  return { allowed: count <= limit, limit };
}
