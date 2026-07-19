import { emitZod } from './zod.js';
import { emitReact } from './react.js';
import { emitVue } from './vue.js';
import { emitHtml } from './html.js';

/**
 * The emitter registry. `requires` records that the framework adapters import
 * the Zod module, so asking for `react` alone still needs the schema on disk.
 */
export const TARGETS = {
  zod: {
    description: 'Zod v3 schema with cross-field rules in a superRefine pass',
    emit: emitZod,
    requires: [],
  },
  react: {
    description: 'React hook (useXForm) built on the generated Zod schema',
    emit: emitReact,
    requires: ['zod'],
  },
  vue: {
    description: 'Vue 3 Composition API composable with identical semantics',
    emit: emitVue,
    requires: ['zod'],
  },
  html: {
    description: 'Accessible markup skeleton with native constraint attributes',
    emit: emitHtml,
    requires: [],
  },
};

export const TARGET_NAMES = Object.keys(TARGETS);

/**
 * Expand requested targets to include everything they depend on, preserving a
 * stable order (`zod` first, since the others import it).
 * @param {string[]} requested
 * @returns {string[]}
 */
export function resolveTargets(requested) {
  const wanted = new Set();
  for (const name of requested) {
    wanted.add(name);
    for (const dep of TARGETS[name].requires) wanted.add(dep);
  }
  return TARGET_NAMES.filter((name) => wanted.has(name));
}

/**
 * Run the emitters for an IR.
 * @param {object} ir
 * @param {{ targets?: string[], schemaImport?: string }} [options]
 * @returns {Promise<Array<{ target: string, filename: string, language: string, contents: string }>>}
 */
export async function emit(ir, options = {}) {
  const requested = options.targets ?? ['zod'];
  for (const name of requested) {
    if (!TARGETS[name]) {
      throw new Error(`Unknown target "${name}". Known targets: ${TARGET_NAMES.join(', ')}.`);
    }
  }
  const targets = resolveTargets(requested);
  const outputs = [];
  for (const name of targets) {
    outputs.push(await TARGETS[name].emit(ir, options));
  }
  return outputs;
}
