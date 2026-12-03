// Explicit offline allowlist: no DB-backed scripts, dotenv credentials or live signing.
import { spawnSync } from 'node:child_process';
const os = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|HOME|TEMP|TMP)$/i.test(key)));
const env = { ...os, ARC_NETWORK: 'testnet', NEXT_PUBLIC_ARC_NETWORK: 'testnet', NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://offline:offline@127.0.0.1:1/offline', __NEXT_PROCESSED_ENV: 'true', NEXT_TELEMETRY_DISABLED: '1' };
const support = ['--import', './scripts/lib/offline-test-env.mjs', '--import', 'tsx'];
const stages = [
  ['pure/mainnet boundary tests', [...support, '--test',
    'tests/mainnet-job9.test.mjs', 'tests/public-features.test.mjs', 'tests/mainnet-public-copy.test.mjs',
    'tests/mainnet-deploy-roles.test.mjs', 'tests/mainnet-escrow-deployer-key.test.mjs',
    'tests/erc8004-network-config.test.mjs', 'tests/network-centralization.test.mjs', 'tests/network-config.test.mjs',
    'tests/x402-gateway-mainnet.test.mjs', 'tests/swap-mainnet-boundaries.test.mjs',
    'tests/supported-tokens-mainnet.test.mjs']],
  ...['erc8004-mainnet-tests.ts', 'x402-mainnet-tests.ts', 'routing-providers-tests.ts',
    'unitflow-execution-tests.ts', 'tower-mainnet-unitflow-tests.ts', 'nav-escrow-copy-tests.ts']
    .map((file) => [file, ['--experimental-test-module-mocks', ...support, `scripts/${file}`]]),
];
let failures = 0;
for (const [name, args] of stages) {
  console.log(`[${name}]`);
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit', timeout: 240000 });
  if (result.status !== 0) failures++;
}
console.log(`Job 9 offline stages: ${stages.length - failures} passed, ${failures} failed`);
process.exitCode = failures ? 1 : 0;
