import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-base";
import {
  createQuerySubscriber,
  createConnectSubscriber,
  createPoolConnectSubscriber,
} from "../../src/spans.js";
import type {
  MySQL2InstrumentationConfig,
  StatementAsyncEndMessage,
  ConnectAsyncEndMessage,
  PoolConnectAsyncEndMessage,
} from "../../src/types.js";

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});

before(() => {
  trace.setGlobalTracerProvider(provider);
});

after(async () => {
  await provider.shutdown();
  trace.disable();
});

beforeEach(() => {
  exporter.reset();
});

// --- Helpers ---

interface DurationRecord {
  value: number;
  attrs: Record<string, string | number>;
}

function makeQueryMessage(): StatementAsyncEndMessage {
  return {
    query: "SELECT * FROM users WHERE id = 1",
    values: [1],
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
  };
}

function makeConnectMessage(): ConnectAsyncEndMessage {
  return {
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
    user: "root",
  };
}

function makePoolConnectMessage(): PoolConnectAsyncEndMessage {
  return {
    database: "testdb",
    serverAddress: "localhost",
    serverPort: 3306,
  };
}

function firstSpan(): ReadableSpan {
  const spans = exporter.getFinishedSpans();
  assert.ok(spans.length > 0, "expected at least one finished span");
  const span = spans[0];
  assert.ok(span, "expected first span to be defined");
  return span;
}

// ---- Query/Execute subscriber tests ----

describe("Query span subscriber", () => {
  const durations: DurationRecord[] = [];

  function createSub(config: MySQL2InstrumentationConfig = {}) {
    durations.length = 0;
    return createQuerySubscriber(
      () => config,
      (d, a) => {
        durations.push({ value: d, attrs: a });
      }
    );
  }

  it("creates a CLIENT span on start and ends it on asyncEnd", () => {
    const sub = createSub();
    const msg = makeQueryMessage();

    sub.start(msg);
    msg.result = [{ id: 1, name: "alice" }];
    sub.asyncEnd(msg);

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    const span = firstSpan();
    assert.equal(span.kind, SpanKind.CLIENT);
    assert.equal(span.name, "SELECT");
  });

  it("sets db semantic convention attributes", () => {
    const sub = createSub();
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    const span = firstSpan();
    assert.equal(span.attributes["db.system.name"], "mysql");
    assert.equal(span.attributes["db.namespace"], "testdb");
    assert.equal(span.attributes["server.address"], "localhost");
    assert.equal(span.attributes["server.port"], 3306);
    assert.equal(
      span.attributes["db.query.text"],
      "SELECT * FROM users WHERE id = 1"
    );
  });

  it("masks SQL when maskStatement is true", () => {
    const sub = createSub({ maskStatement: true });
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.equal(
      firstSpan().attributes["db.query.text"],
      "SELECT * FROM users WHERE id = ?"
    );
  });

  it("uses custom maskStatementHook", () => {
    const sub = createSub({
      maskStatement: true,
      maskStatementHook: () => "REDACTED",
    });
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.equal(firstSpan().attributes["db.query.text"], "REDACTED");
  });

  it("records exception on error", () => {
    const sub = createSub();
    const msg = makeQueryMessage();
    const err = new Error("query failed");

    sub.start(msg);
    msg.error = err;
    sub.error(msg);

    const span = firstSpan();
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.status.message, "query failed");
    assert.equal(span.events.length, 1);
    const event = span.events[0];
    assert.ok(event, "expected exception event");
    assert.equal(event.name, "exception");
  });

  it("skips recordException when recordExceptions is false", () => {
    const sub = createSub({ recordExceptions: false });
    const msg = makeQueryMessage();

    sub.start(msg);
    msg.error = new Error("fail");
    sub.error(msg);

    const span = firstSpan();
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.events.length, 0);
  });

  it("records duration metric on asyncEnd", () => {
    const sub = createSub();
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.equal(durations.length, 1);
    const d = durations[0];
    assert.ok(d, "expected duration record");
    assert.ok(d.value >= 0);
  });

  it("records duration metric on error", () => {
    const sub = createSub();
    const msg = makeQueryMessage();

    sub.start(msg);
    msg.error = new Error("fail");
    sub.error(msg);

    assert.equal(durations.length, 1);
    const d = durations[0];
    assert.ok(d, "expected duration record");
    assert.ok(d.value >= 0);
  });

  it("calls requestHook on start", () => {
    let hookCalled = false;
    const sub = createSub({
      requestHook(span) {
        hookCalled = true;
        span.setAttribute("custom.attr", "value");
      },
    });
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.ok(hookCalled);
    assert.equal(firstSpan().attributes["custom.attr"], "value");
  });

  it("calls responseHook on asyncEnd", () => {
    let hookCalled = false;
    const sub = createSub({
      responseHook(span) {
        hookCalled = true;
        span.setAttribute("custom.rows", 5);
      },
    });
    const msg = makeQueryMessage();

    sub.start(msg);
    msg.result = [{ id: 1 }];
    sub.asyncEnd(msg);

    assert.ok(hookCalled);
    assert.equal(firstSpan().attributes["custom.rows"], 5);
  });

  it("catches requestHook errors without breaking", () => {
    const sub = createSub({
      requestHook() {
        throw new Error("hook error");
      },
    });
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.equal(exporter.getFinishedSpans().length, 1);
  });

  it("catches responseHook errors without breaking", () => {
    const sub = createSub({
      responseHook() {
        throw new Error("hook error");
      },
    });
    const msg = makeQueryMessage();

    sub.start(msg);
    msg.result = [];
    sub.asyncEnd(msg);

    assert.equal(exporter.getFinishedSpans().length, 1);
  });

  it("falls back to maskStatementHook throwing (returns original query)", () => {
    const sub = createSub({
      maskStatement: true,
      maskStatementHook() {
        throw new Error("mask failed");
      },
    });
    const msg = makeQueryMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    // Falls back to the original query text
    assert.equal(
      firstSpan().attributes["db.query.text"],
      "SELECT * FROM users WHERE id = 1"
    );
  });

  it("is resilient to asyncEnd without start", () => {
    const sub = createSub();
    const msg = makeQueryMessage();

    sub.asyncEnd(msg);
    assert.equal(exporter.getFinishedSpans().length, 0);
  });

  it("is resilient to error without start", () => {
    const sub = createSub();
    const msg = makeQueryMessage();
    msg.error = new Error("fail");

    sub.error(msg);
    assert.equal(exporter.getFinishedSpans().length, 0);
  });

  it("omits serverPort when undefined (unix socket)", () => {
    const sub = createSub();
    const msg: StatementAsyncEndMessage = {
      ...makeQueryMessage(),
      serverPort: undefined,
      serverAddress: "/var/run/mysqld/mysqld.sock",
    };

    sub.start(msg);
    sub.asyncEnd(msg);

    const span = firstSpan();
    assert.equal(
      span.attributes["server.address"],
      "/var/run/mysqld/mysqld.sock"
    );
    assert.equal(span.attributes["server.port"], undefined);
  });
});

// ---- Connect subscriber tests ----

describe("Connect span subscriber", () => {
  const durations: DurationRecord[] = [];

  function createSub(config: MySQL2InstrumentationConfig = {}) {
    durations.length = 0;
    return createConnectSubscriber(
      () => config,
      (d, a) => {
        durations.push({ value: d, attrs: a });
      }
    );
  }

  it("creates a connect span with correct name", () => {
    const sub = createSub();
    const msg = makeConnectMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    const span = firstSpan();
    assert.equal(span.name, "mysql.connect");
    assert.equal(span.kind, SpanKind.CLIENT);
  });

  it("sets db attributes including user", () => {
    const sub = createSub();
    const msg = makeConnectMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    const span = firstSpan();
    assert.equal(span.attributes["db.system.name"], "mysql");
    assert.equal(span.attributes["db.namespace"], "testdb");
    assert.equal(span.attributes["db.user"], "root");
  });

  it("records error on connection failure", () => {
    const sub = createSub();
    const msg = makeConnectMessage();

    sub.start(msg);
    msg.error = new Error("ECONNREFUSED");
    sub.error(msg);

    assert.equal(firstSpan().status.code, SpanStatusCode.ERROR);
  });

  it("records connection duration metric", () => {
    const sub = createSub();
    const msg = makeConnectMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.equal(durations.length, 1);
    const d = durations[0];
    assert.ok(d, "expected duration record");
    assert.ok(d.value >= 0);
  });
});

// ---- Pool connect subscriber tests ----

describe("Pool connect span subscriber", () => {
  const durations: DurationRecord[] = [];

  function createSub(config: MySQL2InstrumentationConfig = {}) {
    durations.length = 0;
    return createPoolConnectSubscriber(
      () => config,
      (d, a) => {
        durations.push({ value: d, attrs: a });
      }
    );
  }

  it("creates a pool connect span with correct name", () => {
    const sub = createSub();
    const msg = makePoolConnectMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    const spans = exporter.getFinishedSpans();
    assert.equal(spans.length, 1);
    const span = firstSpan();
    assert.equal(span.name, "mysql.pool.connect");
    assert.equal(span.kind, SpanKind.CLIENT);
  });

  it("does not include user attribute", () => {
    const sub = createSub();
    const msg = makePoolConnectMessage();

    sub.start(msg);
    sub.asyncEnd(msg);

    assert.equal(firstSpan().attributes["db.user"], undefined);
  });

  it("records error on pool connect failure", () => {
    const sub = createSub();
    const msg = makePoolConnectMessage();

    sub.start(msg);
    msg.error = new Error("pool exhausted");
    sub.error(msg);

    const span = firstSpan();
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.status.message, "pool exhausted");
    assert.equal(durations.length, 1);
    const d = durations[0];
    assert.ok(d);
    assert.ok(d.value >= 0);
  });
});
