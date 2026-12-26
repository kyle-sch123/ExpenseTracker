// One-time download links. A browser cannot send our access header with a plain
// download, and the token must not end up in an address, so the dashboard asks
// for a ticket first.

import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { buildExport, buildLogbook, streamZip } from '../services/exporter.js';

const VALID_MS = 60_000;
const tickets = new Map();

export function createTicket(job) {
  const now = Date.now();
  for (const [id, t] of tickets) if (t.until < now) tickets.delete(id);
  const id = randomUUID();
  tickets.set(id, { ...job, until: now + VALID_MS });
  return `/download/${id}`;
}

const router = Router();

router.get('/:ticket', async (req, res, next) => {
  const job = tickets.get(req.params.ticket);
  tickets.delete(req.params.ticket);
  if (!job || job.until < Date.now()) {
    res.status(410).type('text/plain').send('This download link has expired. Please start the download again from your dashboard.');
    return;
  }
  res.set('Cache-Control', 'no-store');
  try {
    if (job.format === 'zip') { await streamZip(job.user, job.period, job.filters, res); return; }
    const file = job.what === 'logbook'
      ? await buildLogbook(job.user, job.period)
      : await buildExport(job.user, job.format, job.period, job.filters);
    res.type(file.mimeType).attachment(file.filename).send(file.buffer);
  } catch (err) {
    if (!res.headersSent && ['EMPTY', 'TOO_MANY'].includes(err.code)) { res.status(err.status).type('text/plain').send(err.message); return; }
    next(err);
  }
});

export default router;
