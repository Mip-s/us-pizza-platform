#!/usr/bin/env python3
"""Build static/a/2g9br4/flows.json, the list the Automate install page (/a/2g9br4/) reads.

  python scripts/gen_install_index.py --links flow_links.csv

Scans static/f/2g9br4/<Outlet>/<Device>/*.flo. Outlet codes and names come from the
flow_links.csv that gen_flows.py writes (an outlet missing there is listed by folder name).
watch-basic.flo is left out: it is byte-identical to watch.flo.
Run it again after gen_flows.py adds or renames outlets.
"""
import argparse, csv, json, os

ROOT = os.path.join(os.path.dirname(__file__), '..', 'static')
SRC = os.path.join(ROOT, 'f', '2g9br4')
OUT = os.path.join(ROOT, 'a', '2g9br4', 'flows.json')
ORDER = ['heartbeat.flo', 'watch.flo', 'ods.flo', 'kds1.flo', 'kds2.flo', 'kds3.flo', 'lbl-food.flo', 'lbl-wtr.flo', 'tv-left.flo', 'tv-middle.flo', 'tv-right.flo', 'tv-43.flo']
# KD's KDS screens are pinged from the POS (POS/kdsN.flo), not set up with their own flows (mip, 4/12/2026)
SKIP = {('KotaDamansara', 'KDS1'), ('KotaDamansara', 'KDS2')}

ap = argparse.ArgumentParser()
ap.add_argument('--links', required=True)
a = ap.parse_args()

names = {}
for r in csv.DictReader(open(a.links, newline='', encoding='utf-8-sig')):
    folder = r['link'].split('/2g9br4/')[1].split('/')[0]
    names[folder] = (r['outlet_code'].strip(), r['outlet_name'].strip())

outlets = []
for folder in sorted(os.listdir(SRC)):
    p = os.path.join(SRC, folder)
    if not os.path.isdir(p):
        continue
    devices = {}
    for dev in sorted(os.listdir(p)):
        files = os.listdir(os.path.join(p, dev))
        if (folder, dev) in SKIP:
            continue
        flows = [f for f in ORDER if f in files]
        if flows:
            devices[dev] = {'flows': flows, 'windows': 'install.cmd' in files}
    if devices:
        code, name = names.get(folder, ('', folder))
        outlets.append({'folder': folder, 'code': code, 'name': name, 'devices': devices})
outlets.sort(key=lambda o: (o['code'] == '', o['code']))
os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, 'w', encoding='utf-8') as fh:
    json.dump(outlets, fh, separators=(',', ':'))
print('outlets:', len(outlets), '->', os.path.relpath(OUT))
