// Safe offline: node --test tests/payroll-chat-parser.test.mjs
// Transpile only the dependency-free parser; never import routes, Prisma,
// wallet code, dotenv, or a real fetch implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/payrollChatParser.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(
  source.replace(/export /g, '') + '\nreturn { parsePayrollCommand };',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const { parsePayrollCommand } = new Function(compiled)();

const ADDR = `0x${'a1'.repeat(20)}`;

test('single-word name with role still parses', () => {
  const intent = parsePayrollCommand(`add flare ${ADDR} as a contractor at 2 USDC monthly`);
  assert.equal(intent.type, 'add_contractor');
  assert.equal(intent.name, 'flare');
  assert.equal(intent.address, ADDR);
  assert.equal(intent.amount, 2);
  assert.equal(intent.frequency, 'monthly');
  assert.equal(intent.intervalDays, 30);
});

test('multi-word name with role parses (previously dropped by the fallback)', () => {
  const intent = parsePayrollCommand(`Add Job14 Contractor ${ADDR} as a contractor at 0.01 USDC monthly`);
  assert.equal(intent.type, 'add_contractor');
  assert.equal(intent.name, 'Job14 Contractor');
  assert.equal(intent.amount, 0.01);
  assert.equal(intent.frequency, 'monthly');
});

test('multi-word name without a role phrase parses', () => {
  const intent = parsePayrollCommand(`add Job14 Contractor ${ADDR} at 0.01 USDC every 2 weeks`);
  assert.equal(intent.type, 'add_contractor');
  assert.equal(intent.name, 'Job14 Contractor');
  assert.equal(intent.frequency, 'weekly');
  assert.equal(intent.intervalDays, 14);
});

test('greetings stay unrecognized so they never become a contractor', () => {
  assert.equal(parsePayrollCommand('hi').type, 'unrecognized');
  assert.equal(parsePayrollCommand('hello payroll').type, 'unrecognized');
});
