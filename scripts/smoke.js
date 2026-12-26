// Checks a running copy of the app from the outside, after a deploy for example:
//
//   npm run smoke -- https://your-app.onrender.com
//   npm run smoke -- https://your-app.onrender.com YOUR_TOKEN
//
// The token is the part behind "#token=" in your dashboard link. With it, the
// check also logs a few expenses to your account, has a sample slip read by the
// AI, and removes all of it again.

import { readFileSync } from 'node:fs';

const [address, token] = process.argv.slice(2);
if (!/^https?:\/\//.test(address || '')) {
  console.error('Usage: npm run smoke -- https://your-app.onrender.com [token]');
  process.exit(1);
}
const BASE = address.replace(/\/+$/, '');
const MARK = 'Smoke test';

let failures = 0;
async function check(what, run) {
  const started = Date.now();
  try {
    const detail = await run();
    console.log(`✔ ${what}${detail ? `: ${detail}` : ''} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (err) {
    failures++;
    console.log(`✖ ${what}: ${err.message}`);
  }
}
const expect = (ok, message) => { if (!ok) throw new Error(message); };

const request = (path, options = {}) => fetch(BASE + path, { redirect: 'manual', signal: AbortSignal.timeout(90_000), ...options });
async function api(method, path, body, headers) {
  const isFile = Buffer.isBuffer(body);
  const res = await request(`/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body && !isFile && { 'Content-Type': 'application/json' }), ...headers },
    body: body && !isFile ? JSON.stringify(body) : body,
  });
  const data = await res.json().catch(() => null);
  expect(res.ok, `${method} ${path.split('?')[0]} answered ${res.status}${data?.error ? `, "${data.error}"` : ''}`);
  return data;
}

// ── What anyone can reach ────────────────────────────────────────────────────

await check('The service is up', async () => {
  const res = await request('/livez'); // a sleeping free service needs about a minute
  expect(res.ok, `/livez answered ${res.status}`);
  return `version ${(await res.json()).commit || 'unknown'}`;
});
await check('The keep-alive ping writes to the database', async () => {
  const res = await request('/health');
  const data = await res.json().catch(() => ({}));
  expect(res.ok && data.db === 'ok', `/health answered ${res.status}, database "${data.db}"`);
  const age = (Date.now() - new Date(data.lastWrite)) / 1000;
  expect(age < 120, `the last write was ${Math.round(age)} seconds ago`);
  return `ping number ${data.pings}`;
});
await check('The dashboard loads, with its safety headers', async () => {
  const res = await request('/');
  expect(res.ok, `/ answered ${res.status}`);
  expect(/default-src 'none'/.test(res.headers.get('content-security-policy')), 'the content policy is missing');
});
await check('Strangers stay out', async () => {
  const [data, verify, message] = await Promise.all([
    request('/api/receipts'),
    request('/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1'),
    request('/webhook', { method: 'POST', body: '{"object":"whatsapp_business_account"}', headers: { 'Content-Type': 'application/json' } }),
  ]);
  expect(data.status === 401, `the API answered ${data.status} without a token`);
  expect(verify.status === 403, `the webhook answered ${verify.status} to a wrong verify token`);
  expect([401, 403].includes(message.status), `an unsigned message was answered with ${message.status}: is META_APP_SECRET set?`);
});

// ── With an account ──────────────────────────────────────────────────────────

if (token) {
  const added = [];
  const add = async body => { const { entry } = await api('POST', '/receipts', body); added.push(entry.id); return entry; };

  await check('The token opens the account', async () => { await api('GET', '/me'); });
  await check('An expense: add, change, find, total', async () => {
    const entry = await add({ merchant: MARK, amount: 12.34, category: 'groceries' });
    await api('PATCH', `/receipts/${entry.id}`, { amount: 23.45 });
    const { entries } = await api('GET', `/receipts?search=${encodeURIComponent(MARK)}`);
    expect(entries.some(e => e.id === entry.id && e.total === 23.45), 'the changed expense was not found');
    await api('GET', '/overview');
  });
  await check('Foreign money is converted', async () => {
    const entry = await add({ merchant: MARK, amount: 10, currency: 'USD', category: 'other' });
    expect(entry.homeTotal > 10, `$10 became ${entry.homeTotal}`);
    return `$10 is ${entry.homeTotal}`;
  });
  await check('A slip is read by the AI and stored', async () => {
    const result = await api('POST', '/receipts/upload', readFileSync(new URL('../test/fixtures/slip.png', import.meta.url)), { 'Content-Type': 'image/png' });
    if (result.entry && result.kind !== 'same-file') added.push(result.entry.id);
    expect(['entry', 'same-file'].includes(result.kind), `it answered "${result.kind}"${result.reason ? `, reason "${result.reason}"` : ''}`);
    const { entry } = result;
    const { url } = await api('GET', `/receipts/${entry.id}/file`);
    expect((await fetch(url)).ok, 'the stored picture cannot be opened');
    expect(entry.total === 277.83, `the total is 277.83, but it read ${entry.total}`);
    return `${entry.merchant}, ${entry.total}, ${entry.items?.length} items, VAT ${entry.tax}`;
  });
  await check('Excel, CSV, PDF and the slip archive download', async () => {
    const sizes = [];
    for (const format of ['xlsx', 'csv', 'pdf', 'zip']) {
      const { url } = await api('POST', '/exports', { format });
      const res = await request(url);
      expect(res.ok, `${format} answered ${res.status}`);
      sizes.push(`${format} ${Math.ceil((await res.arrayBuffer()).byteLength / 1024)} KB`);
    }
    return sizes.join(', ');
  });
  await check('Everything it added is removed again', async () => {
    for (const id of added) await api('DELETE', `/receipts/${id}`);
    const { entries } = await api('GET', `/receipts?search=${encodeURIComponent(MARK)}`);
    expect(!entries.length, `${entries.length} are still there`);
    return `${added.length} entries`;
  });
}

console.log(failures ? `\n${failures} of the checks failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
