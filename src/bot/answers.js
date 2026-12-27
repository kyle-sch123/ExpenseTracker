// Answers that are typed where a button could be tapped: "yes please", "half each",
// "my own money". Pure functions.

const POLITE = '(?:please|pls|plz|thanks|thank\\s+you|asb|dankie|sure)';
const FIRST = '(?:(?:oh|oops|sorry|actually|hmm+|um+|well)[\\s,]+)*';
const YES = '(?:yes|yep|yeah|yup|yip|ya|ja|yebo|sure|ok(?:ay)?|k|correct|of\\s+course|please\\s+do|go\\s+ahead|do\\s+(?:it|so|that)|i\\s+did|(?:i\\s+)?got\\s+(?:it|that)|(?:it\\s+is|that\\s+is|it\'?s|that\'?s)\\s+(?:right|correct|true)|👍|✅)';
const NO = "(?:no|nope|nah|nee|not\\s+(?:yet|really|now)|i\\s+(?:did\\s*n'?t|did\\s+not)|do\\s*n'?t|do\\s+not|never\\s?mind|cancel|(?:leave|keep)\\s+(?:it|that|them)|wait|hold\\s+on|👎|❌)";
export const IS_YES = new RegExp(`^${FIRST}${YES}(?:[\\s,]+(?:${YES}|${POLITE}))*[.!]*$`, 'iu');
export const IS_NO = new RegExp(`^${FIRST}${NO}(?:[\\s,]+(?:${NO}|${POLITE}))*[.!]*$`, 'iu');

// Also said to say that something was read.
export const IS_OK = /^(?:ok(?:ay)?|k|sure|👍)/iu;

// What people type for the buttons "every month" and "I paid it", as `also`.
const A_MONTH = '(?:(?:every|each|per|a|elke) (?:month|maand)|monthly|maandeliks|recurring)';
export const EACH_MONTH = `(?:(?:(?:yes|ja|no|nope) )?(?:(?:it|they|that|this|these) )?(?:(?:is|are) )?(?:(?:all|both) )?(?:comes? )?(?:back )?(?:(?:for|in) )?${A_MONTH}`
  + `|(?:(?:yes|ja|no|nope) )?(?:(?:it|that|this) is )?(?:what )?(?:i|we) (?:(?:have to|must|always) )?pay(?: (?:it|that|this|them|these|for (?:it|that|them)))? ${A_MONTH}`
  + '|(?:(?:it|they|both) )?comes? back|(?:(?:it|that) is )?(?:an? )?(?:(?:fixed |monthly )?bill|debit order|subscription|fixed(?: (?:cost|expense|price))?)|(?:(?:they|these) are )?(?:(?:fixed |monthly )?bills|debit orders|subscriptions))';
export const PAID_IT = '(?:(?:yes|ja|no|nope) )?(?:(?:i|we) )?(?:have )?(?:(?:just|already) )?(?:paid|bought|got)(?: (?:it|them|that|this|these|for it|for them))?(?: (?:all|both))?(?: (?:already|today|now|just now))?';
const NTH = '\\d{1,2}(?:st|nd|rd|th)';
const DAY = `(?:yesterday|last\\s+night|(?:(?:on|last)\\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:on\\s+)?(?:the\\s+)?${NTH})`;
const WAY = '(?:(?:(?:by|with|in|via|on)\\s+)?(?:my\\s+)?(?:(?:credit|debit)\\s+card|card|cash|eft))';
/** "Every month on the 1st": the same as the button that says "monthly", with that day. */
export const onADay = say => ({ id: `say:${say.replace(/monthly$/gm, 'monthly on the %s')}`, fill: `(?:${EACH_MONTH}\\s+)?(?:on\\s+)?(?:the\\s+)?(${NTH})`.replace(/ /g, '\\s+') });
/** "I paid it yesterday", "paid by card": the same as the button that says it was paid, and when or how. @param {string[]} list - what was paid */
export const paidOn = list => ({ id: `log:${list.map(one => `${one} %s`).join('\n')}`, fill: `${PAID_IT}\\s+(${DAY}(?:\\s+${WAY})?|${WAY}(?:\\s+${DAY})?)`.replace(/ /g, '\\s+') });

/** The words without an emoji, "please" or a full stop, and with "it's" written out. */
const bare = text => text.toLowerCase().replace(/[’`]/g, "'").replace(/\b(it|that)'?s\b/g, '$1 is').replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  .replace(new RegExp(`(?:^${POLITE}\\s+|\\s+${POLITE}$)`, 'giu'), '').trim();

/**
 * The button that somebody typed instead of tapping it: what is on it, or a few words of that.
 * @param {{ id: string, title?: string, also?: string, fill?: string, isYes?: boolean, isNo?: boolean }[]} buttons - also: other words for it, as a
 *   pattern. fill: such words with a part that goes in the place of "%s" in its id. Without a title it can only be typed
 * @param {{ isWaiting?: boolean }} [options] - isWaiting: nothing happens until they answer, so that "ok" is a yes
 * @returns {Object|null} the button. Null when it is something else, or could be two of them
 */
export function chosenButton(buttons, text, { isWaiting = true } = {}) {
  const typed = text.trim().replace(/[\s.!]+$/, '').replace(/\b(it|that)['’]?s\b/gi, '$1 is');
  for (const { fill, ...button } of buttons.filter(b => b.fill)) {
    const [, part] = typed.match(new RegExp(`^(?:${fill})$`, 'iu')) || [];
    if (part) return { ...button, id: button.id.replaceAll('%s', part) };
  }
  const said = bare(text);
  const only = fits => { const found = buttons.filter(fits); return found.length === 1 ? found[0] : null; };
  const yesOrNo = words => (IS_YES.test(words) && (isWaiting || !IS_OK.test(words)) && only(b => b.isYes)) || (IS_NO.test(words) && only(b => b.isNo)) || null;
  if (!said) return yesOrNo(text.trim()); // an emoji
  const words = said.split(' ');
  const also = words => only(b => b.also && new RegExp(`^(?:${b.also})$`, 'iu').test(words));
  const title = b => bare(b.title || '');
  return only(b => title(b) === said)
    || also(said) || also(said.replace(/^(?:it|that|this) (?:is|was) /, ''))
    || yesOrNo(said)
    || (words.length <= 5 && words.some(word => word.length > 2) ? only(b => { const all = title(b).split(' '); return words.every(word => all.includes(word)); }) : null);
}
