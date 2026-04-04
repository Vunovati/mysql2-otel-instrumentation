import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { trace, metrics, type AttributeValue } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  createOtelTestingHarness,
  type OtelTestingHarness,
} from "@kopai/otel-testing-harness";
import { GenericContainer, type StartedTestContainer } from "testcontainers";
import mysql from "mysql2/promise";
import { MySQL2Instrumentation } from "../../src/instrumentation.js";
import { INSTRUMENTATION_NAME } from "../../src/constants.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Type guards for harness responses ---
//
// The harness trace schema marks every field as optional (Zod .optional()),
// so we narrow each field with a type guard before asserting on it.

type TraceRow = {
  SpanName?: string;
  StatusCode?: string;
  StatusMessage?: string;
  SpanAttributes?: Record<string, AttributeValue>;
  "Events.Name"?: string[];
  "Events.Attributes"?: Array<Record<string, AttributeValue>>;
};

function firstRow<T>(rows: T[], label: string): T {
  assert.ok(rows.length >= 1, `expected >=1 ${label}, got ${rows.length}`);
  const row = rows[0];
  assert.ok(row, `expected first ${label} to be defined`);
  return row;
}

function spanAttrs(span: TraceRow): Record<string, AttributeValue> {
  assert.ok(span.SpanAttributes, "span is missing SpanAttributes");
  return span.SpanAttributes;
}

function spanEventNames(span: TraceRow): string[] {
  return span["Events.Name"] ?? [];
}

function spanEventAttributes(
  span: TraceRow
): Array<Record<string, AttributeValue>> {
  return span["Events.Attributes"] ?? [];
}

function isStringAttr(v: AttributeValue | undefined): v is string {
  return typeof v === "string";
}

function metricNamesFromResult(result: {
  data: Array<{ MetricName?: string }>;
}): string[] {
  return result.data
    .map((m) => m.MetricName)
    .filter((name): name is string => typeof name === "string");
}

describe("mysql2 integration", { timeout: 120_000 }, () => {
  let container: StartedTestContainer;
  let harness: OtelTestingHarness;
  let tracerProvider: BasicTracerProvider;
  let meterProvider: MeterProvider;
  let instrumentation: MySQL2Instrumentation;
  let pool: mysql.Pool;

  before(async () => {
    // 1. Start MySQL via testcontainers
    container = await new GenericContainer("mysql:8.0")
      .withEnvironment({
        MYSQL_ROOT_PASSWORD: "root",
        MYSQL_DATABASE: "example_db",
      })
      .withExposedPorts(3306)
      .start();

    // 2. Start in-process OTLP harness (replaces `npx @kopai/app start`)
    harness = await createOtelTestingHarness({ port: 0 });

    // 3. OTel SDK — mirrors examples/instrumentation.mjs
    const resource = resourceFromAttributes({
      "service.name": "mysql2-otel-example",
    });

    tracerProvider = new BasicTracerProvider({
      resource,
      spanProcessors: [
        new SimpleSpanProcessor(
          new OTLPTraceExporter({
            url: `http://127.0.0.1:${harness.port}/v1/traces`,
          })
        ),
      ],
    });
    trace.setGlobalTracerProvider(tracerProvider);

    meterProvider = new MeterProvider({
      resource,
      readers: [
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({
            url: `http://127.0.0.1:${harness.port}/v1/metrics`,
          }),
          exportIntervalMillis: 100,
        }),
      ],
    });
    metrics.setGlobalMeterProvider(meterProvider);

    // 4. Instrumentation — same config as examples/instrumentation.mjs
    instrumentation = new MySQL2Instrumentation({
      maskStatement: true,

      requestHook(span, info) {
        if (Array.isArray(info.values)) {
          span.setAttribute("app.query.param_count", info.values.length);
        }
      },

      responseHook(span, info) {
        if (Array.isArray(info.queryResults)) {
          span.setAttribute("app.query.row_count", info.queryResults.length);
        }
      },
    });

    // 5. mysql2 pool — mirrors examples/app.mjs
    pool = mysql.createPool({
      host: container.getHost(),
      port: container.getMappedPort(3306),
      user: "root",
      password: "root",
      database: "example_db",
      waitForConnections: true,
      connectionLimit: 5,
    });

    // 6. Wait for MySQL readiness
    let retries = 30;
    while (retries > 0) {
      try {
        await pool.query("SELECT 1");
        break;
      } catch {
        retries--;
        if (retries === 0) throw new Error("MySQL did not start in time");
        await sleep(1000);
      }
    }

    // 7. Seed data — mirrors examples/app.mjs
    await pool.query(
      "CREATE TABLE IF NOT EXISTS users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255) NOT NULL, email VARCHAR(255) NOT NULL)"
    );
    await pool.query(
      "INSERT IGNORE INTO users (id, name, email) VALUES (1, 'Alice', 'alice@example.com'), (2, 'Bob', 'bob@example.com'), (3, 'Charlie', 'charlie@example.com')"
    );

    // Clear telemetry from setup so tests start clean
    await tracerProvider.forceFlush();
    await sleep(500);
    await harness.clear();
  });

  after(async () => {
    instrumentation.disable();
    await pool.end();
    await tracerProvider.forceFlush();
    await meterProvider.forceFlush();
    await tracerProvider.shutdown();
    await meterProvider.shutdown();
    trace.disable();
    metrics.disable();
    await harness.stop();
    await container.stop();
  });

  // --- Mirrors: GET /users (pool.query SELECT) ---

  it("creates a SELECT span for pool.query", async () => {
    await harness.clear();

    const [rows] = await pool.query("SELECT * FROM users");

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
      spanName: "SELECT",
    });

    const span = firstRow(data, "SELECT spans");
    assert.equal(span.SpanName, "SELECT");

    const attrs = spanAttrs(span);
    assert.equal(attrs["db.system.name"], "mysql");
    assert.equal(attrs["db.namespace"], "example_db");
    assert.ok(isStringAttr(attrs["server.address"]));
    assert.equal(typeof attrs["server.port"], "number");
    assert.equal(attrs["db.query.text"], "SELECT * FROM users");

    // responseHook: row count
    assert.ok(Array.isArray(rows), "expected rows to be an array");
    assert.equal(attrs["app.query.row_count"], rows.length);
  });

  // --- Mirrors: GET /users/:id (pool.execute prepared statement) ---

  it("creates a SELECT span for pool.execute (prepared statement)", async () => {
    await harness.clear();

    await pool.execute("SELECT * FROM users WHERE id = ?", [1]);

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
      spanName: "SELECT",
    });

    const span = firstRow(data, "SELECT spans");
    const attrs = spanAttrs(span);
    assert.equal(attrs["db.query.text"], "SELECT * FROM users WHERE id = ?");
    assert.equal(attrs["app.query.param_count"], 1);
    assert.equal(attrs["app.query.row_count"], 1);
  });

  // --- Mirrors: POST /users (pool.query INSERT) ---

  it("creates an INSERT span for pool.query", async () => {
    await harness.clear();

    await pool.query("INSERT INTO users (name, email) VALUES (?, ?)", [
      "Dave",
      "dave@example.com",
    ]);

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
      spanName: "INSERT",
    });

    const span = firstRow(data, "INSERT spans");
    assert.equal(span.SpanName, "INSERT");

    const attrs = spanAttrs(span);
    assert.equal(
      attrs["db.query.text"],
      "INSERT INTO users (name, email) VALUES (?, ?)"
    );
    assert.equal(attrs["app.query.param_count"], 2);
  });

  // --- Mirrors: GET /error (query on non-existent table) ---

  it("creates an error span with exception event", async () => {
    await harness.clear();

    try {
      await pool.query("SELECT * FROM nonexistent_table_xyz");
    } catch {
      // expected
    }

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
      statusCode: "STATUS_CODE_ERROR",
    });

    const span = firstRow(data, "error spans");
    assert.equal(span.StatusCode, "STATUS_CODE_ERROR");
    assert.ok(
      isStringAttr(span.StatusMessage) &&
        span.StatusMessage.includes("nonexistent_table_xyz"),
      `expected error message to mention table, got: ${span.StatusMessage}`
    );

    // Exception event recorded (recordExceptions defaults to true)
    const eventNames = spanEventNames(span);
    assert.ok(
      eventNames.includes("exception"),
      `expected exception event, got: ${JSON.stringify(eventNames)}`
    );

    const eventAttrs = spanEventAttributes(span);
    const exceptionAttrs = eventAttrs.find(
      (a) => typeof a["exception.type"] === "string"
    );
    assert.ok(exceptionAttrs, "expected exception attributes");
    assert.ok(
      isStringAttr(exceptionAttrs["exception.stacktrace"]),
      "expected exception.stacktrace to be a string"
    );
  });

  // --- Mirrors: SQL masking (maskStatement: true) ---

  it("masks SQL literals in db.query.text", async () => {
    await harness.clear();

    await pool.query("SELECT * FROM users WHERE id = 42");

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
      spanName: "SELECT",
    });

    const span = firstRow(data, "SELECT spans");
    assert.equal(
      spanAttrs(span)["db.query.text"],
      "SELECT * FROM users WHERE id = ?"
    );
  });

  // --- Mirrors: pool.getConnection() creates pool connect spans ---

  it("creates mysql.pool.connect spans", async () => {
    await harness.clear();

    await pool.query("SELECT 1");

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
      spanName: "mysql.pool.connect",
    });

    const span = firstRow(data, "pool.connect spans");
    const attrs = spanAttrs(span);
    assert.equal(attrs["db.system.name"], "mysql");
    assert.equal(attrs["db.namespace"], "example_db");
    assert.ok(isStringAttr(attrs["server.address"]));
    assert.equal(typeof attrs["server.port"], "number");
  });

  // --- Metrics: db.client.operation.duration ---

  it("records db.client.operation.duration metric", async () => {
    await harness.clear();

    await pool.query("SELECT 1");

    await meterProvider.forceFlush();
    await sleep(500);

    const result = await harness.getMetrics({ metricType: "Histogram" });
    const names = metricNamesFromResult(result);

    assert.ok(
      names.includes("db.client.operation.duration"),
      `expected db.client.operation.duration in ${JSON.stringify(names)}`
    );
  });

  // --- Metrics: db.client.connection.create_time ---

  it("records db.client.connection.create_time metric", async () => {
    await meterProvider.forceFlush();
    await sleep(500);

    const result = await harness.getMetrics({ metricType: "Histogram" });
    const names = metricNamesFromResult(result);

    assert.ok(
      names.includes("db.client.connection.create_time"),
      `expected db.client.connection.create_time in ${JSON.stringify(names)}`
    );
  });

  // --- Disable/enable lifecycle ---

  it("stops producing spans when disabled", async () => {
    instrumentation.disable();
    await harness.clear();

    await pool.query("SELECT 1");

    await tracerProvider.forceFlush();
    await sleep(500);

    const { data } = await harness.getTraces({
      scopeName: INSTRUMENTATION_NAME,
    });

    assert.equal(data.length, 0, "expected no spans when disabled");

    instrumentation.enable();
  });
});
