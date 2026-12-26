import type { AuthState } from "../config.js";
import type { FourDContext, FourDScope } from "./types.js";
import { createContext, forkContext } from "./types.js";

export interface ContextSessionUpdate {
  userId?: string;
  email?: string;
  privileges?: readonly string[];
  state: AuthState;
}

/** Holds the immutable root context and derives immutable forks from it. */
export class ContextManager {
  private server: FourDContext["server"];
  private session: FourDContext["session"];
  private scope: FourDScope | undefined;
  private device: FourDContext["device"];
  private readonly requestId: () => string;

  constructor(options: {
    baseUrl: string;
    uniqId?: string;
    catalogHash?: string;
    requestId: () => string;
    device?: FourDContext["device"];
  }) {
    this.server = {
      baseUrl: options.baseUrl,
      ...(options.uniqId !== undefined ? { uniqId: options.uniqId } : {}),
      ...(options.catalogHash !== undefined ? { catalogHash: options.catalogHash } : {}),
    };
    this.session = { privileges: [], state: "anonymous" };
    this.device = options.device;
    this.requestId = options.requestId;
  }

  current(): FourDContext {
    return createContext({
      server: this.server,
      session: this.session,
      ...(this.scope ? { scope: this.scope } : {}),
      ...(this.device ? { device: this.device } : {}),
      requestId: this.requestId(),
    });
  }

  updateSession(update: ContextSessionUpdate): void {
    this.session = {
      ...(update.userId !== undefined ? { userId: update.userId } : {}),
      ...(update.email !== undefined ? { email: update.email } : {}),
      privileges: [...(update.privileges ?? [])],
      state: update.state,
    };
  }

  updateServer(update: { uniqId?: string; catalogHash?: string }): void {
    this.server = {
      ...this.server,
      ...(update.uniqId !== undefined ? { uniqId: update.uniqId } : {}),
      ...(update.catalogHash !== undefined ? { catalogHash: update.catalogHash } : {}),
    };
  }

  setDevice(device: FourDContext["device"]): void {
    this.device = device;
  }

  fork(options: { scope?: FourDScope; device?: FourDContext["device"] } = {}): FourDContext {
    return forkContext(this.current(), {
      scope: options.scope,
      device: options.device,
      requestId: this.requestId(),
    });
  }
}
