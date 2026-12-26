import { PrismaClient } from '@prisma/client';
import { databaseUrl } from './config/database.js';

// A connection can go silent without being closed. Without a limit it keeps someone waiting for a quarter of an hour.
const ANSWER_WITHIN_MS = 30_000;
const PAUSE_MS = 1000;
const BROKEN = new Set(['P1008', 'P1017', 'P2024']); // no answer in time, connection closed, none free

function connect() {
  const base = new PrismaClient({
    datasourceUrl: databaseUrl(process.env.DATABASE_URL),
    // What the AI answered word for word is kept for "my data", and only read there.
    omit: { receipt: { rawJson: true } },
  });
  const client = base.$extends({
    query: {
      async $allOperations({ args, query }) {
        let timer;
        const late = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('The database did not answer in time.'), { code: 'P1008' })), ANSWER_WITHIN_MS);
        });
        try {
          return await Promise.race([query(args), late]);
        } catch (err) {
          if (BROKEN.has(err.code)) replace(client);
          throw err;
        } finally {
          clearTimeout(timer);
        }
      },
    },
  });
  return client;
}

/**
 * When one connection breaks or goes silent, the others most likely did too, and each
 * of them would fail another message. So everyone gets a new client with new ones. The
 * old one is left alone first: Prisma cannot close a client while a query starts on it.
 */
function replace(client) {
  if (client !== prisma) return;
  console.warn('[Database] A connection broke, so I open new ones.');
  prisma = connect();
  setTimeout(() => client.$disconnect().catch(() => {}), PAUSE_MS).unref();
}

let prisma = connect();
export { prisma as default }; // the one in use, also for who imported it earlier
