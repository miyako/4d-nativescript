import * as NativeScriptCore from "@nativescript/core";
import type { FourDClient } from "@miyako/4d-core";
import { isNetworkAvailable, observeConnectivity } from "../connectivity/connectivity.js";

interface ApplicationLike {
  on(eventName: string, callback: (args: unknown) => void): void;
  off(eventName: string, callback?: (args: unknown) => void): void;
}

// @nativescript/core exposes platform-specific Application bindings. The
// namespace cast avoids pulling a deprecated deep import into the bundle.
const Application = (NativeScriptCore as unknown as { Application: ApplicationLike }).Application;

export interface LifecycleSyncInfo {
  reason: "start" | "foreground" | "online" | "manual";
  online: boolean;
}

export interface FourDNativeScriptAttachOptions {
  /** Restore an existing session snapshot once when `start()` is called. */
  restoreSession?: boolean;
  /** Schedule sync when the application returns to the foreground. */
  syncOnForeground?: boolean;
  /** Schedule sync when connectivity is restored. */
  observeConnectivity?: boolean;
  /**
   * The offline package (or application) supplies this hook. The lifecycle
   * service never imports the offline package and never starts a sync twice.
   */
  sync?: (info: LifecycleSyncInfo) => Promise<void> | void;
  /** Prevents a burst of foreground and connectivity events running together. */
  debounceMs?: number;
  onError?: (error: unknown) => void;
}

/** Opt-in foreground/connectivity coordinator with single-flight sync. */
export class NativeScriptLifecycle {
  private started = false;
  private disposed = false;
  private readonly debounceMs: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private pendingReason: LifecycleSyncInfo["reason"] | undefined;
  private unsubscribeConnectivity: (() => void) | undefined;
  private readonly foregroundHandler = (): void => {
    this.scheduleSync("foreground");
  };
  private readonly backgroundHandler = (): void => {
    // The application owns background execution policy. We only cancel a
    // debounce timer that has not fired yet.
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  };

  constructor(
    private readonly client: FourDClient,
    private readonly options: FourDNativeScriptAttachOptions = {},
  ) {
    const debounce = options.debounceMs ?? 250;
    this.debounceMs = Number.isFinite(debounce) && debounce >= 0 ? debounce : 250;
  }

  get isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.disposed) throw new Error("This lifecycle instance has been disposed");
    if (this.started) return;
    this.started = true;
    if (this.options.restoreSession) {
      try {
        await this.client.auth.restore();
      } catch (error) {
        this.reportError(error);
      }
    }
    if (this.options.syncOnForeground) {
      Application.on("foreground", this.foregroundHandler);
      this.scheduleSync("start");
    }
    if (this.options.observeConnectivity) {
      Application.on("background", this.backgroundHandler);
      this.unsubscribeConnectivity = observeConnectivity((status) => {
        if (status.online) this.scheduleSync("online");
      });
    }
  }

  async syncNow(): Promise<void> {
    if (!this.options.sync) return;
    if (!this.started) await this.start();
    this.scheduleSync("manual");
  }

  private scheduleSync(reason: LifecycleSyncInfo["reason"]): void {
    if (this.disposed || !this.options.sync) return;
    if (this.running) {
      this.pendingReason = reason;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.runSync(reason);
    }, this.debounceMs);
  }

  private async runSync(reason: LifecycleSyncInfo["reason"]): Promise<void> {
    if (this.disposed || this.running || !this.options.sync) return;
    this.running = true;
    try {
      await this.options.sync({ reason, online: isNetworkAvailable() });
    } catch (error) {
      this.reportError(error);
    } finally {
      this.running = false;
      const pending = this.pendingReason;
      this.pendingReason = undefined;
      if (pending && !this.disposed) this.scheduleSync(pending);
    }
  }

  private reportError(error: unknown): void {
    if (this.options.onError) {
      try {
        this.options.onError(error);
      } catch {
        // Never allow a reporting callback to crash a native event callback.
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    Application.off("foreground", this.foregroundHandler);
    Application.off("background", this.backgroundHandler);
    this.unsubscribeConnectivity?.();
    this.unsubscribeConnectivity = undefined;
    this.started = false;
  }
}
