import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SpanKind, SpanStatusCode, metrics, trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { tracingChannel } from "node:diagnostics_channel";
import { MySQL2Instrumentation } from "../../src/instrumentation.js";
import type {
  StatementStartMessage,
  ConnectStartMessage,
  PoolConnectStartMessage,
} from "../../src/types.js";

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});

const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
const metricReader = new PeriodicExportingMetricReader({
  exporter: metricExporter,
  exportIntervalMillis: 60_000,
});
const meterProvider = new MeterProvider({ readers: [metricReader] });

before(() => {
  trace.setGlobalTracerProvider(provider);
  metrics.setGlobalMeterProvider(meterProvider);
});

after(async () => {
  await provider.shutdown();
  await metricReader.forceFlush();
  await meterProvider.shutdown();
  trace.disable();
  metrics.disable();
});

beforeEach(() => {
  exporter.reset();
  metricExporter.reset();
});

async function hasMetric(name: string): Promise<boolean> {
  await metricReader.forceFlush();
  const exported = metricExporter.getMetrics();
  for (const rm of exported) {
    for (const sm of rm.scopeMetrics) {
      for (const metric of sm.metrics) {
        if (metric.descriptor.name === name) return true;
      }
    }
  }
  return false;
}

function firstSpan(): ReadableSpan {
  const spans = exporter.getFinishedSpans();
  assert.ok(spans.length > 0, "expected at least one finished span");
  const span = spans[0];
  assert.ok(span);
  return span;
}

function simulateQuery(
  sql = "SELECT * FROM users",
  opts: { error?: Error } = {}
): void {
  const ch = tracingChannel<"mysql2:query", StatementStartMessage>(
    "mysql2:query"
  );
  const msg: StatementStartMessage = {
    query: sql,
    values: [],
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
  };

  if (opts.error) {
    const err = opts.error;
    ch.traceCallback(
      (cb: (e: Error | null) => void) => {
        cb(err);
      },
      0,
      msg,
      undefined,
      () => {}
    );
  } else {
    ch.traceCallback(
      (cb: (e: Error | null, result: unknown) => void) => {
        cb(null, [{ id: 1 }]);
      },
      0,
      msg,
      undefined,
      () => {}
    );
  }
}

function simulateExecute(sql = "SELECT * FROM users WHERE id = ?"): void {
  const ch = tracingChannel<"mysql2:execute", StatementStartMessage>(
    "mysql2:execute"
  );
  const msg: StatementStartMessage = {
    query: sql,
    values: [1],
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
  };

  ch.traceCallback(
    (cb: (e: Error | null, result: unknown) => void) => {
      cb(null, [{ id: 1 }]);
    },
    0,
    msg,
    undefined,
    () => {}
  );
}

async function simulateConnect(opts: { error?: Error } = {}): Promise<void> {
  const ch = tracingChannel<"mysql2:connect", ConnectStartMessage>(
    "mysql2:connect"
  );
  const msg: ConnectStartMessage = {
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
    user: "root",
  };

  if (opts.error) {
    const err = opts.error;
    await ch
      .tracePromise(async () => {
        throw err;
      }, msg)
      .catch(() => undefined);
    return;
  }

  await ch.tracePromise(async () => ({}), msg);
}

function simulatePoolConnect(): void {
  const ch = tracingChannel<"mysql2:pool:connect", PoolConnectStartMessage>(
    "mysql2:pool:connect"
  );
  const msg: PoolConnectStartMessage = {
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
  };

  ch.traceCallback(
    (cb: (e: Error | null, result: unknown) => void) => {
      cb(null, {});
    },
    0,
    msg,
    undefined,
    () => {}
  );
}

describe("MySQL2Instrumentation", () => {
  let instrumentation: MySQL2Instrumentation | undefined;

  beforeEach(() => {
    if (instrumentation) {
      instrumentation.disable();
    }
  });

  it("creates query spans when enabled", () => {
    instrumentation = new MySQL2Instrumentation();
    simulateQuery();

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    const span = firstSpan();
    assert.equal(span.name, "SELECT");
    assert.equal(span.kind, SpanKind.CLIENT);
    assert.equal(span.attributes["db.system.name"], "mysql");
  });

  it("creates execute spans when enabled", () => {
    instrumentation = new MySQL2Instrumentation();
    simulateExecute();

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    assert.equal(firstSpan().name, "SELECT");
  });

  it("creates connect spans when enabled", async () => {
    instrumentation = new MySQL2Instrumentation();
    await simulateConnect();

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    assert.equal(firstSpan().name, "mysql.connect");
  });

  it("creates pool connect spans when enabled", () => {
    instrumentation = new MySQL2Instrumentation();
    simulatePoolConnect();

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    assert.equal(firstSpan().name, "mysql.pool.connect");
  });

  it("stops creating spans when disabled", () => {
    instrumentation = new MySQL2Instrumentation();
    instrumentation.disable();
    simulateQuery();

    assert.equal(exporter.getFinishedSpans().length, 0);
  });

  it("re-enable works after disable", () => {
    instrumentation = new MySQL2Instrumentation();
    instrumentation.disable();
    instrumentation.enable();
    simulateQuery();

    assert.equal(exporter.getFinishedSpans().length, 1);
  });

  it("records error spans for failed queries", () => {
    instrumentation = new MySQL2Instrumentation();
    simulateQuery("SELECT 1", { error: new Error("query failed") });

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    const span = firstSpan();
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    const event = span.events[0];
    assert.ok(event, "expected exception event");
    assert.equal(event.name, "exception");
  });

  it("records error spans for failed connections", async () => {
    instrumentation = new MySQL2Instrumentation();
    await simulateConnect({ error: new Error("ECONNREFUSED") });

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    assert.equal(firstSpan().status.code, SpanStatusCode.ERROR);
  });

  it("passes config to subscribers", () => {
    instrumentation = new MySQL2Instrumentation({ maskStatement: true });
    simulateQuery("SELECT * FROM users WHERE id = 42");

    assert.equal(
      firstSpan().attributes["db.query.text"],
      "SELECT * FROM users WHERE id = ?"
    );
  });

  it("init returns empty array", () => {
    instrumentation = new MySQL2Instrumentation();
    assert.deepEqual(instrumentation.init(), []);
  });

  it("emits metrics by default", async () => {
    instrumentation = new MySQL2Instrumentation();
    simulateQuery();

    assert.equal(await hasMetric("db.client.operation.duration"), true);
  });

  it("emits metrics when metrics: true", async () => {
    instrumentation = new MySQL2Instrumentation({ metrics: true });
    simulateQuery();

    assert.equal(await hasMetric("db.client.operation.duration"), true);
  });

  it("skips metrics when metrics: false", async () => {
    instrumentation = new MySQL2Instrumentation({ metrics: false });
    simulateQuery();

    // Spans are still produced
    assert.equal(exporter.getFinishedSpans().length, 1);

    // But no metrics instruments are created or recorded
    assert.equal(await hasMetric("db.client.operation.duration"), false);
    assert.equal(await hasMetric("db.client.connection.create_time"), false);
  });
});
