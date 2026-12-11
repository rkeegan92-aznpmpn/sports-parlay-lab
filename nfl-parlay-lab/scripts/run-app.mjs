import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { supervise } from './supervise.mjs';
const mode = process.argv[2];
if (!['dev', 'start'].includes(mode)) throw new Error('Expected dev or start.');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const { loadEnvConfig } = createRequire(import.meta.url)('@next/env');
loadEnvConfig(cwd, mode === 'dev'); // Match Next's env-file priority without overwriting existing bindings.
if(process.env.PARLAY_LOOPBACK_PROXY==='1'){
  const args=process.argv.slice(3);
  const host=args.indexOf('--hostname');
  if(host===-1||args[host+1]!=='127.0.0.1'||args.filter(arg=>arg==='--hostname'||arg==='-H'||arg.startsWith('--hostname=')).length!==1){
    console.error('PARLAY_LOOPBACK_PROXY requires --hostname 127.0.0.1.');
    process.exit(1);
  }
}
const env = { ...process.env, NODE_ENV: process.env.NODE_ENV || (mode === 'dev' ? 'development' : 'production') };
const supervisor=supervise({
  startApp:()=>spawn(process.execPath,[fileURLToPath(new URL('../node_modules/next/dist/bin/next',import.meta.url)),mode,...process.argv.slice(3)],{cwd,env,stdio:'inherit'}),
  startCollector:process.env.COLLECTOR_ENABLED==='0'?undefined:()=>spawn(process.execPath,['--experimental-strip-types',fileURLToPath(new URL('./track-forecasts.ts',import.meta.url)),'--watch'],{cwd,env,stdio:'inherit'}),
});
process.on('SIGINT',()=>supervisor.stop('SIGINT'));
process.on('SIGTERM',()=>supervisor.stop('SIGTERM'));
