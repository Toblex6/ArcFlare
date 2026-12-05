// All entry points use the same estimate-and-confirm form.
export default function AgentDeployer() {
  return (
    <div className="max-w-2xl mx-auto p-6">
      <h2 className="text-xl font-semibold mb-2">Create an ERC-8004 agent</h2>
      <p className="text-sm mb-4">Provision a wallet, review the registration cost and cap, then confirm registration in the Agent Hub.</p>
      <a href="/agents?tab=deploy" className="underline">Open agent creation</a>
    </div>
  );
}
