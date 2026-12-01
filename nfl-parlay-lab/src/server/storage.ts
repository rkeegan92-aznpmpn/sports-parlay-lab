import path from 'node:path';
import { tmpdir } from 'node:os';

export function databaseFile(env: { DB_PATH?: string; REQUIRE_PERSISTENT_DB?: string } = {
  DB_PATH: process.env.DB_PATH, REQUIRE_PERSISTENT_DB: process.env.REQUIRE_PERSISTENT_DB,
}): string {
  const file = env.DB_PATH?.trim() || './data/parlay.db';
  if (env.REQUIRE_PERSISTENT_DB === '1') {
    const resolved = path.resolve(file);
    const relative = path.relative(tmpdir(), resolved);
    const temporary = relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
    const unixTemporary = path.posix.isAbsolute(file) && /^\/(?:tmp|var\/tmp)(?:\/|$)/.test(path.posix.normalize(file));
    const rooted = path.isAbsolute(file) && !/^[\\/](?![\\/])/.test(file);
    if (!(rooted || path.posix.isAbsolute(file)) || temporary || unixTemporary) {
      throw new Error('Persistent storage requires an absolute DB_PATH on the mounted data disk.');
    }
  }
  return file;
}
