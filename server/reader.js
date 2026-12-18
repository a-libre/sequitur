'use strict';
/* Turning a fetched page into the plain text of its main content. */

var Readability = require('@mozilla/readability').Readability;

// linkedom is loaded as an ES module: its CommonJS build requires a package that ships only as an ES module,
// which the hosting runtime refuses to load with require().
var linkedomP = null;
function loadLinkedom() {
  if (!linkedomP) linkedomP = import('linkedom');
  return linkedomP;
}

var MAX_TEXT = 120000;

function decode(bytes, type) {
  var m = /charset\s*=\s*["']?([\w-]+)/i.exec(type || '');
  var charset = m ? m[1].toLowerCase() : '';
  if (!charset) {
    // a page may name its encoding in its first few lines
    var head = bytes.subarray(0, 2048).toString('latin1');
    var mm = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
    if (mm) charset = mm[1].toLowerCase();
  }
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch (e) { return new TextDecoder('utf-8').decode(bytes); }
}

function tidy(text) {
  return String(text || '').replace(/\r\n?/g, '\n').replace(/[\u00A0\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
    .split('\n').map(function (l) { return l.replace(/[ \t]+/g, ' ').trim(); }).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
}

// keep paragraph breaks when the markup is dropped
async function htmlToText(html) {
  var linkedom = await loadLinkedom();
  var marked = String(html).replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|ul|ol|h[1-6]|blockquote|pre|tr|table|figure|figcaption|dd|dt)>/gi, '</$1>\n\n');
  var doc = linkedom.parseHTML('<!DOCTYPE html><html><body>' + marked + '</body></html>').document;
  doc.querySelectorAll('script,style,noscript,template,svg,iframe').forEach(function (n) { n.remove(); });
  return tidy(doc.body.textContent);
}

/* Returns { title, text } for an HTML page. */
async function extract(html, url) {
  var linkedom = await loadLinkedom();
  var doc = linkedom.parseHTML(String(html)).document;
  var title = '';
  try { title = String(doc.title || '').trim(); } catch (e) { /* a page without a title */ }
  var best = '';
  try {
    var art = new Readability(doc, { charThreshold: 200 }).parse();
    if (art && art.content) {
      best = await htmlToText(art.content);
      if (art.title) title = String(art.title).trim();
    }
  } catch (e) { /* fall back to the whole page */ }
  if (best.length < 400) {
    // the main content could not be told apart: take the visible text of the whole page
    var whole = linkedom.parseHTML(String(html)).document;
    whole.querySelectorAll('script,style,noscript,template,svg,iframe,nav,header,footer,aside,form,button').forEach(function (n) { n.remove(); });
    var root = whole.querySelector('main,article,[role=main]') || whole.body || whole.documentElement;
    var alt = root ? await htmlToText(root.innerHTML) : '';
    if (alt.length > best.length) best = alt;
  }
  return { title: title.slice(0, 300), text: best };
}

function isPdf(type, bytes, url) {
  if (bytes && bytes.length > 4 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return true;
  return /application\/pdf/.test(type || '') || (!type && /\.pdf($|[?#])/i.test(url || ''));
}

/* Turns a fetched page into the answer for the browser: { kind: 'text', title, text } or { kind: 'pdf', data }. */
async function toAnswer(page) {
  if (isPdf(page.type, page.bytes, page.url)) return { kind: 'pdf', data: page.bytes.toString('base64') };
  if (/text\/html|application\/xhtml/.test(page.type) || (!page.type && /^\s*<(!doctype|html)/i.test(page.bytes.subarray(0, 200).toString('latin1')))) {
    var out = await extract(decode(page.bytes, page.type), page.url);
    return { kind: 'text', title: out.title, text: out.text };
  }
  if (/^text\/(plain|markdown)/.test(page.type)) return { kind: 'text', title: '', text: tidy(decode(page.bytes, page.type)) };
  var e = new Error('unsupported'); e.code = 'unsupported'; throw e;
}

module.exports = { extract: extract, toAnswer: toAnswer, decode: decode, tidy: tidy, htmlToText: htmlToText, isPdf: isPdf };
