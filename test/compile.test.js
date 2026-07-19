import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/compile.js';
import { SchemaCompileError } from '../src/errors.js';

const base = (props, extra = {}) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Demo',
  type: 'object',
  properties: props,
  ...extra,
});

test('compiles fields with labels, types and constraints', () => {
  const ir = compile(
    base(
      {
        email: { type: 'string', format: 'email', maxLength: 254 },
        age: { type: 'integer', minimum: 18, maximum: 120 },
      },
      { required: ['email'] },
    ),
  );

  assert.equal(ir.name, 'Demo');
  assert.deepEqual(
    ir.fields.map((f) => f.name),
    ['email', 'age'],
  );

  const email = ir.fields[0];
  assert.equal(email.required, true);
  assert.equal(email.format, 'email');
  assert.equal(email.inputType, 'email');
  assert.equal(email.label, 'Email', 'falls back to a humanized field name');
  assert.equal(email.constraints.maxLength, 254);

  const age = ir.fields[1];
  assert.equal(age.required, false);
  assert.equal(age.inputType, 'number');
  assert.deepEqual(age.constraints, { minimum: 18, maximum: 120 });
});

test('reads the x-form extension vocabulary', () => {
  const ir = compile(
    base({
      phone: {
        type: 'string',
        'x-form': {
          label: 'Mobile number',
          hint: 'Digits only.',
          mask: '(999) 999-9999',
          placeholder: '(555) 010-0000',
          errorMessages: { required: 'We need a number.' },
          async: { endpoint: '/api/check-phone', debounceMs: 250 },
        },
      },
    }),
  );

  const [phone] = ir.fields;
  assert.equal(phone.label, 'Mobile number');
  assert.equal(phone.description, 'Digits only.');
  assert.equal(phone.mask, '(999) 999-9999');
  assert.equal(phone.placeholder, '(555) 010-0000');
  assert.equal(phone.errorMessages.required, 'We need a number.');
  assert.deepEqual(phone.async, {
    endpoint: '/api/check-phone',
    method: 'GET',
    debounceMs: 250,
    message: 'Mobile number is not available.',
  });
});

test('async debounce defaults to 300ms and the method defaults to GET', () => {
  const ir = compile(base({ handle: { type: 'string', 'x-form': { async: { endpoint: '/x' } } } }));
  assert.equal(ir.fields[0].async.debounceMs, 300);
  assert.equal(ir.fields[0].async.method, 'GET');
});

test('dependentRequired becomes a requiredIf rule and a graph edge', () => {
  const ir = compile(
    base(
      { code: { type: 'string' }, source: { type: 'string' } },
      { dependentRequired: { code: ['source'] } },
    ),
  );

  assert.equal(ir.rules.length, 1);
  assert.equal(ir.rules[0].kind, 'requiredIf');
  assert.equal(ir.rules[0].target, 'source');
  assert.deepEqual(ir.rules[0].when, { kind: 'present', field: 'code' });
  assert.deepEqual(ir.dependencyGraph.code, ['source']);
  assert.equal(ir.fields.find((f) => f.name === 'source').conditionallyRequired, true);
});

test('allOf if/then/else produces conditional requirements in both branches', () => {
  const ir = compile(
    base(
      {
        sameAsShipping: { type: 'boolean' },
        billingStreet: { type: 'string' },
        shippingNote: { type: 'string' },
      },
      {
        allOf: [
          {
            if: { properties: { sameAsShipping: { const: false } } },
            then: { required: ['billingStreet'] },
            else: { required: ['shippingNote'] },
          },
        ],
      },
    ),
  );

  const targets = ir.rules.map((r) => r.target);
  assert.deepEqual(targets, ['billingStreet', 'shippingNote']);
  assert.deepEqual(ir.rules[0].when, { kind: 'const', field: 'sameAsShipping', value: false });
  assert.equal(ir.rules[1].when.kind, 'not');
  assert.deepEqual(ir.dependencyGraph.sameAsShipping, ['billingStreet', 'shippingNote']);
});

test('an enum condition compiles to a membership test', () => {
  const ir = compile(
    base(
      { country: { type: 'string' }, state: { type: 'string' } },
      {
        allOf: [
          { if: { properties: { country: { enum: ['US', 'CA'] } } }, then: { required: ['state'] } },
        ],
      },
    ),
  );
  assert.deepEqual(ir.rules[0].when, { kind: 'enum', field: 'country', values: ['US', 'CA'] });
});

test('multiple tested properties combine into an "and" condition', () => {
  const ir = compile(
    base(
      { a: { type: 'string' }, b: { type: 'boolean' }, c: { type: 'string' } },
      {
        allOf: [
          {
            if: { properties: { a: { const: 'x' }, b: { const: true } } },
            then: { required: ['c'] },
          },
        ],
      },
    ),
  );
  assert.equal(ir.rules[0].when.kind, 'and');
  assert.equal(ir.rules[0].when.conditions.length, 2);
  assert.deepEqual(ir.dependencyGraph.a, ['c']);
  assert.deepEqual(ir.dependencyGraph.b, ['c']);
});

test('x-form.equalTo and x-form.greaterThan produce comparison rules', () => {
  const ir = compile(
    base({
      password: { type: 'string' },
      passwordConfirm: { type: 'string', 'x-form': { equalTo: 'password' } },
      start: { type: 'string', format: 'date' },
      end: { type: 'string', format: 'date', 'x-form': { greaterThan: 'start' } },
    }),
  );

  const kinds = ir.rules.map((r) => `${r.kind}:${r.target}<-${r.other}`);
  assert.deepEqual(kinds, ['equals:passwordConfirm<-password', 'greaterThan:end<-start']);
  assert.deepEqual(ir.dependencyGraph.password, ['passwordConfirm']);
  assert.deepEqual(ir.dependencyGraph.start, ['end']);
});

test('x-form.dependsOn adds a revalidation edge without a rule', () => {
  const ir = compile(
    base({ country: { type: 'string' }, state: { type: 'string', 'x-form': { dependsOn: ['country'] } } }),
  );
  assert.equal(ir.rules.length, 0);
  assert.deepEqual(ir.dependencyGraph.country, ['state']);
});

test('array items are compiled with their enum and item type', () => {
  const ir = compile(
    base({
      topics: { type: 'array', minItems: 1, items: { type: 'string', enum: ['a', 'b'] } },
    }),
  );
  const [topics] = ir.fields;
  assert.equal(topics.type, 'array');
  assert.equal(topics.itemType, 'string');
  assert.equal(topics.widget, 'checkbox-group');
  assert.deepEqual(topics.constraints.itemEnum, ['a', 'b']);
});

test('a nullable union type collapses to the concrete type', () => {
  const ir = compile(base({ nickname: { type: ['string', 'null'] } }));
  assert.equal(ir.fields[0].type, 'string');
});

test('a missing type is inferred and recorded as a warning', () => {
  const ir = compile(base({ mystery: { minLength: 1 } }));
  assert.equal(ir.fields[0].type, 'string');
  assert.match(ir.warnings.join('\n'), /inferred "string"/);
});

test('unsupported root-level combinators are warned about, not silently dropped', () => {
  const ir = compile(base({ a: { type: 'string' } }, { anyOf: [{ required: ['a'] }] }));
  assert.match(ir.warnings.join('\n'), /anyOf/);
});

function compileError(schema) {
  try {
    compile(schema);
  } catch (err) {
    assert.ok(err instanceof SchemaCompileError, `expected SchemaCompileError, got ${err}`);
    return err;
  }
  assert.fail('expected compile() to throw');
}

test('rejects a schema that is not a JSON Schema document', () => {
  assert.equal(compileError('nope').code, 'NOT_AN_OBJECT');
  assert.equal(compileError({ type: 'object', properties: { a: { type: 'string' } }, required: 'a' }).code, 'INVALID_JSON_SCHEMA');
});

test('rejects a non-object root', () => {
  assert.equal(compileError({ type: 'string' }).code, 'ROOT_NOT_OBJECT');
});

test('rejects a schema with no properties', () => {
  assert.equal(compileError({ type: 'object' }).code, 'NO_PROPERTIES');
});

test('rejects required entries with no matching property', () => {
  assert.equal(compileError(base({ a: { type: 'string' } }, { required: ['b'] })).code, 'UNKNOWN_REQUIRED_FIELD');
});

test('rejects unsupported field types and $ref', () => {
  assert.equal(compileError(base({ a: { type: 'object' } })).code, 'UNSUPPORTED_TYPE');
  assert.equal(
    compileError(base({ a: { $ref: '#/$defs/x' } }, { $defs: { x: { type: 'string' } } })).code,
    'UNSUPPORTED_REF',
    'a resolvable $ref still needs dereferencing before compilation',
  );
  assert.equal(
    compileError(base({ a: { $ref: '#/$defs/missing' } })).code,
    'UNCOMPILABLE_SCHEMA',
    'a dangling $ref is caught by the Ajv pass',
  );
  assert.equal(compileError(base({ a: { type: ['string', 'number'] } })).code, 'UNSUPPORTED_UNION');
});

test('rejects dangling cross-field references', () => {
  assert.equal(
    compileError(base({ a: { type: 'string', 'x-form': { dependsOn: ['ghost'] } } })).code,
    'UNKNOWN_DEPENDENCY',
  );
  assert.equal(
    compileError(base({ a: { type: 'string', 'x-form': { equalTo: 'ghost' } } })).code,
    'UNKNOWN_DEPENDENCY',
  );
  assert.equal(
    compileError(base({ a: { type: 'string' } }, { dependentRequired: { a: ['ghost'] } })).code,
    'UNKNOWN_DEPENDENT_REQUIRED',
  );
});

test('rejects conditions that cannot become a client-side predicate', () => {
  const err = compileError(
    base(
      { a: { type: 'string' }, b: { type: 'string' } },
      { allOf: [{ if: { properties: { a: { minLength: 3 } } }, then: { required: ['b'] } }] },
    ),
  );
  assert.equal(err.code, 'UNSUPPORTED_CONDITION');
  assert.match(err.message, /const/);
});

test('rejects an async spec with no endpoint', () => {
  assert.equal(compileError(base({ a: { type: 'string', 'x-form': { async: {} } } })).code, 'INVALID_ASYNC');
});

test('the error formatter renders code, pointer and details', () => {
  const err = new SchemaCompileError('X', 'went wrong', { pointer: '#/a', details: ['one', 'two'] });
  assert.equal(err.format(), 'error [X] at #/a: went wrong\n  - one\n  - two');
});
