// Offline only: pure display fixtures + exact runbook command with injected mocks.
// Never imports a route, Prisma, a Circle client, env files, or a network client.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scheduledDueDisplay } from '../src/lib/payments/scheduledDueDisplay';

const now = Date.parse('2026-12-05T12:00:00.000Z');
const fixture = { status: 'ACTIVE', runCount: 0, maxRuns: 1, nextRunAt: '2026-12-05T12:05:00.000Z' };
let passed = 0;
async function test(name: string, check: () => unknown | Promise<unknown>) {
  await check();
  passed++;
  console.log(`PASS ${name}`);
}

async function main() {
  await test('future due uses persisted date, not now plus interval', () => {
    assert.deepEqual(scheduledDueDisplay(fixture, now), {
      iso: fixture.nextRunAt, label: 'Scheduled — awaiting due time',
    });
  });
  await test('exact due instant is eligible, not confirmed', () => {
    assert.equal(scheduledDueDisplay(fixture, Date.parse(fixture.nextRunAt)).label, 'Due — waiting for scheduler');
  });
  await test('overdue retains actual persisted timestamp', () => {
    const overdue = { ...fixture, nextRunAt: '2026-12-04T10:00:00.000Z' };
    assert.deepEqual(scheduledDueDisplay(overdue, now), { iso: overdue.nextRunAt, label: 'Due — waiting for scheduler' });
  });
  await test('equivalent timezone date normalizes to UTC', () => {
    assert.equal(scheduledDueDisplay({ ...fixture, nextRunAt: '2026-12-05T07:05:00-05:00' }, now).iso, fixture.nextRunAt);
  });
  await test('missing/invalid date never becomes epoch or Invalid Date', () => {
    for (const nextRunAt of [undefined, null, '', ' ', 'not-a-date']) {
      assert.deepEqual(scheduledDueDisplay({ ...fixture, nextRunAt }, now), { iso: null, label: 'Next due unavailable' });
    }
  });
  await test('terminal and paused states do not advertise a next run', () => {
    for (const status of ['COMPLETED', 'CANCELLED', 'PAUSED']) {
      assert.equal(scheduledDueDisplay({ ...fixture, status }, now).iso, null);
    }
  });
  await test('processing remains unconfirmed even past due', () => {
    assert.equal(scheduledDueDisplay({ ...fixture, status: 'PROCESSING' }, now).label, 'Processing — awaiting confirmation');
  });
  await test('stale ACTIVE exhausted max runs does not advertise next run', () => {
    assert.equal(scheduledDueDisplay({ ...fixture, runCount: 1 }, now).iso, null);
  });
  await test('unbounded active and unknown statuses are honest', () => {
    assert.equal(scheduledDueDisplay({ ...fixture, maxRuns: null }, now).iso, fixture.nextRunAt);
    assert.equal(scheduledDueDisplay({ ...fixture, status: 'UNKNOWN' }, now).iso, null);
    assert.equal(scheduledDueDisplay(fixture, null).iso, fixture.nextRunAt);
  });

  const page = readFileSync('src/app/scheduled/page.tsx', 'utf8');
  const doc = readFileSync('docs/payments/scheduled-payments-production-cron.md', 'utf8').replace(/\r\n/g, '\n');
  const runner = readFileSync('src/app/api/payments/scheduled/run/route.ts', 'utf8');
  const auth = readFileSync('src/lib/middleware/withApiKey.ts', 'utf8');
  await test('UI uses helper, refreshes read endpoint only, and never calls runner', () => {
    assert.ok(page.includes('scheduledDueDisplay(s, now)'));
    assert.ok(page.includes('Refresh schedules'));
    assert.ok(page.includes('Next due (UTC)'));
    assert.ok(page.includes('<time dateTime={due.iso}>'));
    assert.ok(!page.includes('/api/payments/scheduled/run'));
  });
  await test('documented active API key gate matches actual runner wiring', () => {
    assert.ok(runner.includes('export const POST = withApiKey(runScheduledHandler)'));
    assert.ok(auth.includes('req.headers.get("x-api-key")'));
    assert.ok(auth.includes('!apiKeyRecord || !apiKeyRecord.active'));
    assert.ok(doc.includes('`*/5 * * * *`'));
    assert.ok(doc.includes('global sweep'));
  });

  const command = doc.match(/```sh\nnode --input-type=module -e '\n([\s\S]*?)\n'\n```/)?.[1];
  assert.ok(command, 'exact documented command must remain extractable');
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const executeMocked = new AsyncFunction('process', 'fetch', 'console', 'AbortSignal', command);
  const fakeKey = 'offline-fixture-not-a-credential';
  const goodPayload = { success: true, dueCount: 1, executedCount: 1, failedCount: 0, results: [{ success: true }] };
  async function invoke(options: {
    env?: Record<string, string | undefined>;
    status?: number;
    payload?: unknown;
    throws?: boolean;
    badJson?: boolean;
  } = {}) {
    const processMock = { env: options.env ?? { SCHEDULED_RUN_BASE_URL: 'https://production.invalid', SCHEDULED_RUN_API_KEY: fakeKey }, exitCode: 0 };
    const calls: { url: string; init: any }[] = [];
    const logs: string[] = [];
    const timeoutToken = {};
    await executeMocked(processMock, async (url: string, init: any) => {
      calls.push({ url, init });
      if (options.throws) throw new Error(fakeKey);
      return {
        ok: (options.status ?? 200) < 400,
        json: async () => {
          if (options.badJson) throw new Error(fakeKey);
          return options.payload === undefined ? goodPayload : options.payload;
        },
      };
    }, { log: (s: string) => logs.push(s), error: (s: string) => logs.push(s) }, {
      timeout: (ms: number) => { assert.equal(ms, 240000); return timeoutToken; },
    });
    assert.ok(!logs.join('\n').includes(fakeKey), 'never log key, raw exception, or raw response');
    return { processMock, calls, logs, timeoutToken };
  }
  await test('exact command sends one authenticated POST to expected route, no redirects', async () => {
    const result = await invoke();
    assert.equal(result.processMock.exitCode, 0);
    assert.equal(result.calls.length, 1);
    assert.equal(result.calls[0].url, 'https://production.invalid/api/payments/scheduled/run');
    assert.equal(result.calls[0].init.method, 'POST');
    assert.deepEqual(result.calls[0].init.headers, { 'x-api-key': fakeKey });
    assert.equal(result.calls[0].init.redirect, 'error');
    assert.equal(result.calls[0].init.signal, result.timeoutToken);
  });
  await test('missing configuration fails without HTTP', async () => {
    for (const env of [{}, { SCHEDULED_RUN_BASE_URL: 'https://production.invalid' }, { SCHEDULED_RUN_API_KEY: fakeKey }]) {
      const result = await invoke({ env });
      assert.equal(result.processMock.exitCode, 1);
      assert.equal(result.calls.length, 0);
    }
  });
  await test('unsafe origins fail before header can be sent', async () => {
    for (const base of ['http://production.invalid', 'https://user:password@production.invalid', 'https://production.invalid/path', 'https://production.invalid?apiKey=no', 'https://production.invalid/#fragment', 'invalid']) {
      const result = await invoke({ env: { SCHEDULED_RUN_BASE_URL: base, SCHEDULED_RUN_API_KEY: fakeKey } });
      assert.equal(result.processMock.exitCode, 1);
      assert.equal(result.calls.length, 0);
    }
  });
  await test('malformed header keys fail without HTTP', async () => {
    for (const key of ['', ` ${fakeKey}`, `${fakeKey}\nInjected: value`]) {
      const result = await invoke({ env: { SCHEDULED_RUN_BASE_URL: 'https://production.invalid', SCHEDULED_RUN_API_KEY: key } });
      assert.equal(result.processMock.exitCode, 1);
      assert.equal(result.calls.length, 0);
    }
  });
  await test('HTTP authentication/runner errors never retry or expose raw body', async () => {
    for (const status of [401, 403, 429, 500]) {
      const result = await invoke({ status, payload: { error: fakeKey } });
      assert.equal(result.processMock.exitCode, 1);
      assert.equal(result.calls.length, 1);
    }
  });
  await test('HTTP 200 with transfer failure or skipped result fails closed', async () => {
    for (const payload of [
      { ...goodPayload, failedCount: 1 },
      { ...goodPayload, results: [{ success: false, error: fakeKey }] },
      { ...goodPayload, success: false },
      { ...goodPayload, dueCount: '1' },
      { ...goodPayload, executedCount: -1 },
      { ...goodPayload, results: null },
      null,
    ]) {
      assert.equal((await invoke({ payload })).processMock.exitCode, 1);
    }
  });
  await test('no due rows is successful, not evidence that a payment ran', async () => {
    const result = await invoke({ payload: { success: true, dueCount: 0, executedCount: 0, failedCount: 0, results: [] } });
    assert.equal(result.processMock.exitCode, 0);
    assert.ok(result.logs[0].includes('"executedCount":0'));
  });
  await test('network timeout/invalid JSON never retry or leak errors', async () => {
    for (const options of [{ throws: true }, { badJson: true }]) {
      const result = await invoke(options);
      assert.equal(result.processMock.exitCode, 1);
      assert.equal(result.calls.length, 1);
    }
  });
  console.log(`\n${passed}/${passed} offline scheduled due/Cron checks passed; no DB, runner, RPC, or funds used.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
