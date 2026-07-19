import { kebabCase } from '../naming.js';

/**
 * Empty-but-controlled initial values. Controlled inputs must never start as
 * `undefined` or React/Vue will flip them from uncontrolled to controlled on the
 * first keystroke and warn.
 */
export function initialValues(ir) {
  const out = {};
  for (const field of ir.fields) {
    if (field.default !== undefined) out[field.name] = field.default;
    else if (field.type === 'boolean') out[field.name] = false;
    else if (field.type === 'array') out[field.name] = [];
    else if (field.type === 'number' || field.type === 'integer') out[field.name] = '';
    else out[field.name] = '';
  }
  return out;
}

/** Module specifier the framework adapters use to import the generated schema. */
export function schemaImportPath(ir, options = {}) {
  return options.schemaImport ?? `./${kebabCase(ir.name)}.schema.js`;
}

/** Fields that carry an `x-form.async` spec. */
export function asyncFieldNames(ir) {
  return ir.fields.filter((f) => f.async).map((f) => f.name);
}

/** Longest debounce declared, used as the default flush window. */
export function maxDebounce(ir) {
  const values = ir.fields.filter((f) => f.async).map((f) => f.async.debounceMs);
  return values.length ? Math.max(...values) : 0;
}
