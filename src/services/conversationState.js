// Where someone is in a multi-step chat. Kept in the database, so a restart in
// the middle of a question does not lose the thread.

import prisma from '../db.js';

const TIMEOUT_MS = 30 * 60_000;

const read = row => (row && Date.now() - row.updatedAt <= TIMEOUT_MS ? { step: row.step, data: row.data } : null);
const ignore = code => err => { if (err.code !== code) throw err; };

export async function getSession(phone) {
  return read(await prisma.session.findUnique({ where: { phone } }));
}

/** The same, and the next message finds nothing. */
export async function takeSession(phone) {
  return read(await prisma.session.delete({ where: { phone } }).catch(ignore('P2025')));
}

export function setSession(phone, step, data = {}) {
  return prisma.session.upsert({ where: { phone }, update: { step, data }, create: { phone, step, data } });
}

/** The same, unless a question was asked in the meantime. */
export async function keepSession(phone, step, data) {
  await prisma.session.create({ data: { phone, step, data } }).catch(ignore('P2002'));
}

export function clearSession(phone) {
  return prisma.session.deleteMany({ where: { phone } });
}
