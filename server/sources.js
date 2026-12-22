'use strict';
/* EXPERIMENT. Looks up the factual statements of a text on Wikipedia, so that a reader can see what a
 * named source says about each one. Three steps:
 *   1. the language model lists the checkable facts and writes a search query for each,
 *   2. this file searches Wikipedia, reads the best pages and picks the passages closest to the claim,
 *   3. the language model says whether those passages support the claim, contradict it or do not settle it,
 *      and copies the sentence it relied on. This file then confirms that the sentence is in the passage.
 * Wikipedia is a source, not ground truth: a result always names the page and quotes it. */

var API = 'https://en.wikipedia.org/w/api.php';
var UA = 'Sequitur/1.0 (https://sequitur.fyi; looks up a few claims when a reader asks for a check)';
var MAX_CLAIMS = 8;

async function wiki(params, opts) {
  opts = opts || {};
  var q = new URLSearchParams(Object.assign({ format: 'json', formatversion: '2', origin: '*' }, params));
  var r = await (opts.fetch || fetch)(API + '?' + q.toString(), {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(opts.timeoutMs || 12000)
  });
  if (!r.ok) throw new Error('wikipedia_' + r.status);
  return r.json();
}

async function search(query, limit, opts) {
  var j = await wiki({ action: 'query', list: 'search', srsearch: String(query).slice(0, 280), srlimit: String(limit || 3), srprop: '' }, opts);
  return ((j.query && j.query.search) || []).map(function (s) { return s.title; });
}

async function pageText(title, opts) {
  var j = await wiki({ action: 'query', prop: 'extracts', explaintext: '1', exsectionformat: 'plain', redirects: '1', titles: title }, opts);
  var p = j.query && j.query.pages && j.query.pages[0];
  if (!p || p.missing || typeof p.extract !== 'string') return null;
  return { title: p.title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(p.title.replace(/ /g, '_')), text: p.extract };
}

/* A page becomes passages of a few sentences each. Headings and reference lists are dropped. */
var STOP_SECTIONS = /^(see also|references|notes|citations|sources|further reading|external links|bibliography|footnotes)$/i;
function passagesOf(page) {
  var out = [], lines = page.text.split(/\n+/), dead = false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (line.length < 60 && !/[.!?]$/.test(line)) { dead = STOP_SECTIONS.test(line); continue; }   // a heading
    if (dead) continue;
    if (line.length <= 700) { out.push(line); continue; }
    var sentences = line.match(/[^.!?]+[.!?]+(?:["')\]]+)?(?:\s+|$)|[^.!?]+$/g) || [line], cur = '';
    for (var k = 0; k < sentences.length; k++) {
      if (cur && (cur + sentences[k]).length > 600) { out.push(cur.trim()); cur = ''; }
      cur += sentences[k];
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.map(function (text, n) { return { page: page.title, url: page.url, text: text, lead: n === 0 }; });
}

var STOP = {};
('a an and are as at be been but by for from had has have he her his in into is it its of on or that the their them then there these they this to was were which who will with would not no than so such if when where while about over under between also can could may might more most much many some any all each other only very just did does do after before during because up out new one two first').split(' ').forEach(function (w) { STOP[w] = 1; });
function terms(s) {
  return (String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[a-z]+|\d+(?:[.,]\d+)*/g) || [])
    .map(function (w) { return /^\d/.test(w) ? w.replace(/,/g, '') : (w.length > 4 ? w.replace(/(ies|es|s|ed|ing)$/, '') : w); })
    .filter(function (w) { return w.length > 1 && !STOP[w]; });
}

/* BM25 over the candidate passages. The query is the claim plus its search query. */
function rank(queryText, cands, keep) {
  var q = {}; terms(queryText).forEach(function (t) { q[t] = 1; });
  var qs = Object.keys(q); if (!qs.length || !cands.length) return [];
  var docs = cands.map(function (c) { var f = {}, ts = terms(c.text); ts.forEach(function (t) { f[t] = (f[t] || 0) + 1; }); return { c: c, f: f, len: ts.length }; });
  var avg = docs.reduce(function (a, d) { return a + d.len; }, 0) / docs.length || 1, N = docs.length, df = {};
  qs.forEach(function (t) { df[t] = docs.filter(function (d) { return d.f[t]; }).length; });
  docs.forEach(function (d) {
    var s = 0;
    qs.forEach(function (t) {
      if (!d.f[t]) return;
      var idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
      s += idf * (d.f[t] * 2.2) / (d.f[t] + 1.2 * (0.25 + 0.75 * d.len / avg));
    });
    d.score = s * (d.c.lead ? 1.15 : 1);   // a page's opening paragraph states its main facts
  });
  docs.sort(function (a, b) { return b.score - a.score; });
  return docs.filter(function (d) { return d.score > 0; }).slice(0, keep || 3).map(function (d) { return d.c; });
}

/* The passages of the best pages that are closest to one claim. */
async function passagesFor(claim, query, opts) {
  opts = opts || {};
  var titles = [];
  try { titles = await search(query || claim, 3, opts); } catch (e) { titles = []; }
  if (!titles.length && query) { try { titles = await search(claim, 3, opts); } catch (e) { titles = []; } }
  var pages = (await Promise.all(titles.slice(0, opts.pages || 2).map(function (t) { return pageText(t, opts).catch(function () { return null; }); }))).filter(Boolean);
  var cands = [];
  pages.forEach(function (p) { cands = cands.concat(passagesOf(p)); });
  return { pages: pages.map(function (p) { return p.title; }), passages: rank(claim + ' ' + (query || ''), cands, opts.keep || 3) };
}

function factsPrompt(text) {
  return [
    'You are reading a text in order to list the statements in it that an encyclopedia could confirm or contradict.',
    '',
    'List at most ' + MAX_CLAIMS + ' statements that the author asserts as facts about the world: events and their dates, quantities, records, who did or discovered what, what something is or contains.',
    'Leave out opinions, value judgments, predictions, recommendations, the author\'s own experience, and results that the text itself reports for the first time (its own data, its own survey, its own trial).',
    'Prefer the statements that the author\'s argument rests on.',
    '',
    'For each statement give:',
    '- "id": "f1", "f2", and so on;',
    '- "claim": the statement as one self-contained sentence, with names written out, changing nothing the author asserts;',
    '- "quote": the author\'s exact words for it, copied from the text;',
    '- "query": three to eight words to search Wikipedia with, naming the subject of the statement.',
    '',
    'Answer with JSON only, in this shape: {"facts":[{"id":"f1","claim":"...","quote":"...","query":"..."}]}',
    'If the text asserts no such facts, answer {"facts":[]}.',
    '',
    'TEXT:',
    '"""',
    text,
    '"""'
  ].join('\n');
}

function judgePrompt(facts) {
  var blocks = facts.map(function (f) {
    var ps = (f.passages || []).map(function (p, i) { return '  [' + f.id + '.p' + (i + 1) + '] (Wikipedia page "' + p.page + '") ' + p.text; }).join('\n');
    return 'CLAIM ' + f.id + ': ' + f.claim + '\nPASSAGES:\n' + (ps || '  (no passage was found)');
  }).join('\n\n');
  return [
    'For each claim below you are given passages from Wikipedia. Decide what the passages say about the claim. Use only the passages. Do not use what you know from elsewhere.',
    '',
    'Give each claim one verdict:',
    '- "supported": a passage states the claim, or states something from which it plainly follows. A figure counts as the same if it differs only by rounding.',
    '- "contradicted": a passage states something that cannot be true if the claim is true, for example a different date, number, person or place for the same thing.',
    '- "not_found": the passages do not settle the claim. Use this when they are about something else, when they are less specific than the claim, or when you are unsure.',
    '',
    'For "supported" and "contradicted" also give "passage", the label of the passage you relied on (for example "f2.p1"), and "source_quote", one sentence copied from that passage exactly, character for character.',
    'Give "note": one short sentence that says what the passage states, in plain words.',
    '',
    'Answer with JSON only: {"results":[{"id":"f1","verdict":"supported","passage":"f1.p2","source_quote":"...","note":"..."}]}',
    '',
    blocks
  ].join('\n');
}

function parseJson(text) {
  var s = String(text || ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}

/* The model must copy its sentence from the passage. This checks that it did. */
function flat(s) { return String(s || '').normalize('NFKC').replace(/[\u2018\u2019\u201a\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u2033]/g, '"').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase(); }
function quoteIsIn(quote, passageText) {
  var q = flat(quote).replace(/^["']+|["'.]+$/g, ''), p = flat(passageText);
  return q.length >= 12 && p.indexOf(q) >= 0;
}

/* Runs the whole lookup for one text. `ask(prompt)` returns { ok, text, usage } from the language model. */
async function lookup(text, ask, opts) {
  opts = opts || {};
  var usage = { input: 0, output: 0 }, t0 = Date.now();
  var first = await ask(factsPrompt(text));
  if (!first.ok) return { ok: false, step: 'facts', error: first };
  usage.input += first.usage.input; usage.output += first.usage.output;
  var parsed = parseJson(first.text);
  var facts = (parsed && Array.isArray(parsed.facts) ? parsed.facts : []).filter(function (f) { return f && typeof f.claim === 'string' && f.claim.trim(); }).slice(0, MAX_CLAIMS)
    .map(function (f, i) { return { id: 'f' + (i + 1), claim: String(f.claim).trim(), quote: String(f.quote || ''), query: String(f.query || '').trim() }; });
  if (!facts.length) return { ok: true, facts: [], usage: usage, ms: Date.now() - t0, parsed: !!parsed };
  for (var i = 0; i < facts.length; i += 3) {   // a few at a time, to be a polite reader of Wikipedia
    await Promise.all(facts.slice(i, i + 3).map(async function (f) {
      var found = await passagesFor(f.claim, f.query, opts).catch(function () { return { pages: [], passages: [] }; });
      f.pages = found.pages; f.passages = found.passages;
    }));
  }
  var tWiki = Date.now() - t0;
  var second = await ask(judgePrompt(facts));
  if (!second.ok) return { ok: false, step: 'judge', error: second, facts: facts };
  usage.input += second.usage.input; usage.output += second.usage.output;
  var res = parseJson(second.text), by = {};
  ((res && res.results) || []).forEach(function (r) { if (r && r.id) by[r.id] = r; });
  facts.forEach(function (f) {
    var r = by[f.id] || {}, v = r.verdict === 'supported' || r.verdict === 'contradicted' ? r.verdict : 'not_found';
    var m = /\.p(\d+)$/.exec(String(r.passage || '')), p = m ? f.passages[Number(m[1]) - 1] : null;
    f.verdict = v; f.note = String(r.note || ''); f.sourceQuote = String(r.source_quote || '');
    f.source = p ? { page: p.page, url: p.url } : null;
    // a verdict without a sentence that is really in the passage is not shown as a verdict
    f.quoteVerified = v === 'not_found' ? null : !!(p && quoteIsIn(f.sourceQuote, p.text));
    if (!f.quoteVerified && v !== 'not_found') {   // the sentence may be in another of the claim's passages
      var other = f.passages.filter(function (x) { return quoteIsIn(f.sourceQuote, x.text); })[0];
      if (other) { f.quoteVerified = true; f.source = { page: other.page, url: other.url }; }
    }
    f.shown = v !== 'not_found' && f.quoteVerified ? v : 'not_found';
  });
  return { ok: true, facts: facts, usage: usage, ms: Date.now() - t0, wikiMs: tWiki, judged: !!res };
}

module.exports = { search: search, pageText: pageText, passagesOf: passagesOf, terms: terms, rank: rank, passagesFor: passagesFor,
  factsPrompt: factsPrompt, judgePrompt: judgePrompt, parseJson: parseJson, quoteIsIn: quoteIsIn, lookup: lookup, MAX_CLAIMS: MAX_CLAIMS };
