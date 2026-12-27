// Who owes whom: from splitting a bill, lending money, or something an employer,
// client or medical aid pays back.

import prisma from '../db.js';
import { todayIn, toYmd } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { inTurn } from '../utils/turns.js';
import { oneLine } from '../utils/text.js';
import { EVERYONE, PARTNER, RELATIVE } from '../bot/names.js';
import { moveThroughMain } from './accounts.js';
import { checkRoom } from './room.js';

const tidyName = name => {
  const clean = oneLine(name, 40);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
};
/** How a name is looked up in the database: "My brother" as "brother". */
export const plainName = name => tidyName(name).toLowerCase().replace(/^(?:my|the|our)\s+/, '');
/** One person, whatever way they are typed: "André" and "andre", "Sam S." and "sam s". */
export function nameKey(name) {
  const plain = plainName(name);
  return plain.normalize('NFD').replace(/[^\p{L}\p{N}'-]+/gu, m => (/^\p{M}+$/u.test(m) ? '' : ' ')).trim() || plain;
}
export const firstName = name => nameKey(name).split(' ')[0];

/** Whether a housemate can be the one who is called this: "Sam" and "Sam S" are Sam Smith, but "Sam Jones" is somebody else. */
export function isCalled(member, said) {
  const [full, short] = [nameKey(member), nameKey(said)];
  return firstName(full) === firstName(short) && (full.startsWith(short) || short.startsWith(full));
}

/** The housemate who is called this. Undefined when it is nobody, or could be more than one. */
export function housemateCalled(housemates, said) {
  const fitting = housemates.filter(m => m.name && isCalled(m.name, said));
  return fitting.length > 1 ? fitting.find(m => nameKey(m.name) === nameKey(said)) : fitting[0];
}

/** The others in their household. */
export const housematesOf = async user => (user.householdId
  ? prisma.user.findMany({ where: { householdId: user.householdId, id: { not: user.id } }, select: { id: true, name: true, phone: true } }) : []);
/** One key for everything a person is called. */
const keyFor = housemates => person => housemateCalled(housemates, person)?.id || nameKey(person);

/**
 * Positive: they owe the user. Negative: the user owes them.
 * @param {boolean} [debt.moved] - the money itself left or reached an account, as with a loan
 * @param {Object} [debt.how] - through which account and when, see moveThroughMain()
 */
export const addDebt = inTurn(async (user, { person, amount, note, receiptId, moved = false, how }) => {
  const name = tidyName(person);
  const value = round2(Number(amount));
  if (!name) throw new UserError('Who is this with?');
  if (!Number.isFinite(value) || value === 0) throw new UserError('Please enter an amount.');
  await checkRoom(user, 'debt');
  const debt = await prisma.debt.create({
    data: { userId: user.id, person: name, amount: value, note: oneLine(note, 200) || null, receiptId: receiptId || null },
  });
  return { ...debt, transfer: moved ? await moveThroughMain(user, -value, `${value > 0 ? 'Lent to' : 'Borrowed from'} ${name}`, how) : null };
});

/** Who the note of such a transfer is about. Null for any other note. */
export const personIn = note => note?.match(/^(?:Lent to|Borrowed from|Paid back|Sent to|Got from) (.+)$/)?.[1] || note?.match(/^(.+) paid back$/)?.[1] || null;

const add = debts => round2(debts.reduce((n, d) => n + d.amount, 0));

/**
 * Tells whether a share is paid back by somebody in the household.
 * @param {{ id: string, name: string|null }[]} [members] - of the household the expense is shared with
 * @param {string} userId - who paid the expense
 */
export function paidAtHome(members, userId) {
  const housemates = (members || []).filter(m => m.id !== userId && m.name);
  return debt => !debt.isClaim && housemates.some(m => isCalled(m.name, debt.person));
}

/**
 * What others pay back, settled or not, is not the owner's spending. The entry
 * itself remembers how much that is, so that sums stay simple. What a housemate
 * pays back is kept apart, because for the household it is still spent.
 * @returns {Promise<Map<string, { paidBack: number, paidBackHome: number }>>} by entry
 */
export async function countShares(receiptIds) {
  const entries = await prisma.receipt.findMany({
    where: { id: { in: receiptIds } },
    select: {
      id: true, type: true, homeTotal: true, userId: true,
      debts: { select: { person: true, amount: true, isClaim: true } },
      household: { select: { members: { select: { id: true, name: true } } } },
    },
  });
  // Never more than the expense itself, also after its amount was corrected.
  const within = (value, most) => (most < 0 ? Math.min(0, Math.max(value, most)) : Math.max(0, Math.min(value, most)));
  const counted = new Map(entries.map(({ id, type, homeTotal, userId, debts, household }) => {
    const isHome = paidAtHome(household?.members, userId);
    const most = type === 'expense' ? homeTotal : 0;
    const paidBack = within(add(debts.filter(d => !isHome(d))), most);
    return [id, { paidBack, paidBackHome: within(add(debts.filter(isHome)), round2(most - paidBack)) }];
  }));
  const rows = [...counted.values()];
  await prisma.$executeRaw`
    UPDATE "Receipt" r SET "paidBack" = n."paidBack", "paidBackHome" = n."paidBackHome"
    FROM unnest(${[...counted.keys()]}::text[], ${rows.map(r => r.paidBack)}::float8[], ${rows.map(r => r.paidBackHome)}::float8[])
      AS n("id", "paidBack", "paidBackHome")
    WHERE r."id" = n."id"`;
  return counted;
}

export const NO_RATE = 'There is no exchange rate for this expense yet, so I cannot work out what they owe. Please try again later.';

/** An expense as it is now, with who pays what of it back. */
async function sharedEntry(user, id) {
  const entry = await prisma.receipt.findFirst({ where: { id: String(id), userId: user.id }, include: { debts: true } });
  if (!entry) throw new UserError('That expense was not found.', { status: 404, code: 'NOT_FOUND' });
  if (!entry.homeTotal) throw new UserError(NO_RATE);
  return entry;
}

/**
 * Note what each of them pays back of an expense, less what they paid of it before.
 * @param {Object[]} replaced - open shares that this takes the place of
 * @returns {Promise<{ person: string, amount: number }[]>} who owes how much now
 */
async function saveShares(user, { debts: all, ...entry }, shares, replaced, keyOf) {
  const open = shares.map(({ person, amount }) => {
    const paid = all.filter(d => !d.isClaim && d.settledAt && keyOf(d.person) === keyOf(person));
    return { userId: user.id, receiptId: entry.id, person: paid[0]?.person || person, amount: round2(amount - add(paid)), note: entry.merchant };
  }).filter(d => d.amount * entry.homeTotal > 0);
  if (!open.length) throw new UserError('Their share of this was paid back already.');
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, id: { in: replaced.map(d => d.id) }, settledAt: null } }),
    prisma.debt.createMany({ data: open }),
  ]);
  await countShares([entry.id]);
  return open.map(({ person, amount }) => ({ person, amount }));
}
const isOpenShare = d => !d.isClaim && !d.settledAt;

/** Money that came in is not theirs to pay back: it is the other way round. */
function checkIsSpent({ type, merchant }, [person], user) {
  if (type === 'income') throw new UserError(`*${merchant}* is money that came in, so nobody owes you a part of it. If ${person} gets some of it, send *i owe ${person} ${user.currency === 'ZAR' ? 'R' : `${user.currency} `}100*.`);
}

/** Share an expense: each of the others owes an equal part of it. Returns who owes how much now. */
export const splitEntry = inTurn(async (user, id, people, ways = people.length + 1) => {
  const names = [...new Set(people.map(tidyName).filter(Boolean))];
  if (!names.length) throw new UserError('Who are you splitting with? For example: split with Sam');
  if (ways < names.length + 1 || ways > 50) throw new UserError('That number of people does not add up.');
  const [entry, housemates] = await Promise.all([sharedEntry(user, id), housematesOf(user), checkRoom(user, 'debt', names.length)]);
  checkIsSpent(entry, names, user);
  // Only what is left after a claim is there to share.
  const amount = round2((entry.homeTotal - add(entry.debts.filter(d => d.isClaim))) / ways);
  if (!(amount * entry.homeTotal > 0)) throw new UserError('Someone already pays back all of this, so there is nothing to split.');
  // Splitting again replaces the earlier split, except for what was paid of it.
  return saveShares(user, entry, names.map(person => ({ person, amount })), entry.debts.filter(isOpenShare), keyFor(housemates));
});

/**
 * The same, when they said what each of them pays: "Sam owes me 200 of it". Shares of others stay.
 * @param {{ person: string, amount: number }[]} shares - in the user's own currency
 * @param {{ instead?: boolean }} [options] - instead: they take the place of everything that is open, also of others
 */
export const shareEntry = inTurn(async (user, id, shares, { instead = false } = {}) => {
  const [entry, housemates] = await Promise.all([sharedEntry(user, id), housematesOf(user), checkRoom(user, 'debt', shares.length)]);
  checkIsSpent(entry, shares.map(s => tidyName(s.person)), user);
  const keyOf = keyFor(housemates);
  const isTheirs = d => !d.isClaim && shares.some(s => keyOf(s.person) === keyOf(d.person));
  const isReplaced = d => isOpenShare(d) && (instead || isTheirs(d));
  const most = round2(entry.homeTotal - add(entry.debts.filter(d => !isTheirs(d) && !isReplaced(d))));
  if (add(shares) > most) throw new UserError(`That is more than the ${formatMoney(Math.max(0, most), user.currency)} that is there to share.`);
  return saveShares(user, entry, shares.map(s => ({ ...s, person: tidyName(s.person) })), entry.debts.filter(isReplaced), keyOf);
});

/** Check who pays something back and how much of it, by default all of it. */
export function readClaim(user, { person, amount }, most) {
  const name = tidyName(person);
  if (!name) throw new UserError('Who pays it back? For example: claim from Acme');
  if (!(most > 0)) throw new UserError('Only something that cost you money can be claimed back.');
  const value = amount === undefined || amount === null || amount === '' ? most : round2(Number(amount));
  if (!(value > 0)) throw new UserError('Please enter how much is paid back.');
  if (value > most) throw new UserError(`That is more than the ${formatMoney(most, user.currency)} it cost you.`);
  return { person: name, amount: value };
}

/**
 * Someone else pays an expense back: an employer, a client, the medical aid.
 * Claiming again replaces an open claim, which comes back as `replaced`. `left` still counts as spent.
 */
export const claimEntry = inTurn(async (user, id, claim) => {
  const [{ debts: all, ...entry }] = await Promise.all([sharedEntry(user, id), checkRoom(user, 'debt')]);
  const isOpenClaim = d => d.isClaim && !d.settledAt;
  const { person, amount } = readClaim(user, claim, entry.type === 'expense' ? round2(entry.homeTotal - add(all.filter(d => !isOpenClaim(d)))) : 0);
  const earlier = all.find(isOpenClaim);
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, receiptId: entry.id, isClaim: true, settledAt: null } }),
    prisma.debt.create({ data: { userId: user.id, receiptId: entry.id, isClaim: true, person, amount, note: entry.merchant } }),
  ]);
  const { paidBack } = (await countShares([entry.id])).get(entry.id);
  return { person, amount, left: round2(entry.homeTotal - paidBack), replaced: earlier ? { person: earlier.person, amount: earlier.amount } : null };
});

/** Take back an open claim, or the open shares of a split. Returns how many there were. */
export const dropShares = inTurn(async (user, receiptId, { isClaim }) => {
  const where = { userId: user.id, receiptId: String(receiptId), isClaim, settledAt: null };
  const dropped = await prisma.debt.findMany({ where });
  await prisma.debt.deleteMany({ where });
  if (dropped.length) await countShares([String(receiptId)]);
  return dropped.map(({ person, amount }) => ({ person, amount }));
});

/** Who paid something back most recently, for "claim this" without a name. */
export async function lastClaimant(user) {
  return (await prisma.debt.findFirst({ where: { userId: user.id, isClaim: true }, orderBy: { createdAt: 'desc' } }))?.person || null;
}

/** What others pay back of an expense, settled or not. */
export const sharesOf = (user, receiptId) => prisma.debt.findMany({ where: { userId: user.id, receiptId: String(receiptId) }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

const FEW_CENTS = 0.1; // nobody is asked for them

/**
 * What everybody pays back once an expense turns out to have cost something else.
 * Equal shares follow the amount, and so does a claim for all that is left. A claim for a
 * part of it ("claim 50 from Acme") stays what it was, as far as the new amount allows.
 * @param {Object[]} debts - in the order they were made
 * @returns {{ debts: Object[], amount: number }[]} the debts of each person, paid or not, and what they come to now
 */
function newShares(debts, before, entry) {
  const sign = Math.sign(entry.homeTotal); // a refund is shared too
  const people = [...Map.groupBy(debts, d => `${nameKey(d.person)}|${d.isClaim}`).values()].map(share => ({
    debts: share, isClaim: share[0].isClaim, had: sign * add(share), paid: sign * add(share.filter(d => d.settledAt)),
  }));
  const isAll = sign * (before.homeTotal - add(debts)) < 0.05; // a third of it loses a cent
  const rest = isAll && people.findLast(p => p.isClaim);
  // "It was in dollars": then so was the part they pay back.
  const rate = entry.currency === before.currency ? 1 : (entry.homeTotal / entry.total) / (before.homeTotal / before.total);
  // What there is to split: all but what was claimed before that.
  let [was, now, room] = [sign * before.homeTotal, sign * entry.homeTotal, sign * entry.homeTotal];
  for (const p of people.filter(p => p !== rest)) {
    const ways = Math.round(was / p.had);
    if (p.isClaim) p.amount = Math.min(p.had * rate, room);
    else if (Math.abs(was / ways - p.had) < FEW_CENTS) p.amount = now / ways; // a third is a third, also of a hundred times as much
    else p.amount = p.had > p.paid ? p.had * now / was : p.paid; // who paid too much owes nothing until it is split again
    if (p.isClaim) [was, now] = [was - p.had, now - p.amount];
    room -= Math.max(p.amount, p.paid);
  }
  if (rest) rest.amount = Math.max(0, room);
  return people.map(p => ({ debts: p.debts, amount: sign * p.amount }));
}

/**
 * Keep shares and claims in line when the expense they are for is corrected.
 * @param {Object[]} [all] - from sharesOf(), when they were looked up already
 * @returns {Promise<null | { now: { person: string, amount: number }[], was: Object[] }>} what those whose share
 *   changed still have to pay back of it, and all debts as they were, for restoreShares()
 */
export async function rescaleDebts(user, entry, before, all = null) {
  if (['homeTotal', 'type', 'householdId'].every(key => entry[key] === before[key])) return null;
  all ||= await sharesOf(user, entry.id);
  if (!all.length) return null;
  const isOther = entry.homeTotal !== before.homeTotal && entry.homeTotal * before.homeTotal > 0;
  // What someone paid already stays, so the rest of their share takes up the difference.
  const changed = !isOther ? [] : newShares(all, before, entry).flatMap(({ debts, amount }) => {
    const open = debts.filter(d => !d.settledAt);
    const left = round2(amount - add(debts.filter(d => d.settledAt)));
    if (open.length) return open.map(was => ({ id: was.id, person: was.person, was: was.amount, amount: round2(left * was.amount / add(open)) })).filter(d => d.amount !== d.was);
    // They paid all of it, and it turns out to be more.
    const [{ person, isClaim, note }] = debts;
    return left * entry.homeTotal > 0 && Math.abs(left) >= FEW_CENTS ? [{ person, isClaim, note, amount: left }] : [];
  });
  const isOpen = d => d.amount * entry.homeTotal > 0;
  await prisma.$transaction(changed.map(({ id, person, isClaim, note, amount }) => {
    if (!id) return prisma.debt.create({ data: { userId: user.id, receiptId: entry.id, person, isClaim, note, amount } });
    return isOpen({ amount }) ? prisma.debt.update({ where: { id }, data: { amount } }) : prisma.debt.delete({ where: { id } });
  }));
  Object.assign(entry, (await countShares([entry.id])).get(entry.id));
  if (!isOther) return null;
  const now = [...Map.groupBy(changed.filter(isOpen), d => nameKey(d.person)).values()].map(share => ({ person: share[0].person, amount: add(share) }));
  return { now, was: all };
}

/**
 * The same for a slip that was divided, once its parts have other amounts: what everybody pays back is of all of it.
 * A claim of 300 is still 300 when some of it moves from one part to another.
 * @param {Object[]} before - its parts with their debts, as slipParts() gave them before the change
 * @returns {Promise<boolean>} whether it changed any. To undo that: restoreShares() for each part
 */
export const rescaleSlip = inTurn(async (user, before) => {
  const debts = before.flatMap(p => p.debts);
  const sharers = p => new Set(p.debts.map(d => `${nameKey(d.person)}|${d.isClaim}`));
  const isOfAll = before.every(p => p.debts.length === sharers(p).size && sharers(p).symmetricDifference(sharers(before[0])).size === 0);
  if (!debts.length || !isOfAll || debts.some(d => d.settledAt)) return false; // then each part goes by its own amount
  const now = await prisma.receipt.findMany({ where: { userId: user.id, id: { in: before.map(p => p.id) } }, include: { debts: true } });
  const parts = before.map(({ id }) => now.find(p => p.id === id)); // the main one first
  if (parts.some(p => !p || p.homeTotal * before[0].homeTotal <= 0 || p.debts.length !== before[0].debts.length)) return false;
  const sum = (list, key) => round2(list.reduce((n, p) => n + p[key], 0));
  const whole = list => ({ currency: list[0].currency, total: sum(list, 'total'), homeTotal: sum(list, 'homeTotal') });
  const all = whole(parts);
  const updates = newShares(debts, whole(before), all).flatMap(({ debts: [{ person, isClaim }], amount }) => {
    const isTheirs = d => nameKey(d.person) === nameKey(person) && d.isClaim === isClaim;
    const [first, ...others] = parts.map(part => ({ id: part.debts.find(isTheirs).id, amount: round2(amount * part.homeTotal / all.homeTotal) }));
    return [{ ...first, amount: round2(amount - add(others)) }, ...others];
  });
  await prisma.$transaction(updates.map(({ id, amount }) => prisma.debt.update({ where: { id }, data: { amount } })));
  await countShares(parts.map(p => p.id));
  return true;
});

/**
 * Undo what rescaleDebts() did, to the cent: a claim that no longer fitted has its own amount back.
 * @param {Object[]} debts - all there were for this expense. What was paid since stays paid.
 * @returns {Promise<{ paidBack: number, paidBackHome: number }>}
 */
export const restoreShares = inTurn(async (user, receiptId, debts) => {
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, receiptId, settledAt: null, id: { notIn: debts.map(d => d.id) } } }),
    ...debts.map(debt => prisma.debt.upsert({
      where: { id: debt.id }, update: { amount: debt.amount }, create: { ...debt, userId: user.id, receiptId },
    })),
  ]);
  return (await countShares([receiptId])).get(receiptId);
});

/** Everyone they ever shared something with, the latest first. To suggest names. */
export async function knownPeople(user) {
  const rows = await prisma.debt.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, select: { person: true }, take: 500 });
  const names = new Map();
  for (const { person } of rows) if (!names.has(nameKey(person))) names.set(nameKey(person), person);
  return [...names.values()].slice(0, 30);
}

/** The day something with this person was ticked off last. Null when nothing ever was. */
export async function lastSettled(user, person) {
  const rows = await prisma.debt.findMany({ where: { userId: user.id, settledAt: { not: null } }, orderBy: { settledAt: 'desc' }, select: { person: true, settledAt: true }, take: 500 });
  return rows.find(row => isCalled(row.person, person))?.settledAt || null;
}

/** Open balances by person, and the key for a name. See fitting(). */
async function balances(user) {
  const [rows, housemates] = await Promise.all([
    prisma.debt.findMany({
      where: { userId: user.id, settledAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], // of one split, who was named first
      include: { receipt: { select: { date: true, type: true, homeTotal: true } } },
    }),
    housematesOf(user),
  ]);
  const keyOf = keyFor(housemates);
  // Nobody pays back something that turned out to be a refund or money in.
  const isOwed = ({ amount, receipt }) => !receipt || (receipt.type === 'expense' && amount * receipt.homeTotal >= 0);
  const people = new Map();
  for (const row of rows.filter(isOwed)) {
    const key = keyOf(row.person);
    const person = people.get(key) || { person: row.person, housemate: housemates.find(m => m.id === key)?.id || null, amount: 0, claims: 0, entries: [] };
    person.amount = round2(person.amount + row.amount);
    if (row.isClaim) person.claims++;
    const { receipt, ...debt } = row;
    person.entries.push({ ...debt, day: receipt ? toYmd(receipt.date) : todayIn(user.timezone, row.createdAt) });
    people.set(key, person);
  }
  return { people, keyOf, housemates };
}

const hasWords = (name, words) => ` ${nameKey(name)} `.includes(` ${words} `);
/**
 * Everybody on the list who can be meant: "Jan" is Jan van der Merwe, "Grace" is Aunty Grace, "my wife" is the only
 * one they live with, and "Sam's" is Sam. Only the one who is called exactly that, if there is one.
 */
function fitting({ people, keyOf, housemates }, said) {
  const exact = people.get(keyOf(said));
  if (exact) return [exact];
  if (PARTNER.test(said) && housemates.length === 1) return [people.get(housemates[0].id)].filter(Boolean);
  if (housemateCalled(housemates, said)) return [];
  const [all, words] = [[...people.values()], nameKey(said)];
  const called = all.filter(p => isCalled(p.person, said));
  const fits = called.length ? called : all.filter(p => hasWords(p.person, words));
  const short = words.replace(/(?<=\p{L}{2})'?s$/u, '');
  return fits.length || short === words ? fits : fitting({ people, keyOf, housemates }, short);
}

/** Open balance per person, largest first. `housemate` is their id when they live here too. */
export const openDebts = async user => [...(await balances(user)).people.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));

/** What is open with somebody, or with each of those it can be. */
export const openWithAny = async (user, said) => fitting(await balances(user), said);

/** What is open with one person. Null when nothing is, or when two people can be meant. */
export async function openWith(user, person) {
  const [first, ...more] = await openWithAny(user, person);
  return (!more.length && first) || null;
}

/** "My wife" is the only one they live with, "everyone" is all of those, and "Sam's" is Sam. */
function meantBy(housemates, said) {
  const names = housemates.map(m => m.name?.trim()).filter(Boolean);
  if (PARTNER.test(said) && names.length === 1) return names;
  if (!EVERYONE.test(said)) return [said.replace(/'s$/i, '')];
  if (!names.length) throw new UserError(`I don't know who *${said.toLowerCase()}* is. Please send the names, like *split with Sam and Lebo*.`);
  return names;
}

/** Whether "everyone" is somebody: the others they share a home with. */
export const isNobodyKnown = async (user, names) => names.length > 0 && names.every(name => EVERYONE.test(name)) && !(await housematesOf(user)).some(m => m.name?.trim());

/** The name of whoever they mean, see meantBy(). */
export const whoIs = async (user, said) => (PARTNER.test(said) ? meantBy(await housematesOf(user), said) : [said.replace(/'s$/i, '')])[0];

/** Names the way they are on the list already: "Jan" as "Jan van der Merwe", when that is the only Jan. */
export async function asListed(user, names) {
  const open = await balances(user);
  const listed = names.flatMap(name => meantBy(open.housemates, name)).map(name => {
    const [known, ...more] = fitting(open, name);
    return known && !more.length && (nameKey(known.person).startsWith(nameKey(name)) || hasWords(known.person, nameKey(name))) ? known.person : name;
  });
  return [...new Set(listed)];
}

/** Whether they know this person: family, somebody they live with, or a name they shared something with before. */
export async function isKnown(user, name) {
  if (RELATIVE.test(name) || PARTNER.test(name)) return true;
  const [people, housemates] = await Promise.all([knownPeople(user), housematesOf(user)]);
  return Boolean(housemateCalled(housemates, name)) || people.some(known => isCalled(known, name));
}

/** What is open with someone who uses this app too, also when they have left the household since. */
export async function openWithUser(user, id) {
  const [people, other] = await Promise.all([openDebts(user), prisma.user.findUnique({ where: { id }, select: { name: true } })]);
  return people.find(p => p.housemate === id) || (other?.name && people.find(p => !p.housemate && isCalled(other.name, p.person))) || null;
}

/** What a part payment settles, the oldest first. One of them may be `cut` in two: `piece` of it is paid, the rest stays open. */
function payOldest(entries, sign, paid) {
  const ids = [];
  let left = paid;
  for (const entry of [...entries].reverse().filter(e => Math.sign(e.amount) === sign)) {
    if (left < Math.abs(entry.amount)) return { ids, cut: left > 0 ? entry : null, piece: round2(left * sign) };
    ids.push(entry.id);
    left = round2(left - Math.abs(entry.amount));
  }
  return { ids, cut: null, piece: 0 };
}

/**
 * Settle everything with someone, or a part of it. The money goes through the main
 * account, for people who keep track of one.
 * @param {Object} [how] - through another account or on another day, see moveThroughMain()
 * @returns {Promise<{ person: string, housemate: string|null, theyPaid: boolean, settled: number, left: number, over: number, undo: Object, transfer: Object|null }>}
 *   `over` is what was paid on top of what was open; `undo` is for reopenDebts()
 */
export const settleDebt = inTurn(async (user, person, amount, how) => {
  const balance = await openWith(user, person);
  if (!balance) throw new UserError(`There is nothing open with ${tidyName(person)}.`, { status: 404 });
  const open = Math.abs(balance.amount);
  const isAll = amount === undefined || amount === null;
  const paid = isAll ? open : Math.abs(round2(Number(amount)));
  if (!isAll && !(paid > 0)) throw new UserError('Please enter an amount.');

  const sign = Math.sign(balance.amount);
  const { ids, cut, piece } = paid < open ? payOldest(balance.entries, sign, paid) : { ids: balance.entries.map(e => e.id), cut: null };
  const settledAt = new Date();
  const [, added] = await prisma.$transaction([
    prisma.debt.updateMany({ where: { userId: user.id, settledAt: null, id: { in: ids } }, data: { settledAt } }),
    ...(cut ? [
      prisma.debt.create({
        data: { userId: user.id, person: cut.person, note: cut.note, receiptId: cut.receiptId, isClaim: cut.isClaim, createdAt: cut.createdAt, amount: piece, settledAt },
      }),
      prisma.debt.update({ where: { id: cut.id }, data: { amount: round2(cut.amount - piece) } }),
    ] : []),
  ]);
  return {
    person: balance.person, housemate: balance.housemate, theyPaid: sign > 0, settled: Math.min(paid, open), left: round2(Math.max(0, open - paid)), over: round2(Math.max(0, paid - open)),
    undo: { ids, ...(cut && { added: added.id, cut: cut.id }) },
    transfer: await moveThroughMain(user, paid * sign, sign > 0 ? `${balance.person} paid back` : `Paid back ${balance.person}`, how),
  };
});

/**
 * Take what is open with someone off the list while no money moves: they are never going to pay it, or did not have to.
 * A share of an expense is then their own spending again.
 * @param {number} [amount] - only this much of it, the oldest first
 * @returns {Promise<{ person: string, theyOwed: boolean, amount: number, left: number, ofExpenses: number, rows: Object[] }>}
 *   `ofExpenses` is how much of it was a share of an expense; `rows` are for restoreDebts()
 */
export const writeOffDebt = inTurn(async (user, person, amount) => {
  const balance = await openWith(user, person);
  if (!balance) throw new UserError(`There is nothing open with ${tidyName(person)}.`, { status: 404 });
  const [sign, open] = [Math.sign(balance.amount), Math.abs(balance.amount)];
  const { ids, cut, piece } = amount < open ? payOldest(balance.entries, sign, amount) : { ids: balance.entries.map(e => e.id), cut: null };
  const rows = await prisma.debt.findMany({ where: { userId: user.id, settledAt: null, id: { in: [...ids, cut?.id].filter(Boolean) } } });
  await prisma.$transaction([
    prisma.debt.deleteMany({ where: { userId: user.id, settledAt: null, id: { in: ids } } }),
    ...(cut ? [prisma.debt.update({ where: { id: cut.id }, data: { amount: round2(cut.amount - piece) } })] : []),
  ]);
  const shares = rows.filter(row => row.receiptId);
  if (shares.length) await countShares([...new Set(shares.map(row => row.receiptId))]);
  return {
    person: balance.person, theyOwed: sign > 0, amount: Math.min(amount ?? open, open), left: round2(Math.max(0, open - (amount ?? open))),
    ofExpenses: Math.abs(add(shares.map(row => (row.id === cut?.id ? { amount: piece } : row)))), rows,
  };
});

/** Undo writeOffDebt(). */
export const restoreDebts = inTurn(async (user, rows) => {
  await prisma.$transaction(rows.map(row => prisma.debt.upsert({ where: { id: row.id }, update: { amount: row.amount }, create: { ...row, userId: user.id } })));
  const expenses = [...new Set(rows.map(row => row.receiptId).filter(Boolean))];
  if (expenses.length) await countShares(expenses);
});

/** Undo a settlement: open again what was settled, and make whole what was cut in two. */
export const reopenDebts = inTurn(async (user, { ids, added, cut }) => {
  await prisma.debt.updateMany({ where: { userId: user.id, id: { in: [...ids, added].filter(Boolean) } }, data: { settledAt: null } });
  const halves = added ? await prisma.debt.findMany({ where: { userId: user.id, id: { in: [added, cut] }, settledAt: null } }) : [];
  if (halves.length < 2) return;
  await prisma.$transaction([
    prisma.debt.update({ where: { id: cut }, data: { amount: add(halves) } }),
    prisma.debt.delete({ where: { id: added } }),
  ]);
});

export const deleteDebt = inTurn(async (user, id) => {
  const debt = await prisma.debt.findFirst({ where: { id: String(id), userId: user.id } });
  if (!debt) throw new UserError('That entry was not found.', { status: 404, code: 'NOT_FOUND' });
  await prisma.debt.delete({ where: { id: debt.id } });
  if (debt.receiptId) await countShares([debt.receiptId]);
});
