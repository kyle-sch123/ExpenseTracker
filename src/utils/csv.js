// CSV in and out.

/** Work out which character separates the columns. */
function detectDelimiter(text) {
  const sample = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 20);
  const score = d => sample.reduce((n, line) => n + (line.split(d).length - 1), 0);
  return [',', ';', '\t', '|'].sort((a, b) => score(b) - score(a))[0];
}

const MAX_CELL = 500; // no bank writes more about one payment

/** Parse CSV text into rows of trimmed strings. Handles quotes and line breaks in them. */
export function parseCsv(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let row = [];
  let value = '';
  let isEmpty = true; // nothing but spaces in this cell so far
  let quoted = false;
  const add = c => {
    if (isEmpty && c.trim()) isEmpty = false;
    if (value.length < MAX_CELL) value += c;
  };
  const endCell = () => { row.push(value.trim()); value = ''; isEmpty = true; };
  const endRow = () => { endCell(); if (row.some(Boolean)) rows.push(row); row = []; };
  const input = String(text).replace(/^\ufeff/, '');
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { add('"'); i++; }
      else if (c === '"') quoted = false;
      else add(c);
    } else if (c === '"' && isEmpty) { quoted = true; value = ''; }
    else if (c === delimiter) endCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      endRow();
    } else add(c);
  }
  endRow();
  return rows;
}

/** Spreadsheets run cells that start with these as formulas. */
const FORMULA = /^[=+\-@\t\r]/;

export function toCsv(columns, rows) {
  const cell = (value, type) => {
    if (value === null || value === undefined) return '';
    if (type === 'date') return new Date(value).toISOString().slice(0, 10);
    if (type && type !== 'text') return String(value);
    let text = String(value);
    if (FORMULA.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.map(c => cell(c.header)), ...rows.map(row => row.map((v, i) => cell(v, columns[i].type)))];
  return `\ufeff${lines.map(l => l.join(',')).join('\r\n')}\r\n`;
}

/** Bank files come as UTF-8, UTF-16 or Windows text. */
export function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}
