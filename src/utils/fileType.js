// What a file really is, judged by its first bytes: names and labels can be wrong.

/** The MIME type of a photo or PDF we can read, or null for anything else. */
export function fileTypeOf(buffer) {
  const text = (from, to) => buffer.toString('latin1', from, to);
  if (text(0, 3) === '\xff\xd8\xff') return 'image/jpeg';
  if (text(0, 4) === '\x89PNG') return 'image/png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  if (text(4, 8) === 'ftyp') {
    const brand = text(8, 12);
    if (/^he[iv][cxms]$/.test(brand)) return 'image/heic'; // iPhone photos
    if (/^m[is]f1$/.test(brand)) return 'image/heif';
  }
  if (text(0, 1024).includes('%PDF-')) return 'application/pdf'; // some programs put a few bytes first
  return null;
}
