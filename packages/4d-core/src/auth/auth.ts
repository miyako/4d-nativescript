import type {
  AuthConfig,
  AuthState,
  LoginCredentials,
} from "../config.js";
import type { FourDMethod } from "../transport/types.js";
import type {
  CoreRequester,
  CoreResponse,
  PipelineAuthProvider,
  RequestOptions,
} from "../client/requester.js";
import { FourDAuthError, FourDError, isFourDError } from "../errors/errors.js";
import type { CookieStore, SessionPersistence, SessionSnapshot } from "../session/cookies.js";

const ACTIVE_PARTITION = "active";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function unwrapFunctionResult(body: unknown): unknown {
  if (isObject(body) && "result" in body) return body.result;
  return body;
}

export function extractIdentity(value: unknown): {
  userId?: string;
  username?: string;
  email?: string;
  privileges: string[];
  success?: boolean;
  expiresAt?: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { privileges: [] };
  const root = value as Record<string, unknown>;
  const candidate = isObject(root.result) ? root.result : root;
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const item = candidate[key];
      if (typeof item === "string" && item) return item;
      if (typeof item === "number") return String(item);
    }
    return undefined;
  };
  const privilegesValue = candidate.privileges ?? candidate.privilege ?? candidate.roles;
  let privileges: string[] = [];
  if (typeof privilegesValue === "string") privileges = provisions(privilegesValue);
  else if (Array.isArray(privilegesValue)) {
    privileges = privilegesValue.filter((item): item is string => typeof item === "string");
  }
  const successValue = candidate.success;
  const success = typeof successValue === "boolean" ? successValue : undefined;
  return {
    userId: pick("userId", "userID", "__userId", "id"),
    username: pick("username", "userName", "name"),
    email: pick("email", "userEmail"),
    privileges,
    ...(success !== undefined ? { success } : {}),
    expiresAt: pick("expiresAt", "expiration"),
  };
}

function provisions(value: string): string[] {
  return value.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
}

/**
 * Default Force Login verdict. A custom predicate should be supplied whenever
 * the project's `authentify()` result shape differs.
 */
export function defaultIsAuthenticated(result: unknown, _body: unknown): boolean {
  if (result === false) return false;
  if (result === true) return true;
  if (result === null || result === undefined) return true;
  if (typeof result === "string") return result.toLowerCase() !== "false";
  if (isObject(result)) {
    if (result.success === false || result.ok === false || result.authenticated === false) return false;
    if (result.success === true || result.ok === true || result.authenticated === true) return true;
    const error = result.error;
    if (typeof error === "string" && error.length > 0 && result.userId === undefined) return false;
  }
  return true;
}

export interface AuthBackend {
  readonly mode: AuthConfig;
  readonly serverId: string;
  readonly origin: string;
  readonly request: CoreRequester;
  readonly cookieStore?: CookieStore;
  readonly sessionPersistence?: SessionPersistence;
  readonly getCredentials?: (context: Record<string, unknown>) => LoginCredentials | null | undefined | Promise<LoginCredentials | null | undefined>;
  readonly forwardedContextFields: readonly string[];
  resolveCustomPath(path: string): string;
}

interface AuthSnapshot {
  state: AuthState;
  userId?: string;
  username?: string;
  email?: string;
  privileges: string[];
}

export interface AuthManagerEvents {
  onStateChange?: (state: AuthState) => void;
}

/** Session state machine with single-flight login and one-shot GET re-auth. */
export class DefaultAuthManager implements PipelineAuthProvider {
  private snapshot: AuthSnapshot = { state: "anonymous", privileges: [] };
  private readonly listeners = new Set<(state: AuthState) => void>();
  private loginFlight: Promise<void> | null = null;
  private reauthFlight: Promise<boolean> | null = null;
  private restoreFlight: Promise<boolean> | null = null;
  private logoutFlight: Promise<void> | null = null;
  private restored = false;

  constructor(private readonly backend: AuthBackend, private readonly events: AuthManagerEvents = {}) {}

  get state(): AuthState {
    return this.snapshot.state;
  }

  get isAuthenticated(): boolean {
    return this.snapshot.state === "authenticated";
  }

  get userId(): string | undefined {
    return this.snapshot.userId;
  }

  get username(): string | undefined {
    return this.snapshot.username;
  }

  get privileges(): string[] {
    return [...this.snapshot.privileges];
  }

  onStateChange(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setSnapshot(patch: Partial<AuthSnapshot> & { state: AuthState }): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) {
      try {
        listener(this.snapshot.state);
      } catch {
        // Observers must not interrupt the state machine.
      }
    }
    try {
      this.events.onStateChange?.(this.snapshot.state);
    } catch {
      // ignore observer failures
    }
  }

  private clearIdentity(state: AuthState): void {
    this.setSnapshot({ state, userId: undefined, username: undefined, email: undefined, privileges: [] });
  }

  getRequestHeaders(): Promise<Record<string, string>> {
    const mode = this.backend.mode;
    if (mode.mode !== "custom") return Promise.resolve({});
    const headers: Record<string, string> = { ...(mode.headers ?? {}) };
    if (!mode.tokenProvider) return Promise.resolve(headers);
    return Promise.resolve()
      .then(() => mode.tokenProvider?.())
      .then((token) => {
        if (typeof token === "string" && token) headers[mode.headerName ?? "authorization"] = token;
        return headers;
      })
      .catch((error) => {
        throw new FourDAuthError("Custom auth token provider failed", { cause: error });
      });
  }

  private partition(): string {
    return this.snapshot.userId ?? this.snapshot.username ?? ACTIVE_PARTITION;
  }

  private async persist(): Promise<void> {
    const persistence = this.backend.sessionPersistence;
    if (!persistence) return;
    const userId = this.snapshot.userId;
    const snapshot: SessionSnapshot = {
      version: 1,
      state: this.snapshot.state === "authenticated" ? "authenticated" : "anonymous",
      ...(userId !== undefined ? { userId } : {}),
      ...(this.snapshot.username !== undefined ? { username: this.snapshot.username } : {}),
      ...(this.snapshot.email !== undefined ? { email: this.snapshot.email } : {}),
      privileges: [...this.snapshot.privileges],
      authenticatedAt: new Date().toISOString(),
    };
    try {
      await persistence.save(this.backend.serverId, ACTIVE_PARTITION, snapshot);
      if (userId) await persistence.save(this.backend.serverId, userId, snapshot);
    } catch {
      // Persistence adapters are best-effort; the live session remains valid.
    }
  }

  private contextForAuth(): Record<string, unknown> {
    const context = this.backend.request.currentContext();
    const output: Record<string, unknown> = {};
    for (const field of this.backend.forwardedContextFields) {
      const value = (context as unknown as Record<string, unknown>)[field];
      if (value !== undefined) output[field] = value;
    }
    return output;
  }

  async login(credentials: LoginCredentials, context: Record<string, unknown> = {}): Promise<void> {
    if (!credentials || typeof credentials.name !== "string" || typeof credentials.password !== "string") {
      throw new FourDError("validation", "Login requires a credentials object with name and password");
    }
    if (this.loginFlight) return this.loginFlight;
    const flight = this.performLogin(credentials, context).finally(() => {
      this.loginFlight = null;
    });
    this.loginFlight = flight;
    return flight;
  }

  private async invoke(method: FourDMethod, url: string, options: RequestOptions): Promise<CoreResponse<unknown>> {
    return this.backend.request.requestRaw<unknown>(method, url, {
      ...options,
      operation: options.operation ?? "auth",
      skipReauth: true,
      retry: false,
    });
  }

  private async performLogin(credentials: LoginCredentials, context: Record<string, unknown>): Promise<void> {
    const mode = this.backend.mode;
    const mergedContext = { ...this.contextForAuth(), ...context };
    this.setSnapshot({ ...this.snapshot, state: "authenticating" });
    try {
      let body: unknown;
      if (mode.mode === "guest") {
        this.setSnapshot({ state: "anonymous", privileges: this.snapshot.privileges });
        return;
      }
      if (mode.mode === "forceLogin") {
        const functionName = mode.functionName ?? "authentify";
        const response = await this.invoke("POST", this.backend.request.uri.catalogFunction(functionName), {
          body: [credentials],
          operation: `auth.login:${functionName}`,
        });
        body = response.data;
        const result = unwrapFunctionResult(body);
        const verdict = (mode.isAuthenticated ?? defaultIsAuthenticated)(result, body);
        if (!verdict) {
          await this.clearLocalSession();
          throw new FourDAuthError("The server refused the login", {
            status: response.status,
            responseBody: body,
            operation: `auth.login:${functionName}`,
          });
        }
      } else if (mode.mode === "directory") {
        const headers: Record<string, string> = {
          [mode.usernameHeader ?? "username-4D"]: credentials.name,
          [mode.passwordHeader ?? "password-4D"]: credentials.password,
        };
        if (typeof credentials.sessionLength === "number") {
          headers["session-4D-length"] = String(credentials.sessionLength);
        }
        const response = await this.invoke("POST", this.backend.request.uri.directoryLogin(), {
          headers,
          operation: "auth.login:directory",
        });
        body = response.data;
      } else {
        const authenticate = mode.mode === "custom" ? mode.authenticate : mode.authenticate;
        if (!authenticate) {
          throw new FourDError("unsupported", `The ${mode.mode} auth profile requires an authenticate callback`);
        }
        body = await authenticate(credentials, mergedContext, async (method, path, options) => {
          const response = await this.invoke(method, this.backend.resolveCustomPath(path), {
            headers: options?.headers,
            body: options?.body,
            timeoutMs: options?.timeoutMs,
            operation: "auth.login:custom",
          });
          return unwrapFunctionResult(response.data);
        });
        if (body === false) {
          await this.clearLocalSession();
          throw new FourDAuthError("The custom authenticator refused the login");
        }
      }
      const identity = extractIdentity(body);
      this.setSnapshot({
        state: "authenticated",
        ...(identity.userId !== undefined ? { userId: identity.userId } : {}),
        ...(identity.username !== undefined ? { username: identity.username } : {}),
        ...(identity.email !== undefined ? { email: identity.email } : {}),
        privileges: identity.privileges,
      });
      await this.persist();
    } catch (error) {
      if (isFourDError(error) && (error.kind === "authentication" || error.kind === "forbidden")) {
        this.clearIdentity(error.kind === "forbidden" ? "forbidden" : "anonymous");
      } else {
        this.clearIdentity("anonymous");
      }
      throw error;
    }
  }

  async restore(): Promise<boolean> {
    if (this.restoreFlight) return this.restoreFlight;
    const flight = this.performRestore().finally(() => {
      this.restoreFlight = null;
    });
    this.restoreFlight = flight;
    return flight;
  }

  private async performRestore(): Promise<boolean> {
    if (this.restored) return this.snapshot.state === "authenticated";
    this.restored = true;
    const mode = this.backend.mode;
    if (mode.mode === "guest") return false;
    if (mode.mode === "custom" && !this.backend.cookieStore) return false;

    let snapshot: SessionSnapshot | null = null;
    try {
      snapshot = (await this.backend.sessionPersistence?.load(this.backend.serverId, ACTIVE_PARTITION)) ?? null;
    } catch {
      snapshot = null;
    }
    let hasCookie = false;
    if (this.backend.cookieStore) {
      try {
        hasCookie = (await this.backend.cookieStore.getCookies(this.backend.origin)).length > 0;
      } catch {
        hasCookie = false;
      }
    }
    if (snapshot && snapshot.state === "authenticated") {
      if (this.backend.cookieStore && !hasCookie) {
        await this.clearPersisted();
        this.clearIdentity("expired");
        return false;
      }
      this.setSnapshot({
        state: "authenticated",
        ...(snapshot.userId !== undefined ? { userId: snapshot.userId } : {}),
        ...(snapshot.username !== undefined ? { username: snapshot.username } : {}),
        ...(snapshot.email !== undefined ? { email: snapshot.email } : {}),
        privileges: snapshot.privileges ?? [],
      });
      return true;
    }
    if (!hasCookie) return false;
    try {
      await this.invoke("GET", this.backend.request.uri.catalog(), { operation: "auth.restore" });
      this.setSnapshot({ state: "authenticated", privileges: this.snapshot.privileges });
      return true;
    } catch (error) {
      if (isFourDError(error) && (error.kind === "authentication" || error.kind === "session-expired")) {
        await this.clearLocalSession();
        this.clearIdentity("expired");
      } else {
        this.clearIdentity("anonymous");
      }
      return false;
    }
  }

  async refresh(): Promise<boolean> {
    if (this.snapshot.state === "anonymous" && this.backend.mode.mode === "guest") {
      return this.invoke("GET", this.backend.request.uri.catalog(), { operation: "auth.refresh" })
        .then(() => true, () => false);
    }
    try {
      await this.invoke("GET", this.backend.request.uri.catalog(), { operation: "auth.refresh" });
      if (this.snapshot.state !== "authenticated" && this.snapshot.state !== "anonymous") {
        this.setSnapshot({ state: "authenticated" });
      }
      return true;
    } catch (error) {
      if (isFourDError(error) && (error.kind === "authentication" || error.kind === "session-expired")) {
        this.setSnapshot({ state: "expired" });
        return false;
      }
      throw error;
    }
  }

  async handleUnauthorized(error: unknown): Promise<boolean> {
    if (isFourDError(error) && error.kind !== "authentication") return false;
    if (this.snapshot.state === "authenticated" || this.snapshot.state === "pendingVerification") {
      this.setSnapshot({ state: "expired", privileges: this.snapshot.privileges });
    }
    if (!this.backend.getCredentials) return false;
    if (this.reauthFlight) return this.reauthFlight;
    const flight = this.performReauth().finally(() => {
      this.reauthFlight = null;
    });
    this.reauthFlight = flight;
    return flight;
  }

  private async performReauth(): Promise<boolean> {
    if (!this.backend.getCredentials) return false;
    let credentials: LoginCredentials | null | undefined;
    try {
      credentials = await this.backend.getCredentials(this.contextForAuth());
    } catch {
      return false;
    }
    if (!credentials) return false;
    try {
      // Share the same single-flight login operation with explicit callers.
      if (this.loginFlight) await this.loginFlight;
      else await this.login(credentials, this.contextForAuth());
      return this.snapshot.state === "authenticated";
    } catch {
      return false;
    }
  }

  private async revokeOnServer(): Promise<void> {
    const mode = this.backend.mode;
    const functionName =
      "logoutFunction" in mode && typeof mode.logoutFunction === "string" ? mode.logoutFunction : undefined;
    try {
      if (functionName) {
        await this.invoke("POST", this.backend.request.uri.catalogFunction(functionName), {
          body: [],
          operation: "auth.logout",
        });
      } else if (mode.mode === "directory") {
        await this.invoke("POST", this.backend.request.uri.directoryLogout(), {
          operation: "auth.logout",
        });
      }
    } catch {
      // Local logout must succeed even when the server is unreachable.
    }
  }

  async logout(options: { revokeServerSession?: boolean } = {}): Promise<void> {
    if (this.logoutFlight) return this.logoutFlight;
    const flight = this.performLogout(options).finally(() => {
      this.logoutFlight = null;
    });
    this.logoutFlight = flight;
    return flight;
  }

  private async performLogout(options: { revokeServerSession?: boolean }): Promise<void> {
    try {
      if (options.revokeServerSession !== false) await this.revokeOnServer();
    } finally {
      await this.clearLocalSession();
      this.clearIdentity("anonymous");
    }
  }

  private async clearLocalSession(): Promise<void> {
    try {
      await this.backend.cookieStore?.clear(this.backend.origin);
    } catch {
      // best effort
    }
    await this.clearPersisted();
  }

  private async clearPersisted(): Promise<void> {
    try {
      await this.backend.sessionPersistence?.clear(this.backend.serverId, ACTIVE_PARTITION);
      if (this.snapshot.userId) {
        await this.backend.sessionPersistence?.clear(this.backend.serverId, this.snapshot.userId);
      }
    } catch {
      // best effort
    }
  }

  /** UI hint only. The server's roles and privileges remain authoritative. */
  can(action: string, resource?: string): boolean {
    if (!action) return false;
    const wanted = resource ? `${action}:${resource}` : action;
    return this.snapshot.privileges.some((privilege) =>
      privilege === "*" || privilege === action || privilege === wanted || privilege === `${action}.*`,
    );
  }
}
