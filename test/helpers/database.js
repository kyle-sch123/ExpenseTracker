// Every test file works in its own copy of the test database, so files can run
// side by side. Needs a database user that may create databases.

import path from 'node:path';
import { PrismaClient } from '@prisma/client';

/** Postgres refuses while anyone else is connected, such as its own clean-up. That is gone in a moment. */
async function patiently(work) {
  for (let tries = 1; ; tries++) {
    try { return await work(); } catch (err) {
      if (tries === 6 || !/being accessed by other users|denied to terminate process/.test(err.message)) throw err;
      await new Promise(resolve => setTimeout(resolve, 100 * tries));
    }
  }
}

/** Copy the empty, migrated database and point the app at the copy. */
export async function ownDatabase() {
  const url = new URL(process.env.DATABASE_URL); // may lead through a connection pooler, as in production
  const direct = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL);
  const original = url.pathname.slice(1);
  if (!/test/i.test(original)) throw new Error(`"${original}" is not a test database. Start the tests with npm test.`);
  const copy = `${original}_${path.basename(process.argv[1]).replace(/\W.*$/, '').toLowerCase()}`;
  direct.pathname = '/postgres';
  const server = new PrismaClient({ datasourceUrl: direct.href });
  const drop = () => patiently(() => server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`));
  await drop();
  await patiently(() => server.$executeRawUnsafe(`CREATE DATABASE "${copy}" TEMPLATE "${original}"`));
  url.pathname = `/${copy}`;
  direct.pathname = `/${copy}`;
  process.env.DATABASE_URL = url.href;
  process.env.DIRECT_URL = direct.href;
  return async () => { await drop(); await server.$disconnect(); };
}
