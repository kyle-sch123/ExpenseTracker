// What was not paid, although there is an amount in it: "want to buy a tv for 5000", "saw shoes for 800", "plumber quoted 850",
// "cancelled netflix 199", "didn't buy the shoes 800". Nothing is saved, and they choose what to do with it. What must be paid
// later becomes a reminder.

import { matchCategory } from '../config/categories.js';
import { extractDate } from '../utils/dates.js';
import { formatMoney, round2 } from '../utils/money.js';
import { cut, listOf } from '../utils/text.js';
import { typed } from './amounts.js';
import { PAID_IT } from './answers.js';
import { findNamed } from './entries.js';
import { clean } from './messages.js';
import { isFixed } from './monthly.js';
import { whatIOwe } from './people.js';
import { extractAmount, extractFrequency, parseQuickAdd } from './quickAdd.js';
import { askToDelete } from './undo.js';

const MAX_LENGTH = 200; // a plan is one short sentence
const WHO = "(?:(?:i|we)(?:\\s*['’](?:m|re|ve|d|ll)|\\s+(?:am|are|have|will))?\\s+)?";
const ALSO = '(?:(?:still|also|really|just|maybe|probably|actually|now|perhaps|desperately|urgently)\\s+)*';
const WILL = '(?:will|shall|(?:going|planning|about|supposed|want|plan|intend|hoping|hope|meant)\\s+to|gonna|gotta|wanna)';
const SUM = '(\\S*\\d\\S*(?:\\s\\d{3}(?!\\d))*)';

const AROUND = "(?:of|for|from|by|at|the|an?|my|our|some|to|on|in|another|about|around|is|was|die|'n|vir|van|aan)";
const EDGES = [new RegExp(`^[\\s,;:.-]*(?:${AROUND}\\s+)+`, 'i'), new RegExp(`(?:\\s+${AROUND})+[\\s,;:.-]*$`, 'i'), /^[\s,;:.-]+|[\s,;:.-]+$/g];
const nameIn = words => EDGES.reduce((name, edge) => name.replace(edge, ''), ` ${clean(words)} `).trim();
const capital = name => name.replace(/^./u, c => c.toUpperCase());

/** What it is and what it costs: "shoes for 800". Null without a name, or with more than one amount. */
export function priced(text) {
  const amount = extractAmount(text);
  const name = amount && nameIn(amount.rest);
  return amount?.amount > 0 && /\p{L}{2}/u.test(name) && !/(?<!\p{L})\d/u.test(name) ? { name, amount } : null;
}

// ── What they still have to pay ──────────────────────────────────────────────

const TO_PAY = `(?:pay|settle)\\s+(?!(?:me|us|attention)\\b)(?:for\\s+)?(\\S.*)$`;
const WILL_PAY = new RegExp(`^(?:(?:i|we)\\s*['’]ll|${WHO}${ALSO}${WILL})\\s+${ALSO}${TO_PAY}`, 'i');
const PAYING = new RegExp(`^${WHO}${ALSO}${TO_PAY.replace('(?:pay|settle)', '(?:paying|settling)')}`, 'i');
const NOTHING = /^(?:it|that|this|them|back|off|all|everything|half|mine|by|with|card|cash|eft)?$/i;

/** "Will pay rent 5200 on friday", "paying the plumber 850 on friday", in the words that bills.js knows. Null when it is something else. */
export function toBePaid(text, today) {
  const [will, now] = [WILL_PAY, PAYING].map(pattern => text.match(pattern)?.[1]);
  const said = will || now;
  if (!said) return null;
  const { date, rest } = extractDate(said, today, { future: true });
  // "Paying rent 8500" is being paid now, and "I'll pay 400" is about something else.
  if (NOTHING.test(nameIn(extractAmount(rest)?.rest ?? rest)) || !(date > today || (will && /\d/.test(rest)))) return null;
  return `must pay ${said}`;
}

// ── What they would like to have ─────────────────────────────────────────────

// "Will get paid 5000", "want to get 500 from Sam": that is money for them.
const TO_BUY = "(?:buy|get(?!\\s+(?:paid|back|money|cash|(?:my|our|the|a|some)\\s+(?:salary|pay|money|refund|bonus|raise|loan)|(?:r\\s?)?\\d))|order|purchase|replace|book|fix|repair|install)";
const WANTS = [
  // "Want to buy a tv for 5000", "might get new shoes 800", "will buy groceries 500 tomorrow"
  new RegExp(`^(?:(?:i|we)\\s*['’]ll|${WHO}${ALSO}(?:${WILL}|(?:would|'d)\\s+(?:like|love)\\s+to|(?:need|have|like|trying|saving(?:\\s+up)?)\\s+to|must|should|might|may|could))\\s+${ALSO}${TO_BUY}\\s+(.+)$`, 'i'),
  // "Maybe buy shoes 800", "to buy: shoes 800"
  new RegExp(`^(?:maybe|perhaps|to)\\s+${TO_BUY}\\s*:?\\s+(.+)$`, 'i'),
  // "Thinking of buying a car for 150000", "looking at a laptop for 12000"
  new RegExp(`^${WHO}${ALSO}(?:(?:thinking|dreaming)\\s+(?:of|about)|planning(?:\\s+on)?|considering|looking\\s+(?:at|for|into))\\s+(?:(?:buying|getting|ordering)\\s+)?(.+)$`, 'i'),
  // "Need new tyres 3000", "I want a new phone 5000"
  new RegExp(`^${WHO}${ALSO}(?:need|want)\\s+(?!(?:to|for|more|less|help|you)\\b)(.+)$`, 'i'),
];
// "Saw shoes for 800". But "saw lion king 250" and "saw the dentist for 800" were paid, and so was "found parking for 20".
const SAW = new RegExp(`^${WHO}${ALSO}(saw|seen|spotted|found)\\s+(\\D+?)\\s+(?:(?:on\\s+(?:sale|special)|going)\\s+)?(?:for|at)\\s+(?:only\\s+)?(?=(?:r\\s?)?\\d)(.+)$`, 'i');
const SAW_AND_PAID = new Set(['entertainment', 'health', 'pharmacy', 'personal', 'travel', 'pets', 'education']);
// "The tyres will cost 3000". But "the budget will be 5000", "my share will be 200" and "my salary will be 25000" are something else.
const WILL_COST = new RegExp(`^(?:the\\s+|my\\s+|our\\s+|an?\\s+)?(?!(?:it|that|this|there|he|she|they)\\b)(\\D{2,40}?)\\s+(?:will|would|(?:is|are)\\s+going\\s+to)\\s+(?:be|cost)(?:\\s+(?:me|us|about|around))*\\s+${SUM}$`, 'i');
const NO_THING = /\b(?:budget|goal|limit|balance|total|share|part|half|tip|savings?|interest|change|deposit|refund|payout|salary|pay|wages?|income|bonus|pension|commission|grant|age|number)$/i;

const QUOTE = '(?:quote|quotation|estimate|kwotasie)';
const QUOTED = [
  // "I was quoted 850 by the plumber"
  { pattern: new RegExp(`^${WHO}(?:(?:was|were|been|got|just)\\s+)*quoted\\s+(?:(?:about|around)\\s+)*((?:r\\s?)?\\d.*)$`, 'i'), read: m => m[1] },
  // "The plumber quoted me 850 for the geyser", "they quoted 850 for the geyser"
  {
    pattern: new RegExp(`^(?:the\\s+|a\\s+|my\\s+)?(\\D{2,40}?)\\s+(?:(?:has|have|just|also)\\s+)*(?:quoted|estimated)\\s+(?:(?:me|us|about|around)\\s+)*${SUM}(?:\\s+(?:for|to)\\s+(.+))?$`, 'i'),
    read: ([, who, sum, what]) => (what && /^(?:they|he|she|it|shop|guy|man|lady|company|people)$/i.test(who) ? `${what} ${sum}` : `${who} ${sum}${what ? ` (${nameIn(what)})` : ''}`),
  },
  // "Got a quote of 850 from the plumber", "quote from plumber 850", "quote geyser 850"
  { pattern: new RegExp(`^${WHO}(?:(?:got|received|have|had|just|another|a|an|the|my|new|first|second)\\s+)*${QUOTE}\\s*:?\\s+(?:(?:of|for|from|was|is|by)\\s+)*(.+)$`, 'i'), read: m => m[1] },
  // "Plumber's quote 850", "plumber quote is 850"
  { pattern: new RegExp(`^(?:the\\s+|my\\s+)?(\\D{2,40}?)(?:['’]s)?\\s+${QUOTE}\\s*:?\\s+(?:(?:was|is|of|for|came\\s+to)\\s+)*(\\S*\\d.*)$`, 'i'), read: m => `${m[1]} ${m[2]}` },
];
// What they asked themselves for their work: "quoted Thandi 850 for braids", "sent a quote of 8500 to Karoo Coffee"
const OWN_QUOTE = [
  new RegExp(`^(?:(?:i|we)(?:['’]ve|\\s+have)?\\s+)?(?:just\\s+)?quoted\\s+(?!(?:me|us)\\b)(?<who>\\D{2,40}?)\\s+${SUM.replace('(', '(?<sum>')}(?:\\s+(?:for|to)\\s.+)?$`, 'i'),
  new RegExp(`^(?:(?:i|we)(?:['’]ve|\\s+have)?\\s+)?(?:just\\s+)?(?:sent|gave|made|submitted|emailed)\\s+(?:(?:an?|the|my)\\s+)?${QUOTE}\\s+(?:(?:of|for)\\s+)?${SUM.replace('(', '(?<sum>')}\\s+to\\s+(?<who>\\D{2,40}?)(?:\\s+for\\s.+)?$`, 'i'),
];

/** One thing with its price, or a list: "need milk 30, bread 20". */
function wished(said, ctx) {
  const { date, rest } = extractDate(said, ctx.today, { future: true });
  const thing = priced(rest);
  if (thing) return { ...thing, kind: 'wish', due: date > ctx.today ? said : null }; // "will buy groceries 500 tomorrow"
  const list = parseQuickAdd(said, ctx) || [];
  if (list.length < 2 || !list.every(e => e.merchant && !e.unsure && e.type === 'expense' && !e.recurring && !e.currency)) return null;
  return { kind: 'wish', list: said, name: listOf(list.map(e => e.merchant)), amount: { amount: round2(list.reduce((n, e) => n + e.amount, 0)) } };
}

function readWish(text, ctx) {
  const want = WANTS.map(pattern => text.match(pattern)?.[1]).find(Boolean);
  if (want) return wished(want, ctx);
  const [, saw, seen, price] = text.match(SAW) || [];
  if (seen && !(/^saw/i.test(saw) ? SAW_AND_PAID.has(matchCategory(seen, ctx.custom)) : /\bparking\b/i.test(seen))) return wished(`${seen} ${price}`, ctx);
  const [, thing, cost] = text.match(WILL_COST) || [];
  if (thing && !NO_THING.test(thing)) return { ...priced(`${thing} ${cost}`), kind: 'wish' };
  const own = OWN_QUOTE.map(pattern => text.match(pattern)?.groups).find(Boolean);
  if (own) return { ...priced(`${own.who} ${own.sum}`), kind: 'offer' };
  const quote = QUOTED.map(({ pattern, read }) => { const m = text.match(pattern); return m && read(m); }).find(Boolean);
  return quote ? { ...priced(quote), kind: 'quote' } : null;
}

// ── What they do not have any more ───────────────────────────────────────────

const ORDER = '(?:order|booking|reservation|tickets?|flights?|purchase)';
const KIND = new RegExp(`\\s*\\b(?:subscription|membership|contract|debit\\s+order|policy|plan|account|${ORDER})\\b\\s*`, 'gi');
const GONE = [
  new RegExp(`^${WHO}(?:(?:just|finally|also|already)\\s+)*cancell?ed\\s+(?!(?:it|that|this|them|everything|all)\\b)(\\S.*)$`, 'i'),
  /^(\S.*?)[\s,]+(?:(?:is|was|has|been|got|now)\s+)*cancell?ed$/i,
];
const NOT_GONE = /\b(?:fees?|penalty|paid|refund(?:ed)?|because|and|but|so)\b/i;
const COSTS_MORE = /\b(?:fines?|fees?|late|penalty|courier|delivery|postage|shipping)\b/i;
const SENT_BACK = new RegExp(`^${WHO}${ALSO}(?:(?<done>returned)|returning|(?<took>took|sent|brought)|(?:taking|sending|bringing))\\s+(?:the|my|our|some|an?)\\s+(?!(?:loan|money|cash|change|deposit|favou?r|call|car|keys?|rest|balance)\\b|(?:r\\s?)?\\d)(\\S.*)$`, 'i');

/** "Cancelled my order of 450 at takealot", "I have cancelled my DStv subscription of R449". */
function readCancelled(text, today) {
  const said = GONE.map(pattern => text.match(pattern)?.[1]).find(Boolean);
  if (!said || NOT_GONE.test(said) || extractFrequency(said)?.frequency) return null;
  const { rest } = extractDate(said, today);
  const read = /\d/.test(rest) ? priced(rest) : { name: nameIn(rest), amount: null };
  const [words, shop] = read ? ` ${read.name}`.split(/\s+(?:at|from|with)\s+(?=\D{2,40}$)/i) : [];
  const name = nameIn(shop || (words || '').replace(KIND, ' ')) || nameIn(words || ''); // "cancelled my flight 2400"
  return name ? { kind: 'gone', name, amount: read.amount, isOrder: new RegExp(`\\b${ORDER}\\b`, 'i').test(read.name) } : null;
}

/** "Returning the shoes 800", "returned the shoes 800", "taking the shoes back" */
function readReturn(text, today) {
  const { groups, 3: said } = text.match(SENT_BACK) || [];
  if (!said || COSTS_MORE.test(said) || (!/^\S*\s*return/i.test(text.replace(new RegExp(`^${WHO}${ALSO}`, 'i'), '')) && !/\bback\b/i.test(said))) return null;
  const { rest } = extractDate(said.replace(/\s+back\b/i, '').replace(/\s+to\s+\D+$/i, ''), today);
  const read = /\d/.test(rest) ? priced(rest) : { name: nameIn(rest), amount: null };
  return read?.name ? { kind: 'back', ...read, isDone: Boolean(groups.done || groups.took), isReturn: /return/i.test(text) } : null;
}

const NOT_DONE = new RegExp("^(?:(?:i|we)(?:\\s*['’](?:m|re|ve)|\\s+(?:am|are|have))?\\s+)?(?:(?:did|have|will|wo|are|am)\\s*n[o'’]?t|never|(?:end(?:ed|ing)\\s+up\\s+)?not|decided\\s+(?:not\\s+to|against))\\s+(?:(?:actually|end\\s+up|going\\s+to|gonna)\\s+)*"
  + '(?:buy|buying|bought|get|getting|got|order|ordering|ordered|book|booking|booked)\\s+(?!(?:it|that|this|them|paid|any|much|enough)\\b)(\\S.*)$', 'i');

/** "Didn't buy the shoes 800", "not buying the shoes" */
function readNotDone(text, today) {
  const said = text.match(NOT_DONE)?.[1];
  if (!said) return null;
  const { rest } = extractDate(said.replace(/\s+(?:after\s+all|in\s+the\s+end|any\s?more|now|actually)$/i, ''), today);
  const read = /\d/.test(rest) ? priced(rest) : { name: nameIn(rest), amount: null };
  return read?.name ? { kind: 'none', ...read } : null;
}

/** A plan, a quote, or something that is cancelled or goes back: { kind, name, amount }. Null for anything else. */
export function readPlan(typedText, ctx) {
  const text = typedText.trim().replace(/[.!]+$/, '');
  if (text.length > MAX_LENGTH) return null;
  const read = readCancelled(text, ctx.today) || readNotDone(text, ctx.today) || readReturn(text, ctx.today) || (/\d/.test(text) ? readWish(text, ctx) : null);
  return read?.name ? read : null;
}

// ── The answer ───────────────────────────────────────────────────────────────

const EVERY_DAY = new Set(['groceries', 'dining', 'gas', 'transport', 'airtime', 'utilities', 'pharmacy']);
const NEVER_MIND = { id: 'never-mind', title: 'No thanks', isNo: true };

const ANSWERS = {
  async gone(ctx, { name, amount, isOrder }) {
    const { entry, by } = await findNamed(ctx, { name, amount: amount?.amount }, { days: 90 }) || {};
    if (entry && by !== 'category' && (amount || isOrder)) return `returned ${name}`; // that asks whether they have their money back
    const [shown, said, sum] = [cut(capital(name), 40), cut(name.toLowerCase(), 40), amount && typed(ctx, amount)];
    if (isOrder) return ctx.refuse(`👍 OK, I saved nothing for it.${sum ? `\n_Did you get money back? Send *refund ${sum} ${said}*._` : ''}`);
    return ctx.refuse(`👍 I don't have *${shown}* on your list of bills, so there is nothing to stop.${sum ? `\n_Is the ${formatMoney(amount.amount, amount.currency || ctx.user.currency)} something you paid? Send it like *${said} fee ${sum}*._` : ''}`);
  },

  async back(ctx, { name, amount, isDone, isReturn }) {
    const { entry, by } = await findNamed(ctx, { name, amount: amount?.amount }, { days: 90 }) || {};
    if (entry && by !== 'category') return `returned ${name}`;
    if (!amount || !isReturn) return false; // "took the kids back to school 300"
    const refund = `refund ${typed(ctx, amount)} ${name.toLowerCase()}`;
    return isDone ? refund : ctx.refuse(`👍 I saved nothing yet. Once you have your money back, send *${cut(refund, 60)}*.`);
  },

  async none(ctx, { name, amount }) {
    const { entry, by } = await findNamed(ctx, { name, amount: amount?.amount }, { days: 14 }) || {};
    return entry && by !== 'category' ? askToDelete(ctx, entry, 'Remove') : ctx.refuse('👍 OK, then I saved nothing.');
  },

  offer: (ctx, { name, amount }) => ctx.refuse(`📋 A quote is no money yet, so I saved nothing.\n_When they say yes, send *invoiced ${cut(capital(name), 40)} ${typed(ctx, amount)}*, and I tell you when it is late._`),

  async wish(ctx, { kind, name, amount, due, list }) {
    if (due) return `must pay ${due}`;
    const [thing, sum] = [name.toLowerCase(), typed(ctx, amount)];
    const price = formatMoney(amount.amount, amount.currency || ctx.user.currency, { decimals: amount.amount % 1 ? 2 : 0 });
    const remind = { id: cut(`cmd:must pay ${thing} ${sum}`, 256), title: '🔔 Remind me', also: 'remind(?: me)?(?: (?:to pay|about) (?:it|that))?|(?:i )?(?:still )?(?:must|have to|need to) (?:pay|buy)(?: (?:it|that))?' };
    const goal = { id: cut(`cmd:goal ${thing.replace(/\s*\(.*\)$|\s+(?:at|from)\s+.+$/, '')} ${sum}`, 256), title: '🎯 Save up for it', also: '(?:yes )?(?:start )?(?:a )?(?:savings? )?goal|sav(?:e|ing)(?: up)?(?: for (?:it|that|this))?' };
    const isSmall = amount.amount < 1000 && EVERY_DAY.has(matchCategory(name, ctx.custom));
    return ctx.refuse(`${kind === 'quote' ? '📋 A quote isn\'t paid yet' : '🛍️ That isn\'t bought yet'}, so I ${ctx.isPart ? 'left it out' : 'saved nothing'}.\n*${cut(capital(name), 60)}*: ${price}`, [
      ...(list ? [] : [kind === 'quote' || isSmall ? remind : goal]),
      { id: cut(`log:${list || `${thing} ${sum}`}`, 256), title: '✅ I paid it', also: `${PAID_IT}|(?:i )?(?:did |have |already )?(?:bought|buy|got) (?:it|them|that)(?: already)?`, isYes: true },
      NEVER_MIND,
    ]);
  },
};
ANSWERS.quote = ANSWERS.wish;

/**
 * @param {string} text - one sentence that is no command, correction or question
 * @returns {Promise<boolean|string>} a string is what to read in its place
 */
export async function tryPlan(ctx, text) {
  if (text.length > MAX_LENGTH) return false;
  const said = text.trim().replace(/[.!]+$/, '');
  const due = toBePaid(said, ctx.today);
  if (due) return due;
  // "I will pay Sam", when I know how much.
  const [, who] = (!/\d/.test(said) && said.match(WILL_PAY)) || [];
  if (who && await whatIOwe(ctx, who.replace(/\s+back$/i, ''))) return `must pay ${who}`;
  // "The rent will be 8500": that is what it is.
  const [, bill, much] = said.match(WILL_COST) || [];
  if (bill && isFixed(bill.toLowerCase())) return `${bill} is ${much}`;
  const plan = readPlan(said, ctx);
  const answer = plan ? await ANSWERS[plan.kind](ctx, plan) : false;
  return answer === false || (typeof answer === 'string' && /^(?:must pay|returned|refund) /.test(answer)) ? answer : true;
}
