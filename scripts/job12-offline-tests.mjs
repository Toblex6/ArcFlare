// Explicitly excludes DB-backed deploy-intent/deploy-persistence suites and every
// DB/E2E stage in run-safe-tests. Child output is retained locally, never dumped.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const files = [
  'agent-deploy-cost', 'agent-deploy-ui', 'merchant-email', 'merchant-login-code', 'dashboard-sidebar-auth-ui',
  'deploy-identity', 'erc8004-network-config', 'erc8183-config-drift', 'network-config', 'network-centralization',
  'circle-network-guard', 'dashboard-truthfulness', 'error-visibility', 'security-audit-regression',
  'merchant-isolation', 'merchant-payment-display', 'public-features', 'mainnet-optional-features',
  'mainnet-public-copy', 'mainnet-job9', 'mainnet-deploy-roles', 'public-asset-guard',
  'supported-tokens-mainnet', 'swap-mainnet-boundaries', 'consumer-pin-reset', 'ensure-evm-network',
  'final-fixes-commit2', 'freebuff-hardening', 'prisma-network-label', 'platform-fee-state-machine',
  'floating-assistant-step-up', 'flarehq-external-transactions', 'flarehq-jobs-roles', 'flarehq-jobs-workspace',
  'job-stream-availability', 'loopback-test-db', 'telegram-release', 'bridge-intent-recovery',
  'escrow-amount', 'escrow-confirm-recovery', 'escrow-incoming-identity', 'escrow-network-guard',
  'escrow-release-pin', 'mainnet-escrow-admin-env', 'mainnet-escrow-deployer-key',
  'stream-legacy-unavailable', 'stream-network-guard', 'x402-gateway-mainnet', 'x402-pay-payer-boundary',
].map(name => `tests/${name}.test.mjs`);
const os = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|TEMP|TMP)$/i.test(key)));
const env = { ...os, ARC_NETWORK: 'testnet', NEXT_PUBLIC_ARC_NETWORK: 'testnet', NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://offline:offline@127.0.0.1:1/offline', __NEXT_PROCESSED_ENV: 'true',
  NEXT_TELEMETRY_DISABLED: '1', SENTRY_AUTH_TOKEN: '' };
const result = spawnSync(process.execPath, ['--import', './scripts/lib/require-loopback-test-db.mjs',
  '--import', './scripts/lib/offline-test-env.mjs', '--import', 'tsx', '--test', ...files],
{ env, encoding: 'utf8', timeout: 240000, maxBuffer: 20 * 1024 * 1024 });
const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
const directory = join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'job12');
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, 'offline-tests.log'), output);
for (const line of output.split(/\r?\n/)) {
  if (/^# (tests|pass|fail|cancelled|skipped|duration_ms) \d/.test(line) || /^not ok \d+ - /.test(line)) console.log(line);
}
console.log(`Offline test exit: ${result.status ?? 'failed to launch'}. Full output retained locally.`);
const registry = spawnSync(process.execPath, ['--import', './scripts/lib/offline-test-env.mjs', '--import', 'tsx', 'scripts/erc8004-mainnet-tests.ts'],
  { env, encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
writeFileSync(join(directory, 'erc8004-tests.log'), `${registry.stdout ?? ''}\n${registry.stderr ?? ''}`);
const summary = registry.stdout?.match(/erc8004-mainnet-tests: \d+ passed, \d+ failed/);
console.log(summary?.[0] ?? `ERC-8004 offline test exit: ${registry.status ?? 'failed to launch'}`);
process.exitCode = result.status === 0 && registry.status === 0 ? 0 : 1;
