import type { Session } from '@stagelink/contracts';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  data?: unknown,
  role: Session['role'] = 'manager',
): Promise<T> {
  const url = new URL('/api' + path, location.origin);
  url.searchParams.set('role', role);
  const response = await fetch(url, {
    method: data === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    cache: 'no-store',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(response.status, error.message || '请求未成功，请重试', error.code);
  }
  if (response.status === 204) return undefined as T;
  const body = await response.text();
  return body ? (JSON.parse(body) as T) : (undefined as T);
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : '无法核实服务器结果，请检查连接并刷新查看。';
}
