// What people tell about their money without having bought anything: "my car loan is 200000", "my rent is 8500", "my net worth is 500000".
// Saved as an expense of today that would be far off. So it becomes the balance that it is, or they are asked. Several of these in
// one message are read in aboutMe.js.

import { isIncomeCategory, matchCategory } from '../config/categories.js';
import { findAccount, kindNamed, listAccounts } from '../services/accounts.js';
import { formatMoney } from '../utils/money.js';
import { IS_FIXED, LOAN_OF, OTHERS_EARN } from './aboutMe.js';
import { typed } from './amounts.js';
import { paidOrMonthly } from './bills.js';
import { clean } from './messages.js';
import { inSentence } from './names.js';
import { extractAmount } from './quickAdd.js';

const MAX_LENGTH = 200; // a fact is one short sentence
const ABOUT = '(?:(?:now|still|only|just|currently|about|around|roughly|almost|nearly|over|at)\\s+)*';
const SUM = '(\\S*\\d\\S*(?:\\s\\d{3}(?!\\d)(?:[.,]\\d{1,2})?)*(?:\\s+(?:rands?|bucks|k|mil|million|usd|eur|gbp|euros?|dollars?|pounds?))?)';
const NOW = '(?:\\s+(?:now|currently|already|at\\s+the\\s+moment))?';
const ON_DAY = "(?:\\s+(?:and\\s+)?(?:(?:it\\s+)?is\\s+|it'?s\\s+)?(?:(?:due|payable|paid)\\s+)?on\\s+(?:the\\s+)?(\\d{1,2}(?:st|nd|rd|th)))?";
const IS = '(?:is|are|=|costs?|(?:has\\s+|have\\s+)?(?:went|gone|goes|increased|dropped|came|come)\\s+(?:up\\s+|down\\s+)?to)';
const IT_IS = new RegExp(`^(?:(?:my|our|the)\\s+)*([^\\d]{2,40}?)\\s+${IS}\\s+${ABOUT}(worth\\s+)?${ABOUT}${SUM}${NOW}${ON_DAY}$`, 'i');
const NET_WORTH = new RegExp(`^(?:(?:my|our)\\s+)?net\\s?worth\\s+${SUM}$`, 'i');
const OVERDRAWN = new RegExp(`^(?:i|we)\\s+(?:still\\s+)?owe\\s+${SUM}\\s+(?:on|in)\\s+(?:my|the|our)\\s+overdraft$`, 'i');
const IN_DEBT = new RegExp(`^(?:i|we)\\s*(?:'m|'re|am|are|have)\\s+(?:${ABOUT}${SUM}\\s+in\\s+(?:the\\s+)?debt|(?:an?\\s+)?(?:total\\s+)?debts?\\s+of\\s+${ABOUT}${SUM})$`, 'i');

const NO_FACT = /^(?:it|that|this|these|those|they|he|she|there|what|how|who|which|where|when|why|if)\b|\b(?:claims?|refund|payout)$/i;
const IS_WORTH = /\b(?:worth|value|debts?|overdraft|unit\s+trusts?|shares|stocks|crypto|bitcoin|portfolio|(?:pension|provident|retirement)\s+fund)$/i;
const COMES_IN = /\b(?:pension|allowance|grant|sassa|stipend|bursary|annuity)\b/i;

const inFull = (ctx, { amount, currency }) => formatMoney(amount, currency || ctx.user.currency, { decimals: 0 });
const noPurchase = ctx => ctx.refuse('👍 Good to know. Nothing was bought, so I saved nothing.\n_I can keep track of what you have and what you still owe. Send for example *balance savings 20000*, *balance car loan 150000* or *I owe Sam 500*._');

const PAID = '(?:i )?(?:have )?(?:just |already )?paid(?: it)?(?: (?:already|today|now))?';
const MONTHLY = '(?:it )?(?:comes? )?(?:back )?(?:every|each|per|a) month|monthly|(?:it )?comes back';

/** "My car loan is 200000": still to pay, or paid? For one that they keep here, about what it was is what it is now. */
async function askAboutLoan(ctx, name, amount) {
  const known = findAccount(await listAccounts(ctx.user), name);
  const sum = typed(ctx, amount);
  if (known?.kind === 'loan' && !amount.currency && amount.amount >= Math.abs(known.current) / 2) return `balance ${name} ${sum}`;
  await ctx.refuse(`🤔 Is *${inFull(ctx, amount)}* what you still owe on your ${name}, or what you pay?`, [
    { id: `say:balance ${name} ${sum}`, title: '📄 I still owe it', also: '(?:i |we )?(?:still )?owed?(?: it| that)?|(?:it is )?the balance|still to pay' },
    { id: `say:bill ${name} ${sum} monthly`, title: '🔁 Every month', also: MONTHLY },
    { id: `say:paid ${name} ${sum}`, title: '✅ I paid it', also: PAID },
  ]);
  return true;
}

/**
 * @param {string} text - one sentence that is no command, correction or question
 * @returns {Promise<boolean|string>} a string is what to read in its place
 */
export async function tryFact(ctx, text) {
  if (text.length > MAX_LENGTH) return false;
  const said = clean(text);
  const [, loan, left] = said.match(LOAN_OF) || [];
  if (loan) return `balance ${loan} ${left}`;
  const [, below] = said.match(OVERDRAWN) || [];
  if (below) return `overdrawn by ${below}`;
  const [, earner] = said.match(OTHERS_EARN) || [];
  if (earner && !matchCategory(clean(earner), ctx.custom)) {
    const who = inSentence(clean(earner).replace(/['’]s?$/, ''));
    await ctx.refuse(`👍 Good to know. That is no money of yours, so I saved nothing.\n_Did you get some of it? Send for example *got 5000 from ${who}*._`);
    return true;
  }
  if (IN_DEBT.test(said) || NET_WORTH.test(said)) { await noPurchase(ctx); return true; }

  const [, what, isWorth, sum, day] = said.match(IT_IS) || [];
  const amount = sum && !NO_FACT.test(what) ? extractAmount(sum) : null;
  if (!amount || amount.rest) return false;
  const name = clean(what).toLowerCase();
  if (day) return IS_FIXED.test(name) || kindNamed(name) === 'loan' ? `bill ${name} ${typed(ctx, amount)} monthly on the ${day}` : false;
  const kind = kindNamed(name);
  if (kind === 'loan' && !isWorth) return askAboutLoan(ctx, name, amount);
  // "My wallet is 200" may be the wallet itself.
  if (kind === 'savings' || (kind === 'cash' && /\bcash\b/.test(name)) || /\bcredit\s?card$/.test(name)) return `balance ${name} ${typed(ctx, amount)}`;
  if (isWorth || IS_WORTH.test(name)) { await noPurchase(ctx); return true; }
  if (COMES_IN.test(name) && isIncomeCategory(matchCategory(name, ctx.custom, { income: true }))) {
    await ctx.refuse(`💰 Did you get the *${inFull(ctx, amount)}* now, or does it come every month?`, [
      { id: `log:${name} ${typed(ctx, amount)}`, title: '✅ I got it now', also: '(?:i )?(?:just |already )?(?:got|received) it(?: (?:now|today|already))?|now|today' },
      { id: `say:${name} ${typed(ctx, amount)} monthly`, title: '🔁 Every month', also: MONTHLY },
    ]);
    return true;
  }
  return IS_FIXED.test(name) ? paidOrMonthly(ctx, `${name} ${typed(ctx, amount)}`) : false;
}
