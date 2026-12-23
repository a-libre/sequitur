'use strict';
/* POST /api/ask  { stage, args, retry }
 * Runs one stage of a free check. The prompt is built here from Sequitur's own templates,
 * so this route cannot be used as a general-purpose model endpoint. */

var P = require('../src/prompts.js');
var gateway = require('../server/gateway.js');
var guard = require('../server/guard.js');

var RETRY = '\n\nYour previous reply could not be read as JSON. Reply again with the JSON object only, with no text before or after it.';
var MAX_DATA = 150000;   // characters of JSON for the structured arguments of one call

// what each stage's template takes, in order
var STAGES = {
  map: ['text'],
  numbers: ['text'],
  formal: ['text', 'data'],
  fix: ['data'],
  repair: ['text', 'data', 'attempt'],
  appraise: ['text', 'data'],
  // build mode: a thesis and optional notes in, a rewrite of the arguments that failed a test,
  // and a second reading that looks for false lines
  construct: ['thesis', 'notes'],
  mend: ['data'],
  referee: ['data'],
  // the tree: a smaller argument under one or more lines of a built argument
  support: ['data'],
  // the plain-language brief: the checked lines written as prose, then the prose read back into logic
  brief: ['data'],
  readback: ['data']
};

var allow = guard.limiter(gateway.config().rateMax, 10 * 60 * 1000);

/* Returns { prompt } or { code, http }. */
function build(b, cfg) {
  var kinds = STAGES[b.stage];
  if (!kinds || !Object.prototype.hasOwnProperty.call(STAGES, b.stage)) return { http: 400, code: 'bad_request' };
  var args = b.args;
  if (!Array.isArray(args) || args.length !== kinds.length) return { http: 400, code: 'bad_request' };
  var data = 0;
  for (var i = 0; i < kinds.length; i++) {
    var a = args[i];
    if (kinds[i] === 'text') {
      if (typeof a !== 'string' || a.length < 60) return { http: 400, code: 'bad_request' };
      if (a.length > cfg.maxChars) return { http: 413, code: 'too_long' };
    } else if (kinds[i] === 'thesis') {
      if (typeof a !== 'string' || a.trim().length < 8 || a.length > 600) return { http: 400, code: 'bad_request' };
    } else if (kinds[i] === 'notes') {
      if (typeof a !== 'string' || a.length > 4000) return { http: 400, code: 'bad_request' };
    } else if (kinds[i] === 'data') {
      if (!a || typeof a !== 'object') return { http: 400, code: 'bad_request' };
      data += JSON.stringify(a).length;
      if (data > MAX_DATA) return { http: 413, code: 'prompt_too_large' };
    } else if (a !== 1 && a !== 2) return { http: 400, code: 'bad_request' };
  }
  var prompt;
  try { prompt = P[b.stage].apply(null, args); } catch (e) { return { http: 400, code: 'bad_request' }; }
  return { prompt: prompt + (b.retry === true ? RETRY : '') };
}

async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return guard.send(res, 405, { code: 'bad_request' }); }
  if (!guard.fromThisSite(req)) return guard.send(res, 403, { code: 'bad_request' });
  var cfg = gateway.config();
  var b = guard.body(req);
  if (!b) return guard.send(res, 400, { code: 'bad_request' });

  // a request may name a model only where the deployment allows it, which is on test deployments
  var model = cfg.model.id;
  if (typeof b.model === 'string' && b.model) {
    if (cfg.allow.indexOf(b.model) < 0) return guard.send(res, 400, { code: 'bad_request' });
    model = b.model;
  }
  // a test deployment may also try a model at another effort
  var effort = b.quick === true ? cfg.quickEffort : cfg.effort;
  if (cfg.allow.length && typeof b.effort === 'string' && gateway.EFFORTS.indexOf(b.effort) >= 0) effort = b.effort;
  if (!cfg.free || !model) return guard.send(res, 503, { code: 'free_off' });
  if (!allow(guard.clientIp(req))) { res.setHeader('retry-after', '600'); return guard.send(res, 429, { code: 'rate_limited' }); }

  var built = build(b, cfg);
  if (!built.prompt) return guard.send(res, built.http, { code: built.code });

  var token = gateway.tokenFrom(req);
  if (!token) { console.error('no gateway credential is available to this function'); return guard.send(res, 503, { code: 'free_off' }); }

  var out = await gateway.complete({ model: model, prompt: built.prompt, token: token, maxOutput: cfg.maxOutput, effort: effort });
  // a test deployment also reports the gateway's own reason, which helps when a model is being tried out
  if (!out.ok) return guard.send(res, out.http, process.env.VERCEL_ENV === 'production' || !out.detail ? { code: out.code } : { code: out.code, detail: out.detail });
  return guard.send(res, 200, { text: out.text, truncated: out.truncated, model: gateway.label(model), usage: out.usage });
}

module.exports = handler;
module.exports.build = build;
module.exports.STAGES = STAGES;
