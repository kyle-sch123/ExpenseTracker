// Money and small wording helpers. Money is written the way the bot writes it: "R 1,234.50".

import { h } from './dom.js';
import { app } from './store.js';

const SYMBOLS = {
  ZAR: 'R ', USD: '$', EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$', NZD: 'NZ$',
  JPY: '¥', CNY: 'CN¥', INR: '₹', BWP: 'P ', NAD: 'N$', LSL: 'M ', SZL: 'E ',
  MZN: 'MT ', ZMW: 'K ', KES: 'KSh ', NGN: '₦', CHF: 'CHF ', AED: 'AED ',
};
export const CURRENCIES = Object.keys(SYMBOLS);

export const symbol = (currency = app.currency) => SYMBOLS[String(currency || 'ZAR').toUpperCase()] || `${String(currency).toUpperCase()} `;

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

/** What someone typed as an amount: "1 299,50", "1,299.50", "45,5". Returns null when it is not a number. */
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
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "about R 360" under an amount in another currency; nothing when it is the person's own. */
export function aboutHome({ currency, homeAmount }) {
  if (!currency || currency === app.currency || homeAmount === undefined || homeAmount === null) return null;
  return h('span', { class: 'small muted num', text: `about ${rands(homeAmount)}` });
}

/** Choices for a currency field: the person's own first. `extra` keeps a code that is not in the list. */
export function currencyOptions(extra) {
  return [...new Set([app.currency, extra, ...CURRENCIES].filter(Boolean))].map(c => [c, c === app.currency ? `${c} (yours)` : c]);
}
