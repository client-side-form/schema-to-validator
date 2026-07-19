import prettier from 'prettier';

const OPTIONS = {
  singleQuote: true,
  printWidth: 100,
  semi: true,
  trailingComma: 'all',
};

/**
 * Run emitted source through Prettier so output is stable and diff-friendly.
 * A formatting failure means we emitted a syntax error, so it is surfaced
 * rather than swallowed.
 *
 * @param {string} source
 * @param {'babel'|'html'} parser
 */
export async function format(source, parser) {
  try {
    return await prettier.format(source, { ...OPTIONS, parser });
  } catch (err) {
    const e = new Error(`Generated ${parser} output failed to parse: ${err.message}`);
    e.cause = err;
    throw e;
  }
}
