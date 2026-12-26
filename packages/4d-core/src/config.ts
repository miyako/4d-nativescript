import type { FourDErrorMapper } from "./errors/errors.js";
import type { CookieStore, SessionPersistence } from "./session/cookies.js";
import type { FourDTransport } from "./transport/types.js";

export type AuthState =
  | "anonymous"
  | "authenticating"
  | "authenticated"
  | "pendingVerification"
  | "expired"
  | "forbidden";

export interface LoginCredentials {
  name: string;
  password: string;
  /** Directory profiles may pass a session length in minutes. */
  sessionLength?: number;
  [key: string]: unknown;
}

export interface FourDLogger {
  debug?(message: string, data?: Record<string, unknown>): void;
  info?(message: string, data?: Record<string, unknown>): void;
  warn?(message: string, data?: Record<string, unknown>): void;
  error?(message: string, data?: Record<string, unknown>): void;
}

export interface RetryPolicy {
  /** Retries after the first attempt. Default 0. */
  maxRetries?: number;
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
  retryableStatuses?: number[];
  /** Only for operations explicitly carrying an idempotency key. */
  retryWritesWithIdempotencyKey?: boolean | undefined;
}

export interface GuestAuthConfig {
  mode: "guest";
}

export interface ForceLoginAuthConfig {
  mode: "forceLogin";
  /** Exposed datastore function. Defaults to "authentify". */
  functionName?: string;
  /**
   * The server function determines whether authentication succeeded. Override
   * this when the application's response shape is not `true`, an object with
   * `success`, or an identity object.
   */
  isAuthenticated?: (result: unknown, body: unknown) => boolean;
  logoutFunction?: string;
}

export interface DirectoryAuthConfig {
  mode: "directory";
  usernameHeader?: string;
  passwordHeader?: string;
  logoutFunction?: string;
}

export type CustomAuthRequest = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options?: { body?: unknown; headers?: Record<string, string>; timeoutMs?: number },
) => Promise<unknown>;

export interface MobileEmailAuthConfig {
  mode: "mobileEmail";
  /**
   * Mobile email authentication is server-contract specific. Provide the
   * verified login operation rather than relying on an assumed endpoint.
   */
  authenticate: (
    credentials: LoginCredentials,
    context: Record<string, unknown>,
    request: CustomAuthRequest,
  ) => Promise<unknown>;
  logoutFunction?: string;
}

export interface CustomAuthConfig {
  mode: "custom";
  headers?: Record<string, string>;
  headerName?: string;
  tokenProvider?: () => string | null | undefined | Promise<string | null | undefined>;
  authenticate?: (
    credentials: LoginCredentials,
    context: Record<string, unknown>,
    request: CustomAuthRequest,
  ) => Promise<unknown>;
  logoutFunction?: string;
}

export type AuthConfig =
  | GuestAuthConfig
  | ForceLoginAuthConfig
  | DirectoryAuthConfig
  | MobileEmailAuthConfig
  | CustomAuthConfig;

export interface FourDConfig {
  /** Origin or application base, normalised once by the URI builder. */
  baseUrl: string;
  /** REST endpoint base below the origin. Defaults to "/rest". */
  restPath?: string;
  /** Stable local namespace used for credentials and preferences. */
  applicationId?: string;
  /** Stable deployment identity. Defaults to the normalised base URL. */
  serverId?: string;
  transport: FourDTransport;
  timeoutMs?: number;
  auth?: AuthConfig;
  cookieStore?: CookieStore;
  sessionPersistence?: SessionPersistence;
  userAgent?: string;
  headers?: Record<string, string>;
  retry?: RetryPolicy;
  logger?: FourDLogger;
  requestId?: () => string;
  errorMapper?: FourDErrorMapper;
  /** Explicit development opt-in for plain HTTP. HTTPS remains the default. */
  allowInsecureHttp?: boolean;
  /** Application-level function allowlist, e.g. ["authentify", "rebuildDashboard"]. */
  functionAllowlist?: readonly string[];
  /** Optional credential provider used for at most one safe GET re-auth/replay. */
  getCredentials?: (context: Record<string, unknown>) => LoginCredentials | null | undefined | Promise<LoginCredentials | null | undefined>;
  /** Keys of context values that a custom authenticator may receive. */
  forwardedContextFields?: readonly string[];
  defaultPageSize?: number;
  maxPageSize?: number;
}

export interface ResolvedFourDConfig {
  baseUrl: string;
  restPath: string;
  serverId: string;
  applicationId: string;
  timeoutMs: number;
  defaultPageSize: number;
  maxPageSize: number;
  allowInsecureHttp: boolean;
  userAgent: string;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 500;
