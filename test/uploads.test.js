// An upload that stands still must not keep everyone else's photos waiting.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { jpeg, slip, startApp } from './helpers/app.js';

const app = await startApp();
after(() => app.stop());

test('an upload that stops halfway is broken off, and the next one gets its turn', async () => {
  await app.reset();
  const user = await app.user();
  const { hostname, port } = new URL(app.base);
  const socket = net.connect(port, hostname);
  let answer = '';
  socket.on('data', chunk => { answer += chunk; });
  const closed = new Promise(resolve => socket.on('close', resolve));
  socket.write(`POST /api/receipts/upload HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${user.dashboardToken}\r\nContent-Type: image/jpeg\r\nContent-Length: ${13 * 1024 * 1024}\r\n\r\n`);
  socket.write(jpeg());
  await new Promise(resolve => setTimeout(resolve, 300));

  // It has reserved the memory for a big file, so this photo waits, but not for minutes.
  const buffer = Buffer.concat([jpeg(), Buffer.alloc(4 * 1024 * 1024)]);
  const [photo] = await app.photo(user, slip({ merchant: 'Checkers', total: 50.03 }), { buffer });
  assert.match(photo.text, /Checkers/);
  await closed;
  assert.match(answer, /^HTTP\/1\.1 408 [\s\S]*The upload stopped halfway/);
  assert.equal(await app.prisma.receipt.count(), 1);
});
