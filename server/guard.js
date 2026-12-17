'use strict';
/* Small request helpers shared by the API routes. */

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function clientIp(req) {
  var xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || String(req.headers['x-real-ip'] || '') || (req.socket && req.socket.remoteAddress) || 'unknown';
}

/* The page sends a custom header, which a browser on another site cannot add without a
 * CORS preflight that these routes never approve. An Origin header, when present, must be this site. */
function fromThisSite(req) {
  if (req.headers['x-sequitur'] !== '1') return false;
  var origin = req.headers.origin;
  if (!origin) return true;
  var host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  try { return new URL(origin).host.toLowerCase() === host; } catch (e) { return false; }
}

/* A fixed-window counter held in memory. Each running instance has its own, so this only
 * blunts bursts. The firewall rule and the gateway budget are the real limits. */
function limiter(max, windowMs) {
  var hits = new Map();
  return function allow(key) {
    var now = Date.now(), h = hits.get(key);
    if (!h || now - h.t0 >= windowMs) { h = { t0: now, n: 0 }; hits.set(key, h); }
    h.n++;
    if (hits.size > 5000) hits.forEach(function (v, k) { if (now - v.t0 >= windowMs) hits.delete(k); });
    return h.n <= max;
  };
}

function body(req) {
  var b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
}

module.exports = { send: send, clientIp: clientIp, fromThisSite: fromThisSite, limiter: limiter, body: body };
