// Short questions about one thing: "did Sam pay me back", "who paid the rent", "has the gym debit order gone off yet",
// "is Netflix cancelled", "did my salary come in". Nothing here changes what is stored.

import { matchCategory } from '../config/categories.js';
import { findMerchant } from '../config/merchants.js';
import { loadEntries } from '../services/analytics.js';
import { housematesOf, openWithAny } from '../services/debts.js';
import { memberName } from '../services/household.js';
import { formatMoney } from '../utils/money.js';
import { addDays, fromYmd, relativeDay } from '../utils/dates.js';
import { capital } from '../utils/text.js';
import { billCalled, billStatus } from './bills.js';
import { findNamed } from './entries.js';
import { clean, entryLine } from './messages.js';
import { monthlyKind } from './monthly.js';
import { PERSON, SUM, SUM_WORD, people } from './names.js';
import { howItStands } from './people.js';

const LONG_AGO = 100; // days
const LEAD = /^(?:(?:for|the|my|our)\s+)+/i;
const WHEN = '(?:\\s+(?:yet|already|now|today|again|this\\s+(?:week|month)|last\\s+(?:week|month|time)))*';
const TAIL = new RegExp(`(?:\\s+(?:debit\\s+order|payment|bill|subscription|membership))?${WHEN}$`, 'i');
const nameIn = said => clean(said).replace(LEAD, '').replace(TAIL, '').trim();
const IS_PAY = /^(?:salary|pay|wages?|paycheck|pay\s?check)$/i;

/** "Did the rent go off", "who paid for dinner": the bill on the list, or the last time it was logged. */
async function lastPaid(ctx, said) {
  const name = nameIn(said);
  if (!/\p{L}{2}/u.test(name)) return false;
  const start = fromYmd(addDays(ctx.today, -LONG_AGO));
  const [among, housemates] = await Promise.all([loadEntries(ctx.user, { start }, { take: 500, withNotes: true }), housematesOf(ctx.user)]);
  const { entry } = await findNamed(ctx, { name, date: null, amount: null }, { among }) || {};
  const mate = entry && housemates.find(m => m.id === entry.userId);
  // The bills are their own. What somebody else at home paid is not on them.
  const byAnother = bill => (mate && (!bill.lastPaidAt || entry.date >= bill.lastPaidAt)
    ? `👪 *${memberName(mate)}* logged *${entry.merchant}*, ${formatMoney(entry.total, entry.currency)}, ${relativeDay(entry.date, ctx.today, { inline: true })}.` : '');
  if (await billStatus(ctx, name, byAnother) !== false) return true;
  if (entry) return ctx.reply(`${entryLine(entry, ctx.user, ctx.today, ctx.custom)}${mate ? `\n*${memberName(mate)}* logged that.` : housemates.length ? '\nYou logged that.' : ''}`);
  return IS_PAY.test(name) ? ctx.reply('💼 I have no salary from the last months. When it is in, send it like *salary 24500*.') : false;
}

/** "Did Mpho pay the rent". What they owe for it comes first. */
async function paidFor(ctx, person, thing) {
  const [open, ...others] = await openWithAny(ctx.user, person);
  const about = nameIn(thing).toLowerCase();
  if (open && !others.length && open.entries.some(e => e.note?.toLowerCase().includes(about))) return howItStands(ctx, person);
  return lastPaid(ctx, thing);
}

/** "Is Netflix cancelled", "did I cancel the gym" */
async function isStillOn(ctx, said) {
  const name = nameIn(said);
  const bill = await billCalled(ctx.user, name).catch(() => null);
  if (!bill) return monthlyKind(name) === 'bill' || matchCategory(name) === 'subscriptions' ? ctx.reply(`👍 *${findMerchant(name)?.name || capital(name)}* is not on your list of bills, so I don't expect it.`) : false;
  return ctx.reply(`🔁 *${bill.merchant}* is still on your list: ${formatMoney(bill.amount, bill.currency)}, next due ${relativeDay(bill.nextDue, ctx.today, { inline: true })}.`, [{ id: `cmd:stop ${bill.merchant}`.slice(0, 200), title: '🛑 Stop it' }]);
}

const THING = "((?:(?:the|my|our)\\s+)?(?!(?:i|we|you|he|she|they|it|that|this)\\b)[^?\\d]{2,40}?)";
const EVER = '(?:(?:still|already|ever|actually|finally|even|just|all|both|going\\s+to|supposed\\s+to)\\s+)*';
const SOME = SUM.replace('(', '(?:');
const PAYS = '(?:pay(?:ing)?|paid|repaid|repay|give|given|gave|giving|sen[dt]|sending|return(?:ed|ing)?|settled?|settling|transfer(?:red|ring)?|refund(?:ed|ing)?|reimbursed?)';
// Words behind "did Sam pay" that name no thing.
const HIS = `(?:me|us|back|it|off|up|for|his|her|their|the|my|our|half|share|part|portion|money|debts?|loan|cash|yet|already|now|all|everything|rest|in|full|of|that|today|tomorrow|soon|${SUM_WORD})`;
const NOT_MONEY = `(?!${HIS}(?:\\s+${HIS})*\\??$)`;
const BY = '(?:\\s+(?:on|by|before|this|next)\\s+[^?]{3,20})?\\??';

export const LOOK_UPS = [
  [new RegExp(`^(?:did|has|have|is|are|was|were)\\s+${THING}\\s+${EVER}(?:(?:get|got|been)\\s+)?(?:(?:go|gone|come|came|taken|deducted|debited|paid)(?:\\s+(?:off|out|through|in))?|(?:off|out|in))${WHEN}\\??$`, 'i'), (ctx, m) => lastPaid(ctx, m[1])],
  [/^(?:did|have|has)\s+(?:i|we)\s+(?:(?:already|just)\s+)*(?:get|got|been|receive|received)\s+(?:(?:my|our)\s+(?:salary|pay|wages?)|paid)(?:\s+(?:yet|already|now|today|this\s+(?:week|month)))*\??$/i, ctx => lastPaid(ctx, 'salary')],
  [new RegExp(`^(?:is|are|was|has)\\s+${THING}\\s+(?:(?:been|already|still)\\s+)*(?:cancell?ed|stopped|active|running|on(?:\\s+(?:my|the)\\s+list)?)${WHEN}\\??$`, 'i'), (ctx, m) => isStillOn(ctx, m[1])],
  [new RegExp(`^(?:did|have|has)\\s+(?:i|we)\\s+${EVER}(?:cancel(?:l?ed)?|stop(?:ped)?)\\s+${THING}\\??$`, 'i'), (ctx, m) => isStillOn(ctx, m[1])],
  // "Was the coffee 45", "did I pay 45 for coffee", "is rent 8500 due on friday"
  [new RegExp(`^(?:is|are|was|were)\\s+${THING}\\s+${SOME}(?:\\s+(?:due|paid)(?:\\s+[^?]{2,30})?)?\\??$`, 'i'), (ctx, m) => lastPaid(ctx, m[1])],
  [new RegExp(`^did\\s+(?:i|we)\\s+(?:pay|spend)\\s+${SOME}\\s+(?:for|on)\\s+${THING}\\??$`, 'i'), (ctx, m) => lastPaid(ctx, m[1])],
  [new RegExp(`^(?:is|are)\\s+${THING}\\s+due(?:\\s+[^?]{2,30})?\\??$`, 'i'), (ctx, m) => billStatus(ctx, nameIn(m[1]))],
  [new RegExp(`^who\\s+(?:has\\s+)?(?:last\\s+)?(?:paid|pays|bought|covered|settled|logged)\\s+(?:for\\s+)?${NOT_MONEY}${THING}\\??$`, 'i'), (ctx, m) => lastPaid(ctx, m[1])],
  people(`(?:did|has|have)\\s+${PERSON}\\s+${EVER}(?:pay|paid|cover(?:ed)?|settled?|log(?:ged)?|buy|bought|get|got|order(?:ed)?)\\s+(?:for\\s+)?${NOT_MONEY}([^?\\d]{2,40}?)\\??`, (ctx, m) => paidFor(ctx, m[1], m[2])),
  // "Has Sam paid me back yet", "did Sam pay his half", "when is Sam paying me back", "Sam paid me back?"
  people(`(?:did|has|have|is|will|does|would|can|must|should|when\\s+(?:did|is|will|does))\\s+${PERSON}\\s+${EVER}${PAYS}(?:\\s+${HIS})*${BY}`, (ctx, m) => howItStands(ctx, m[1])),
  people(`${PERSON}\\s+(?:has\\s+)?paid(?:\\s+(?:me|us|back|it|his|her|their|half|share|yet|already))*\\s*\\?`, (ctx, m) => howItStands(ctx, m[1])),
  [/^([^?\d]{2,40}?)\s+(?:been\s+)?paid(?:\s+(?:yet|already))?\s*\?$/i, (ctx, m) => lastPaid(ctx, m[1])],
  people(`(?:did|have)\\s+(?:i|we)\\s+${EVER}${PAYS}\\s+${PERSON}(?:\\s+${HIS})*\\??`, (ctx, m) => howItStands(ctx, m[1])),
  people(`(?:should|must|do)\\s+(?:i|we)\\s+(?:(?:still|have\\s+to|need\\s+to)\\s+)*(?:pay|give|send)\\s+${PERSON}(?:\\s+${HIS})*${BY}`, (ctx, m) => howItStands(ctx, m[1])),
  people(`did\\s+(?:i|we)\\s+(?:lend|give|borrow)\\s+(?:${SOME}\\s+(?:from|to)\\s+)?${PERSON}(?:\\s+(?:${SOME}|money|anything))?\\??`, (ctx, m) => howItStands(ctx, m[1])),
  people(`did\\s+${PERSON}\\s+(?:lend|borrow)(?:\\s+(?:me|us|from|${SUM_WORD}|money|anything))*\\??`, (ctx, m) => howItStands(ctx, m[1])),
  // "Does Sam owe me anything", "is Sam paid up", "am I square with Sam", "are Sam and I even"
  people(`(?:does|do|did)\\s+${PERSON}\\s+(?:still\\s+)?owe\\s+(?:me|us)(?:\\s+(?:anything|something|money|cash|still|half|${SUM_WORD}))+\\??`, (ctx, m) => howItStands(ctx, m[1])),
  people(`(?:is|are)\\s+${PERSON}\\s+(?:all\\s+)?(?:paid\\s+up|settled(?:\\s+up)?|square|even|done(?:\\s+paying)?)(?:\\s+with\\s+(?:me|us))?\\??`, (ctx, m) => howItStands(ctx, m[1])),
  people(`(?:am|are)\\s+(?:i|we)\\s+(?:(?:all|now)\\s+)*(?:square|even|settled(?:\\s+up)?|straight|good|ok(?:ay)?)\\s+with\\s+${PERSON}\\??`, (ctx, m) => howItStands(ctx, m[1])),
  people(`are\\s+${PERSON}\\s+and\\s+(?:i|me)\\s+(?:(?:all|now)\\s+)*(?:square|even|settled(?:\\s+up)?|straight)\\??`, (ctx, m) => howItStands(ctx, m[1])),
];
