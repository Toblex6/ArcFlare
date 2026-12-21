// Public visibility rule for AgentRegistry rows.
//
// Test/E2E scripts write AgentRegistry fixtures straight into the database
// (ownerNode "test"/"harness"/..., no Circle wallet, synthetic names like
// ProviderB-highTrust-* or ClientA-*). Those rows are useful for local tests
// but must never appear in public discovery, public agent cards, or public
// procurement listings.

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const TEST_OWNER_NODES = new Set([
  "test",
  "test-node",
  "harness",
  "phase2d-test",
  "ws-hard-test",
]);

// Prefixes used by scripts/ tests that seed agents directly.
const FIXTURE_NAME_RE =
  /^(Provider[BC]-(highTrust|lowTrust)|Client[AB](?:-|$)|E2E Test Agent|dh-(?:test|live)-agent|BigintProbe-)/i;

export type PublicAgentVisibilityInput = {
  ownerNode?: string | null;
  name?: string | null;
  circleWalletId?: string | null;
  merchantId?: string | null;
};

/**
 * True when an AgentRegistry row is a test fixture that must stay out of
 * public surfaces. Real agents deployed through /api/agent/deploy always
 * carry a Circle wallet id; fixtures written directly by tests do not.
 */
export function isTestFixtureAgent(agent: PublicAgentVisibilityInput | null | undefined): boolean {
  if (!agent) return true;
  const owner = String(agent.ownerNode ?? "").trim();
  if (TEST_OWNER_NODES.has(owner.toLowerCase())) return true;
  const name = String(agent.name ?? "").trim();
  if (FIXTURE_NAME_RE.test(name)) return true;
  const wallet = typeof agent.circleWalletId === "string" ? agent.circleWalletId.trim() : "";
  // No Circle wallet and an ownerNode that is not a real EVM address
  // (e.g. the deploy placeholder or arbitrary test label) = fixture.
  if (!wallet && !EVM_ADDRESS_RE.test(owner)) return true;
  return false;
}
