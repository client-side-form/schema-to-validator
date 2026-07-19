/**
 * Documentation URLs used in generated-code header comments.
 *
 * One link per emitted concept — not per line. Each key names a pattern the
 * generated code implements, and points at the page that explains it.
 */

const BASE = 'https://www.client-side-form.com';

export const DOCS = {
  zodSchema: `${BASE}/validation-logic-schema-integration/integrating-zod-for-schema-validation/`,
  crossField: `${BASE}/validation-logic-schema-integration/cross-field-dependency-logic/`,
  dependentFields: `${BASE}/validation-logic-schema-integration/integrating-zod-for-schema-validation/how-to-validate-dependent-fields-with-zod/`,
  passwordConfirm: `${BASE}/validation-logic-schema-integration/cross-field-dependency-logic/password-confirmation-validation-pattern/`,
  asyncValidation: `${BASE}/validation-logic-schema-integration/asynchronous-validation-strategies/`,
  abortController: `${BASE}/validation-logic-schema-integration/asynchronous-validation-strategies/cancelling-stale-async-validation-with-abortcontroller/`,
  debounce: `${BASE}/validation-logic-schema-integration/synchronous-validation-patterns/debouncing-validation-triggers-in-react/`,
  reactHook: `${BASE}/framework-adapters-custom-hooks/react-form-hook-architecture/`,
  useFormField: `${BASE}/framework-adapters-custom-hooks/react-form-hook-architecture/building-a-custom-useformfield-hook/`,
  vueAdapter: `${BASE}/framework-adapters-custom-hooks/vue-composition-api-form-adapters/`,
  describedby: `${BASE}/accessibility-and-error-ux/aria-live-regions-for-form-errors/wiring-aria-describedby-for-multiple-errors/`,
  ariaInvalid: `${BASE}/accessibility-and-error-ux/aria-live-regions-for-form-errors/aria-invalid-timing-and-announcements/`,
  liveRegions: `${BASE}/accessibility-and-error-ux/aria-live-regions-for-form-errors/`,
  focusFirstInvalid: `${BASE}/accessibility-and-error-ux/focus-management-after-validation/moving-focus-to-first-invalid-field/`,
  errorMapping: `${BASE}/form-state-fundamentals-architecture/error-state-mapping-patterns/mapping-validation-errors-to-ui-components/`,
  lifecycle: `${BASE}/form-state-fundamentals-architecture/form-validation-lifecycle/`,
};

export { BASE as SITE_BASE };
