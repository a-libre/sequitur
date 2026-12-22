#!/usr/bin/env python3
"""EXPERIMENT. Runs the Wikipedia lookup (api/source.js) on a folder of texts through a test deployment.

  python3 scripts/source_test.py --site https://<test deployment> --share <share link> --texts bake/wiki --out bake/wiki/out
"""
import argparse, glob, json, os, time
import requests

def main():
    p = argparse.ArgumentParser()
    p.add_argument('--site', required=True); p.add_argument('--share', default='')
    p.add_argument('--texts', required=True); p.add_argument('--out', required=True); p.add_argument('--only', default='')
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    web = requests.Session()
    if a.share:
        web.get(a.share, timeout=60)   # a protected deployment hands out a session cookie through its share link
    for path in sorted(glob.glob(os.path.join(a.texts, '*.txt'))):
        name = os.path.splitext(os.path.basename(path))[0]
        if a.only and name not in a.only.split(','):
            continue
        out = os.path.join(a.out, name + '.json')
        if os.path.exists(out):
            continue
        t0 = time.time()
        r = web.post(a.site.rstrip('/') + '/api/source', json={'text': open(path).read()}, headers={'x-sequitur': '1'}, timeout=330)
        try:
            body = r.json()
        except ValueError:
            body = {'raw': r.text[:300]}
        body['http'] = r.status_code; body['seconds'] = round(time.time() - t0, 1)
        json.dump(body, open(out, 'w'), indent=1, ensure_ascii=False)
        facts = body.get('facts') or []
        print(name, r.status_code, body['seconds'], 's', len(facts), 'facts', body.get('usage'), body.get('step') or '', flush=True)
        time.sleep(20)   # a free gateway account allows only a few calls a minute

if __name__ == '__main__':
    main()
