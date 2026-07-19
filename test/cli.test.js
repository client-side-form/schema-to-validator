import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cli = join(repoRoot, 'bin', 'schema-to-validator.js');

/** Run the CLI and capture stdout, stderr and the exit code. */
function runCli(args, options = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd: repoRoot, ...options }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr });
    });
  });
}

test('--help documents usage, options and targets', async () => {
  const { code, stdout } = await runCli(['--help']);
  assert.equal(code, 0);
  assert.match(stdout, /Usage/);
  assert.match(stdout, /--target/);
  assert.match(stdout, /--stdout/);
  assert.match(stdout, /--dry-run/);
  assert.match(stdout, /--list-targets/);
  assert.match(stdout, /Exit codes/);
});

test('--version prints the package version', async () => {
  const { code, stdout } = await runCli(['--version']);
  assert.equal(code, 0);
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('--list-targets lists every emitter and its implied dependencies', async () => {
  const { code, stdout } = await runCli(['--list-targets']);
  assert.equal(code, 0);
  for (const target of ['zod', 'react', 'vue', 'html']) assert.match(stdout, new RegExp(`^${target}`, 'm'));
  assert.match(stdout, /react.*also emits: zod/);
});

test('--stdout prints generated files without writing anything', async () => {
  const { code, stdout } = await runCli(['examples/signup/schema.json', '--target', 'zod', '--stdout']);
  assert.equal(code, 0);
  assert.match(stdout, /===== signup\.schema\.js =====/);
  assert.match(stdout, /export const SignupSchema/);
});

test('--dry-run reports what would be written', async () => {
  const { code, stdout } = await runCli([
    'examples/signup/schema.json',
    '--target',
    'all',
    '--out',
    'nowhere/',
    '--dry-run',
  ]);
  assert.equal(code, 0);
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 4);
  for (const line of lines) assert.match(line, /^would write .* \(\w+, \d+ bytes\)$/);
  await assert.rejects(() => readdir(join(repoRoot, 'nowhere')));
});

test('writes files for the requested target, pulling in its dependencies', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  try {
    const { code, stdout, stderr } = await runCli([
      'examples/signup/schema.json',
      '--target',
      'react',
      '--out',
      outDir,
    ]);
    assert.equal(code, 0);
    const written = (await readdir(outDir)).sort();
    assert.deepEqual(written, ['signup.schema.js', 'useSignupForm.react.js']);
    assert.match(stdout, /wrote /);
    assert.match(stderr, /7 fields, 2 cross-field rules, validation order:/);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('comma-separated and repeated --target flags both work', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  try {
    const { code } = await runCli([
      'examples/newsletter/schema.json',
      '--target',
      'html,zod',
      '-t',
      'vue',
      '--out',
      outDir,
    ]);
    assert.equal(code, 0);
    assert.deepEqual((await readdir(outDir)).sort(), [
      'newsletter.form.html',
      'newsletter.schema.js',
      'useNewsletterForm.vue.js',
    ]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('--name changes the generated symbol and file names', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  try {
    const { code } = await runCli([
      'examples/newsletter/schema.json',
      '--target',
      'zod',
      '--name',
      'MailingList',
      '--out',
      outDir,
    ]);
    assert.equal(code, 0);
    assert.deepEqual(await readdir(outDir), ['mailing-list.schema.js']);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('exits non-zero with a readable diagnostic for an invalid schema', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  const bad = join(dir, 'bad.json');
  try {
    await writeFile(bad, JSON.stringify({ type: 'object', properties: { a: { type: 'object' } } }));
    const { code, stderr } = await runCli([bad, '--stdout']);
    assert.equal(code, 1);
    assert.match(stderr, /error \[UNSUPPORTED_TYPE\] at #\/properties\/a/);
    assert.match(stderr, /Supported: string, number, integer, boolean, array/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exits non-zero and names the cycle when dependencies loop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  const bad = join(dir, 'cycle.json');
  try {
    await writeFile(
      bad,
      JSON.stringify({
        type: 'object',
        title: 'Loop',
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        dependentRequired: { a: ['b'], b: ['a'] },
      }),
    );
    const { code, stderr } = await runCli([bad, '--stdout']);
    assert.equal(code, 1);
    assert.match(stderr, /error \[CYCLIC_DEPENDENCY\]/);
    assert.match(stderr, /a -> b -> a/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('exits non-zero for malformed JSON, a missing file and no arguments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  try {
    const broken = join(dir, 'broken.json');
    await writeFile(broken, '{ not json');
    const malformed = await runCli([broken]);
    assert.equal(malformed.code, 1);
    assert.match(malformed.stderr, /is not valid JSON/);

    const missing = await runCli([join(dir, 'nope.json')]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /cannot read/);

    const none = await runCli([]);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /no schema file given/);

    const unknown = await runCli(['examples/signup/schema.json', '--target', 'svelte']);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /unknown target: svelte/);

    const badFlag = await runCli(['examples/signup/schema.json', '--nope']);
    assert.equal(badFlag.code, 1);
    assert.match(badFlag.stderr, /Run with --help/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('surfaces compiler warnings on stderr but still succeeds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stv-cli-'));
  const schemaPath = join(dir, 'warn.json');
  try {
    await writeFile(
      schemaPath,
      JSON.stringify({ type: 'object', title: 'Warn', properties: { a: { minLength: 1 } } }),
    );
    const { code, stderr } = await runCli([schemaPath, '--stdout']);
    assert.equal(code, 0);
    assert.match(stderr, /warning: property "a" has no `type`; inferred "string"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
