// Chat about sharing the cost of something: "dinner 600 split with Sam",
// "went halves with Sam on dinner 600", "dinner 600, Sam owes me 200 of it".

import prisma from '../db.js';
import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { formatMoney, round2 } from '../utils/money.js';
import { cut, listOf } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import { isKnown } from '../services/debts.js';
import { inOwnMoney, typed } from './amounts.js';
import { readPeople } from './corrections.js';
import { justNow, saveEntries, shareNote, splitAs, splitNote } from './entries.js';
import { tryFollowUp } from './followUps.js';
import { clean, entryLine, money } from './messages.js';
import { EVERYONE, PERSON, SUM, canBeName, canPayForMe, inSentence, people } from './names.js';
import { askSum } from './people.js';
import { parseQuickAdd, readMoney } from './quickAdd.js';

const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

/** The one expense in "split 300 pizza with Sam". */
function sharedExpense(ctx, what) {
  const parsed = parseQuickAdd(what.replace(/\b(?:the\s+)?bill\b/i, ' '), ctx);
  if (!parsed || parsed.length !== 1) return null;
  const [entry] = parsed;
  entry.merchant ||= 'Shared expense';
  return entry;
}

/** Who they share with, when that is all it says. Null when these are no names. */
function namesIn(ctx, text) {
  if (EVERYONE.test(clean(text))) return { people: [clean(text)], about: '' };
  const said = readPeople(text, ctx.today);
  return said.people.length && said.people.every(name => !/\d/.test(name) && (EVERYONE.test(name) || canBeName(name))) ? said : null;
}

/** @param {string} names - "Sam and Alex", "2 housemates", or with `between` also "3 people", who are then everyone */
async function splitNew(ctx, expense, names, { between = false, ways } = {}) {
  // A head count: the names come after.
  const count = names.match(/^(\d{1,2})(\s+(?:other\s+|of\s+)?\p{L}+)?$/u);
  if (count) return between || count[2] ? splitWays(ctx, expense, Number(count[1]) + (between ? 0 : 1)) : false;
  const said = namesIn(ctx, names);
  const first = said && sharedExpense(ctx, `${expense} ${said.about}`);
  if (!first) return false;
  if (said.what && first.merchant === 'Shared expense') first.merchant = capital(said.what);
  first.category ||= matchCategory(first.merchant, ctx.custom);
  return saveEntries(ctx, [first], { share: entry => splitAs(ctx, entry, { ...said, ways: ways || said.ways }) });
}

/** "Split 300 3 ways": save it, then ask who the others are. */
async function splitWays(ctx, what, ways) {
  const first = ways >= 2 && ways <= 50 ? sharedExpense(ctx, what) : null;
  if (!first) return false;
  const saved = await saveAndFind(ctx, first);
  await setSession(ctx.user.phone, 'split', { id: saved.id, ways });
  return ctx.reply(`🤝 Split ${ways} ways, so ${money(ctx, round2(saved.homeTotal / ways))} each. Who with? Send the names, like *Sam and Alex*.`);
}
/** "Split dinner 640": who with is asked. */
async function splitWithWhom(ctx, what) {
  const first = sharedExpense(ctx, what);
  if (first?.type !== 'expense' || first.recurring || (first.merchant === 'Shared expense' && !/\bbill\b/i.test(what))) return false;
  const saved = await saveAndFind(ctx, first);
  await setSession(ctx.user.phone, 'split', { id: saved.id });
  return ctx.reply('🤝 Who do you split it with? Send the names, like *Sam* or *Sam and Alex*.');
}
async function saveAndFind(ctx, entry) {
  await saveEntries(ctx, [entry]);
  return prisma.receipt.findFirst({ where: { userId: ctx.user.id }, orderBy: { createdAt: 'desc' } });
}

/** "Split with Sam 200", straight after dinner for 640: is that what Sam pays of it, or something new? */
async function partOrNew(ctx, words) {
  if (/^\d/.test(words)) return false; // "2 friends": who are they?
  const said = readPeople(words, ctx.today);
  const { shares, people: [name] } = said;
  if (!shares?.every(s => canBeName(s.person))) return false;
  const entry = await justNow(ctx);
  // "Split with Sam 200 and Lebo 100" can only be about something that is there already.
  if (shares.length > 1) {
    if (entry) return ctx.reply(`${entryLine(entry, ctx.user, ctx.today, ctx.custom)}\n\n${await splitAs(ctx, entry, said)}`);
    await ctx.refuse(`🤔 What do you share? Send it with the names, like *dinner 640 split with ${listOf(shares.map(s => `${inSentence(s.person)} ${typed(ctx, s)}`))}*.`);
    return true;
  }
  if (!entry || shares[0].amount > Math.abs(entry.total)) return false;
  const { amount } = await inOwnMoney(ctx, { currency: entry.currency, ...(shares[0].currency && { currency: shares[0].currency }), amount: shares[0].amount });
  await ctx.refuse(`🤝 Is that ${inSentence(name)}'s part of *${entry.merchant}* (${formatMoney(entry.total, entry.currency)}), or something new that you share?`, [
    { id: shareButton(entry, amount, inSentence(name)), title: `🤝 ${inSentence(name)} pays that`.length > 20 ? '🤝 Their part of it' : `🤝 ${inSentence(name)} pays that`, also: `(?:it is |it's )?(?:part|a part|their part)(?: of (?:it|that))?|${entry.merchant.toLowerCase().replace(/[^\p{L}\d\s]/gu, '.')}|yes`, isYes: true },
    { id: cut(`say:split ${typed(ctx, shares[0])} with ${name}`, 256), title: '➕ Something new', also: "(?:something |it is |it's )?new|another(?: one)?" },
  ]);
  return true;
}

/** "Split with Sam dinner 600": where the names end is where something begins that can be bought. */
async function splitWith(ctx, words) {
  const [, names, thing] = words.match(/^(.+?)\s+(?:on|for)\s+(?:the\s+)?(.*\d.*)$/i) || [];
  if (names) return splitNew(ctx, thing, names);
  const parts = words.split(' ');
  const isThing = at => {
    const what = clean(readMoney(parts.slice(at).join(' '))?.rest || '');
    return what && Boolean(matchCategory(what, ctx.custom) || findMerchant(what));
  };
  const sum = parts.findIndex(word => /\d/.test(word));
  const at = parts.findIndex((_, i) => i > 0 && i <= sum && isThing(i));
  if (at < 0 && await partOrNew(ctx, words)) return true;
  return splitNew(ctx, parts.slice(at > 0 ? at : sum).join(' '), parts.slice(0, at > 0 ? at : sum).join(' '));
}

/** "Dinner 600 between me, Sam and Lebo". "Between 9 and 10" and "between shifts" share nothing. */
async function splitBetween(ctx, expense, names) {
  const said = namesIn(ctx, names);
  if (!said) return false;
  const isMine = /(?:^|[\s,&])(?:me|i|us|myself)(?:$|[\s,&])/i.test(names) || said.people.some(name => EVERYONE.test(name));
  if (!isMine && !(await Promise.all(said.people.map(name => isKnown(ctx.user, name)))).every(Boolean)) return false;
  return splitNew(ctx, expense, names, { between: true });
}

// ── What each of them pays ───────────────────────────────────────────────────

const PART_OF = '(?:\\s+(?:of|for)\\s+(?:it|that|this|(?:the\\s+)?(?:bill|total)))?';
const FRACTION = new RegExp(`^(?:(?:the|a|an|one)\\s+)?(half|halves|third|quarter|fifth)${PART_OF}$|^(?:his|her|their)\\s+(?:half|share|part)${PART_OF}$`, 'i');
/** "Half" is 2, for two people who share it equally. Null when it says something else. */
const waysIn = words => {
  const said = words.match(FRACTION);
  return said && ({ third: 3, quarter: 4, fifth: 5 }[said[1]?.toLowerCase()] || 2);
};
// The start of a message that is no expense: "Sam owes me 200, Lebo owes me 300".
const NO_EXPENSE = /\b(?:owes?|owed|lent|loaned|borrowed|skuld)\b|^(?:paid|got|received|sent|gave)\s/i;

/** A part of an expense that somebody pays back: "half", or "200 for the drinks". Null when neither is said. */
async function readShare(ctx, person, words) {
  const ways = waysIn(clean(words));
  if (ways) return entry => splitNote(ctx, entry, [person], ways);
  const said = readMoney(` ${words} `);
  if (!said || !/^(?:(?:of|for)\s+(?:it|that|this|the\s+(?:bill|total)))?$/i.test(clean(said.rest))) return null;
  const { amount } = await inOwnMoney(ctx, said);
  return entry => shareNote(ctx, entry, [{ person, amount }]);
}

/** "Dinner 640, Sam owes me half", "dinner 600, Sam's part is 200". */
async function oweShare(ctx, expense, person, words) {
  if (NO_EXPENSE.test(expense) || !canBeName(person)) return false;
  const first = sharedExpense(ctx, expense);
  const share = first?.type === 'expense' && await readShare(ctx, person, words);
  return share ? saveEntries(ctx, [first], { share }) : false;
}

/** "Dinner 600, the others owe me 400": who they are is asked. */
async function othersOwe(ctx, expense, words) {
  const first = NO_EXPENSE.test(expense) ? null : sharedExpense(ctx, expense);
  const said = readMoney(` ${words} `);
  if (first?.type !== 'expense' || !said || clean(said.rest)) return false;
  const { amount } = await inOwnMoney(ctx, said);
  const saved = await saveAndFind(ctx, first);
  await setSession(ctx.user.phone, 'split', { id: saved.id, sum: amount });
  return ctx.reply(`🤝 Who pays back the *${money(ctx, amount)}*? Send the names, like *Sam* or *Sam and Alex*.`);
}

/** "Sam owes me half", "Sam's part is 200", straight after an expense. */
async function shareOfLast(ctx, person, words, { isAsked = false } = {}) {
  if (!canBeName(person)) return false;
  const share = await readShare(ctx, person, words);
  const entry = share && await justNow(ctx);
  if (!entry) return isAsked && waysIn(clean(words)) ? askSum(ctx, `Half of how much? What does ${inSentence(person)} owe you?`, `${person} owes me`) : false;
  return ctx.reply(`${entryLine(entry, ctx.user, ctx.today, ctx.custom)}\n\n${await share(entry)}`);
}

const shareButton = (entry, amount, person) => cut(`share:${entry.id}:${amount}:${person}`, 256);

/** "Sam paid half", straight after "dinner 640": then it cost them less, or Sam still has to give it back. */
async function paidPartOfLast(ctx, person, words) {
  const ways = canBeName(person) && waysIn(clean(words));
  const entry = ways && await justNow(ctx);
  if (!entry) return false;
  const part = round2(Math.abs(entry.total) / ways);
  const [own, name] = [round2(Math.abs(entry.total) - part), inSentence(person)];
  return ctx.refuse(`🤝 *${entry.merchant}* was *${formatMoney(entry.total, entry.currency)}*. Did ${name} pay ${formatMoney(part, entry.currency)} of that at the till, or do you still get it from ${name}?`, [
    { id: `as:${entry.id}:${typed(ctx, { amount: own, currency: entry.currency })}`, title: `💸 I paid ${own}`, also: '(?:at|in) the (?:till|shop)|(?:they|he|she) (?:did|paid).*' },
    { id: shareButton(entry, round2(Math.abs(entry.homeTotal) / ways), name), title: '🤝 I still get it', also: 'i paid(?: (?:it|for) ?(?:all|everything)?)?|(?:they|he|she) (?:still )?owes? (?:it|me).*' },
  ]);
}

/** "I paid for Sam too", "it was Sam's", straight after an expense: does that come back? */
async function forSomebody(ctx, person, { isFor = false, isOwner = false } = {}) {
  const isNew = canPayForMe(person, ctx.today) && !matchCategory(person, ctx.custom);
  const known = canBeName(person) && await isKnown(ctx.user, person);
  const entry = (known || (isNew && (isFor || isOwner))) && await justNow(ctx);
  if (!entry) return false;
  const [name, all] = [inSentence(person), round2(Math.abs(entry.homeTotal))];
  const pays = { id: shareButton(entry, all, name), title: '🤝 Yes, all of it', also: 'all|everything|(?:they|he|she) (?:pays?|owes?) (?:it|me).*', isYes: true };
  const half = { id: shareButton(entry, round2(all / 2), name), title: '✂️ Half of it', also: 'half|we (?:split|share).*' };
  // "It was Luigi's" can be where they ate.
  if (!known && isOwner) {
    return ctx.refuse(`🤔 Is *${name}'s* the shop, or was *${entry.merchant}* (${formatMoney(entry.total, entry.currency)}) for ${name}, who pays it back?`, [
      { id: `as:${entry.id}:shop: ${name}'s`, title: '🏪 It is the shop', also: '(?:the )?(?:shop|place|restaurant|name|store)' }, { ...pays, title: '🤝 They pay it back', isYes: false }, half,
    ]);
  }
  return ctx.refuse(`🤝 *${entry.merchant}*: ${formatMoney(entry.total, entry.currency)}. Does ${name} pay you back?`, [pays, half, { id: 'never-mind', title: '🎁 No, my treat', also: '(?:my |a )?(?:treat|gift|present)', isNo: true }]);
}

/** "Dinner 600, my share 200": how much did they pay themselves? */
function myShare(ctx, expense, words) {
  const first = NO_EXPENSE.test(expense) ? null : sharedExpense(ctx, expense);
  const own = readMoney(` ${words} `);
  if (first?.type !== 'expense' || !own || clean(own.rest) || !(own.amount < first.amount)) return false;
  const currency = first.currency || own.currency || ctx.user.currency;
  const [what, all] = [first.merchant.toLowerCase(), { amount: first.amount, currency }];
  const [mine, others] = [own.amount, round2(first.amount - own.amount)].map(amount => typed(ctx, { amount, currency }));
  return ctx.refuse(`🤝 How much did you pay: only your share, or all of the *${formatMoney(first.amount, currency)}*?`, [
    { id: `log:${what} ${mine}`, title: '💸 Only my share', also: 'my (?:share|part|half)|mine' },
    { id: `cmd:${what} ${typed(ctx, all)}, the others owe me ${others}`, title: '🤝 I paid all of it', also: 'all|all of it|everything|i paid(?: (?:it|for) ?(?:all|everything|everyone)?)?' },
  ]);
}

/** "Dinner 600 me and Sam": who was there. Whether they share the cost is one tap away. */
async function wereThere(ctx, expense, names) {
  const said = namesIn(ctx, names);
  const first = said && !NO_EXPENSE.test(expense) ? sharedExpense(ctx, `${expense} ${said.about}`) : null;
  if (first?.type !== 'expense' || first.merchant === 'Shared expense') return false;
  return saveEntries(ctx, [first], { note: `_Do you share the cost? Reply *split with ${listOf(said.people.map(inSentence))}*._` });
}

// ── The list ─────────────────────────────────────────────────────────────────

const HALVES = '(?:half(?:[\\s-]?(?:half|each|sies))?|halves|fifty[\\s-]fifty|50\\s?[/-]\\s?50|dutch|equally|evenly)';
const SPLIT = '(?:split(?:ting)?|shar(?:e|ed|ing)|halved)';
const EVEN = `(?:\\s+(?:it|this|that|equally|evenly|50\\s?[/-]\\s?50|${HALVES}))*`;
const NAMES = "(\\p{L}[\\p{L}\\s,&'-]*?)";
const ME = '(?:i|me)';
const isBetween = word => ({ between: /^(?:between|among)$/i.test(word) });

export const SHARING_COMMANDS = [
  [/^(?:(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)|(.*\d.*?)[\s,]+(?:(?:we|i)\s+)?(?:split|shared?)(?:\s+(?:it|this|that))?)\s+(\d{1,2})\s*ways?\s+(with|between|among)\s+(.+)$/i,
    (ctx, m) => (m[1] || m[2] ? splitNew(ctx, m[1] || m[2], m[5], { ...isBetween(m[4]), ways: Number(m[3]) }) : false)],
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(?:we\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(with|between|among)\s+(.+)$/i, (ctx, m) => (/^\d{1,2}\s*ways?$|^the\s+r?\s?[\d.,]+(?:\s+one)?$/i.test(m[1]) ? false : splitNew(ctx, m[1], m[3], isBetween(m[2])))],
  [/^(.*\d.*?)[\s,]+(?:split|shared?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  people(`(.*\\d.*?)[\\s,]+(?:(?:we|i)\\s+)?(?:${SPLIT}|(?:went\\s+)?${HALVES})${EVEN}\\s+(with|between|among)\\s+(.+)`, (ctx, m) => splitNew(ctx, m[1], m[3], isBetween(m[2]))),
  // "Sam and I split dinner 640", "me, Sam and Lebo shared the taxi 90".
  people(`${NAMES}[\\s,]+(?:and|&)\\s+${ME}\\s+(?:(?:have|just|both|all)\\s+)*(?:${SPLIT}|went\\s+${HALVES})${EVEN}\\s+(?:on\\s+)?(.*\\d.*)`, (ctx, m) => splitNew(ctx, m[2], m[1])),
  people(`${ME}(?:\\s*,\\s*|\\s+(?:and|&)\\s+)${NAMES}\\s+(?:(?:have|just|both|all)\\s+)*(?:${SPLIT}|went\\s+${HALVES})${EVEN}\\s+(?:on\\s+)?(.*\\d.*)`, (ctx, m) => splitNew(ctx, m[2], m[1])),
  people(`(?:(?:i|we)\\s+)?(?:(?:went|go|going|did)\\s+)?${HALVES}\\s+with\\s+${NAMES}\\s+(?:on|for)\\s+(.*\\d.*)`, (ctx, m) => splitNew(ctx, m[2], m[1])),
  people(`(?:(?:i|we)\\s+)?(?:went|go|going|did)\\s+${HALVES}\\s+(?:on\\s+)?(.*\\d.*?)\\s+with\\s+(.+)`, (ctx, m) => splitNew(ctx, m[1], m[2])),
  people(`(?:we\\s+)?${SPLIT}\\s+with\\s+(.*\\d.*)`, (ctx, m) => splitWith(ctx, m[1])),
  people(`(.*\\d.*?)[\\s,]+with\\s+${NAMES}[\\s,]+${HALVES}`, (ctx, m) => splitNew(ctx, m[1], m[2])),
  people('(.*\\d.*?)[\\s,]+(?:between|among)\\s+(.+)', (ctx, m) => splitBetween(ctx, m[1], m[2])),

  people('(?:please\\s+)?(?:undo|remove|cancel|delete|drop|stop|scrap)\\s+(?:(?:the|that|this)\\s+)?(?:split|sharing)', (ctx, m) => tryFollowUp(ctx, m[0])),

  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?(?:the\\s+)?(?:others?|rest|friends?|they)\\s+(?:all\\s+)?owes?\\s+(?:me|us)\\s+(.*\\d.*)`, (ctx, m) => othersOwe(ctx, m[1], m[2])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?${PERSON}\\s+(?:still\\s+|now\\s+)?(?:owes?|pays?|must\\s+pay|has\\s+to\\s+pay)\\s+(?:me|us)\\s+(?:back\\s+)?(.+)`, (ctx, m) => oweShare(ctx, m[1], m[2], m[3])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?${PERSON}(?:'s?|s)\\s+(?:share|part|half|portion|bit)\\s+(?:(?:is|was|=|:)\\s+)?(.*\\d.*)`, (ctx, m) => oweShare(ctx, m[1], m[2], m[3])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?my\\s+(?:share|part|half|portion|bit)\\s+(?:(?:is|was|=|:)\\s+)?${SUM}`, (ctx, m) => myShare(ctx, m[1], m[2])),
  people(`${PERSON}(?:'s?|s)\\s+(?:share|part|portion|half|bit)\\s+(?:is|was|=|:|should\\s+be|must\\s+be)\\s+(.+)`, (ctx, m) => shareOfLast(ctx, m[1], m[2])),
  people(`${PERSON}\\s+(?:still\\s+|also\\s+)?(?:owes?|pays?|must\\s+pay|has\\s+to\\s+pay)\\s+(?:me|us)\\s+(?:back\\s+)?((?:the\\s+|a\\s+|one\\s+|his\\s+|her\\s+|their\\s+)?(?:half|third|quarter|fifth|share|part)\\b.*)`, (ctx, m) => shareOfLast(ctx, m[1], m[2], { isAsked: true })),
  people(`${PERSON}\\s+(?:(?:has|have|already|just|also)\\s+)*paid\\s+(?:me\\s+)?((?:for\\s+)?(?:the\\s+|a\\s+|one\\s+|his\\s+|her\\s+|their\\s+)?(?:half|third|quarter|fifth|share|part)\\b.*)`, (ctx, m) => paidPartOfLast(ctx, m[1], m[2])),
  people(`(?:i|we)\\s+(?:also\\s+)?(?:paid|covered|got|bought)\\s+(?:(?:it|this|that)\\s+)?(for\\s+)?${PERSON}(?:\\s+(?:too|as\\s+well|also))?`, (ctx, m) => forSomebody(ctx, m[2], { isFor: Boolean(m[1]) })),
  people(`(?:it|that|this)(?:'s|\\s+(?:is|was))\\s+${PERSON}('s|s'?)`, (ctx, m) => !findMerchant(`${m[1]}s`, { isName: true }) && forSomebody(ctx, m[1], { isOwner: m[2] !== 's' })),
  people(`(.*\\d\\S*)\\s+(?:(?:for|with)\\s+)?(?:me|myself)\\s+(?:and|&|,)\\s+${NAMES}`, (ctx, m) => wereThere(ctx, m[1], m[2])),
  [/^(?:(?:i|we|please)\s+)*(?:split|shared?)\s+(?!.*\b(?:ways?|over|into|with|between|of\s+(?:it|that|this))\b)((?:the\s+)?\p{L}.*\d.*)$/iu, (ctx, m) => splitWithWhom(ctx, m[1])],
];
