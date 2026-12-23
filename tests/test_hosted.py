#!/usr/bin/env python3
"""End-to-end tests of the hosted site in a real browser.

The built site in public/ is served locally with the same response headers that vercel.json sets,
so the content security policy is enforced. The three API routes and Anthropic's API are scripted.
Run `node scripts/build.mjs` first."""
import base64
import http.server
import io
import json
import os
import subprocess
import threading

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, 'public')
EX = json.loads(subprocess.check_output(['node', '-e', "console.log(JSON.stringify(require('" + ROOT + "/src/examples.js')))"]))
by_key = {e['key']: e for e in EX}
sci, phil, evd = by_key['science'], by_key['philosophy'], by_key['everyday']
VERCEL = json.load(open(os.path.join(ROOT, 'vercel.json')))
SITE_HEADERS = [(h['key'], h['value']) for rule in VERCEL['headers'] if rule['source'] == '/(.*)' for h in rule['headers']]


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def end_headers(self):
        for k, v in SITE_HEADERS:
            self.send_header(k, v)
        super().end_headers()

    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = 'http://127.0.0.1:%d' % server.server_address[1]

fails = []


def check(name, cond, extra=''):
    print(('ok   ' if cond else 'FAIL ') + name + ((' -> ' + str(extra)) if extra and not cond else ''))
    if not cond:
        fails.append(name)


def pdf_bytes(text):
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen import canvas
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=letter)
    y = 740
    for line in text.split('\n'):
        c.drawString(60, y, line)
        y -= 16
    c.save()
    return buf.getvalue()


SNAP = """() => {
  const S = window.__sequitur.state, H = window.__sequitur.hosted, R = S.R || {};
  const txt = (sel) => { const e = document.querySelector(sel); return e && !e.hidden ? e.textContent : null; };
  return {
    source: R.source, error: S.error, running: S.running, reader: R.reader || null, via: R.via || null,
    stages: S.stages.map(s => s.k + ':' + s.state),
    whos: [...document.querySelectorAll('#progress .swho')].map(e => e.textContent),
    verdict: txt('.vlabel'), banner: txt('.banner p'),
    runDisabled: document.getElementById('run').disabled,
    viaText: txt('#via'), viaClaude: txt('#via-claude'), claudeHref: document.querySelector('#via-claude a').getAttribute('href'),
    hostedShown: !document.getElementById('hosted').hidden,
    depthShown: !document.getElementById('depth-wrap').hidden,
    depth: (document.querySelector('#depth-wrap [aria-pressed="true"]') || { getAttribute: () => null }).getAttribute('data-depth'),
    keyOpen: document.getElementById('keybox').open, keyMsg: txt('#key-msg'), forgetShown: !document.getElementById('key-forget').hidden,
    keyField: document.getElementById('key').value, hasKey: !!H.key,
    stored: sessionStorage.getItem('sequitur.key'),
    privacy: txt('#privacy'), unavailableNote: txt('#unavailable'),
    inputMsg: txt('#input-msg'), src: document.getElementById('src').value, count: txt('#count'),
    howWho: txt('#how-who'), howLinks: txt('#how-links'),
    textLen: R.textLen || 0, truncated: !!R.truncated,
    worker: performance.getEntriesByType('resource').some(e => /\\/worker\\.js/.test(e.name)),
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
  };
}"""

ALL_DONE = ['map:done', 'formal:done', 'check:done', 'repair:done', 'numbers:done', 'appraise:done', 'brief:done']
BRIEF = ('brief', 'readback')
STAGE_OF = [('You are the writing stage', 'brief'), ('You are the read-back stage', 'readback'),
            ('You are the first stage', 'map'), ('You are the second stage', 'formal'), ('Some formulas you wrote', 'fix'),
            ('You are the repair stage', 'repair'), ('You are the extraction stage', 'numbers'), ('You are the final stage', 'appraise')]


def lc(t):
    return t[:1].lower() + t[1:]


def auto_brief(stage, data, formal, repairs):
    """The brief and its read-back answer themselves: the brief restates each claim, and the read-back finds the formula of the line a sentence restates."""
    if stage == 'brief':
        return {'sentences': [{'text': ('The argument assumes that ' + lc(c['text'])) if c['role'] == 'added' else c['text'] if c['role'] == 'stated' else 'So ' + lc(c['text']), 'says': [c['id']]} for c in data['claims']]}
    f = {}
    for a in (formal or {}).get('arguments', []):
        for x in a['premises']:
            f[lc(x['reading'])] = x['formula']
        f[lc(a['conclusion']['reading'])] = a['conclusion']['formula']
    for r in (repairs or {}).get('repairs', []):
        for b in r['bridges']:
            f[lc(b['reading'])] = b['formula']
    out = []
    for x in data['sentences']:
        t = x['text']
        for lead in ('The argument assumes that ', 'So '):
            if t.startswith(lead):
                t = t[len(lead):]
        out.append({'n': x['n'], 'formula': f.get(lc(t), 'true')})
    return {'formulas': out}


def answers(ex):
    return {'map': ex['map'], 'formal': ex['formal'], 'repair': ex['repairs'], 'numbers': ex['numbers'], 'appraise': ex['appraisal']}


class Session:
    """One browser page on the local site, with scripted answers for the API routes."""

    def __init__(self, pw, name, status, ask=None, read=None, anthropic=None):
        self.name = name
        self.status, self.ask, self.read, self.anthropic = status, ask or {}, read, anthropic
        self.asked, self.read_calls, self.key_calls, self.errs, self.outside = [], [], [], [], []
        self.b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        self.ctx = self.b.new_context(viewport={'width': 390, 'height': 844})
        self.page = self.ctx.new_page()
        self.page.on('console', lambda m: m.type == 'error' and self.errs.append(m.text[:300]))
        self.page.on('pageerror', lambda e: self.errs.append('uncaught: ' + str(e)[:500]))
        self.ctx.route('**/*', self.route)
        self.page.goto(BASE + '/')
        self.page.wait_for_timeout(700)
        print('\n== ' + name)

    def route(self, route):
        req = route.request
        url = req.url
        if url.startswith(BASE + '/api/status'):
            if self.status is None:
                return route.fulfill(status=500, body='down')
            return route.fulfill(status=200, content_type='application/json', body=json.dumps(self.status))
        if url.startswith(BASE + '/api/ask'):
            body = json.loads(req.post_data)
            self.asked.append({'stage': body['stage'], 'retry': body.get('retry'), 'args': body['args'], 'header': req.headers.get('x-sequitur'), 'keys': sorted(body.keys()), 'quick': body.get('quick')})
            if body['stage'] in BRIEF and body['stage'] not in self.ask:
                text = json.dumps(auto_brief(body['stage'], body['args'][0], self.source('formal'), self.source('repair')))
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({'text': text, 'truncated': False, 'model': 'x', 'usage': {'input': 1, 'output': 1}}))
            script = self.ask.get(body['stage'], [])
            n = len([a for a in self.asked if a['stage'] == body['stage']])
            step = script[min(n, len(script)) - 1] if script else {'status': 502, 'json': {'code': 'upstream_error'}}
            if 'status' in step:
                return route.fulfill(status=step['status'], content_type='application/json', body=json.dumps(step.get('json', {})))
            text = step['text'] if 'text' in step else json.dumps(step['json'])
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({'text': text, 'truncated': False, 'model': 'x', 'usage': {'input': 1, 'output': 1}}))
        if url.startswith(BASE + '/api/read'):
            body = json.loads(req.post_data)
            self.read_calls.append(body)
            step = self.read[min(len(self.read_calls), len(self.read)) - 1]
            return route.fulfill(status=step.get('status', 200), content_type='application/json', body=json.dumps(step['json']))
        if url.startswith('https://api.anthropic.com/'):
            if req.method == 'OPTIONS':
                return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST'})
            body = json.loads(req.post_data)
            prompt = body['messages'][0]['content']
            stage = next((s for start, s in STAGE_OF if prompt.startswith(start)), 'unknown')
            self.key_calls.append({'stage': stage, 'model': body['model'], 'key': req.headers.get('x-api-key'), 'browser': req.headers.get('anthropic-dangerous-direct-browser-access'),
                                   'version': req.headers.get('anthropic-version'), 'max_tokens': body.get('max_tokens'), 'url': url})
            cors = {'access-control-allow-origin': '*'}
            step = self.anthropic.get(stage) if isinstance(self.anthropic, dict) else None
            if step is None and stage in BRIEF and isinstance(self.anthropic, dict):
                data = json.loads(prompt[prompt.index('DATA:\n') + 6:].split('\n\n')[0])
                step = {'json': auto_brief(stage, data, self.source('formal'), self.source('repair'))}
            if step is None or 'status' in step:
                step = step or {'status': 500, 'json': {'type': 'error', 'error': {'type': 'api_error', 'message': 'x'}}}
                return route.fulfill(status=step['status'], headers=cors, content_type='application/json', body=json.dumps(step['json']))
            return route.fulfill(status=200, headers=cors, content_type='application/json',
                                 body=json.dumps({'type': 'message', 'content': [{'type': 'text', 'text': json.dumps(step['json'])}], 'stop_reason': 'end_turn', 'usage': {'input_tokens': 1, 'output_tokens': 1}}))
        if url.startswith(BASE + '/'):
            return route.continue_()
        # anything else would be a request to a third party: fonts are expected, nothing else is
        self.outside.append(url)
        return route.abort()

    def source(self, stage):
        """The scripted answer for a stage, wherever this session keeps it: the key route first, then the free route."""
        if isinstance(self.anthropic, dict) and 'json' in self.anthropic.get(stage, {}):
            return self.anthropic[stage]['json']
        steps = [x for x in self.ask.get(stage, []) if 'json' in x]
        return steps[-1]['json'] if steps else None

    def start(self, text):
        self.page.fill('#src', text)
        self.page.click('#run')

    def settle(self):
        self.page.wait_for_function("() => !window.__sequitur.state.running && !window.__sequitur.state.fetching", timeout=90000)
        self.page.wait_for_timeout(500)
        return self.snap()

    def snap(self):
        return self.page.evaluate(SNAP)

    def expect(self, st, **kw):
        for k, v in kw.items():
            check(self.name + ' / ' + k, st.get(k) == v, 'got ' + json.dumps(st.get(k)))

    def use_key(self, key, keep=False):
        self.page.evaluate("() => { document.getElementById('keybox').open = true; }")
        self.page.fill('#key', key)
        if keep:
            self.page.check('#key-keep')
        self.page.click('#key-use')
        self.page.wait_for_timeout(300)

    def close(self):
        errs = [e for e in self.errs if 'Failed to load resource' not in e or 'fonts.g' not in e]
        errs = [e for e in errs if 'net::ERR_FAILED' not in e]
        # a browser logs every refused request by itself; the page handles these answers
        errs = [e for e in errs if 'the server responded with a status of' not in e]
        check(self.name + ' / no console errors', not errs, errs)
        other = [u for u in self.outside if not (u.startswith('https://fonts.googleapis.com/') or u.startswith('https://fonts.gstatic.com/'))]
        check(self.name + ' / no request to any third party except the fonts', not other, other)
        check(self.name + ' / no sideways overflow', not self.page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth"))
        self.b.close()


FREE = {'free': True, 'model': {'label': 'Test Model 7'}, 'maxChars': 40000, 'artifactUrl': ''}
OFF = {'free': False, 'model': {'label': 'Test Model 7'}, 'maxChars': 40000, 'artifactUrl': 'https://claude.ai/artifact/abc'}
good = lambda ex: {k: [{'json': v}] for k, v in answers(ex).items()}
KEY = 'sk-ant-test-' + 'a' * 40

with sync_playwright() as pw:
    # A. a free check from start to finish
    s = Session(pw, 'A free check', FREE, ask=good(sci))
    st = s.snap()
    s.expect(st, hostedShown=True, runDisabled=False, depthShown=True, unavailableNote=None, viaClaude=None, keyOpen=False, hasKey=False)
    check('A / the page says what reads free checks', 'Test Model 7' in (st['viaText'] or '') and '40,000' in st['viaText'], st['viaText'])
    check('A / privacy note names the route', 'through Vercel' in st['privacy'] and 'Test Model 7' in st['privacy'], st['privacy'])
    check('A / how-it-works text is the hosted one', 'free checks are read by the model named above' in st['howWho'] and 'This site fetches the page' in st['howLinks'])
    check('A / the worked example ran its prover in the worker file', st['worker'] and st['verdict'] is not None, st)
    s.start(sci['text'])
    st = s.settle()
    s.expect(st, source='live', error=None, stages=ALL_DONE, reader='Test Model 7', via='free', verdict='The conclusion does not follow')
    check('A / the banner names the reader', 'read by Test Model 7' in (st['banner'] or ''), st['banner'])
    s.page.evaluate("() => { const d = document.querySelector('#progress details.ran'); if (d) d.open = true; }")
    whos = s.snap()['whos']
    check('A / each step names the reader, not Claude', whos and all('Claude' not in w for w in whos) and whos[0] == 'Test Model 7', whos)
    check('A / stages asked in order', [a['stage'] for a in s.asked] == ['map', 'numbers', 'formal', 'repair', 'appraise', 'brief', 'readback'], [a['stage'] for a in s.asked])
    check('A / the brief is shown and confirmed', s.page.evaluate("() => !!document.querySelector('.brief-text') && !document.querySelector('#brief .unconfirmed') && /A second reading turned/.test(document.querySelector('#brief .brief-notes').textContent)"))
    check('A / the writing step names the reader', whos[-1] == 'Test Model 7, tested by the prover', whos[-1])
    check('A / every call carries the page header and only stage, args, retry, quick', all(a['header'] == '1' and a['keys'] == ['args', 'quick', 'retry', 'stage'] for a in s.asked), s.asked[0]['keys'])
    check('A / a free check starts on the quicker setting, so every call asks for less thinking', all(a.get('quick') is True for a in s.asked) and st['depth'] == 'quick', [(a['stage'], a.get('quick')) for a in s.asked])
    by = {a['stage']: a['args'] for a in s.asked}
    check('A / argument shapes match the server contract',
          by['map'] == [sci['text']] and by['numbers'] == [sci['text']] and by['formal'][0] == sci['text'] and isinstance(by['formal'][1], dict)
          and isinstance(by['repair'][1], list) and by['repair'][2] == 1 and isinstance(by['appraise'][1], dict)
          and len(by['brief']) == 1 and isinstance(by['brief'][0]['claims'], list) and len(by['readback']) == 1 and isinstance(by['readback'][0]['sentences'], list))
    check('A / no call went to Anthropic', not s.key_calls)
    md = s.page.evaluate("() => window.__sequitur.markdown(window.__sequitur.state.R)")
    check('A / the exported report names the reader', "Test Model 7\u2019s assessment" in md)
    s.close()

    # B. the server builds exactly these prompts: replay the recorded calls through the real route code
    recorded = json.dumps([{'stage': a['stage'], 'args': a['args'], 'retry': a['retry']} for a in s.asked])
    out = subprocess.run(['node', '-e', """
const ask = require('./api/ask.js'); const g = require('./server/gateway.js');
const cfg = g.config({ SEQ_MODEL: 'm/x', SEQ_FREE: 'on' });
const calls = JSON.parse(require('fs').readFileSync(0, 'utf8'));
console.log(JSON.stringify(calls.map(c => { const o = ask.build(c, cfg); return o.prompt ? o.prompt.slice(0, 24) : o.code; })));
"""], input=recorded, capture_output=True, text=True, cwd=ROOT)
    built = json.loads(out.stdout or '[]')
    starts = ['You are the first stage', 'You are the extraction s', 'You are the second stage', 'You are the repair stage', 'You are the final stage', 'You are the writing stag', 'You are the read-back st']
    check('B / the real route accepts every call the page made', len(built) == 7 and all(b.startswith(x) for b, x in zip(built, starts)), built or out.stderr[-300:])

    # C. the monthly allowance runs out in the middle of a check; the visitor continues with a key
    cfgC = good(sci); cfgC['formal'] = [{'status': 402, 'json': {'code': 'budget_exhausted'}}]
    s = Session(pw, 'C allowance spent, then own key', FREE, ask=cfgC, anthropic={k: {'json': v} for k, v in answers(sci).items()})
    s.start(sci['text'])
    st = s.settle()
    s.expect(st, stages=['map:done', 'formal:fail', 'check:todo', 'repair:todo', 'numbers:done', 'appraise:todo', 'brief:todo'], runDisabled=True, keyOpen=True)
    check('C / the error says the allowance is used up and the work is kept', 'used up' in (st['error'] or '') and 'Anthropic API key' in st['error'], st['error'])
    check('C / the status line changes', 'used up' in (st['viaText'] or ''), st['viaText'])
    s.use_key('short')
    st = s.snap()
    s.expect(st, hasKey=False)
    check('C / a malformed key is refused with a sentence', 'does not look like an API key' in (st['keyMsg'] or ''), st['keyMsg'])
    s.use_key(KEY)
    st = s.snap()
    s.expect(st, hasKey=True, runDisabled=False, keyField='', stored=None, forgetShown=True, depthShown=True)
    check('C / with a key, the page says Claude reads the text', 'your own Anthropic API key' in st['viaText'] and 'Claude Sonnet 5.6' in st['viaText'], st['viaText'])
    check('C / privacy note says the site never receives the text', 'this site never receives it' in st['privacy'], st['privacy'])
    asked_before = len(s.asked)
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, reader='Claude Sonnet 5.6', via='key')
    check('C / the resumed steps went to Anthropic only', len(s.asked) == asked_before and [c['stage'] for c in s.key_calls] == ['formal', 'repair', 'appraise', 'brief', 'readback'], [c['stage'] for c in s.key_calls])
    c0 = s.key_calls[0]
    check('C / the call is a direct browser call with the key', c0['key'] == KEY and c0['browser'] == 'true' and c0['version'] == '2023-06-01' and c0['model'] == 'claude-sonnet-5-6'
          and c0['url'] == 'https://api.anthropic.com/v1/messages' and c0['max_tokens'] == 21000, c0)
    s.page.click('#depth-wrap [data-depth="quick"]')
    check('C / the quicker setting names the smaller model', 'Claude Haiku 5.5' in s.snap()['viaText'])
    s.page.click('#key-forget')
    s.page.wait_for_timeout(300)
    st = s.snap()
    s.expect(st, hasKey=False, runDisabled=True, forgetShown=False, stored=None)
    s.close()

    # D. free checks are switched off: the examples still work, a key unlocks checking, and Claude is offered
    s = Session(pw, 'D free checks off', OFF, anthropic={'map': {'status': 401, 'json': {'type': 'error', 'error': {'type': 'authentication_error', 'message': 'invalid x-api-key'}}}})
    st = s.snap()
    s.expect(st, runDisabled=True, hasKey=False, claudeHref='https://claude.ai/artifact/abc')
    check('D / the page explains and offers the Claude version', 'not available' in st['viaText'] and 'open Sequitur inside Claude' in (st['viaClaude'] or ''), st['viaText'])
    check('D / the worked example is shown', st['source'] == 'example' and st['verdict'] is not None)
    s.use_key(KEY, keep=True)
    st = s.snap()
    s.expect(st, hasKey=True, runDisabled=False, stored=KEY)
    s.start(evd['text'])
    st = s.settle()
    check('D / a rejected key is reported plainly', 'did not accept that API key' in (st['error'] or ''), st['error'])
    s.expect(st, keyOpen=True)
    s.page.reload()
    s.page.wait_for_timeout(800)
    st = s.snap()
    s.expect(st, hasKey=True, runDisabled=False)
    s.page.evaluate("() => { document.getElementById('keybox').open = true; }")
    s.page.click('#key-forget')
    s.page.wait_for_timeout(200)
    s.expect(s.snap(), stored=None, hasKey=False)
    s.close()

    # E. the status route is down: the page still loads, and says that free checks are unavailable
    s = Session(pw, 'E status route down', None)
    st = s.snap()
    s.expect(st, runDisabled=True, hostedShown=True, source='example')
    check('E / the page explains', 'not available' in (st['viaText'] or ''), st['viaText'])
    s.close()

    # F. limits: too many checks, and a model that answers in prose first
    cfgF = good(phil)
    cfgF['map'] = [{'text': 'Here is the analysis you asked for.'}, {'text': '```json\n' + json.dumps(phil['map']) + '\n```'}]
    cfgF['appraise'] = [{'status': 429, 'json': {'code': 'rate_limited'}}, {'json': phil['appraisal']}]
    s = Session(pw, 'F retry and rate limit', FREE, ask=cfgF)
    s.start(phil['text'])
    st = s.settle()
    check('F / an unreadable answer is asked for again', [(a['stage'], a['retry']) for a in s.asked][:2] == [('map', False), ('map', True)], [(a['stage'], a['retry']) for a in s.asked])
    check('F / a rate limit is explained and the work is kept', 'limit for free checks' in (st['error'] or '') and 'Resume' in st['error'], st['error'])
    s.expect(st, runDisabled=False, keyOpen=True, stages=['map:done', 'formal:done', 'check:done', 'repair:done', 'numbers:skip', 'appraise:fail', 'brief:done'])
    s.page.click('#progress [data-act=resume]')
    st = s.settle()
    s.expect(st, error=None, stages=['map:done', 'formal:done', 'check:done', 'repair:done', 'numbers:skip', 'appraise:done', 'brief:done'])
    s.close()

    # G. a free check reads a limited length, and says so
    s = Session(pw, 'G length limit', dict(FREE, maxChars=1000), ask=good(evd))
    long_text = evd['text'] + '\n\n' + ('This sentence pads the text beyond the limit for a free check. ' * 20)
    s.page.fill('#src', long_text)
    st = s.snap()
    check('G / the counter warns before the check', 'Only the first 1,000 will be analysed' in (st['count'] or ''), st['count'])
    s.page.click('#run')
    st = s.settle()
    s.expect(st, textLen=1000, truncated=True, error=None)
    check('G / the text sent was cut to the limit', len(s.asked[0]['args'][0]) == 1000)
    check('G / the banner says so', 'Only the first 1,000 characters were analysed' in (st['banner'] or ''), st['banner'])
    s.close()

    # H. a link to a web page, read by the site
    page_text = evd['text']
    s = Session(pw, 'H link to a page', FREE, ask=good(evd), read=[{'json': {'kind': 'text', 'title': 'Remote work is failing', 'text': page_text}}])
    s.start('https://example.org/post')
    st = s.settle()
    s.expect(st, error=None, stages=ALL_DONE, src=page_text)
    check('H / the site was asked for that address', s.read_calls == [{'url': 'https://example.org/post'}], s.read_calls)
    check('H / the note says where the text came from', 'from example.org' in (st['inputMsg'] or ''), st['inputMsg'])
    s.close()

    # I. a link to a PDF: the file comes back and is read in the browser with the site's own copy of the PDF library
    pdf_text = 'Reading a PDF from a link\n' + '\n'.join('Line %d of the paper states a premise and then draws a conclusion.' % i for i in range(1, 16))
    s = Session(pw, 'I link to a PDF', FREE, ask=good(evd), read=[{'json': {'kind': 'pdf', 'data': base64.b64encode(pdf_bytes(pdf_text)).decode()}}])
    s.start('https://example.org/paper.pdf')
    st = s.settle()
    check('I / the text of the PDF is in the box', 'Line 15 of the paper states a premise' in st['src'] and len(st['src']) > 800, st['src'][:120])
    s.expect(st, error=None, stages=ALL_DONE)
    libs = s.page.evaluate("() => performance.getEntriesByType('resource').map(e => e.name).filter(n => /pdf(\\.worker)?\\.min\\.js/.test(n))")
    check('I / the PDF library came from this site', libs and all(u.startswith(BASE + '/vendor/pdfjs/') for u in libs), libs)
    s.close()

    # J. links that cannot be read
    for code, phrase in [('blocked', 'refused to be read'), ('not_found', 'was not found'), ('too_large', 'too large'), ('unsupported', 'does not lead to a web page'),
                         ('timeout', 'took too long'), ('rate_limited', 'Too many links'), ('bad_url', 'does not look like a link')]:
        s = Session(pw, 'J link fails: ' + code, FREE, read=[{'status': 400, 'json': {'code': code}}])
        s.start('https://example.org/x')
        st = s.settle()
        check('J ' + code + ' / the reason is given and no check started', phrase in (st['inputMsg'] or '') and st['source'] == 'example' and not s.asked, st['inputMsg'])
        s.close()
    s = Session(pw, 'J link fails: thin page', FREE, read=[{'json': {'kind': 'text', 'title': '', 'text': 'Please enable JavaScript.'}}])
    s.start('https://example.org/x')
    st = s.settle()
    check('J thin / the reason is given', 'Almost no text came back' in (st['inputMsg'] or ''), st['inputMsg'])
    s.close()

server.shutdown()
print('\n' + ('ALL PASSED' if not fails else 'FAILED: ' + ', '.join(fails)))
raise SystemExit(1 if fails else 0)
