// Exchange rates on the day of purchase, from the South African Reserve Bank
// where possible (via frankfurter.dev), with a second source as a backup.

import prisma from '../db.js';
import { settings } from '../config/settings.js';
import { addDays, todayIn } from '../utils/dates.js';

// Pegged one-to-one to the rand.
const RAND_AREA = new Set(['ZAR', 'NAD', 'LSL', 'SZL']);
const TIMEOUT_MS = 5000;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

async function fromFrankfurter(base, quote, date) {
  const url = `${settings.fxBase}/v2/rate/${base.toLowerCase()}/${quote.toLowerCase()}?date=${date}`;
  if (base === 'ZAR' || quote === 'ZAR') {
    const sarb = await getJson(`${url}&providers=sarb`).catch(() => null);
    if (sarb?.rate > 0) return sarb.rate;
  }
  return (await getJson(url)).rate;
}

async function fromCurrencyApi(base, quote, date) {
  const key = base.toLowerCase();
  const data = await getJson(`${settings.fxFallbackBase}/currency-api@${date}/v1/currencies/${key}.min.json`);
  return data[key]?.[quote.toLowerCase()];
}

/**
 * How many `quote` one `base` was worth on a day ("YYYY-MM-DD").
 * Returns null when no source has it, so the caller can flag the amount.
 */
export async function getRate(base, quote, date) {
  if (base === quote || (RAND_AREA.has(base) && RAND_AREA.has(quote))) return 1;
  const today = todayIn('UTC');
  const day = date > today ? today : date;

  const cached = await prisma.fxRate.findUnique({ where: { date_base_quote: { date: day, base, quote } } });
  if (cached) return cached.rate;

  for (const source of [fromFrankfurter, fromCurrencyApi]) {
    try {
      const rate = await source(base, quote, day);
      if (!(rate > 0)) continue;
      await prisma.fxRate.createMany({ data: [{ date: day, base, quote, rate }], skipDuplicates: true });
      return rate;
    } catch (err) {
      console.warn(`[FX] ${source.name} ${base}/${quote} ${day}: ${err.message}`);
    }
  }
  return null;
}

/**
 * A rate for looking ahead, such as next month's bills. One from the past week
 * is close enough, and an older one is better than none.
 */
export async function recentRate(base, quote) {
  const last = await prisma.fxRate.findFirst({ where: { base, quote }, orderBy: { date: 'desc' } });
  const today = todayIn('UTC');
  if (last && last.date >= addDays(today, -7)) return last.rate;
  return await getRate(base, quote, today) || last?.rate || null;
}
