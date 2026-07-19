/**
 * Diagnostic error type. Every failure the compiler raises carries a machine
 * readable `code`, a human sentence, and (where it makes sense) a JSON Pointer
 * style `pointer` into the offending part of the input schema.
 */
export class SchemaCompileError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ pointer?: string, details?: string[] }} [extra]
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SchemaCompileError';
    this.code = code;
    this.pointer = extra.pointer ?? '';
    this.details = extra.details ?? [];
  }

  /** Multi-line rendering for CLI output. */
  format() {
    const head = `error [${this.code}]${this.pointer ? ` at ${this.pointer}` : ''}: ${this.message}`;
    if (this.details.length === 0) return head;
    return [head, ...this.details.map((d) => `  - ${d}`)].join('\n');
  }
}
