import {
  tracingChannel,
  type TracingChannel,
  type TracingChannelSubscribers,
} from "node:diagnostics_channel";
import {
  CHANNEL_QUERY,
  CHANNEL_EXECUTE,
  CHANNEL_CONNECT,
  CHANNEL_POOL_CONNECT,
} from "./constants.js";
import type {
  QueryStartMessage,
  ConnectStartMessage,
  PoolConnectStartMessage,
} from "./types.js";

export interface ChannelRefs {
  query: TracingChannel<QueryStartMessage, QueryStartMessage>;
  execute: TracingChannel<QueryStartMessage, QueryStartMessage>;
  connect: TracingChannel<ConnectStartMessage, ConnectStartMessage>;
  poolConnect: TracingChannel<PoolConnectStartMessage, PoolConnectStartMessage>;
}

export function createChannelRefs(): ChannelRefs {
  return {
    query: tracingChannel<QueryStartMessage>(CHANNEL_QUERY),
    execute: tracingChannel<QueryStartMessage>(CHANNEL_EXECUTE),
    connect: tracingChannel<ConnectStartMessage>(CHANNEL_CONNECT),
    poolConnect: tracingChannel<PoolConnectStartMessage>(CHANNEL_POOL_CONNECT),
  };
}

/**
 * Subscribe to a single TracingChannel. Returns a disposer that unsubscribes.
 */
export function subscribeChannel<T extends object>(
  channel: TracingChannel<T, T>,
  subscribers: TracingChannelSubscribers<T>
): () => void {
  channel.subscribe(subscribers);
  return () => {
    channel.unsubscribe(subscribers);
  };
}
