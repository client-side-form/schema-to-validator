import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildExamples } from '../scripts/build-examples.js';
import { compile } from '../src/compile.js';
import { emit, resolveTargets, TARGET_NAMES } from '../src/emitters/index.js';

const run = promisify(execFile);

/**
 * The committed `examples/<name>/generated/` trees are this project's snapshots.
 * Regenerate them with `npm run build:examples` after an intentional change.
 */
const generated = await buildExamples({ write: false });

for (const { example, outDir, files } of generated) {
  for (const file of files) {
    test(`snapshot: ${example}/${file.filename} matches the committed output`, async () => {
      const committed = await readFile(join(outDir, file.filename), 'utf8');
      assert.equal(
        file.contents,
        committed,
        `Generated output for ${example}/${file.filename} drifted from the committed snapshot. ` +
          'If the change is intended, run `npm run build:examples`.',
      );
    });
  }
}

test('every generated JavaScript file is syntactically valid', async () => {
  for (const { outDir, files } of generated) {
    for (const file of files.filter((f) => f.language === 'javascript')) {
      await run(process.execPath, ['--check', join(outDir, file.filename)]);
    }
  }
});

const signupSchema = JSON.parse(
  await readFile(new URL('../examples/signup/schema.json', import.meta.url), 'utf8'),
);
const signupIr = compile(signupSchema);
const signupFiles = await emit(signupIr, { targets: [...TARGET_NAMES] });
const fileFor = (target) => signupFiles.find((f) => f.target === target).contents;

test('emit() resolves target dependencies: asking for react also emits zod', async () => {
  assert.deepEqual(resolveTargets(['react']), ['zod', 'react']);
  assert.deepEqual(resolveTargets(['html']), ['html']);
  assert.deepEqual(resolveTargets(['vue', 'react']), ['zod', 'react', 'vue']);

  const files = await emit(signupIr, { targets: ['react'] });
  assert.deepEqual(
    files.map((f) => f.target),
    ['zod', 'react'],
  );
});

test('emit() rejects an unknown target by name', async () => {
  await assert.rejects(() => emit(signupIr, { targets: ['svelte'] }), /Unknown target "svelte"/);
});

test('zod output carries the schema, the cross-field pass and the runtime', () => {
  const src = fileFor('zod');
  assert.match(src, /import \{ z \} from 'zod'/);
  assert.match(src, /export const SignupSchemaBase = z\.object\(/);
  assert.match(src, /\.superRefine\(\(data, ctx\) => \{/);
  assert.match(src, /export const dependencyGraph/);
  assert.match(src, /export const revalidationOrder/);
  assert.match(src, /export function validateFieldAndDependents/);
  assert.match(src, /export const asyncValidators/);
  // Custom messages from x-form.errorMessages survive into the emitted checks.
  assert.match(src, /'That does not look like an email address\.'/);
  assert.match(src, /'Both passwords must match\.'/);
});

test('zod output links each concept to its reference page exactly once', () => {
  const src = fileFor('zod');
  const links = src.match(/https:\/\/www\.client-side-form\.com[^\s*]+/g) ?? [];
  assert.ok(links.length >= 3, 'generated code should cite the patterns it implements');
  assert.equal(new Set(links).size, links.length, 'no page should be cited twice in one file');
});

test('react output wires debounce, abort and accessible error ids', () => {
  const src = fileFor('react');
  assert.match(src, /export function useSignupForm\(options = \{\}\)/);
  assert.match(src, /new AbortController\(\)/);
  assert.match(src, /controller\.abort\(\)/);
  assert.match(src, /asyncValidators\[name\]\.debounceMs/);
  assert.match(src, /error\?\.name === 'AbortError'/);
  assert.match(src, /'aria-invalid': hasError \? true : undefined/);
  assert.match(src, /'aria-describedby': describedByFor\(name/);
  assert.match(src, /dependentsOf\(name\)/);
  assert.match(src, /element\.focus\(\)/);
  assert.match(src, /from '\.\/signup\.schema\.js'/);
});

test('vue output mirrors the react semantics with Composition API primitives', () => {
  const src = fileFor('vue');
  assert.match(src, /export function useSignupForm\(options = \{\}\)/);
  assert.match(src, /from 'vue'/);
  assert.match(src, /onScopeDispose\(/);
  assert.match(src, /new AbortController\(\)/);
  assert.match(src, /const errors = computed\(/);
  assert.match(src, /dependentsOf\(name\)/);
});

test('--schema-import redirects the framework adapters at another module', async () => {
  const files = await emit(signupIr, { targets: ['react', 'vue'], schemaImport: '@app/validation/signup' });
  for (const file of files.filter((f) => f.target !== 'zod')) {
    assert.match(file.contents, /from '@app\/validation\/signup'/);
  }
});

test('html output associates labels, hints and errors correctly', () => {
  const src = fileFor('html');
  assert.match(src, /<label for="email">/);
  assert.match(src, /id="email-hint"/);
  assert.match(src, /id="email-error"/);
  assert.match(src, /aria-describedby="email-hint email-error"/);
  assert.match(src, /role="alert"/);
  assert.match(src, /aria-live="polite"/);
});

test('html mirrors native constraint attributes from the schema', () => {
  const src = fileFor('html');
  assert.match(src, /type="email"/);
  assert.match(src, /minlength="2"[\s\S]*maxlength="32"/);
  assert.match(src, /pattern="\^\[A-Za-z0-9_\. -\]\+\$"/);
  assert.match(src, /autocomplete="email"/);
  assert.match(src, /data-mask="\*\*\*\*-\*\*\*\*"/);
  // Conditionally required fields must not get the native `required` attribute.
  assert.match(src, /name="referralSource"[^>]*data-required-when=/);
  assert.doesNotMatch(src, /name="referralSource"[^>]*\srequired/);
});

test('a select is emitted for a string enum and a fieldset for an array enum', async () => {
  const src = fileFor('html');
  assert.match(src, /<select[\s\S]*name="referralSource"/);
  assert.match(src, /<option value="conference">conference<\/option>/);

  const newsletter = generated.find((g) => g.example === 'newsletter');
  const html = newsletter.files.find((f) => f.target === 'html').contents;
  assert.match(html, /<fieldset/);
  assert.match(html, /<legend>Topics/);
  assert.match(html, /id="topics-0"/);
});

test('a schema with no cross-field rules emits the base object with no superRefine', () => {
  const newsletter = generated.find((g) => g.example === 'newsletter');
  const src = newsletter.files.find((f) => f.target === 'zod').contents;
  assert.doesNotMatch(src, /\.superRefine\(/);
  assert.match(src, /No cross-field rules were declared/);
  assert.match(src, /No async validators are declared/);
  assert.equal(newsletter.ir.rules.length, 0);
});
