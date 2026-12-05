// Local preview of the actual rendered form with mocked state; no app server,
// authentication, database, Circle calls or live funds.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { agentDeployView } from '../tests/fixtures/agent-deploy-ui.mjs';

const theme = readFileSync(new URL('../src/app/theme.css', import.meta.url), 'utf8');
const quote = { estimatedCostUSDC: '0.012500', capUSDC: '0.100000', underCap: true, quoteId: 'offline-preview' };
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:3122');
  if (request.method !== 'GET') { response.writeHead(405); response.end(); return; }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (url.pathname === '/form') {
    const cost = url.searchParams.get('over') ? { ...quote, estimatedCostUSDC: '0.125000', underCap: false } : quote;
    const html = agentDeployView({ deployQuote: cost, deployReference: 'offline-preview-reference' }).html();
    response.end(`<!doctype html><html><head><title>Offline registration form preview</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>${theme}body{margin:0}*{box-sizing:border-box}button:focus-visible,input:focus-visible{outline:2px solid var(--primary);outline-offset:3px}</style></head><body>${html}</body></html>`);
    return;
  }
  response.end(`<!doctype html><html><head><title>Job 12 offline form sizes</title></head><body style="margin:0;font-family:system-ui">${[390, 768, 1024, 1440].map(width => `<p>${width}px form preview</p><iframe title="${width}px form" width="${width}" height="1000" src="/form" style="border:1px solid #aaa;display:block"></iframe>`).join('')}</body></html>`);
});
server.listen(3122, '127.0.0.1', () => console.log('Offline form preview: http://127.0.0.1:3122'));
