#!/usr/bin/env python3
"""Compare language models on Sequitur's real pipeline.

The built page runs in a local browser. Its calls to /api/ask are forwarded to a deployment that
allows the models under test (SEQ_ALLOW_MODELS), so every run exercises the real prompts, the real
prover and the real route. Results are written as one JSON file per model and text.

  python3 scripts/model_test.py all   --site https://<deployment> [--share <share link>] --models a/b,c/d --texts bake/texts --out bake/results
  python3 scripts/model_test.py score --out bake/results
"""
import argparse
import concurrent.futures
import http.server
import json
import os
import re
import subprocess
import sys
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC = os.path.join(ROOT, 'public')
# US dollars per million tokens (input, output), from the AI Gateway catalog on 17 December 2026
PRICES = {
    'anthropic/claude-haiku-5.5': (0.10, 0.50),
    'anthropic/claude-sonnet-5.5': (2.00, 10.00),
    'openai/gpt-5.6-luna': (0.20, 1.20),
    'deepseek/deepseek-v4.1-flash': (0.30, 1.20),
    'zai/glm-5.3-flash': (0.15, 0.50),
}
# prices for other models can be kept beside the results, as { "creator/model": [input, output] }
_extra = os.path.join(ROOT, 'bake', 'cheap_prices.json')
if os.path.exists(_extra):
    for _m, _p in json.load(open(_extra)).items():
        PRICES.setdefault(_m, tuple(_p))
ALL = ['map', 'formal', 'check', 'repair', 'numbers', 'appraise']


def slug(s):
    return re.sub(r'[^a-zA-Z0-9.]+', '-', s).strip('-')


class Quiet(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def log_message(self, *a):
        pass


COLLECT = """() => {
  const S = window.__sequitur.state, R = S.R || {};
  const args = (R.formal ? R.formal.arguments : []).map(a => {
    const c = S.checks[a.id] || {};
    const brief = (r) => r ? { ok: r.ok, verdict: r.verdict, method: r.method, modal: r.modal, system: r.system, systems: r.systems, idle: r.idle, consistent: r.premisesConsistent, errors: (r.errors || []).map(e => e.id + ': ' + e.message) } : null;
    const chip = document.querySelector('.sheet[data-arg="' + a.id + '"] .sheet-verdict .chip');
    return { id: a.id, title: a.title, logic: a.logic, premises: a.premises, conclusion: a.conclusion, bridges: a.bridges, vocabulary: a.vocabulary, meaning_shifts: a.meaning_shifts,
             stated: brief(c.stated), repaired: brief(c.repaired), bridgeInfo: c.bridges || null };
  });
  return {
    error: S.error, running: S.running, reader: R.reader || null,
    stages: S.stages.map(s => ({ k: s.k, state: s.state, note: s.note, ms: s.t1 && s.t0 ? s.t1 - s.t0 : 0 })),
    statuses: [...document.querySelectorAll('.sheet .sheet-verdict .chip')].map(c => c.textContent),
    verdictShown: document.querySelector('.vlabel') ? document.querySelector('.vlabel').textContent : null,
    map: R.map || null, args, numbers: R.numbers || null,
    numChecks: Object.fromEntries(Object.entries(S.numChecks || {}).map(([k, v]) => [k, { status: v.status, detail: v.detail }])),
    appraisal: R.appraisal || null, startedAt: R.startedAt, finishedAt: R.finishedAt
  };
}"""


def run_one(site, share, model, text_path, out_path, label):
    """One model on one text. Runs in its own process."""
    import requests
    from playwright.sync_api import sync_playwright
    text = open(text_path, encoding='utf-8').read().strip()
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % server.server_address[1]
    web = requests.Session()
    if share:
        web.get(share, timeout=60)   # a protected deployment hands out a session cookie through its share link
    calls = []

    def forward(route):
        body = json.loads(route.request.post_data)
        body['model'] = model
        t0 = time.time()
        try:
            r = web.post(site.rstrip('/') + '/api/ask', json=body, headers={'x-sequitur': '1'}, timeout=330)
            status, raw = r.status_code, r.text
        except Exception as e:   # a dropped connection is reported to the page as a failed call
            status, raw = 502, json.dumps({'code': 'upstream_error', 'detail': str(e)[:200]})
        try:
            j = json.loads(raw)
        except Exception:
            j = {'code': 'upstream_error', 'detail': raw[:200]}
            raw = json.dumps(j)
        calls.append({'stage': body['stage'], 'retry': bool(body.get('retry')), 'status': status, 'seconds': round(time.time() - t0, 1),
                      'usage': j.get('usage'), 'code': j.get('code'), 'chars': len(j.get('text') or ''), 'truncated': j.get('truncated'), 'text': j.get('text')})
        route.fulfill(status=status, content_type='application/json', body=raw)

    resumes = 0
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = b.new_context(viewport={'width': 1100, 'height': 900})
        status = json.dumps({'free': True, 'model': {'label': label}, 'maxChars': 40000, 'artifactUrl': ''})
        ctx.route('**/api/status', lambda route: route.fulfill(status=200, content_type='application/json', body=status))
        ctx.route('**/api/ask', forward)
        ctx.route(re.compile(r'^https://fonts\.'), lambda route: route.abort())
        page = ctx.new_page()
        page.goto(base + '/')
        page.wait_for_timeout(800)
        page.evaluate("() => localStorage.clear()")
        page.fill('#src', text)
        page.click('#run')
        t0 = time.time()
        while True:
            page.wait_for_function("() => !window.__sequitur.state.running", timeout=25 * 60 * 1000)
            page.wait_for_timeout(400)
            st = page.evaluate(COLLECT)
            done = all(s['state'] in ('done', 'skip') for s in st['stages'])
            last = calls[-1] if calls else {}
            transient = any(c.get('code') in ('busy', 'upstream_error', 'empty_completion') for c in calls[-3:])
            if done or resumes >= 3 or not transient or not page.query_selector('#progress [data-act=resume]'):
                break
            resumes += 1
            time.sleep(20)
            page.click('#progress [data-act=resume]')
        st['seconds'] = round(time.time() - t0, 1)
        b.close()
    server.shutdown()
    st.update({'model': model, 'text': os.path.basename(text_path), 'textChars': len(text), 'calls': calls, 'resumes': resumes})
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(st, f, indent=1)
    cost = cost_of(model, calls)
    print('%-32s %-18s %s  %5.0fs  $%.4f  %s' % (model, os.path.basename(text_path), ' '.join(s['k'][:3] + ':' + s['state'] for s in st['stages']), st['seconds'], cost, (st['error'] or '')[:60]), flush=True)


def cost_of(model, calls):
    pin, pout = PRICES.get(model, (0, 0))
    return sum(((c.get('usage') or {}).get('input', 0) * pin + (c.get('usage') or {}).get('output', 0) * pout) / 1e6 for c in calls)


def cmd_all(a):
    os.makedirs(a.out, exist_ok=True)
    texts = sorted(os.path.join(a.texts, f) for f in os.listdir(a.texts) if f.endswith('.txt'))
    if a.only:
        texts = [t for t in texts if any(k in os.path.basename(t) for k in a.only.split(','))]
    labels = json.loads(subprocess.check_output(['node', '-e', "const g=require('./server/gateway.js');console.log(JSON.stringify(Object.fromEntries(process.argv[1].split(',').map(m=>[m,g.label(m)]))))", a.models], cwd=ROOT))
    jobs = []
    for m in a.models.split(','):
        for t in texts:
            out = os.path.join(a.out, slug(m) + '__' + os.path.basename(t).replace('.txt', '') + '.json')
            if os.path.exists(out) and not a.redo:
                continue
            jobs.append([sys.executable, os.path.abspath(__file__), 'one', '--site', a.site, '--share', a.share or '', '--model', m, '--text', t, '--out-file', out, '--label', labels[m]])
    print(len(jobs), 'runs to do', flush=True)
    # one text at a time for each model, because a gateway account may limit how fast one model can be called
    by_model = {}
    for j in jobs:
        by_model.setdefault(j[j.index('--model') + 1], []).append(j)

    def chain(js):
        for j in js:
            subprocess.run(j, timeout=45 * 60)
    with concurrent.futures.ThreadPoolExecutor(max_workers=a.parallel) as ex:
        list(ex.map(chain, by_model.values()))


def cmd_score(a):
    rows = []
    for f in sorted(os.listdir(a.out)):
        if not f.endswith('.json'):
            continue
        r = json.load(open(os.path.join(a.out, f)))
        calls = r['calls']
        ok_calls = [c for c in calls if c['status'] == 200]
        stage = {s['k']: s['state'] for s in r['stages']}
        nums = r.get('numChecks') or {}
        usage_in = sum((c.get('usage') or {}).get('input', 0) for c in calls)
        usage_out = sum((c.get('usage') or {}).get('output', 0) for c in calls)
        rows.append({
            'model': r['model'], 'text': r['text'].replace('.txt', ''),
            'complete': all(stage[k] in ('done', 'skip') for k in ALL),
            'failed': [k for k in ALL if stage[k] not in ('done', 'skip')],
            'json_retries': sum(1 for c in calls if c['retry']),
            'fix_calls': sum(1 for c in calls if c['stage'] == 'fix'),
            'repair_calls': sum(1 for c in calls if c['stage'] == 'repair'),
            'errors': [c['code'] for c in calls if c['status'] != 200],
            'args': len(r['args']),
            'statuses': r['statuses'],
            'syntax_left': sum(1 for s in r['statuses'] if 'could not be read' in s),
            'modal': sum(1 for x in r['args'] if x['stated'] and x['stated'].get('modal')),
            'claims': len((r.get('numbers') or {}).get('claims', [])),
            'bad_numbers': sum(1 for v in nums.values() if v['status'] == 'bad'),
            'verdict': (r.get('appraisal') or {}).get('verdict'),
            'shown': r.get('verdictShown'),
            'tokens_in': usage_in, 'tokens_out': usage_out,
            'cost': cost_of(r['model'], calls), 'seconds': r['seconds'],
            'model_seconds': round(sum(c['seconds'] for c in calls), 1),
        })
    json.dump(rows, open(os.path.join(a.out, '_scores.json'), 'w'), indent=1)
    for row in rows:
        print('%-30s %-14s %s args=%d [%s] nums=%d bad=%d retries=%d fix=%d rep=%d  %s  in=%d out=%d $%.4f %ds%s' % (
            row['model'], row['text'], 'OK  ' if row['complete'] else 'FAIL', row['args'], '; '.join(s[:22] for s in row['statuses']), row['claims'], row['bad_numbers'],
            row['json_retries'], row['fix_calls'], row['repair_calls'], row['verdict'], row['tokens_in'], row['tokens_out'], row['cost'], row['seconds'],
            ('  errors=' + ','.join(str(e) for e in row['errors'])) if row['errors'] else ''))
    print()
    by = {}
    for row in rows:
        by.setdefault(row['model'], []).append(row)
    print('%-30s %5s %8s %7s %5s %9s %9s %8s' % ('model', 'runs', 'complete', 'retries', 'fix', 'cost/run', 'sec/run', 'total $'))
    for m, rs in by.items():
        n = len(rs)
        print('%-30s %5d %8d %7d %5d %9.4f %9.0f %8.3f' % (m, n, sum(r['complete'] for r in rs), sum(r['json_retries'] for r in rs), sum(r['fix_calls'] for r in rs),
                                                           sum(r['cost'] for r in rs) / n, sum(r['seconds'] for r in rs) / n, sum(r['cost'] for r in rs)))
    print('total spend $%.3f' % sum(r['cost'] for r in rows))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('all')
    p.add_argument('--site', required=True); p.add_argument('--share', default=''); p.add_argument('--models', required=True)
    p.add_argument('--texts', default=os.path.join(ROOT, 'bake', 'texts')); p.add_argument('--out', default=os.path.join(ROOT, 'bake', 'results'))
    p.add_argument('--parallel', type=int, default=4); p.add_argument('--only', default=''); p.add_argument('--redo', action='store_true')
    p = sub.add_parser('one')
    p.add_argument('--site'); p.add_argument('--share'); p.add_argument('--model'); p.add_argument('--text'); p.add_argument('--out-file'); p.add_argument('--label')
    p = sub.add_parser('score')
    p.add_argument('--out', default=os.path.join(ROOT, 'bake', 'results'))
    a = ap.parse_args()
    if a.cmd == 'all':
        cmd_all(a)
    elif a.cmd == 'one':
        run_one(a.site, a.share, a.model, a.text, a.out_file, a.label)
    else:
        cmd_score(a)
