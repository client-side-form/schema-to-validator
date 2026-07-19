#!/usr/bin/env node
/**
 * Regenerate every `examples/<name>/generated/` directory from its schema.
 * The emitter tests compare fresh output against these files, so they double as
 * the project's snapshots: run this after any intentional codegen change.
 */
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/compile.js';
import { emit, TARGET_NAMES } from '../src/emitters/index.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const examplesDir = join(root, 'examples');

export async function buildExamples({ write = true } = {}) {
  const entries = await readdir(examplesDir, { withFileTypes: true });
  const results = [];

  for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const schemaPath = join(examplesDir, entry.name, 'schema.json');
    const schema = JSON.parse(await readFile(schemaPath, 'utf8'));
    const ir = compile(schema);
    const files = await emit(ir, { targets: [...TARGET_NAMES] });
    const outDir = join(examplesDir, entry.name, 'generated');

    if (write) {
      await mkdir(outDir, { recursive: true });
      for (const file of files) await writeFile(join(outDir, file.filename), file.contents, 'utf8');
    }
    results.push({ example: entry.name, outDir, ir, files });
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = await buildExamples();
  for (const { example, files, ir } of results) {
    process.stdout.write(
      `${example}: ${files.length} files, ${ir.fields.length} fields, ${ir.rules.length} cross-field rules\n`,
    );
  }
}
