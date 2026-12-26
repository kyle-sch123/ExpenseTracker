// Stand-ins for Meta, Gemini, the exchange-rate service and Supabase Storage,
// all on one local server. They record what they receive.

import http from 'node:http';

const read = req => new Promise(resolve => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks)));
});

/** A sent WhatsApp message in a form that is easy to check. */
function simplify(message) {
  const i = message.interactive;
  return {
    to: message.to || message.recipient,
    type: message.type,
    text: message.text?.body ?? i?.body?.text ?? message.document?.caption ?? '',
    buttons: (i?.action?.buttons || []).map(b => b.reply),
    rows: (i?.action?.sections || []).flatMap(s => s.rows),
    link: i?.action?.parameters?.url,
    document: message.document,
    raw: message,
  };
}

export async function startFakes() {
  const state = {
    sent: [], typing: [], media: new Map(), uploads: new Map(), aiAnswers: [], aiRequests: [],
    rates: { USD: 18, EUR: 20, GBP: 23 }, files: new Map(), bucket: { public: true }, failSends: 0,
  };
  let counter = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    const body = await read(req);
    const json = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    const parts = url.pathname.split('/').filter(Boolean);

    // ── Meta ──
    if (parts[0] === 'graph') {
      if (parts[2] === 'messages') {
        const message = JSON.parse(body);
        if (message.status === 'read') { state.typing.push(message.message_id); return json({ success: true }); }
        if (state.refuses?.(body)) return json({ error: { message: 'Fake failure', code: 131000 } }, 400);
        if (state.failSends > 0) { state.failSends--; return json({ error: { message: 'Fake failure', code: 131000 } }, 400); }
        const problem = checkLimits(message);
        if (problem) { state.problems = [...(state.problems || []), problem]; return json({ error: { message: problem, code: 100 } }, 400); }
        state.sent.push(simplify(message));
        return json({ messages: [{ id: `wamid.out.${++counter}` }] });
      }
      if (parts[2] === 'media') {
        const id = `upload-${++counter}`;
        state.uploads.set(id, { type: req.headers['content-type'], body });
        return json({ id });
      }
      const media = state.media.get(parts[1]);
      if (!media) return json({ error: { message: 'No such media', code: 100 } }, 404);
      return json({ url: `http://${req.headers.host}/media/${parts[1]}`, mime_type: media.mimeType, file_size: media.buffer.length });
    }
    if (parts[0] === 'media') { res.end(state.media.get(parts[1]).buffer); return undefined; }

    // ── Gemini ──
    if (parts[0] === 'gemini') {
      const request = JSON.parse(body);
      state.aiRequests.push({ model: parts[2].split(':')[0], request });
      const answer = state.aiAnswers.shift() || state.answerAi?.(request) || { status: 500, error: 'No fake answer prepared' };
      if (answer.hangUp) return req.socket.destroy();
      if (answer.status) return json({ error: { message: answer.error || 'Fake error' } }, answer.status);
      return json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }] });
    }

    // ── Exchange rates ──
    if (parts[0] === 'fx') {
      const [, , , base, quote] = parts;
      const inRand = code => (code.toUpperCase() === 'ZAR' ? 1 : state.rates[code.toUpperCase()]);
      if (!inRand(base) || !inRand(quote)) return json({ message: 'unknown currency' }, 422);
      return json({ date: url.searchParams.get('date'), base, quote, rate: inRand(base) / inRand(quote) });
    }
    if (parts[0] === 'fx-fallback') {
      const base = parts.at(-1).split('.')[0];
      const rates = state.fallbackRates?.[base];
      return rates ? json({ [base]: rates }) : json({}, 404);
    }

    // ── Supabase Storage ──
    if (parts[0] === 'storage') {
      const [, , kind, ...rest] = parts;
      if (kind === 'bucket') {
        if (req.method === 'GET') return state.bucket ? json({ id: 'receipts', name: 'receipts', ...state.bucket }) : json({ error: 'not found', message: 'Bucket not found', statusCode: '404' }, 404);
        state.bucket = { public: JSON.parse(body).public };
        return json({ message: 'ok', name: 'receipts' });
      }
      if (req.method === 'DELETE') {
        state.deletes = (state.deletes || 0) + 1;
        await state.storageWaits;
        const { prefixes } = JSON.parse(body);
        for (const path of prefixes) state.files.delete(path);
        return json(prefixes.map(name => ({ name })));
      }
      const path = decodeURIComponent(rest[rest.length - 1]);
      if (rest[0] === 'sign' && req.method === 'POST') {
        return state.files.has(path) ? json({ signedURL: `/object/sign/receipts/${path}?token=fake` }) : json({ message: 'Object not found' }, 400);
      }
      if (req.method === 'POST') { state.files.set(path, { body, type: req.headers['content-type'] }); return json({ Key: `receipts/${path}`, Id: path }); }
      const file = state.files.get(path);
      if (!file) return json({ message: 'not found' }, 404);
      res.writeHead(200, { 'Content-Type': file.type });
      res.end(file.body);
      return undefined;
    }
    return json({ error: `Unexpected request ${req.method} ${req.url}` }, 404);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, {
    GRAPH_API_BASE: `${base}/graph`, WHATSAPP_TOKEN: 'fake', WHATSAPP_PHONE_ID: 'phone-id',
    GEMINI_API_BASE: `${base}/gemini`, GEMINI_API_KEY: 'fake', GEMINI_MODELS: 'model-a,model-b',
    FX_API_BASE: `${base}/fx`, FX_FALLBACK_BASE: `${base}/fx-fallback`,
    SUPABASE_URL: base, SUPABASE_SERVICE_KEY: 'fake',
  });
  return { state, base, stop: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}

/** Meta rejects messages that break its limits, so the fake does too. */
function checkLimits(message) {
  const length = text => [...String(text ?? '')].length;
  if (message.type === 'text') return length(message.text.body) > 4096 || !message.text.body ? 'Text length' : null;
  if (message.type !== 'interactive') return null;
  const { type, body, action } = message.interactive;
  if (!body?.text) return 'Empty body';
  if (length(body.text) > (type === 'list' ? 4096 : 1024)) return `Body too long for ${type}: ${length(body.text)}`;
  if (type === 'button') {
    if (action.buttons.length < 1 || action.buttons.length > 3) return 'One to three buttons';
    const ids = action.buttons.map(b => b.reply.id);
    if (new Set(ids).size !== ids.length) return 'Button ids must differ';
    const titles = action.buttons.map(b => b.reply.title);
    if (new Set(titles).size !== titles.length) return 'Button titles must differ';
    if (action.buttons.some(b => !b.reply.title || length(b.reply.title) > 20 || length(b.reply.id) > 256 || !b.reply.id)) return `Button title or id: ${JSON.stringify(action.buttons)}`;
  }
  if (type === 'list') {
    const rows = action.sections.flatMap(s => s.rows);
    if (!rows.length || rows.length > 10) return 'One to ten rows';
    if (length(action.button) > 20) return 'List button too long';
    if (rows.some(r => !r.title || length(r.title) > 24 || length(r.description) > 72 || length(r.id) > 200)) return `Row too long: ${JSON.stringify(rows)}`;
  }
  return null;
}
