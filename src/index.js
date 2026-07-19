/**
 * schema-to-validator — turn a JSON Schema into client-side form validation code.
 *
 * The pipeline is two steps:
 *   compile(schema)  ->  IR   (fields + constraints + cross-field rules + graph)
 *   emit(ir, opts)   ->  files (zod / react / vue / html)
 *
 * Every emitter reads only the IR, so adding a target never means touching the
 * JSON Schema reader.
 */
export { compile, describeCondition } from './compile.js';
export { emit, TARGETS, TARGET_NAMES, resolveTargets } from './emitters/index.js';
export { DependencyGraph } from './graph.js';
export { SchemaCompileError } from './errors.js';
export { assertValidJsonSchema } from './validate-schema.js';
export { DOCS } from './docs.js';

import { compile } from './compile.js';
import { emit } from './emitters/index.js';

/**
 * Convenience wrapper: compile then emit in one call.
 * @param {object} schema
 * @param {{ name?: string, targets?: string[], schemaImport?: string }} [options]
 */
export async function generate(schema, options = {}) {
  const ir = compile(schema, options);
  const files = await emit(ir, options);
  return { ir, files };
}
