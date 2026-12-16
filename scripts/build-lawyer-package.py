#!/usr/bin/env python3
"""Run #245 — build docs/legal/lawyer-package/ from the PRODUCT source of truth.

Every exported file is generated from apps/player-pwa/src/messages/{en,ar}.json
(the `legal` namespace), so the package can never drift from what users actually
see.

Rendering rules (PR-Agent r1 on PR #325 — all three findings fixed here):
1. **File order is the app's presentation order.** The message file lists keys in
   the order the privacy/terms pages render them; that order is authoritative, so
   the export walks the file, not a re-derived sort. A heading (`…H`) opens a
   section; every other key under the prefix is rendered as its own paragraph in
   file order (this covers `privacyRight1`-`8` and `privacyRightsIntro`, which a
   `…Body<n>`-only pattern silently dropped).
2. **Coverage is asserted.** Every key under the prefix must be rendered by at
   least one export, and the EN/AR key sets must match exactly — a missing key
   hard-fails (exit 1) instead of being silently skipped.
3. **EN/AR parity is asserted** on the full prefix key set.
4. **ICU placeholders are interpolated** (rule 4, run #249-era refresh): the app
   pages render legal paragraphs with `t(key, { email: SUPPORT_EMAIL })`, so the
   export interpolates `{email}` the same way (see ICU_VALUES) — a placeholder
   with no known value fails the build instead of leaking into the package.

Outputs (docs/legal/lawyer-package/):
  privacy-notice.{en,ar}.md            full privacy notice
  terms.{en,ar}.md                     full terms of use
  pdpl-rights-and-refunds.{en,ar}.md   PDPL rights + refund/no-show extract

Usage: python3 scripts/build-lawyer-package.py
"""
import json, os, re
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MSG = os.path.join(ROOT, 'apps/player-pwa/src/messages')
OUT = os.path.join(ROOT, 'docs/legal/lawyer-package')
os.makedirs(OUT, exist_ok=True)

# ICU placeholders the app interpolates at render time (run #247, PR #327 moved
# the support address behind the {email} placeholder — the pages call
# `t(key, { email: SUPPORT_EMAIL })`). The value is READ from the app constant
# (apps/player-pwa/src/lib/support-contact.ts) rather than duplicated here, so
# swapping the address stays a single-edit change (review finding, t_1d638d90).
# The export must show the lawyer the SAME rendered text the user sees.
def _support_email():
    src_path = os.path.join(ROOT, 'apps/player-pwa/src/lib/support-contact.ts')
    with open(src_path, encoding='utf-8') as f:
        m = re.search(r"export const SUPPORT_EMAIL = '([^']+)'", f.read())
    if not m:
        raise SystemExit('Could not read SUPPORT_EMAIL from support-contact.ts '
                         '— keep this export in sync with the app constant.')
    return m.group(1)


ICU_VALUES = {'email': _support_email()}


def interpolate(value):
    """Render ICU {name} placeholders exactly like the app pages do.

    A placeholder with no known value FAILS LOUD — a literal `{token}` in the
    export means the lawyer would read a template, not the published text.
    """
    unknown = set(re.findall(r'\{(\w+)\}', value)) - set(ICU_VALUES)
    if unknown:
        raise SystemExit(f'ICU placeholder(s) {sorted(unknown)} have no export '
                         f'value — add them to ICU_VALUES in this script.')
    out = value
    for name, literal in ICU_VALUES.items():
        out = out.replace('{' + name + '}', literal)
    return out

# Non-content keys that are chrome, not notice body (page title, back label...).
CHROME = {'privacyTitle', 'termsTitle', 'draftBanner', 'backAria', 'lastUpdated', 'lastUpdatedValue'}


def load(locale):
    with open(os.path.join(MSG, f'{locale}.json'), encoding='utf-8') as f:
        return json.load(f)['legal']


def prefix_keys(legal, prefix):
    """Every key under the prefix, IN FILE ORDER."""
    return [k for k in legal if k.startswith(prefix)]


def render_full(legal, prefix, title, note):
    lines = [f'# {title}', '', note, '']
    lines.append(f'*Exported verbatim from `apps/player-pwa/src/messages/<locale>.json` '
                 f'(the `legal` namespace) on {date.today().isoformat()}.*')
    lines.append('*This file is a COPY of the product text — to change it, edit the app '
                 'message files and re-run `scripts/build-lawyer-package.py`.*')
    lines.append('')
    rendered = []
    for key in prefix_keys(legal, prefix):
        if key in CHROME:
            continue
        value = interpolate(str(legal[key]))
        if key.endswith('H'):
            lines += [f'## {value}', '']
        else:
            lines += [value, '']
        rendered.append(key)
    return '\n'.join(lines), rendered


PDPL_KEYS = [
    'privacyRightsH', 'privacyRightsIntro',
    *[f'privacyRight{i}' for i in range(1, 9)],
    'privacyComplaintsH', 'privacyComplaintsBody1',
    'privacyContactH', 'privacyContactBody1',
    'privacyChildrenH', 'privacyChildrenBody1',
    'privacyLawfulBasisH', 'privacyLawfulBasisBody1', 'privacyLawfulBasisBody2',
    'privacyLawfulBasisBody3', 'privacyLawfulBasisBody4',
    'privacyBreachH', 'privacyBreachBody1',
]
MONEY_KEYS = [
    'termsRefundH', 'termsRefundBody1', 'termsRefundBody2', 'termsRefundBody3',
    'termsRefundBody4', 'termsRefundBody5',
    'termsConductH', 'termsConductBody1', 'termsConductBody2', 'termsConductBody3',
    'termsConductBody4', 'termsConductBody5',
    'termsPaymentsH', 'termsPaymentsBody1', 'termsPaymentsBody2', 'termsPaymentsBody3',
    'termsPaymentsBody4',
]


def render_extract(legal, locale, groups):
    """groups = [(title, [keys...]), ...] — explicit key lists, each rendered in the
    order given. No positional slicing (PR-Agent r2 on #325: slicing duplicated the
    eight rights paragraphs and silently dropped whole sections)."""
    header = [
        f'# KoraLink — PDPL rights, refund and no-show extracts ({locale.upper()})',
        '',
        '*Extracted verbatim from `apps/player-pwa/src/messages/'
        f'{locale}.json` (the `legal` namespace) on {date.today().isoformat()}.*',
        '*This is a COPY of the product text — edit the app message files and re-run '
        '`scripts/build-lawyer-package.py` to refresh.*',
        '',
    ]
    lines = list(header)
    rendered = []
    for title, group in groups:
        lines += [f'## {title}', '']
        for key in group:
            if key not in legal:
                continue
            value = interpolate(str(legal[key]))
            if key.endswith('H'):
                lines += [f'### {value}', '']
            else:
                lines += [value, '']
            rendered.append(key)
    return '\n'.join(lines), rendered


en, ar = load('en'), load('ar')
written = []
rendered_by_file = {}

for locale, legal in (('en', en), ('ar', ar)):
    rendered = []
    for fname, prefix, title, note in (
        (f'privacy-notice.{locale}.md', 'privacy',
         'KoraLink — Privacy Notice (product copy)',
         'The privacy notice as users see it in the app (EN+AR).'),
        (f'terms.{locale}.md', 'terms',
         'KoraLink — Terms of Use (product copy)',
         'The terms of use as they see them in the app (EN+AR).'),
    ):
        content, keys = render_full(legal, prefix, title, note)
        path = os.path.join(OUT, fname)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content)
        written.append(fname)
        rendered += keys

    # The extract renders EXPLICIT key lists (no positional slicing — PR-Agent r2
    # on #325 found the slicing duplicated the rights paragraphs and dropped whole
    # sections while the assertions stayed green).
    content, keys = render_extract(
        legal, locale,
        [('Part A — PDPL data rights, complaints, contact, children, lawful basis, breach',
          PDPL_KEYS),
         ('Part B — Refunds, cancellation, conduct (no-show), payments',
          MONEY_KEYS)])
    fname = f'pdpl-rights-and-refunds.{locale}.md'
    with open(os.path.join(OUT, fname), 'w', encoding='utf-8') as f:
        f.write(content)
    written.append(fname)
    rendered += keys
    rendered_by_file[locale] = set(rendered)

# ── assertions (all hard-fail) ─────────────────────────────────────────────
failures = []

# 1. EN/AR parity over the full prefix key sets.
for prefix in ('privacy', 'terms'):
    a = set(prefix_keys(en, prefix)) - CHROME
    b = set(prefix_keys(ar, prefix)) - CHROME
    if a == b:
        print(f'{prefix}: EN/AR key parity OK ({len(a)} keys)')
    else:
        failures.append(f'{prefix}: EN/AR parity mismatch — EN-only={sorted(a - b)} AR-only={sorted(b - a)}')

# 2. Coverage: every content key under a prefix must be rendered by SOME export.
for prefix in ('privacy', 'terms'):
    expected = set(prefix_keys(en, prefix)) - CHROME
    rendered = {k for k in rendered_by_file['en'] if k.startswith(prefix)}
    orphans = expected - rendered
    if orphans:
        failures.append(f'{prefix}: keys never rendered by any export: {sorted(orphans)}')
    else:
        print(f'{prefix}: coverage OK — all {len(expected)} content keys rendered')

# 3. The extract keys must exist in BOTH locales (a missing AR key would silently
#    drop a paragraph from the Arabic extract).
for name, group in (('PDPL', PDPL_KEYS), ('MONEY', MONEY_KEYS)):
    missing_ar = [k for k in group if k not in ar]
    missing_en = [k for k in group if k not in en]
    if missing_ar or missing_en:
        failures.append(f'{name} extract: missing AR={missing_ar} missing EN={missing_en}')
    else:
        print(f'{name} extract: {len(group)} keys present in both locales')

# 4. NO DUPLICATE RENDERING inside an export (PR-Agent r2 on #325: the extract's
#    positional slicing rendered the eight rights paragraphs TWICE). A key may
#    legitimately appear in both the full notice and the extract (different
#    files), but never twice inside ONE file.
for fname in written:
    path = os.path.join(OUT, fname)
    with open(path, encoding='utf-8') as f:
        body = f.read()
    dupes = []
    for key in list(en) + list(ar):
        if key in CHROME:
            continue
        # Interpolate before counting (review finding, t_1d638d90): the rendered
        # body contains the interpolated text, so comparing raw `{email}` text
        # silently skipped every placeholder-carrying paragraph.
        value = interpolate(str((en.get(key) or ar.get(key) or '')))
        if len(value) < 40:
            continue
        if body.count(value) > 1:
            dupes.append((key, body.count(value)))
    if dupes:
        failures.append(f'{fname}: paragraph rendered MORE THAN ONCE: {dupes}')
    else:
        print(f'{fname}: no duplicate paragraph rendering')

if failures:
    print('\nFAILURES:')
    for f in failures:
        print('  ', f)
    raise SystemExit(1)

print('written:')
for fname in written:
    p = os.path.join(OUT, fname)
    print(f'  {fname}: {os.path.getsize(p)} bytes')
