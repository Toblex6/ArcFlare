// Local build/preview with throwaway config. Never loads repository dotenv.
import { spawn } from 'node:child_process';
import { MAINNET_ENV } from '../tests/fixtures/mainnet-env.mjs';
const mode = process.argv[2];
if (!['build', 'serve'].includes(mode)) throw new Error('Use build or serve.');
const os = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|HOME|TEMP|TMP)$/i.test(key)));
const env = { ...os, ...MAINNET_ENV, NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://offline:offline@127.0.0.1:1/offline', __NEXT_PROCESSED_ENV: 'true',
  NEXT_PUBLIC_FLAREHQ_FEATURES: '', SENTRY_AUTH_TOKEN: '', NEXT_TELEMETRY_DISABLED: '1' };
const args = mode === 'build' ? ['build', '--webpack'] : ['start', '--hostname', '127.0.0.1', '--port', '3109'];
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', ...args], { env, stdio: 'inherit' });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
