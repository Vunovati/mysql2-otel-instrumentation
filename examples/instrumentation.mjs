import { trace, metrics } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MySQL2Instrumentation } from "mysql2-otel-instrumentation";

const endpoint =
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "http://localhost:4318";

const resource = resourceFromAttributes({
  "service.name": process.env.OTEL_SERVICE_NAME || "mysql2-otel-example",
});

// Traces
const tracerProvider = new BasicTracerProvider({
  resource,
  spanProcessors: [
    new SimpleSpanProcessor(
      new OTLPTraceExporter({ url: `${endpoint}/v1/traces` })
    ),
  ],
});
trace.setGlobalTracerProvider(tracerProvider);

// Metrics
const meterProvider = new MeterProvider({
  resource,
  readers: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter({ url: `${endpoint}/v1/metrics` }),
      exportIntervalMillis: 5_000,
    }),
  ],
});
metrics.setGlobalMeterProvider(meterProvider);

// mysql2 instrumentation
const instrumentation = new MySQL2Instrumentation({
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

// Graceful shutdown
async function shutdown() {
  instrumentation.disable();
  await tracerProvider.forceFlush();
  await meterProvider.forceFlush();
  await tracerProvider.shutdown();
  await meterProvider.shutdown();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", async () => {
  await shutdown();
  process.exit(0);
});

console.log(`OpenTelemetry initialized — exporting to ${endpoint}`);
