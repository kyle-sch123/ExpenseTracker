// Money and small wording helpers. Money is written the way the bot writes it: "R 1,234.50".

import { h } from './dom.js';
import { app } from './store.js';
import { formatDay } from './dates.js';

const SYMBOLS = {
  ZAR: 'R ', USD: '$', EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$', NZD: 'NZ$',
  JPY: '¥', CNY: 'CN¥', INR: '₹', BWP: 'P ', NAD: 'N$', LSL: 'M ', SZL: 'E ',
  MZN: 'MT ', ZMW: 'K ', KES: 'KSh ', NGN: '₦', CHF: 'CHF ', AED: 'AED ',
};
export const CURRENCIES = Object.keys(SYMBOLS);

// The space does not break, so an amount stays on one line.
const symbol = (currency = app.currency) => (SYMBOLS[String(currency || 'ZAR').toUpperCase()] || `${String(currency).toUpperCase()} `).replace(' ', '\u00a0');

/** 1234.5 → "R 1,234.50", in the person's own currency unless another is given. */
export function money(amount, currency = app.currency, { decimals = 2 } = {}) {
  const n = Number(amount) || 0;
  const text = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${n < 0 ? '-' : ''}${symbol(currency)}${text}`;
}

/** Whole rands, for places where cents only add noise. */
export const rands = (amount, currency) => money(Math.round(Number(amount) || 0), currency, { decimals: 0 });

/** Axis labels: "R 12k", "R 1.2m". */
export function moneyShort(amount, currency = app.currency) {
  const n = Math.abs(Number(amount) || 0);
  const short = n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}m` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(Math.round(n));
  return `${amount < 0 ? '-' : ''}${symbol(currency)}${short}`;
}

/** What someone typed as an amount: "1 299,50", "1,299.50", "8.500", "45,5". Returns null when it is not a number. */
export function parseAmount(raw) {
  let s = String(raw ?? '').trim().replace(/[\s\u00a0\u202f']/g, '').replace(/^[A-Za-z$€£¥₹₦]+/, '');
  if (!/^-?\d[\d.,]*$/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    s = s.split(decimal === '.' ? ',' : '.').join('').replace(decimal, '.');
  } else if (lastComma >= 0) {
    s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ''); // nobody pays thousandths of a cent
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** "Sam", "Sam and Alex", "Sam, Alex and Kim" */
export const listOf = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(''));

/** "Sam and Alex each owe you R 100.00 now.", "Acme owes you R 75.00 and Bob R 112.50 now." Of a refund: "You owe Sam and Alex R 50.00 each now." */
export function owedText(shares, when = '') {
  const isEqual = shares.every(s => s.amount === shares[0].amount);
  if (shares[0].amount < 0) {
    const sum = s => money(-s.amount);
    return `You owe ${isEqual ? `${listOf(shares.map(s => s.person))} ${sum(shares[0])}${shares.length > 1 ? ' each' : ''}` : listOf(shares.map(s => `${s.person} ${sum(s)}`))}${when}.`;
  }
  const names = listOf(shares.map((s, i) => (isEqual ? s.person : `${s.person} ${i ? '' : 'owes you '}${money(s.amount)}`)));
  return `${names}${isEqual ? ` ${shares.length === 1 ? 'owes' : 'each owe'} you ${money(shares[0].amount)}` : ''}${when}.`;
}

export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const UNITS = { weekly: 'week', monthly: 'month', yearly: 'year' };

/** A single payment: one is left, and none came before it. */
export const isOnce = ({ remaining, lastPaidAt }) => remaining === 1 && !lastPaidAt;

/** "Every month", "Every 3 months", "Once" */
export const rhythm = ({ frequency, interval = 1, ...bill }) => (isOnce(bill) ? 'Once' : `Every ${interval > 1 ? `${interval} ${UNITS[frequency]}s` : UNITS[frequency]}`);

/** What saving an entry did to a bill. The answer of the server says so in `bill`. */
export function billText(bill) {
  if (!bill) return '';
  const name = `${bill.merchant} ${bill.type === 'income' ? 'income' : 'bill'}`;
  const next = `The next one is ${bill.type === 'income' ? 'expected' : 'due'} ${formatDay(bill.nextDue, { today: app.today })}.`;
  if (bill.part) return `${money(bill.part.toGo, bill.currency)} of your ${name} is still to pay.`;
  if (bill.finished) return `${bill.wasOnce ? `${bill.merchant} is off your list.` : `That was the last payment for ${bill.merchant}.`}${bill.tooMuch ? ` It is ${money(bill.tooMuch, bill.currency)} more than was left.` : ''}`;
  if (bill.isExtra) return `Your ${name} was already logged for this time, so this one is extra.`;
  return `Counts as your ${name}. ${next}${bill.planLeft ? ` ${money(bill.planLeft, bill.currency)} is left to pay, in ${plural(bill.remaining, 'payment')}.` : ''}`;
}

/** "about R 360" under an amount in another currency; nothing when it is the person's own. */
export function aboutHome({ currency, homeAmount }) {
  if (!currency || currency === app.currency || homeAmount === undefined || homeAmount === null) return null;
  return h('span', { class: 'small muted num', text: `about ${rands(homeAmount)}` });
}

/** Choices for a currency field: the person's own first. `extra` keeps a code that is not in the list. */
export function currencyOptions(extra) {
  return [...new Set([app.currency, extra, ...CURRENCIES].filter(Boolean))].map(c => [c, c === app.currency ? `${c} (yours)` : c]);
}
