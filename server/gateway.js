'use strict';
/* The free checks: one call to a model through Vercel AI Gateway.
 * A deployed function is given the project's OIDC token on every request, so no API key is stored anywhere. */

var GATEWAY = 'https://ai-gateway.vercel.sh/v1/chat/completions';

var LABELS = {
  'anthropic/claude-haiku-5.5': 'Claude Haiku 5.5',
  'anthropic/claude-sonnet-5.6': 'Claude Sonnet 5.6',
  'anthropic/claude-sonnet-5.5': 'Claude Sonnet 5.5',
  'openai/gpt-5.6-luna': 'GPT 5.6 Luna',
  'openai/gpt-oss-120b': 'GPT OSS 120B',
  'openai/gpt-5-mini': 'GPT 5 Mini',
  'openai/gpt-4.1-mini': 'GPT 4.1 Mini',
  'google/gemini-2.5-flash-lite': 'Gemini 2.5 Flash Lite',
  'deepseek/deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
  'zai/glm-5.3-flash': 'GLM 5.3 Flash'
};
function label(id) {
  if (LABELS[id]) return LABELS[id];
  var name = String(id || '').split('/').pop().replace(/[-_]+/g, ' ').trim();
  return name ? name.replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }) : 'a language model';
}

/* Settings live in sequitur.config.json at the top of the repository, so a change is a commit.
 * An environment variable of the same meaning, set in Vercel, overrides the file.
 *   model        SEQ_MODEL         the gateway model that reads free checks, for example anthropic/claude-haiku-5.5
 *   free         SEQ_FREE          true (or "on") to offer free checks
 *   maxChars     SEQ_MAX_CHARS     the longest text a free check reads
 *   maxOutput    SEQ_MAX_OUTPUT    the most tokens one answer may use
 *   effort       SEQ_EFFORT        how hard the model thinks before it answers: minimal, low, medium or high. Left out, the model decides
 *   quickEffort  SEQ_QUICK_EFFORT  the same, for a visitor who picks the quicker setting. The default is low
 *   allowModels  SEQ_ALLOW_MODELS  extra models a request may name. Honoured on preview deployments only, for model tests
 *   artifactUrl  SEQ_ARTIFACT_URL  the address of Sequitur inside Claude, offered as an alternative
 *   rateMax      SEQ_RATE_MAX      the most model calls one address may make in ten minutes (one check makes about eight) */
var EFFORTS = ['minimal', 'low', 'medium', 'high'];
var FILE = {};
try { FILE = require('../sequitur.config.json'); } catch (e) { /* the file is optional */ }

function config(env, file) {
  env = env || process.env;
  file = file || FILE;
  var id = String(env.SEQ_MODEL || file.model || '').trim();
  var free = env.SEQ_FREE !== undefined && env.SEQ_FREE !== '' ? env.SEQ_FREE === 'on' : file.free === true;
  var allow = env.SEQ_ALLOW_MODELS !== undefined && env.SEQ_ALLOW_MODELS !== ''
    ? String(env.SEQ_ALLOW_MODELS).split(',')
    : (Array.isArray(file.allowModels) ? file.allowModels : []);
  allow = allow.map(function (x) { return String(x).trim(); }).filter(Boolean);
  // the live site never lets a request choose its model
  if (env.VERCEL_ENV === 'production') allow = [];
  var maxChars = parseInt(env.SEQ_MAX_CHARS || file.maxChars, 10);
  var maxOutput = parseInt(env.SEQ_MAX_OUTPUT || file.maxOutput, 10);
  var artifactUrl = String(env.SEQ_ARTIFACT_URL || file.artifactUrl || '');
  var rateMax = parseInt(env.SEQ_RATE_MAX || file.rateMax, 10);
  var effort = String(env.SEQ_EFFORT || file.effort || '').trim().toLowerCase();
  var quick = String(env.SEQ_QUICK_EFFORT || file.quickEffort || '').trim().toLowerCase();
  return {
    effort: EFFORTS.indexOf(effort) >= 0 ? effort : '',
    quickEffort: EFFORTS.indexOf(quick) >= 0 ? quick : 'low',
    free: free && !!id,
    model: { id: id, label: label(id) },
    allow: allow,
    maxChars: maxChars >= 1000 && maxChars <= 120000 ? maxChars : 40000,
    maxOutput: maxOutput >= 1000 && maxOutput <= 64000 ? maxOutput : 16000,
    rateMax: rateMax >= 1 && rateMax <= 5000 ? rateMax : 60,
    artifactUrl: /^https:\/\/claude\.ai\//.test(artifactUrl) ? artifactUrl : ''
  };
}

function tokenFrom(req, env) {
  env = env || process.env;
  return String((req && req.headers && req.headers['x-vercel-oidc-token']) || env.VERCEL_OIDC_TOKEN || '');
}

// How long to wait before asking again after the gateway says a model is rate limited.
var BACKOFF_MS = [3000, 8000, 15000, 25000];
function waitFor(r, attempt, waits) {
  var header = r.headers && r.headers.get ? r.headers.get('retry-after') : null;
  var seconds = Number(header);
  if (header && isFinite(seconds) && seconds >= 0) return Math.min(30000, seconds * 1000);
  return waits[attempt];
}
function sleep(ms, signal) {
  return new Promise(function (resolve) {
    var t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', function () { clearTimeout(t); resolve(); }, { once: true });
  });
}

/* Returns { ok: true, text, truncated, usage } or { ok: false, code, http }. Never throws.
 * A rate-limited call is not a failed call: the same request is sent again after a pause, a few times. */
async function complete(opts) {
  var fetchImpl = opts.fetch || fetch;
  var waits = opts.backoffMs || BACKOFF_MS;
  var ctl = new AbortController();
  var timer = setTimeout(function () { ctl.abort(); }, opts.timeoutMs || 280000);
  try {
    var r, attempt = 0;
    for (;;) {
      r = await fetchImpl(GATEWAY, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + opts.token, 'content-type': 'application/json' },
        body: JSON.stringify(opts.effort
          ? { model: opts.model, messages: [{ role: 'user', content: opts.prompt }], max_tokens: opts.maxOutput, reasoning: { effort: opts.effort } }
          : { model: opts.model, messages: [{ role: 'user', content: opts.prompt }], max_tokens: opts.maxOutput }),
        signal: ctl.signal
      });
      if (r.status !== 429 || attempt >= waits.length) break;
      try { if (r.body) await r.body.cancel(); } catch (e) { /* nothing to release */ }
      await sleep(waitFor(r, attempt, waits), ctl.signal);
      attempt++;
    }
    var raw = await r.text(), j = null;
    try { j = JSON.parse(raw); } catch (e) { /* not JSON */ }
    if (!r.ok) {
      var err = (j && j.error) || {};
      var type = String(err.type || ''), msg = String(err.message || '');
      // the reason is logged without any of the visitor's text
      console.error('gateway error', r.status, type, msg.slice(0, 300));
      var detail = r.status + ' ' + type + ': ' + msg.slice(0, 160);
      if (r.status === 402) return { ok: false, http: 402, code: type === 'quota_for_entity_exceeded' || /budget/i.test(msg) ? 'budget_exhausted' : 'free_off', detail: detail };
      if (r.status === 429) return { ok: false, http: 429, code: 'busy', detail: detail };
      if (r.status === 401 || r.status === 403) return { ok: false, http: 503, code: 'free_off', detail: detail };
      if (r.status === 413 || /context length|too long|maximum context|too many tokens/i.test(msg)) return { ok: false, http: 413, code: 'prompt_too_large', detail: detail };
      return { ok: false, http: 502, code: 'upstream_error', detail: detail };
    }
    var choice = j && Array.isArray(j.choices) ? j.choices[0] : null;
    var content = choice && choice.message ? choice.message.content : '';
    if (Array.isArray(content)) content = content.map(function (p) { return p && typeof p.text === 'string' ? p.text : ''; }).join('');
    var text = typeof content === 'string' ? content : '';
    var finish = choice ? String(choice.finish_reason || '') : '';
    var u = (j && j.usage) || {};
    var usage = { input: Number(u.prompt_tokens) || 0, output: Number(u.completion_tokens) || 0 };
    if (!text) {
      if (finish === 'content_filter') return { ok: false, http: 422, code: 'refused' };
      if (finish === 'length') return { ok: false, http: 422, code: 'truncated' };
      return { ok: false, http: 502, code: 'empty_completion' };
    }
    return { ok: true, text: text, truncated: finish === 'length', usage: usage };
  } catch (e) {
    console.error('gateway call failed', e && e.name, String(e && e.message || '').slice(0, 200));
    return { ok: false, http: 502, code: e && e.name === 'AbortError' ? 'busy' : 'upstream_error' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { config: config, complete: complete, tokenFrom: tokenFrom, label: label, GATEWAY: GATEWAY, EFFORTS: EFFORTS };
