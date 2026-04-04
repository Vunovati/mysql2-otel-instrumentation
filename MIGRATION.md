# Migrating from `@opentelemetry/instrumentation-mysql2` to `mysql2-otel-instrumentation`

This guide covers everything you need to know when switching from the OpenTelemetry contrib instrumentation to this package.

---

## TL;DR

|               | Old (`@opentelemetry/instrumentation-mysql2`) | New (`mysql2-otel-instrumentation`)   |
| ------------- | --------------------------------------------- | ------------------------------------- |
| Mechanism     | Monkey-patching via RITM/IITM                 | `node:diagnostics_channel` subscriber |
| mysql2        | `>=1.4.2 <4`                                  | `>=3.20.0`                            |
| Node.js       | `>=18.19.0`                                   | `>=22`                                |
| Semconv       | Old + stable (dual-emit via env var)          | Stable only                           |
| Metrics       | None                                          | 2 histograms                          |
| Connect spans | No                                            | Yes                                   |
| sqlcommenter  | Yes                                           | No                                    |

---

## Prerequisites

Before migrating, ensure your environment meets these requirements:

- **Node.js >= 22** — The `TracingChannel` API used by this package is stable in Node 22+.
- **mysql2 >= 3.20.0** — Diagnostic channel support was added in mysql2 3.20.0 (PR [#4178](https://github.com/sidorares/node-mysql2/pull/4178)).

If you are on an older Node.js or mysql2 version, you cannot migrate yet.

---

## Installation

```bash
# Remove the old package
npm uninstall @opentelemetry/instrumentation-mysql2

# Install the new one
npm install mysql2-otel-instrumentation
```

Update your instrumentation setup:

```diff
- import { MySQL2Instrumentation } from '@opentelemetry/instrumentation-mysql2';
+ import { MySQL2Instrumentation } from 'mysql2-otel-instrumentation';
```

The class name is the same (`MySQL2Instrumentation`), so registration with the OTel SDK is unchanged.

---

## Architecture change: no more monkey-patching

The old package intercepted `require('mysql2')` via require-in-the-middle (RITM) and wrapped `Connection.prototype.query` and `Connection.prototype.execute`. This approach was fragile — it broke across mysql2 internal refactors (e.g., the prototype chain change in v3.11.5) and required complex patching logic for callbacks, streams, and event emitters.

The new package subscribes to `diagnostics_channel` TracingChannel events that mysql2 itself emits. There is no patching, no module interception, and no dependency on RITM or IITM. The `init()` method returns an empty array.

**What this means for you:** Nothing changes in how you register the instrumentation. The difference is entirely internal — fewer moving parts, no risk of patch conflicts with other libraries.

---

## Semantic conventions: stable only

This is the most impactful change for dashboards and alerts.

The old package supported `OTEL_SEMCONV_STABILITY_OPT_IN` with `database` and `http` tokens, allowing a gradual migration from old to stable attribute names. The new package emits **stable semconv only** — there is no dual-emit mode.

### Attribute mapping

| Old attribute           | New attribute                | Notes                             |
| ----------------------- | ---------------------------- | --------------------------------- |
| `db.system` = `"mysql"` | `db.system.name` = `"mysql"` | Renamed                           |
| `db.statement`          | `db.query.text`              | Renamed                           |
| `db.name`               | `db.namespace`               | Renamed                           |
| `net.peer.name`         | `server.address`             | Renamed                           |
| `net.peer.port`         | `server.port`                | Renamed                           |
| `db.connection_string`  | _(removed)_                  | No equivalent in stable semconv   |
| `db.user`               | _(removed from query spans)_ | Only on `mysql.connect` spans now |

### Migration steps

1. If you were already using `OTEL_SEMCONV_STABILITY_OPT_IN=database,http` (stable-only mode), your dashboards already reference the new attribute names. No changes needed.

2. If you were using the default (old semconv) or dual-emit mode, update your dashboards and alert queries:

   ```
   # Before
   db.system == "mysql" AND db.statement contains "SELECT"

   # After
   db.system.name == "mysql" AND db.query.text contains "SELECT"
   ```

3. If you relied on `db.connection_string` — there is no replacement. Extract the information you need from `server.address`, `server.port`, and `db.namespace` individually.

4. If you relied on `db.user` on query spans — it is now only available on `mysql.connect` spans. Use `requestHook` if you need it on query spans:

   ```typescript
   new MySQL2Instrumentation({
     requestHook(span, info) {
       // info doesn't include user — you'd need to track it from your connection config
     },
   });
   ```

---

## Configuration changes

### Options that work the same

| Option              | Type                        | Default                                      | Behavior                                          |
| ------------------- | --------------------------- | -------------------------------------------- | ------------------------------------------------- |
| `maskStatement`     | `boolean`                   | `false`                                      | Enable SQL masking before setting `db.query.text` |
| `maskStatementHook` | `(query: string) => string` | Replaces numbers and quoted strings with `?` | Custom masking function                           |
| `responseHook`      | `(span, info) => void`      | `undefined`                                  | Add custom attributes from query results          |

The `responseHook` signature is functionally identical. The info type name changed (`MySQL2ResponseHookInformation` → `QueryResponseInfo`) but the shape is the same: `{ queryResults: unknown }`.

### Removed options

#### `addSqlCommenterCommentToQueries`

**Not available.** A diagnostics_channel subscriber cannot modify the query being sent to MySQL — it only observes. If you need sqlcommenter, you must add trace context to your queries at the application level before calling `connection.query()`.

### New options

#### `requestHook`

Called when a query or execute span starts. Lets you add custom attributes based on the query, parameters, or connection info.

```typescript
new MySQL2Instrumentation({
  requestHook(span, info) {
    // info: { query, values, database, serverAddress, serverPort }
    span.setAttribute(
      "app.query.paramCount",
      Array.isArray(info.values) ? info.values.length : 0
    );
  },
});
```

The old package had no equivalent — you could only add attributes on completion via `responseHook`.

#### `recordExceptions`

Controls whether `span.recordException(error)` is called on error spans. Default: `true`.

```typescript
// Disable exception recording (only set ERROR status, no exception event)
new MySQL2Instrumentation({ recordExceptions: false });
```

The old package never recorded exceptions — it only set the span status to ERROR. The new package records exception events by default, which means error spans will now include an `exception` event with the error message and stack trace.

If you want to match the old behavior:

```typescript
new MySQL2Instrumentation({ recordExceptions: false });
```

#### `metrics`

Controls whether `db.client.*` histogram metrics are emitted. Default: `true`.

```typescript
// Trace-only setup: skip all metrics (matches old package behavior)
new MySQL2Instrumentation({ metrics: false });
```

The old package emitted no metrics at all. The new package emits two histograms by default (see below). If you don't want metrics — or you don't have a `MeterProvider` configured — pass `metrics: false` and the instrumentation will not create any histogram instruments or record any values. The flag is read once at `enable()` time.

---

## SQL handling differences

### No value interpolation

The old package (with `maskStatement: false`) used mysql2's `format()` function to interpolate parameter values into the SQL string. This meant `db.statement` could contain:

```sql
SELECT * FROM users WHERE id = 42 AND name = 'alice'
```

The new package receives the SQL template directly from mysql2's diagnostic channel, which is the parameterized form:

```sql
SELECT * FROM users WHERE id = ? AND name = ?
```

**This is more secure by default** — no risk of PII appearing in traces. If you need to see interpolated values, use `requestHook`:

```typescript
new MySQL2Instrumentation({
  requestHook(span, info) {
    span.setAttribute("db.query.parameters", JSON.stringify(info.values));
  },
});
```

### Masking behavior

The default `maskStatementHook` uses the same regex as the old package:

- Replaces integer literals with `?`
- Replaces single- and double-quoted strings with `?`

Since the new package already receives parameterized queries, masking is less critical than it was with the old package's value interpolation.

---

## New: connection and pool spans

The new package instruments two operations the old package did not cover:

### `mysql.connect` spans

Created for every `new Connection()` handshake. Attributes:

- `db.system.name`: `"mysql"`
- `server.address`, `server.port`
- `db.namespace`: database name
- `db.user`: connection username

### `mysql.pool.connect` spans

Created for every `pool.getConnection()` call. Same attributes as `mysql.connect` except no `db.user`.

These spans give you visibility into connection establishment latency, pool contention, and connection failures — data that was previously invisible.

---

## New: metrics

The old package produced traces only. The new package also emits two histogram metrics:

| Metric                             | Type      | Unit | Description                          |
| ---------------------------------- | --------- | ---- | ------------------------------------ |
| `db.client.operation.duration`     | Histogram | `s`  | Duration of query/execute operations |
| `db.client.connection.create_time` | Histogram | `s`  | Duration of connection establishment |

Both use bucket boundaries: `[0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10]` seconds.

Metrics are emitted automatically with the same base attributes as spans (`db.system.name`, `server.address`, `server.port`, `db.namespace`).

To use these, ensure your OTel SDK has a `MeterProvider` configured with an exporter:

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

If you don't configure a `MeterProvider`, the metrics are silently no-op'd (standard OTel behavior). Alternatively, to skip metrics entirely — matching the old package's trace-only behavior — pass `metrics: false`:

```typescript
new MySQL2Instrumentation({ metrics: false });
```

---

## Package format

| Aspect      | Old                    | New                                             |
| ----------- | ---------------------- | ----------------------------------------------- |
| Module type | CJS (`require`)        | ESM-first (`import`) with CJS fallback          |
| Exports     | `build/src/index.js`   | `dist/index.mjs` (ESM) + `dist/index.cjs` (CJS) |
| Types       | `build/src/index.d.ts` | `dist/index.d.mts` + `dist/index.d.cts`         |
| Build tool  | `tsc`                  | `tsdown`                                        |

Both ESM and CJS consumers are supported via conditional exports. No changes needed for most setups — Node's module resolution will pick the right entry point.

---

## Quick migration checklist

- [ ] Node.js >= 22
- [ ] mysql2 >= 3.20.0
- [ ] Replace `@opentelemetry/instrumentation-mysql2` with `mysql2-otel-instrumentation`
- [ ] Update import path
- [ ] Remove `OTEL_SEMCONV_STABILITY_OPT_IN` env var (no longer needed)
- [ ] Update dashboards/alerts from old to stable attribute names
- [ ] Remove `addSqlCommenterCommentToQueries` from config (if used)
- [ ] Add `recordExceptions: false` to config (if you want to match old error behavior)
- [ ] Configure a `MeterProvider` (if you want the new metrics), or pass `metrics: false` to skip them
- [ ] Review any `responseHook` — the type name changed but the shape is the same
