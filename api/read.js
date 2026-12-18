'use strict';
/* POST /api/read  { url }
 * Fetches one page that the visitor named and returns its text, or a PDF for the browser to read. */

var guard = require('../server/guard.js');
var netsafe = require('../server/net.js');
var reader = require('../server/reader.js');

var allow = guard.limiter(20, 10 * 60 * 1000);
var CODES = { bad_url: 400, blocked: 502, not_found: 404, too_large: 413, timeout: 504, unsupported: 415 };

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return guard.send(res, 405, { code: 'bad_url' }); }
  if (!guard.fromThisSite(req)) return guard.send(res, 403, { code: 'bad_url' });
  var b = guard.body(req);
  if (!b || typeof b.url !== 'string' || b.url.length > 2000) return guard.send(res, 400, { code: 'bad_url' });
  if (!allow(guard.clientIp(req))) { res.setHeader('retry-after', '600'); return guard.send(res, 429, { code: 'rate_limited' }); }
  try {
    var page = await netsafe.fetchPage(b.url.trim(), { ownHost: req.headers['x-forwarded-host'] || req.headers.host });
    return guard.send(res, 200, await reader.toAnswer(page));
  } catch (e) {
    var code = e && typeof e.code === 'string' && CODES[e.code] ? e.code : 'blocked';
    if (!(e && CODES[e.code])) console.error('read failed', String(e && e.message || e).slice(0, 200));
    return guard.send(res, CODES[code], { code: code });
  }
};
