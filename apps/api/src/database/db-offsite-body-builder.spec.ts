import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * D-20261129 offsite-push corruption fix (kanban t_6cf276a4).
 *
 * The first REAL offsite push uploaded a corrupted blob: the JSON body for
 * the GitHub Contents PUT was built with `jq -n --rawfile content "$ENC"`
 * and `@base64` inside jq. --rawfile reads the file as UTF-8 TEXT, so every
 * invalid byte sequence in the binary age ciphertext was silently replaced
 * with U+FFFD BEFORE @base64 ran — GitHub then stored a mangled,
 * undecryptable blob (23,374 bytes with 42 U+FFFD runs; age -d rejects the
 * payload chunk). Run #227 never exercised a real push, so this had zero
 * coverage. This spec closes that gap with the missing test: it runs the
 * body-builder blocks EXTRACTED FROM THE SCRIPT ITSELF on random binary
 * input and proves the decoded content is byte-identical.
 *
 * The script is a standalone .sh not importable in jest — same static-spec
 * pattern as db-backup-floor.spec.ts / migrate-vps-atomicity.spec.ts, plus
 * real dynamic execution of the extracted shell blocks.
 */

const SCRIPT_PATH = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'scripts',
  'db-offsite-push.sh',
);

const src = readFileSync(SCRIPT_PATH, 'utf8');

/**
 * Extract every `jq -n ... > "$BODY_JSON"` builder block from the script
 * (multi-line, backslash-continued). Returns the block lines with their
 * common leading indentation stripped, so the block can run inside a
 * wrapper script.
 */
function extractBodyBuilderBlocks(source: string): string[][] {
  const lines = source.split('\n');
  const blocks: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (current === null) {
      if (trimmed.startsWith('jq -n')) current = [line];
      continue;
    }
    current.push(line);
    // P2-452 (run #268): the per-part builders write "$BODY" (the legacy
    // single-blob builder wrote "$BODY_JSON") — accept both shapes.
    if (trimmed.endsWith('> "$BODY_JSON"') || trimmed.endsWith('> "$BODY"')) {
      blocks.push(current);
      current = null;
    }
  }
  return blocks.map((block) => {
    const indent = Math.min(
      ...block.map((l) => l.length - l.trimStart().length),
    );
    return block.map((l) => l.slice(indent));
  });
}

/** Run one builder block against `input` bytes, return the parsed JSON body. */
function runBuilder(blockLines: string[], input: Buffer, sha?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'offsite-body-'));
  const inputPath = join(dir, 'input.bin');
  // The script produces the ASCII file via `base64 -w0 "$ENC" > "$ENC_B64"`
  // (pinned by the static test) BEFORE any jq block runs — the harness
  // replicates that exact step so jq only ever sees what jq sees in prod.
  const encB64Path = join(dir, 'enc.b64');
  const outPath = join(dir, 'body.json');
  writeFileSync(inputPath, input);
  writeFileSync(encB64Path, execFileSync('base64', ['-w0', inputPath]));
  let block = blockLines.join('\n');
  // Substitute the script's runtime variables with harness paths/values.
  // P2-452 (run #268): per-part builders reference "$B64"/"$BODY"; the
  // legacy single-blob builder used "$ENC_B64"/"$BODY_JSON" — accept both.
  const b64Var = block.includes('"$B64"') ? '"$B64"' : '"$ENC_B64"';
  const bodyVar = block.includes('"$BODY"') ? '"$BODY"' : '"$BODY_JSON"';
  if (!block.includes(b64Var)) {
    throw new Error(`builder block does not reference ${b64Var}`);
  }
  if (sha === undefined && block.includes('$EXISTING_SHA')) {
    throw new Error('fresh-push builder unexpectedly references $EXISTING_SHA');
  }
  block = block
    .split(b64Var)
    .join(`'${encB64Path}'`)
    .split(bodyVar)
    .join(`'${outPath}'`)
    .split('${BASE}')
    .join('koralink-prod-20261129-170403.sql.gz');
  if (sha !== undefined) {
    block = block.split('"$EXISTING_SHA"').join(`'${sha}'`);
  }
  const script = `#!/usr/bin/env bash\nset -e\n${block}\n`;
  writeFileSync(join(dir, 'run.sh'), script);
  execFileSync('bash', [join(dir, 'run.sh')], { cwd: dir });
  return JSON.parse(readFileSync(outPath, 'utf8'));
}

describe('db-offsite-push.sh body builder is binary-safe (t_6cf276a4)', () => {
  it('static: binary ciphertext never reaches jq; base64 happens outside jq (P2-452 per-part builders)', () => {
    // the corrupting pattern must be gone — the raw-binary --rawfile of ANY
    // ciphertext variable (legacy $ENC or per-part $PART) and the jq-side
    // @base64 filter
    expect(src).not.toMatch(/--rawfile content "\$(ENC|PART)"/);
    expect(src).not.toMatch(/\$content \| @base64/);
    // the safe pattern (per-part builders): base64 OUTSIDE jq into a file,
    // and jq reading only that ASCII text — in BOTH builder variants
    expect(src).toMatch(/base64 -w0 "\$LOCAL_ENC" > "\$B64"/);
    expect(src).toMatch(/B64="\$WORK\/part\.b64"/);
    expect(src).toMatch(/--rawfile content "\$B64"/);
    expect(src.match(/base64 -w0/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('static: corrupt-part recovery overwrite exists and the per-part verify gates the digest mark (P2-452)', () => {
    // recovery PUT carries the current (stale) remote sha
    expect(src).toMatch(/--arg sha "\$EXISTING_SHA"/);
    // the LAST per-part verification (fresh push or recovered overwrite)
    // sits before the mark-done section — no part state is written without
    // a passing remote verification
    const lastVerify = src.lastIndexOf('verify_remote_part');
    const markDone = src.indexOf('# --- 5) mark done');
    expect(lastVerify).toBeGreaterThan(-1);
    expect(markDone).toBeGreaterThan(lastVerify);
  });

  it('runs the REAL script builders: random binary input round-trips byte-identical', () => {
    const blocks = extractBodyBuilderBlocks(src);
    // exactly two builders expected: fresh push + recovery overwrite
    expect(blocks).toHaveLength(2);

    // adversarial binary input: random bytes concentrate every invalid-UTF-8
    // class (continuation bytes, lone leads, 4-byte heads) that --rawfile
    // used to destroy
    const input = randomBytes(64 * 1024);

    let sawFresh = 0;
    let sawRecovery = 0;
    for (const block of blocks) {
      const isRecovery = block.join('\n').includes('"$EXISTING_SHA"');
      const body = isRecovery
        ? runBuilder(block, input, 'a'.repeat(40))
        : runBuilder(block, input);

      // GitHub Contents API contract: content is the file, base64-encoded
      expect(typeof body.content).toBe('string');
      const decoded = Buffer.from(body.content, 'base64');
      if (!decoded.equals(input)) {
        let diff = -1;
        for (let i = 0; i < Math.min(decoded.length, input.length); i++) {
          if (decoded[i] !== input[i]) {
            diff = i;
            break;
          }
        }
        throw new Error(
          `${isRecovery ? 'recovery' : 'fresh'} builder round-trip mismatch: ` +
            `input ${input.length}B vs decoded ${decoded.length}B, ` +
            `first diff at byte ${diff}` +
            (diff === -1 && decoded.length > input.length
              ? ' (decoded is a superset — extra content appended)'
              : ''),
        );
      }
      if (isRecovery) {
        expect(body.sha).toBe('a'.repeat(40));
        sawRecovery += 1;
      } else {
        sawFresh += 1;
      }
    }
    // both builder variants must have been exercised exactly once
    expect(sawFresh).toBe(1);
    expect(sawRecovery).toBe(1);
  });

  it('regression proof: the OLD builder corrupts this exact input (why the test exists)', () => {
    // pinned snapshot of the pre-fix implementation (t_6cf276a4 evidence):
    // --rawfile reads binary as UTF-8 text, @base64 then encodes the mangled
    // text. If jq ever stopped corrupting binary here, this assertion fails
    // — which would mean the bug class evaporated, not that the test rotted.
    const dir = mkdtempSync(join(tmpdir(), 'offsite-old-'));
    const input = randomBytes(64 * 1024);
    const inputPath = join(dir, 'input.bin');
    const outPath = join(dir, 'body.json');
    writeFileSync(inputPath, input);
    const old = [
      'jq -n --arg msg "old" \\',
      '      --rawfile content "$INPUT" \\',
      `      '{message: $msg, content: ($content | @base64)}' > "$OUT"`,
    ]
      .join('\n')
      .replace(/\$INPUT/g, inputPath)
      .replace(/\$OUT/g, outPath);
    writeFileSync(join(dir, 'old.sh'), `${old}\n`);
    execFileSync('bash', [join(dir, 'old.sh')], { cwd: dir });
    const oldBody = JSON.parse(readFileSync(outPath, 'utf8'));
    const decoded = Buffer.from(oldBody.content, 'base64');
    // the corruption must be detectable on this input...
    expect(decoded.equals(input)).toBe(false);
    // ...via the documented mechanism: U+FFFD replacement (EF BF BD)
    const decodedStr = decoded.toString('latin1');
    expect(decodedStr.includes('\xef\xbf\xbd')).toBe(true);
  });

  // --- D-20261201-02 (run #247): placeholder-repo guard -------------------
  // offsite.env currently SHIPS with GH_BACKUP_REPO=OWNER-STEP-PENDING/...
  // (documented owner step). The script must fail LOUD on that placeholder
  // instead of silently pushing to a junk repo path. Guard lives right after
  // the empty-check and BEFORE the recipient/gh checks.

  it('static: OWNER-STEP-PENDING placeholder repo is rejected (D-20261201-02)', () => {
    // the guard exists as a case-pattern on the raw env value
    expect(src).toMatch(/case "\$\{GH_BACKUP_REPO\}" in/);
    expect(src).toMatch(/OWNER-STEP-PENDING\*\) fail /);
    // ordering: empty-check -> placeholder guard -> recipient check
    const emptyCheck = src.indexOf('[ -n "${GH_BACKUP_REPO:-}" ]');
    const guard = src.indexOf('OWNER-STEP-PENDING*)');
    const recipient = src.indexOf('age1*');
    expect(guard).toBeGreaterThan(emptyCheck);
    expect(recipient).toBeGreaterThan(guard);
  });

  it('static: env placeholder set at config time still documents the owner step', () => {
    // the placeholder VALUE itself remains the documented owner-step marker
    // (swapping it is the owner's action; the script only refuses to USE it)
    expect(src).toMatch(/GH_BACKUP_REPO=owner\/repo/);
  });
});
