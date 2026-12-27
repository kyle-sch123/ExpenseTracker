// Everything the bot says. WhatsApp shows *bold* and _italic_.

import { settings, dashboardUrl } from '../config/settings.js';
import { formatMoney, round2 } from '../utils/money.js';
import { formatDay, relativeDay } from '../utils/dates.js';
import { cleanName, listOf } from '../utils/text.js';
import { categoryEmoji, categoryLabel } from '../config/categories.js';
import { taxCategoryLabel } from '../config/tax.js';
import { accountKind } from '../services/accounts.js';

export const clean = text => String(text || '').trim();
/** The parts of an answer, with a line between them. What is empty is left out. */
export const paragraphs = (...parts) => parts.flat().filter(Boolean).join('\n\n');
export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
/** An amount in the currency of whoever we are talking to. */
export const money = (ctx, n, decimals = 2) => formatMoney(n, ctx.user.currency, { decimals });

const SOURCE_ICON = { photo: '🧾', pdf: '🧾', voice: '🎙️' };

export const REVIEW_TEXT = {
  duplicate: 'this may be a duplicate',
  'items-total': "the items don't add up to the total",
  date: 'the date was hard to read',
  'date-missing': 'no date on the slip, so I used today',
  'date-odd': 'the date looks unusual',
  total: 'the total was hard to read',
  merchant: 'the shop name was hard to read',
  vat: "the VAT doesn't match the total",
  currency: 'the currency was hard to read',
  items: 'some items were hard to read',
  unread: "I couldn't read this one",
  'no-rate': "I couldn't get the exchange rate yet",
};

/** "R 45.00", or "$20.00 (about R 355.06)" for foreign money. */
export function entryAmount(entry, user) {
  const own = formatMoney(entry.total, entry.currency);
  return entry.currency === user.currency || !entry.fxRate ? own : `${own} (about ${formatMoney(entry.homeTotal, user.currency)})`;
}

/** The slip as it was before it was divided, for texts about the slip and not about one part of it. */
export const asSlip = entry => (entry.slipId ? { ...entry, total: entry.slipTotal, homeTotal: entry.slipTotal * (entry.fxRate || 1) } : entry);

/** The others in their household do not see it. */
const isHidden = (entry, user) => Boolean(user.householdId && !entry.householdId);

/** @param {{ what?: string }} [options] - what: said behind the shop */
export function entryLine(entry, user, today, custom = [], { what } = {}) {
  const emoji = entry.type === 'income' ? '💰' : categoryEmoji(entry.category, custom);
  return `${emoji} *${entry.merchant}*${what ? ` (${what})` : ''}: ${entryAmount(entry, user)} (${relativeDay(entry.date, today)})${isHidden(entry, user) ? ' 🔒' : ''}`;
}

const SHORT_NOTE = 30;
/** A line for each of them. When several are from one shop, their notes tell them apart: "🛒 *Spar* (milk): R 17.00 (Today)". */
export function entryLines(entries, user, today, custom) {
  const times = Map.groupBy(entries, e => e.merchant);
  return entries.map(e => entryLine(e, user, today, custom, { what: times.get(e.merchant).length > 1 && e.note?.length <= SHORT_NOTE && !e.note.includes('\n') ? e.note : null }));
}

/** "🏦 *FNB*: R 12,000.00", "💳 *Credit card*: R 3,500.00 owed" */
export function accountLine({ kind, name, current }, currency) {
  const { emoji, owed } = accountKind(kind);
  const amount = formatMoney(owed ? Math.abs(current) : current, currency);
  return `${emoji} *${name}*: ${amount}${owed && current < 0 ? ' owed' : ''}${owed && current > 0 ? ' in credit' : ''}`;
}

/**
 * What to pay on a credit card by when, and what is left of its limit.
 * @param {Object} card - from withCards()
 * @returns {string[]} empty when neither is known
 */
export function cardLines({ statement, creditLimit, free }, { user, today }) {
  const sum = n => `*${formatMoney(n, user.currency)}*`;
  const day = date => formatDay(date, { today, weekday: true });
  const lines = [];
  if (statement) {
    const { left, paid, owed, dueOn, closedOn, nextOn, isLate } = statement;
    const part = paid > 0 && left > 0 ? `, ${formatMoney(paid, user.currency)} of ${formatMoney(owed, user.currency)} is paid` : '';
    if (left > 0 && dueOn) lines.push(isLate ? `⚠️ ${sum(left)} had to be paid by ${day(dueOn)}${part}` : `Pay ${sum(left)} by ${day(dueOn)}${part}`);
    else if (left > 0) lines.push(`${sum(left)} to pay on the statement of ${day(closedOn)}${part}`);
    else if (nextOn) lines.push(`${owed > 0 ? '✅ The last statement is paid' : 'Nothing to pay now'}. The next one closes on ${day(nextOn)}`);
  }
  if (creditLimit) lines.push(free >= 0 ? `${sum(free)} of ${formatMoney(creditLimit, user.currency)} left to use` : `⚠️ ${sum(-free)} over the limit of ${formatMoney(creditLimit, user.currency)}`);
  return lines;
}

/**
 * The confirmation after an entry is saved or changed.
 * @param {{ parts?: Object[] }} options - parts: of a slip that was divided, all of them. The card is about the slip then.
 */
export function entryCard(saved, { user, today, custom = [], title, parts = [saved] } = {}) {
  const [entry, all] = parts.length > 1 ? [asSlip(saved), parts] : [saved, [saved]];
  const icon = title ? '' : (entry.type === 'income' ? '💰 ' : '✅ ');
  const details = [
    all.map(e => `${categoryEmoji(e.category, custom)} ${categoryLabel(e.category)}${all.length > 1 ? ` ${formatMoney(e.total, e.currency)}` : ''}`).join(' + '),
    relativeDay(entry.date, today),
    entry.paymentMethod,
  ].filter(Boolean).join(' · ');
  const extras = [
    entry.items?.length > 1 && `${entry.items.length} items`,
    entry.tax && `VAT ${formatMoney(entry.tax, entry.currency)}`,
    entry.tip && `incl. ${formatMoney(Math.abs(entry.tip), entry.currency)} tip`,
    entry.isBusiness && '💼 Business',
    isHidden(entry, user) && '🔒 Private',
    entry.taxCategory && entry.taxCategory !== 'business' && `🗂️ For tax: ${taxCategoryLabel(entry.taxCategory).replace(/ \(.+/, '').toLowerCase()}`,
    entry.tags?.length && entry.tags.map(t => `#${t}`).join(' '),
  ].filter(Boolean).join(' · ');
  const back = round2(all.reduce((n, e) => n + (e.paidBack || 0) + (e.paidBackHome || 0), 0));
  const reasons = (entry.reviewReasons || []).filter(r => r !== 'duplicate').map(r => REVIEW_TEXT[r]).filter(Boolean);
  return [
    title,
    `${icon}*${entry.merchant}*: *${entryAmount(entry, user)}*`,
    details,
    extras && `${SOURCE_ICON[entry.source] || ''} ${extras}`.trim(),
    entry.note && `📝 ${entry.note}`,
    back > 0 && `🤝 ${back === entry.homeTotal ? 'All of it' : formatMoney(back, user.currency)} is paid back by others`,
    entry.warrantyUntil && `🛠️ Warranty until ${formatDay(entry.warrantyUntil)}`,
    entry.returnBy && `↩️ Return by ${formatDay(entry.returnBy, { today })}`,
    reasons.length && `⚠️ Please check: ${reasons.join('; ')}.`,
  ].filter(Boolean).join('\n');
}

/** @param {{ isPart?: boolean }} options - for a part payment of a bill */
export function entryButtons(entry, { isPart = false } = {}) {
  return [
    { id: `undo:${entry.batchId || entry.id}`, title: '↩️ Undo' },
    isPart ? { id: `full:${entry.id}`, title: '✅ Paid in full' } : { id: `cat:${entry.id}`, title: '🏷️ Category' },
    { id: `edit:${entry.id}`, title: '✏️ Edit' },
  ];
}

/** "Sam and Alex each owe you R 100", "Acme owes you R 75 and Bob R 112.50". Of a refund: "you owe Sam and Alex R 50 each" */
export function owedText(shares, currency) {
  const sum = ({ amount }) => `*${formatMoney(Math.abs(amount), currency)}*`;
  const isEqual = shares.every(s => s.amount === shares[0].amount);
  if (shares[0].amount < 0) {
    return `you owe ${isEqual ? `${listOf(shares.map(s => s.person))} ${sum(shares[0])}${shares.length > 1 ? ' each' : ''}` : listOf(shares.map(s => `${s.person} ${sum(s)}`))}`;
  }
  if (isEqual) return `${listOf(shares.map(s => s.person))} ${shares.length === 1 ? 'owes' : 'each owe'} you ${sum(shares[0])}`;
  return listOf(shares.map((s, i) => `${s.person} ${i ? '' : 'owes you '}${sum(s)}`));
}

const MAX_LINES = 12;
const SHOWN_OF_MANY = 10;

export function batchCard(entries, { user, today, custom }) {
  const spent = entries.filter(e => e.type === 'expense').reduce((n, e) => n + e.homeTotal, 0);
  const received = entries.filter(e => e.type === 'income').reduce((n, e) => n + e.homeTotal, 0);
  const totals = [spent && formatMoney(spent, user.currency), received && `${formatMoney(received, user.currency)} received`].filter(Boolean).join(', ');
  // A long list is not read line by line: the first ones show that it went well, the total says the rest.
  const shown = entries.length > MAX_LINES ? entries.slice(0, SHOWN_OF_MANY) : entries;
  const more = entries.slice(shown.length);
  const rest = more.length ? `\n… and ${more.length} more, ${formatMoney(more.reduce((n, e) => n + e.homeTotal, 0), user.currency)}` : '';
  const lines = entryLines(shown, user, today, custom);
  const line = (e, i) => [
    `${lines[i]}${e.isBusiness ? ' 💼' : ''}`,
    e.warrantyUntil && `   🛠️ Warranty until ${formatDay(e.warrantyUntil)}`,
    e.returnBy && `   ↩️ Return by ${formatDay(e.returnBy, { today })}`,
  ].filter(Boolean).join('\n');
  return `✅ *${entries.length} saved: ${totals}*\n${shown.map(line).join('\n')}${rest}`;
}

const nameList = names => listOf(names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names);

/** Lines on a slip that seem to belong elsewhere, as suggestParts() found them. */
export function strayNote(entry, strays, custom = []) {
  const lines = strays.map(p => `${categoryEmoji(p.category, custom)} ${nameList(p.names)}: ${formatMoney(p.amount, entry.currency)}, looks like *${categoryLabel(p.category)}*`);
  return `➗ *Not all ${categoryLabel(entry.category).toLowerCase()}?*\n${lines.join('\n')}`;
}

/** What went where after a slip was divided. */
export function dividedCard(entry, parts, { custom = [], today }) {
  const day = relativeDay(entry.date, today);
  const line = e => `${categoryEmoji(e.category, custom)} ${categoryLabel(e.category)}${e.isBusiness ? ' (for work)' : ''}: *${formatMoney(e.total, e.currency)}*`;
  return `➗ *${entry.merchant}*, ${formatMoney([entry, ...parts].reduce((n, e) => n + e.total, 0), entry.currency)}${day === 'Today' ? '' : ` (${day})`} divided:\n${[entry, ...parts].map(line).join('\n')}`;
}

/** What a payment did to a bill, as planPayment() worked it out. */
export function billNote(bill, today) {
  if (!bill) return null;
  const money = n => formatMoney(n, bill.currency);
  const kind = bill.type === 'income' ? 'income' : 'bill';
  const name = new RegExp(`\\b${kind}$`, 'i').test(bill.merchant) ? bill.merchant : `${bill.merchant} ${kind}`; // not "your Electricity Bill bill"
  const next = `Next one: ${formatDay(bill.nextDue, { today })}.`;
  if (bill.part) return `🔁 ${money(bill.part.paid)} of your ${name} so far, *${money(bill.part.toGo)}* to go.`;
  if (bill.isExtra) return `🔁 Your ${name} was already logged for this time, so this one is extra. ${next}`;
  const { priceChange, missed, planLeft, tooMuch } = bill;
  return [
    bill.wasOnce ? `✅ ${bill.merchant} is off your list.` : bill.finished ? `🎉 That was the last payment for ${bill.merchant}.` : `🔁 Counts as your ${name}${missed ? ` of ${formatDay(bill.paidFor, { today })}` : ''}. ${next}`,
    missed > 0 && `⚠️ ${missed === 1 ? 'The one before that was' : `The ${missed} before that were`} never logged.`,
    priceChange && `${priceChange.to > priceChange.from ? '📈' : '📉'} It went from ${money(priceChange.from)} to ${money(priceChange.to)}.`,
    bill.keepsPrice && !bill.finished && `I keep expecting ${money(bill.amount)} the next time.`,
    planLeft > 0 && `${money(planLeft)} is left to pay, in ${plural(bill.remaining, 'payment')}.`,
    tooMuch > 0 && `That is ${money(tooMuch)} more than was left to pay.`,
  ].filter(Boolean).join('\n');
}

/** What fits on one screen. The rest is in the menu under it, by topic. */
export const HELP = `📋 *What you can send me*

📸 A photo of a slip, a PDF or a voice note
💬 *coffee 45* or *R250 petrol at Engen yesterday, card*
📋 A whole list, or an SMS from your bank: paste it as it is
💰 *salary 25000*
❓ *How much did I spend on fuel last month?*
📊 *summary*, *left* or *bills*
✏️ *undo*, *it was 50*, or reply to one of my messages with the change

There is more in the menu, by topic.`;

// [topic, what else people call it, title in the menu (up to 24 characters), what is in it (up to 72), the text]
const HELP_TOPICS = [
  ['money', /^(?:money|spending|summar(?:y|ies)|reports?|questions?|search|find|compare|prices?)$/, '📊 See your money', 'Summary, search, compare, prices', `📊 *See your money*

*summary* or *last week*: what you spent, by category
*left*: what you can still spend this month
*compare*: this month against the one before
*recent*, *search spar*, *search 215*: find an expense
*price milk*: what you paid for it each time
*how much on groceries in november?*: ask it in your own words`],
  ['bills', /^(?:bills?|remind(?:ers?)?|subscriptions?|recurring|rent|instal+ments?|debit orders?)$/, '🔁 Bills and reminders', 'Rent, subscriptions, instalments', `🔁 *Bills and reminders*

*bill netflix 199 monthly on the 5th*: I remind you the day before
*remind me to pay the plumber 850 on friday*: something to pay once
*laptop 4800 in 10x*: instalments
*paid netflix*, *skip netflix* or *stop netflix*
*paid 3000 of the rent*: a part of it, and I know what is left
*netflix is now 229*: another price
*bills*: what is due and when`],
  ['plan', /^(?:plan(?:ning)?|budget(?:s|ing)?|goals?|savings?|save|limits?)$/, '🎯 Budgets and goals', 'Limits, and saving for something', `🎯 *Budgets and goals*

*budget groceries 3000*: I warn you when you get close
*budget total 15000*: for everything together
*budgets*: where each one stands
*goal holiday 10000 by december*: and I work out how much a month
*save 500 holiday*: add to it
*I earn 25000, my rent is 8500 on the 1st*: then *left* knows what you can spend`],
  ['fix', /^(?:fix(?:ing)?|correct(?:ions?)?|changes?|mistakes?|undo|edit(?:ing)?|delete|remove|wrong|categor(?:y|ies))$/, '✏️ Fix something', 'Undo, change, divide a slip', `✏️ *Fix something*

*undo*: takes back the last thing
*delete coffee and lunch*: by name, one or more
*bring it back*: what you deleted in the last 7 days. *deleted* shows the list
*it was 50*, *category fuel*, *paid cash*, *that was yesterday*
*wrong amount*, *it was not groceries*: and I ask what it should be
*#holiday* adds a tag, *for work* marks it as business
*200 of that was gifts*, or *divide it: groceries 200, pets 150*: each part in its own category
*uber is always transport*: and I remember it

For an older expense, reply to my message about it, or say its name: *change coffee to 50*, *the spar one was yesterday*.`],
  ['accounts', /^(?:accounts?|balances?|bank|(?:credit )?cards?|cash|loans?|transfers?)$/, '🏦 Accounts and cards', 'Balances, transfers, credit card', `🏦 *Accounts and cards*

*balance 12000*: what is in your bank, and I keep count from there
*balance savings 5000*, *balance cash 350*: others too
*moved 500 to savings*, *withdrew 300*: not spending
*coffee 45 from fnb*: paid from that account
*balance credit card 3500*: what you owe on it
*credit card limit 20000*, *credit card due on the 10th*
*I owe Truworths 2400 and pay 350 a month*: a store account or a loan, and what is left of it
*jeans 899 on my Truworths account*: bought on that account
*accounts*: all of them together`],
  ['others', /^(?:others?|people|split(?:ting)?|claims?|household|family|debts?|owe[ds]?|shar(?:e|ed|ing)|len[dt]|borrow(?:ed)?|friends?|partner|wife|husband|housemates?|invite)$/, '🤝 With other people', 'Split, lend, claim back, household', `🤝 *With other people*

*split with Sam*, or *split with Sam and Kim 200 each*: straight after an expense
*lent Sam 200*, *I owe Kim 100*, *Sam paid me back*
*owed*: who owes what, also what the others at home noted
*paid Kim 100*: what you owe, paid back
*claim from Acme*: someone pays an expense back
*claims*: what is still to come
*household*: share expenses and budgets at home
*gift 350 private*: the others at home don't see it`],
  ['tax', /^(?:tax(?:es)?|work|business|exports?|trips?|travel|vat|sars|kms?|mileage|logbook|excel|pdf|csv|import|(?:bank )?statements?|download)$/, '🧾 Work and tax', 'Business, km, Excel and PDF', `🧾 *Work and tax*

*lunch 340 for work*: a business expense
*adobe is for work*: a bill for work, so every payment is one
*invoiced Acme 15000 due 30 nov*: money to come, and income once it is paid. *invoices* lists them
*trip 45km to client*: your logbook. *private trip 20km* stays out of the claim
*tax*: business costs, deductions and travel this tax year
*report for tax*: that as a PDF, for whoever does your return
*export* or *report*: this month as Excel or PDF, also *export last month*, *export groceries* or *export everything*

Send me the CSV or PDF of a bank statement, and I log what is on it.`],
];

/** @returns {string|null} the help about one topic, by any name for it */
export const helpAbout = topic => HELP_TOPICS.find(([key, names]) => key === topic.toLowerCase() || names.test(topic.toLowerCase()))?.[4] || null;

/** @returns {string|null} the help about the first thing that a question mentions: "split a bill" is about splitting */
export function helpIn(question) {
  const found = HELP_TOPICS.map(([key, names, , , text]) => ({ key, text, at: question.search(new RegExp(names.source.replace('^', '\\b').replace('$', '\\b'), 'i')) })).filter(t => t.at >= 0);
  const things = found.filter(t => t.key !== 'fix'); // "how do i change a budget" is about budgets
  return (things.length ? things : found).sort((a, b) => a.at - b.at)[0]?.text || null;
}

export const HELP_TOPIC_MENU = [
  ...HELP_TOPICS.map(([key, , title, description]) => ({ id: `cmd:help ${key}`, title, description })),
  { id: 'cmd:dashboard', title: '🌐 Dashboard', description: 'Your private web page: charts, slips and settings' },
  { id: 'cmd:settings', title: '⚙️ Settings', description: 'Currency, summaries, reminders, your data' },
];

export const HELP_MENU = [
  { id: 'cmd:summary', title: '📊 This month', description: 'What you spent, by category' },
  { id: 'cmd:budgets', title: '🎯 Budgets', description: 'Limits and what is left' },
  { id: 'cmd:left', title: '💵 Left to spend', description: 'Income minus spending and bills' },
  { id: 'cmd:bills', title: '🔁 Bills', description: 'What is due and when' },
  { id: 'cmd:recent', title: '🕐 Recent', description: 'Your latest expenses' },
  { id: 'cmd:goals', title: '🐖 Goals', description: 'What you are saving for' },
  { id: 'cmd:export', title: '📤 Export', description: 'Excel file of this month' },
  { id: 'cmd:household', title: '👪 Household', description: 'Share expenses with others' },
  { id: 'cmd:dashboard', title: '🌐 Dashboard', description: 'Your private web page' },
  { id: 'cmd:settings', title: '⚙️ Settings', description: 'Summaries, reminders, currency' },
];

export function welcomeText(user) {
  return `👋 *Welcome${user.name ? ` ${user.name}` : ''}!* I keep track of what you spend.

Just tell me: *coffee 45*
Or send a *photo of a slip*, a PDF or a voice note.

Ask me things like *how much on groceries this month?*, set a limit with *budget groceries 3000*, and send *help* to see everything.

Tell me about your month, and *left* shows what you can still spend: *I earn 25000, my rent is 8500 on the 1st and my gym is 450 on the 5th*.

🌐 Your private dashboard (don't share this link):
${dashboardUrl(user)}

*Good to know*
• Amounts are in ${user.currency} unless you say otherwise.
• Up to ${settings.receiptsPerDay} slips a day. I can misread one, so check the amount.
• Slips, voice notes and sentences I can't read myself go to Google Gemini to be read. On its free plan Google may use them to improve its products.
• Send *my data* for a copy of everything, or *delete my data* to erase it.
• This helps you organise. It is not tax advice.`;
}

export function notRegisteredText() {
  return `⏳ *You're not registered yet.*

This is a private expense tracker. The admin has been asked to approve you. I'll be ready once that is done.`;
}

export function adminHelpText() {
  return `🛠️ *Admin commands*

approve <number> [name]
invite <number> [name]
block <number>
remove <number> — deletes them and their data
users — everyone and their status
status — is everything working, and how much of the free limits is used`;
}

/** "+27821234567", or WhatsApp's own id for someone who hides their number. */
export const showAddress = user => (/^\d+$/.test(user.phone) ? `+${user.phone}` : user.phone);

export function userListText(users) {
  const icon = { active: '✅', pending: '⏳', blocked: '🚫' };
  return `👥 *Users (${users.length})*\n\n${users.map(u => `${icon[u.status] || '•'} ${showAddress(u)}${u.name ? ` ${cleanName(u.name)}` : ''}${u.role === 'admin' ? ' (admin)' : ''}`).join('\n')}`;
}
