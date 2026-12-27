// Answers that are typed where a button could be tapped: "yes please", "half each",
// "my own money". Pure functions.

const POLITE = '(?:please|pls|plz|thanks|thank\\s+you|asb|dankie|sure)';
const FIRST = '(?:(?:oh|oops|sorry|actually|hmm+|um+|well)[\\s,]+)*';
const YES = '(?:yes|yep|yeah|yup|yip|ya|ja|yebo|sure|ok(?:ay)?|k|correct|of\\s+course|please\\s+do|go\\s+ahead|do\\s+(?:it|so|that)|i\\s+did|(?:i\\s+)?got\\s+(?:it|that)|(?:it\\s+is|that\\s+is|it\'?s|that\'?s)\\s+(?:right|correct|true)|👍|✅)';
const NO = "(?:no|nope|nah|nee|not\\s+(?:yet|really|now)|i\\s+(?:did\\s*n'?t|did\\s+not)|do\\s*n'?t|do\\s+not|never\\s?mind|cancel|(?:leave|keep)\\s+(?:it|that|them)|wait|hold\\s+on|👎|❌)";
export const IS_YES = new RegExp(`^${FIRST}${YES}(?:[\\s,]+(?:${YES}|${POLITE}))*[.!]*$`, 'iu');
export const IS_NO = new RegExp(`^${FIRST}${NO}(?:[\\s,]+(?:${NO}|${POLITE}))*[.!]*$`, 'iu');

// Also said to say that something was read.
const IS_OK = /^(?:ok(?:ay)?|k|sure|👍)/iu;

/** The words without an emoji, "please" or a full stop, and with "it's" written out. */
const bare = text => text.toLowerCase().replace(/[’`]/g, "'").replace(/\b(it|that)'?s\b/g, '$1 is').replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  .replace(new RegExp(`(?:^${POLITE}\\s+|\\s+${POLITE}$)`, 'giu'), '').trim();

/**
 * The button that somebody typed instead of tapping it: what is on it, or a few words of that.
 * @param {{ id: string, title: string, also?: string, isYes?: boolean, isNo?: boolean }[]} buttons - also: other words for it, as a pattern
 * @param {{ isWaiting?: boolean }} [options] - isWaiting: nothing happens until they answer, so that "ok" is a yes
 * @returns {Object|null} the button. Null when it is something else, or could be two of them
 */
export function chosenButton(buttons, text, { isWaiting = true } = {}) {
  const said = bare(text);
  const only = fits => { const found = buttons.filter(fits); return found.length === 1 ? found[0] : null; };
  const yesOrNo = words => (IS_YES.test(words) && (isWaiting || !IS_OK.test(words)) && only(b => b.isYes)) || (IS_NO.test(words) && only(b => b.isNo)) || null;
  if (!said) return yesOrNo(text.trim()); // an emoji
  const words = said.split(' ');
  const also = words => only(b => b.also && new RegExp(`^(?:${b.also})$`, 'iu').test(words));
  return only(b => bare(b.title) === said)
    || also(said) || also(said.replace(/^(?:it|that|this) (?:is|was) /, ''))
    || yesOrNo(said)
    || (words.length <= 5 && words.some(word => word.length > 2) ? only(b => { const title = bare(b.title).split(' '); return words.every(word => title.includes(word)); }) : null);
}
