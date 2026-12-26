// Budgets, goals, debts and accounts are kept in someone's own currency, so
// "lent Sam $50" is converted before it is noted. An expense keeps both.

import { UserError } from '../utils/errors.js';
import { formatMoney, round2 } from '../utils/money.js';
import { recentRate } from '../services/fx.js';

/**
 * An amount from a command, in their own currency.
 * @param {{ user: Object }} ctx
 * @param {{ amount: number, currency?: string|null }} said - from extractAmount()
 * @returns {Promise<{ amount: number, note: string|null }>} `note` explains a conversion
 */
export async function inOwnMoney({ user }, { amount, currency }) {
  if (!currency || currency === user.currency) return { amount, note: null };
  const rate = await recentRate(currency, user.currency);
  if (!rate) throw new UserError(`I can't get the exchange rate for ${currency} right now. Please send the amount in ${user.currency}.`);
  const own = round2(amount * rate);
  return { amount: own, note: `_${formatMoney(amount, currency)} is about ${formatMoney(own, user.currency)} now._` };
}

/** How to type an amount again: "150", or "50 USD" when it is in another currency. */
export const typed = ({ user }, { amount, currency }) => (currency && currency !== user.currency ? `${amount} ${currency}` : String(amount));
