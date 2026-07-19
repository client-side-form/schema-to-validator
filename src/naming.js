/** Split an arbitrary identifier-ish string into lowercase words. */
function words(input) {
  return String(input)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function pascalCase(input) {
  return words(input)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
}

export function camelCase(input) {
  const p = pascalCase(input);
  return p ? p[0].toLowerCase() + p.slice(1) : p;
}

export function kebabCase(input) {
  return words(input).join('-');
}

/** Human-facing default label for a field name: `postalCode` -> `Postal code`. */
export function humanize(input) {
  const w = words(input);
  if (w.length === 0) return String(input);
  return w[0][0].toUpperCase() + w[0].slice(1) + (w.length > 1 ? ' ' + w.slice(1).join(' ') : '');
}

/** `true` when the name can be written as a bare JS object key / dot access. */
export function isSafeIdentifier(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/** Property access expression for a field on `data`, quoting when necessary. */
export function accessor(objectExpr, name) {
  return isSafeIdentifier(name) ? `${objectExpr}.${name}` : `${objectExpr}[${JSON.stringify(name)}]`;
}
