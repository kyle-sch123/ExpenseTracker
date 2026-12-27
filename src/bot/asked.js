// Whether a message asks something, also when nobody typed the question mark: "did sam pay me back", "is netflix cancelled".
// "Did the groceries 500" and "was at spar 340" say what they did. Pure: this only looks at the words, and imports nothing.

const ALWAYS = /^(?:what|whats|what's|how|hows|how's|when|where|which|who|whose|why|does|am i|(?:kan|moet|sal|mag)\s+(?:ek|ons|jy|julle)|show me|show my|show all|list|compare|tell me|give me|hoeveel|wat|wanneer|waar)\b|\?\s*$/i;
const ABOUT_US = /^(?:can|could|should|shall|will|would|may|must|do|does|did|is|are|was|were|have|has)\s+(?:i|we|you|he|she|they|it|my|our|the|there|this)\b/i;

const DO = 'pay|repay|owe|give|send|bring|buy|get|cost|charge|refund|return|reimburse|cover|come|go|take|borrow|lend|split|share|transfer|settle|have|need|want|count|include|claim|work|know|spend|use|keep|deposit|debit|deduct|'
  + 'increase|change|start|stop|end|renew|arrive|land|clear|bounce|order|cancel|forget|remember|say|tell|ask|make|earn|save|log|add|be';
const DONE = 'paid|repaid|given|gave|sent|brought|bought|got|gotten|cost|charged|refunded|returned|reimbursed|covered|come|came|gone|went|taken|took|borrowed|lent|split|shared|transferred|settled|been|had|needed|counted|included|'
  + 'claimed|worked|spent|used|kept|deposited|debited|deducted|increased|changed|started|stopped|ended|renewed|arrived|landed|cleared|bounced|ordered|cancell?ed|forgotten|asked|earned|saved|logged|added';
const DOING = 'paying|repaying|giving|sending|bringing|buying|getting|refunding|returning|covering|coming|going|taking|splitting|sharing|transferring|settling|increasing|changing';
const LIKE_THIS = 'due|overdue|late|open|active|still|too|enough|over|under|off|on|out|in|up|done|right|correct|wrong|expensive|cheap(?:er)?|a\\s+lot|more|less|worth|the\\s+same';
// No name starts with these: "will pay", "was at spar", "has to be", "is for work", "will and i".
const NO_NAME = `${DO}|${DONE}|${DOING}|owes|pays|gives|sends|wants|needs|says|at|for|from|in|on|with|by|of|off|to|about|around|only|just|exactly|now|not|no|an?|and|or|but|so|more|less|also|still|already|always|never|actually|really|maybe|`
  + 'probably|supposed|rather|like|love|prefer|due|too|today|yesterday|tomorrow|last|next|every|each|private|mine|yours';
const WORD = "(?!\\d)[\\p{L}\\d][\\p{L}\\d'’&.-]*";
/** "Sam", "the rent", "school fees": one to four words. */
const NAME = `(?!(?:${NO_NAME})(?![\\p{L}'’-]))${WORD}(?:\\s+(?!(?:${NO_NAME})(?![\\p{L}'’-]))${WORD}|\\s+(?:and|of|or)\\s+${WORD}){0,3}`;
const YET = '(?:(?:still|already|also|ever|actually|just|really|even|finally|now|both|all|always|usually|normally|going\\s+to|supposed\\s+to)\\s+)*';
const END = "(?![\\p{L}'’-])";
const ASKS = [
  `(?:did|does|do|will|would|should|can|could|may|might|must|shall)\\s+${NAME}\\s+${YET}(?:${DO})${END}`,
  `(?:has|have)\\s+${NAME}\\s+${YET}(?:${DONE})${END}`,
  `(?:is|are|was|were)\\s+${NAME}\\s+${YET}(?:${DONE}|${DOING}|${LIKE_THIS})${END}`,
  // "Is coffee 45" and "is 500 a lot for groceries". "Was groceries 500" is what somebody paid.
  `(?:is|are)\\s+${NAME}\\s+(?:r\\s?)?\\d`,
  `is\\s+(?:r\\s?)?\\d[\\d.,]*(?:\\s\\d{3})*k?\\s+(?:a\\s+(?:lot|good|fair|normal|bit|reasonable)|too|enough|ok(?:ay)?|fine|normal|right|correct|much|cheap|expensive|reasonable|fair)${END}`,
].map(pattern => new RegExp(`^${pattern}`, 'iu'));
/** "Did my nails 450", "did the groceries at checkers 500": what they did, with its price. */
const DID = new RegExp(`^did\\s+(?:my|our|the)\\s+(?:${WORD}\\s+){1,6}?(?:r\\s?)?\\d`, 'iu');

export function isAsked(input) {
  const text = String(input).trim();
  if (ALWAYS.test(text)) return true;
  const isNamed = ASKS.some(pattern => pattern.test(text));
  return isNamed || (ABOUT_US.test(text) && !DID.test(text));
}

const BASE = { spent: 'spend', paid: 'pay', bought: 'buy', got: 'get', earned: 'earn', saved: 'save', owed: 'owe' };
const WITHOUT_DO = new RegExp(`^(how\\s+much(?:\\s+(?:money|cash))?|how\\s+many\\s+\\p{L}+|what)\\s+(i|we)\\s+(?:(still|already)\\s+)?(have|owe|need|earn|spend|pay|get|${Object.keys(BASE).join('|')})${END}`, 'iu');
/** "How much money i have", "how much i spent on food": as it is asked by others. */
const withDo = input => input.replace(WITHOUT_DO, (found, what, who, still, verb) => [what, BASE[verb.toLowerCase()] ? 'did' : 'do', who, still, BASE[verb.toLowerCase()] || verb].filter(Boolean).join(' '));

/** "Did sam pay me back" with its question mark, so that no rule takes it for "Did Sam" who pays something back. */
export const asQuestion = input => withDo(input.length <= 200 && !input.includes('\n') && !/\?\s*$/.test(input) && ASKS.some(pattern => pattern.test(input.trim())) ? `${input.replace(/[\s.!]+$/, '')}?` : input);
