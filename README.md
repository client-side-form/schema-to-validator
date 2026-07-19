# schema-to-validator

Compile a JSON Schema into ready-to-paste client-side form validation code: a Zod schema, a React
hook, a Vue composable, and an accessible HTML skeleton — all consistent with each other, because
all four are generated from the same intermediate representation.

```
schema.json  ──compile──▶  IR  ──emit──▶  signup.schema.js      (Zod v3)
                                      ├─▶  useSignupForm.react.js
                                      ├─▶  useSignupForm.vue.js
                                      └─▶  signup.form.html
```

## Why this exists

Most teams already have a JSON Schema for their form payload — it is what the API validates
against. The client then re-implements the same rules by hand in a validation library, and the two
drift. That is survivable for `minLength`, and much less so for the rules that span more than one
field: "billing address is required unless it matches shipping", "confirm password must equal
password", "state is required for US addresses". Those need a defined evaluation order and a
revalidation strategy, which is exactly the part hand-written code gets wrong. This tool derives
that order from the schema and emits it, following the
[cross-field dependency patterns](https://www.client-side-form.com/validation-logic-schema-integration/cross-field-dependency-logic/)
the generated code cites inline.

What it is *not*: a runtime. Nothing here ships to your users. It writes plain source files that
you commit, read, and edit if you must — though the intent is that you regenerate instead.

## Requirements

Node 20 or newer. The generated Zod and framework files expect `zod@^3` (and `react` / `vue`) in the
consuming project; this repository only needs them for its own tests.

## Install and run

```bash
git clone <this repo>
cd schema-to-validator
npm install
npm test
```

Then run the CLI against one of the bundled examples:

```bash
node bin/schema-to-validator.js examples/signup/schema.json --target all --out /tmp/generated
```

```
wrote /tmp/generated/signup.schema.js
wrote /tmp/generated/useSignupForm.react.js
wrote /tmp/generated/useSignupForm.vue.js
wrote /tmp/generated/signup.form.html
7 fields, 2 cross-field rules, validation order: acceptTerms -> displayName -> email -> password -> passwordConfirm -> referralCode -> referralSource
```

The last line goes to stderr; the `wrote` lines go to stdout, so it pipes cleanly.

## Worked example

`examples/signup/schema.json`, trimmed to the interesting parts:

```json
{
  "type": "object",
  "title": "Signup",
  "required": ["email", "password", "passwordConfirm", "acceptTerms"],
  "properties": {
    "email": {
      "type": "string",
      "format": "email",
      "x-form": {
        "label": "Email address",
        "async": { "endpoint": "/api/validate/email-available", "debounceMs": 400 },
        "errorMessages": { "format": "That does not look like an email address." }
      }
    },
    "password": { "type": "string", "minLength": 12 },
    "passwordConfirm": {
      "type": "string",
      "x-form": { "equalTo": "password", "errorMessages": { "equalTo": "Both passwords must match." } }
    },
    "referralCode": { "type": "string", "x-form": { "mask": "****-****" } },
    "referralSource": { "type": "string", "enum": ["search", "friend", "conference", "other"] }
  },
  "dependentRequired": { "referralCode": ["referralSource"] }
}
```

Running it produces a Zod module whose cross-field rules read like this:

```js
export const SignupSchema = SignupSchemaBase.superRefine((data, ctx) => {
  // dependentRequired/referralCode: "referralSource" is required when "referralCode" is filled in
  if (!isEmpty(data.referralCode) && isEmpty(data.referralSource)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['referralSource'],
      message: 'Required when referral code is filled in.',
    });
  }

  // #/properties/passwordConfirm/x-form/equalTo: "passwordConfirm" must equal "password"
  if (!isEmpty(data.password) && data.passwordConfirm !== data.password) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['passwordConfirm'],
      message: 'Both passwords must match.',
    });
  }
});
```

And it behaves the way you would expect:

```js
import { validate, dependentsOf } from './signup.schema.js';

validate({ email: 'ada@example.com', password: 'correct horse battery',
           passwordConfirm: 'nope', acceptTerms: true });
// { ok: false, errors: { passwordConfirm: 'Both passwords must match.' } }

dependentsOf('password');  // ['passwordConfirm']
```

Note that the error lands on `passwordConfirm` — the field the user can act on — not on `password`.

Complete generated output for all three examples is committed under `examples/*/generated/`, so you
can read the real thing without running anything.

## The IR

`compile(schema)` returns an intermediate representation. Every emitter reads only the IR, which is
why adding a target never means touching the JSON Schema reader, and why the four outputs cannot
disagree about what the rules are.

| Key               | Meaning                                                                      |
| ----------------- | ---------------------------------------------------------------------------- |
| `name`            | PascalCase base name for generated symbols and files                          |
| `title`           | Human title, from `title` or the name                                         |
| `fields[]`        | One entry per property: type, label, format, widget, constraints, mask, async |
| `rules[]`         | Cross-field rules: `requiredIf`, `equals`, `greaterThan`                      |
| `graph`           | A `DependencyGraph` — `dependency -> dependents`                              |
| `dependencyGraph` | The same graph as a plain object, embedded in generated code                  |
| `order`           | Topological field order; every dependency precedes its dependents             |
| `warnings[]`      | Schema constructs that were ignored, and why                                  |

A `rules[]` entry names the field the error is reported on (`target`), the other field it reads
(`other`), the predicate (`when`), the message, and the JSON Pointer of the schema keyword it came
from — that pointer is emitted as a comment above the generated check, so you can always trace a
line of output back to a line of schema.

## The `x-form` vocabulary

JSON Schema describes valid data. It does not describe labels, input masks, or which endpoint can
tell you whether a username is taken. Those live under an `x-form` key on a property, which JSON
Schema validators ignore.

| Key             | Type                                       | Purpose                                                                 |
| --------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| `label`         | `string`                                   | Field label; defaults to a humanized property name                       |
| `hint`          | `string`                                   | Help text, rendered with a `<field>-hint` id and wired to `describedby`  |
| `placeholder`   | `string`                                   | Placeholder attribute                                                    |
| `errorMessages` | `object`                                   | Per-constraint overrides — see the key list below                        |
| `async`         | `{ endpoint, debounceMs?, method?, message? }` | Server-side check; `debounceMs` defaults to 300, `method` to GET     |
| `dependsOn`     | `string[]`                                 | Extra revalidation edges with no rule of their own                       |
| `equalTo`       | `string`                                   | This field must equal another field (password confirmation)              |
| `greaterThan`   | `string`                                   | This field must be strictly greater than another (date ranges)           |
| `mask`          | `string`                                   | Input mask: `9` digit, `A` letter, `*` alphanumeric, anything else literal |
| `inputType`     | `string`                                   | Override the inferred HTML input type (e.g. `textarea`)                  |
| `widget`        | `string`                                   | Override the inferred control: `input`, `select`, `checkbox`, `checkbox-group` |

`errorMessages` keys, matched to the constraint they override: `required`, `type`, `minLength`,
`maxLength`, `pattern`, `format`, `enum`, `integer`, `minimum`, `maximum`, `exclusiveMinimum`,
`exclusiveMaximum`, `multipleOf`, `minItems`, `maxItems`, `equalTo`, `greaterThan`.

## Cross-field dependencies

Three schema constructs create a dependency, and all three are merged into one graph:

| Source                    | Produces                                                       |
| ------------------------- | -------------------------------------------------------------- |
| `dependentRequired`       | `B` is required when `A` is non-empty; edge `A -> B`            |
| `allOf[].if` / `then` / `else` | Fields in `then.required` become conditionally required; edge from every field the `if` tests |
| `x-form.dependsOn`        | A bare revalidation edge, for rules you enforce yourself        |
| `x-form.equalTo` / `greaterThan` | A comparison rule plus an edge from the other field      |

An edge `A -> B` means "when `A` changes, `B` must be revalidated". The graph is topologically
sorted, so `fieldOrder` puts every dependency before its dependents, and `revalidationOrder` holds
the pre-computed transitive closure — given the field that just changed, the host reads off exactly
which other fields to recheck and in what order:

```js
import { dependentsOf, validateFieldAndDependents } from './checkout.schema.js';

dependentsOf('billingSameAsShipping');
// ['billingCity', 'billingPostalCode', 'billingStreet']

validateFieldAndDependents('billingSameAsShipping', values);
// { billingSameAsShipping: undefined,
//   billingCity: 'Required when billing same as shipping is false.', ... }
```

### Cycles

Two fields that each require the other have no evaluation order, and the compiler refuses rather
than emitting code that loops. A "both dates or neither" rule written as two `dependentRequired`
entries is the common way to hit this:

```
error [CYCLIC_DEPENDENCY] at #/properties: Cross-field dependencies form a cycle:
start -> end -> start. Each field in the cycle needs another one validated first, so no
revalidation order exists. Break the loop by removing one of the dependentRequired /
if-then / x-form.dependsOn relationships.
  - field "start" participates in the cycle
  - field "end" participates in the cycle
```

Express that rule one-directionally instead (`dependentRequired: { start: ["end"] }` plus
`x-form.greaterThan`), which is what `examples/checkout` does.

## Targets

### `zod`

A Zod v3 module: the base object shape, a `.superRefine` pass holding every cross-field rule, and a
small runtime the other targets build on — `validate`, `validateField`,
`validateFieldAndDependents`, `normalize`, `toFieldErrors`, `errorIdFor`, `hintIdFor`,
`describedByFor`, `applyMask`, `runAsyncValidator`, plus `fields`, `labels`, `fieldOrder`,
`dependencyGraph` and `revalidationOrder` as data.

`normalize()` exists because an untouched optional text input reports `""`, which is not the same
thing as absent to a JSON Schema; it strips those before parsing.

### `react`

A `useXForm` hook. Errors are gated on touched-or-submitted, so `aria-invalid` is not set while
someone is still typing their first character. Async checks are debounced per field and the previous
request is aborted before a new one starts:

```js
const controller = new AbortController();
controllers.current.set(name, controller);
try {
  const message = await runAsyncValidator(name, value, { signal: controller.signal });
  if (controller.signal.aborted) return;
  setAsyncErrors((prev) => ({ ...prev, [name]: message ?? undefined }));
} catch (error) {
  // An abort is the expected outcome of a superseded check, not a failure.
  if (error?.name === 'AbortError') return;
  ...
}
```

Usage:

```jsx
const form = useSignupForm({ onSubmit: (values) => api.signup(values) });

<form onSubmit={form.handleSubmit}>
  <label htmlFor="email">{form.labels.email}</label>
  <input {...form.getFieldProps('email')} />
  <p {...form.getErrorProps('email')} />
  <button disabled={form.isSubmitting}>Create account</button>
</form>
```

`getFieldProps` returns `id`, `value`/`checked`, `onChange`, `onBlur`, `aria-invalid` and
`aria-describedby`; `getErrorProps` returns the matching `id`, `role="alert"` and the message. A
failed submit reveals every message and moves focus to the first invalid control in dependency
order.

### `vue`

The same semantics as a Composition API composable: `reactive` values, a `computed` merged error
map, `onScopeDispose` cleanup of timers and controllers, and `fieldAttrs` / `errorAttrs` /
`hintAttrs` in place of the prop getters.

```js
const form = useCheckoutForm({ onSubmit });
// template: <input v-bind="form.fieldAttrs('shippingCity')" :value="form.values.shippingCity" />
```

### `html`

An accessible markup skeleton — a `<label for>` per control, `<field>-hint` and `<field>-error` ids
referenced from `aria-describedby`, a polite live region for the error summary that is present in
the DOM from the start, and native constraint attributes mirrored from the schema so the browser can
do something useful before JavaScript loads.

```html
<div class="field">
  <label for="shippingPostalCode"
    >Postal code <span class="required" aria-hidden="true">*</span></label
  >
  <input
    id="shippingPostalCode"
    name="shippingPostalCode"
    aria-describedby="shippingPostalCode-error"
    required
    data-mask="99999"
    type="text"
    pattern="^[0-9]{5}$"
    autocomplete="postal-code"
  />
  <p class="error" id="shippingPostalCode-error" role="alert" hidden></p>
</div>
```

Conditionally required fields deliberately do **not** get the native `required` attribute — the
browser cannot evaluate "required when billing differs from shipping". They carry
`data-required-when="when billing same as shipping is false"` instead, and the Zod schema remains
authoritative.

## CLI reference

```
schema-to-validator <schema.json> [options]
```

| Option                   | Effect                                                                       |
| ------------------------ | ---------------------------------------------------------------------------- |
| `-t, --target <name>`    | Target to emit; repeatable, comma-separated, or `all`. Default `zod`.        |
| `-o, --out <dir>`        | Output directory, created if missing. Default `.`                            |
| `--stdout`               | Print files to stdout with a `// ===== filename =====` banner instead        |
| `--name <Name>`          | Base name for symbols and files; defaults to `title`, else the input filename |
| `--schema-import <spec>` | Module specifier the framework adapters import the Zod module from           |
| `--dry-run`              | Report what would be written, write nothing                                  |
| `--list-targets`         | List targets and their implied dependencies                                  |
| `--quiet`                | Suppress warnings and the summary line                                       |
| `-h, --help`             | Full usage                                                                   |
| `-v, --version`          | Version                                                                      |

Requesting `react` or `vue` also emits `zod`, because the adapters import it. Exit code is 1 for an
invalid schema, unreadable input, or a bad argument, with a diagnostic carrying an error code and a
JSON Pointer:

```
error [UNSUPPORTED_CONDITION] at #/allOf/0/if/properties/a: #/allOf/0/if/properties/a must test
`const`, `enum`, or `not.const`. Richer conditions cannot be compiled to a client-side predicate.
```

## Library API

```js
import { compile, emit, generate, DependencyGraph, SchemaCompileError } from './src/index.js';

const ir = compile(schema, { name: 'Signup' });
const files = await emit(ir, { targets: ['zod', 'react'], schemaImport: '@app/validation/signup' });
// [{ target, filename, language, contents }, ...]

const { ir, files } = await generate(schema, { targets: ['all'] });  // compile + emit
```

`compile` throws `SchemaCompileError` with `.code`, `.pointer`, `.details` and a `.format()` helper
for CLI-style rendering. `emit` is async because output is formatted with Prettier.

## How it works

1. **Validate** the input against the JSON Schema 2020-12 metaschema with Ajv, then compile it with
   Ajv too. This turns malformed input (`required: "email"`, a dangling `$ref`) into a precise
   message instead of a confusing crash three stages later.
2. **Compile** properties into fields, and `dependentRequired` / `if`-`then`-`else` / `x-form` into
   rules and graph edges.
3. **Sort** the graph with Kahn's algorithm, deterministically. A non-DAG raises
   `CYCLIC_DEPENDENCY` with the concrete cycle path, found by a DFS colouring pass.
4. **Emit** each target from the IR and format it with Prettier, which doubles as a syntax check —
   if an emitter produces invalid code, formatting fails loudly rather than writing it to disk.

## Limitations

Deliberately unsupported, because these do not have a faithful client-side translation:

- **`$ref`, `$defs`, remote references.** Dereference the schema first (`json-schema-ref-parser` or
  similar). A `$ref` in a property is rejected rather than silently ignored.
- **Nested objects and arrays of objects.** Only flat forms — a property may be a string, number,
  integer, boolean, or an array of scalars. `type: "object"` inside `properties` is rejected.
- **`anyOf` / `oneOf` / `not` at the root, and `dependentSchemas`.** Ignored with a warning. Express
  the requirement as `allOf` with `if`/`then` instead.
- **Rich `if` conditions.** An `if` may test `const`, `enum`, `not.const`, or property presence via
  `required`. Anything else (`minLength` inside an `if`, nested combinators) is rejected rather than
  approximated.
- **Conditional constraints.** Only the `required` list of a conditional branch is compiled. A
  `then.properties` block that tightens `minLength` is reported as a warning and skipped.
- **Mutual dependencies.** "Both or neither" written as two `dependentRequired` entries is a cycle
  and is rejected; see above for the one-directional form.
- **Formats.** `email`, `uri`/`url`, `uuid`, `date` and `date-time` become real checks. Other
  `format` values are carried into the IR and used for input-type inference, but are not enforced.
- **Numeric coercion.** Number fields use `z.coerce.number()`, since DOM inputs report strings. An
  empty string coerces to `0` rather than failing; clear the value to `undefined` if that matters.
- **Zod v4.** Output targets Zod v3 (`z.ZodIssueCode.custom`, `superRefine`, `invalid_type_error`).

## Tests

```bash
npm test
```

Five suites, all `node:test`:

- `compile.test.js` — IR shape, `x-form` parsing, every rejection path and its error code.
- `graph.test.js` — topological order, determinism, transitive closure, cycle detection.
- `emitters.test.js` — the committed `examples/*/generated/` trees are the snapshots; the test
  regenerates and compares, then runs `node --check` over every emitted JavaScript file. Run
  `npm run build:examples` after an intentional codegen change.
- `execution.test.js` — the important one. It emits a Zod module to disk, imports it as a real ES
  module, and asserts it accepts and rejects concrete payloads: password mismatch, conditional
  billing fields, the US-requires-a-state branch, array bounds, defaults, masks, and the async
  validator's abort behaviour.
- `cli.test.js` — flags, file writing, exit codes, and the text of the diagnostics.

## Further reading

Background on the patterns this tool generates:

- [Cross-field dependency logic](https://www.client-side-form.com/validation-logic-schema-integration/cross-field-dependency-logic/)
- [How to validate dependent fields with Zod](https://www.client-side-form.com/validation-logic-schema-integration/integrating-zod-for-schema-validation/how-to-validate-dependent-fields-with-zod/)
- [Cancelling stale async validation with AbortController](https://www.client-side-form.com/validation-logic-schema-integration/asynchronous-validation-strategies/cancelling-stale-async-validation-with-abortcontroller/)
- [Wiring aria-describedby for multiple errors](https://www.client-side-form.com/accessibility-and-error-ux/aria-live-regions-for-form-errors/wiring-aria-describedby-for-multiple-errors/)
- [aria-invalid timing and announcements](https://www.client-side-form.com/accessibility-and-error-ux/aria-live-regions-for-form-errors/aria-invalid-timing-and-announcements/)
- [Moving focus to the first invalid field](https://www.client-side-form.com/accessibility-and-error-ux/focus-management-after-validation/moving-focus-to-first-invalid-field/)

## License

MIT. Copyright (c) 2026 client-side-form.com. See [LICENSE](LICENSE).
