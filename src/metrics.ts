import type { Meter, Histogram } from "@opentelemetry/api";

const DURATION_BUCKETS = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10];

export interface MySQL2Metrics {
  operationDuration: Histogram;
  connectionCreateTime: Histogram;
}

export function createMetrics(meter: Meter): MySQL2Metrics {
  const operationDuration = meter.createHistogram(
    "db.client.operation.duration",
    {
      description: "Duration of database client operations",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }
  );

  const connectionCreateTime = meter.createHistogram(
    "db.client.connection.create_time",
    {
      description: "Time taken to create a new database connection",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }
  );

  return { operationDuration, connectionCreateTime };
}
