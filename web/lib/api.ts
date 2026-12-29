export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details: { field: string; message: string }[] = [], public requestId = '') {
    super(message);
  }
}
let refreshing: Promise<boolean> | null = null;
const send = (path: string, method: string, body?: unknown, signal?: AbortSignal) =>
  fetch(`/api/v1${path}`, { method, signal, headers: { 'X-ClientSphere': '1', ...(body !== undefined && { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });

export async function api<T = any>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  let res = await send(path, method, body, signal);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    // The 15-minute session ended: renew it once, shared by all waiting calls, then repeat this call.
    refreshing ??= send('/auth/refresh', 'POST').then((r) => r.ok).finally(() => { refreshing = null; });
    if (await refreshing) res = await send(path, method, body, signal);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(res.status, e?.code ?? 'OFFLINE', e?.message ?? 'The server did not answer. Check your connection and try again.', Array.isArray(e?.details) ? e.details : [], e?.requestId);
  }
  return data;
}

export const rupees = (n: number | null | undefined) => (n === null || n === undefined ? 'Hidden' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(n));
export const showDate = (d?: string | null) => (d ? new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No date');
export const showTime = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const words = (s: string) => { const t = s.replace(/[._-]/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
