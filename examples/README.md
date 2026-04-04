# Example: mysql2 with OpenTelemetry

A minimal Node.js HTTP server instrumented with `mysql2-otel-instrumentation`. Demonstrates traces and metrics flowing from mysql2 queries to an OpenTelemetry backend.

## Prerequisites

- Node.js >= 22
- Docker
- npx

## 1. Start MySQL

```bash
docker run -d \
  --name mysql-example \
  -e MYSQL_ROOT_PASSWORD=root \
  -e MYSQL_DATABASE=example_db \
  -p 3306:3306 \
  mysql:8.0
```

Wait ~15 seconds for MySQL to initialize.

## 2. Start the OpenTelemetry Backend

In a separate terminal:

```bash
npx @kopai/app start
```

This starts:

- **OTLP Collector** on port 4318 (receives telemetry)
- **Dashboard & API** on port 8000 (view and query data)

## 3. Install and Run

```bash
# From the repository root
pnpm install && pnpm build

# Install example dependencies
cd examples
npm install

# Start the server
npm start
```

You should see:

```
OpenTelemetry initialized — exporting to http://localhost:4318
Connected to MySQL
Database seeded
Server running on http://localhost:3000
```

## 4. Generate Traffic

Run these commands to exercise all instrumented operations:

```bash
# SELECT via query() — creates a query span
curl http://localhost:3000/users

# SELECT via execute() (prepared statement) — creates an execute span
curl http://localhost:3000/users/1

# INSERT via query() — creates a query span
curl -X POST http://localhost:3000/users \
  -H "Content-Type: application/json" \
  -d '{"name":"Dave","email":"dave@example.com"}'

# Intentional error — creates an error span with exception event
curl http://localhost:3000/error
```

## 5. Verify Traces

Wait 10-30 seconds for telemetry to propagate, then:

```bash
npx @kopai/cli traces search --service mysql2-otel-example --limit 10 --json
```

You should see spans with names like `SELECT`, `INSERT`, and attributes including:

| Attribute        | Example Value                                      |
| ---------------- | -------------------------------------------------- |
| `db.system.name` | `mysql`                                            |
| `db.query.text`  | `SELECT * FROM users` (masked if literals present) |
| `db.namespace`   | `example_db`                                       |
| `server.address` | `localhost`                                        |
| `server.port`    | `3306`                                             |

Error spans will have `StatusCode: STATUS_CODE_ERROR` and an `exception` event.

To inspect a specific trace:

```bash
npx @kopai/cli traces get <traceId> --json
```

To search by span name:

```bash
npx @kopai/cli traces search --span-name SELECT --json
```

## 6. Verify Metrics

```bash
npx @kopai/cli metrics discover --json
```

You should see:

- `db.client.operation.duration` — histogram of query/execute durations in seconds
- `db.client.connection.create_time` — histogram of connection establishment times in seconds

## 7. View Dashboard

Open [http://localhost:8000](http://localhost:8000) in your browser to explore traces and metrics visually.

## What to Look For

### Span types

| Operation                 | Span Name            | Channel               |
| ------------------------- | -------------------- | --------------------- |
| `pool.query("SELECT…")`   | `SELECT`             | `mysql2:query`        |
| `pool.query("INSERT…")`   | `INSERT`             | `mysql2:query`        |
| `pool.execute("SELECT…")` | `SELECT`             | `mysql2:execute`      |
| Connection handshake      | `mysql.connect`      | `mysql2:connect`      |
| Pool connection acquire   | `mysql.pool.connect` | `mysql2:pool:connect` |

### Custom attributes from hooks

The example configures `requestHook` and `responseHook`, so you will also see:

- `app.query.param_count` — number of bind parameters
- `app.query.row_count` — number of rows returned

### SQL masking

The example has `maskStatement: true`, so queries with literals like:

```sql
SELECT * FROM users WHERE id = 42
```

will appear in `db.query.text` as:

```sql
SELECT * FROM users WHERE id = ?
```

## Cleanup

```bash
# Stop the example server (Ctrl+C)

# Stop MySQL
docker rm -f mysql-example

# Stop the OTel backend
npx @kopai/app stop
```

## Configuration

The example reads these environment variables:

| Variable                      | Default                 | Description            |
| ----------------------------- | ----------------------- | ---------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP collector URL     |
| `OTEL_SERVICE_NAME`           | `mysql2-otel-example`   | Service name in traces |
| `MYSQL_HOST`                  | `localhost`             | MySQL host             |
| `MYSQL_PORT`                  | `3306`                  | MySQL port             |
| `MYSQL_USER`                  | `root`                  | MySQL user             |
| `MYSQL_PASSWORD`              | `root`                  | MySQL password         |
| `MYSQL_DATABASE`              | `example_db`            | MySQL database         |
| `PORT`                        | `3000`                  | HTTP server port       |
