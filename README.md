# mysql2-otel-instrumentation

[![npm version](https://img.shields.io/npm/v/mysql2-otel-instrumentation.svg)](https://www.npmjs.com/package/mysql2-otel-instrumentation)

OpenTelemetry instrumentation for [`mysql2`](https://github.com/sidorares/node-mysql2) via Node.js diagnostic channels.

This package subscribes to mysql2's built-in [`TracingChannel`](https://nodejs.org/api/diagnostics_channel.html#class-tracingchannel) events to produce OpenTelemetry spans and metrics. No monkey-patching, no require-in-the-middle, no import-in-the-middle.

Compatible with OpenTelemetry JS API and SDK `1.9+`.

## Why this package?

The OTel JS ecosystem is moving toward library-owned instrumentation (see [@fastify/otel](https://github.com/fastify/otel) as precedent). This package replaces `@opentelemetry/instrumentation-mysql2` with a cleaner architecture:

- **Pure `diagnostics_channel` subscriber** -- mysql2 >=3.20.0 emits structured lifecycle events natively
- **No RITM/IITM** -- no module loading interception, no patching of internals
- **Stable semantic conventions only** -- no legacy attribute baggage
- **Metrics included** -- operation duration and connection timing histograms out of the box
- **Connection visibility** -- spans for connect and pool connect, not just queries

> Migrating from `@opentelemetry/instrumentation-mysql2`? See the [Migration Guide](./MIGRATION.md).

## Requirements

- **Node.js** >= 22
- **mysql2** >= 3.20.0
- **@opentelemetry/api** >= 1.9.0

## Installation

```bash
npm install mysql2-otel-instrumentation
```

## Quick Start

> **Note:** You'll need the OpenTelemetry SDK packages alongside this instrumentation:
> `npm install @opentelemetry/sdk-trace-node @opentelemetry/instrumentation`

```typescript
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { MySQL2Instrumentation } from "mysql2-otel-instrumentation";

const provider = new NodeTracerProvider();
provider.register();

registerInstrumentations({
  instrumentations: [new MySQL2Instrumentation()],
});
```

That's it. Every `connection.query()`, `connection.execute()`, `new Connection()`, and `pool.getConnection()` call is now traced automatically.

### With metrics

To also collect operation duration and connection timing metrics, configure a `MeterProvider`:

```typescript
import {
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";

const meterProvider = new MeterProvider({
  readers: [
    new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter(),
    }),
  ],
});
```

If no `MeterProvider` is configured, metrics are silently no-op'd.

## Configuration

Pass options to the constructor:

```typescript
new MySQL2Instrumentation({
  maskStatement: true,
  requestHook(span, info) {
    span.setAttribute("app.query.table", extractTable(info.query));
  },
  responseHook(span, info) {
    span.setAttribute(
      "app.query.rowCount",
      Array.isArray(info.queryResults) ? info.queryResults.length : 0
    );
  },
});
```

### Options

| Option              | Type                                            | Default                                       | Description                                                                                                                    |
| ------------------- | ----------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `requestHook`       | `(span: Span, info: QueryRequestInfo) => void`  | `undefined`                                   | Called on query/execute start. Add custom attributes from the query, parameters, or connection info.                           |
| `responseHook`      | `(span: Span, info: QueryResponseInfo) => void` | `undefined`                                   | Called on query/execute completion. Add custom attributes from query results.                                                  |
| `maskStatement`     | `boolean`                                       | `false`                                       | If `true`, masks the SQL in `db.query.text` using `maskStatementHook` before setting the attribute.                            |
| `maskStatementHook` | `(query: string) => string`                     | Replaces integers and quoted strings with `?` | Custom function to mask the SQL statement. Only used when `maskStatement` is `true`.                                           |
| `recordExceptions`  | `boolean`                                       | `true`                                        | If `true`, calls `span.recordException(error)` on error spans, producing an `exception` event with message and stack trace.    |
| `metrics`           | `boolean`                                       | `true`                                        | If `false`, skip emitting `db.client.*` histogram metrics entirely. No metric instruments are created and no records are made. |

### Hook signatures

```typescript
interface QueryRequestInfo {
  query: string; // SQL text
  values: unknown; // Bind parameter values
  database: string; // Database name
  serverAddress: string; // Host or socket path
  serverPort: number | undefined; // Port (undefined for unix sockets)
}

interface QueryResponseInfo {
  queryResults: unknown; // Result rows/info from mysql2
}
```

Hooks are wrapped in try/catch -- a throwing hook will never break your application or the instrumentation.

## Instrumented Operations

This package subscribes to four `TracingChannel` events emitted by mysql2:

| Channel               | Span Name                           | When                                         |
| --------------------- | ----------------------------------- | -------------------------------------------- |
| `mysql2:query`        | SQL verb (e.g., `SELECT`, `INSERT`) | `connection.query()`                         |
| `mysql2:execute`      | SQL verb (e.g., `SELECT`, `INSERT`) | `connection.execute()` (prepared statements) |
| `mysql2:connect`      | `mysql.connect`                     | New connection handshake                     |
| `mysql2:pool:connect` | `mysql.pool.connect`                | `pool.getConnection()`                       |

All spans are `SpanKind.CLIENT`.

## Span Attributes

All spans include these base attributes:

| Attribute        | Type     | Description                            |
| ---------------- | -------- | -------------------------------------- |
| `db.system.name` | `string` | Always `"mysql"`                       |
| `server.address` | `string` | Hostname or unix socket path           |
| `server.port`    | `number` | Port number (omitted for unix sockets) |
| `db.namespace`   | `string` | Database name (omitted if empty)       |

Query and execute spans add:

| Attribute       | Type     | Description                                         |
| --------------- | -------- | --------------------------------------------------- |
| `db.query.text` | `string` | The SQL statement (masked if `maskStatement: true`) |

Connect spans add:

| Attribute | Type     | Description                      |
| --------- | -------- | -------------------------------- |
| `db.user` | `string` | Username used for the connection |

These follow the [stable OpenTelemetry database semantic conventions](https://opentelemetry.io/docs/specs/semconv/database/) (v1.33.0+).

## Error Handling

When a query, execute, or connection operation fails:

1. The span status is set to `ERROR` with the error message
2. `span.recordException(error)` is called (unless `recordExceptions: false`), adding an `exception` event with the error message and stack trace
3. The span is ended normally

## Metrics

Two histogram metrics are emitted automatically:

| Metric                             | Unit | Description                                                     |
| ---------------------------------- | ---- | --------------------------------------------------------------- |
| `db.client.operation.duration`     | `s`  | Duration of query and execute operations                        |
| `db.client.connection.create_time` | `s`  | Duration of connection establishment (connect and pool connect) |

Both use bucket boundaries: `[0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10]` seconds.

Metrics carry the same base attributes as spans (`db.system.name`, `server.address`, `server.port`, `db.namespace`).

To disable metrics entirely (for trace-only setups or when no `MeterProvider` is configured), pass `metrics: false`:

```typescript
new MySQL2Instrumentation({ metrics: false });
```

When disabled, no histogram instruments are created and no record calls are made. The flag is read once at `enable()` time; to change it at runtime, call `disable()` then re-create the instrumentation.

## SQL Masking

By default, `db.query.text` contains the SQL as mysql2 emits it -- typically the parameterized query template:

```sql
SELECT * FROM users WHERE id = ?
```

Values are never interpolated into the attribute. To further mask the SQL:

```typescript
new MySQL2Instrumentation({ maskStatement: true });
// "SELECT * FROM users WHERE id = 42" becomes "SELECT * FROM users WHERE id = ?"
```

The default masking hook replaces integer literals and quoted strings with `?`. Provide a custom hook for different behavior:

```typescript
new MySQL2Instrumentation({
  maskStatement: true,
  maskStatementHook(query) {
    return query.replace(/\b(password|secret|token)\s*=\s*\S+/gi, "$1=***");
  },
});
```

## Examples

### Adding custom attributes from results

```typescript
new MySQL2Instrumentation({
  responseHook(span, { queryResults }) {
    if (Array.isArray(queryResults)) {
      span.setAttribute("db.response.rowCount", queryResults.length);
    }
  },
});
```

### Adding query parameter count

```typescript
new MySQL2Instrumentation({
  requestHook(span, { values }) {
    if (Array.isArray(values)) {
      span.setAttribute("db.query.paramCount", values.length);
    }
  },
});
```

### Disabling exception recording

```typescript
// Only set ERROR status, don't add exception events
new MySQL2Instrumentation({ recordExceptions: false });
```

## API

### Exports

```typescript
import {
  MySQL2Instrumentation, // Main instrumentation class
  INSTRUMENTATION_NAME, // "mysql2-otel-instrumentation"
} from "mysql2-otel-instrumentation";

import type {
  MySQL2InstrumentationConfig, // Configuration options
  QueryRequestInfo, // requestHook info parameter
  QueryResponseInfo, // responseHook info parameter
} from "mysql2-otel-instrumentation";
```

### `MySQL2Instrumentation`

Extends [`InstrumentationBase`](https://open-telemetry.github.io/opentelemetry-js/classes/_opentelemetry_instrumentation.InstrumentationBase.html) from `@opentelemetry/instrumentation`.

```typescript
const instrumentation = new MySQL2Instrumentation(config?);

instrumentation.enable();   // Subscribe to diagnostic channels (called automatically on construction)
instrumentation.disable();  // Unsubscribe from diagnostic channels
```

## Useful Links

- [mysql2 TracingChannel PR (#4178)](https://github.com/sidorares/node-mysql2/pull/4178) -- the emitter side of this instrumentation
- [OpenTelemetry Database Semantic Conventions](https://opentelemetry.io/docs/specs/semconv/database/)
- [Node.js TracingChannel API](https://nodejs.org/api/diagnostics_channel.html#class-tracingchannel)
- [Migration Guide](./MIGRATION.md) -- migrating from `@opentelemetry/instrumentation-mysql2`

## License

Apache-2.0. See [LICENSE](./LICENSE) for the full text.

Copyright 2026 Vladimir Adamić.
