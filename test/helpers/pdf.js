import { inflateSync } from 'node:zlib';

const letters = new TextDecoder('windows-1252');

/** The texts in a PDF that pdfkit made, in the order they were written. */
export function pdfTexts(buffer) {
  const texts = [];
  for (const [, stream] of buffer.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
    let page;
    try { page = inflateSync(Buffer.from(stream, 'latin1')).toString('latin1'); } catch { continue; } // a font or a picture
    for (const [, pieces] of page.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      texts.push([...pieces.matchAll(/<([0-9a-f]+)>/g)].map(([, hex]) => letters.decode(Buffer.from(hex, 'hex'))).join(''));
    }
  }
  return texts;
}
