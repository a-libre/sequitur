'use strict';
/* Fetching a page that a visitor names, without letting the request reach anything private.
 * Every address a hostname resolves to is checked, the connection is made to the checked address,
 * and each redirect is checked again. */

var dns = require('dns');
var net = require('net');
var undici = require('undici');

var blocked = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].forEach(function (r) { blocked.addSubnet(r[0], r[1], 'ipv4'); });
[
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]
].forEach(function (r) { blocked.addSubnet(r[0], r[1], 'ipv6'); });

function isPublicAddress(address) {
  var fam = net.isIP(address);
  if (!fam) return false;
  // an IPv4 address written inside an IPv6 one is judged as the IPv4 address it is
  if (fam === 6) {
    var m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (m) return isPublicAddress(m[1]);
    if (/^::ffff:/i.test(address)) return false;
  }
  return !blocked.check(address, fam === 4 ? 'ipv4' : 'ipv6');
}

function fail(code) { var e = new Error(code); e.code = code; return e; }

/* Returns a URL object for an address that may be fetched, or throws { code: 'bad_url' }. */
function checkUrl(input, ownHost) {
  var u;
  try { u = new URL(String(input)); } catch (e) { throw fail('bad_url'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw fail('bad_url');
  if (u.username || u.password) throw fail('bad_url');
  if (u.port && u.port !== '80' && u.port !== '443') throw fail('bad_url');
  var host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host.length > 253) throw fail('bad_url');
  if (net.isIP(host)) { if (!isPublicAddress(host)) throw fail('bad_url'); }
  else {
    if (host.indexOf('.') < 0) throw fail('bad_url');
    if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet|test|invalid|example|onion)$/.test(host)) throw fail('bad_url');
    if (/^[\d.]+$/.test(host) || /^0x/i.test(host)) throw fail('bad_url');   // numbers that some resolvers read as addresses
  }
  if (ownHost && host === String(ownHost).toLowerCase().split(':')[0]) throw fail('bad_url');
  return u;
}

/* A DNS lookup that refuses a name if any of its addresses is private. */
function safeLookup(hostname, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  dns.lookup(hostname, { all: true, family: options && options.family ? options.family : 0 }, function (err, list) {
    if (err) return callback(err);
    if (!list || !list.length || !list.every(function (a) { return isPublicAddress(a.address); })) return callback(fail('bad_url'));
    if (options && options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

var agent = null;
function dispatcher() {
  if (!agent) agent = new undici.Agent({ connect: { lookup: safeLookup, timeout: 8000 }, headersTimeout: 10000, bodyTimeout: 10000 });
  return agent;
}

/* Fetch a page, following a few redirects by hand. Returns { url, status, type, bytes }.
 * Throws { code } with one of: bad_url, blocked, not_found, too_large, timeout, unsupported. */
async function fetchPage(input, opts) {
  opts = opts || {};
  var maxBytes = opts.maxBytes || 3300000;
  var doFetch = opts.fetch || undici.fetch;
  var u = checkUrl(input, opts.ownHost);
  var ctl = new AbortController();
  var timer = setTimeout(function () { ctl.abort(); }, opts.timeoutMs || 15000);
  try {
    for (var hop = 0; hop < 6; hop++) {
      var r;
      try {
        r = await doFetch(u.href, {
          redirect: 'manual', signal: ctl.signal, dispatcher: opts.fetch ? undefined : dispatcher(),
          headers: {
            'user-agent': 'Mozilla/5.0 (compatible; SequiturReader/1.0; reads one page when a person asks for it)',
            accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,text/plain;q=0.8,*/*;q=0.5',
            'accept-language': 'en'
          }
        });
      } catch (e) {
        var c = e && (e.code || (e.cause && e.cause.code));
        if (c === 'bad_url') throw fail('bad_url');
        if (e && e.name === 'AbortError') throw fail('timeout');
        if (c === 'UND_ERR_CONNECT_TIMEOUT' || c === 'UND_ERR_HEADERS_TIMEOUT' || c === 'UND_ERR_BODY_TIMEOUT') throw fail('timeout');
        if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') throw fail('not_found');
        throw fail('blocked');
      }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        try { if (r.body) await r.body.cancel(); } catch (e) { /* nothing to release */ }
        var next;
        try { next = new URL(r.headers.get('location'), u); } catch (e) { throw fail('blocked'); }
        u = checkUrl(next.href, opts.ownHost);
        continue;
      }
      if (r.status === 404 || r.status === 410) throw fail('not_found');
      if (r.status < 200 || r.status >= 300) throw fail('blocked');
      var declared = Number(r.headers.get('content-length'));
      if (declared && declared > maxBytes) throw fail('too_large');
      var chunks = [], total = 0;
      if (r.body) {
        var reader = r.body.getReader();
        for (;;) {
          var step;
          try { step = await reader.read(); } catch (e) { throw fail(e && e.name === 'AbortError' ? 'timeout' : 'blocked'); }
          if (step.done) break;
          total += step.value.byteLength;
          if (total > maxBytes) { try { await reader.cancel(); } catch (e) { /* stopping early */ } throw fail('too_large'); }
          chunks.push(Buffer.from(step.value));
        }
      }
      return { url: u.href, status: r.status, type: String(r.headers.get('content-type') || '').toLowerCase(), bytes: Buffer.concat(chunks) };
    }
    throw fail('blocked');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchPage: fetchPage, checkUrl: checkUrl, isPublicAddress: isPublicAddress, safeLookup: safeLookup };
