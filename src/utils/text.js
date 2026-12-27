/** The start of a text, without half an emoji at the end: the database refuses those. */
export const cut = (text, max) => text.slice(0, max).replace(/[\ud800-\udbff]$/, '');

/** The first letter as a capital: "Lunch". */
export const capital = text => text.replace(/^\p{Ll}/u, c => c.toUpperCase());

/** "Sam", "Sam and Alex", "Sam, Alex and Kim" */
export const listOf = (names, word = 'and') => (names.length > 1 ? `${names.slice(0, -1).join(', ')} ${word} ${names.at(-1)}` : names.join(''));

/** Something typed or read, such as a note: on one line and not too long. */
export const oneLine = (value, max) => cut(String(value || '').replace(/\s+/g, ' ').trim(), max).trimEnd();

/**
 * A name that others get to see, from WhatsApp or typed: without the signs that make
 * text bold, so nobody can pass off a name as a message from the bot. Also without
 * invisible characters, except the two that hold an emoji or a Persian word together.
 */
export const cleanName = (value, max = 80) => oneLine(String(value ?? '').replace(/[\p{Cc}*_~`]|(?!\u200c|\u200d)\p{Cf}/gu, ' '), max);
