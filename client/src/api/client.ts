export type ApiErrorKind = 'offline' | 'unreachable' | 'unavailable' | 'database' | 'server' | 'request';

const SERVER_DOWN_KINDS: ReadonlySet<ApiErrorKind> = new Set(['offline', 'unreachable', 'unavailable', 'database']);

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly kind: ApiErrorKind;

  constructor(status: number, message: string, code?: string, kind: ApiErrorKind = 'request') {
    super(message);
    this.status = status;
    this.code = code;
    this.kind = kind;
  }

  get serverDown(): boolean {
    return SERVER_DOWN_KINDS.has(this.kind);
  }
}

export const SERVER_MESSAGES = {
  offline: "You're offline. Check your mobile data or Wi-Fi, then try again.",
  unreachable: "Can't reach the iFEED server. It may be down or restarting. Try again in a minute.",
  unavailable:
    'The iFEED server is not responding. If nobody has used it for a while it can take up to a minute to start up. Try again shortly.',
  timeout: 'The iFEED server is taking too long to respond. It may be starting up. Try again in a minute.',
  database: "The iFEED server is running but can't reach its database. Try again in a few minutes.",
  server: 'Something went wrong on the iFEED server. Try again. If it keeps happening, tell the admin.',
} as const;

const STATUS_MESSAGES: Record<number, string> = {
  401: 'Your session has ended. Sign in again.',
  403: "You don't have permission to do that.",
  404: 'That item could not be found. It may have been removed.',
  409: 'That conflicts with a recent change. Refresh and try again.',
  413: 'That request is too large.',
  429: 'Too many attempts. Wait a minute, then try again.',
};

export function errorText(error: Error, whileDown = 'This will load as soon as the iFEED server is back.'): string {
  return error instanceof ApiError && error.serverDown ? whileDown : error.message;
}

const REQUEST_TIMEOUT_MS = 30_000;

type Listener = () => void;
let serverDownError: ApiError | null = null;
const listeners = new Set<Listener>();

function setServerDown(error: ApiError | null): void {
  if (error === serverDownError || (error === null && serverDownError === null)) return;
  serverDownError = error;
  for (const listener of listeners) listener();
}

export const serverStatus = {
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  current(): ApiError | null {
    return serverDownError;
  },
};

function classify(status: number, data: { error?: string; code?: string; db?: string } | null): ApiError {
  if (status === 503 && data?.db === 'down') return new ApiError(status, SERVER_MESSAGES.database, undefined, 'database');
  if (status === 408 || status === 504) return new ApiError(status, SERVER_MESSAGES.timeout, data?.code, 'unavailable');
  if (data?.error) return new ApiError(status, data.error, data.code, status >= 500 ? 'server' : 'request');
  if (status >= 500 && (data === null || status === 502 || status === 503)) {
    return new ApiError(status, SERVER_MESSAGES.unavailable, undefined, 'unavailable');
  }
  if (status >= 500) return new ApiError(status, SERVER_MESSAGES.server, undefined, 'server');
  return new ApiError(
    status,
    STATUS_MESSAGES[status] ?? `Something went wrong (error ${status}). Try again.`,
    data?.code,
    'request',
  );
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      headers: options.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'same-origin',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const error =
      err instanceof DOMException && err.name === 'TimeoutError'
        ? new ApiError(0, SERVER_MESSAGES.timeout, undefined, 'unavailable')
        : navigator.onLine === false
          ? new ApiError(0, SERVER_MESSAGES.offline, undefined, 'offline')
          : new ApiError(0, SERVER_MESSAGES.unreachable, undefined, 'unreachable');
    setServerDown(error);
    throw error;
  }

  const isJson = res.headers.get('content-type')?.includes('application/json') ?? false;
  const data = isJson ? ((await res.json().catch(() => null)) as { error?: string; code?: string; db?: string } | null) : null;

  if (!res.ok) {
    const error = classify(res.status, data);
    setServerDown(error.serverDown ? error : null);
    throw error;
  }
  setServerDown(null);
  if (res.status === 204) return undefined as T;
  if (!isJson) {
    const error = new ApiError(res.status, SERVER_MESSAGES.unavailable, undefined, 'unavailable');
    setServerDown(error);
    throw error;
  }
  return data as T;
}
