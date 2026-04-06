/** OpenTelemetry instrumentation for mysql2 via Node.js diagnostic channels. */
export { MySQL2Instrumentation } from "./instrumentation.js";
export type {
  /** Configuration options for {@link MySQL2Instrumentation}. */
  MySQL2InstrumentationConfig,
  /** Information passed to the {@link MySQL2InstrumentationConfig.requestHook | requestHook} on query/execute start. */
  QueryRequestInfo,
  /** Information passed to the {@link MySQL2InstrumentationConfig.responseHook | responseHook} on query/execute completion. */
  QueryResponseInfo,
} from "./types.js";
/** The instrumentation scope name, equal to the npm package name. */
export { INSTRUMENTATION_NAME } from "./constants.js";
