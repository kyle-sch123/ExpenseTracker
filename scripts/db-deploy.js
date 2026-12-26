// Applies database migrations. Runs as part of `npm run build` on Render.
//
// Plain `prisma migrate deploy` fails with P3005 on a database whose tables were
// created before migrations were committed, which fails the whole build. This
// wrapper recognises that case, marks the baseline as already applied, and
// carries on. It is safe to run on every deploy.

import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = '0_init';
const BASELINE_TABLES = ['User', 'Receipt', 'ReceiptItem'];
const MAX_ATTEMPTS = 4;

/**
 * Migrations need a session, which Supabase's transaction pooler (port 6543)
 * does not give them. The same host serves session mode on port 5432.
 */
export function migrationUrl(env = process.env) {
  if (env.DIRECT_URL) return env.DIRECT_URL;
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set');

  const url = new URL(env.DATABASE_URL);
  if (url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') {
    url.port = '5432';
    url.searchParams.delete('pgbouncer');
    url.searchParams.delete('connection_limit');
  }
  return url.toString();
}

function prisma(args, databaseUrl) {
  const bin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'prisma.cmd' : 'prisma');
  const run = spawnSync(bin, args, {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (run.error) throw run.error;
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  process.stdout.write(output);
  return { ok: run.status === 0, output };
}

/** Only baseline a database that really holds this app's tables. */
async function hasBaselineTables(databaseUrl) {
  const { PrismaClient } = await import('@prisma/client');
  const client = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const rows = await client.$queryRaw`
      SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`;
    const present = new Set(rows.map(r => r.table_name));
    return BASELINE_TABLES.every(t => present.has(t));
  } finally {
    await client.$disconnect();
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function deploy() {
  const url = migrationUrl();

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const result = prisma(['migrate', 'deploy'], url);
    if (result.ok) return;

    if (result.output.includes('P3005')) {
      if (!(await hasBaselineTables(url))) {
        throw new Error(
          'This database already contains tables that are not ours. Point DATABASE_URL at an empty ' +
          'database, or give the app its own schema by adding ?schema=expense_tracker to the URL.'
        );
      }
      console.log(`[db-deploy] Existing database without migration history: marking ${BASELINE} as applied.`);
      if (!prisma(['migrate', 'resolve', '--applied', BASELINE], url).ok) break;
      continue;
    }

    // P1001/P1002: database unreachable, e.g. a Supabase project still waking up.
    if (/P100[12]/.test(result.output) && attempt < MAX_ATTEMPTS) {
      const wait = attempt * 5000;
      console.log(`[db-deploy] Database not reachable yet, retrying in ${wait / 1000}s...`);
      await sleep(wait);
      continue;
    }
    break;
  }
  throw new Error('Migrations were not applied. See the Prisma output above.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  deploy().catch(err => {
    console.error(`[db-deploy] ${err.message}`);
    process.exit(1);
  });
}
