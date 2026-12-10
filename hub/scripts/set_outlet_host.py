#!/usr/bin/env python3
"""Show or change the addresses that outlet agent files point at (for a move to a new domain / accounts).

Outlet devices carry two kinds of address, baked in when the file was installed:
  heartbeat  where Telegraf (POS telegraf.conf) and Automate flows (*.flo) post heartbeats, e.g.
             https://uptime-us-pizza-dashboard.fazdagroll.workers.dev  (+ /api/heartbeat)
  files      where install.cmd downloads telegraf.conf and lan.ps1 from, e.g.
             https://us-pizza-operations.fazdagroll.workers.dev  (+ /f/2g9br4/<Outlet>/POS/...)

  python scripts/set_outlet_host.py                      # list which addresses each outlet's files use
  python scripts/set_outlet_host.py --heartbeat https://NEW-HOST --files https://NEW-HOST [--outlets SS15,KiaraBay]
  python scripts/set_outlet_host.py ... --check          # only report what would change (exit 1 if something would)

Only the scheme+host part is swapped; paths and tokens stay. Automate .flo files are binary: each URL is one string
object (tag d4 01, LEB128 byte length, bytes), so the string and its length are rewritten in place. That keeps the
object count, so back-references stay valid (see project notes on the .flo format). Running it twice is a no-op.
Changing these files does nothing on a device until that device is reinstalled from the new files. Point outlets
at an address the company controls (a custom domain), so the next move needs no reinstall at all.
"""
import argparse, collections, glob, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = os.path.join(ROOT, 'static', 'f', '2g9br4')
HOST = rb'https://[A-Za-z0-9.-]+'
HEARTBEAT = re.compile(rb'(' + HOST + rb')(/api/heartbeat)')
DOWNLOAD = re.compile(rb'(' + HOST + rb')(/f/2g9br4/)')


def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def read_varint(b, i):
    n = shift = 0
    while True:
        c = b[i]; i += 1
        n |= (c & 0x7F) << shift
        if not c & 0x80:
            return n, i
        shift += 7


def flo_strings(b):
    """(tag_start, data_start, data_end) of every d4 01 string object that holds a heartbeat URL."""
    for m in HEARTBEAT.finditer(b):
        for i in range(m.start() - 3, max(m.start() - 8, -1), -1):  # tag + 1-3 length bytes right before the text
            if b[i:i + 2] != b'\xd4\x01':
                continue
            n, ds = read_varint(b, i + 2)
            if ds == m.start() and ds + n >= m.end():
                yield i, ds, ds + n
                break
        else:
            raise SystemExit(f'heartbeat URL at byte {m.start()} is not a plain string object - not touching it')


def rewrite_flo(b, new_host):
    out, last = bytearray(), 0
    for tag, ds, de in flo_strings(b):
        text = HEARTBEAT.sub(lambda m: new_host + m.group(2), b[ds:de])
        out += b[last:tag] + b'\xd4\x01' + varint(len(text)) + text
        last = de
    return bytes(out + b[last:])


def hosts(b, pattern):
    return {m.group(1).decode() for m in pattern.finditer(b)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--heartbeat', help='new heartbeat base, e.g. https://ops.example.com')
    ap.add_argument('--files', help='new download base for install.cmd, e.g. https://ops.example.com')
    ap.add_argument('--outlets', help='comma-separated outlet folders (default: all)')
    ap.add_argument('--check', action='store_true')
    a = ap.parse_args()
    only = set(a.outlets.split(',')) if a.outlets else None
    for base in (a.heartbeat, a.files):
        if base and not re.fullmatch(HOST.decode(), base):
            raise SystemExit(f'{base}: give only https://host, no path')

    paths = sorted(p for p in glob.glob(os.path.join(FILES, '*', '*', '*'))
                   if p.endswith(('.flo', 'telegraf.conf', 'install.cmd')))
    if only:
        paths = [p for p in paths if os.path.relpath(p, FILES).split(os.sep)[0] in only]

    if not (a.heartbeat or a.files):
        use = collections.defaultdict(set)
        for p in paths:
            b = open(p, 'rb').read()
            outlet = os.path.relpath(p, FILES).split(os.sep)[0]
            for h in hosts(b, HEARTBEAT):
                use[('heartbeat', h)].add(outlet)
            for h in hosts(b, DOWNLOAD):
                use[('files', h)].add(outlet)
        for (kind, h), outlets in sorted(use.items()):
            print(f'{kind:9} {h}  ({len(outlets)} outlets){": " + ", ".join(sorted(outlets)) if len(outlets) < 10 else ""}')
        return

    changed = 0
    for p in paths:
        b = open(p, 'rb').read()
        nb = b
        if a.heartbeat:
            hb = a.heartbeat.encode()
            nb = rewrite_flo(nb, hb) if p.endswith('.flo') else HEARTBEAT.sub(lambda m: hb + m.group(2), nb)
        if a.files and p.endswith('install.cmd'):
            fb = a.files.encode()
            nb = DOWNLOAD.sub(lambda m: fb + m.group(2), nb)
        if nb != b:
            changed += 1
            if not a.check:
                open(p, 'wb').write(nb)
    print(f'{"would change" if a.check else "changed"} {changed} of {len(paths)} files')
    if a.check and changed:
        sys.exit(1)


if __name__ == '__main__':
    main()
