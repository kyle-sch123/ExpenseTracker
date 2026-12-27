/** The start of a text, without half an emoji at the end: the database refuses those. */
export const cut = (text, max) => text.slice(0, max).replace(/[\ud800-\udbff]$/, '');

/** The first letter as a capital: "Lunch". */
export const capital = text => text.replace(/^\p{Ll}/u, c => c.toUpperCase());

/** "Sam", "Sam and Alex", "Sam, Alex and Kim" */
export const listOf = (names, word = 'and') => (names.length > 1 ? `${names.slice(0, -1).join(', ')} ${word} ${names.at(-1)}` : names.join(''));

/** Something typed or read, such as a note: on one line and not too long. */
export const oneLine = (value, max) => cut(String(value || '').replace(/\s+/g, ' ').trim(), max).trimEnd();

// More signs in a row than anybody needs, and a "word" that is longer than any word.
const SIGNS = /[^\p{L}\p{N}]{24,}/gu;
const ENDLESS = /[\p{L}\p{N}]{80,}/gu;

/** "Coffee 45 .............." without the endless part. Nothing with a meaning is lost, and no rule has to read thousands of dots. */
export const withoutRuns = text => text
  .replace(SIGNS, run => { const signs = [...run]; return [...signs.slice(0, 8), ...(signs.includes('\n') ? ['\n'] : []), ...signs.slice(-8)].join(''); })
  .replace(ENDLESS, word => cut(word, 80));

/**
 * A name that others get to see, from WhatsApp or typed: without the signs that make
 * text bold, so nobody can pass off a name as a message from the bot. Also without
 * invisible characters, except the two that hold an emoji or a Persian word together.
 */
export const cleanName = (value, max = 80) => oneLine(String(value ?? '').replace(/[\p{Cc}*_~`]|(?!\u200c|\u200d)\p{Cf}/gu, ' '), max);
