/**
 * `@opendesignai/contracts/testing`: contract tests a product runs in its own repository.
 *
 * - `createFakeHost()` — an in-memory shell that implements every v1 capability and records
 *   every call.
 * - `checkProduct()` — mounts a product into the fake shell and reports whether it honours
 *   the contract. Framework-agnostic; it needs a DOM (happy-dom, jsdom or a browser).
 */
export {
  assertContract,
  checkProduct,
  formatReport,
  type CheckId,
  type CheckProductOptions,
  type CheckResult,
  type ContractReport,
  type ExerciseContext,
  type RuntimeCheckId,
  type RuntimeCheckResult,
} from "./check-product.ts";
export { findGlobalSelectors, isGlobalSelector, scanCss } from "./css-scan.ts";
export { defaultFakeHostState, type FakeHostState } from "./fake-capabilities.ts";
export {
  createFakeHost,
  requestFakeLeave,
  type FakeHost,
  type FakeHostOptions,
} from "./fake-host.ts";
export { HOST_OWNED_ATTRIBUTE, type GlobalEffects } from "./global-effects.ts";
export { checkHost, type HostCheckOptions, type HostCheckReport } from "./check-host.ts";
