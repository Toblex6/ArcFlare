import { getArcNetworkName } from '@/lib/config/network';
import { isFeatureEnabled, type FeatureId } from '@/lib/config/publicFeatures';

const FEATURES_BY_TOOL: Record<string, FeatureId> = {
  agent_pay_agent: 'agents', discover_agents: 'agents', get_agent_trust: 'agents', check_treasury: 'agents',
  run_agent_payroll: 'payroll', setup_agent_subscription: 'scheduled-payments',
  create_procurement: 'procurement', apply_to_procurement: 'procurement',
  get_procurement_applicants: 'procurement', select_procurement_provider: 'procurement',
};
const ERC8183_TOOLS = new Set([
  'create_agent_job', 'submit_job_deliverable', 'complete_or_reject_job',
  'hire_from_procurement', 'provider_accept_job', 'fund_job', 'submit_job_deliverable_v2',
]);
const MAINNET_READ_TOOLS = new Set(['discover_agents', 'get_agent_trust']);

export function brainToolAvailable(name: string, env: Record<string, string | undefined> = process.env): boolean {
  if (getArcNetworkName(env) !== 'mainnet') return true;
  // A paid x402 proof authorizes buying reasoning, not spending the platform
  // agent's balance or acting as its internal service key. Until authenticated
  // caller context survives the Gateway hop, expose public discovery only.
  if (ERC8183_TOOLS.has(name) || !MAINNET_READ_TOOLS.has(name)) return false;
  const feature = FEATURES_BY_TOOL[name];
  return !feature || isFeatureEnabled(feature, env.NEXT_PUBLIC_FLAREHQ_FEATURES);
}
