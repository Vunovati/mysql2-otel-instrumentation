import { InstrumentationBase } from "@opentelemetry/instrumentation";
import { PACKAGE_NAME, PACKAGE_VERSION } from "./version.js";
import { createChannelRefs, subscribeChannel } from "./channels.js";
import {
  createQuerySubscriber,
  createConnectSubscriber,
  createPoolConnectSubscriber,
  type DurationRecorder,
} from "./spans.js";
import { createMetrics, type MySQL2Metrics } from "./metrics.js";
import type { MySQL2InstrumentationConfig } from "./types.js";

const noopRecorder: DurationRecorder = () => {};

/**
 * OpenTelemetry instrumentation for mysql2.
 *
 * Subscribes to mysql2's built-in `TracingChannel` diagnostic channel events
 * to produce OpenTelemetry spans and metrics without monkey-patching.
 *
 * @example
 * ```typescript
 * import { MySQL2Instrumentation } from "mysql2-otel-instrumentation";
 *
 * const instrumentation = new MySQL2Instrumentation({ maskStatement: true });
 * ```
 */
export class MySQL2Instrumentation extends InstrumentationBase<MySQL2InstrumentationConfig> {
  declare private _disposers: Array<() => void> | null;
  declare private _metrics: MySQL2Metrics | null;

  constructor(config: MySQL2InstrumentationConfig = {}) {
    super(PACKAGE_NAME, PACKAGE_VERSION, config);
  }

  init() {
    return [];
  }

  enable() {
    this.disable();

    const getConfig = () => this.getConfig();
    const metricsEnabled = getConfig().metrics !== false;

    let recordOperationDuration: DurationRecorder = noopRecorder;
    let recordConnectionCreateTime: DurationRecorder = noopRecorder;

    if (metricsEnabled) {
      const metrics = createMetrics(this.meter);
      this._metrics = metrics;
      recordOperationDuration = (durationS, attrs) => {
        metrics.operationDuration.record(durationS, attrs);
      };
      recordConnectionCreateTime = (durationS, attrs) => {
        metrics.connectionCreateTime.record(durationS, attrs);
      };
    }

    const channels = createChannelRefs();

    // Query and execute share the same subscriber shape
    const querySub = createQuerySubscriber(getConfig, recordOperationDuration);
    const executeSub = createQuerySubscriber(
      getConfig,
      recordOperationDuration
    );
    const connectSub = createConnectSubscriber(
      getConfig,
      recordConnectionCreateTime
    );
    const poolConnectSub = createPoolConnectSubscriber(
      getConfig,
      recordConnectionCreateTime
    );

    this._disposers = [
      subscribeChannel(channels.query, querySub),
      subscribeChannel(channels.execute, executeSub),
      subscribeChannel(channels.connect, connectSub),
      subscribeChannel(channels.poolConnect, poolConnectSub),
    ];
  }

  disable() {
    if (this._disposers) {
      for (const dispose of this._disposers) {
        dispose();
      }
    }
    this._disposers = null;
    this._metrics = null;
  }
}
