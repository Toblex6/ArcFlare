// The current Agent Hub component, with named hook state and offline-only effects.
import React from 'react';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTypescript } from './load-typescript.mjs';

const discovery = loadTypescript('src/lib/discovery/consumerDiscovery.ts', {});
const lifecycle = loadTypescript('src/lib/agents/agentLifecycle.ts', { '@/lib/discovery/consumerDiscovery': discovery });
const path = 'src/app/agents/page.tsx';
const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
export function agentDeployView(overrides = {}, globals = {}) {
  const states = { activeTab: 'deploy', loading: false, ...overrides };
  const react = { ...React, useEffect() {}, useState(name, initial) {
    return [Object.hasOwn(states, name) ? states[name] : (typeof initial === 'function' ? initial() : initial), value => { states[name] = value; }];
  } };
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
    transformers: { before: [context => {
      const visit = node => {
        if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'useState') {
          return context.factory.updateVariableDeclaration(node, node.name, node.exclamationToken, node.type,
            context.factory.updateCallExpression(node.initializer, node.initializer.expression, node.initializer.typeArguments,
              [context.factory.createStringLiteral(node.name.elements[0].name.getText()), ...node.initializer.arguments]));
        }
        return ts.visitEachChild(node, visit, context);
      };
      return node => ts.visitNode(node, visit);
    }] } }).outputText;
  const dependencies = { react: { ...react, default: react }, 'next/navigation': { useRouter: () => ({ replace() {} }) },
    'next/image': { default: props => React.createElement('img', props) },
    '@/src/components/DashboardSidebar': { default: () => null },
    '@/lib/auth/returnTo': {}, '@/src/components/NetworkContext': { useArcLabel: () => 'Arc', useNetwork: () => ({ isTestnet: false }) },
    '@/src/lib/validation/validatorInbox': {}, '@/src/lib/agents/agentLifecycle': lifecycle };
  const exports = {};
  const require = id => { if (!(id in dependencies)) throw new Error(`Unmocked UI dependency: ${id}`); return dependencies[id]; };
  const fetch = globals.fetch ?? (() => { throw new Error('No network allowed in UI fixture.'); });
  const sessionStorage = globals.sessionStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };
  new Function('require', 'exports', 'fetch', 'sessionStorage', compiled)(require, exports, fetch, sessionStorage);
  const tree = exports.default();
  const find = predicate => {
    const visit = node => {
      if (!node || typeof node !== 'object') return null;
      if (predicate(node)) return node;
      for (const child of React.Children.toArray(node.props?.children)) { const found = visit(child); if (found) return found; }
      return null;
    };
    return visit(tree);
  };
  return { states, tree, find, html: () => renderToStaticMarkup(tree) };
}
