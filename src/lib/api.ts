export async function apiJson<T>(
  url: string,
  options: RequestInit = {},
  bearerToken?: string | null
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (bearerToken) {
    headers.set('Authorization', `Bearer ${bearerToken}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const errMsg =
      (data && typeof data.error === 'string' && data.error) ||
      `Yêu cầu thất bại (mã ${response.status}).`;
    const err = new Error(errMsg) as Error & { status?: number; payload?: unknown };
    err.status = response.status;
    err.payload = data;
    throw err;
  }

  return data as T;
}

export async function downloadProtectedFile(
  url: string,
  bearerToken: string,
  fallbackFilename: string
): Promise<void> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${bearerToken}` },
  });
  if (!response.ok) {
    let msg = 'Không thể tải tệp xuất.';
    try {
      const json = await response.json();
      if (json?.error) msg = json.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
