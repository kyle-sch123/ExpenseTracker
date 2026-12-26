// How to reach the database.
//
// Supabase's pooler has two modes on the same host. Transaction mode (port 6543) is
// made for functions that live for a moment. Nothing can be prepared for the next
// query there, so each one takes about five trips to the database. Session mode
// (port 5432) is meant for a server that stays up, like this one, and takes one trip.
// With the server in America and the database in Europe that is the difference
// between an answer in ten seconds and in two.

/**
 * How many connections this process opens at most. In session mode Supabase gives a
 * free project 15, and during a deploy the old and the new version both have theirs.
 */
export const CONNECTIONS = 5;

/** The address for a server that stays up, whichever one was copied from Supabase. */
export function databaseUrl(address) {
  if (!URL.canParse(address)) return address; // Prisma tells what is wrong with it
  const url = new URL(address);
  if (!url.hostname.endsWith('.pooler.supabase.com')) return address;
  if (url.port === '6543') {
    url.port = '5432';
    url.searchParams.delete('pgbouncer');
    url.searchParams.delete('connection_limit'); // was meant for the other mode
  }
  const asked = Number(url.searchParams.get('connection_limit'));
  url.searchParams.set('connection_limit', asked > 0 && asked < CONNECTIONS ? asked : CONNECTIONS);
  // Opening one takes longer than most answers, so they stay open while nobody writes.
  if (!url.searchParams.has('max_idle_connection_lifetime')) url.searchParams.set('max_idle_connection_lifetime', '0');
  return url.href;
}
