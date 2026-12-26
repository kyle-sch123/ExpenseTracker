// How much one person can store. Far more than anyone needs by hand, so that nobody
// fills up the free database for everyone.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';

const ROOM = {
  receipt: { most: 50_000, what: 'entries', tip: 'Please export and delete old ones first.' },
  recurring: { most: 500, what: 'bills', tip: 'Please delete some that you no longer need.' },
  goal: { most: 200, what: 'goals', tip: 'Please delete some that you no longer need.' },
  debt: { most: 5000, what: 'open amounts with other people', tip: 'Please settle or remove some first.', where: { settledAt: null } },
  transfer: { most: 20_000, what: 'transfers', tip: 'Please delete old ones first.' },
  trip: { most: 20_000, what: 'trips', tip: 'Please export and delete old ones first.' },
};

/**
 * Refuse more than fits.
 * @param {keyof typeof ROOM} kind
 * @param {number} [extra] - how many are about to be added
 */
export async function checkRoom(user, kind, extra = 1) {
  const { most, what, tip, where } = ROOM[kind];
  if (await prisma[kind].count({ where: { userId: user.id, ...where } }) + extra <= most) return;
  throw new UserError(`You can keep up to ${most.toLocaleString('en-US')} ${what}. ${tip}`, { status: 409 });
}
