import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * SemVer from package.json. /health exposes this so production can be
 * checked against CHANGELOG without guessing the Railway working tree.
 */
export function readAppVersion(): string {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };
  return pkg.version;
}

export const APP_VERSION = readAppVersion();
