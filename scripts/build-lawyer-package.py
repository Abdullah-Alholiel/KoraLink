#!/usr/bin/env python3
"""Run #245 — build docs/legal/lawyer-package/ from the PRODUCT source of truth.

Every exported file is generated from apps/player-pwa/src/messages/{en,ar}.json
(the `legal` namespace), so the package can never drift from what users actually
see. Section discovery is AUTOMATIC (any `<prefix>SomethingH` is a heading,
`<prefix>SomethingBody<n>` a paragraph), so a new app section flows into the
package on the next run.

Outputs (into docs/legal/lawyer-package/):
  privacy-notice.{en,ar}.md   full privacy notice
  terms.{en,ar}.md            full terms of use
  pdpl-rights-and-refunds.{en,ar}.md   PDPL rights + refund/no-show extract

Usage: python3 scripts/build-lawyer-package.py
"""
import json, os, re
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MSG = os.path.join(ROOT, 'apps/player-pwa/src/messages')
OUT = os.path.join(ROOT, 'docs/legal/lawyer-package')
os.makedirs(OUT, exist_ok=True)


def load(locale):
    with open(os.path.join(MSG, f'{locale}.json'), encoding='utf-8') as f:
        return json.load(f)['legal']


def sections_for(legal, prefix):
    """[(heading, [body keys])] discovered from the namespace itself.

    A heading is `<prefix>SomethingH`; bodies are `<prefix>SomethingBody<n>`.
    Order follows the numbered heading text ("3. Data we collect" -> 3).
    """
    groups = {}
    for key in legal:
        if not key.startswith(prefix):
            continue
        rest = key[len(prefix):]
        m = re.match(r'^(.+?)Body(\d+)$', rest)
        if m:
            groups.setdefault(m.group(1), {'body': []})['body'].append((int(m.group(2)), key))
        elif rest.endswith('H'):
            groups.setdefault(rest[:-1], {'body': []})['heading'] = key

    out = []
    for name, g in groups.items():
        heading_key = g.get('heading') or f'{prefix}{name}H'
        out.append((heading_key, [k for _, k in sorted(g['body'])]))
    return sorted(out, key=lambda item: (
        int(m.group(1)) if (m := re.match(r'\s*(\d+)', str(legal.get(item[0], '')))) else 999,
        str(legal.get(item[0], '')),
    ))


def render_full(legal, prefix, title, note):
    lines = [f'# {title}', '', note, '']
    lines.append(f'*Exported verbatim from `apps/player-pwa/src/messages/<locale>.json` '
                 f'(the `legal` namespace) on {date.today().isoformat()}.*')
    lines.append('*This file is a COPY of the product text — to change it, edit the app '
                 'message files and re-run `scripts/build-lawyer-package.py`.*')
    lines.append('')
    intro_key = f'{prefix}Intro'
    if intro_key in legal:
        lines += [str(legal[intro_key]), '']
    for heading_key, body_keys in sections_for(legal, prefix):
        if heading_key not in legal:
            continue
        lines += [f'## {legal[heading_key]}', '']
        for bk in body_keys:
            lines += [str(legal[bk]), '']
    return '\n'.join(lines)


PDPL_SECTIONS = [
    ('privacyRightsH', ['privacyRightsIntro'] + [f'privacyRight{i}' for i in range(1, 9)]),
    ('privacyComplaintsH', ['privacyComplaintsBody1']),
    ('privacyContactH', ['privacyContactBody1']),
    ('privacyChildrenH', ['privacyChildrenBody1']),
    ('privacyLawfulBasisH', [f'privacyLawfulBasisBody{i}' for i in range(1, 5)]),
    ('privacyBreachH', ['privacyBreachBody1']),
]
MONEY_SECTIONS = [
    ('termsRefundH', [f'termsRefundBody{i}' for i in range(1, 6)]),
    ('termsConductH', [f'termsConductBody{i}' for i in range(1, 6)]),
    ('termsPaymentsH', [f'termsPaymentsBody{i}' for i in range(1, 5)]),
]


def render_extract(legal, locale):
    header = [
        f'# KoraLink — PDPL rights, refund and no-show extracts ({locale.upper()})',
        '',
        '*Extracted verbatim from `apps/player-pwa/src/messages/'
        f'{locale}.json` (the `legal` namespace) on {date.today().isoformat()}.*',
        '*This is a COPY of the product text — edit the app message files and re-run '
        '`scripts/build-lawyer-package.py` to refresh.*',
        '',
    ]

    def block(sections, title):
        out = [f'## {title}', '']
        for head, bodies in sections:
            if head not in legal:
                continue
            out += [f'### {legal[head]}', '']
            for bk in bodies:
                if bk in legal:
                    out += [str(legal[bk]), '']
        return out

    body = (block(PDPL_SECTIONS,
                  'Part A — PDPL data rights, complaints, contact, children, lawful basis, breach')
            + block(MONEY_SECTIONS,
                    'Part B — Refunds, cancellation, conduct (no-show), payments'))
    return '\n'.join(header + body)


en, ar = load('en'), load('ar')
written = []

for locale, legal in (('en', en), ('ar', ar)):
    for fname, prefix, title, note in (
        (f'privacy-notice.{locale}.md', 'privacy',
         'KoraLink — Privacy Notice (product copy)',
         'The privacy notice as users see it in the app (EN+AR).'),
        (f'terms.{locale}.md', 'terms',
         'KoraLink — Terms of Use (product copy)',
         'The terms of use as users see them in the app (EN+AR).'),
    ):
        path = os.path.join(OUT, fname)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(render_full(legal, prefix, title, note))
        written.append(fname)

    path = os.path.join(OUT, f'pdpl-rights-and-refunds.{locale}.md')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(render_extract(legal, locale))
    written.append(os.path.basename(path))


def keyset(legal, sections):
    s = set()
    for head, bodies in sections:
        s.add(head)
        s.update(bodies)
    return s


def full_keyset(legal, prefix):
    s = set()
    for heading_key, body_keys in sections_for(legal, prefix):
        s.add(heading_key)
        s.update(body_keys)
    return s


checks = [
    ('privacy (full)', full_keyset(en, 'privacy'), full_keyset(ar, 'privacy')),
    ('terms (full)', full_keyset(en, 'terms'), full_keyset(ar, 'terms')),
    ('PDPL extract', keyset(en, PDPL_SECTIONS), keyset(ar, PDPL_SECTIONS)),
    ('MONEY extract', keyset(en, MONEY_SECTIONS), keyset(ar, MONEY_SECTIONS)),
]
failed = False
for name, a, b in checks:
    if a == b:
        print(f'{name}: EN/AR key parity OK ({len(a)} keys)')
    else:
        failed = True
        print(f'{name}: PARITY MISMATCH')
        print('  EN-only:', sorted(a - b))
        print('  AR-only:', sorted(b - a))

print('written:')
for fname in written:
    p = os.path.join(OUT, fname)
    print(f'  {fname}: {os.path.getsize(p)} bytes')
raise SystemExit(1 if failed else 0)
