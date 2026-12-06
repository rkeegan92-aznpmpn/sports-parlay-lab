import path from 'node:path';
import { tmpdir } from 'node:os';

export function databaseFile(env: {
  DB_PATH?: string;
  REQUIRE_PERSISTENT_DB?: string;
  RAILWAY_ENVIRONMENT_ID?: string;
  RAILWAY_VOLUME_MOUNT_PATH?: string;
} = {
  DB_PATH: process.env.DB_PATH, REQUIRE_PERSISTENT_DB: process.env.REQUIRE_PERSISTENT_DB,
  RAILWAY_ENVIRONMENT_ID: process.env.RAILWAY_ENVIRONMENT_ID,
  RAILWAY_VOLUME_MOUNT_PATH: process.env.RAILWAY_VOLUME_MOUNT_PATH,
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
  if (env.REQUIRE_PERSISTENT_DB === '1' && env.RAILWAY_ENVIRONMENT_ID) {
    const mount = env.RAILWAY_VOLUME_MOUNT_PATH;
    const relative = mount && path.isAbsolute(mount) ? path.relative(mount, path.resolve(file)) : '';
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
      throw new Error('Persistent storage requires DB_PATH to point to a file inside the Railway volume.');
    }
  }
  return file;
}
