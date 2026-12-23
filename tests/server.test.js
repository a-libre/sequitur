'use strict';
/* Tests of the server side: prompt building, the gateway call, the page reader and its network guard.
 * Nothing here touches the network. Run with: node --test tests/server.test.js */

const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');

const ask = require('../api/ask.js');
const status = require('../api/status.js');
const gateway = require('../server/gateway.js');
const guard = require('../server/guard.js');
const netsafe = require('../server/net.js');
const reader = require('../server/reader.js');

const TEXT = 'All swans that anyone has recorded in Europe are white. Therefore every swan in the world is white, and we can stop looking.';
const cfg = gateway.config({ SEQ_MODEL: 'anthropic/claude-haiku-5.5', SEQ_FREE: 'on' }, {});

function fakeRes() {
  return {
    statusCode: 0, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b ? JSON.parse(b) : null; }
  };
}
function fakeReq(over) {
  return Object.assign({ method: 'POST', headers: { 'x-sequitur': '1', host: 'sequitur.test', 'x-forwarded-for': '203.0.113.9', 'x-vercel-oidc-token': 'tok' }, body: {} }, over || {});
}
function withEnv(env, fn) {
  const keep = {};
  for (const k of Object.keys(env)) { keep[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  const restore = () => { for (const k of Object.keys(env)) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } };
  return Promise.resolve().then(fn).finally(restore);
}
function withFetch(impl, fn) {
  const real = global.fetch;
  global.fetch = impl;
  return Promise.resolve().then(fn).finally(() => { global.fetch = real; });
}
const gatewayOk = (text, finish) => async () => new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: finish || 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7 } }), { status: 200 });
const gatewayErr = (code, type, message) => async () => new Response(JSON.stringify({ error: { type, message } }), { status: code });

test('prompts are built on the server from the stage templates', () => {
  const starts = {
    map: [[TEXT], 'You are the first stage'],
    numbers: [[TEXT], 'You are the extraction stage'],
    formal: [[TEXT, { nodes: [], steps: [] }], 'You are the second stage'],
    fix: [[[{ argument: 'A1', line: 'P1', formula: 'x', error: 'bad' }]], 'Some formulas you wrote'],
    repair: [[TEXT, [{ id: 'A1' }], 1], 'You are the repair stage'],
    appraise: [[TEXT, { thesis: 't', arguments: [] }], 'You are the final stage']
  };
  for (const [stage, [args, start]] of Object.entries(starts)) {
    const out = ask.build({ stage, args }, cfg);
    assert.ok(out.prompt && out.prompt.startsWith(start), stage + ' builds its own prompt');
    assert.ok(!out.prompt.includes('could not be read as JSON'));
    const again = ask.build({ stage, args, retry: true }, cfg);
    assert.ok(again.prompt.endsWith('with no text before or after it.'), stage + ' retry asks for JSON only');
  }
});

test('requests that are not a Sequitur stage are refused', () => {
  const bad = [
    { stage: 'chat', args: [TEXT] },
    { stage: 'constructor', args: [TEXT] },
    { stage: '__proto__', args: [TEXT] },
    { stage: 'SYNTAX', args: [] },
    { stage: 'map', args: [] },
    { stage: 'map', args: [TEXT, 'extra'] },
    { stage: 'map', args: ['too short'] },
    { stage: 'map', args: [{ text: TEXT }] },
    { stage: 'map' },
    { stage: 'formal', args: [TEXT, 'not an object'] },
    { stage: 'formal', args: [TEXT, null] },
    { stage: 'repair', args: [TEXT, [], 3] },
    { stage: 'repair', args: [TEXT, [], '1'] }
  ];
  for (const b of bad) {
    const out = ask.build(b, cfg);
    assert.equal(out.prompt, undefined, JSON.stringify(b).slice(0, 60));
    assert.equal(out.http, 400);
    assert.equal(out.code, 'bad_request');
  }
});

test('length limits', () => {
  const long = 'word '.repeat(9000);   // 45,000 characters
  assert.deepEqual(ask.build({ stage: 'map', args: [long] }, cfg), { http: 413, code: 'too_long' });
  const roomy = gateway.config({ SEQ_MODEL: 'm/x', SEQ_FREE: 'on', SEQ_MAX_CHARS: '60000' }, {});
  assert.ok(ask.build({ stage: 'map', args: [long] }, roomy).prompt);
  const big = { blob: 'x'.repeat(160000) };
  assert.deepEqual(ask.build({ stage: 'formal', args: [TEXT, big] }, cfg), { http: 413, code: 'prompt_too_large' });
});

test('settings come from the environment', () => {
  assert.equal(gateway.config({}, {}).free, false);
  assert.equal(gateway.config({ SEQ_FREE: 'on' }, {}).free, false, 'free checks need a model');
  assert.equal(gateway.config({ SEQ_FREE: 'yes', SEQ_MODEL: 'a/b' }, {}).free, false, 'only "on" turns free checks on');
  assert.equal(gateway.config({}, {}).effort, '', 'by default the model decides how hard to think');
  assert.equal(gateway.config({}, { effort: 'Low' }).effort, 'low');
  assert.equal(gateway.config({ SEQ_EFFORT: 'medium' }, { effort: 'low' }).effort, 'medium');
  assert.equal(gateway.config({}, { effort: 'ludicrous' }).effort, '');
  assert.equal(gateway.config({}, {}).quickEffort, 'low', 'the quicker setting thinks less');
  assert.equal(gateway.config({ SEQ_QUICK_EFFORT: 'minimal' }, { quickEffort: 'medium' }).quickEffort, 'minimal');
  const c = gateway.config({ SEQ_FREE: 'on', SEQ_MODEL: ' openai/gpt-5.6-luna ', SEQ_ALLOW_MODELS: 'a/b, c/d ,', SEQ_MAX_CHARS: '5', SEQ_ARTIFACT_URL: 'https://evil.example/x' }, {});
  assert.equal(c.free, true);
  assert.deepEqual(c.model, { id: 'openai/gpt-5.6-luna', label: 'GPT 5.6 Luna' });
  assert.deepEqual(c.allow, ['a/b', 'c/d']);
  assert.equal(c.maxChars, 40000, 'a silly limit falls back to the default');
  assert.equal(c.artifactUrl, '', 'only a claude.ai address is offered');
  assert.equal(gateway.config({ SEQ_ARTIFACT_URL: 'https://claude.ai/artifact/abc' }, {}).artifactUrl, 'https://claude.ai/artifact/abc');

  // the file in the repository supplies the settings, and an environment variable overrides it
  const file = { free: true, model: 'zai/glm-5.3-flash', maxChars: 30000, maxOutput: 9000, allowModels: ['a/b', 'c/d'], artifactUrl: 'https://claude.ai/artifact/xyz' };
  const f = gateway.config({}, file);
  assert.deepEqual(f, { effort: '', quickEffort: 'low', free: true, model: { id: 'zai/glm-5.3-flash', label: 'GLM 5.3 Flash' }, allow: ['a/b', 'c/d'], maxChars: 30000, maxOutput: 9000, rateMax: 60, artifactUrl: 'https://claude.ai/artifact/xyz' });
  assert.equal(gateway.config({}, { rateMax: 500 }).rateMax, 500);
  assert.equal(gateway.config({ SEQ_RATE_MAX: '0' }, {}).rateMax, 60);
  assert.equal(gateway.config({ SEQ_FREE: 'off' }, file).free, false, 'the environment can switch free checks off');
  assert.equal(gateway.config({ SEQ_MODEL: 'openai/gpt-5.6-luna' }, file).model.id, 'openai/gpt-5.6-luna');
  assert.deepEqual(gateway.config({ VERCEL_ENV: 'preview' }, file).allow, ['a/b', 'c/d']);
  assert.deepEqual(gateway.config({ VERCEL_ENV: 'production' }, file).allow, [], 'the live site never lets a request choose its model');
  assert.deepEqual(gateway.config({ VERCEL_ENV: 'production', SEQ_ALLOW_MODELS: 'a/b' }, file).allow, []);
  assert.equal(gateway.config({}, { free: 'true', model: 'a/b' }).free, false, 'only a real true in the file turns free checks on');
  // the file that ships in the repository keeps free checks off until they are switched on deliberately
  const shipped = require('../sequitur.config.json');
  assert.equal(typeof shipped.free, 'boolean');
  assert.deepEqual(shipped.allowModels, [], 'no request may choose a model on the main branch');
  assert.equal(gateway.label('vendor/some-new_model'), 'Some New Model');
  assert.equal(gateway.label('openai/gpt-oss-120b'), 'GPT OSS 120B');
});

test('the gateway call maps answers and failures', async () => {
  const base = { model: 'm/x', prompt: 'p', token: 't', maxOutput: 100 };
  let seen;
  let out = await gateway.complete(Object.assign({ fetch: async (url, init) => { seen = { url, init }; return gatewayOk('{"a":1}')(); } }, base));
  assert.deepEqual(out, { ok: true, text: '{"a":1}', truncated: false, usage: { input: 11, output: 7 } });
  assert.equal(seen.url, gateway.GATEWAY);
  assert.equal(seen.init.headers.authorization, 'Bearer t');
  assert.deepEqual(JSON.parse(seen.init.body), { model: 'm/x', messages: [{ role: 'user', content: 'p' }], max_tokens: 100 });
  await gateway.complete(Object.assign({ fetch: async (url, init) => { seen = { url, init }; return gatewayOk('{}')(); }, effort: 'low' }, base));
  assert.deepEqual(JSON.parse(seen.init.body).reasoning, { effort: 'low' }, 'an effort is passed on to the gateway');

  out = await gateway.complete(Object.assign({ fetch: gatewayOk('{"a":', 'length') }, base));
  assert.equal(out.truncated, true);
  out = await gateway.complete(Object.assign({ fetch: gatewayOk('', 'length') }, base));
  assert.deepEqual(out, { ok: false, http: 422, code: 'truncated' });
  out = await gateway.complete(Object.assign({ fetch: gatewayOk('', 'content_filter') }, base));
  assert.equal(out.code, 'refused');
  out = await gateway.complete(Object.assign({ fetch: gatewayOk('') }, base));
  assert.equal(out.code, 'empty_completion');

  const quiet = console.error; console.error = () => {};
  try {
    out = await gateway.complete(Object.assign({ fetch: gatewayErr(402, 'quota_for_entity_exceeded', 'Project budget exceeded. Current spend: $20.00, limit: $20.00.') }, base));
    assert.deepEqual([out.ok, out.http, out.code], [false, 402, 'budget_exhausted']);
    assert.ok(out.detail.startsWith('402 quota_for_entity_exceeded'));
    out = await gateway.complete(Object.assign({ fetch: gatewayErr(402, 'insufficient_funds', 'Add credits to continue.') }, base));
    assert.deepEqual([out.http, out.code], [402, 'free_off']);
    // a rate-limited call is sent again after a pause, and only a model that stays busy is reported as busy
    let tries = 0;
    out = await gateway.complete(Object.assign({ backoffMs: [1, 1], fetch: async () => { tries++; return gatewayErr(429, 'rate_limit_exceeded', 'Rate limit exceeded')(); } }, base));
    assert.equal(out.code, 'busy');
    assert.equal(tries, 3, 'one call and two more tries');
    tries = 0;
    out = await gateway.complete(Object.assign({ backoffMs: [1, 1, 1], fetch: async () => (++tries < 3 ? gatewayErr(429, 'rate_limit_exceeded', 'Rate limit exceeded')() : gatewayOk('{"late":true}')()) }, base));
    assert.deepEqual([out.ok, out.text, tries], [true, '{"late":true}', 3]);
    const t0 = Date.now();
    tries = 0;
    out = await gateway.complete(Object.assign({ backoffMs: [5000], fetch: async () => (++tries < 2 ? new Response('{"error":{"type":"rate_limit_exceeded"}}', { status: 429, headers: { 'retry-after': '0' } }) : gatewayOk('{}')()) }, base));
    assert.ok(out.ok && Date.now() - t0 < 1500, 'a retry-after header is honoured');
    out = await gateway.complete(Object.assign({ fetch: gatewayErr(401, 'authentication_error', 'no') }, base));
    assert.deepEqual([out.http, out.code], [503, 'free_off']);
    out = await gateway.complete(Object.assign({ fetch: gatewayErr(400, 'invalid_request_error', 'This model has a maximum context length of 10 tokens') }, base));
    assert.equal(out.code, 'prompt_too_large');
    out = await gateway.complete(Object.assign({ fetch: gatewayErr(500, 'server_error', 'oops') }, base));
    assert.equal(out.code, 'upstream_error');
    out = await gateway.complete(Object.assign({ fetch: async () => { throw new Error('socket hang up'); } }, base));
    assert.deepEqual(out, { ok: false, http: 502, code: 'upstream_error' });
  } finally { console.error = quiet; }
});

test('POST /api/ask end to end, with the gateway stubbed', async () => {
  const env = { SEQ_MODEL: 'anthropic/claude-haiku-5.5', SEQ_FREE: 'on', SEQ_ALLOW_MODELS: undefined, SEQ_MAX_CHARS: undefined, SEQ_MAX_OUTPUT: undefined, VERCEL_OIDC_TOKEN: undefined, VERCEL_ENV: undefined };
  await withEnv(env, async () => {
    let sent;
    await withFetch(async (url, init) => { sent = JSON.parse(init.body); return gatewayOk('{"nodes":[]}')(); }, async () => {
      const res = fakeRes();
      await ask(fakeReq({ body: { stage: 'map', args: [TEXT] } }), res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, { text: '{"nodes":[]}', truncated: false, model: 'Claude Haiku 5.5', usage: { input: 11, output: 7 } });
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(sent.model, 'anthropic/claude-haiku-5.5');
      assert.ok(sent.messages[0].content.startsWith('You are the first stage'));
      assert.ok(sent.messages[0].content.includes(TEXT));

      // a request cannot choose its own model on a normal deployment
      const res2 = fakeRes();
      await ask(fakeReq({ body: { stage: 'map', args: [TEXT], model: 'anthropic/claude-sonnet-5.5' } }), res2);
      assert.equal(res2.statusCode, 400);

      // other methods, other sites and requests without the page's header are refused
      for (const req of [fakeReq({ method: 'GET' }), fakeReq({ headers: { host: 'sequitur.test' } }),
        fakeReq({ headers: { 'x-sequitur': '1', host: 'sequitur.test', origin: 'https://elsewhere.example' } })]) {
        const r = fakeRes(); await ask(req, r);
        assert.ok(r.statusCode === 405 || r.statusCode === 403);
      }
      const same = fakeRes();
      await ask(fakeReq({ headers: { 'x-sequitur': '1', host: 'sequitur.test', origin: 'https://sequitur.test', 'x-vercel-oidc-token': 'tok', 'x-forwarded-for': '203.0.113.10' }, body: { stage: 'numbers', args: [TEXT] } }), same);
      assert.equal(same.statusCode, 200);

      // a body that arrives as text is still read
      const r3 = fakeRes();
      await ask(fakeReq({ body: JSON.stringify({ stage: 'map', args: [TEXT] }) }), r3);
      assert.equal(r3.statusCode, 200);
      const r4 = fakeRes();
      await ask(fakeReq({ body: 'not json' }), r4);
      assert.equal(r4.statusCode, 400);
    });
  });

  // a test deployment may allow named models
  await withEnv(Object.assign({}, env, { SEQ_ALLOW_MODELS: 'openai/gpt-5.6-luna' }), async () => {
    let sent;
    await withFetch(async (url, init) => { sent = JSON.parse(init.body); return gatewayOk('{}')(); }, async () => {
      const res = fakeRes();
      await ask(fakeReq({ body: { stage: 'map', args: [TEXT], model: 'openai/gpt-5.6-luna' } }), res);
      assert.equal(res.statusCode, 200);
      assert.equal(sent.model, 'openai/gpt-5.6-luna');
      assert.equal(res.body.model, 'GPT 5.6 Luna');
    });
  });

  // free checks switched off, a missing credential, and a spent budget
  await withEnv(Object.assign({}, env, { SEQ_FREE: 'off' }), async () => {
    const res = fakeRes();
    await ask(fakeReq({ body: { stage: 'map', args: [TEXT] } }), res);
    assert.deepEqual([res.statusCode, res.body], [503, { code: 'free_off' }]);
  });
  const quiet = console.error; console.error = () => {};
  try {
    await withEnv(env, async () => {
      const res = fakeRes();
      const req = fakeReq({ body: { stage: 'map', args: [TEXT] } });
      delete req.headers['x-vercel-oidc-token'];
      await ask(req, res);
      assert.deepEqual([res.statusCode, res.body], [503, { code: 'free_off' }]);
      await withFetch(gatewayErr(402, 'quota_for_entity_exceeded', 'Project budget exceeded.'), async () => {
        const r = fakeRes();
        await ask(fakeReq({ body: { stage: 'map', args: [TEXT] } }), r);
        assert.equal(r.statusCode, 402);
        assert.equal(r.body.code, 'budget_exhausted');
        assert.ok(r.body.detail, 'a test deployment reports the reason');
        await withEnv({ VERCEL_ENV: 'production' }, async () => {
          const live = fakeRes();
          await ask(fakeReq({ body: { stage: 'map', args: [TEXT] } }), live);
          assert.deepEqual([live.statusCode, live.body], [402, { code: 'budget_exhausted' }], 'the live site gives the code only');
        });
      });
    });
  } finally { console.error = quiet; }
});

test('the in-memory limiter stops a burst from one address', async () => {
  const allow = guard.limiter(3, 60000);
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('a'), allow('b')], [true, true, true, false, true]);
  await withEnv({ SEQ_MODEL: 'anthropic/claude-haiku-5.5', SEQ_FREE: 'on' }, async () => {
    await withFetch(gatewayOk('{}'), async () => {
      // the route's own limit is the one this repository sets, so the test reads it
      let last = 0;
      const max = gateway.config({}).rateMax;
      for (let i = 0; i < max + 1; i++) {
        const res = fakeRes();
        await ask(fakeReq({ headers: { 'x-sequitur': '1', host: 'h.test', 'x-forwarded-for': '198.51.100.77', 'x-vercel-oidc-token': 't' }, body: { stage: 'map', args: [TEXT] } }), res);
        last = res.statusCode;
        if (i < max) assert.equal(res.statusCode, 200);
      }
      assert.equal(last, 429);
    });
  });
});

test('GET /api/status describes the site without calling a model', async () => {
  await withEnv({ SEQ_MODEL: 'zai/glm-5.3-flash', SEQ_FREE: 'on', SEQ_MAX_CHARS: '30000', SEQ_ARTIFACT_URL: undefined }, async () => {
    const res = fakeRes();
    status(fakeReq({ method: 'GET' }), res);
    assert.deepEqual(res.body, { free: true, model: { label: 'GLM 5.3 Flash' }, maxChars: 30000, artifactUrl: '' });
  });
});

test('addresses that must never be fetched', () => {
  const bad = [
    'file:///etc/passwd', 'ftp://example.org/a', 'javascript:alert(1)', 'data:text/html,hi', 'notaurl', '',
    'http://localhost/', 'http://LOCALHOST./', 'http://app.localhost/', 'http://printer.local/', 'http://db.internal/', 'http://intranet/',
    'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://017700000001/', 'http://0.0.0.0/',
    'http://10.0.0.8/', 'http://172.16.4.4/', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://100.64.0.1/',
    'http://[::1]/', 'http://[::]/', 'http://[fe80::1]/', 'http://[fc00::1]/', 'http://[::ffff:10.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[64:ff9b::a00:1]/',
    'http://user:pass@example.org/', 'http://example.org:8080/', 'https://example.org:22/', 'https://sequitur.test/api/ask'
  ];
  for (const u of bad) assert.throws(() => netsafe.checkUrl(u, 'sequitur.test'), { code: 'bad_url' }, u);
  for (const u of ['https://example.org/a?b=c#d', 'http://example.org:80/', 'https://sub.example.co.uk:443/x.pdf', 'https://93.184.216.34/', 'https://[2606:2800:220:1:248:1893:25c8:1946]/']) {
    assert.equal(netsafe.checkUrl(u, 'sequitur.test').href.length > 0, true, u);
  }
  for (const a of ['8.8.8.8', '2606:4700::1111']) assert.equal(netsafe.isPublicAddress(a), true, a);
  for (const a of ['10.1.2.3', '127.0.0.1', '169.254.1.1', '192.168.0.9', '::1', 'fe80::1', '::ffff:192.168.0.1', 'fd00::1', '224.0.0.1', 'nonsense']) assert.equal(netsafe.isPublicAddress(a), false, a);
});

test('a name that resolves to a private address is refused at connection time', async () => {
  const real = dns.lookup;
  const answers = { 'rebind.example.org': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }], 'fine.example.org': [{ address: '93.184.216.34', family: 4 }] };
  dns.lookup = (host, opts, cb) => cb(null, answers[host]);
  try {
    await new Promise((resolve) => netsafe.safeLookup('rebind.example.org', {}, (err) => { assert.equal(err && err.code, 'bad_url'); resolve(); }));
    await new Promise((resolve) => netsafe.safeLookup('fine.example.org', {}, (err, address, family) => { assert.equal(err, null); assert.equal(address, '93.184.216.34'); assert.equal(family, 4); resolve(); }));
    await new Promise((resolve) => netsafe.safeLookup('fine.example.org', { all: true }, (err, list) => { assert.equal(list.length, 1); resolve(); }));
  } finally { dns.lookup = real; }
});

test('fetching a page: redirects are checked, sizes are capped, failures are named', async () => {
  const html = '<html><head><title>T</title></head><body><p>hello</p></body></html>';
  const pages = {
    'https://example.org/start': () => new Response(null, { status: 302, headers: { location: '/next' } }),
    'https://example.org/next': () => new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    'https://example.org/inward': () => new Response(null, { status: 301, headers: { location: 'http://169.254.169.254/latest/' } }),
    'https://example.org/loop': () => new Response(null, { status: 302, headers: { location: '/loop' } }),
    'https://example.org/missing': () => new Response('no', { status: 404 }),
    'https://example.org/forbidden': () => new Response('no', { status: 403 }),
    'https://example.org/big': () => new Response('x'.repeat(5000), { status: 200, headers: { 'content-type': 'text/plain' } }),
    'https://example.org/declared': () => new Response('x', { status: 200, headers: { 'content-type': 'text/plain', 'content-length': '99999999' } })
  };
  const seen = [];
  const stub = async (url, init) => { seen.push(url); assert.equal(init.redirect, 'manual'); if (!pages[url]) throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' }); return pages[url](); };
  const page = await netsafe.fetchPage('https://example.org/start', { fetch: stub });
  assert.equal(page.url, 'https://example.org/next');
  assert.equal(page.bytes.toString(), html);
  assert.deepEqual(seen, ['https://example.org/start', 'https://example.org/next']);
  await assert.rejects(netsafe.fetchPage('https://example.org/inward', { fetch: stub }), { code: 'bad_url' });
  await assert.rejects(netsafe.fetchPage('https://example.org/loop', { fetch: stub }), { code: 'blocked' });
  await assert.rejects(netsafe.fetchPage('https://example.org/missing', { fetch: stub }), { code: 'not_found' });
  await assert.rejects(netsafe.fetchPage('https://example.org/forbidden', { fetch: stub }), { code: 'blocked' });
  await assert.rejects(netsafe.fetchPage('https://example.org/big', { fetch: stub, maxBytes: 1000 }), { code: 'too_large' });
  await assert.rejects(netsafe.fetchPage('https://example.org/declared', { fetch: stub, maxBytes: 1000 }), { code: 'too_large' });
  await assert.rejects(netsafe.fetchPage('https://nowhere.example.org/', { fetch: stub }), { code: 'not_found' });
  await assert.rejects(netsafe.fetchPage('http://127.0.0.1/', { fetch: stub }), { code: 'bad_url' });
});

test('the main text of a page is extracted with its paragraphs', async () => {
  const para = (n) => '<p>Paragraph ' + n + ' makes a claim about the world and then gives a reason for that claim, so that a reader can follow it. ' + 'It goes on for a while. '.repeat(6) + '</p>';
  const html = '<!doctype html><html><head><title>Why the sky is blue | Example Blog</title><style>p{color:red}</style></head><body>' +
    '<nav><a href="/">Home</a><a href="/about">About</a></nav><header><h1>Why the sky is blue</h1></header>' +
    '<article><h1>Why the sky is blue</h1>' + para(1) + '<script>alert("x")</script>' + para(2) + '<ul><li>First point in a list.</li><li>Second point in a list.</li></ul>' + para(3) + '<blockquote>A quoted line.</blockquote></article>' +
    '<aside>Subscribe to the newsletter</aside><footer>Copyright Example Blog</footer></body></html>';
  const out = await reader.extract(html, 'https://example.org/sky');
  assert.ok(out.text.includes('Paragraph 1 makes a claim'));
  assert.ok(out.text.includes('Paragraph 3 makes a claim'));
  assert.ok(out.text.includes('First point in a list.\n\nSecond point in a list.'), 'list items stay apart');
  assert.ok(/a while\.\n\nParagraph 2/.test(out.text), 'paragraphs stay apart');
  assert.ok(!out.text.includes('alert('), 'scripts are dropped');
  assert.ok(!out.text.includes('Subscribe to the newsletter'), 'page furniture is dropped');
  assert.ok(out.title.includes('Why the sky is blue'));

  // a page with no clear article still gives its visible text
  const plain = '<html><body><div>' + 'Short line of text here. '.repeat(30) + '</div><script>var a = 1;</script></body></html>';
  const alt = await reader.extract(plain, 'https://example.org/x');
  assert.ok(alt.text.length > 400 && !alt.text.includes('var a'));
});

test('answers for the browser: text, a PDF, or a clear refusal', async () => {
  const pdf = Buffer.from('%PDF-1.7 fake body');
  assert.deepEqual(await reader.toAnswer({ url: 'https://example.org/p', type: 'application/octet-stream', bytes: pdf }), { kind: 'pdf', data: pdf.toString('base64') });
  assert.equal((await reader.toAnswer({ url: 'https://example.org/p.pdf', type: 'application/pdf', bytes: pdf })).kind, 'pdf');
  const txt = await reader.toAnswer({ url: 'https://example.org/a.txt', type: 'text/plain; charset=utf-8', bytes: Buffer.from('One.\r\n\r\n\r\n\r\nTwo   words.') });
  assert.deepEqual(txt, { kind: 'text', title: '', text: 'One.\n\nTwo words.' });
  const latin = await reader.toAnswer({ url: 'https://example.org/l', type: 'text/plain; charset=iso-8859-1', bytes: Buffer.from([0x63, 0x61, 0x66, 0xe9]) });
  assert.equal(latin.text, 'caf\u00e9');
  await assert.rejects(reader.toAnswer({ url: 'https://example.org/i.png', type: 'image/png', bytes: Buffer.from([0x89, 0x50]) }), { code: 'unsupported' });
});

test('every route loads on a runtime that refuses to require() an ES module', () => {
  // The hosting runtime is stricter than a local Node. This runs the routes the way it does.
  const { execFileSync } = require('node:child_process');
  const script = "require('./api/ask.js'); require('./api/status.js'); require('./api/read.js');" +
    "require('./server/reader.js').extract('<html><body><article><p>' + 'A sentence of the article. '.repeat(40) + '</p></article></body></html>', 'https://example.org/a')" +
    ".then((o) => { if (o.text.length < 500) process.exit(2); console.log('ok'); }, (e) => { console.error(e); process.exit(1); });";
  const out = execFileSync(process.execPath, ['--no-experimental-require-module', '-e', script], { cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(out.trim(), 'ok');
});

test('build mode: the route runs the four build stages and nothing looser', () => {
  const ask = require('../api/ask.js');
  const cfg = require('../server/gateway.js').config({ SEQ_MODEL: 'm/x', SEQ_FREE: 'on' }, {});
  const thesis = 'Schools should start later in the morning.';
  const made = ask.build({ stage: 'construct', args: [thesis, 'Use sleep research.'] }, cfg);
  assert.ok(made.prompt.startsWith('You are the construction stage'));
  assert.ok(made.prompt.includes(thesis) && made.prompt.includes('Use sleep research.'));
  assert.ok(ask.build({ stage: 'construct', args: [thesis, ''] }, cfg).prompt);
  // a thesis is a sentence, not a document, and the notes are bounded
  assert.equal(ask.build({ stage: 'construct', args: ['Why?', ''] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'construct', args: ['x'.repeat(601), ''] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'construct', args: [thesis, 'n'.repeat(4001)] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'construct', args: [thesis] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'construct', args: [thesis, 5] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'construct', args: [{ text: thesis }, ''] }, cfg).code, 'bad_request');
  const mend = ask.build({ stage: 'mend', args: [{ arguments: [{ id: 'F1', problem: 'Not valid.' }] }] }, cfg);
  assert.ok(mend.prompt.startsWith('You are the mending stage') && mend.prompt.includes('"id": "F1"'));
  const ref = ask.build({ stage: 'referee', args: [{ arguments: [{ id: 'F1', lines: [{ id: 'F1.1', says: 'A line.' }] }] }] }, cfg);
  assert.ok(ref.prompt.startsWith('You are the referee stage') && ref.prompt.includes('"id": "F1.1"'));
  assert.equal(ask.build({ stage: 'referee', args: ['free text'] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'referee', args: [] }, cfg).code, 'bad_request');
  const sup = ask.build({ stage: 'support', args: [{ targets: [{ id: 'F1.1', says: 'A line.', formula: 'P(c)' }] }] }, cfg);
  assert.ok(sup.prompt.startsWith('You are the support stage') && sup.prompt.includes('"id": "F1.1"'));
  assert.equal(ask.build({ stage: 'support', args: ['P(c)'] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'support', args: [{ targets: 'x'.repeat(150001) }] }, cfg).code, 'prompt_too_large');
  assert.equal(ask.build({ stage: 'mend', args: ['free text'] }, cfg).code, 'bad_request');
  assert.equal(ask.build({ stage: 'mend', args: [{ blob: 'x'.repeat(160000) }] }, cfg).code, 'prompt_too_large');
});
