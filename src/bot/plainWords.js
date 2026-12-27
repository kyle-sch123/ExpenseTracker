// "Could you please show me my budgets", "we went to the movies and it cost 320": the same, in the short form that the
// rest of the bot reads. Only what is clear from its shape. Other sentences go to Gemini (see handler.js).

import { inOneWord } from '../config/merchants.js';
import { aboutTheirMoney, introduced } from './aboutMe.js';
import { inEnglish } from './afrikaans.js';
import { spreadOut } from './headings.js';
import { payOnDay } from './payday.js';
import { plainNumbers } from './plainNumbers.js';
import { outOfBrackets } from './quickAdd.js';
import { withPeople } from './withPeople.js';

const MAX_LENGTH = 300;

// ── Politeness and small talk ────────────────────────────────────────────────

const HELLO = '(?:hi+|hey+|hello|hallo|howzit|heita|aweh|sawubona|molo(?:weni)?|dumelang?|greetings|good\\s?(?:morning|afternoon|evening|day)|goeie\\s?(?:m[oô]re|middag|naand))';
const WHOM = '(?:\\s+(?:there|again|all|everyone|bot|mate|man|buddy|friend)\\b)?';
const HOW_ARE_YOU = "(?:how\\s+are\\s+(?:you|u)(?:\\s+(?:doing|today))*|how\\s?'?s\\s+(?:it(?:\\s+going)?|things)|hoe\\s+gaan\\s+dit|what'?s\\s+up)";
const ONLY_HELLO = new RegExp(`^(?:(?:${HELLO}|morning|m[oô]re|evening|afternoon)${WHOM}[\\s,!.]*)*(?:(?<=\\S)|${HOW_ARE_YOU})(?:${HOW_ARE_YOU})?[\\s?!.]*$`, 'iu');
const HELLO_FIRST = new RegExp(`^(?:${HELLO}\\b${WHOM}[\\s,!.]*|(?:morning|evening|afternoon)\\s*[,!.]+\\s*)+(?=[\\p{L}\\d])`, 'iu');
const PRAISE = '(?:great|ok(?:ay)?|cool|nice|perfect|awesome|amazing|excellent|brilliant|lekker|sharp|wow|super|oh|ah|yay|many)';
const ONLY_THANKS = new RegExp(`^(?:${PRAISE}[\\s,!.]+)*(?:thanks|thank\\s+(?:you|u)|thanx|thx|tnx|tx|dankie|ngiyabonga|enkosi|shot|cheers|much\\s+appreciated)(?:\\s+(?:so|very|much|an?|lots?|million|again|bot|man|mate|boss|baie|for|your|the|all|help|that|this|everything))*[\\s!.]*$`, 'iu');
const ONLY_PRAISE = new RegExp(`^(?!(?:ok(?:ay)?|cool|nice|great|perfect|sharp)[\\s!.]*$)(?:${PRAISE.replace('|oh|ah', '').replace('|many', '')}|well\\s+done|good\\s+(?:job|bot|work)|nice\\s+(?:one|work)|love\\s+(?:it|this)|l+o+l+|(?:ha){2,}h?|(?:he){2,})(?:[\\s!.,]+(?:one|work|stuff|man|bot|lol|(?:ha){2,}h?))*[\\s!.]*$`, 'iu');
const THANKS_LAST = /[\s,.!]+(?:please|pls|plz|asb|thanks|thank\s+you|thanx|thx|dankie|ngiyabonga)[\s.!]*$/iu;

const POLITE = '(?:(?:please|pls|plz|kindly|maybe|just|also|quickly|now)\\s+)*';
// What the bot can be asked to do. "Can you lend me 200" is no such thing.
const DO = '(?:see|show|view|check|tell|give|send|get|set|add|log|note|record|save|put|move|change|make|mark|update|correct|fix|rename|delete|remove|erase|undo|cancel|stop|skip|pause|split|share|divide|claim|remind|track|start|create|open|export|download|import|find|search|compare|limit|keep|hide|unhide|write\\s+off|settle|explain|help|tag|file|sort)';
// "I need to change my tyres" is a plan, and these are not.
const WANT = '(?:see|view|check|know|set|delete|remove|undo|cancel|export|download|compare|limit|split|divide|hide|claim|track|find|search)';
const ASKED = new RegExp(`^(?:(?:ok(?:ay)?|so|and)[\\s,]+)?${POLITE}(?:(?:can|could|would|will)\\s+(?:you|u)\\s+${POLITE}(?=${DO}\\b)|(?:i|we)(?:\\s+(?:want|would\\s+like)|(?:'d|\\s+d)\\s+like)\\s+(?:you\\s+to\\s+(?=${DO}\\b)|to\\s+(?=${WANT}\\b))|let'?s\\s+(?=${DO}\\b)|help\\s+me\\s+(?:to\\s+)?(?=${WANT}\\b)|(?=${DO}\\b))`, 'iu');
const FIND_OUT = /^(?:(?:see|show|tell|give|know|check|find\s+out)(?:\s+(?:me|us))?|find\s+out)\s+(?=(?:how|what|who|where|when|which|if|whether)\b)/iu;
const I_THINK = /^(?:(?:i\s+(?:think|guess|believe|suppose|reckon)|if\s+i\s+remember\s+(?:correctly|right)|as\s+far\s+as\s+i\s+know)[\s,]+)(?:that\s+)?(?=\S+.*\d)/iu;

// ── What they want to see ────────────────────────────────────────────────────

// [what they call it, the command for it]
const SCREENS = [
  ['expenses|transactions|entries|purchases|spendings?|slips|receipts|history', 'recent'],
  ['budgets?', 'budgets'], ['bills?|upcoming\\s+bills|subscriptions?|debit\\s+orders?', 'bills'], ['goals?|savings\\s+goals?', 'goals'], ['accounts?|balances?', 'accounts'],
  ['debts?|who\\s+owes\\s+(?:who|what)(?:\\s+what)?|what\\s+(?:i|we)\\s+owe', 'owed'], ['who\\s+owes\\s+(?:me|us)(?:\\s+what)?', 'who owes me'], ['claims?', 'claims'], ['summary|overview', 'summary'], ['trips?|logbook|mileage', 'trips'],
  ['categor(?:y|ies)', 'categories'], ['rules?', 'rules'], ['tags?', 'tags'], ['household|family', 'household'], ['settings?', 'settings'], ['dashboard|website', 'dashboard'],
  ['help|menu|commands|options', 'help'], ['warrant(?:y|ies)', 'warranties'], ['insights?', 'insights'],
];
const SCREEN = `(${SCREENS.map(([names]) => names).join('|')})`;
const SHOW = '(?:see|show|view|check|open|list|give|get|send|look\\s+at|what\\s+are|what\\s+is|what\'?s|which)';
const MINE = '(?:(?:all|of|me|us|a|the|my|our|list|latest|recent|current)\\s+)*';
const WHO_OWES = /^(?:who\s+(?:still\s+)?owes\s+(?:me|us|who|what)(?:\s+(?:what|money))?|what\s+(?:do\s+)?(?:i|we)\s+(?:still\s+)?owe)\??$/iu;
const SHOW_SCREEN = new RegExp(`^(?:${SHOW}\\s+${MINE}|(?:all\\s+(?:of\\s+)?)?(?:my|our)\\s+)${SCREEN}(?:\\s+(?:do\\s+(?:i|we)\\s+have|(?:i|we)\\s+have|list|overview|again|now))*\\??$`, 'iu');
const PLURAL_ONLY = /^(?:all\s+)?(?:expenses|transactions|entries|purchases)$/iu;
const LAST_FEW = /^(?:(?:see|show|view|give|list|get)\s+)?(?:me\s+)?(?:my\s+|the\s+)?(?:last|latest|recent)\s+(\d{1,2})\s+(?:expenses|transactions|entries|purchases|slips|payments)$/iu;
const HOW_FAR = /^how\s+(?:far|many\s+(?:kms?|k|kilomet(?:er|re)s))\s+(?:did|have|has)\s+(?:i|we)\s+(?:drive|driven|do|done|travel(?:l?ed)?)(?:\s+(?:for\s+(?:work|business)|so\s+far))*(?:\s+(?!to\s|from\s)([^?]{2,30}?))?(?:\s+(?:for\s+(?:work|business)|so\s+far))*\s*\??$/iu;
// "Show my expenses for last week"
const SPENT_IN = /^(?:(?:see|show|view|give|list|get)\s+)?(?:me\s+)?(?:(?:all|my|our|the)\s+)*(?:expenses|transactions|entries|purchases|spendings?)\s+(?:for|from|of|in|during)\s+(?:the\s+)?(\D{3,30}(?:\s\d{4})?)$/iu;

// ── A sentence with one amount ───────────────────────────────────────────────

const N = '((?:(?:r|zar|us\\$|[$€£])\\s?)?\\d[\\d.,]*k?(?:\\s\\d{3}(?!\\d))*(?:\\s(?:rands?|bucks))?)';
const I = '(?:(?:i|we)\\s+)?(?:(?:have|had|just|also|then|quickly|only)\\s+)*';
const FOR_IT = '(?:\\s+(?:me|us|about|around|only|just|another|roughly))*';
const THE = '(?:(?:the|a|an|some|my|our)\\s+)?';
const GOT = '(?:got|bought|had|ate|drank|ordered|picked\\s+up|grabbed|took|fetched)';
const WENT = `^${I}(?:(?:went|popped|ran|drove|walked|nipped|stopped|dropped|swung|passed|was|were|been)(?:\\s+(?:to|at|into|in|by|past|over|out))+)\\s+(?:the\\s+)?([^\\d,]{2,40}?)`;
const FOR_WHAT = `(?:\\s+(?:for|on)\\s+${THE}([^\\d,]{2,60}))?`;
const EXTRA = '(?:[\\s,]+((?:including|incl\\.?|with|plus)\\s+[^\\d,]{2,60}))?';

const note = words => (words ? ` (${words.trim()})` : '');
const isIt = words => /^(?:it|that|this|them|everything|all\s+of\s+(?:it|us))$/iu.test(words);

const FAMILY = '(?:bab(?:y|ies)|toddler|kids?|children|child|sons?|daughters?|wife|husband|hubby|partner|girlfriend|boyfriend|mo?m|mum|mother|dad|father|gran(?:ny|ny|dma|dpa|d(?:mother|father))?|gogo|oupa|ouma|brother|sister|family|dogs?|pupp(?:y|ies)|cats?|kittens?|pets?)';
// What goes wrong before somebody has to pay. "Sam and I paid 300" has none of these.
const MISHAP = '(?:burst|broke|broken|died|leaks?|leaked|leaking|crashed|stopped|failed|was|were|got|ran|blew|cracked|needed|needs|smashed|lost|fell|blocked|tripped|finished|packed|conked|jammed|exploded|collapsed|flooded|damaged|scratched|dented|locked|punctured|burnt|burned|missed|forgot|called|visited|sick|ill|hungry|thirsty)';

// [pattern, what it says in short]
const STORIES = [
  // "Went to spar and got bread 20", "stopped at the garage and got snacks for 60"
  [`${WENT}[\\s,]+(?:and|where)\\s+${I}${GOT}\\s+(?=\\D*\\p{L}{2})([^,]*\\d[^,]*)$`, m => `${m[2]} at ${m[1]}`],
  // "We went to the movies and it cost 320 including popcorn", "popped into spar, spent 85 on snacks"
  [`${WENT}(?:(?:[\\s,]+(?:and|which|it|that))+,?|,)\\s+(?:(?:i|we|it|that)\\s+)?(?:spent|paid|cost|was|came\\s+to|had\\s+to\\s+pay|set\\s+(?:me|us)\\s+back)${FOR_IT}\\s+${N}${FOR_WHAT}${EXTRA}$`,
    m => (m[3] && !isIt(m[3]) ? `${m[3]} ${m[2]} at ${m[1]}` : `${m[1]} ${m[2]}${note(m[4])}`)],
  // "We had pizza and it was 180"
  [`^${I}(?:${GOT}|tried|saw|watched)\\s+${THE}([^\\d,]{2,50}?)[\\s,]+(?:and\\s+)?(?:it|that|which|they)\\s+(?:cost|was|were|came\\s+to|set\\s+(?:me|us)\\s+back)${FOR_IT}\\s+${N}${EXTRA}$`, m => `${m[1]} ${m[2]}${note(m[3])}`],
  // "Baby needs nappies 289 at Clicks", "my wife wanted pizza 189". "The car needs tyres 4500" and "my son wants a phone 5000" may be a plan.
  [`^((?:(?:my|our|the)\\s+)?${FAMILY})\\s+(?:needs?|wants?|needed|wanted)\\s+(?!(?:to|money|cash|help|about|around|only|another|some\\s+money)\\s)${THE}([^\\d,]{3,50}?)\\s+(?:for\\s+)?${N}(\\s+(?:at|from)\\s+[^\\d,]{2,40})?$`, m => (/\swants?\s/i.test(m[0]) && /\d[.,\s]?\d{3}|\dk/i.test(m[3]) ? null : `${m[2]} ${m[3]}${m[4] || ''} (for ${m[1]})`)],
  // "The geyser burst and I had to pay 4500 for a plumber"
  [`^(?=[^\\d,]*\\s${MISHAP}\\b)([^\\d,]{4,60}?)[\\s,]+(?:(?:and|so)\\s+)*(?:i|we)\\s+(?:had\\s+to\\s+pay|have\\s+paid|ended\\s+up\\s+paying|paid|spent)${FOR_IT}\\s+${N}\\s+(?:for|on)\\s+${THE}([^\\d,]{2,60})$`, m => (isIt(m[3]) ? `${m[1]} ${m[2]}` : `${m[3]} ${m[2]}${note(m[1])}`)],
  // "They charged me 60 for delivery", "the plumber charged 800"
  [`^(?!(?:i|we)\\s)(?:the\\s+(?=\\p{L}{4}))?(?:([\\p{L}][^\\d,]{1,30}?)\\s+)(?:(?:has|have|just|only)\\s+)*charged\\s+(?:(?:me|us)\\s+)?(?:an?\\s+extra\\s+)?${N}(?:\\s+(?:for|on)\\s+${THE}([^\\d,]{2,50}))?$`,
    m => (/^(?:(?:my|our)\s+)?bank$/i.test(m[1]) ? `bank charges ${m[2]}${note(m[3])}` : /^(?:they|he|she|the\s+shop)$/iu.test(m[1]) ? m[3] && `${m[3]} ${m[2]}` : m[3] ? `${m[3]} ${m[2]} at ${m[1]}` : `${m[1]} ${m[2]}`)],
  [`^${I}(?:got|was|were|been|get)\\s+charged\\s+(?:an?\\s+extra\\s+)?${N}\\s+(?:for|by|at)\\s+${THE}([^\\d,]{2,50})$`, m => `${m[2]} ${m[1]}`],
  // "Took the kids to the zoo, 380 for everyone"
  [`^${I}took\\s+(?:the|my|our)\\s+[\\p{L}]+(?:\\s[\\p{L}]+)?\\s+to\\s+${THE}([^\\d,]{2,40}?)[\\s,]+(?:(?:and\\s+)?(?:it|that|which)\\s+(?:cost|was)${FOR_IT}\\s+|for\\s+)?${N}(?:\\s+for\\s+(?:every(?:one|body)|all\\s+of\\s+us|the\\s+(?:whole\\s+)?family|us|them|both))?$`, m => `${m[1]} ${m[2]}`],
].map(([pattern, say]) => [new RegExp(pattern, 'iu'), say]);

// ── Limits and savings ───────────────────────────────────────────────────────

const MONTH = '(?:\\s+(?:(?:this|a|per|each|every)\\s+month|monthly))?';
const LIMITS = [
  // "I can only spend 2000 on eating out this month", "max 2000 on takeaways", "don't let me spend more than 2000 on takeaways"
  `^(?:i|we)\\s+(?:(?:can|must|should|may|will|want\\s+to|would\\s+like\\s+to|'d\\s+like\\s+to|only\\s+want\\s+to)\\s+)(?:only\\s+)?spend\\s+(?:only\\s+|max(?:imum)?\\s+|at\\s+most\\s+|up\\s+to\\s+|no\\s+more\\s+than\\s+|not\\s+more\\s+than\\s+|under\\s+|less\\s+than\\s+)?${N}\\s+on\\s+([^\\d,]{3,40}?)${MONTH}$`,
  `^(?:spend\\s+)?(?:max(?:imum)?(?:\\s+of)?|at\\s+most|no\\s+more\\s+than|not\\s+more\\s+than)\\s+${N}\\s+(?:on|for)\\s+([^\\d,]{3,40}?)${MONTH}$`,
  `^(?:do\\s*n'?t|do\\s+not|never)\\s+let\\s+(?:me|us)\\s+(?:spend|go)\\s+(?:more\\s+than|over|above)\\s+${N}\\s+(?:on|for)\\s+([^\\d,]{3,40}?)${MONTH}$`,
].map(pattern => new RegExp(pattern, 'iu'));
const IS_LIMIT = /\bonly\b|\bmax|\bat\s+most\b|\bup\s+to\b|\bmore\s+than\b|\bunder\b|\bless\s+than\b|\bover\b|\babove\b/iu;
const ASIDE = new RegExp(`^${I}(?:put|set|keep|kept|putting|setting)\\s+(?:(?:aside|away|apart)\\s+${N}|${N}\\s+(?:aside|away|apart))(?:\\s+(?:for|towards?|to|into)\\s+${THE}([^\\d,]{2,40}))?$`, 'iu');

// "The client paid invoice 1043, 8500"
const INVOICE_PAID = new RegExp(`^(?:(?:the|my|our|a)\\s+)?([\\p{L}][^\\d,]{1,30}?)\\s+(?:(?:has|have|just|finally)\\s+)*(?:paid|settled)\\s+(?:(?:me|us)\\s+)?(?:for\\s+)?(?:(?:the|their|my|our)\\s+)?invoice\\s+(?:(?:no|nr|number)\\.?\\s*|#\\s*)?([\\w/-]*\\d[\\w/-]*)[\\s,:;-]+(?:of\\s+|for\\s+)?${N}$`, 'iu');

// "We split it 50/50", "halves with Sam"
const IN_PARTS = /^(.*\p{L}.*\d.*?)[\s,]+(?:(?:we|i)\s+)?split(?:\s+(?:it|that|this))?\s+(?:in(?:to)?|by)\s+(?:(\d{1,2})|half|two)$/iu; // "dinner 640 split in half"
const HALVES = new RegExp(`^(?:(?:i|we|let'?s)\\s+)?(?:(?:split|shared?|went|go|going|did|do)\\s+)?(?:(?:it|that|this|the\\s+(?:bill|cost))\\s+)?(?:half[\\s-]?(?:half|sies)|halves|fifty[\\s-]fifty|50\\s?[/-]\\s?50|dutch)(\\s+with\\s+[^\\d]+)?$`, 'iu');

// ── Words for a thing ────────────────────────────────────────────────────────

const RIDE = "(?:uber|bolt|taxi|cab|bus|train|gautrain|in-?drive|lift|e-?hailing|shuttle)";
const THINGS = [
  // "Filled up the car 850", "filled up at engen 850"
  [/\bfill(?:ed)?\s+(?:up\s+)?(?:(?:the|my|our)\s+)?(?:car|tank|bakkie|vehicle|truck|motorbike|bike)(?:'s\s+tank)?(?:\s+up)?(?:\s+with\s+(?=petrol|diesel|fuel))?(?![\p{L}'-])/giu, 'fuel'],
  [/(?<![\p{L}'-])fill(?:ed)?\s+up(?:\s+with\s+(?=petrol|diesel|fuel))?(?=\s+(?:r?\s?\d|at\b|@|for\b|petrol|diesel|fuel)|\s*$)/giu, 'fuel'],
  [/\bfuel\s+(petrol|diesel|fuel)\b/giu, '$1'],
  [/\b(?:topped|top)\s+up\s+(?:(?:my|the|our)\s+)?(?:cell\s?phone|phone|cell|sim(?:\s+card)?)(?![\p{L}'-])/giu, 'airtime'],
  [/\b(?:topped|top)\s+up\s+(?=(?:r?\s?\d[\d.,]*\s+)?(?:airtime|data|electricity)\b)/giu, ''],
  [/\bubered(?![\p{L}'-])/giu, 'uber'], [/\bbolted\s+(?=to\b|home\b)/giu, 'bolt '],
  [new RegExp(`(?<![\\p{L}'-])(${RIDE})\\s+(?:back\\s+home|home|back|there|here|to\\s+(?:work|the\\s+office|school|town|campus))(?=\\s+(?:r?\\s?\\d|for\\b|with\\b|and\\b|last\\b|this\\b|yesterday\\b|today\\b)|\\s*(?:[,;.]|$))`, 'giu'), '$1'],
  [/\s+(?:has\s+|have\s+)?costs?\s+(?:me|us)\s+(?:an\s+arm\s+and\s+a\s+leg|a\s+(?:fortune|bomb|packet|lot|pretty\s+penny)|way\s+too\s+much)[\s,:;-]+(?=(?:r\s?)?\d)/giu, ' '],
  [/(\d)\s*(?:a\s?piece|per\s+piece)\b/giu, '$1 each'],
  [/^((?:i|we)\s+(?:still\s+)?(?:must|(?:need|have)\s+to|should)\s+(?:still\s+)?)(?:give|send|transfer)\s+(?=\p{L}.*\d)/iu, '$1pay '],
  // "Bongani took a loan of 200 from me"
  [/\b(?:took|got|had)\s+(?:out\s+)?a\s+(?:small\s+)?loan\s+of\s+(?=\S*\d\S*\s+from\s+(?:me|us)\b)/giu, 'borrowed '],
  // "Got a personal loan at Capitec for 5000", "took a 5000 car loan with Capitec": "got a personal loan of 5000 from Capitec"
  [/^((?:(?:i|we)\s+)?(?:(?:just|also)\s+)*(?:took|got|have\s+taken)\s+(?:out\s+)?an?\s+(?:\p{L}+\s+)?loan)\s+(?:from|at|with)\s+([^\d,]{2,30}?)\s+(?:of|for)\s+((?:r\s?)?\d[\d.,]*k?(?:\s\d{3}(?!\d))*)/iu, '$1 of $3 from $2'],
  [/^((?:(?:i|we)\s+)?(?:(?:just|also)\s+)*(?:took|got|have\s+taken)\s+(?:out\s+)?an?)\s+((?:r\s?)?\d[\d.,]*k?(?:\s\d{3}(?!\d))*)\s+((?:\p{L}+\s+)?loan)\s+(?:from|at|with)\s+/iu, '$1 $3 of $2 from '],
  [/^((?:(?:i|we)\s+)?(?:(?:just|also)\s+)*(?:took|got|have\s+taken)\s+(?:out\s+)?an?\s+(?:\p{L}+\s+)?loan)\s+(?:(?:of|for)\s+)?((?:r\s?)?\d[\d.,]*k?(?:\s\d{3}(?!\d))*)\s+(?:at|with)\s+/iu, '$1 of $2 from '],
  // "Got them for 300 at Spar", "paid 40 for these"
  [/^((?:(?:i|we)\s+)?(?:(?:just|also|only|then)\s+)*(?:bought|got|ordered)\s+)(?:them|these|those)(?=\s+for\s+(?:(?:only|just|about)\s+)?(?:r\s?)?\d)/iu, '$1it'],
  [/^((?:(?:i|we)\s+)?(?:(?:just|also|only|then)\s+)*(?:paid|spent)\s+(?:r\s?)?\d[\d.,]*k?(?:\s\d{3})?\s+(?:for|on)\s+)(?:them|these|those)$/iu, '$1it'],
  // As it is typed in a hurry
  [/\bev(?:ry|rey|erey|eyr|ery\s?1)\s+(?=(?:month|week|day|year|second|other|two|three|\d))/giu, 'every '],
  [/\b(?:montly|monthy|mothly|monhtly|montlhy|mnthly|monthley)\b/giu, 'monthly'], [/\b(?:weekley|weeky|wekly|wkly)\b/giu, 'weekly'],
  [/^(?:let'?s|let\s+us)\s+(?=budget\s)/iu, ''],
  [/\bordered\s+in(?=\s+(?:r?\s?\d|for\b)|\s*$)/giu, 'takeaways'],
];

/** A request, without what is only said to be polite. */
function askedFor(text) {
  const plain = text.replace(HELLO_FIRST, '').replace(THANKS_LAST, '').replace(ASKED, '').trim();
  return plain.replace(FIND_OUT, '').replace(I_THINK, '').trim() || text;
}

function onScreen(text) {
  const few = text.match(LAST_FEW);
  if (few) return `recent ${few[1]}`;
  if (PLURAL_ONLY.test(text)) return 'recent';
  const spent = text.match(SPENT_IN);
  if (spent) return `summary ${spent[1]}`;
  if (WHO_OWES.test(text)) return 'who owes me';
  const far = text.match(HOW_FAR);
  if (far) return `trips ${far[1] || ''}`.trim();
  const name = text.match(SHOW_SCREEN)?.[1];
  const command = name && SCREENS.find(([names]) => new RegExp(`^(?:${names})$`, 'iu').test(name))[1];
  return command === 'summary' && /\bmy\b/iu.test(text) ? 'my summary' : command || null; // without the others at home
}

function inShort(typed) {
  const text = withPeople(typed);
  const halves = text.match(HALVES);
  if (halves) return `split it${halves[1] || ''}`;
  const ways = text.match(IN_PARTS);
  if (ways) return `${ways[1]} split ${ways[2] || 2} ways`;
  const limit = LIMITS.map(pattern => text.match(pattern)).find(Boolean);
  if (limit && IS_LIMIT.test(text)) return `budget ${limit[2]} ${limit[1]}`;
  const aside = text.match(ASIDE);
  if (aside) return `save ${aside[1] || aside[2]}${aside[3] ? ` for ${aside[3]}` : ''}`;
  const invoice = text.match(INVOICE_PAID);
  if (invoice) return `received ${invoice[3]} from ${invoice[1]} for invoice ${invoice[2]}`;
  if (text !== typed) return text;
  if ((text.match(/\d[\d.,]*(?:\s\d{3}(?!\d))*/g) || []).length !== 1) return null; // more amounts are more than one thing
  for (const [pattern, say] of STORIES) {
    const m = text.match(pattern);
    const short = m && say(m);
    if (short) return short;
  }
  return null;
}

/**
 * What somebody says, in plain words.
 * @param {string} typed - on one line, or several
 * @returns {string} the same text when there is nothing to make plain
 */
export function inPlainWords(typed) {
  if (typed.length > MAX_LENGTH) return typed;
  const said = outOfBrackets(inEnglish(typed));
  const first = said.replace(HELLO_FIRST, '');
  const about = aboutTheirMoney(first);
  const text = plainNumbers(spreadOut((/\d/.test(about) ? about : said).split('\n').map(inOneWord).join('\n')));
  const facts = payOnDay(text) || introduced(text, { isNew: about !== first });
  if (facts) return facts;
  if (ONLY_HELLO.test(text)) return 'hi';
  if (ONLY_THANKS.test(text) || ONLY_PRAISE.test(text)) return 'thanks';
  const things = text.split('\n').map(line => THINGS.reduce((said, [words, thing]) => said.replace(words, thing), line).replace(/\s{2,}/g, ' ').trim()).join('\n').trim() || text;
  if (things.includes('\n')) return things;
  const asked = askedFor(things);
  return onScreen(asked) || inShort(asked.replace(/[.!]+$/, '')) || asked;
}
