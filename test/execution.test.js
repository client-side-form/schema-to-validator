import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile } from '../src/compile.js';
import { emit } from '../src/emitters/index.js';

/**
 * The point of this file: generated code is not checked by string matching but
 * by *running* it. We emit a Zod module to disk, import it as a real ES module,
 * and assert it accepts and rejects the payloads it is supposed to.
 *
 * The temp directory lives inside the repo so the generated `import 'zod'`
 * resolves through this project's node_modules.
 */
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
let workDir;

async function generateModule(schemaPath, options = {}) {
  const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
  const ir = compile(schema, options);
  const [file] = await emit(ir, { targets: ['zod'] });
  const target = join(workDir, file.filename);
  await writeFile(target, file.contents, 'utf8');
  return import(pathToFileURL(target).href);
}

before(async () => {
  await mkdir(join(repoRoot, '.tmp'), { recursive: true });
  workDir = await mkdtemp(join(repoRoot, '.tmp', 'gen-'));
});

after(async () => {
  await rm(workDir, { recursive: true, force: true });
});

const validSignup = {
  email: 'ada@example.com',
  displayName: 'Ada',
  password: 'correct horse battery',
  passwordConfirm: 'correct horse battery',
  acceptTerms: true,
};

test('generated signup module accepts a valid payload', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));
  const result = mod.validate(validSignup);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.data.email, 'ada@example.com');
});

test('generated signup module rejects each single-field violation', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));

  const cases = [
    [{ email: 'not-an-email' }, 'email', /email address/i],
    [{ email: '' }, 'email', /Enter your email address/],
    [{ password: 'short', passwordConfirm: 'short' }, 'password', /at least 12 characters/],
    [{ displayName: 'A' }, 'displayName', /at least 2 characters/],
    [{ displayName: 'no!bangs' }, 'displayName', /only letters, numbers/i],
    [{ acceptTerms: false }, 'acceptTerms', /accept the terms/],
    [{ referralSource: 'carrier-pigeon' }, 'referralSource', /Choose one of/],
    [{ referralCode: 'nope' }, 'referralCode', /expected format/],
  ];

  for (const [patch, field, pattern] of cases) {
    const result = mod.validate({ ...validSignup, ...patch });
    assert.equal(result.ok, false, `expected ${JSON.stringify(patch)} to fail`);
    assert.match(result.errors[field] ?? '', pattern);
  }
});

test('generated cross-field rules run: password confirmation', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));

  const mismatch = mod.validate({ ...validSignup, passwordConfirm: 'something else' });
  assert.equal(mismatch.ok, false);
  assert.deepEqual(mismatch.errors, { passwordConfirm: 'Both passwords must match.' });

  // The error is reported on the field the user can fix, not on `password`.
  assert.equal(mismatch.errors.password, undefined);
  assert.equal(mod.validate(validSignup).ok, true);
});

test('generated cross-field rules run: dependentRequired', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));

  const withCode = mod.validate({ ...validSignup, referralCode: 'ABCD-1234' });
  assert.equal(withCode.ok, false);
  assert.match(withCode.errors.referralSource, /Required when referral code is filled in/);

  const withBoth = mod.validate({ ...validSignup, referralCode: 'ABCD-1234', referralSource: 'friend' });
  assert.equal(withBoth.ok, true, JSON.stringify(withBoth.errors));

  // Neither field present is fine: the requirement is conditional.
  assert.equal(mod.validate(validSignup).ok, true);
});

test('generated conditional requirements run: billing address branch', async () => {
  const mod = await generateModule(new URL('../examples/checkout/schema.json', import.meta.url));

  const shipping = {
    email: 'ada@example.com',
    shippingStreet: '10 Downing Street',
    shippingCity: 'London',
    shippingPostalCode: '12345',
    shippingCountry: 'GB',
  };

  assert.equal(mod.validate(shipping).ok, true, 'default billingSameAsShipping keeps billing optional');

  const separate = mod.validate({ ...shipping, billingSameAsShipping: false });
  assert.equal(separate.ok, false);
  assert.deepEqual(Object.keys(separate.errors).sort(), ['billingCity', 'billingPostalCode', 'billingStreet']);

  const filled = mod.validate({
    ...shipping,
    billingSameAsShipping: false,
    billingStreet: '221B Baker Street',
    billingCity: 'London',
    billingPostalCode: '54321',
  });
  assert.equal(filled.ok, true, JSON.stringify(filled.errors));
});

test('generated conditional requirements run: US requires a state', async () => {
  const mod = await generateModule(new URL('../examples/checkout/schema.json', import.meta.url));
  const us = {
    email: 'ada@example.com',
    shippingStreet: '1 Infinite Loop',
    shippingCity: 'Cupertino',
    shippingPostalCode: '95014',
    shippingCountry: 'US',
  };
  assert.match(mod.validate(us).errors.shippingState, /Required when shipping country is "US"/);
  assert.equal(mod.validate({ ...us, shippingState: 'CA' }).ok, true);
});

test('generated greaterThan rule compares the two dates', async () => {
  const mod = await generateModule(new URL('../examples/checkout/schema.json', import.meta.url));
  const base = {
    email: 'ada@example.com',
    shippingStreet: '1 Infinite Loop',
    shippingCity: 'Cupertino',
    shippingPostalCode: '95014',
    shippingCountry: 'GB',
  };

  const backwards = mod.validate({
    ...base,
    deliveryWindowStart: '2026-08-10',
    deliveryWindowEnd: '2026-08-01',
  });
  assert.match(backwards.errors.deliveryWindowEnd, /must come after/);

  const forwards = mod.validate({
    ...base,
    deliveryWindowStart: '2026-08-01',
    deliveryWindowEnd: '2026-08-10',
  });
  assert.equal(forwards.ok, true, JSON.stringify(forwards.errors));
});

test('generated array and default handling behaves', async () => {
  const mod = await generateModule(new URL('../examples/newsletter/schema.json', import.meta.url));

  assert.match(mod.validate({ email: 'a@b.com', topics: [] }).errors.topics, /at least one topic/);
  assert.match(
    mod.validate({ email: 'a@b.com', topics: ['design', 'product', 'research', 'engineering'] }).errors.topics,
    /no more than three/,
  );
  assert.match(mod.validate({ email: 'a@b.com', topics: ['astrology'] }).errors.topics, /Invalid enum|Invalid option/);

  const ok = mod.validate({ email: 'a@b.com', topics: ['design'] });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.data.frequency, 'weekly', 'the schema default is applied');
});

test('generated runtime helpers behave', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));

  assert.equal(mod.isEmpty(''), true);
  assert.equal(mod.isEmpty('   '), true);
  assert.equal(mod.isEmpty([]), true);
  assert.equal(mod.isEmpty(false), false);
  assert.equal(mod.isEmpty(0), false);

  assert.equal(mod.errorIdFor('email'), 'email-error');
  assert.equal(mod.hintIdFor('email'), 'email-hint');
  assert.equal(mod.describedByFor('email', { hasHint: true, hasError: true }), 'email-hint email-error');
  assert.equal(mod.describedByFor('email', { hasHint: true }), 'email-hint');
  assert.equal(mod.describedByFor('email', {}), undefined);

  // An optional empty text input must read as "absent", not as an empty string.
  assert.equal('displayName' in mod.normalize({ displayName: '  ' }), false);
  assert.equal(mod.normalize({ displayName: 'Ada' }).displayName, 'Ada');

  assert.equal(mod.applyMask('referralCode', 'abcd1234'), 'abcd-1234');
  assert.equal(mod.applyMask('referralCode', 'ab'), 'ab');
  assert.equal(mod.applyMask('email', 'a@b.com'), 'a@b.com', 'fields without a mask pass through');
});

test('generated dependency metadata drives revalidation', async () => {
  const mod = await generateModule(new URL('../examples/checkout/schema.json', import.meta.url));

  assert.deepEqual(mod.dependentsOf('billingSameAsShipping'), [
    'billingCity',
    'billingPostalCode',
    'billingStreet',
  ]);
  assert.deepEqual(mod.dependentsOf('shippingCountry'), ['shippingState']);
  assert.deepEqual(mod.dependentsOf('email'), []);

  // Every dependency precedes its dependents in fieldOrder.
  for (const [dep, dependents] of Object.entries(mod.dependencyGraph)) {
    for (const dependent of dependents) {
      assert.ok(
        mod.fieldOrder.indexOf(dep) < mod.fieldOrder.indexOf(dependent),
        `${dep} should be validated before ${dependent}`,
      );
    }
  }

  const scoped = mod.validateFieldAndDependents('billingSameAsShipping', {
    email: 'a@b.com',
    shippingStreet: '10 Downing Street',
    shippingCity: 'London',
    shippingPostalCode: '12345',
    shippingCountry: 'GB',
    billingSameAsShipping: false,
  });
  assert.deepEqual(Object.keys(scoped).sort(), [
    'billingCity',
    'billingPostalCode',
    'billingSameAsShipping',
    'billingStreet',
  ]);
  assert.equal(scoped.billingSameAsShipping, undefined);
  assert.match(scoped.billingStreet, /Required when/);
});

test('generated async validator calls the endpoint and honours abort', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, signal: init.signal });
    return { ok: true, json: async () => ({ valid: url.includes('free%40example.com') }) };
  };

  assert.equal(await mod.runAsyncValidator('email', 'free@example.com', { fetchImpl }), null);
  assert.equal(
    await mod.runAsyncValidator('email', 'taken@example.com', { fetchImpl }),
    'That email address is already registered.',
  );
  assert.match(calls[0].url, /\/api\/validate\/email-available\?field=email&value=/);

  // A field with no async spec resolves to null without touching the network.
  assert.equal(await mod.runAsyncValidator('displayName', 'Ada', { fetchImpl }), null);
  assert.equal(calls.length, 2);

  // The AbortSignal is forwarded so a superseded check can be cancelled.
  const controller = new AbortController();
  const aborting = mod.runAsyncValidator('email', 'x@example.com', {
    signal: controller.signal,
    fetchImpl: (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
  });
  controller.abort();
  await assert.rejects(aborting, (err) => err.name === 'AbortError');
});

test('generated async validator surfaces a failing endpoint as an error', async () => {
  const mod = await generateModule(new URL('../examples/signup/schema.json', import.meta.url));
  await assert.rejects(
    () => mod.runAsyncValidator('email', 'a@b.com', { fetchImpl: async () => ({ ok: false, status: 503 }) }),
    /failed with status 503/,
  );
});

test('the --name option renames the exported schema and its module', async () => {
  const mod = await generateModule(new URL('../examples/newsletter/schema.json', import.meta.url), {
    name: 'mailing-list',
  });
  assert.ok(mod.MailingListSchema, 'expected a MailingListSchema export');
  assert.equal(typeof mod.validate, 'function');
});
