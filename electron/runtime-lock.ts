import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { normalize } from 'node:path';

export function studioPipeName(userData: string): string {
  // Keep this path normalization and hash in sync with src-tauri/src/runtime_lock.rs.
  const key = normalize(userData).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
  const hash = createHash('sha1').update(key).digest('hex');
  return `\\\\.\\pipe\\liquid-desktop-studio-${hash}`;
}

export function acquireStudioLock(userData: string): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve();

  return new Promise((resolve, reject) => {
    // Windows releases the pipe when this process exits, including after forced termination.
    const lock = createServer((socket) => socket.destroy());
    lock.once('error', reject);
    lock.listen(studioPipeName(userData), () => {
      lock.unref();
      resolve();
    });
  });
}
