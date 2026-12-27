// What people tell about their money without having bought anything: "my car loan is 200000", "my rent is 8500", "my net worth is 500000".
// Saved as an expense of today that would be far off. So it becomes the balance that it is, or they are asked. Several of these in
// one message are read in aboutMe.js.

import { isIncomeCategory, matchCategory } from '../config/categories.js';
import { accountKey, findMerchant } from '../config/merchants.js';
import { findAccount, kindNamed, listAccounts } from '../services/accounts.js';
import { listRecurring } from '../services/recurring.js';
import { formatMoney } from '../utils/money.js';
import { OTHERS_EARN, loanIn } from './aboutMe.js';
import { typed } from './amounts.js';
import { EACH_MONTH, PAID_IT, onADay, paidOn } from './answers.js';
import { paidOrMonthly } from './bills.js';
import { clean } from './messages.js';
import { ALWAYS_THE_SAME, isFixed } from './monthly.js';
import { inSentence } from './names.js';
import { accountAt, payingOff, storeOf } from './owed.js';
import { extractAmount } from './quickAdd.js';

const MAX_LENGTH = 200; // a fact is one short sentence
const ABOUT = '(?:(?:now|still|only|just|currently|about|around|roughly|almost|nearly|over|at)\\s+)*';
const SUM = '(\\S*\\d\\S*(?:\\s\\d{3}(?!\\d)(?:[.,]\\d{1,2})?)*(?:\\s+(?:rands?|bucks|k|mil|million|usd|eur|gbp|euros?|dollars?|pounds?))?)';
const NOW = '(?:\\s+(?:now|currently|already|at\\s+the\\s+moment|this\\s+(?:month|year)|in\\s+total|all\\s?together|together))?';
const ON_DAY = "(?:\\s+(?:and\\s+)?(?:(?:it\\s+)?is\\s+|it'?s\\s+)?(?:(?:due|payable|paid)\\s+)?on\\s+(?:the\\s+)?(\\d{1,2}(?:st|nd|rd|th)))?";
const IS = '(?:is|are|=|costs?|(?:has\\s+|have\\s+)?(?:went|gone|goes|increased|dropped|came|come)\\s+(?:up\\s+|down\\s+)?to)';
const IT_IS = new RegExp(`^(?:(?:my|our|the)\\s+)*([^\\d]{2,40}?)\\s+${IS}\\s+${ABOUT}(worth\\s+)?${ABOUT}${SUM}${NOW}${ON_DAY}$`, 'i');
const NET_WORTH = new RegExp(`^(?:(?:my|our)\\s+)?net\\s?worth\\s+${SUM}$`, 'i');
const OVERDRAWN = new RegExp(`^(?:i|we)\\s+(?:still\\s+)?owe\\s+${SUM}\\s+(?:on|in)\\s+(?:my|the|our)\\s+overdraft$`, 'i');
const IN_DEBT = new RegExp(`^(?:i|we)\\s*(?:'m|'re|am|are|have)\\s+(?:${ABOUT}${SUM}\\s+in\\s+(?:the\\s+)?debt|(?:an?\\s+)?(?:total\\s+)?debts?\\s+of\\s+${ABOUT}${SUM})$`, 'i');

const LARGE_LOAN = new RegExp(`^(?!(?:i|we|paid|pay|bought|got|settled|applied)\\s)(?:(?:my|our|the)\\s+)*([^\\d]{2,30}\\b(?:loan|bond|mortgage))\\s+${SUM}$`, 'i');
// "Edgars account 1850" and "fnb 18400": what is there, or what was paid?
const AT_A_STORE = new RegExp(`^(?:(?:my|our|the)\\s+)*([^\\d]{2,30}\\s(?:account|card))\\s+${SUM}$`, 'i');
const PAID_THERE = new RegExp(`^(?:(?:my|our|the)\\s+)*([^\\d]{2,30}?)(?:\\s+(?:account|card))?\\s+(?:(?:re)?payment|instal+ment)\\s+(?:of\\s+)?${SUM}$`, 'i');
const IN_A_BANK = new RegExp(`^(?:(?:my|our|the)\\s+)*((?:fnb|absa|capitec|nedbank|standard\\s+bank|tyme\\s?bank|investec|discovery\\s+bank|bank\\s+zero|bank)(?:\\s+(?:bank|account|acc))*)\\s+${SUM}$`, 'i');
const EVERYTHING = /^(?:(?:total|monthly|average|usual|normal|living|household)\s+)*(?:expenses|spending|costs|outgoings)$/i;

const NO_FACT = /^(?:it|that|this|these|those|they|he|she|there|what|how|who|which|where|when|why|if)\b|\b(?:claims?|refund|payout)$/i;
const IS_WORTH = /\b(?:worth|value|debts?|overdraft|unit\s+trusts?|shares|stocks|crypto|bitcoin|portfolio|(?:pension|provident|retirement)\s+fund)$/i;
const COMES_IN = /\b(?:pension|allowance|grant|sassa|stipend|bursary|annuity)\b/i;

const inFull = (ctx, { amount, currency }) => formatMoney(amount, currency || ctx.user.currency, { decimals: 0 });
const noPurchase = ctx => ctx.refuse('👍 Good to know. Nothing was bought, so I saved nothing.\n_I can keep track of what you have and what you still owe. Send for example *balance savings 20000*, *balance car loan 150000* or *I owe Sam 500*._');

const A_LOT = 50_000; // nobody pays that much each month
const PAY_EACH_MONTH = '(?:(?:(?:i|we)\\s+)?(?:still\\s+)?owe\\s+(?:it|that)[\\s,.]+(?:and\\s+)?)?(?:(?:(?:i|we)\\s+)?pay\\s+(?:(?:about|around)\\s+)?|(?:it\\s+is|it\'?s)\\s+)?(\\S*\\d\\S*(?:\\s\\d{3}(?!\\d))*)(?:\\s+(?:a|per|each|every)\\s+month|\\s+monthly|\\s?p\\.?m\\.?)(?:\\s+(?:on|for|off)\\s+(?:it|that))?';

/** "My car loan is 200000": still to pay, or paid? For one that they keep here, about what it was is what it is now. */
async function askAboutLoan(ctx, name, amount) {
  const store = storeOf(name);
  const known = findAccount(await listAccounts(ctx.user), name);
  const sum = typed(ctx, amount);
  if (known?.kind === 'loan' && !amount.currency && amount.amount >= Math.abs(known.current) / 2) return `balance ${name} ${sum}`;
  const owe = store ? `i still owe ${store} ${sum}` : `balance ${name} ${sum}`;
  const monthly = `bill ${name} ${sum} monthly`;
  const isMonthly = amount.amount < A_LOT;
  await ctx.refuse(`🤔 Is *${inFull(ctx, amount)}* what you still owe on your ${name}, or what you pay?`, [
    { id: `say:${owe}`, title: '📄 I still owe it', also: '(?:(?:yes|no) )?(?:(?:it|that|this) is )?(?:what )?(?:i |we )?(?:still )?owed?(?: it| that)?|(?:it is )?the balance|(?:what is )?still to pay' },
    ...(isMonthly ? [{ id: `say:${monthly}`, title: '🔁 Every month', also: EACH_MONTH }] : []),
    { id: `say:paid ${store || name} ${sum}`, title: '✅ I paid it', also: PAID_IT },
  ], { typed: [isMonthly ? onADay(monthly) : { id: `say:bill ${name} monthly`, also: EACH_MONTH }, paidOn([`paid ${name} ${sum}`]), { id: `say:${payingOff(name, sum, '%s').join('\n')}`, fill: PAY_EACH_MONTH }] });
  return true;
}

/** Whether that must be what they paid: about what they pay on this account each month, or far less than they owe there. */
async function isInstalment(ctx, name, { amount }) {
  const bill = (await listRecurring(ctx.user)).find(b => b.type === 'expense' && accountKey(b.merchant) === accountKey(name));
  const known = findAccount(await listAccounts(ctx.user), name);
  return amount <= (bill?.amount || 0) * 1.5 || amount < -(known?.current || 0) / 2;
}

/** "FNB 18400", "bank 12000": in the account, or bank charges? */
async function askWhatIsThere(ctx, said, amount) {
  const name = said.replace(/\s+acc(?:ount)?$/, '');
  const [account, which] = name === 'bank' ? ['bank', ''] : [`${name.toUpperCase()} account`, `${name} `];
  await ctx.refuse(`🤔 Is *${inFull(ctx, amount)}* what is in your ${account}, or what you paid?`, [
    { id: `say:balance ${which}${typed(ctx, amount)}`, title: '🏦 It is in there', also: '(?:(?:it|that) is )?(?:(?:what is )?in (?:there|it|my account|the account)|(?:the|my) balance|balance|what i have)' },
    { id: `log:${which}bank charges ${typed(ctx, amount)}`, title: '💸 I paid it', also: PAID_IT },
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
  const loan = loanIn(said);
  if (loan) return loan;
  const [, below] = said.match(OVERDRAWN) || [];
  if (below) return `overdrawn by ${below}`;
  const [, earner] = said.match(OTHERS_EARN) || [];
  if (earner && !matchCategory(clean(earner), ctx.custom)) {
    const who = inSentence(clean(earner).replace(/['’]s?$/, ''));
    await ctx.refuse(`👍 Good to know. That is no money of yours, so I saved nothing.\n_Did you get some of it? Send for example *got 5000 from ${who}*._`);
    return true;
  }
  if (IN_DEBT.test(said) || NET_WORTH.test(said)) { await noPurchase(ctx); return true; }
  // "Capitec loan 50000": that much is no payment of a month.
  const [, owedOn, owed] = said.match(LARGE_LOAN) || [];
  const large = owed && extractAmount(owed);
  if (large && !large.rest && large.amount >= A_LOT) return askAboutLoan(ctx, clean(owedOn).toLowerCase(), large);

  const [, store, storeSum] = said.match(AT_A_STORE) || [];
  const atStore = storeSum && storeOf(store) && extractAmount(storeSum);
  if (atStore && !atStore.rest && /^(?:re-?)?paid\s/i.test(store)) return `paid ${accountAt(store.replace(/^\S+\s+/, '')).replace(/ account$/i, '').toLowerCase()} ${typed(ctx, atStore)}`; // "paid my Edgars account 250"
  if (atStore && !atStore.rest) return await isInstalment(ctx, store, atStore) ? `paid ${clean(store).toLowerCase()} ${typed(ctx, atStore)}` : askAboutLoan(ctx, clean(store).toLowerCase(), atStore);
  // "Edgars instalment 250" goes off what they owe there.
  const [, payee, paid] = said.match(PAID_THERE) || [];
  if (payee && accountAt(payee) && findAccount(ctx.accounts, accountAt(payee))) return `paid ${accountAt(payee).toLowerCase()} ${paid}`;
  const [, bank, bankSum] = said.match(IN_A_BANK) || [];
  const inBank = bankSum && extractAmount(bankSum);
  if (inBank && !inBank.rest) return askWhatIsThere(ctx, clean(bank).toLowerCase(), inBank);

  const [, what, isWorth, sum, day] = said.match(IT_IS) || [];
  const amount = sum && !NO_FACT.test(what) ? extractAmount(sum) : null;
  if (!amount || amount.rest) return false;
  const name = clean(what).toLowerCase();
  if (day) return isFixed(name) ? `bill ${name} ${typed(ctx, amount)} monthly on the ${day}` : false;
  const kind = kindNamed(name);
  if ((kind === 'loan' || storeOf(name)) && !isWorth) return askAboutLoan(ctx, name, amount);
  if (/^(?:bank\s+)?account$/.test(name) || (kind === 'bank' && /\baccount$/.test(name))) return `balance ${name === 'account' ? '' : `${name} `}${typed(ctx, amount)}`;
  // "My wallet is 200" may be the wallet itself.
  const isFund = /\bfund$/.test(name) && !IS_WORTH.test(name) && !isFixed(name);
  if (kind === 'savings' || isFund || (kind === 'cash' && /\bcash\b/.test(name)) || /\bcredit\s?card$/.test(name)) return `balance ${isFund && !kind ? `${name} savings` : name} ${typed(ctx, amount)}`;
  if (isWorth || IS_WORTH.test(name)) { await noPurchase(ctx); return true; }
  if (COMES_IN.test(name) && isIncomeCategory(matchCategory(name, ctx.custom, { income: true }))) {
    await ctx.refuse(`💰 Did you get the *${inFull(ctx, amount)}* now, or does it come every month?`, [
      { id: `log:${name} ${typed(ctx, amount)}`, title: '✅ I got it now', also: '(?:i )?(?:just |already )?(?:got|received) it(?: (?:now|today|already))?|now|today' },
      { id: `say:${name} ${typed(ctx, amount)} monthly`, title: '🔁 Every month', also: EACH_MONTH },
    ], { typed: [onADay(`${name} ${typed(ctx, amount)} monthly`)] });
    return true;
  }
  if (EVERYTHING.test(name)) return `i spend ${typed(ctx, amount)} a month`;
  // "My Vodacom account is 900", "my salary went up to 27500"
  const isMonthly = isFixed(name, amount.amount) || ALWAYS_THE_SAME.has(findMerchant(name.replace(/\s+account$/, ''), { isName: true })?.category);
  if (/^(?:salary|income|pay|wages?)$/.test(name) && amount.amount !== ctx.user.monthlyIncome) return `my ${name} is ${typed(ctx, amount)}`;
  return isMonthly ? paidOrMonthly(ctx, `${name} ${typed(ctx, amount)}`) : false;
}
