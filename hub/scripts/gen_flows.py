#!/usr/bin/env python3
"""Generate per-outlet Automate flows (.flo) from the Kota Damansara (081) set.

  python gen_flows.py --templates <KotaDamansara dir> --tokens heartbeat_tokens.csv \
      --excel "Outlet Info - FeedMe.xlsx" --codes 001,002,... --out <static/f/2g9br4> --base <url prefix>

Only the outlet token (and the ODS ping IP in SOK/ods.flo) differ between outlets.
Tokens are never printed. 081 output must equal the template byte for byte (self-test).
"""
import argparse, csv, glob, os, re, sys
import openpyxl

PLACEHOLDER = 'ODS-IP-NOT-SET'
ap = argparse.ArgumentParser()
ap.add_argument('--templates', required=True)
ap.add_argument('--tokens', required=True)
ap.add_argument('--excel', required=True)
ap.add_argument('--codes', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--base', required=True)
ap.add_argument('--index', required=True)
ap.add_argument('--template-code', default='081')
a = ap.parse_args()

def folder(name):
    n = re.sub(r'^US Pizza\s+', '', name.strip())
    return re.sub(r'[^A-Za-z0-9]', '', n)

tokens = {}
for r in csv.DictReader(open(a.tokens, newline='', encoding='utf-8-sig')):
    tokens[r['outlet_code'].strip()] = (r['outlet_name'].strip(), r['heartbeat_token'].strip())

wb = openpyxl.load_workbook(a.excel, data_only=True)
ods = {}
for s in ('Malaysia Equipment Listing', 'Singapore Equipment Listing'):
    for row in list(wb[s].iter_rows(values_only=True))[1:]:
        if row[0] and row[3] and str(row[3]).strip().upper() == 'ODS' and row[10]:
            ods.setdefault(str(row[0]).strip(), str(row[10]).strip())

tpl = {}
for p in glob.glob(os.path.join(a.templates, '*', '*.flo')):
    dev = os.path.basename(os.path.dirname(p))
    tpl[(dev, os.path.basename(p))] = open(p, 'rb').read()
assert tpl, 'no templates found'
old_tok = re.search(rb'hb_[A-Za-z0-9_-]+', next(iter(tpl.values()))).group(0)
ping_re = re.compile(rb'\xd4\x01([\x01-\x7f])(ping -c 3 -W 2 )(\d+\.\d+\.\d+\.\d+)')
tcode = a.template_code
assert tokens[tcode][1].encode() == old_tok, 'template token does not match tokens csv for ' + tcode

def tok_bytes(data, tok):
    """Swap the bearer token; its length byte sits just before 'Bearer '."""
    new = tok.encode()
    pat = re.compile(rb'\xd4\x01([\x01-\x7f])Bearer ' + re.escape(old_tok))
    def sub(m):
        n = len(b'Bearer ') + len(new)
        assert n < 128
        return b'\xd4\x01' + bytes([n]) + b'Bearer ' + new
    out, k = pat.subn(sub, data)
    assert k >= 1
    return out

def make(code, tok, ip):
    res = {}
    for key, data in tpl.items():
        d = tok_bytes(data, tok)
        if key[1] == 'ods.flo':
            ip = ip or PLACEHOLDER  # no TV IP yet: flow ships with a placeholder host (ping fails, nothing is reported until ODS-1 station exists)
            def sub(m):
                s = m.group(2) + ip.encode()
                assert len(s) < 128
                return b'\xd4\x01' + bytes([len(s)]) + s
            d, k = ping_re.subn(sub, d)
            assert k >= 1
        res[key] = d
    return res

# self-test on the template outlet
kd_ip = ods.get(tcode)
test = make(tcode, tokens[tcode][1], kd_ip)
assert all(test[k] == tpl[k] for k in tpl), 'self-test failed: 081 output differs from template'
print('self-test OK (081 reproduces the existing KD files byte for byte)')

rows, seen = [], {}
for code in a.codes.split(','):
    code = code.strip()
    if code not in tokens:
        print('NO TOKEN for', code); continue
    name, tok = tokens[code]
    f = folder(name)
    assert f not in seen, f'folder clash {f}: {code} vs {seen[f]}'
    seen[f] = code
    files = make(code, tok, ods.get(code))
    for (dev, fn), data in sorted(files.items()):
        d = os.path.join(a.out, f, dev); os.makedirs(d, exist_ok=True)
        open(os.path.join(d, fn), 'wb').write(data)
        rows.append((code, name, dev, fn, f'{a.base}/{f}/{dev}/{fn}'))
with open(a.index, 'w', newline='', encoding='utf-8') as fh:
    w = csv.writer(fh); w.writerow(['outlet_code', 'outlet_name', 'device', 'flow', 'link']); w.writerows(rows)
print('outlets:', len(seen), 'files:', sum(1 for r in rows if r[4].startswith('http')))
