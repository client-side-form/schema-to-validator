import { SchemaCompileError } from './errors.js';
import { DependencyGraph } from './graph.js';
import { assertValidJsonSchema } from './validate-schema.js';
import { humanize, pascalCase } from './naming.js';

/**
 * @typedef {object} Condition
 * @property {'present'|'const'|'enum'|'not'|'and'} kind
 * @property {string} [field]
 * @property {unknown} [value]
 * @property {unknown[]} [values]
 * @property {Condition} [condition]
 * @property {Condition[]} [conditions]
 */

/**
 * @typedef {object} Rule
 * @property {'requiredIf'|'equals'|'greaterThan'} kind
 * @property {string} target      field the error is reported on
 * @property {string} [other]     the other field, for comparison rules
 * @property {Condition} [when]
 * @property {string} message
 * @property {string} source      which schema keyword produced this rule
 */

const SUPPORTED_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array']);

const FORMAT_TO_INPUT_TYPE = {
  email: 'email',
  uri: 'url',
  url: 'url',
  hostname: 'url',
  date: 'date',
  'date-time': 'datetime-local',
  time: 'time',
  tel: 'tel',
  password: 'password',
};

const CONSTRAINT_KEYS = [
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
];

/**
 * Compile a JSON Schema document into the intermediate representation every
 * emitter consumes.
 *
 * @param {object} schema a JSON Schema 2020-12 object-typed document
 * @param {{ name?: string }} [options]
 * @returns {object} the IR
 */
export function compile(schema, options = {}) {
  assertValidJsonSchema(schema);

  if (schema.type !== undefined && schema.type !== 'object') {
    throw new SchemaCompileError(
      'ROOT_NOT_OBJECT',
      `The root schema must describe an object (got type "${schema.type}"). A form maps to a set of named fields.`,
      { pointer: '#/type' },
    );
  }
  const properties = schema.properties;
  if (!properties || typeof properties !== 'object' || Object.keys(properties).length === 0) {
    throw new SchemaCompileError(
      'NO_PROPERTIES',
      'The root schema has no `properties`. There is nothing to generate a form from.',
      { pointer: '#/properties' },
    );
  }

  const warnings = [];
  const requiredSet = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const name of requiredSet) {
    if (!(name in properties)) {
      throw new SchemaCompileError(
        'UNKNOWN_REQUIRED_FIELD',
        `"${name}" is listed in \`required\` but has no entry in \`properties\`.`,
        { pointer: '#/required' },
      );
    }
  }

  const fields = Object.entries(properties).map(([name, prop]) =>
    compileField(name, prop, requiredSet.has(name), warnings),
  );
  const fieldNames = new Set(fields.map((f) => f.name));

  const rules = [];
  const graph = new DependencyGraph(fields.map((f) => f.name));

  collectDependentRequired(schema, fieldNames, rules, warnings);
  collectConditionals(schema, fieldNames, rules, warnings);
  collectExtensionRules(fields, fieldNames, rules, warnings);

  for (const rule of rules) {
    for (const dep of conditionFields(rule)) graph.addEdge(dep, rule.target);
  }
  // `x-form.dependsOn` adds pure revalidation edges with no rule attached.
  for (const field of fields) {
    for (const dep of field.dependsOn) {
      if (!fieldNames.has(dep)) {
        throw new SchemaCompileError(
          'UNKNOWN_DEPENDENCY',
          `Field "${field.name}" declares x-form.dependsOn "${dep}", which is not a property of the schema.`,
          { pointer: `#/properties/${field.name}/x-form/dependsOn` },
        );
      }
      graph.addEdge(dep, field.name);
    }
  }

  // Throws SchemaCompileError('CYCLIC_DEPENDENCY') when the graph is not a DAG.
  const order = graph.topologicalOrder();

  const conditionallyRequired = new Set(
    rules.filter((r) => r.kind === 'requiredIf').map((r) => r.target),
  );
  for (const field of fields) {
    field.conditionallyRequired = conditionallyRequired.has(field.name);
  }

  const name = pascalCase(options.name || schema.title || 'Form');

  return {
    name,
    title: schema.title ?? humanize(name),
    description: schema.description ?? '',
    fields,
    rules,
    graph,
    dependencyGraph: graph.toObject(),
    order,
    warnings,
  };
}

/** @returns {string[]} every field a rule reads, i.e. its incoming edges. */
function conditionFields(rule) {
  const out = new Set();
  if (rule.other) out.add(rule.other);
  const walk = (c) => {
    if (!c) return;
    if (c.field) out.add(c.field);
    if (c.condition) walk(c.condition);
    for (const sub of c.conditions ?? []) walk(sub);
  };
  walk(rule.when);
  out.delete(rule.target);
  return [...out];
}

function compileField(name, prop, required, warnings) {
  const pointer = `#/properties/${name}`;
  if (typeof prop !== 'object' || prop === null || Array.isArray(prop)) {
    throw new SchemaCompileError('INVALID_PROPERTY', `Property "${name}" must be a schema object.`, { pointer });
  }
  if (prop.$ref) {
    throw new SchemaCompileError(
      'UNSUPPORTED_REF',
      `Property "${name}" uses $ref. Dereference the schema before compiling it — this tool does not resolve remote or local references.`,
      { pointer: `${pointer}/$ref` },
    );
  }

  let type = prop.type;
  if (Array.isArray(type)) {
    const concrete = type.filter((t) => t !== 'null');
    if (concrete.length !== 1) {
      throw new SchemaCompileError(
        'UNSUPPORTED_UNION',
        `Property "${name}" has a union type [${type.join(', ')}]. Only a single type, optionally with "null", is supported.`,
        { pointer: `${pointer}/type` },
      );
    }
    type = concrete[0];
  }
  if (type === undefined) {
    type = Array.isArray(prop.enum) ? typeof prop.enum[0] : 'string';
    warnings.push(`property "${name}" has no \`type\`; inferred "${type}".`);
  }
  if (!SUPPORTED_TYPES.has(type)) {
    throw new SchemaCompileError(
      'UNSUPPORTED_TYPE',
      `Property "${name}" has unsupported type "${type}". Supported: ${[...SUPPORTED_TYPES].join(', ')}.`,
      { pointer: `${pointer}/type` },
    );
  }

  const ext = prop['x-form'] ?? {};
  if (typeof ext !== 'object' || ext === null || Array.isArray(ext)) {
    throw new SchemaCompileError('INVALID_X_FORM', `"x-form" on property "${name}" must be an object.`, {
      pointer: `${pointer}/x-form`,
    });
  }

  const constraints = {};
  for (const key of CONSTRAINT_KEYS) {
    if (prop[key] !== undefined) constraints[key] = prop[key];
  }
  if (Array.isArray(prop.enum)) constraints.enum = prop.enum;
  if (prop.const !== undefined) constraints.const = prop.const;

  let itemType = null;
  if (type === 'array') {
    const items = prop.items;
    if (items && typeof items === 'object' && !Array.isArray(items)) {
      itemType = Array.isArray(items.type) ? items.type[0] : (items.type ?? 'string');
      if (Array.isArray(items.enum)) constraints.itemEnum = items.enum;
    } else {
      itemType = 'string';
      warnings.push(`property "${name}" is an array without a single \`items\` schema; item type defaults to string.`);
    }
  }

  let asyncSpec = null;
  if (ext.async) {
    const { endpoint, debounceMs, message, method } = ext.async;
    if (typeof endpoint !== 'string' || endpoint.length === 0) {
      throw new SchemaCompileError(
        'INVALID_ASYNC',
        `x-form.async on "${name}" needs a non-empty string \`endpoint\`.`,
        { pointer: `${pointer}/x-form/async/endpoint` },
      );
    }
    asyncSpec = {
      endpoint,
      method: method ?? 'GET',
      debounceMs: Number.isFinite(debounceMs) ? debounceMs : 300,
      message: message ?? `${ext.label ?? humanize(name)} is not available.`,
    };
  }

  const dependsOn = Array.isArray(ext.dependsOn) ? [...ext.dependsOn] : [];

  return {
    name,
    label: ext.label ?? prop.title ?? humanize(name),
    description: ext.hint ?? prop.description ?? '',
    type,
    itemType,
    format: prop.format ?? null,
    inputType: resolveInputType(type, prop.format, ext, constraints),
    required,
    conditionallyRequired: false,
    constraints,
    default: prop.default,
    mask: typeof ext.mask === 'string' ? ext.mask : null,
    placeholder: ext.placeholder ?? null,
    errorMessages: ext.errorMessages ?? {},
    dependsOn,
    equalTo: ext.equalTo ?? null,
    greaterThan: ext.greaterThan ?? null,
    async: asyncSpec,
    widget: resolveWidget(type, constraints, ext),
  };
}

function resolveInputType(type, format, ext, constraints) {
  if (typeof ext.inputType === 'string') return ext.inputType;
  if (type === 'boolean') return 'checkbox';
  if (type === 'number' || type === 'integer') return 'number';
  if (format && FORMAT_TO_INPUT_TYPE[format]) return FORMAT_TO_INPUT_TYPE[format];
  if (constraints.enum) return 'select';
  return 'text';
}

function resolveWidget(type, constraints, ext) {
  if (typeof ext.widget === 'string') return ext.widget;
  if (type === 'boolean') return 'checkbox';
  if (type === 'array') return 'checkbox-group';
  if (constraints.enum) return 'select';
  return 'input';
}

function collectDependentRequired(schema, fieldNames, rules, warnings) {
  const dr = schema.dependentRequired;
  if (!dr) return;
  for (const [trigger, dependents] of Object.entries(dr)) {
    if (!fieldNames.has(trigger)) {
      throw new SchemaCompileError(
        'UNKNOWN_DEPENDENT_REQUIRED',
        `dependentRequired names "${trigger}", which is not a property of the schema.`,
        { pointer: '#/dependentRequired' },
      );
    }
    for (const dependent of dependents) {
      if (!fieldNames.has(dependent)) {
        throw new SchemaCompileError(
          'UNKNOWN_DEPENDENT_REQUIRED',
          `dependentRequired["${trigger}"] names "${dependent}", which is not a property of the schema.`,
          { pointer: `#/dependentRequired/${trigger}` },
        );
      }
      rules.push({
        kind: 'requiredIf',
        target: dependent,
        when: { kind: 'present', field: trigger },
        message: `Required when ${humanize(trigger).toLowerCase()} is filled in.`,
        source: `dependentRequired/${trigger}`,
      });
    }
  }
  if (schema.dependentSchemas) {
    warnings.push('`dependentSchemas` is not supported and was ignored; express it as allOf/if-then instead.');
  }
}

function collectConditionals(schema, fieldNames, rules, warnings) {
  const branches = [];
  if (schema.if) branches.push({ node: schema, pointer: '#' });
  for (const [i, entry] of (schema.allOf ?? []).entries()) {
    if (entry && typeof entry === 'object' && entry.if) branches.push({ node: entry, pointer: `#/allOf/${i}` });
    else if (entry && typeof entry === 'object' && Array.isArray(entry.required)) {
      warnings.push(`allOf[${i}] carries an unconditional \`required\`; merge it into the root \`required\` instead.`);
    }
  }
  if (schema.anyOf || schema.oneOf || schema.not) {
    warnings.push('`anyOf` / `oneOf` / `not` at the root are not supported and were ignored.');
  }

  for (const { node, pointer } of branches) {
    const condition = parseCondition(node.if, fieldNames, `${pointer}/if`);
    addBranchRules(node.then, condition, rules, fieldNames, `${pointer}/then`, warnings);
    if (node.else) {
      addBranchRules(
        node.else,
        { kind: 'not', condition },
        rules,
        fieldNames,
        `${pointer}/else`,
        warnings,
      );
    }
  }
}

function addBranchRules(branch, condition, rules, fieldNames, pointer, warnings) {
  if (!branch || typeof branch !== 'object') return;
  for (const target of branch.required ?? []) {
    if (!fieldNames.has(target)) {
      throw new SchemaCompileError(
        'UNKNOWN_CONDITIONAL_FIELD',
        `${pointer}/required names "${target}", which is not a property of the schema.`,
        { pointer },
      );
    }
    rules.push({
      kind: 'requiredIf',
      target,
      when: condition,
      message: `Required ${describeCondition(condition)}.`,
      source: pointer,
    });
  }
  if (branch.properties) {
    warnings.push(
      `${pointer}/properties tightens constraints conditionally; only the \`required\` list of a conditional branch is compiled.`,
    );
  }
}

/** Parse an `if` subschema into a Condition. */
function parseCondition(ifSchema, fieldNames, pointer) {
  if (!ifSchema || typeof ifSchema !== 'object') {
    throw new SchemaCompileError('INVALID_CONDITION', `${pointer} must be a schema object.`, { pointer });
  }
  const conditions = [];
  const props = ifSchema.properties ?? {};
  const requiredInIf = new Set(ifSchema.required ?? []);

  for (const [field, sub] of Object.entries(props)) {
    if (!fieldNames.has(field)) {
      throw new SchemaCompileError(
        'UNKNOWN_CONDITIONAL_FIELD',
        `${pointer} tests "${field}", which is not a property of the schema.`,
        { pointer },
      );
    }
    if (sub.const !== undefined) conditions.push({ kind: 'const', field, value: sub.const });
    else if (Array.isArray(sub.enum)) conditions.push({ kind: 'enum', field, values: sub.enum });
    else if (sub.not && sub.not.const !== undefined) {
      conditions.push({ kind: 'not', condition: { kind: 'const', field, value: sub.not.const } });
    } else {
      throw new SchemaCompileError(
        'UNSUPPORTED_CONDITION',
        `${pointer}/properties/${field} must test \`const\`, \`enum\`, or \`not.const\`. Richer conditions cannot be compiled to a client-side predicate.`,
        { pointer: `${pointer}/properties/${field}` },
      );
    }
    requiredInIf.delete(field);
  }

  for (const field of requiredInIf) {
    if (!fieldNames.has(field)) {
      throw new SchemaCompileError(
        'UNKNOWN_CONDITIONAL_FIELD',
        `${pointer}/required names "${field}", which is not a property of the schema.`,
        { pointer },
      );
    }
    conditions.push({ kind: 'present', field });
  }

  if (conditions.length === 0) {
    throw new SchemaCompileError(
      'EMPTY_CONDITION',
      `${pointer} does not test any property. An \`if\` with no testable properties always matches.`,
      { pointer },
    );
  }
  return conditions.length === 1 ? conditions[0] : { kind: 'and', conditions };
}

function collectExtensionRules(fields, fieldNames, rules, warnings) {
  for (const field of fields) {
    if (field.equalTo) {
      if (!fieldNames.has(field.equalTo)) {
        throw new SchemaCompileError(
          'UNKNOWN_DEPENDENCY',
          `Field "${field.name}" declares x-form.equalTo "${field.equalTo}", which is not a property of the schema.`,
          { pointer: `#/properties/${field.name}/x-form/equalTo` },
        );
      }
      rules.push({
        kind: 'equals',
        target: field.name,
        other: field.equalTo,
        message: field.errorMessages.equalTo ?? `Must match ${humanize(field.equalTo).toLowerCase()}.`,
        source: `#/properties/${field.name}/x-form/equalTo`,
      });
    }
    if (field.greaterThan) {
      if (!fieldNames.has(field.greaterThan)) {
        throw new SchemaCompileError(
          'UNKNOWN_DEPENDENCY',
          `Field "${field.name}" declares x-form.greaterThan "${field.greaterThan}", which is not a property of the schema.`,
          { pointer: `#/properties/${field.name}/x-form/greaterThan` },
        );
      }
      rules.push({
        kind: 'greaterThan',
        target: field.name,
        other: field.greaterThan,
        message:
          field.errorMessages.greaterThan ?? `Must be later than ${humanize(field.greaterThan).toLowerCase()}.`,
        source: `#/properties/${field.name}/x-form/greaterThan`,
      });
    }
  }
  if (warnings.length > 200) warnings.length = 200;
}

/** English rendering of a condition, used inside default error messages. */
export function describeCondition(condition) {
  switch (condition.kind) {
    case 'present':
      return `when ${humanize(condition.field).toLowerCase()} is filled in`;
    case 'const':
      return `when ${humanize(condition.field).toLowerCase()} is ${JSON.stringify(condition.value)}`;
    case 'enum':
      return `when ${humanize(condition.field).toLowerCase()} is one of ${condition.values.map((v) => JSON.stringify(v)).join(', ')}`;
    case 'not':
      return `unless ${describeCondition(condition.condition).replace(/^when /, '')}`;
    case 'and':
      return condition.conditions
        .map((c, i) => (i === 0 ? describeCondition(c) : describeCondition(c).replace(/^when /, '')))
        .join(' and ');
    default:
      return 'when its dependencies change';
  }
}
