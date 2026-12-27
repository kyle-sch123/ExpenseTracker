// "No budgets yet. Set one like this: *budget groceries 3000*." Then somebody sends "groceries 4000", without the word "budget".
// What such a short form stands for depends on the answer before it, which leaves a note about that (ctx.invite). It is good for
// one message. Nothing here looks in the database.

import { MONTHS } from '../utils/dates.js';
import { ABOUT, SUM, itemsOf, whoAndSum } from './headings.js';
import { isFixed, monthlyKind } from './monthly.js';
import { payOnDay } from './payday.js';
import { valueOf } from './plainNumbers.js';

const PER = '(?:\\s+(?:(?:a|per|each|every)\\s+(?:week|month|year)|weekly|monthly|yearly))?';
const ONLY_SUM = new RegExp(`^(?:(?:it(?:'s|\\s+is)|that(?:'s|\\s+is)|make\\s+it|set\\s+it\\s+(?:to|at)|(?:i|we)\\s+(?:get|earn|have))\\s+)?${ABOUT}(${SUM})(?:\\s+rands?)?(${PER})[\\s.!]*$`, 'i');
const SUM_ON_A_DAY = new RegExp(`^${ABOUT}(${SUM})(?:\\s+(?:monthly|(?:a|per|each|every)\\s+month))?\\s+(on\\s+(?:the\\s+)?\\S.*|every\\s+\\S.*)$`, 'i');
const HAPPENED = /\b(?:bought|paid|spent|got|had|was|were|cost|today|yesterday|vandag|gister|gekoop|betaal)\b/i;
const BY = new RegExp(`^${ABOUT}(${SUM})\\s+((?:by|before|until|till?|for)\\s+(?:the\\s+)?(?:(?:end\\s+of|next|mid)\\s+)*(?:\\d{1,2}\\s+)?(?:${MONTHS.map(m => `${m.slice(0, 3)}[a-z]*`).join('|')}|year|month|christmas|easter)\\b.*)$`, 'i');
// "Set my food budget to 4000" says by itself what it is.
const SAYS_ITSELF = /\b(?:set|change|make|add|delete|remove|cancel\w*|stop|skip|show|budgets?|limits?|goals?|bills?|remind|how|what|when|who|which|where|why|undo|move[ds]?|transfer\w*|owes?|lent|borrow\w*|must|should|(?:have|need)\s+to|pay(?:ing)?)\b/i;
const NTH = /^(?:(?:due\s+)?on\s+)?the\s+(\d{1,2}(?:st|nd|rd|th))$/i;
const LATER = /^(?:(?:due\s+)?(?:on|by|before)\s+)?(?:(?:next|this)\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|week)$/i;

const sumOnly = text => { const [, sum, per = ''] = text.match(ONLY_SUM) || []; return sum ? `${sum.trim()}${per}` : null; };

/** "Groceries 4000, petrol 1500 a month": [{ name, sum, value, rest }]. Null when one of them has no name or no amount. */
function things(text) {
  if (HAPPENED.test(text) || SAYS_ITSELF.test(text)) return null;
  const list = itemsOf(text).map(item => {
    const [name, said] = whoAndSum(item) || [];
    const [, sum, rest] = said?.match(new RegExp(`^(${SUM})\\s*(.*)$`, 'i')) || [];
    return sum ? { name: name.replace(/^(?:for|my|our|the)\s+|\s+(?:is|are)$/gi, ''), sum: sum.trim(), value: valueOf(sum), rest: rest.replace(/[\s.!]+$/, '') } : null;
  });
  return list.length && list.every(Boolean) ? list : null;
}
const isPer = rest => new RegExp(`^${PER.slice(3, -2)}$`, 'i').test(` ${rest}`);
// What people choose themselves is a round number. "Lunch 85" was bought.
const isRound = value => value >= 100 && value % 50 === 0;
const eachMonth = list => `per month? ${list.map(({ name, sum }) => `${name} ${sum}`).join('; ')}`;

const INVITED = {
  /** @param {{ name?: string }} about - name: of the category that has none yet */
  budget({ name }, text) {
    const sum = name && sumOnly(text);
    if (sum) return `budget ${name} ${sum}`;
    const list = things(text);
    if (!list) return null;
    if (list.every(one => /^total$/i.test(one.name) || (monthlyKind(one.name) && isPer(one.rest)))) return `budget ${list.map(one => `${one.name} ${one.sum} ${one.rest}`.trim()).join(', ')}`;
    return list.every(one => !one.rest && monthlyKind(one.name)) && list.some(one => isRound(one.value)) ? eachMonth(list) : null;
  },

  bill(_, text) {
    const list = things(text);
    if (!list) return null;
    if (list.every(one => !one.rest)) return list.every(one => monthlyKind(one.name) === 'bill') ? eachMonth(list) : null;
    const lines = list.map(({ name, sum, rest }) => {
      const [, day] = rest.match(NTH) || [];
      if (day && isFixed(name)) return `bill ${name} ${sum} monthly on the ${day}`;
      return day || LATER.test(rest) ? `remind me to pay ${name} ${sum} ${rest}` : null;
    });
    return lines.every(Boolean) ? lines.join('\n') : null;
  },

  /** @param {{ name?: string, by?: string }} about - what they save for, and "by december" */
  goal({ name, by: until = '' }, text) {
    const [, sum, by] = text.match(BY) || [];
    if (name) return sum || sumOnly(text) ? `goal ${name} ${sum ? `${sum.trim()} ${by}` : `${sumOnly(text)} ${until}`}`.trim() : null;
    const [what, said] = (!HAPPENED.test(text) && !SAYS_ITSELF.test(text) && whoAndSum(text)) || [];
    if (!what || itemsOf(text).length > 1) return null;
    if (BY.test(said)) return `goal ${what} ${said}`;
    return sumOnly(said) && valueOf(said) >= 1000 ? `goal? ${what} ${said}` : null;
  },

  income(_, text) {
    const [, sum, day] = text.match(SUM_ON_A_DAY) || [];
    if (sum) return payOnDay(`my salary is ${sum.trim()} ${day}`);
    return sumOnly(text) ? `my income is ${sumOnly(text)}` : null;
  },

  /** @param {{ name?: string }} about - name: of the account that they asked about */
  balance: ({ name }, text) => (sumOnly(text) ? `balance ${name ? `${name} ` : ''}${sumOnly(text)}` : null),
};

/**
 * @param {{ kind: string, name?: string }} about - what the answer before it asked for
 * @returns {string|null} the message to read in its place. Null when it is about something else
 */
export const readInvited = ({ kind, ...about }, text) => INVITED[kind]?.(about, text) || null;
