// Runs the real Express app against the fake services and a local database.

import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { ownDatabase } from './database.js';
import { startFakes } from './fakes.js';

const SECRET = 'app-secret';

// The app's own log lines, only with VERBOSE=1.
if (!process.env.VERBOSE) for (const kind of ['log', 'warn', 'error']) console[kind] = () => {};

/**
 * App code that a test file imports at the top connects before the file has its
 * own copy of the database. It would share one with other files, and they would
 * empty each other's tables.
 */
async function checkDatabase() {
  const { default: prisma } = await import('../../src/db.js');
  const [{ name }] = await prisma.$queryRaw`SELECT current_database() AS name`;
  if (new URL(process.env.DATABASE_URL).pathname === `/${name}`) return;
  await prisma.$disconnect();
  throw new Error('Import code that uses the database after startApp(), not at the top of the test file.');
}

/**
 * @param {{ port?: number, copyDatabase?: boolean }} options - a random port and
 *   an own copy of the database, unless told otherwise
 */
export async function startApp({ port = 0, copyDatabase = true } = {}) {
  const removeDatabase = copyDatabase ? await ownDatabase() : null;
  await checkDatabase();
  const fakes = await startFakes();
  Object.assign(process.env, { META_APP_SECRET: SECRET, VERIFY_TOKEN: 'verify-me', ADMIN_PHONE: '27829999999', APP_URL: 'https://tracker.test' });
  const db = await import('../../src/db.js');
  const { createServer } = await import('../../src/server.js');
  const { drain } = await import('../../src/routes/whatsapp.js');
  const { ensureAdmin } = await import('../../src/services/userService.js');
  const { currentRun } = await import('../../src/services/scheduler.js');
  const server = createServer().listen(port, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { state } = fakes;
  let counter = 0;

  const app = {
    state, base,
    get prisma() { return db.default; }, // there is a new one after a connection broke

    /** Empty every table and forget what was sent. */
    async reset() {
      await currentRun(); // started by an earlier /health
      const tables = await app.prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
      await app.prisma.$executeRawUnsafe(`TRUNCATE ${tables.map(t => `"${t.tablename}"`).join(', ')} CASCADE`);
      Object.assign(state, { sent: [], typing: [], aiAnswers: [], answerAi: null, aiRequests: [], problems: [], failSends: 0, refuses: null, storageWaits: null, mayCrash: false });
      state.media.clear(); state.uploads.clear(); state.files.clear();
      await ensureAdmin();
    },

    user: (data = {}) => app.prisma.user.create({ data: { phone: `2782${String(++counter).padStart(7, '0')}`, name: 'Sam', status: 'active', welcomed: true, ...data } }),

    async webhook(body, { secret = SECRET } = {}) {
      const raw = JSON.stringify(body);
      const res = await fetch(`${base}/webhook`, {
        method: 'POST', body: raw,
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` },
      });
      await drain();
      return res.status;
    },

    /** Deliver one message and return what the bot sent because of it. */
    async receive(user, message, { name = 'Profile Name' } = {}) {
      const from = typeof user === 'string' ? user : user.phone;
      const before = state.sent.length;
      const full = { id: `wamid.in.${++counter}`, from, timestamp: String(Math.floor(Date.now() / 1000)), ...message };
      app.lastId = full.id;
      const status = await app.webhook({
        object: 'whatsapp_business_account',
        entry: [{ id: 'x', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts: [{ wa_id: from, profile: { name } }], messages: [full] } }] }],
      });
      if (status !== 200) throw new Error(`Webhook answered ${status}`);
      if (state.problems?.length) throw new Error(`Meta would have rejected a message: ${state.problems.splice(0).join('; ')}`);
      const sent = state.sent.slice(before);
      const crash = !state.mayCrash && sent.find(m => /Something went wrong/.test(m.text));
      if (crash) throw new Error(`The bot crashed on ${JSON.stringify(message).slice(0, 200)}: ${crash.text}`);
      return sent;
    },
    say: (user, text, extra) => app.receive(user, { type: 'text', text: { body: text }, ...extra }),
    replyTo: (user, messageId, text) => app.say(user, text, { context: { id: messageId } }),
    tap: (user, id, title = 'x') => app.receive(user, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } }),

    /**
     * A conversation: [what they say, what the answer must contain, ...]. A title in
     * square brackets taps that button of the answer before.
     * @param {{ single?: boolean }} [options] - single: every message gets exactly one answer
     * @returns {Promise<Object[]>} the last answer
     */
    async talk(user, lines, { single = false } = {}) {
      let last = [];
      for (const [text, ...expected] of lines) {
        const title = text.match(/^\[(.+)\]$/)?.[1];
        const button = title && last.flatMap(m => [...m.buttons, ...m.rows]).find(b => b.title.includes(title));
        if (title) assert.ok(button, `no button "${title}" in ${JSON.stringify(last)}`);
        last = await (title ? app.tap(user, button.id) : app.say(user, text));
        if (single) assert.equal(last.length, 1, `"${text}" should get one answer, but got ${last.length}`);
        const answer = last.map(m => m.text).join('\n~\n');
        for (const e of expected) assert.ok(e instanceof RegExp ? e.test(answer) : answer.includes(e), `"${text}" should say ${e}, but said:\n${answer}`);
      }
      return last;
    },

    file(buffer = jpeg(), mimeType = 'image/jpeg') {
      const id = `media-${++counter}`;
      state.media.set(id, { buffer: Buffer.from(buffer), mimeType });
      return id;
    },
    photo: (user, answer, { caption, buffer } = {}) => {
      state.aiAnswers.push(...[].concat(answer || []));
      return app.receive(user, { type: 'image', image: { id: app.file(buffer), mime_type: 'image/jpeg', ...(caption && { caption }) } });
    },

    async api(user, method, path, body, headers = {}) {
      const isRaw = Buffer.isBuffer(body);
      const res = await fetch(`${base}/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${user.dashboardToken}`, ...(body !== undefined && !isRaw && { 'Content-Type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body),
      });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: res.status, data };
    },

    async stop() {
      await currentRun();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await app.prisma.$disconnect();
      await fakes.stop();
      await removeDatabase?.();
    },
  };
  return app;
}

/** Just enough of a photo to be recognised as one. */
export const jpeg = (text = randomBytes(64)) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(text)]);

/** What Gemini would answer for a slip. */
export const slip = (fields = {}) => ({
  document_type: 'receipt', readable: true, merchant: 'Checkers', merchant_address: '1 Main Rd', vat_number: '4123456789',
  invoice_number: 'INV-1', date: new Date().toISOString().slice(0, 10), time: '14:05', currency: 'ZAR',
  items: [{ name: 'Milk 2L', quantity: 1, unit_price: 35, total: 35 }, { name: 'Bananas', quantity: 0.752, unit_price: 19.99, total: 15.03 }],
  subtotal: null, vat: 4.57, tip: null, total: 50.03, is_refund: false, payment_method: 'Card', category: 'groceries',
  warranty_months: null, return_days: null, unsure: [], ...fields,
});

/** What Gemini would answer for a sentence or voice note. */
export const heard = (fields = {}) => ({
  intent: 'log', entries: [],
  query: { metric: 'none', category: 'none', merchant: null, item: null, payment_method: null, business_only: false, from: null, to: null, compare_from: null, compare_to: null },
  ...fields,
});
