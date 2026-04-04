import { PACKAGE_NAME } from "./version.js";

/**
 * Public-facing instrumentation scope name. Mirrors the npm package name
 * (sourced from the generated version.ts) per the OpenTelemetry contrib
 * convention.
 */
export const INSTRUMENTATION_NAME = PACKAGE_NAME;

export const CHANNEL_QUERY = "mysql2:query";
export const CHANNEL_EXECUTE = "mysql2:execute";
export const CHANNEL_CONNECT = "mysql2:connect";
export const CHANNEL_POOL_CONNECT = "mysql2:pool:connect";
