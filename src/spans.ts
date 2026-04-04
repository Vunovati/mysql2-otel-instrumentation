import { SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import type { TracingChannelSubscribers } from "node:diagnostics_channel";
import {
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_SYSTEM_NAME,
  ATTR_DB_NAMESPACE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  DB_SYSTEM_NAME_VALUE_MYSQL,
} from "@opentelemetry/semantic-conventions";
import { INSTRUMENTATION_NAME } from "./constants.js";
import { defaultMaskingHook, getSpanName } from "./sanitizer.js";
import type {
  MySQL2InstrumentationConfig,
  ConnectionInfo,
  QueryStartMessage,
  ConnectStartMessage,
  PoolConnectStartMessage,
} from "./types.js";

const ATTR_DB_USER = "db.user";

export type DurationRecorder = (
  durationS: number,
  attributes: Record<string, string | number>
) => void;

interface SpanInfo {
  span: Span;
  startHrTime: [number, number];
  baseAttrs: Record<string, string | number>;
}

function hrtimeDurationS(startHrTime: [number, number]): number {
  const [s, ns] = process.hrtime(startHrTime);
  return s + ns / 1e9;
}

function isError(value: unknown): value is Error {
  return value instanceof Error;
}

function getQueryText(
  query: string,
  config: MySQL2InstrumentationConfig
): string {
  if (!config.maskStatement) return query;
  try {
    const hook = config.maskStatementHook ?? defaultMaskingHook;
    return hook(query);
  } catch {
    return query;
  }
}

function baseAttributes(msg: ConnectionInfo): Record<string, string | number> {
  const attrs: Record<string, string | number> = {
    [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_NAME_VALUE_MYSQL,
    [ATTR_SERVER_ADDRESS]: msg.serverAddress,
  };
  if (msg.database) {
    attrs[ATTR_DB_NAMESPACE] = msg.database;
  }
  if (msg.serverPort != null) {
    attrs[ATTR_SERVER_PORT] = msg.serverPort;
  }
  return attrs;
}

function endSpanWithError(
  span: Span,
  error: Error,
  config: MySQL2InstrumentationConfig
): void {
  if (config.recordExceptions !== false) {
    span.recordException(error);
  }
  span.setStatus({
    code: SpanStatusCode.ERROR,
    message: error.message,
  });
}

const noop = (): void => {};

// Shared asyncEnd/error handlers that work for all subscriber types

function handleAsyncEnd<T extends object>(
  spans: WeakMap<T, SpanInfo>,
  message: T,
  recordDuration: DurationRecorder,
  beforeEnd?: (span: Span, message: T & { result?: unknown }) => void
): void {
  const info = spans.get(message);
  if (!info) return;
  spans.delete(message);

  const { span, startHrTime, baseAttrs } = info;

  if (beforeEnd) {
    beforeEnd(span, message);
  }

  recordDuration(hrtimeDurationS(startHrTime), baseAttrs);
  span.end();
}

function handleError<T extends object>(
  spans: WeakMap<T, SpanInfo>,
  message: T & { error?: unknown },
  getConfig: () => MySQL2InstrumentationConfig,
  recordDuration: DurationRecorder
): void {
  const info = spans.get(message);
  if (!info) return;
  spans.delete(message);

  const { span, startHrTime, baseAttrs } = info;

  if (isError(message.error)) {
    endSpanWithError(span, message.error, getConfig());
  }

  recordDuration(hrtimeDurationS(startHrTime), baseAttrs);
  span.end();
}

export function createQuerySubscriber(
  getConfig: () => MySQL2InstrumentationConfig,
  recordDuration: DurationRecorder
): TracingChannelSubscribers<QueryStartMessage> {
  const spans = new WeakMap<QueryStartMessage, SpanInfo>();
  const tracer = trace.getTracer(INSTRUMENTATION_NAME);

  return {
    start(message) {
      const config = getConfig();
      const queryText = getQueryText(message.query, config);
      const spanName = getSpanName(message.query);

      const attrs = baseAttributes(message);
      attrs[ATTR_DB_QUERY_TEXT] = queryText;

      const span = tracer.startSpan(spanName, {
        kind: SpanKind.CLIENT,
        attributes: attrs,
      });

      if (config.requestHook) {
        try {
          config.requestHook(span, {
            query: message.query,
            values: message.values,
            database: message.database,
            serverAddress: message.serverAddress,
            serverPort: message.serverPort,
          });
        } catch {
          // hook errors must not break instrumentation
        }
      }

      spans.set(message, {
        span,
        startHrTime: process.hrtime(),
        baseAttrs: attrs,
      });
    },

    end: noop,
    asyncStart: noop,

    asyncEnd(message) {
      handleAsyncEnd(spans, message, recordDuration, (span, m) => {
        const config = getConfig();
        if (config.responseHook) {
          try {
            config.responseHook(span, { queryResults: m.result });
          } catch {
            // hook errors must not break instrumentation
          }
        }
      });
    },

    error(message) {
      handleError(spans, message, getConfig, recordDuration);
    },
  };
}

export function createConnectSubscriber(
  getConfig: () => MySQL2InstrumentationConfig,
  recordDuration: DurationRecorder
): TracingChannelSubscribers<ConnectStartMessage> {
  const spans = new WeakMap<ConnectStartMessage, SpanInfo>();
  const tracer = trace.getTracer(INSTRUMENTATION_NAME);

  return {
    start(message) {
      const attrs = baseAttributes(message);
      if (message.user) {
        attrs[ATTR_DB_USER] = message.user;
      }

      const span = tracer.startSpan("mysql.connect", {
        kind: SpanKind.CLIENT,
        attributes: attrs,
      });

      spans.set(message, {
        span,
        startHrTime: process.hrtime(),
        baseAttrs: attrs,
      });
    },

    end: noop,
    asyncStart: noop,

    asyncEnd(message) {
      handleAsyncEnd(spans, message, recordDuration);
    },

    error(message) {
      handleError(spans, message, getConfig, recordDuration);
    },
  };
}

export function createPoolConnectSubscriber(
  getConfig: () => MySQL2InstrumentationConfig,
  recordDuration: DurationRecorder
): TracingChannelSubscribers<PoolConnectStartMessage> {
  const spans = new WeakMap<PoolConnectStartMessage, SpanInfo>();
  const tracer = trace.getTracer(INSTRUMENTATION_NAME);

  return {
    start(message) {
      const attrs = baseAttributes(message);

      const span = tracer.startSpan("mysql.pool.connect", {
        kind: SpanKind.CLIENT,
        attributes: attrs,
      });

      spans.set(message, {
        span,
        startHrTime: process.hrtime(),
        baseAttrs: attrs,
      });
    },

    end: noop,
    asyncStart: noop,

    asyncEnd(message) {
      handleAsyncEnd(spans, message, recordDuration);
    },

    error(message) {
      handleError(spans, message, getConfig, recordDuration);
    },
  };
}
