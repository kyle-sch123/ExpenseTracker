// Runs the tests against a throw-away local Postgres database.
//
//   TEST_DATABASE_URL=postgresql://user:password@localhost:5432/tracker_test npm test
//
// Every test empties the tables, so this refuses anything that is not a local
// database with "test" in its name.

import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { globSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const databaseUrl = process.env.TEST_DATABASE_URL || 'postgresql://tracker:tracker@localhost:5432/tracker_test';

const { hostname, pathname } = new URL(databaseUrl);
if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname) || !/test/i.test(pathname)) {
  console.error(`Refusing to run: TEST_DATABASE_URL has to be a local database with "test" in its name, not ${hostname}${pathname}.`);
  process.exit(1);
}

// Nothing from .env may reach the tests: they use fake services.
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test',
  DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1', DOTENV_CONFIG_PATH: '/dev/null',
  ...(process.env.VERBOSE && { VERBOSE: '1' }), // show the app's own log
};
const run = args => spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' }).status ?? 1;

const only = process.argv.slice(2);
const files = only.length ? only : globSync('test/**/*.test.js', { cwd: ROOT }).sort();
process.exit(run(['scripts/db-deploy.js']) || run(['--test', '--test-reporter=spec', '--test-concurrency=1', ...files]));
