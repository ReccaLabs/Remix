/** The upload did not arrive. `status` 0 = no answer at all (offline, blocked, server gone). */
export class UploadError extends Error {
  constructor(readonly status: number) {
    super(`Upload failed (${status})`);
    this.name = 'UploadError';
  }
}

/**
 * Presigned PUT with progress. `fetch` cannot report how much was sent, so this is the one place
 * that uses XMLHttpRequest. No cookies: the URL itself is the permission (ADR 0009).
 */
export function putFile(input: {
  url: string;
  headers: Record<string, string>;
  file: Blob;
  onProgress: (sentBytes: number) => void;
  signal: AbortSignal;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', input.url);
    for (const [name, value] of Object.entries(input.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => input.onProgress(event.loaded);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new UploadError(xhr.status));
    xhr.onerror = () => reject(new UploadError(0));
    xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
    xhr.onloadend = () => input.signal.removeEventListener('abort', abort);
    if (input.signal.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    input.signal.addEventListener('abort', abort);
    xhr.send(input.file);
  });
}
