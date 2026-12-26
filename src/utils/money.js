// Money helpers. Amounts are plain numbers rounded to cents.

const SYMBOLS = {
  ZAR: 'R ', USD: '$', EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$', NZD: 'NZ$',
  JPY: '¥', CNY: 'CN¥', INR: '₹', BWP: 'P ', NAD: 'N$', LSL: 'M ', SZL: 'E ',
  MZN: 'MT ', ZMW: 'K ', KES: 'KSh ', NGN: '₦', CHF: 'CHF ', AED: 'AED ',
};

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function currencySymbol(currency) {
  const code = String(currency || 'ZAR').toUpperCase();
  return SYMBOLS[code] || `${code} `;
}

/** 1234.5 → "R 1,234.50" */
export function formatMoney(amount, currency = 'ZAR', { decimals = 2 } = {}) {
  const n = Number(amount) || 0;
  const text = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${n < 0 ? '-' : ''}${currencySymbol(currency)}${text}`;
}

/**
 * Turn a typed number into a Number. Handles the formats people use in South
 * Africa: "1 299,50", "1,299.50", "1299.5", "45,50", "2k", "1.5k".
 * Returns null when the text is not a number.
 *
 * `dotThousands` is for typed messages, where "8.500" means 8,500. A bank file
 * keeps the strict reading: there "1.250" is one rand and 25 cents.
 */
export function parseNumber(raw, { dotThousands = false } = {}) {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;

  let multiplier = 1;
  const suffix = s.match(/^(.*\d)\s*(k|m)$/);
  if (suffix) {
    multiplier = suffix[2] === 'k' ? 1_000 : 1_000_000;
    s = suffix[1];
  }

  s = s.replace(/[\s\u00a0\u202f']/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // Whichever comes last is the decimal mark; the other groups thousands.
    const decimal = lastDot > lastComma ? '.' : ',';
    const group = decimal === '.' ? ',' : '.';
    s = s.split(group).join('').replace(decimal, '.');
  } else if (lastComma >= 0) {
    // "1,299" groups thousands, "45,50" and "45,5" are decimals.
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(s) || (dotThousands && /^[1-9]\d{0,2}\.\d{3}$/.test(s))) {
    s = s.replace(/\./g, '');
  }

  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = Number(s) * multiplier;
  return Number.isFinite(value) ? round2(value) : null;
}
