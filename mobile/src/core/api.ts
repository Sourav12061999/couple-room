// HTTP client for the Couple Room Worker. Mirrors apple/Sources/WatchAPI.swift.

export class AuthRequiredError extends Error {
  constructor() {
    super('Sign in to continue.');
    this.name = 'AuthRequiredError';
  }
}

export class ServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceError';
  }
}

export type HttpFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

const unavailable = 'The service is unavailable. Try again.';
const timeoutMs = 15_000;

export class WatchApi {
  readonly base: string;
  private readonly fetchImpl: HttpFetch;

  constructor(base: string, fetchImpl?: HttpFetch) {
    this.base = base.replace(/\/+$/, '');
    this.fetchImpl = fetchImpl ?? ((url, init) => fetch(url, init));
  }

  url(path: string): string {
    return `${this.base}/${path.replace(/^\/+/, '')}`;
  }

  async request<T>(path: string, options: { method?: string; token?: string; body?: Record<string, string> } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    let body: string | undefined;
    if (options.body) {
      body = JSON.stringify(options.body);
      headers['Content-Type'] = 'application/json';
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let status: number;
    let text: string;
    try {
      const response = await this.fetchImpl(this.url(path), { method: options.method ?? 'GET', headers, body, signal: controller.signal });
      status = response.status;
      text = await response.text();
    } catch {
      throw new ServiceError(unavailable);
    } finally {
      clearTimeout(timer);
    }
    if (status === 401) throw new AuthRequiredError();
    if (status < 200 || status >= 300) {
      let message = unavailable;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && typeof (parsed as { error?: unknown }).error === 'string') {
          message = (parsed as { error: string }).error;
        }
      } catch {
        // Keep the generic message for a non-JSON error body.
      }
      throw new ServiceError(message);
    }
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  }

  roomSocketUrl(deviceId: string, instanceId: string, takeover: boolean): string {
    const origin = this.base.replace(/^http/, 'ws');
    // v names the room protocol; the server tells older apps to update.
    const query = `v=2&deviceId=${encodeURIComponent(deviceId)}&instanceId=${encodeURIComponent(instanceId)}`;
    return `${origin}/v1/room?${query}${takeover ? '&takeover=1' : ''}`;
  }
}
