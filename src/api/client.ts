/**
 * Centralized API Client
 *
 * Configured for Vite (`VITE_API_BASE_URL`) with:
 * - JWT Bearer token request interceptor
 * - Single-flight 401 token refresh & retry
 * - Structured API error parsing matching `ErrorResponse` (`{ error, details }`)
 */

export interface ApiErrorPayload {
  error?: string;
  message?: string;
  details?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly details: Record<string, unknown> | null;
  public readonly raw: unknown;

  constructor(
    message: string,
    status: number,
    details: Record<string, unknown> | null = null,
    raw: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.raw = raw;
  }
}

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
}

export interface TokenStorage {
  getAccessToken(): string | null;
  getRefreshToken(): string | null;
  setTokens(tokens: AuthTokens): void;
  clearTokens(): void;
}

const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

export const defaultTokenStorage: TokenStorage = {
  getAccessToken: () => getSafeLocalStorage()?.getItem(ACCESS_TOKEN_KEY) ?? null,
  getRefreshToken: () => getSafeLocalStorage()?.getItem(REFRESH_TOKEN_KEY) ?? null,
  setTokens: ({ accessToken, refreshToken }) => {
    const storage = getSafeLocalStorage();
    if (!storage) return;
    storage.setItem(ACCESS_TOKEN_KEY, accessToken);
    if (refreshToken !== undefined) {
      storage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    }
  },
  clearTokens: () => {
    const storage = getSafeLocalStorage();
    if (!storage) return;
    storage.removeItem(ACCESS_TOKEN_KEY);
    storage.removeItem(REFRESH_TOKEN_KEY);
  },
};

export interface RequestConfig extends Omit<RequestInit, 'body'> {
  params?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  /** Skip attaching the Authorization Bearer header. */
  skipAuth?: boolean;
  /** Internal flag to prevent infinite 401 refresh loops. */
  _retry?: boolean;
}

export interface ApiClientOptions {
  baseUrl?: string;
  tokenStorage?: TokenStorage;
  /** Endpoint used to exchange a refresh token for new credentials. */
  refreshEndpoint?: string;
  /** Optional custom refresh handler overriding the default POST to `refreshEndpoint`. */
  onRefreshToken?: (refreshToken: string) => Promise<AuthTokens>;
  /** Invoked when token refresh fails or no refresh token is available after a 401. */
  onAuthFailure?: (error: ApiError) => void;
}

function resolveBaseUrl(explicitBaseUrl?: string): string {
  if (explicitBaseUrl !== undefined) {
    return explicitBaseUrl.replace(/\/+$/, '');
  }

  const viteEnv = (
    import.meta as ImportMeta & { env?: Record<string, string | undefined> }
  ).env;
  const raw = viteEnv?.VITE_API_BASE_URL ?? 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

/**
 * Parses a failed `Response` (or thrown error) into a normalized `ApiError`.
 * Supports `{ error, details }` (OpenAPI `ErrorResponse`), `{ message }`, and plain text.
 */
export async function parseApiError(response: Response): Promise<ApiError> {
  const status = response.status;
  const contentType = response.headers.get('content-type') ?? '';

  try {
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as ApiErrorPayload;
      const message =
        payload?.error ||
        payload?.message ||
        response.statusText ||
        `Request failed with status ${status}`;
      const details =
        payload?.details && typeof payload.details === 'object'
          ? payload.details
          : null;
      return new ApiError(message, status, details, payload);
    }

    const text = (await response.text()).trim();
    return new ApiError(
      text || response.statusText || `Request failed with status ${status}`,
      status,
      null,
      text || null,
    );
  } catch (parseErr) {
    return new ApiError(
      response.statusText || `Request failed with status ${status}`,
      status,
      null,
      parseErr,
    );
  }
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly tokenStorage: TokenStorage;
  private readonly refreshEndpoint: string;
  private readonly customRefresh?: (refreshToken: string) => Promise<AuthTokens>;
  private readonly onAuthFailure?: (error: ApiError) => void;
  private refreshPromise: Promise<string> | null = null;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = resolveBaseUrl(options.baseUrl);
    this.tokenStorage = options.tokenStorage ?? defaultTokenStorage;
    this.refreshEndpoint = options.refreshEndpoint ?? '/auth/refresh';
    this.customRefresh = options.onRefreshToken;
    this.onAuthFailure = options.onAuthFailure;
  }

  private buildUrl(
    path: string,
    params?: Record<string, string | number | boolean | null | undefined>,
  ): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${normalizedPath}`);

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    return url.toString();
  }

  private buildRequestInit(config: RequestConfig): RequestInit {
    const { params: _params, body, skipAuth, _retry, headers: rawHeaders, ...rest } = config;
    const headers = new Headers(rawHeaders);

    // JWT Bearer interceptor
    if (!skipAuth) {
      const token = this.tokenStorage.getAccessToken();
      if (token && !headers.has('Authorization')) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    let serializedBody: BodyInit | undefined;
    if (body !== undefined && body !== null) {
      if (
        body instanceof FormData ||
        body instanceof URLSearchParams ||
        body instanceof Blob ||
        typeof body === 'string'
      ) {
        serializedBody = body;
      } else {
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        serializedBody = JSON.stringify(body);
      }
    }

    return {
      ...rest,
      headers,
      body: serializedBody,
    };
  }

  /**
   * Deduplicates concurrent refresh calls so multiple simultaneous 401s
   * trigger only a single token refresh request.
   */
  private async refreshAccessToken(): Promise<string> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      const refreshToken = this.tokenStorage.getRefreshToken();
      if (!refreshToken) {
        throw new ApiError('No refresh token available', 401);
      }

      let tokens: AuthTokens;
      if (this.customRefresh) {
        tokens = await this.customRefresh(refreshToken);
      } else {
        const res = await fetch(this.buildUrl(this.refreshEndpoint), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });

        if (!res.ok) {
          throw await parseApiError(res);
        }

        const data = (await res.json()) as Partial<AuthTokens>;
        if (!data.accessToken) {
          throw new ApiError('Refresh response missing accessToken', res.status, null, data);
        }
        tokens = {
          accessToken: data.accessToken,
          refreshToken: data.refreshToken ?? refreshToken,
        };
      }

      this.tokenStorage.setTokens(tokens);
      return tokens.accessToken;
    })();

    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  public async request<T = unknown>(path: string, config: RequestConfig = {}): Promise<T> {
    const url = this.buildUrl(path, config.params);
    const init = this.buildRequestInit(config);

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (networkErr) {
      const message =
        networkErr instanceof Error ? networkErr.message : 'Network request failed';
      throw new ApiError(message, 0, null, networkErr);
    }

    if (response.status === 401 && !config.skipAuth && !config._retry) {
      try {
        await this.refreshAccessToken();
        return this.request<T>(path, { ...config, _retry: true });
      } catch (refreshErr) {
        this.tokenStorage.clearTokens();
        const apiError =
          refreshErr instanceof ApiError
            ? refreshErr
            : new ApiError('Session expired', 401, null, refreshErr);
        this.onAuthFailure?.(apiError);
        throw apiError;
      }
    }

    if (!response.ok) {
      throw await parseApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      return (await response.json()) as T;
    }

    return (await response.text()) as unknown as T;
  }

  public get<T = unknown>(
    path: string,
    config?: Omit<RequestConfig, 'method' | 'body'>,
  ): Promise<T> {
    return this.request<T>(path, { ...config, method: 'GET' });
  }

  public post<T = unknown>(
    path: string,
    body?: unknown,
    config?: Omit<RequestConfig, 'method' | 'body'>,
  ): Promise<T> {
    return this.request<T>(path, { ...config, method: 'POST', body });
  }

  public put<T = unknown>(
    path: string,
    body?: unknown,
    config?: Omit<RequestConfig, 'method' | 'body'>,
  ): Promise<T> {
    return this.request<T>(path, { ...config, method: 'PUT', body });
  }

  public patch<T = unknown>(
    path: string,
    body?: unknown,
    config?: Omit<RequestConfig, 'method' | 'body'>,
  ): Promise<T> {
    return this.request<T>(path, { ...config, method: 'PATCH', body });
  }

  public delete<T = unknown>(
    path: string,
    config?: Omit<RequestConfig, 'method' | 'body'>,
  ): Promise<T> {
    return this.request<T>(path, { ...config, method: 'DELETE' });
  }
}

export const apiClient = new ApiClient();
export default apiClient;
