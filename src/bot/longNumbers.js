// Phone, meter, account and token numbers that people add to a message: never an amount, and no part of what an
// expense is called. They become its note, and Gemini does not get to see them.

const BANKS = 'fnb|absa|capitec|nedbank|standard\\s+bank|tyme(?:bank)?|investec|bidvest';
const KIND = 'cell(?:\\s?phone)?|mobile|phone|whatsapp|meter|token|account|acc|acct|card|branch(?:\\s+code)?|policy|member(?:ship)?|reference|ref|order|invoice|id';
const WHICH = '(?:(?:number|nommer|no|nr|num)\\b\\.?\\s*)?';
const NUMBERS = [
  '(?:(?:\\+|00)\\s?27|27|0)[ -]?\\d{2}[ -]?\\d{3}[ -]?\\d{4}', // a phone in South Africa
  '\\+\\d{1,3}[ -]?\\d{2,4}[ -]?\\d{3,4}[ -]?\\d{3,4}',
  '\\d{4}(?:[ -]\\d{4}){3,4}', // a card, or a token for electricity
  '\\d{9,20}',
  `(?<=\\b(?:meter|token|branch(?:\\s+code)?)\\s*${WHICH}[:#]?\\s*)\\d{5,8}`, // too short to know without that word
].join('|');
// "R 100000000" and "250000000 rand" are amounts all the same.
const LONG_NUMBER = new RegExp(`(?<![\\d.,$€£]|\\br\\s?)(?:${NUMBERS})(?!\\d|[.,]\\d|\\s?(?:rands?|k|km)\\b)`, 'i');
const BEFORE = new RegExp(`(?:^|\\s)(?:(?:to|on|for|at|from|via|using|with|in|and|by)\\s+)?(?:(?:my|the|his|her|their|our|this)\\s+)?((?:(?:${BANKS})\\s+)?(?:(?:${KIND})\\s*)?${WHICH})(?:(?:is|was)\\s+)?[:#(]*\\s*$`, 'i');

/**
 * "Airtime 50 for 0821234567", "electricity 200 meter 04123456789".
 * @param {(note: string) => string} [put] - what comes in the place of such a number
 * @returns {null | { rest: string, notes: string[] }} null when there is none; the notes are what they are: "meter 04123456789"
 */
export function takeNumbers(text, put = () => ' ') {
  const notes = [];
  let rest = String(text || '');
  for (let m = rest.match(LONG_NUMBER); m && notes.length < 5; m = rest.match(LONG_NUMBER)) {
    const [before, after] = [rest.slice(0, m.index), rest.slice(m.index + m[0].length).replace(/^\s*\)/, '')];
    const lead = before.match(BEFORE);
    const note = `${lead?.[1] || ''} ${m[0]}`.replace(/\s+/g, ' ').trim();
    notes.push(note);
    rest = `${lead ? before.slice(0, lead.index) : before} ${put(note)} ${after}`;
  }
  return notes.length ? { rest: rest.replace(/[^\S\n]+/g, ' ').trim(), notes } : null;
}
