import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentDeployView } from './fixtures/agent-deploy-ui.mjs';
const quote = { estimatedCostUSDC: '0.012500', capUSDC: '0.100000', underCap: true, quoteId: 'offline-quote' };

test('cost and cap precede the action; owner confirmation is explicit and accessible', () => {
  const view = agentDeployView({ deployQuote: quote }); const html = view.html();
  assert.ok(html.indexOf('Estimated registration cost:') < html.indexOf('Refresh cost estimate'));
  assert.ok(html.indexOf('Registration cap:') < html.indexOf('Refresh cost estimate'));
  assert.match(html, /type="checkbox"/); assert.match(html, /I confirm registration/);
  assert.match(html, /first-transaction overhead/); assert.match(html, /25% buffer/);
  assert.match(html, /for="deploy-agent-name"/);
});
test('over-cap UI never offers confirmation or a register action', () => {
  const html = agentDeployView({ deployQuote: { ...quote, underCap: false, estimatedCostUSDC: '0.120000' } }).html();
  assert.doesNotMatch(html, /type="checkbox"|Confirm and register agent/);
  assert.match(html, /Registration is blocked/); assert.match(html, /Refresh cost estimate/);
});
test('fallback UI reports assumptions, unknown overhead and unverified payment source', () => {
  const html = agentDeployView({ deployQuote: { ...quote, estimationMethod: 'conservative-register-gas', assumedGasLimit: '1000000', bufferPercent: 100 } }).html();
  assert.match(html, /1000000 gas × 2 \(100% buffer\)/);
  assert.match(html, /overhead is not independently verified/);
  assert.match(html, /not a guaranteed execution-cost ceiling/);
  assert.match(html, /Payment source unverified/);
  assert.match(html, /does not establish wallet-paid fees or Gas Station sponsorship/);
  assert.doesNotMatch(html, /25% buffer|Includes reported smart-wallet/);
});
test('UI never promotes sponsorship flags or unsubstantiated payer labels to evidence', () => {
  for (const sponsored of [true, false]) {
    const html = agentDeployView({ deployQuote: { ...quote, gasStationEnabled: sponsored, sponsored, paymentSource: sponsored ? 'gas-station' : 'wallet' } }).html();
    assert.match(html, /Payment source unverified/);
    assert.doesNotMatch(html, /Gas Station sponsored|Wallet-paid|wallet’s gas payer covers/);
  }
  const success = agentDeployView({ deployResult: { agent: { name: 'Offline test' }, sponsored: true } }).html();
  assert.match(success, /Registration fee payment source/);
  assert.match(success, /Unverified \(registration response does not identify the fee payer\)/);
});
test('actual submit handler retains one reference across failed requests and sends confirmation only after owner checks', async () => {
  const sent = [], storage = new Map();
  const sessionStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const globals = { sessionStorage, fetch: async (_url, request) => { sent.push(JSON.parse(request.body)); throw new Error('Offline simulated transport failure'); } };
  for (let index = 0; index < 2; index++) {
    const view = agentDeployView({}, globals);
    await view.find(node => node.type === 'button' && node.props.onClick?.name === 'deployAgent').props.onClick();
  }
  assert.equal(sent[0].idempotencyKey, sent[1].idempotencyKey);
  assert.equal(sent[0].action, 'estimate'); assert.equal(sent[0].confirmed, false);
  const confirmed = agentDeployView({ deployQuote: quote, deployConfirmed: true }, globals);
  await confirmed.find(node => node.type === 'button' && node.props.onClick?.name === 'deployAgent').props.onClick();
  assert.equal(sent[2].action, 'register'); assert.equal(sent[2].confirmed, true);
  assert.equal(sent[2].quoteId, quote.quoteId); assert.equal(sent[2].idempotencyKey, sent[0].idempotencyKey);
});
