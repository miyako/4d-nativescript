import { Connectivity } from "@nativescript/core";

export interface NetworkStatus {
  online: boolean;
  type: number;
}

type Listener = (status: NetworkStatus) => void;

interface SharedMonitor {
  started: boolean;
  last: NetworkStatus;
  readonly listeners: Set<Listener>;
}

const monitor: SharedMonitor = {
  started: false,
  last: { online: Connectivity.getConnectionType() !== 0, type: Connectivity.getConnectionType() },
  listeners: new Set(),
};

function emit(type: number): void {
  const status: NetworkStatus = { online: type !== 0, type };
  monitor.last = status;
  for (const listener of monitor.listeners) {
    try {
      listener(status);
    } catch {
      // A subscriber must not break other subscribers or native callbacks.
    }
  }
}

function ensureMonitoring(): void {
  if (monitor.started) return;
  monitor.started = true;
  Connectivity.startMonitoring((type: number) => emit(type));
}

/** Subscribe to connectivity changes. `dispose` is idempotent. */
export function observeConnectivity(listener: Listener): () => void {
  monitor.listeners.add(listener);
  ensureMonitoring();
  queueMicrotask(() => listener(monitor.last));
  return () => {
    monitor.listeners.delete(listener);
    if (monitor.listeners.size === 0 && monitor.started) {
      Connectivity.stopMonitoring();
      monitor.started = false;
    }
  };
}

export function isNetworkAvailable(): boolean {
  return Connectivity.getConnectionType() !== Connectivity.connectionType.none;
}

export function currentConnectivity(): NetworkStatus {
  const type = Connectivity.getConnectionType();
  return { online: type !== Connectivity.connectionType.none, type };
}
