import { Device } from "@nativescript/core";
import {
  createClient,
  type FourDClient,
  type FourDConfig,
  type FourDTransport,
} from "@miyako/4d-core";
import { NativeScriptLifecycle, type FourDNativeScriptAttachOptions } from "./lifecycle/lifecycle.js";
import { PersistentCookieStore, SecureSessionPersistence } from "./secure-storage/persistence.js";
import { createSecureStorageAdapter, type SecureStore } from "./secure-storage/secure-store.js";
import { NativeScriptTransport } from "./transport/nativescript-transport.js";

export interface NativeScriptFourDConfig extends Omit<FourDConfig, "transport"> {
  /** Override the default NativeScript Http transport. */
  transport?: FourDTransport;
  /**
   * Durability for cookies and session state. `false` forces memory-only mode;
   * omitted uses memory unless `useSecureStorage` is true.
   */
  secureStore?: SecureStore | false;
  /** Opt into the optional @nativescript/secure-storage peer. */
  useSecureStorage?: boolean;
  /** Service / key namespace used by the secure adapters. */
  secureNamespace?: string;
  appVersion?: string;
  locale?: string;
}

function deviceContext(config: NativeScriptFourDConfig): {
  platform: "ios" | "android";
  appVersion?: string;
  locale?: string;
} {
  return {
    platform: Device.os === "iOS" ? "ios" : "android",
    ...(config.appVersion ? { appVersion: config.appVersion } : {}),
    ...((config.locale ?? Device.language) ? { locale: config.locale ?? Device.language } : {}),
  };
}

function makeSecureStore(config: NativeScriptFourDConfig): SecureStore | undefined {
  if (config.secureStore === false) return undefined;
  if (config.secureStore) return config.secureStore;
  if (config.useSecureStorage === true) {
    return createSecureStorageAdapter({ ...(config.secureNamespace ? { service: config.secureNamespace } : {}) });
  }
  return undefined;
}

/**
 * NativeScript entry point. `connect` creates the protocol client, wires the
 * default transport/persistence, restores an existing session and loads the
 * catalog. It never invokes a login function on its own.
 */
export class FourD {
  static async connect(config: NativeScriptFourDConfig): Promise<FourDClient> {
    if (!config || typeof config.baseUrl !== "string") {
      throw new Error("FourD.connect requires baseUrl");
    }
    const secureStore = makeSecureStore(config);
    const namespace = config.secureNamespace ?? "nativescript-4d";
    const coreConfig: FourDConfig = {
      ...config,
      transport: config.transport ?? new NativeScriptTransport(),
      ...(secureStore && !config.cookieStore
        ? { cookieStore: new PersistentCookieStore(secureStore, namespace) }
        : {}),
      ...(secureStore && !config.sessionPersistence
        ? { sessionPersistence: new SecureSessionPersistence(secureStore, namespace) }
        : {}),
    };
    const root = createClient(coreConfig);
    await root.initialize();
    return root.fork({ device: deviceContext(config) });
  }

  /** Opt-in foreground/connectivity/session lifecycle integration. */
  static attach(client: FourDClient, options: FourDNativeScriptAttachOptions = {}): NativeScriptLifecycle {
    return new NativeScriptLifecycle(client, options);
  }
}

export const FourDNativeScript = {
  attach(client: FourDClient, options: FourDNativeScriptAttachOptions = {}): NativeScriptLifecycle {
    return new NativeScriptLifecycle(client, options);
  },
};
