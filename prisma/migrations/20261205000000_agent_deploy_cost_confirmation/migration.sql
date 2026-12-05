-- Additive only: existing deploy intents remain recoverable and are never re-submitted.
ALTER TABLE "AgentDeployIntent" ADD COLUMN "deployment" JSONB;
