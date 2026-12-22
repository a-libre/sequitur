'use strict';
/* EXPERIMENT, test deployments only. Looks up a text's factual statements on Wikipedia.
 * See server/sources.js. The live site answers 404 here. */
var gateway = require('../server/gateway.js');
var guard = require('../server/guard.js');
var sources = require('../server/sources.js');

module.exports = async function handler(req, res) {
  if (process.env.VERCEL_ENV === 'production') return guard.send(res, 404, { code: 'not_found' });
  if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return guard.send(res, 405, { code: 'bad_request' }); }
  if (!guard.fromThisSite(req)) return guard.send(res, 403, { code: 'bad_request' });
  var cfg = gateway.config(), b = guard.body(req);
  var text = b && typeof b.text === 'string' ? b.text.trim() : '';
  if (text.length < 60 || text.length > cfg.maxChars) return guard.send(res, 400, { code: 'bad_request' });
  var token = gateway.tokenFrom(req);
  if (!cfg.free || !cfg.model.id || !token) return guard.send(res, 503, { code: 'free_off' });
  var ask = function (prompt) { return gateway.complete({ model: cfg.model.id, prompt: prompt, token: token, maxOutput: 6000 }); };
  var out;
  try { out = await sources.lookup(text, ask); } catch (e) { console.error('source lookup failed', e && e.message); return guard.send(res, 502, { code: 'upstream_error' }); }
  out.model = cfg.model.label;
  return guard.send(res, out.ok ? 200 : 502, out);
};
