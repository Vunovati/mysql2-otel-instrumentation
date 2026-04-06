import type { Span } from "@opentelemetry/api";
import type { InstrumentationConfig } from "@opentelemetry/instrumentation";

// --- Diagnostic channel message types (from mysql2 >=3.20.0) ---

export interface ConnectionInfo {
  database: string;
  serverAddress: string;
  serverPort: number | undefined;
}

export interface StatementStartMessage extends ConnectionInfo {
  query: string;
  values: unknown;
}

export interface StatementAsyncEndMessage extends StatementStartMessage {
  result?: unknown;
  error?: Error;
}

// Query and Execute share the same shape
export type QueryStartMessage = StatementStartMessage;
export type QueryAsyncEndMessage = StatementAsyncEndMessage;
export type ExecuteStartMessage = StatementStartMessage;
export type ExecuteAsyncEndMessage = StatementAsyncEndMessage;

export interface ConnectStartMessage extends ConnectionInfo {
  user: string;
}

export interface ConnectAsyncEndMessage extends ConnectStartMessage {
  result?: unknown;
  error?: Error;
}

export type PoolConnectStartMessage = ConnectionInfo;

export interface PoolConnectAsyncEndMessage extends PoolConnectStartMessage {
  result?: unknown;
  error?: Error;
}

// --- Hook info types ---

/**
 * Information available in the {@link MySQL2InstrumentationConfig.requestHook | requestHook}
 * when a query or execute operation starts.
 */
export type QueryRequestInfo = StatementStartMessage;

/**
 * Information available in the {@link MySQL2InstrumentationConfig.responseHook | responseHook}
 * when a query or execute operation completes.
 */
export interface QueryResponseInfo {
  /** The result rows or result info object returned by mysql2. */
  queryResults: unknown;
}

// --- Config ---

export interface MySQL2InstrumentationConfig extends InstrumentationConfig {
  /** Hook called on query/execute start to add custom attributes. */
  requestHook?(span: Span, info: QueryRequestInfo): void;
  /** Hook called on query/execute completion to add custom attributes. */
  responseHook?(span: Span, info: QueryResponseInfo): void;
  /** If true, mask the SQL statement before setting db.query.text. Default: false. */
  maskStatement?: boolean;
  /** Custom masking function. Default replaces numbers and quoted strings with '?'. */
  maskStatementHook?(query: string): string;
  /** Record exceptions on error spans. Default: true. */
  recordExceptions?: boolean;
  /** If false, skip emitting metrics entirely. Default: true. */
  metrics?: boolean;
}
