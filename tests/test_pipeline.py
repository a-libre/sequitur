#!/usr/bin/env python3
"""End-to-end tests of the page with scripted stand-ins for Claude and for the Exa connector."""
import functools
import http.server
import json
import subprocess
import sys
import threading
from playwright.sync_api import sync_playwright

import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# served over http: a browser sometimes drops the localStorage of a file:// page when the page reloads
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
_srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT + '/dist'))
threading.Thread(target=_srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/artifact.html' % _srv.server_address[1]
EX = json.loads(subprocess.check_output(['node', '-e', "console.log(JSON.stringify(require('" + ROOT + "/src/examples.js')))"]))
by_key = {e['key']: e for e in EX}

MOCK = r"""
(() => {
  const all = __CFG__;
  // a test can switch scripts across a reload by setting localStorage.__phase
  const cfg = all['phase' + (localStorage.getItem('__phase') || '0')] || all;
  const log = [];
  window.__mockLog = log;
  const stageOf = (p) => p.startsWith('You are the first stage') ? 'map'
    : p.startsWith('You are the second stage') ? 'formal'
    : p.startsWith('Some formulas you wrote') ? 'fix'
    : p.startsWith('You are the repair stage') ? 'repair'
    : p.startsWith('You are the extraction stage') ? 'numbers'
    : p.startsWith('You are the final stage') ? 'appraise'
    : p.startsWith('You are the writing stage') ? 'brief'
    : p.startsWith('You are the read-back stage') ? 'readback' : 'unknown';
  // The brief and its read-back answer themselves unless a test scripts them:
  // the brief restates each claim in its own words, and the read-back finds the formula of the line a sentence restates.
  const dataOf = (p) => JSON.parse(p.slice(p.indexOf('DATA:\n') + 6).split('\n\n')[0]);
  const lc = (t) => t.charAt(0).toLowerCase() + t.slice(1);
  const auto = (stage, input) => {
    const d = dataOf(input);
    if (stage === 'brief') {
      return { sentences: d.claims.map(c => ({ text: c.role === 'added' ? 'The argument assumes that ' + lc(c.text) : c.role === 'stated' ? c.text : 'So ' + lc(c.text), says: [c.id] })) };
    }
    const f = {};
    window.__sequitur.state.R.formal.arguments.forEach(a => {
      a.premises.forEach(x => { f[lc(x.reading)] = x.formula; });
      a.bridges.forEach(x => { f[lc(x.reading)] = x.formula; });
      f[lc(a.conclusion.reading)] = a.conclusion.formula;
    });
    return { formulas: d.sentences.map(x => ({ n: x.n, formula: f[lc(x.text.replace(/^The argument assumes that /, '').replace(/^So /, ''))] || 'true' })) };
  };
  const counts = {};
  const sample = (input, opts) => new Promise((resolve, reject) => {
    const stage = stageOf(input);
    counts[stage] = (counts[stage] || 0) + 1;
    const retry = /could not be read as JSON/.test(input);
    log.push({ stage, n: counts[stage], retry, tier: opts && opts.modelTier, fresh: !!(opts && opts.cache && opts.cache.refresh), prompt: input });
    const script = cfg[stage] || [];
    let step = script[Math.min(counts[stage], script.length) - 1];
    if ((!step || step.auto) && (stage === 'brief' || stage === 'readback')) step = { json: auto(stage, input) };
    const delay = cfg.delay || 30;
    const sig = opts && opts.signal;
    if (sig && sig.aborted) return reject({ code: 'cancelled', message: 'aborted' });
    const onAbort = () => { clearTimeout(t); reject({ code: 'cancelled', message: 'aborted' }); };
    if (sig) sig.addEventListener('abort', onAbort);
    const t = setTimeout(() => {
      if (sig) sig.removeEventListener('abort', onAbort);
      if (!step) return reject({ code: 'upstream_error', message: 'no script for ' + stage });
      if (step.error) return reject({ code: step.error, message: 'scripted' });
      const text = typeof step.text === 'string' ? step.text : JSON.stringify(step.json);
      if (opts && opts.onText) opts.onText({ text: text.slice(0, 10), delta: text.slice(0, 10) });
      if (opts && opts.onText) opts.onText({ text, delta: text.slice(10) });
      resolve({ text, truncated: !!step.truncated, modelTierApplied: (opts && opts.modelTier) || 'default' });
    }, delay);
  });
  const mcpLog = [];
  window.__mcpLog = mcpLog;
  const mcp = cfg.mcp ? {
    callTool: (server, tool, input) => new Promise((resolve, reject) => {
      mcpLog.push({ server, tool, input });
      const step = cfg.mcp[Math.min(mcpLog.length, cfg.mcp.length) - 1];
      setTimeout(() => step.error ? reject(Object.assign({ message: 'scripted' }, step.error)) : resolve({ content: [{ type: 'text', text: step.text }] }), 20);
    })
  } : null;
  window.claude = { use: (name) => Promise.resolve(name === 'sample' ? (cfg.noSample ? null : sample) : name === 'mcp' ? mcp : null) };
})();
"""

fails = []


def check(name, cond, extra=''):
    print(('ok   ' if cond else 'FAIL ') + name + ((' -> ' + str(extra)) if extra and not cond else ''))
    if not cond:
        fails.append(name)


SNAP = """() => {
  const S = window.__sequitur.state, R = S.R || {};
  return {
    source: R.source, error: S.error, unavailable: !!S.unavailable, running: S.running,
    stages: S.stages.filter(s => s.k !== 'brief').map(s => s.k + ':' + s.state),
    brief: (S.stages.filter(s => s.k === 'brief')[0] || {}).state || null,
    briefStageNote: (S.stages.filter(s => s.k === 'brief')[0] || {}).note || null,
    briefText: document.querySelector('.brief-text') ? document.querySelector('.brief-text').innerText : null,
    briefParas: document.querySelectorAll('.brief-text p').length,
    briefTags: [...document.querySelectorAll('.brief-text .btag')].map(t => t.textContent),
    briefNotes: [...document.querySelectorAll('#brief .brief-notes li, #brief .note-edit, #brief .sec-lead')].map(t => t.textContent),
    briefUnconfirmed: !!document.querySelector('#brief .brief-notes li.unconfirmed'),
    briefCalls: window.__mockLog.filter(l => l.stage === 'brief' || l.stage === 'readback').map(l => l.stage + (l.retry ? '(retry)' : '') + (l.fresh ? '(fresh)' : '') + ':' + l.tier),
    sheets: [...document.querySelectorAll('.sheet .sheet-verdict .chip')].map(c => c.textContent),
    verdict: document.querySelector('.vlabel') ? document.querySelector('.vlabel').textContent : null,
    nums: [...document.querySelectorAll('.num .num-head .chip:first-child')].map(c => c.textContent),
    bridgeRatings: [...document.querySelectorAll('.assess .chip')].map(c => c.textContent),
    saved: !!localStorage.getItem('sequitur.v1.last'),
    tabs: [...document.querySelectorAll('#tabs .tab')].map(t => t.textContent + (t.classList.contains('on') ? '*' : '')),
    runDisabled: document.getElementById('run').disabled,
    errorShown: document.getElementById('run-error').hidden ? null : document.getElementById('run-error').textContent,
    inputMsg: document.getElementById('input-msg').hidden ? null : document.getElementById('input-msg').textContent,
    progressTitle: document.querySelector('#progress .sec-title, #progress details.ran > summary') ? document.querySelector('#progress .sec-title, #progress details.ran > summary').textContent : null,
    resumeBtn: !!document.querySelector('#progress [data-act=resume]'),
    calls: window.__mockLog.filter(l => l.stage !== 'brief' && l.stage !== 'readback').map(l => l.stage + (l.retry ? '(retry)' : '') + (l.fresh ? '(fresh)' : '') + ':' + l.tier),
    mcpCalls: window.__mcpLog.map(l => l.server + '/' + l.tool + '@' + (l.input.offset || 0)),
    src: document.getElementById('src').value,
    banner: document.querySelector('.banner p') ? document.querySelector('.banner p').textContent : null,
    sourceUrl: R.sourceUrl || null,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
  };
}"""


class Session:
    def __init__(self, pw, name, cfg):
        self.name = name
        self.b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        self.page = self.b.new_context(viewport={'width': 390, 'height': 844}).new_page()
        self.errs = []
        self.page.on('console', lambda m: m.type == 'error' and self.errs.append(m.text[:300]))
        self.page.on('pageerror', lambda e: self.errs.append('uncaught: ' + str(e)[:500]))
        self.page.add_init_script(MOCK.replace('__CFG__', json.dumps(cfg)))
        self.page.goto(URL)
        self.page.wait_for_timeout(700)
        print('\n== ' + name)

    def start(self, text, depth='thorough'):
        self.page.fill('#src', text)
        self.page.click('#depth-wrap [data-depth="%s"]' % depth)
        self.page.click('#run')

    def settle(self):
        self.page.wait_for_function("() => !window.__sequitur.state.running && !window.__sequitur.state.fetching", timeout=90000)
        self.page.wait_for_timeout(500)
        return self.page.evaluate(SNAP)

    def expect(self, st, **kw):
        for k, v in kw.items():
            check(self.name + ' / ' + k, st.get(k) == v, 'got ' + json.dumps(st.get(k)))

    def close(self):
        check(self.name + ' / no console errors', not self.errs, self.errs)
        check(self.name + ' / no sideways overflow', not self.page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth"))
        self.b.close()


sci, phil, evd = by_key['science'], by_key['philosophy'], by_key['everyday']
ALL_DONE = ['map:done', 'formal:done', 'check:done', 'repair:done', 'numbers:done', 'appraise:done']
good = lambda ex: {'map': [{'json': ex['map']}], 'formal': [{'json': ex['formal']}], 'repair': [{'json': ex['repairs']}],
                   'numbers': [{'json': ex['numbers']}], 'appraise': [{'json': ex['appraisal']}]}

with sync_playwright() as pw:
    # A. happy path, then run single steps again
    s = Session(pw, 'A happy path (science)', good(sci))
    s.start(sci['text'])
    st = s.settle()
    s.expect(st, source='live', error=None, stages=ALL_DONE, saved=True, resumeBtn=False,
             sheets=['Valid only with 3 added premises', 'Valid only with 2 added premises'],
             verdict='The conclusion does not follow',
             progressTitle='How this check ran, and how to run a step again',
             calls=['map:complex', 'numbers:default', 'formal:complex', 'repair:complex', 'appraise:complex'])
    check('A / five bridge ratings', len(st['bridgeRatings']) == 5, st['bridgeRatings'])
    check('A / last-check tab is active', 'Your last check*' in st['tabs'], st['tabs'])
    # run the repair step again: a confirmation names the later step, then repair and judging are redone with a fresh answer
    s.page.click('#progress details.ran > summary')
    s.page.click('#progress [data-act=rerun][data-stage=repair]')
    confirm = s.page.inner_text('#progress .confirm p')
    check('A / confirmation names the later step', 'judge what logic cannot settle' in confirm, confirm)
    s.page.click('#progress [data-act=rerun-yes]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, verdict='The conclusion does not follow',
             calls=['map:complex', 'numbers:default', 'formal:complex', 'repair:complex', 'appraise:complex', 'repair(fresh):complex', 'appraise:complex'])
    # run the judging step again: nothing depends on it, so there is no confirmation
    s.page.click('#progress details.ran > summary') if not s.page.evaluate("() => document.querySelector('#progress details.ran').open") else None
    s.page.click('#progress [data-act=rerun][data-stage=appraise]')
    st = s.settle()
    check('A / judging rerun is fresh', st['calls'][-1] == 'appraise(fresh):complex' and len(st['calls']) == 8, st['calls'])
    # run the map again: everything but the numbers is redone
    s.page.click('#progress details.ran > summary') if not s.page.evaluate("() => document.querySelector('#progress details.ran').open") else None
    s.page.click('#progress [data-act=rerun][data-stage=map]')
    s.page.click('#progress [data-act=rerun-yes]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE)
    check('A / map rerun redoes later steps but not the numbers', st['calls'][8:] == ['map(fresh):complex', 'formal:complex', 'repair:complex', 'appraise:complex'], st['calls'][8:])
    s.close()

    # B. rough path: fenced JSON, a broken formula, a failed first repair, a failed numbers call, an over-generous verdict; then resume
    bad_formal = json.loads(json.dumps(phil['formal']))
    bad_formal['arguments'][1]['premises'][0]['formula'] = '[]G or []~G)'
    bad_formal['arguments'][1]['premises'][2]['formula'] = '`[]~G -> ~<>G.`'
    weak_repair = {'repairs': [{'argument': 'A2', 'bridges': [{'formula': 'NotRuledOutG -> NotRuledOutG', 'reading': 'A premise that does not help.', 'why': 'None.'}]}]}
    generous = json.loads(json.dumps(phil['appraisal'])); generous['verdict'] = 'follows'
    cfgB = {
        'map': [{'text': 'Here is the map you asked for.\n```json\n' + json.dumps(phil['map']) + '\n```\nLet me know if you need more.'}],
        'formal': [{'json': bad_formal}],
        'fix': [{'json': {'fixes': [{'argument': 'A2', 'line': 'P1', 'formula': '[]G | []~G'}]}}],
        'repair': [{'json': weak_repair}, {'json': phil['repairs']}],
        'numbers': [{'error': 'upstream_error'}, {'json': {'claims': [{'id': 'c1', 'quote': 'About 61% of readers (n = 40) agreed.', 'what': 'A share.', 'type': 'grim', 'mean': '3.48', 'n': '20'}]}}],
        'appraise': [{'json': generous}],
    }
    s = Session(pw, 'B rough path (philosophy)', cfgB)
    s.start(phil['text'] + '\n\nAbout 61% of readers (n = 40) agreed.', depth='quick')
    st = s.settle()
    s.expect(st, source='live', resumeBtn=True, progressTitle='This check is not finished',
             stages=['map:done', 'formal:done', 'check:done', 'repair:done', 'numbers:fail', 'appraise:done'],
             sheets=['Valid as stated', 'Valid only with 1 added premise'],
             verdict='The conclusion does not follow',   # worked out from the ratings, not taken from the reply
             calls=['map:default', 'numbers:default', 'formal:default', 'fix:default', 'repair:default', 'repair:default', 'appraise:default'])
    check('B / error offers to resume', st['error'] is not None and 'Resume the check' in st['error'], st['error'])
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, resumeBtn=False, nums=['Does not match'])
    check('B / resume ran only the numbers, then judged again', st['calls'][7:] == ['numbers:default', 'appraise:default'], st['calls'][7:])
    s.close()

    # C. a first reply that is not JSON at all, then a good one
    cfgC = good(evd); cfgC['map'] = [{'text': 'I would be happy to help with that.'}, {'json': evd['map']}]
    s = Session(pw, 'C unreadable first reply (everyday)', cfgC)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, source='live', error=None, stages=ALL_DONE,
             sheets=['Valid as stated', 'Valid only with 2 added premises'], verdict='The conclusion does not follow',
             calls=['map:complex', 'map(retry):complex', 'numbers:default', 'formal:complex', 'repair:complex', 'appraise:complex'])
    s.close()

    # D. the viewer presses Stop during the second stage, then resumes
    cfgD = good(evd); cfgD['delay'] = 700
    s = Session(pw, 'D stopped, then resumed', cfgD)
    s.start(evd['text'])
    s.page.wait_for_timeout(1100)
    s.page.click('#progress [data-act=stop]')
    st = s.settle()
    s.expect(st, source='live', resumeBtn=True, saved=True, runDisabled=False,
             error='The check was stopped. The finished steps are kept, and you can resume from where it stopped.',
             stages=['map:done', 'formal:stop', 'check:todo', 'repair:todo', 'numbers:stop', 'appraise:todo'],
             verdict='The check did not finish')
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, verdict='The conclusion does not follow',
             calls=['map:complex', 'numbers:default', 'formal:complex', 'numbers:default', 'formal:complex', 'repair:complex', 'appraise:complex'])
    s.close()

    # E. Claude is not allowed
    s = Session(pw, 'E not allowed', {'map': [{'error': 'not_granted'}]})
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, source='example', runDisabled=True, unavailable=True, saved=False)
    check('E / error explains', st['errorShown'] is not None and 'not allowed' in st['errorShown'], st['errorShown'])
    s.close()

    # F. an argument the repair stage cannot fix, and a judging step that hits a usage limit
    hopeless = {'repairs': [{'argument': 'A2', 'bridges': [{'formula': 'UniversitiesShouldAdopt &', 'reading': 'Broken.', 'why': 'None.'}]},
                            {'argument': 'A1', 'bridges': [{'formula': '~SampleDifference', 'reading': 'The opposite of a stated premise.', 'why': 'None.'}]}]}
    cfgF = {'map': [{'json': sci['map']}], 'formal': [{'json': sci['formal']}], 'repair': [{'json': hopeless}, {'json': hopeless}],
            'fix': [{'error': 'upstream_error'}], 'numbers': [{'json': {'claims': []}}], 'appraise': [{'error': 'rate_limited'}, {'json': sci['appraisal']}]}
    s = Session(pw, 'F unrepairable, judging limited', cfgF)
    s.start(sci['text'])
    st = s.settle()
    s.expect(st, source='live', sheets=['Does not follow', 'Does not follow'], verdict='As stated, the conclusion does not follow', resumeBtn=True,
             stages=['map:done', 'formal:done', 'check:done', 'repair:done', 'numbers:done', 'appraise:fail'])
    check('F / error names the usage limit', st['error'] is not None and 'usage limit' in st['error'], st['error'])
    n_before = len(st['calls'])
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, verdict='The conclusion does not follow')
    check('F / resume ran only the judging step', st['calls'][n_before:] == ['appraise:complex'], st['calls'][n_before:])
    s.close()

    # G. a failure at the first stage keeps the text and can be tried again
    cfgG = good(evd); cfgG['map'] = [{'error': 'upstream_error'}, {'json': evd['map']}]
    s = Session(pw, 'G first stage fails', cfgG)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, source='live', resumeBtn=True, saved=False, stages=['map:fail', 'formal:todo', 'check:todo', 'repair:todo', 'numbers:todo', 'appraise:todo'])
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE)
    s.close()

    # H. the page is reloaded after an interruption: the saved steps and the text come back
    cfgH = {'phase0': dict(good(sci), formal=[{'error': 'upstream_error'}]), 'phase1': good(sci)}
    s = Session(pw, 'H reload, then resume', cfgH)
    s.start(sci['text'])
    st = s.settle()
    s.expect(st, resumeBtn=True, saved=True, stages=['map:done', 'formal:fail', 'check:todo', 'repair:todo', 'numbers:done', 'appraise:todo'])
    s.page.evaluate("() => localStorage.setItem('__phase', '1')")
    s.page.reload()
    s.page.wait_for_timeout(900)
    st = s.page.evaluate(SNAP)
    s.expect(st, source='live', resumeBtn=True, progressTitle='This check is not finished',
             stages=['map:done', 'formal:todo', 'check:todo', 'repair:todo', 'numbers:done', 'appraise:todo'])
    check('H / the text is back in the box', st['src'] == sci['text'].strip())
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, verdict='The conclusion does not follow',
             calls=['formal:complex', 'repair:complex', 'appraise:complex'])
    s.close()

    # I. a link: read in two parts through the connector, cleaned, then checked
    body = evd['text']
    half = len(body) // 2
    part1 = '# Remote work is failing\nURL: https://example.com/post\nPublished: 2026-11-02\n\n' + body[:half] + '<sup>[1]</sup>\n\n[Showing characters 0 to ' + str(half) + '. Call web_fetch_exa with this URL and offset=' + str(half) + ' to read more.]'
    part2 = body[half:] + ' See [the survey](https://example.com/survey) for details.'
    cfgI = good(evd); cfgI['mcp'] = [{'text': part1}, {'text': part2}]
    s = Session(pw, 'I link, two parts', cfgI)
    s.start('  https://example.com/post  ')
    st = s.settle()
    s.expect(st, source='live', error=None, stages=ALL_DONE, sourceUrl='https://example.com/post',
             mcpCalls=['Exa/web_fetch_exa@0', 'Exa/web_fetch_exa@' + str(half)],
             src=body + ' See the survey for details.')
    check('I / banner names the site and links to it', st['banner'] is not None and 'Text from example.com' in st['banner'] and 'Open the source page.' in st['banner'], st['banner'])
    check('I / message reports the load', st['inputMsg'] is not None and 'from example.com' in st['inputMsg'], st['inputMsg'])
    s.close()

    # J. a link when the connector is missing, blocked, flaky, or returns almost nothing
    for label, mcp, want in [
        ('not connected', [{'error': {'code': 'server_not_connected'}}], 'not connected to your Claude account'),
        ('blocked page', [{'error': {'code': 'tool_error'}}], 'could not read that page'),
        ('thin page', [{'text': '# Sign in\nURL: https://example.com/post\n\nPlease sign in to continue.'}], 'Almost no text came back'),
        ('no connectors in this view', None, 'connectors cannot be used from this view'),
    ]:
        cfgJ = good(evd)
        if mcp is not None:
            cfgJ['mcp'] = mcp
        s = Session(pw, 'J link fails: ' + label, cfgJ)
        s.start('https://example.com/post')
        st = s.settle()
        s.expect(st, source='example', calls=[], runDisabled=False, src='https://example.com/post')
        check('J ' + label + ' / message explains and offers pasting', st['inputMsg'] is not None and want in st['inputMsg'] and 'paste it here' in st['inputMsg'], st['inputMsg'])
        s.close()
    cfgK = good(evd); cfgK['mcp'] = [{'error': {'code': 'server_unavailable', 'retryable': True, 'retryAfterMs': 50}}, {'text': '# T\nURL: https://example.com/post\n\n' + body}]
    s = Session(pw, 'K link, one retry', cfgK)
    s.start('https://example.com/post')
    st = s.settle()
    s.expect(st, source='live', error=None, stages=ALL_DONE, mcpCalls=['Exa/web_fetch_exa@0', 'Exa/web_fetch_exa@0'], src=body)
    s.close()

    # ---------------- the plain-language brief
    FIRST = 'A second reading turned these sentences back into logic'

    # L. every worked example shows a brief that the prover confirms; then a check of the viewer's own text gets one
    s = Session(pw, 'L brief: examples and a happy path', good(evd))
    for key, tags in [('everyday', ['added, contradicted', 'added, contestable']), ('philosophy', ['added, doubtful']),
                      ('science', ['added, contradicted', 'added, contradicted', 'added, plausible', 'added, contestable', 'added, contestable'])]:
        s.page.click('#tabs [data-example=%s]' % key)
        s.page.wait_for_timeout(900)
        st = s.page.evaluate(SNAP)
        check('L / example ' + key + ' marks its added premises with their ratings', st['briefTags'] == tags, st['briefTags'])
        check('L / example ' + key + ' is confirmed by the prover', any(FIRST in n and 'logically equivalent to the conclusion tested' in n for n in st['briefNotes']) and not st['briefUnconfirmed'], st['briefNotes'])
        check('L / example ' + key + ' shows no formula in its prose', '->' not in st['briefText'] and '(x)' not in st['briefText'], st['briefText'])
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, source='live', error=None, stages=ALL_DONE, brief='done', resumeBtn=False, briefParas=2,
             briefCalls=['brief:complex', 'readback:complex'], briefTags=['added, contradicted', 'added, contestable'], briefUnconfirmed=False,
             calls=['map:complex', 'numbers:default', 'formal:complex', 'repair:complex', 'appraise:complex'])
    check('L / the brief states the added premises as assumptions', 'The argument assumes that everyone employed by any company is at home.' in st['briefText'], st['briefText'])
    check('L / the brief ends on the conclusion', st['briefText'].strip().endswith('So every company should bring its people back to the office.'), st['briefText'][-120:])
    check('L / the note says what the prover found', any(FIRST in n for n in st['briefNotes']), st['briefNotes'])
    check('L / the note counts the added sentences and gives their ratings', any('2 sentences state premises that the author did not give' in n and '1 contradicted, 1 contestable' in n and 'read the marked sentences with care' in n for n in st['briefNotes']), st['briefNotes'])
    check('L / the step reports the confirmation', 'The prover confirmed the brief' in (st['briefStageNote'] or ''), st['briefStageNote'])
    prompts = s.page.evaluate("() => window.__mockLog.filter(l => l.stage === 'brief' || l.stage === 'readback').map(l => l.prompt)")
    check('L / the writer saw no formula and the reader saw no proof', 'Watched(x) ->' not in prompts[0] and 'AtHome(x) -> ~Works(x)' not in prompts[1].split('Formula syntax')[0], [p[:80] for p in prompts])
    md = s.page.evaluate("() => window.__sequitur.markdown(window.__sequitur.state.R)")
    check('L / the exported report carries the brief', '## The argument in plain language' in md and 'is at home. [added, contradicted]' in md and '- [machine] ' + FIRST in md, md[:900])
    check('L / the brief comes before the line-by-line arguments', md.index('## The argument in plain language') < md.index('## Argument 1'))
    s.page.click('#brief [data-act=copy-brief]')
    s.page.wait_for_timeout(300)
    copied = s.page.evaluate("() => ({ msg: document.getElementById('brief-msg').textContent, area: document.getElementById('brief-area').value })")
    check('L / the brief can be copied', 'on your clipboard' in copied['msg'] or 'So every company should bring' in copied['area'], copied)
    # run the brief step again: nothing depends on it, so there is no confirmation, and nothing else is redone
    s.page.click('#progress details.ran > summary')
    s.page.click('#progress [data-act=rerun][data-stage=brief]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, brief='done', verdict='The conclusion does not follow',
             briefCalls=['brief:complex', 'readback:complex', 'brief(fresh):complex', 'readback:complex'],
             calls=['map:complex', 'numbers:default', 'formal:complex', 'repair:complex', 'appraise:complex'])
    # run the judging step again: the brief does not rest on it, so the brief is kept
    s.page.click('#progress details.ran > summary') if not s.page.evaluate("() => document.querySelector('#progress details.ran').open") else None
    s.page.click('#progress [data-act=rerun][data-stage=appraise]')
    st = s.settle()
    check('L / judging again keeps the brief', len(st['briefCalls']) == 4 and st['brief'] == 'done' and st['calls'][-1] == 'appraise(fresh):complex', st['briefCalls'])
    # an edit to the formal version makes the brief out of date, and the page says so
    s.page.evaluate("() => { const R = window.__sequitur.state.R; R.edited = { A1: true }; return window.__sequitur.show(R); }")
    s.page.wait_for_timeout(700)
    st = s.page.evaluate(SNAP)
    check('L / an edited argument marks the brief as out of date', any('This brief was written for the original version' in n for n in st['briefNotes']) and not any(FIRST in n for n in st['briefNotes']), st['briefNotes'])
    s.close()

    # M. a first draft that breaks the writing rules is sent back once, with its faults listed
    sloppy = {'sentences': [
        {'text': 'Anyone who is not watched does not work.', 'says': ['A1.P1']},
        {'text': 'They are not watched at home.', 'says': ['A1.P2']},
        {'text': 'Clearly anyone who is at home does not work.', 'says': ['A1.C']},
        {'text': 'A company survives only if at least one of the people it employs works \u2014 that much is plain.', 'says': ['A2.P2']},
        {'text': 'Everyone employed by any company is at home.', 'says': ['A2.H1']},
        {'text': 'The argument assumes that any company that cannot survive as it is should bring its people back to the office.', 'says': ['A2.H2']},
        {'text': 'So every company should bring its people back to the office.', 'says': ['A2.C']}]}
    cfgM = good(evd); cfgM['brief'] = [{'json': sloppy}, {'auto': True}]
    s = Session(pw, 'M brief: a sloppy draft is rewritten', cfgM)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, error=None, brief='done', briefCalls=['brief:complex', 'brief:complex', 'readback:complex'], briefUnconfirmed=False)
    second = s.page.evaluate("() => window.__mockLog.filter(l => l.stage === 'brief')[1].prompt")
    for want in ['previous_attempt', 'Sentence 2 begins with a pronoun', 'emphasis phrase \\"Clearly\\"', 'Sentence 3 states a conclusion. Begin it with', 'punctuation other than commas and full stops', 'Sentence 5 states an added claim without saying that the argument assumes it']:
        check('M / the rewrite is told: ' + want[:40], want in second, second[second.find('previous_attempt'):][:1500])
    check('M / the final brief is the rewritten one', 'They are not watched' not in st['briefText'] and 'Clearly' not in st['briefText'], st['briefText'])
    s.close()

    # N. the prose does not hold up when it is read back: one rewrite, and then the page says so plainly
    right = [x['formula'] for x in evd['brief']['sentences']]
    wrong = list(right); wrong[1] = 'some x. (AtHome(x) & ~Watched(x))'
    rb = lambda fs: {'json': {'formulas': [{'n': i + 1, 'formula': f} for i, f in enumerate(fs)]}}
    cfgN = good(evd); cfgN['readback'] = [rb(wrong), rb(wrong)]
    s = Session(pw, 'N brief: not confirmed by the prover', cfgN)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, error=None, brief='done', resumeBtn=False, briefUnconfirmed=True, briefCalls=['brief:complex', 'readback:complex', 'brief:complex', 'readback:complex'])
    check('N / the note names the step that failed', any('The prover did not confirm this brief' in n and 'Why people at home do not work' in n and 'did not follow' in n and 'line-by-line version below' in n for n in st['briefNotes']), st['briefNotes'])
    check('N / the step reports it too', 'did not confirm' in (st['briefStageNote'] or ''), st['briefStageNote'])
    second = s.page.evaluate("() => window.__mockLog.filter(l => l.stage === 'brief')[1].prompt")
    check('N / the rewrite is told which step failed', 'could not be derived from the sentences that state its claims' in second and 'Why people at home do not work' in second)
    md = s.page.evaluate("() => window.__sequitur.markdown(window.__sequitur.state.R)")
    check('N / the exported report says the brief was not confirmed', '- [machine] The prover did not confirm this brief' in md)
    s.close()
    # ... and a rewrite that does hold up is accepted
    cfgN2 = good(evd); cfgN2['readback'] = [rb(wrong), rb(right)]
    s = Session(pw, 'N2 brief: confirmed on the second try', cfgN2)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, error=None, brief='done', briefUnconfirmed=False, briefCalls=['brief:complex', 'readback:complex', 'brief:complex', 'readback:complex'])
    s.close()

    # O. a draft that keeps leaving out a line is replaced by the checked lines themselves
    partial = {'sentences': sloppy['sentences'][:3]}
    cfgO = good(evd); cfgO['brief'] = [{'json': partial}, {'json': partial}]
    s = Session(pw, 'O brief: falls back to the checked lines', cfgO)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, error=None, brief='done', resumeBtn=False, briefCalls=['brief:complex', 'brief:complex'], briefUnconfirmed=False, briefTags=['added, contradicted', 'added, contestable'])
    check('O / the lines are shown in the formal version\u2019s own words', 'The argument assumes the following: Everyone employed by any company is at home.' in st['briefText'] and 'Therefore: Every company should bring its people back to the office.' in st['briefText'], st['briefText'])
    check('O / the note explains why', any('checked lines themselves' in n for n in st['briefNotes']), st['briefNotes'])
    s.close()

    # P. the writing step hits a usage limit: the report is complete without it, and resuming runs that step alone
    cfgP = {'phase0': dict(good(evd), brief=[{'error': 'rate_limited'}, {'auto': True}]), 'phase1': good(evd)}
    s = Session(pw, 'P brief: fails, then resumed', cfgP)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, stages=ALL_DONE, brief='fail', resumeBtn=True, verdict='The conclusion does not follow', briefText=None, progressTitle='This check is not finished')
    check('P / the error names the limit and offers to resume', 'usage limit' in (st['error'] or '') and 'Resume the check' in st['error'], st['error'])
    n_before = len(st['calls'])
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, brief='done', resumeBtn=False, briefCalls=['brief:complex', 'brief:complex', 'readback:complex'])
    check('P / resume ran only the writing step', len(st['calls']) == n_before, st['calls'][n_before:])
    # a check saved before briefs existed has no brief: it comes back as unfinished, and resuming writes one
    s.page.evaluate("() => { const R = JSON.parse(localStorage.getItem('sequitur.v1.last')); delete R.brief; localStorage.setItem('sequitur.v1.last', JSON.stringify(R)); localStorage.setItem('__phase', '1'); }")
    s.page.reload()
    s.page.wait_for_timeout(900)
    st = s.page.evaluate(SNAP)
    s.expect(st, source='live', resumeBtn=True, brief='todo', briefText=None, verdict='The conclusion does not follow')
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, brief='done', resumeBtn=False, calls=[], briefCalls=['brief:complex', 'readback:complex'])
    s.close()

    # Q. when no valid version of the argument exists, there is nothing to write, and the page says so
    s = Session(pw, 'Q brief: skipped', {'map': [{'json': sci['map']}], 'formal': [{'json': sci['formal']}], 'repair': [{'json': hopeless}, {'json': hopeless}],
                                         'fix': [{'error': 'upstream_error'}], 'numbers': [{'json': {'claims': []}}], 'appraise': [{'json': sci['appraisal']}]})
    s.start(sci['text'])
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, brief='skip', resumeBtn=False, briefCalls=[], briefText=None)
    check('Q / the page says why there is no brief', any('the prover found no valid version of argument 1' in n for n in st['briefNotes']), st['briefNotes'])
    s.close()

    # R. ratings: a missing one is asked for once, a word from the other scale is read as its counterpart, and a low rating needs a reason
    ap = json.loads(json.dumps(evd['appraisal']))
    ap['bridges'] = [{'argument': 'A2', 'id': 'H1', 'rating': 'doubtful', 'reason': 'x', 'rival': 'A rival.', 'because': '', 'answer': ''}]
    for x in ap['steps']: x['rating'] = 'plausible'
    more = {'bridges': [{'argument': 'A2', 'id': 'H1', 'rating': 'contradicted', 'reason': 'Not used.'}, {'argument': 'A2', 'id': 'H2', 'rating': 'moderate', 'reason': 'Filled in.'}], 'steps': []}
    cfgR = good(evd); cfgR['appraise'] = [{'json': ap}, {'json': more}]
    s = Session(pw, 'R ratings', cfgR)
    s.start(evd['text'])
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, verdict='It follows, given reasonable unstated premises')
    got = s.page.evaluate("() => { const a = window.__sequitur.state.R.appraisal; return [a.bridges.map(b => b.id + ':' + b.rating), [...new Set(a.steps.map(x => x.rating))]]; }")
    check('R / the ratings after the second ask', got == [['H1:plausible', 'H2:plausible'], ['moderate']], got)
    check('R / asked exactly once more', st['calls'].count('appraise:complex') == 2, st['calls'])
    s.close()

print('\n' + ('ALL PASSED' if not fails else 'FAILED: ' + ', '.join(fails)))
sys.exit(1 if fails else 0)
