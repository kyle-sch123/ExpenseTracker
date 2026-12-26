// Everything the bot says. WhatsApp shows *bold* and _italic_.

import { settings, dashboardUrl } from '../config/settings.js';
import { formatMoney, round2 } from '../utils/money.js';
import { formatDay, relativeDay } from '../utils/dates.js';
import { categoryEmoji, categoryLabel } from '../config/categories.js';
import { accountKind } from '../services/accounts.js';

export const clean = text => String(text || '').trim();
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

export function entryLine(entry, user, today, custom = []) {
  const emoji = entry.type === 'income' ? '💰' : categoryEmoji(entry.category, custom);
  return `${emoji} *${entry.merchant}*: ${entryAmount(entry, user)} (${relativeDay(entry.date, today)})`;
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

/** The confirmation after an entry is saved or changed. */
export function entryCard(entry, { user, today, custom = [], title } = {}) {
  const icon = title ? '' : (entry.type === 'income' ? '💰 ' : '✅ ');
  const details = [
    `${categoryEmoji(entry.category, custom)} ${categoryLabel(entry.category)}`,
    relativeDay(entry.date, today),
    entry.paymentMethod,
  ].filter(Boolean).join(' · ');
  const extras = [
    entry.items?.length > 1 && `${entry.items.length} items`,
    entry.tax && `VAT ${formatMoney(entry.tax, entry.currency)}`,
    entry.isBusiness && '💼 Business',
    entry.taxCategory && entry.taxCategory !== 'business' && '🗂️ Kept for tax',
    entry.tags?.length && entry.tags.map(t => `#${t}`).join(' '),
  ].filter(Boolean).join(' · ');
  const back = round2((entry.paidBack || 0) + (entry.paidBackHome || 0));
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
  return `✅ *${entries.length} saved: ${totals}*\n${shown.map(e => entryLine(e, user, today, custom)).join('\n')}${rest}`;
}

const nameList = names => {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown.join('');
};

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
  const name = `${bill.merchant} ${bill.type === 'income' ? 'income' : 'bill'}`;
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

export function helpText() {
  return `📋 *What you can send me*

📸 A photo, PDF or voice note
💬 *coffee 45* or *R250 petrol at Engen yesterday, card*
💰 *salary 25000* or *+500 refund from Takealot*
❓ *How much did I spend on fuel last month?*

*See your money*
summary · last week · compare · recent · left · search spar · price milk

*Plan*
budget groceries 3000 · goal holiday 10000 by december · save 500 holiday

*Bills and reminders*
bills · bill netflix 199 monthly · remind me to pay the plumber 850 on friday · laptop 4800 in 10x · credit card due on the 10th

*Fix something*
undo · it was 50 · category fuel · paid cash · #holiday · for work · 200 of that was gifts
_Or reply to any of my messages with the change._

*What is in your accounts*
balance 12000 · balance savings 5000 · moved 500 to savings · withdrew 300 · coffee 45 from fnb · credit card limit 20000

*Others*
split with Sam · owed · claim from Acme · claims · household

*Work and tax*
trip 45km to client · export · report · tax

dashboard · review · settings · my data · help`;
}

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
  return `👥 *Users (${users.length})*\n\n${users.map(u => `${icon[u.status] || '•'} ${showAddress(u)}${u.name ? ` ${u.name}` : ''}${u.role === 'admin' ? ' (admin)' : ''}`).join('\n')}`;
}
