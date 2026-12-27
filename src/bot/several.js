// Does the things that one message says, one after the other, and answers them together:
// "lent Sam 200, coffee 45". clauses.js reads them. Each part is then done exactly as if
// it was sent by itself, with a context that keeps the answer instead of sending it.

import { nanoid } from 'nanoid';
import { normalizeMerchant } from '../config/merchants.js';
import { UserError } from '../utils/errors.js';
import { formatMoney } from '../utils/money.js';
import { cut, listOf } from '../utils/text.js';
import { accountKind, listAccounts, ownAccounts } from '../services/accounts.js';
import { setSession, takeSession } from '../services/conversationState.js';
import { isCalled, isKnown, lastClaimant, openWithAny } from '../services/debts.js';
import { findGoal } from '../services/goals.js';
import { answerQuestion, parseQuestion } from '../services/questions.js';
import { findRecurring } from '../services/recurring.js';
import { owedAtHome } from '../services/repayments.js';
import { inOwnMoney, typed } from './amounts.js';
import { whenDue } from './bills.js';
import { readClauses } from './clauses.js';
import { runCommand } from './commands.js';
import { fitting } from './context.js';
import { readName } from './corrections.js';
import { claimFor, findNamed, saveEntries, shareNote } from './entries.js';
import { tryFact } from './facts.js';
import { tryReturned } from './followUps.js';
import { changeByName } from './named.js';
import { inSentence } from './names.js';
import { inPlainWords } from './plainWords.js';
import { tryPlan } from './plans.js';
import { parseQuickAdd, readMoney } from './quickAdd.js';
import { askWhatToUndo, undoLast } from './undo.js';

const MOST = 20; // things in one message, apart from plain expenses
const CHANGES = /^(?:change|edit|fix|correct|update|set)\s/i;

/** What only the database knows about a name. Each is looked up once. */
function lookUp(ctx) {
  const { user } = ctx;
  const once = find => {
    const found = new Map();
    return name => {
      const key = name.toLowerCase();
      if (!found.has(key)) found.set(key, find(name));
      return found.get(key);
    };
  };
  const atHome = once(() => owedAtHome(user));
  return {
    isPerson: once(name => isKnown(user, name)),
    isOpen: once(async name => (await openWithAny(user, name)).length > 0 || (await atHome('')).some(p => isCalled(p.person, name))),
    isBill: once(name => findRecurring(user, name).then(Boolean, err => { if (err.bills) return true; throw err; })),
    // "Delete lunch, coffee 45": the coffee is there already, so it has to go too.
    isLogged: once(async text => {
      const named = readName(text, ctx.today);
      const { entry, by } = (named?.name && named.amount && await findNamed(ctx, named, { days: 3 })) || {};
      return Boolean(entry) && by !== 'category' && Math.abs(entry.total) === named.amount;
    }),
    inBank: async () => (ctx.accounts.some(a => a.isMain && a.kind === 'bank') ? (await listAccounts(user)).find(a => a.isMain).current : null),
    // "200 car" is about the goal "New car", and "200 carpet" is not.
    isGoal: once(async name => {
      const [goal, words] = [await findGoal(user, name), ` ${normalizeMerchant(name)} `];
      return Boolean(goal) && [words.includes(` ${normalizeMerchant(goal.name)} `), ` ${normalizeMerchant(goal.name)} `.includes(words)].some(Boolean);
    }),
  };
}

// ── Doing one part ───────────────────────────────────────────────────────────

/**
 * @typedef {Object} Done - what came of one part
 * @property {string[]} texts - what to say about it
 * @property {Object|null} note - how to take it back, see ctx.done. Null when it changed nothing
 * @property {Object[]} entries - the expenses it was about
 * @property {Object[]|null} buttons - those under its answer
 * @property {boolean} asks - whether these answer a question
 * @property {Object|null} question - what is still open, and has to be typed
 */

/** What one part did and said, before it does anything. */
const nothing = said => ({ said, isLookUp: false, texts: [], note: null, entries: [], buttons: null, typed: [], asks: false, question: null });

/** Runs `act` with a context that keeps what it would have sent. */
async function run(ctx, { said, last = null, isLookUp = false }, act) {
  const done = { ...nothing(said), isLookUp };
  const tell = async (text, buttons) => {
    done.texts.push(text);
    if (buttons?.length) Object.assign(done, { buttons, asks: /\?\s*$/m.test(text) && !buttons.some(b => /undo/i.test(b.title)) });
    return 'part'; // in the place of the id of a message
  };
  const ask = async (text, buttons, { typed = [] } = {}) => { await tell(text, buttons); Object.assign(done, { typed, asks: Boolean(buttons?.length) }); return 'part'; };
  const own = {
    ...ctx, said, last, prefix: null, isPart: true, ask, refuse: ask,
    reply: tell, list: text => tell(text), link: (text, _label, url) => tell(`${text}\n${url}`),
    done: async (kind, { buttons, messageId, ...data } = {}) => {
      done.note = kind === 'failed' ? null : { kind, ...data };
      if (buttons?.length) Object.assign(done, { buttons, asks: true });
    },
    remember: async (_ids, entries) => { done.entries.push(...entries); },
  };
  try {
    done.isRead = await act(own) !== false;
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    Object.assign(done, { isRead: true, texts: [...done.texts, `⚠️ ${err.message}`] });
  }
  // An open question always asks something, so there is only then something to look for.
  const open = done.texts.some(text => text.includes('?')) ? await takeSession(ctx.user.phone) : null;
  if (open && open.step !== 'done') done.question = open;
  ctx.accounts = await ownAccounts(ctx.user); // the next part may be about a new one
  return done;
}

/** "Dinner 640, Sam owes me 200 and Kim 150" */
async function saveShared(ctx, { expense, shares }, source) {
  const [entry] = parseQuickAdd(expense, ctx);
  const own = await Promise.all(shares.map(async s => ({ ...s, amount: (await inOwnMoney(ctx, { amount: s.amount, currency: entry.currency })).amount })));
  return saveEntries(ctx, [entry], { source, share: saved => shareNote(ctx, saved, own) });
}

/** The same amount for each of them, or what they pay together? The answer is read in the place of what they sent. */
function askEach(ctx, { expense, names, sum, say }) {
  const said = readMoney(sum);
  const cents = Math.round(said.amount * 100);
  const part = i => typed(ctx, { ...said, amount: (Math.floor(cents / names.length) + (i < cents % names.length ? 1 : 0)) / 100 });
  const words = text => [expense, text].filter(Boolean).join(', ');
  const [each, together] = [
    words(say(names.join(' and '), `${typed(ctx, said)} each ${said.rest.trim()}`.trim())),
    words(names.map((name, i) => say(name, `${part(i)} ${said.rest.trim()}`.trim())).join(', ')),
  ];
  const amount = formatMoney(said.amount, said.currency || ctx.user.currency, { decimals: said.amount % 1 ? 2 : 0 });
  return ctx.refuse(`🤔 Is that *${amount}* for each of them, or for ${listOf(names.map(inSentence))} together?`, [
    { id: `say:${each}`, title: `${amount} each`, also: '(?:for )?each(?: of them| one)?|(?:they|both) .*each' },
    { id: `say:${together}`, title: `${amount} together`, also: '(?:for )?(?:both|all)(?: of them)?(?: together)?|together|in total|altogether' },
  ]);
}

/** "Groceries 850, lunch 120, split with Sam": both, or only the last one? */
const askBoth = (ctx, { text, names: [, last], say: [both, only] }) => ctx.refuse(`🤔 *${text.replace(/^./, c => c.toUpperCase())}*: is that about both, or only about *${last}*?`, [
  { id: `say:${both}`, title: '🤝 Both of them', also: 'both|all(?: of (?:it|them))?' }, { id: `say:${only}`, title: cut(`Only ${last}`, 20).trim(), also: '(?:only |just )?(?:the )?(?:last|second)(?: one)?' },
]);

async function lookSomethingUp(ctx, text) {
  if (await runCommand(ctx, text)) return true;
  const query = parseQuestion(text, ctx);
  return query ? ctx.reply(await answerQuestion(ctx.user, query, ctx)) : false;
}

const IS_BUDGET = /\b(?:budgets?|limits?|max(?:imum)?|cap|goal|target)\b|^per\s+month\?/i;

/** Does what one part says. False when it is no command, but an expense. */
async function act(ctx, clause, source) {
  switch (clause.kind) {
    case 'undo': return ctx.last ? undoLast(ctx, ctx.last, clause.text) : askWhatToUndo(ctx);
    case 'ask': return lookSomethingUp(ctx, clause.text);
    case 'each': return askEach(ctx, clause);
    case 'shares': return saveShared(ctx, clause, source);
    case 'plan': return doInstead(ctx, await runCommand(ctx, clause.text) || await tryPlan(ctx, clause.text), source);
    default: return await runCommand(ctx, clause.text) || (CHANGES.test(clause.text) && await changeByName(ctx, clause.text) === true);
  }
}

/** "Plumber quoted 850 and electrician quoted 1200": there is one question at a time, so this only says what was left out. */
const leftOut = (ctx, plans) => `📋 That isn't paid yet, so I left it out: ${listOf(plans.map(p => `*${inSentence(p.name)}* (${formatMoney(p.amount.amount, p.amount.currency || ctx.user.currency, { decimals: p.amount.amount % 1 ? 2 : 0 })})`))}.`;

/** Some rules say what to read in the place of a part. */
const doInstead = async (ctx, read, source) => (typeof read !== 'string' ? read
  : await tryReturned(ctx, read) || await act(ctx, { kind: 'said', text: read }, source) || saveEntries(ctx, parseQuickAdd(read, ctx), { source }));

// ── The answer ───────────────────────────────────────────────────────────────

/**
 * What is in an account is told by every part that moves it. Once is enough: at the end, as it is after all of them.
 * @returns {string} those accounts, taken out of the texts
 */
function balancesApart(accounts, parts) {
  const accountIn = line => accounts.find(a => line.startsWith(`${accountKind(a.kind).emoji} *${a.name}*: `));
  const told = parts.filter(p => !p.isLookUp).map(part => {
    const lines = part.texts.join('\n\n').split('\n');
    // The lines below it that stand in a little are about the same account: when a card has to be paid.
    let account = null;
    return { part, lines: lines.map(line => { account = accountIn(line) || (/^ {3}/.test(line) ? account : null); return { line, account }; }) };
  });
  const last = new Map();
  for (const { part, lines } of told) for (const { account } of lines) if (account) last.set(account, [...(last.get(account) || []), part]);
  const isTwice = account => new Set(last.get(account)).size > 1;
  const now = told.flatMap(({ part, lines }) => lines.filter(l => l.account && isTwice(l.account) && last.get(l.account).at(-1) === part));
  for (const { part, lines } of told) part.texts = [lines.filter(l => !l.account || !isTwice(l.account)).map(l => l.line).join('\n').replace(/\n{3,}/g, '\n\n').trim()];
  return now.map(l => l.line).join('\n');
}

/** Bills that are due on the same day: that is said once, below all of them. */
function dueOnce(parts) {
  const sameDay = new Map();
  for (const part of parts) {
    const [, bill, due] = part.texts.length === 1 ? part.texts[0].match(/^(🔁 [^\n]+)\n(Next due: [^\n]+)$/u) || [] : [];
    if (due) sameDay.set(due, [...(sameDay.get(due) || []), { part, bill }]);
  }
  for (const [due, bills] of sameDay) {
    for (const { part } of bills) part.texts = [];
    bills[0].part.texts = [[...bills.map(b => b.bill), due].join('\n')];
  }
}

/** What can be typed in the place of a button that does not fit any more: "I owe it back: send *i owe Sam 50*". */
const asWords = buttons => buttons.filter(b => b.id.startsWith('cmd:')).map(b => `_${b.title.replace(/^[^\p{L}\d]+/u, '')}: send *${b.id.slice(4)}*_`).join('\n');

/** "When must the rent be paid?" and "when must the plumber be paid?" have one answer. */
function askTogether(parts) {
  const [first, ...others] = parts.filter(p => p.question?.step === 'bill' && p.question.data.asks === 'day');
  if (!others.length) return;
  first.texts = [whenDue([first, ...others].map(p => p.question.data.name))];
  first.question.data.others = others.map(p => p.question.data.text);
  for (const part of others) Object.assign(part, { texts: [], question: null });
}

/** "Bills: rent 8500; gym 450" is what aboutMe.js made of their words. */
const inTheirWords = said => said.replace(/^limits a week\?\s+/, 'weekly: ').replace(/^(?:rest|discount)\? (\S+) of (.+)$/, 'must pay $2 $1').replace(/^(?:per month\?|limits\?|bills:)\s+/, 'monthly: ').replace(/;\s/g, ', ');

/** One question can be open at a time. The others have to wait, or are answered with a whole sentence. */
function oneQuestion(parts) {
  askTogether(parts);
  const [first, ...more] = [...parts.filter(p => p.question), ...parts.filter(p => p.asks && !p.question)];
  for (const part of more) {
    if (part.note) part.texts.push(asWords(part.buttons || []));
    else part.texts = [`🤔 One question at a time: please send *${inTheirWords(part.said)}* again after this one.`];
  }
  return first;
}

async function answer(ctx, parts) {
  const done = parts.filter(p => p.note);
  const asking = oneQuestion(parts);
  const balances = balancesApart(ctx.accounts, parts);
  dueOnce(parts);
  const text = [...parts.toSorted((a, b) => a.at - b.at).flatMap(p => p.texts), balances].filter(Boolean).join('\n\n');
  const [only, ...others] = done;
  if (!only) {
    if (asking?.question) await setSession(ctx.user.phone, asking.question.step, { ...asking.question.data, ...(ctx.last && { last: ctx.last }) });
    return asking?.question ? ctx.reply(text) : parts.every(p => p.isLookUp) ? ctx.reply(text) : ctx.refuse(text, asking?.buttons, { typed: asking?.typed });
  }

  // One change with a look-up behind it: "it was 50" is about that one.
  const key = nanoid(8);
  const { kind, ...data } = others.length ? { kind: 'several', key, list: done.map(p => p.note) } : only.note;
  const undo = { id: `several:${key}`, title: '↩️ Undo all' };
  const choices = fitting(asking?.buttons || []);
  const buttons = asking ? [...choices, ...(others.length ? [undo] : [])].slice(0, 3)
    : others.length ? [undo, { id: 'cmd:summary', title: '📊 This month' }] : only.buttons;
  const id = await ctx.reply(text, buttons);
  const entries = [...new Map(parts.flatMap(p => p.entries).map(e => [e.id, e])).values()];
  await Promise.all([
    ctx.remember([id, ctx.messageId], entries),
    asking?.question ? setSession(ctx.user.phone, asking.question.step, { ...asking.question.data, last: { kind, ...data } })
      : ctx.done(kind, { ...data, messageId: id, ...(asking && { buttons: [...choices, ...asking.typed] }) }),
  ]);
  return id;
}

/**
 * Do everything that a message says, when that is more than one thing.
 * @param {{ source?: string }} [options] - where its expenses come from
 * @returns {Promise<boolean>} false when it says one thing, is a plain list of expenses, or is about the message it replies to
 */
export async function severalThings(ctx, text, { source = 'text' } = {}) {
  const clauses = !ctx.replyTo || CHANGES.test(text) ? await readClauses(text, ctx, lookUp(ctx)) : null;
  if (!clauses) return false;
  const special = clauses.filter(c => c.kind !== 'plain').length;
  if (special > MOST) {
    await ctx.refuse(`🤔 That is ${special} things at once, and I take up to ${MOST}, so I saved nothing yet. Please send it in shorter parts.`);
    return true;
  }
  const [first, ...rest] = clauses;
  if (first.kind === 'which') { await askBoth(ctx, first); return true; }
  if (!rest.length && ['shares', 'each'].includes(first.kind)) { await act(ctx, first, source); return true; }

  const parts = [];
  let plain = []; // saved together, and as late as possible: then a list still looks like one
  const read = ({ text: said, claimFrom }) => parseQuickAdd(said, ctx).map(({ unsure, ...e }) => ({ ...e, ...(claimFrom && { claimFrom }) }));
  const savePlain = async () => {
    if (!plain.length) return null;
    const [list, said] = [plain.flatMap(read), plain.map(c => c.text).join(', ')];
    const saved = { at: plain[0].at, ...await run(ctx, { said }, own => saveEntries(own, list, { source })) };
    plain = [];
    parts.push(saved);
    return saved;
  };

  const isUnsure = clause => !clause.isOurs && parseQuickAdd(clause.text, ctx).some(e => e.unsure);
  const notRead = (at, said, done = nothing(said)) => parts.push({ at, ...done, texts: [`🤔 I didn't get *${said}*. Please send that by itself.`] });
  /** "My car loan is 200000", next to something else. */
  const tellFact = async (at, said) => {
    const done = await run(ctx, { said }, async own => doInstead(own, await tryFact(own, said), source));
    return done.isRead ? parts.push({ at, ...done }) : notRead(at, said);
  };

  const plans = clauses.map(c => c.plan).filter(plan => ['wish', 'quote'].includes(plan?.kind) && !plan.due);
  try {
    for (const [at, clause] of clauses.entries()) {
      if (plans.length > 1 && plans.includes(clause.plan)) {
        if (clause.plan === plans[0]) parts.push({ at, ...nothing(clause.text), texts: [leftOut(ctx, plans)] });
        continue;
      }
      if (clause.kind === 'plain') {
        // "Drew 500 cash, bank charged 12": in plain words it may be clear after all.
        const said = special && isUnsure(clause) ? [inPlainWords(clause.text)].find(text => parseQuickAdd(text, ctx)?.every(e => e.merchant && !e.unsure)) : clause.text;
        if (said) plain.push({ ...clause, text: said, at });
        else await tellFact(at, clause.text);
        continue;
      }
      if (clause.kind === 'claim') {
        // Whoever paid back the last time, or else that is asked.
        const claimFrom = await lastClaimant(ctx.user);
        if (claimFrom) { plain.at(-1).claimFrom = claimFrom; continue; }
        const entry = (await savePlain()).entries.at(-1);
        if (entry) parts.push({ at, ...await run(ctx, { said: clause.text }, own => claimFor(own, entry, {})) });
        continue;
      }
      // What is in an account now, how much of a budget is used, or what they want to know: all of it after what was said before it.
      if (['holds', 'ask'].includes(clause.kind) || clause.isAfter || IS_BUDGET.test(clause.text)) await savePlain();
      const done = await run(ctx, { said: clause.text, last: clause.kind === 'undo' ? ctx.last : null, isLookUp: clause.kind === 'ask' }, own => act(own, clause, source));
      if (done.isRead) parts.push({ at, ...done });
      else if (parseQuickAdd(clause.text, ctx)?.every(e => e.merchant && !e.isOdd)) plain.push({ ...clause, at });
      else notRead(at, clause.text, done);
    }
    if (!parts.length) { // expenses after all
      if (!clauses.some(c => c.isOurs) && plain.some(isUnsure)) return false;
      await saveEntries(ctx, plain.flatMap(read), { source });
      return true;
    }
    await savePlain();
  } catch (err) {
    // It says that something was saved already, so "undo" has to know what.
    const list = parts.map(p => p.note).filter(Boolean);
    if (list.length) await ctx.done('several', { key: nanoid(8), list }).catch(() => {});
    throw err;
  }
  await answer(ctx, parts);
  return true;
}
