/**
 * In-memory session token & authenticated HTTP client helpers.
 * Tokens are stored strictly in JavaScript module memory (never localStorage or URL query strings)
 * so XSS / storage scraping cannot harvest active bearer tokens.
 */

export const MASKED_SECRET_SENTINEL = '__MASKED_SECRET__';

let inMemorySessionToken = '';
const unauthorizedListeners = new Set<() => void>();

export function getAuthToken(): string {
  return inMemorySessionToken;
}

export function setAuthToken(token: string | null | undefined): void {
  inMemorySessionToken = typeof token === 'string' ? token.trim() : '';
}

export function clearAuthToken(): void {
  inMemorySessionToken = '';
}

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

export function getAuthHeaders(extra?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((v, k) => {
        result[k] = v;
      });
    } else if (Array.isArray(extra)) {
      for (const [k, v] of extra) {
        result[k] = v;
      }
    } else {
      Object.assign(result, extra);
    }
  }
  if (inMemorySessionToken) {
    result['Authorization'] = `Bearer ${inMemorySessionToken}`;
  }
  return result;
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const hadToken = Boolean(inMemorySessionToken);
  const headers = getAuthHeaders(init.headers);
  const res = await fetch(input, {
    ...init,
    headers,
  });

  if (res.status === 401 && hadToken) {
    clearAuthToken();
    notifyUnauthorized();
  }

  return res;
}

export async function downloadWithAuth(url: string, fallbackFilename: string = 'download.bin'): Promise<boolean> {
  try {
    const res = await authFetch(url, { method: 'GET' });
    if (!res.ok) return false;

    const blob = await res.blob();
    let filename = fallbackFilename;
    const disposition = res.headers.get('Content-Disposition') || '';
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
    if (utf8Match?.[1]) {
      try {
        filename = decodeURIComponent(utf8Match[1]);
      } catch {
        filename = utf8Match[1];
      }
    } else if (asciiMatch?.[1]) {
      filename = asciiMatch[1];
    }

    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {}
    }, 5000);
    return true;
  } catch {
    return false;
  }
}
