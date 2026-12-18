#!/usr/bin/env python3
"""A quick screen of many models on the hardest single step: writing an argument in formal logic.

Each model gets the three worked examples with their reference maps, and the prover then reads what
it wrote. This finds out which models an account can use at all, and which of those write formulas
the prover accepts. The full comparison is scripts/model_test.py.

  python3 scripts/model_screen.py --site https://<preview> --share <share link> --models-from-branch model-test --out bake/screen.json
"""
import argparse
import concurrent.futures
import json
import os
import subprocess
import time

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GOLD = {'philosophy': ['invalid', 'valid'], 'science': ['invalid', 'invalid'], 'everyday': ['invalid', 'valid']}


def parse_json(text):
    import re
    tries = [text.strip()]
    m = re.search(r'```(?:json)?\s*([\s\S]*?)```', text)
    if m:
        tries.append(m.group(1).strip())
    a, b = text.find('{'), text.rfind('}')
    if a >= 0 and b > a:
        tries.append(text[a:b + 1])
    for t in tries:
        try:
            v = json.loads(t)
            if isinstance(v, dict):
                return v
        except Exception:
            pass
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--site', required=True); ap.add_argument('--share', default=''); ap.add_argument('--models', default='')
    ap.add_argument('--models-from-branch', default=''); ap.add_argument('--out', default=os.path.join(ROOT, 'bake', 'screen.json'))
    ap.add_argument('--parallel', type=int, default=8); ap.add_argument('--examples', default='philosophy,science,everyday')
    a = ap.parse_args()
    if a.models:
        models = a.models.split(',')
    else:
        models = json.loads(subprocess.check_output(['git', 'show', a.models_from_branch + ':sequitur.config.json'], cwd=ROOT))['allowModels']
    examples = {e['key']: e for e in json.loads(subprocess.check_output(['node', '-e', "console.log(JSON.stringify(require('./src/examples.js')))"], cwd=ROOT))}
    web = requests.Session()
    if a.share:
        web.get(a.share, timeout=60)
    cookies = web.cookies.get_dict()
    done = json.load(open(a.out)) if os.path.exists(a.out) else {}

    def one(job):
        model, key = job
        ex = examples[key]
        t0 = time.time()
        try:
            r = requests.post(a.site.rstrip('/') + '/api/ask', json={'stage': 'formal', 'args': [ex['text'], ex['map']], 'retry': False, 'model': model},
                              headers={'x-sequitur': '1'}, cookies=cookies, timeout=320)
            j = r.json()
        except Exception as e:
            return job, {'status': 0, 'code': 'network', 'detail': str(e)[:120]}
        res = {'status': r.status_code, 'code': j.get('code'), 'detail': (j.get('detail') or '')[:140], 'seconds': round(time.time() - t0, 1), 'usage': j.get('usage'), 'truncated': j.get('truncated')}
        if r.status_code == 200:
            v = parse_json(j.get('text') or '')
            res['json'] = v is not None
            res['text'] = j.get('text')
            if v is not None:
                try:
                    res['args'] = json.loads(subprocess.check_output(['node', 'scripts/eval_formal.js'], input=json.dumps({'formal': v}).encode(), cwd=ROOT, timeout=120))
                except Exception as e:
                    res['args'] = []
                    res['evalError'] = str(e)[:120]
        return job, res

    jobs = [(m, k) for k in a.examples.split(',') for m in models if not (m in done and k in done[m])]
    # a model that the account cannot use is tried once, not three times
    first = a.examples.split(',')[0]
    print(len(jobs), 'calls at most', flush=True)
    for key in a.examples.split(','):
        batch = [(m, k) for (m, k) in jobs if k == key and not (key != first and m in done and first in done[m] and done[m][first]['status'] != 200)]
        with concurrent.futures.ThreadPoolExecutor(a.parallel) as ex:
            for (m, k), res in ex.map(one, batch):
                done.setdefault(m, {})[k] = res
        json.dump(done, open(a.out, 'w'), indent=0)
        print(key, 'done:', sum(1 for m in done if key in done[m] and done[m][key]['status'] == 200), 'answered', flush=True)

    rows = []
    for m, per in done.items():
        ok = [k for k in per if per[k]['status'] == 200]
        if not ok:
            continue
        n_args = bad_syntax = match = 0
        secs = out_tokens = 0
        notjson = 0
        for k in ok:
            r = per[k]
            secs += r['seconds']; out_tokens += (r.get('usage') or {}).get('output', 0)
            if not r.get('json'):
                notjson += 1
                continue
            verdicts = sorted(x['verdict'] for x in r.get('args', []))
            n_args += len(verdicts); bad_syntax += verdicts.count('syntax')
            match += 1 if verdicts == GOLD[k] else 0
        rows.append((match, -bad_syntax, -notjson, -secs, m, len(ok), n_args, out_tokens))
    rows.sort(reverse=True)
    print('\n%-40s %5s %7s %7s %7s %6s %8s' % ('model', 'match', 'syntax', 'notjson', 'args', 'secs', 'out tok'))
    for match, bs, nj, secs, m, n, n_args, out in rows:
        print('%-40s %3d/%d %7d %7d %7d %6.0f %8d' % (m, match, n, -bs, -nj, n_args, -secs, out))
    refused = [m for m, per in done.items() if all(per[k]['status'] != 200 for k in per)]
    print('\nnot usable on this account or failing: %d models' % len(refused))


if __name__ == '__main__':
    main()
