// Chat about sharing the cost of something: "dinner 600 split with Sam",
// "went halves with Sam on dinner 600", "dinner 600, Sam owes me 200 of it".

import prisma from '../db.js';
import { matchCategory } from '../config/categories.js';
import { findMerchant, merchantKey } from '../config/merchants.js';
import { toYmd } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { capital, cut, listOf } from '../utils/text.js';
import { setSession } from '../services/conversationState.js';
import { asListed, isKnown, isNobodyKnown, nameKey, sharesOf } from '../services/debts.js';
import { inOwnMoney, typed } from './amounts.js';
import { readPeople } from './corrections.js';
import { claimFor, justNow, replyAbout, saveEntries, shareNote, splitAs, splitNote } from './entries.js';
import { tryFollowUp } from './followUps.js';
import { clean, money } from './messages.js';
import { EVERYONE, PERSON, PRONOUN, SUM, canBeName, canPayForMe, inSentence, people, whoItIs } from './names.js';
import { askSum } from './people.js';
import { parseQuickAdd, readMoney } from './quickAdd.js';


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

const JUST_NOW_MS = 10 * 60_000;
/** "Split dinner 640 with Sam", right after "dinner 640": it is about that dinner, and there is no second one. */
async function sentJustNow(ctx, { merchant, amount, currency, date, type }) {
  const entry = type === 'expense' && !ctx.replyTo ? await justNow(ctx) : null;
  const isSame = entry && entry.total === amount && entry.currency === (currency || ctx.user.currency) && toYmd(entry.date) === (date || ctx.today)
    && (merchant === 'Shared expense' || merchantKey(merchant) === merchantKey(entry.merchant));
  return isSame && !entry.paidBack && !entry.paidBackHome && Date.now() - entry.createdAt < JUST_NOW_MS ? entry : null;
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
  if (first.type === 'expense' && !first.recurring && first.merchant !== 'Shared expense' && await isNobodyKnown(ctx.user, said.people)) return splitWithWhom(ctx, `${expense} ${said.about}`);
  const share = entry => splitAs(ctx, entry, { ...said, ways: ways || said.ways });
  const last = await sentJustNow(ctx, first);
  return last ? replyAbout(ctx, last, await share(last)) : saveEntries(ctx, [first], { share });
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
  const last = await sentJustNow(ctx, entry);
  if (last) return last;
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
    if (entry) return replyAbout(ctx, entry, await splitAs(ctx, entry, said));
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
  if (new RegExp(`^${COUNT_OF_US}$`, 'i').test(names)) return splitNew(ctx, expense, names, { between: true });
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

const PERCENT = new RegExp(`^(\\d{1,2}(?:[.,]\\d+)?)\\s?(?:%|percent)${PART_OF}$`, 'i');
const percentIn = words => Number(words.match(PERCENT)?.[1].replace(',', '.')) || null;
/** A part of an expense that somebody pays back: "half", "40%", or "200 for the drinks". Null when none of these is said. */
async function readShare(ctx, person, words) {
  const ways = waysIn(clean(words));
  if (ways) return entry => splitNote(ctx, entry, [person], ways);
  const percent = percentIn(clean(words));
  if (percent) return entry => shareNote(ctx, entry, [{ person, amount: round2(Math.abs(entry.homeTotal) * percent / 100) }]);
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
  // "Medical aid pays 80%": that is no friend who had dinner with them.
  const part = waysIn(clean(words)) ? 1 / waysIn(clean(words)) : percentIn(clean(words)) / 100;
  if (entry && part && !canPayForMe(person, ctx.today)) {
    await claimFor(ctx, entry, { person: inSentence(person), amount: round2(Math.abs(entry.homeTotal) * part), currency: ctx.user.currency });
    return true;
  }
  if (!entry) return isAsked && waysIn(clean(words)) ? askSum(ctx, `Half of how much? What does ${inSentence(person)} owe you?`, `${person} owes me`) : false;
  return replyAbout(ctx, entry, await share(entry));
}

/** Who "he" is: the one person who shares this. Null when that can be anybody. */
const whoOf = (open, said) => {
  const names = [...new Set(open.map(d => d.person))];
  return PRONOUN.test(said) ? (names.length === 1 ? names[0] : null) : said.replace(/'s$/i, '');
};

/**
 * "Sam only owes 200", "Sam must pay 200", "he pays 200 of it", straight after an expense. "Sam owes me 200" can be about
 * anything, unless Sam shares that expense.
 * @param {{ how: string, isOfIt: boolean }} words - how: "only owes", "must pay me". isOfIt: "of it" follows
 */
async function paysOfLast(ctx, said, sum, { how, isOfIt }) {
  const { user, today } = ctx;
  const stated = readMoney(` ${sum} `);
  if (!stated || clean(stated.rest)) return false;
  const entry = await justNow(ctx);
  const open = entry ? (await sharesOf(user, entry.id)).filter(d => !d.settledAt) : [];
  const person = whoOf(open, said);
  const isOwed = /\bowes?\b/i.test(how);
  if (!person) return askWhose(ctx, `%s owes me ${sum}`);
  if (!canBeName(person)) return false;

  const [name] = await asListed(user, [person]);
  const theirs = open.find(d => nameKey(d.person) === nameKey(name));
  const isAboutIt = isOfIt || theirs || /\b(?:only|just)\b/i.test(how) || !(isOwed && /\b(?:me|us)\b/i.test(how));
  const { amount } = await inOwnMoney(ctx, stated);
  if (entry && isAboutIt && amount <= Math.abs(entry.homeTotal)) {
    // Not somebody they had dinner with, but the medical aid.
    const isClaim = theirs ? theirs.isClaim : !canPayForMe(person, today) || (isOfIt && /^(?:pays?|(?:will|is)\s+pay(?:ing)?)\b/i.test(how) && !(await isKnown(user, name)));
    if (isClaim) await claimFor(ctx, entry, { person: name, amount, currency: user.currency });
    else await replyAbout(ctx, entry, await shareNote(ctx, entry, [{ person: name, amount }]));
    return true;
  }
  if (isOwed) return false; // a debt by itself, see people.js
  const [who, much] = [inSentence(name), typed(ctx, stated)];
  await ctx.refuse(`🤝 Does ${who} still have to pay you *${formatMoney(amount, user.currency)}*, or did you get it already?`, [
    { id: cut(`cmd:${name} owes me ${much}`, 256), title: '⏳ Still to come', also: 'still.*|not yet|(?:he|she|they) (?:still )?owes? (?:it|me).*' }, { id: cut(`say:got ${much} from ${name}`, 256), title: '💰 I got it', also: '(?:i )?(?:have |already )*(?:got|received) it(?: already)?|already.*|(?:he|she|they) paid.*' },
  ]);
  return true;
}

/** "His part is 200", when nobody or several people share the last expense. */
async function askWhose(ctx, say) {
  await ctx.ask('🤔 Who do you mean? Just the name is fine, like *Sam*.', [], { typed: whoItIs(say) });
  return true;
}

/** "Sam pays half", "his part is 200", "they pay 40%". */
async function theirPart(ctx, said, words) {
  const entry = PRONOUN.test(said) ? await justNow(ctx) : null;
  const person = whoOf(entry ? (await sharesOf(ctx.user, entry.id)).filter(d => !d.settledAt) : [], said);
  return person ? shareOfLast(ctx, person, words, { isAsked: true }) : askWhose(ctx, entry ? `%s's part is ${words}` : `%s owes me ${words}`);
}

const shareButton = (entry, amount, person) => cut(`share:${entry.id}:${amount}:${person}`, 256);

/** "Sam paid half", straight after "dinner 640": then it cost them less, or Sam gave it to them, or still has to. */
async function paidPartOfLast(ctx, person, words) {
  const ways = canBeName(person) && waysIn(clean(words));
  const entry = ways && await justNow(ctx);
  if (!entry) return false;
  const part = round2(Math.abs(entry.total) / ways);
  const [own, name] = [round2(Math.abs(entry.total) - part), inSentence(person)];
  const theirs = shareButton(entry, round2(Math.abs(entry.homeTotal) / ways), name);
  return ctx.refuse(`🤝 *${entry.merchant}* was *${formatMoney(entry.total, entry.currency)}*. Did ${name} pay ${formatMoney(part, entry.currency)} of that there, or to you? Or do you still get it?`, [
    { id: `as:${entry.id}:${typed(ctx, { amount: own, currency: entry.currency })}`, title: `💸 I paid ${own}`, also: '(?:(?:they|he|she) (?:did|paid) (?:it )?)?(?:there|(?:at|in) the (?:till|shop))|(?:they|he|she) (?:did|paid)(?: (?:it|theirs|(?:their|his|her) (?:own|part|half|share)))?' },
    { id: theirs.replace(/^share:/, 'got:'), title: '💰 I got it back', also: '(?:it is )?(?:to )?me|(?:they|he|she) (?:gave|paid|sent|transferred) (?:it to )?me(?: back)?(?: (?:it|already))?|i (?:have |already )*got it(?: (?:back|already))?' },
    { id: theirs, title: '🤝 I still get it', also: 'not yet|still.*|i paid(?: (?:it|for) ?(?:all|everything)?)?|(?:they|he|she) (?:still )?owes? (?:it|me).*' },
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

// "4 of us", "the 6 people"
const COUNT_OF_US = '(?:the\\s+)?(\\d{1,2})\\s+(?:of\\s+us|people|persons|friends|mates)';
/** What each of them comes to. Null when it is no head count. */
const perHead = (entry, count) => (count >= 2 && count <= 50 ? round2(Math.abs(entry.total) / count) : null);

/** "There were 4 of us", about what they sent just now: did they pay for everybody, and do the others pay that back? */
async function headCount(ctx, count) {
  const entry = await justNow(ctx);
  const each = entry && perHead(entry, count);
  if (!each) return false;
  return ctx.ask(`🤝 *${entry.merchant}*, ${formatMoney(entry.total, entry.currency)}, for ${count} is *${formatMoney(each, entry.currency)} each*. What did you pay?`, [
    { id: `as:${entry.id}:split ${count} ways`, title: '🤝 All, they owe me', also: '(?:i paid )?(?:for )?(?:all|everything|everyone|everybody|all of it|it all).*|they owe me.*|split(?: it)?' },
    { id: `as:${entry.id}:${each}`, title: '💸 Only my part', also: '(?:i paid )?(?:only |just )?(?:my|mine)(?: own)?(?: (?:part|share|bit))?.*' },
    { id: 'never-mind', title: '👍 All, my treat', also: '(?:it (?:is|was) |it\'s )?my treat|i treated .*|nobody owes me.*' },
  ], { isLookUp: true });
}

/** "Pub 480 for 4 of us", "pub 480, we were 4" */
async function forSoMany(ctx, expense, count) {
  const first = NO_EXPENSE.test(expense) ? null : sharedExpense(ctx, expense);
  if (first?.type !== 'expense' || first.merchant === 'Shared expense') return false;
  const each = perHead({ total: first.amount }, count);
  return each ? saveEntries(ctx, [first], { note: `_For ${count} that is ${formatMoney(each, first.currency || ctx.user.currency)} each. Do they pay you back? Reply *split ${count} ways*._` }) : false;
}

// ── The list ─────────────────────────────────────────────────────────────────

const HALVES = '(?:half(?:[\\s-]?(?:half|each|sies))?|halves|fifty[\\s-]fifty|50\\s?[/-]\\s?50|dutch|equally|evenly)';
const SPLIT = '(?:split(?:ting)?|shar(?:e|ed|ing)|halved)';
// Each word in it can be read in one way only: "half half half…" kept the bot busy for seconds.
const EVEN = '(?:\\s+(?:it|this|that|half(?:-?(?:half|each|sies))?|each|halves|fifty[\\s-]fifty|50\\s?[/-]\\s?50|dutch|equally|evenly)){0,5}';
const NAMES = "(\\p{L}[\\p{L}\\s,&'-]*?)";
const ME = '(?:i|me)';
const isBetween = word => ({ between: /^(?:between|among)$/i.test(word) });
const NOT_ITS = '(?!(?:his|hers?|their|this|its)\\b)'; // "his part" is not the part of somebody called "Hi"
const PART = '(?:share|part|portion|half|bit)';
const IS = '(?:is|was|=|:|should\\s+be|must\\s+be)';
const JUST = '(?:(?:only|just|still|also|now|actually)\\s+)*';
const MUST_PAY = '(?:owes?|pays?|paying|(?:is|are)\\s+paying|(?:will|must|should|can|has\\s+to|have\\s+to|needs?\\s+to|(?:is|are)\\s+going\\s+to)\\s+(?:only\\s+|just\\s+)?(?:pay|owe|give))';
const A_PART = '(?:(?:the|an?|one|his|her|their)\\s+)?(?:half|third|quarter|fifth|share|part)(?:\\s.*)?|\\d{1,2}(?:[.,]\\d+)?\\s?(?:%|percent)(?:\\s.*)?';
const OF_IT = '(\\s+(?:of|for|towards)\\s+(?:it|that|this|(?:the\\s+)?(?:bill|total)))?';

/** What one of them pays of the last expense. These go first: "Sam owes me 200" is a debt otherwise, see people.js. */
export const SHARE_OF_LAST_COMMANDS = [
  people(`${PERSON}\\s+(${JUST}${MUST_PAY}(?:\\s+(?:me|us))?(?:\\s+back)?(?:\\s+(?:only|just))?)\\s+${SUM}${OF_IT}`, (ctx, m) => paysOfLast(ctx, m[1], m[3], { how: m[2], isOfIt: Boolean(m[4]) })),
  people(`${PERSON}\\s+${JUST}${MUST_PAY}(?:\\s+(?:me|us))?(?:\\s+back)?(?:\\s+(?:only|just))?\\s+(?:for\\s+)?(${A_PART})`, (ctx, m) => theirPart(ctx, m[1], m[2])),
  people(`(?:his|her|their)\\s+${PART}\\s+(?:${IS}\\s+)?(${SUM}${OF_IT}|${A_PART})`, (ctx, m) => theirPart(ctx, 'they', m[1])),
];

export const SHARING_COMMANDS = [
  [/^(?:(?:(?:we|i)\s+)?(?:split|shared?)\s+(.*\d.*?)|(.*\d.*?)[\s,]+(?:(?:we|i)\s+)?(?:split|shared?)(?:\s+(?:it|this|that))?)\s+(\d{1,2})\s*ways?\s+(with|between|among)\s+(.+)$/i,
    (ctx, m) => (m[1] || m[2] ? splitNew(ctx, m[1] || m[2], m[5], { ...isBetween(m[4]), ways: Number(m[3]) }) : false)],
  [/^(?:(?:we|i)\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  [/^(?:(?:we|i)\s+)?(?:split|shared?)\s+(.*\d.*?)\s+(with|between|among)\s+(.+)$/i, (ctx, m) => (/^\d{1,2}\s*ways?$|^the\s+r?\s?[\d.,]+(?:\s+one)?$/i.test(m[1]) ? false : splitNew(ctx, m[1], m[3], isBetween(m[2])))],
  [/^(.*\d.*?)[\s,]+(?:split|shared?)\s+(\d{1,2})\s*ways?$/i, (ctx, m) => splitWays(ctx, m[1], Number(m[2]))],
  people(`(.*\\d.*?)[\\s,]+(?:(?:we|i)\\s+)?(?:${SPLIT}|(?:went\\s+)?${HALVES})${EVEN}\\s+(with|between|among)\\s+(.+)`, (ctx, m) => splitNew(ctx, m[1], m[3], isBetween(m[2]))),
  // "Sam and I split dinner 640", "me, Sam and Lebo shared the taxi 90".
  people(`${NAMES}[\\s,]+(?:and|&)\\s+${ME}\\s+(?:(?:have|just|both|all)\\s+)*(?:${SPLIT}|went\\s+${HALVES})${EVEN}\\s+(?:on\\s+)?(.*\\d.*)`, (ctx, m) => splitNew(ctx, m[2], m[1])),
  people(`${ME}(?:\\s*,\\s*|\\s+(?:and|&)\\s+)${NAMES}\\s+(?:(?:have|just|both|all)\\s+)*(?:${SPLIT}|went\\s+${HALVES})${EVEN}\\s+(?:on\\s+)?(.*\\d.*)`, (ctx, m) => splitNew(ctx, m[2], m[1])),
  people(`(?:(?:i|we)\\s+)?(?:(?:went|go|going|did)\\s+)?${HALVES}\\s+with\\s+${NAMES}\\s+(?:on|for)\\s+(.*\\d.*)`, (ctx, m) => splitNew(ctx, m[2], m[1])),
  people(`(?:(?:i|we)\\s+)?(?:went|go|going|did)\\s+${HALVES}\\s+(?:on\\s+)?(.*\\d.*?)\\s+with\\s+(.+)`, (ctx, m) => splitNew(ctx, m[1], m[2])),
  people(`(?:(?:we|i)\\s+)?${SPLIT}\\s+with\\s+(.*\\d.*)`, (ctx, m) => splitWith(ctx, m[1])),
  people(`(.*\\d.*?)[\\s,]+with\\s+${NAMES}[\\s,]+${HALVES}`, (ctx, m) => splitNew(ctx, m[1], m[2])),
  people('(.*\\d.*?)[\\s,]+(?:between|among)\\s+(.+)', (ctx, m) => splitBetween(ctx, m[1], m[2])),

  people('(?:please\\s+)?(?:undo|remove|cancel|delete|drop|stop|scrap)\\s+(?:(?:the|that|this)\\s+)?(?:split|sharing)', (ctx, m) => tryFollowUp(ctx, m[0])),

  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?(?:the\\s+)?(?:others?|rest|friends?|they)\\s+(?:all\\s+)?owes?\\s+(?:me|us)\\s+(.*\\d.*)`, (ctx, m) => othersOwe(ctx, m[1], m[2])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?${PERSON}\\s+${JUST}${MUST_PAY}(?:\\s+(?:me|us))?(?:\\s+back)?(?:\\s+(?:only|just))?\\s+(?:for\\s+)?(.+)`, (ctx, m) => oweShare(ctx, m[1], m[2], m[3])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?(?:his|her|their)\\s+${PART}\\s+(?:${IS}\\s+)?(.*\\d.*)`, (ctx, m) => othersOwe(ctx, m[1], m[2])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?${NOT_ITS}${PERSON}(?:'s?|s)\\s+${PART}\\s+(?:${IS}\\s+)?(.*\\d.*)`, (ctx, m) => oweShare(ctx, m[1], m[2], m[3])),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+|but\\s+)?my\\s+(?:share|part|half|portion|bit)\\s+(?:(?:is|was|=|:)\\s+)?${SUM}`, (ctx, m) => myShare(ctx, m[1], m[2])),
  people(`${NOT_ITS}${PERSON}(?:'s?|s)\\s+${PART}\\s+${IS}\\s+(.+)`, (ctx, m) => shareOfLast(ctx, m[1], m[2])),
  people(`${PERSON}\\s+(?:(?:has|have|already|just|also)\\s+)*paid\\s+(?:me\\s+)?((?:for\\s+)?(?:the\\s+|a\\s+|one\\s+|his\\s+|her\\s+|their\\s+)?(?:half|third|quarter|fifth|share|part)\\b.*)`, (ctx, m) => paidPartOfLast(ctx, m[1], m[2])),
  people(`(?:i|we)\\s+(?:also\\s+)?(?:paid|covered|got|bought)\\s+(?:(?:it|this|that)\\s+)?(for\\s+)?${PERSON}(?:\\s+(?:too|as\\s+well|also))?`, (ctx, m) => forSomebody(ctx, m[2], { isFor: Boolean(m[1]) })),
  people(`(?:it|that|this)(?:'s|\\s+(?:is|was))\\s+${PERSON}('s|s'?)`, (ctx, m) => !findMerchant(`${m[1]}s`, { isName: true }) && forSomebody(ctx, m[1], { isOwner: m[2] !== 's' })),
  people(`(.*\\d\\S*)[\\s,]+(?:(?:it\\s+was\\s+)?(?:only|just)\\s+)?(?:(?:for|with)\\s+)?(?:me|myself)\\s+(?:and|&|,)\\s+${NAMES}`, (ctx, m) => wereThere(ctx, m[1], m[2])),
  people(`(?:(?:there|we)\\s+were\\s+(\\d{1,2})(?:\\s+(?:of\\s+us|people|persons|friends))?|(?:(?:it|there|we)\\s+was\\s+)?(?:for\\s+)?${COUNT_OF_US})(?:\\s+(?:there|in\\s+total|altogether))?`, (ctx, m) => headCount(ctx, Number(m[1] || m[2]))),
  people(`(?:it\\s+was\\s+|with\\s+)?(?:(?:me|i)\\s+(?:and|with|\\+)\\s+)?(\\d{1,2})\\s+(?:other\\s+)?(?:friends|mates|others|other\\s+people|colleagues)`, (ctx, m) => headCount(ctx, Number(m[1]) + 1)),
  people(`(.*\\d\\S*)[\\s,;.]+(?:and\\s+)?(?:(?:there|we)\\s+were\\s+(\\d{1,2})(?:\\s+(?:of\\s+us|people|persons|friends))?|for\\s+${COUNT_OF_US})(?:\\s+(?:there|in\\s+total|altogether))?`, (ctx, m) => forSoMany(ctx, m[1], Number(m[2] || m[3]))),
  people('(.*\\d\\S*)[\\s,;.]+(?:(?:for\\s+)?(?:me|myself)\\s+(?:and|\\+|&)|with)\\s+(\\d{1,2})\\s+(?:other\\s+)?(?:friends|mates|others|people|colleagues)', (ctx, m) => forSoMany(ctx, m[1], Number(m[2]) + 1)),
  [/^(?:(?:i|we|please)\s+)*(?:split|shared?)\s+(?!.*\b(?:ways?|over|into|with|between|of\s+(?:it|that|this))\b)((?:the\s+)?\p{L}.*\d.*)$/iu, (ctx, m) => splitWithWhom(ctx, m[1])],
];
