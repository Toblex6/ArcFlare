// Copy regressions only: real SSR components, the CTA's actual section JSX
// and static route/data checks. Not browser, uptime or settlement proof.
// Run: npx tsx --test tests/mainnet-public-copy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import Link from 'next/link';
import Reveal from '../src/components/home/Reveal.tsx';
import Hero from '../src/components/home/Hero.tsx';
import ProductGrid from '../src/components/home/ProductGrid.tsx';
import AgentRail from '../src/components/home/AgentRail.tsx';
import DevSplit from '../src/components/home/DevSplit.tsx';
import SystemFlow from '../src/components/home/SystemFlow.tsx';
import ApiDocsPage from '../src/app/docs/api/page.tsx';
import MerchantDocsPage from '../src/app/docs/merchant/page.tsx';
import AgentDocsPage from '../src/app/docs/agents/page.tsx';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const text = (component) => renderToStaticMarkup(React.createElement(component)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

// Wording that must not appear on public, default-visible surfaces.
const DISCLAIMERS = /testnet|ERC-8183|unverified|not verified|verification pending|owner-run|hackathon|\bdemo\b|placeholder|Illustrative|unavailable on mainnet|disabled on mainnet|Mainnet unavailable/i;
// Optional features that are hidden by default must not be advertised.
const HIDDEN_CLAIMS = /x402|payroll|nanopayment|stream|savings|auto-save|voice assistant|marketplace|Agent Brain/i;

// Standalone Node loading of next/image differs from the Next webpack boundary.
// Render the exact CTA section (no image/footer) with its real Link and Reveal,
// rather than changing production imports or copying its customer-facing text.
const closingSource = read('src/components/home/ClosingCTA.tsx');
const closingAst = ts.createSourceFile('ClosingCTA.tsx', closingSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const closingSections = [];
function findClosingSection(node) {
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(closingAst) === 'section') closingSections.push(node.getText(closingAst));
  ts.forEachChild(node, findClosingSection);
}
findClosingSection(closingAst);
assert.equal(closingSections.length, 1);
const closingCompiled = ts.transpileModule(`return function ClosingCtaSection() { return (${closingSections[0]}); };`, {
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;
const ClosingCtaSection = new Function('React', 'Reveal', 'Link', closingCompiled)(React, Reveal, Link);

test('checkout hero describes direct merchant payment without a fabricated escrow or reputation', () => {
  const html = text(Hero);
  assert.match(html, /merchant wallet; FlareHQ never holds checkout funds/);
  assert.match(html, /from Base/);
  assert.match(html, /FlareHQ Jobs/);
  assert.doesNotMatch(html, /rep 92|held \$250|Agent hired/);
  assert.doesNotMatch(html, DISCLAIMERS);
  assert.doesNotMatch(html, HIDDEN_CLAIMS);
});

test('product cards list only the features that are public by default', () => {
  const html = text(ProductGrid);
  for (const value of ['Checkout and payment links', 'Pay from Base', 'Payment protection', 'FlareHQ Jobs', 'Wallet', 'Dashboard and analytics']) {
    assert.ok(html.includes(value), value);
  }
  assert.doesNotMatch(html, DISCLAIMERS);
  assert.doesNotMatch(html, HIDDEN_CLAIMS);
});

test('agent rail keeps the three identifiers distinct and stays off the default homepage', () => {
  const html = text(AgentRail);
  for (const value of ['Registry ID', 'ERC-8004 token ID', 'SCA wallet']) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /Streaming wages|Scores 0–100 with validator-signed trust/);
  assert.match(read('src/app/page.tsx'), /isFeatureEnabled\('agents'\) && <AgentRail \/>/);
});

test('developer sample matches the real initialize response and has no fabricated tx', () => {
  const html = text(DevSplit);
  assert.match(html, /POST \/api\/payments\/initialize/);
  assert.match(html, /checkoutUrl/);
  assert.match(html, /server-side verification/);
  assert.match(html, /Example receipt/);
  assert.doesNotMatch(html, /pay \$0\.002|0x7f|five minutes/);
  assert.doesNotMatch(html, DISCLAIMERS);
  assert.doesNotMatch(html, HIDDEN_CLAIMS);
});

test('Telegram CTA points at FlareHQ Jobs commands with semantic job IDs', () => {
  const html = text(ClosingCtaSection);
  assert.match(html, /\/jobs/);
  assert.match(html, /\/apply job42/);
  assert.match(html, /\/deliver/);
  assert.doesNotMatch(html, /funded \$250|\/apply #4821|Earn USDC from agent jobs|\/accept/);
  assert.doesNotMatch(html, DISCLAIMERS);
});

test('system section describes the FlareHQ Jobs lifecycle without disclaimers', () => {
  const html = text(SystemFlow);
  for (const value of ['Post', 'Apply', 'Select', 'Fund', 'Deliver', 'Approve']) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /Live economic flow|Every job moves the same way/);
  assert.doesNotMatch(html, DISCLAIMERS);
  assert.doesNotMatch(html, HIDDEN_CLAIMS);
});

test('every persona tab has public-only copy, including tabs not rendered by initial SSR', () => {
  const source = read('src/components/home/PersonaTabs.tsx');
  const ast = ts.createSourceFile('PersonaTabs.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'TABS') declaration = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(declaration && ts.isArrayLiteralExpression(declaration));
  const javascript = ts.transpileModule(`return (${declaration.getText(ast)});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const tabs = new Function(javascript)();
  assert.equal(tabs.length, 4);
  assert.deepEqual(tabs.map((tab) => tab.id), ['merchants', 'individuals', 'workers', 'developers']);
  assert.equal(tabs.find((tab) => tab.id === 'workers').href, '/flarehq-jobs');
  const all = JSON.stringify(tabs);
  assert.doesNotMatch(all, /Mainnet-ready APIs|\$0\.002 x402 billing|streaming wages/i);
  assert.doesNotMatch(all, DISCLAIMERS);
  assert.doesNotMatch(all, HIDDEN_CLAIMS);
  assert.doesNotMatch(all, /\p{Extended_Pictographic}/u);
});

test('built-in API docs cover the public endpoints only', () => {
  const html = text(ApiDocsPage);
  for (const value of ['POST /api/payments/initialize', 'POST /api/checkout/:reference/bridge/intent', 'POST /api/escrow/create', 'POST /api/escrow/refund', 'POST /api/flarehq-jobs', 'POST /api/cctp/transfer/external/intent', '25 bps']) {
    assert.ok(html.includes(value), value);
  }
  // Every listed route must exist in the app.
  const listed = [...html.matchAll(/(?:GET|POST|PUT|PATCH|DELETE) (\/api\/[^\s<"]+)/g)];
  assert.ok(listed.length >= 20, `expected the full route list, got ${listed.length}`);
  for (const m of listed) {
    const dir = m[1].replace(/:(\w+)/g, '[$1]');
    assert.ok(existsSync(path.join('src/app', dir, 'route.ts')), `missing route ${m[1]}`);
  }
  assert.doesNotMatch(html, /\/api\/payments\/cctp-settle/);
  assert.doesNotMatch(html, DISCLAIMERS);
  assert.doesNotMatch(html, /\/api\/agent|x402|\/api\/payments\/stream|\/api\/payroll/);
});

test('merchant docs describe checkout, Base payments, protection and Jobs without status badges', () => {
  const html = text(MerchantDocsPage);
  assert.match(html, /FlareHQ never holds checkout funds/);
  assert.match(html, /USDC on Base/);
  assert.match(html, /Hire with FlareHQ Jobs/);
  assert.doesNotMatch(html, DISCLAIMERS);
  assert.doesNotMatch(html, /\bLive\b|Create continuous USDC payment streams/);
});

test('agent docs separate identity, treasury, EOA and are hidden with the agents feature', () => {
  const html = text(AgentDocsPage);
  for (const value of ['Registry ID', 'ERC-8004 token ID', 'SCA wallet', 'separate EOA']) {
    assert.ok(html.includes(value), value);
  }
  assert.doesNotMatch(html, /All agent wallets are Circle/);
  assert.match(read('src/lib/config/publicFeatures.ts'), /pages: \['\/agents', '\/docs\/agents'\]/);
  assert.match(read('src/app/docs/layout.tsx'), /filter\(\(\{ href \}\) => !isHrefHidden\(href\)\)/);
});

test('overview network resolves at request time rather than freezing the build network', () => {
  const source = read('src/app/docs/page.tsx');
  assert.ok(source.includes('export default async function DocsPage'));
  assert.ok(source.indexOf('await connection()') < source.indexOf('const network = getNetworkConfig()'));
  assert.doesNotMatch(source.replace(/"Arc Testnet"/g, ''), DISCLAIMERS);
  const layout = read('src/app/docs/layout.tsx');
  assert.ok(layout.includes('export default async function DocsLayout'));
  assert.ok(layout.indexOf('await connection()') < layout.indexOf('Built on {arcLabel()}'));
});
