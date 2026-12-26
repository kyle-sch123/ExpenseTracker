// Where someone is in a multi-step chat. Kept in the database, so a restart in
// the middle of a question does not lose the thread.

import prisma from '../db.js';

const TIMEOUT_MS = 30 * 60_000;

export async function getSession(phone) {
  const row = await prisma.session.findUnique({ where: { phone } });
  if (!row || Date.now() - row.updatedAt > TIMEOUT_MS) return null;
  return { step: row.step, data: row.data };
}

export function setSession(phone, step, data = {}) {
  return prisma.session.upsert({ where: { phone }, update: { step, data }, create: { phone, step, data } });
}

/** The same, unless a question was asked in the meantime. */
export function keepSession(phone, step, data) {
  return prisma.session.createMany({ data: [{ phone, step, data }], skipDuplicates: true });
}

export function clearSession(phone) {
  return prisma.session.deleteMany({ where: { phone } });
}
