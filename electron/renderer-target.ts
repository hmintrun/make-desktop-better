import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const DEV_RENDERER_URL = 'http://127.0.0.1:5173';

export type RendererTarget =
  | { kind: 'url'; baseUrl: string }
  | { kind: 'file'; filePath: string };

export function selectRendererTarget(
  isPackaged: boolean,
  devRequested: boolean,
  builtHtml: string | null
): RendererTarget {
  if (!isPackaged && devRequested) return { kind: 'url', baseUrl: DEV_RENDERER_URL };
  if (builtHtml) return { kind: 'file', filePath: builtHtml };
  throw new Error('Missing renderer build. Run npm run build before starting Liquid Desktop Studio.');
}

export function isTrustedRendererUrl(target: RendererTarget, rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (target.kind === 'url') {
      return url.origin === target.baseUrl && url.pathname === '/' && !url.username && !url.password;
    }
    if (url.protocol !== 'file:' || url.hostname) return false;
    const actual = fileURLToPath(url);
    const expected = resolve(target.filePath);
    return process.platform === 'win32'
      ? actual.toLowerCase() === expected.toLowerCase()
      : actual === expected;
  } catch {
    return false;
  }
}
