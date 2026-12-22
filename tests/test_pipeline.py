#!/usr/bin/env python3
"""End-to-end tests of the page with scripted stand-ins for Claude and for the Exa connector."""
import json
import subprocess
import sys
from playwright.sync_api import sync_playwright

import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'file://' + ROOT + '/dist/artifact.html'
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
    : p.startsWith('You are the final stage') ? 'appraise' : 'unknown';
  const counts = {};
  const sample = (input, opts) => new Promise((resolve, reject) => {
    const stage = stageOf(input);
    counts[stage] = (counts[stage] || 0) + 1;
    const retry = /could not be read as JSON/.test(input);
    log.push({ stage, n: counts[stage], retry, tier: opts && opts.modelTier, fresh: !!(opts && opts.cache && opts.cache.refresh), prompt: input });
    const script = cfg[stage] || [];
    const step = script[Math.min(counts[stage], script.length) - 1];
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
    stages: S.stages.map(s => s.k + ':' + s.state),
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
    calls: window.__mockLog.map(l => l.stage + (l.retry ? '(retry)' : '') + (l.fresh ? '(fresh)' : '') + ':' + l.tier),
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
             verdict='It follows, given reasonable unstated premises',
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

print('\n' + ('ALL PASSED' if not fails else 'FAILED: ' + ', '.join(fails)))
sys.exit(1 if fails else 0)
