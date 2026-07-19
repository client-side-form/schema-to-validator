#!/usr/bin/env node
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, extname, resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { compile } from '../src/index.js';
import { emit, TARGETS, TARGET_NAMES } from '../src/emitters/index.js';
import { SchemaCompileError } from '../src/errors.js';

const HELP = `schema-to-validator — compile a JSON Schema into client-side form validation code

Usage
  schema-to-validator <schema.json> [options]

Options
  -t, --target <name>    Target to emit; repeatable. Use "all" for every target.
                         Default: zod. Framework targets pull in "zod" automatically.
  -o, --out <dir>        Directory to write generated files into. Default: current directory.
      --stdout           Print generated files to stdout instead of writing them.
      --name <Name>      Base name for generated symbols and files.
                         Default: the schema "title", else the input file name.
      --schema-import <specifier>
                         Module specifier the framework adapters use to import the
                         generated Zod module. Default: ./<name>.schema.js
      --dry-run          Report what would be written, without writing anything.
      --list-targets     List available targets and exit.
      --quiet            Suppress the summary written to stderr.
  -h, --help             Show this help.
  -v, --version          Show the version.

Targets
${TARGET_NAMES.map((n) => `  ${n.padEnd(6)} ${TARGETS[n].description}`).join('\n')}

Examples
  schema-to-validator examples/signup/schema.json --target react --out src/
  schema-to-validator examples/signup/schema.json --target all --out generated/
  schema-to-validator examples/signup/schema.json --stdout --target zod
  schema-to-validator examples/checkout/schema.json --target vue --name Checkout --dry-run

Exit codes
  0  success
  1  invalid schema, unreadable input, or a bad argument
`;

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        target: { type: 'string', short: 't', multiple: true },
        out: { type: 'string', short: 'o' },
        stdout: { type: 'boolean', default: false },
        name: { type: 'string' },
        'schema-import': { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        'list-targets': { type: 'boolean', default: false },
        quiet: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`error: ${err.message}\n\nRun with --help for usage.\n`);
    return 1;
  }

  const { values, positionals } = parsed;

  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }
  if (values['list-targets']) {
    for (const name of TARGET_NAMES) {
      const requires = TARGETS[name].requires;
      const note = requires.length ? ` (also emits: ${requires.join(', ')})` : '';
      process.stdout.write(`${name.padEnd(6)} ${TARGETS[name].description}${note}\n`);
    }
    return 0;
  }

  if (positionals.length === 0) {
    process.stderr.write('error: no schema file given.\n\nRun with --help for usage.\n');
    return 1;
  }
  if (positionals.length > 1) {
    process.stderr.write(`error: expected one schema file, got ${positionals.length}.\n`);
    return 1;
  }

  const inputPath = resolve(positionals[0]);
  let raw;
  try {
    raw = await readFile(inputPath, 'utf8');
  } catch (err) {
    process.stderr.write(`error: cannot read ${inputPath}: ${err.message}\n`);
    return 1;
  }

  let schema;
  try {
    schema = JSON.parse(raw);
  } catch (err) {
    process.stderr.write(`error: ${inputPath} is not valid JSON: ${err.message}\n`);
    return 1;
  }

  const requested = (values.target ?? ['zod']).flatMap((t) => t.split(',')).map((t) => t.trim());
  const targets = requested.includes('all') ? [...TARGET_NAMES] : requested;
  const unknown = targets.filter((t) => !TARGETS[t]);
  if (unknown.length > 0) {
    process.stderr.write(
      `error: unknown target${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}.\n` +
        `Known targets: ${TARGET_NAMES.join(', ')} (or "all").\n`,
    );
    return 1;
  }

  const name = values.name ?? schema.title ?? basename(inputPath, extname(inputPath));

  let ir;
  let files;
  try {
    ir = compile(schema, { name });
    files = await emit(ir, { targets, schemaImport: values['schema-import'] });
  } catch (err) {
    if (err instanceof SchemaCompileError) {
      process.stderr.write(`${err.format()}\n`);
      return 1;
    }
    throw err;
  }

  if (!values.quiet) {
    for (const warning of ir.warnings) process.stderr.write(`warning: ${warning}\n`);
  }

  if (values.stdout) {
    for (const file of files) {
      process.stdout.write(`// ===== ${file.filename} =====\n`);
      process.stdout.write(file.contents);
      if (!file.contents.endsWith('\n')) process.stdout.write('\n');
    }
    return 0;
  }

  const outDir = resolve(values.out ?? '.');
  if (values['dry-run']) {
    for (const file of files) {
      const bytes = Buffer.byteLength(file.contents, 'utf8');
      process.stdout.write(`would write ${join(outDir, file.filename)} (${file.target}, ${bytes} bytes)\n`);
    }
    return 0;
  }

  await mkdir(outDir, { recursive: true });
  for (const file of files) {
    await writeFile(join(outDir, file.filename), file.contents, 'utf8');
    process.stdout.write(`wrote ${join(outDir, file.filename)}\n`);
  }

  if (!values.quiet) {
    const ruleCount = ir.rules.length;
    process.stderr.write(
      `${ir.fields.length} field${ir.fields.length === 1 ? '' : 's'}, ` +
        `${ruleCount} cross-field rule${ruleCount === 1 ? '' : 's'}, ` +
        `validation order: ${ir.order.join(' -> ')}\n`,
    );
  }
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`error: ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  });
