// Keeps the free services awake.
//
// - Render stops a free web service after 15 minutes without traffic, so the
//   service calls its own public /health address every few minutes.
// - Supabase pauses a free database after a week without activity, so every
//   ping writes one row.
// - Networks drop a connection that is silent for some minutes, so every ping uses
//   all of them. Otherwise the next message has to wait until they are open again.

import prisma from '../db.js';
import { CONNECTIONS } from '../config/database.js';
import { settings } from '../config/settings.js';

const ID = 'health';
const WRITE_EVERY_MS = 20_000; // a flood of pings causes at most three writes a minute
const TIMEOUT_MS = 8_000;

let last = null; // { at, count } of the latest write from this process
let writing = null; // the write that is on its way, for everyone who asks meanwhile

const timeout = ms => new Promise((_, reject) => {
  setTimeout(() => reject(new Error(`no answer from the database within ${ms / 1000}s`)), ms).unref();
});

/** Queries that start together each take a connection of their own. The heartbeat has one already. */
function useOtherConnections() {
  for (let i = 1; i < CONNECTIONS; i++) prisma.$queryRaw`SELECT 1`.catch(() => {}); // the heartbeat tells whether the database is there
}

/** Write the heartbeat row, unless that was done just now. Throws when the database cannot be written to. */
export async function beat() {
  if (last && Date.now() - last.at < WRITE_EVERY_MS) return { ...last, fresh: false };
  writing ??= write().finally(() => { writing = null; });
  return writing;
}

async function write() {
  const now = new Date();
  useOtherConnections();
  const row = await Promise.race([
    prisma.heartbeat.upsert({
      where: { id: ID },
      update: { count: { increment: 1 }, lastPingAt: now },
      create: { id: ID, count: 1, lastPingAt: now },
    }),
    timeout(TIMEOUT_MS),
  ]);
  last = { at: now.getTime(), count: row.count };
  return { ...last, fresh: true };
}

/** Call our own public address, which Render counts as traffic. */
export function startKeepAlive() {
  const minutes = settings.keepAliveMinutes;
  const url = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL;
  if (!process.env.RENDER || !minutes || !url) return () => {};

  let failures = 0;
  const ping = async () => {
    try {
      const res = await fetch(`${settings.appUrl}/health`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (failures) console.log('[KeepAlive] Healthy again.');
      failures = 0;
    } catch (err) {
      failures++;
      // Every failure at first, then once an hour or so.
      if (failures <= 3 || failures % 12 === 0) console.error(`[KeepAlive] Ping ${failures} failed: ${err.message}`);
    }
  };
  const timer = setInterval(ping, minutes * 60_000);
  timer.unref();
  console.log(`[KeepAlive] Pinging ${settings.appUrl}/health every ${minutes} minutes.`);
  return () => clearInterval(timer);
}
