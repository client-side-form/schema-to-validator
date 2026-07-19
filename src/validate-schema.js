import Ajv2020Module from 'ajv/dist/2020.js';
import { SchemaCompileError } from './errors.js';

const Ajv2020 = Ajv2020Module.default ?? Ajv2020Module;

/**
 * Check the input against the JSON Schema 2020-12 metaschema, then compile it.
 *
 * The metaschema pass catches malformed keywords (`required: "email"` instead of
 * `["email"]`, `minLength: "3"`, and so on) before we try to read them as an IR,
 * which turns a confusing downstream crash into a precise diagnostic.
 *
 * @param {unknown} schema
 * @returns {import('ajv').ValidateFunction} a compiled validator for the schema
 */
export function assertValidJsonSchema(schema) {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new SchemaCompileError(
      'NOT_AN_OBJECT',
      'The root of the schema must be a JSON object.',
      { pointer: '#' },
    );
  }

  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  // `x-form` is our extension vocabulary; declare it so Ajv treats it as data,
  // not as an unknown keyword to be ignored silently.
  ajv.addKeyword({ keyword: 'x-form', valid: true });

  if (!ajv.validateSchema(schema)) {
    throw new SchemaCompileError(
      'INVALID_JSON_SCHEMA',
      'Input is not a valid JSON Schema 2020-12 document.',
      {
        pointer: '#',
        details: (ajv.errors ?? []).map(
          (e) => `${e.instancePath || '#'} ${e.message}${e.params ? ` (${JSON.stringify(e.params)})` : ''}`,
        ),
      },
    );
  }

  try {
    return ajv.compile(schema);
  } catch (err) {
    throw new SchemaCompileError('UNCOMPILABLE_SCHEMA', `Ajv could not compile the schema: ${err.message}`, {
      pointer: '#',
    });
  }
}
