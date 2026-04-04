import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  MeterProvider,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
  AggregationTemporality,
} from "@opentelemetry/sdk-metrics";
import { createMetrics, type MySQL2Metrics } from "../../src/metrics.js";

const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
const metricReader = new PeriodicExportingMetricReader({
  exporter: metricExporter,
  exportIntervalMillis: 60_000,
});
const meterProvider = new MeterProvider({ readers: [metricReader] });

after(async () => {
  await metricReader.forceFlush();
  await meterProvider.shutdown();
});

beforeEach(async () => {
  metricExporter.reset();
});

async function getMetricDataPoints(metricName: string) {
  await metricReader.forceFlush();
  const exported = metricExporter.getMetrics();
  for (const resourceMetrics of exported) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name === metricName) {
          return metric;
        }
      }
    }
  }
  return null;
}

describe("createMetrics", () => {
  let m: MySQL2Metrics;

  before(() => {
    const meter = meterProvider.getMeter("test");
    m = createMetrics(meter);
  });

  it("creates operationDuration histogram", () => {
    assert.ok(m.operationDuration);
  });

  it("creates connectionCreateTime histogram", () => {
    assert.ok(m.connectionCreateTime);
  });

  it("records operation duration values", async () => {
    m.operationDuration.record(0.05, { "db.system.name": "mysql" });

    const metric = await getMetricDataPoints("db.client.operation.duration");
    assert.ok(metric, "metric should exist");
    assert.equal(metric.descriptor.unit, "s");
  });

  it("records connection create time values", async () => {
    m.connectionCreateTime.record(0.1, { "db.system.name": "mysql" });

    const metric = await getMetricDataPoints(
      "db.client.connection.create_time"
    );
    assert.ok(metric, "metric should exist");
    assert.equal(metric.descriptor.unit, "s");
  });
});
