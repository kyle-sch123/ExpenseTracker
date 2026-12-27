// Travel logbook with the fields SARS asks for: date, kilometres, from, to and
// reason per business trip, plus odometer readings for the year.

import prisma from '../db.js';
import { UserError } from '../utils/errors.js';
import { round2 } from '../utils/money.js';
import { fromYmd, isYmd, taxYearOf, taxYearRange, todayIn, toYmd } from '../utils/dates.js';
import { inTurn } from '../utils/turns.js';
import { oneLine } from '../utils/text.js';
import { isRateKnown, ratePerKm } from '../config/tax.js';
import { keep } from './removed.js';
import { checkRoom } from './room.js';

const text = (value, max = 120) => oneLine(value, max) || null;

const yearOf = trip => taxYearOf(toYmd(trip.date));
// Looked up when reading, so trips from before a new rate was known get it too.
const withRate = trip => ({ ...trip, ratePerKm: ratePerKm(yearOf(trip)) });

export const addTrip = inTurn(async (user, input) => {
  const date = input.date ? String(input.date).slice(0, 10) : todayIn(user.timezone);
  if (!isYmd(date)) throw new UserError('Please enter a valid date.');
  const reading = value => (value === undefined || value === null || value === '' ? null : Number(value));
  const from = reading(input.odometerFrom);
  const to = reading(input.odometerTo);
  const km = input.km ? Number(input.km) : (from !== null && to !== null ? to - from : NaN);
  if (!(km > 0) || km > 5000) throw new UserError('Please enter the distance in kilometres.');
  await checkRoom(user, 'trip');
  return withRate(await prisma.trip.create({
    data: {
      userId: user.id,
      date: fromYmd(date),
      km: Math.round(km * 10) / 10,
      origin: text(input.origin),
      destination: text(input.destination),
      reason: text(input.reason, 200),
      isBusiness: input.isBusiness !== false,
      odometerFrom: from,
      odometerTo: to,
    },
  }));
});

/** The latest trip to a place (or, without one, for a reason) in the same words. Null when there is none. */
export function lastTripTo(user, place) {
  const same = { equals: text(place), mode: 'insensitive' };
  return prisma.trip.findFirst({ where: { userId: user.id, OR: [{ destination: same }, { destination: null, reason: same }] }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] });
}

/** @returns {Promise<Object>} the trip, with `kept` to bring it back with (restore.js) */
export const deleteTrip = inTurn(async (user, id) => {
  const trip = await prisma.trip.findFirst({ where: { id: String(id), userId: user.id } });
  if (!trip) throw new UserError('That trip was not found.', { status: 404, code: 'NOT_FOUND' });
  const kept = keep(user.id, { trip: [trip] });
  await prisma.$transaction([kept.save, prisma.trip.delete({ where: { id: trip.id } })]);
  return { ...trip, kept: kept.id };
});

export const recordOdometer = inTurn(async (user, reading, date = todayIn(user.timezone)) => {
  const value = Number(reading);
  if (!(value > 0) || value > 5_000_000) throw new UserError('Please enter the odometer reading in kilometres.');
  if (!isYmd(date)) throw new UserError('Please enter a valid date.');
  const day = fromYmd(date);
  return prisma.odometer.upsert({
    where: { userId_date: { userId: user.id, date: day } },
    update: { reading: value },
    create: { userId: user.id, date: day, reading: value },
  });
});

/** Trips and totals for a period, with what the business part is worth. */
export async function logbook(user, { start, end }) {
  const range = { gte: start, lt: end };
  const [rows, readings] = await Promise.all([
    prisma.trip.findMany({ where: { userId: user.id, date: range }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
    prisma.odometer.findMany({ where: { userId: user.id, date: range }, orderBy: { date: 'asc' } }),
  ]);
  const trips = rows.map(withRate);
  const business = trips.filter(t => t.isBusiness);
  const sum = (list, value) => round2(list.reduce((total, t) => total + value(t), 0));
  const opening = readings[0] || null;
  const closing = readings.length > 1 ? readings[readings.length - 1] : null;
  return {
    trips,
    readings,
    businessKm: sum(business, t => t.km),
    privateKm: sum(trips.filter(t => !t.isBusiness), t => t.km),
    claimValue: sum(business, t => t.km * t.ratePerKm),
    isRateMissing: business.some(t => !isRateKnown(yearOf(t))),
    totalKm: opening && closing ? round2(closing.reading - opening.reading) : null,
    opening,
    closing,
  };
}

export function currentTaxYear(user) {
  return taxYearRange(taxYearOf(todayIn(user.timezone)));
}
