export { parseFleetManifest, reconcileFleet } from './host/core.ts'
export { collectFleetUpdates, createUpdateMonitor, systemUpdateProbe } from './host/updates.ts'
export type { UpdateMode, UpdateProbe, UpdateRuntimeConfig } from './host/updates.ts'
export { parseAgentConfig, readAgentConfig } from './agent/config.ts'
export { createAgentPlan } from './agent/planner.ts'
export {
  canonicalJson,
  createFleetPlan,
  exactSourceKind,
  isSupportedDshVersion,
  sha256Canonical,
  validateFleetPlan,
  validateFleetPlanApproval,
} from './agent/protocol.ts'
export { applyStoredPlan, computeProfileHash, createStoredPlan, inspectAgent, readAction } from './agent/runtime.ts'
export { callAgent, createAgentClient, validateAgentTarget } from './host/agent-client.ts'
export { canonicalSha256, sealReleaseManifest, verifyReleaseManifest } from './platform/delivery.ts'
export {
  AGENT_DEPLOYMENT_SCHEMA_VERSION,
  AGENT_RELEASE_SCHEMA_VERSION,
  projectLegacyReleaseManifest,
  promoteAgentDeployment,
  splitLegacyReleaseManifest,
  verifyAgentDeployment,
  verifyImmutableAgentRelease,
} from './platform/release-deployment.ts'
export {
  EXPERIMENT_SUITE_SCHEMA_VERSION,
  RUN_RECORD_SCHEMA_VERSION,
  SCORECARD_SCHEMA_VERSION,
  createExperimentScorecard,
  runExperiment,
  sealExperimentSuite,
  verifyExperimentRunRecord,
  verifyExperimentScorecard,
  verifyExperimentSuite,
} from './platform/experiment.ts'
export {
  SANITIZED_ENVELOPE_SCHEMA_VERSION,
  scanSanitizedPayload,
  sealSanitizedEnvelope,
  verifySanitizedEnvelope,
} from './platform/handoff.ts'
export {
  NATIVE_BUNDLE_KIND,
  NATIVE_BUNDLE_SCHEMA_ID,
  NATIVE_BUNDLE_SCHEMA_VERSION,
  NATIVE_TRANSFER_MANIFEST_SCHEMA_VERSION,
  REQUIRED_NATIVE_TRANSFER_EXCLUSIONS,
  NativeContractError,
  assertNativeExperimentBundle,
  assertNativeTransferManifest,
  sealNativeTransferManifest,
  verifyNativeExperimentBundle,
  verifyNativeTransferManifest,
} from './platform/native-contract.ts'
export {
  MINIMUM_SHADOW_DURATION_MS,
  SHADOW_CAMPAIGN_CHECKPOINT_PATH,
  SHADOW_CAMPAIGN_IMPLEMENTATION_PATH,
  SHADOW_CAMPAIGN_MANIFEST_PATH,
  SHADOW_CAMPAIGN_OUTBOX_PATH,
  SHADOW_CAMPAIGN_PROJECT,
  SHADOW_CAMPAIGN_STATE_SCHEMA_VERSION,
  SHADOW_CAMPAIGN_TRANSACTION_PATH,
  SHADOW_CHECKPOINT_TRANSACTION_SCHEMA_VERSION,
  SHADOW_CYCLE_SCHEMA_VERSION,
  SHADOW_OUTBOX_EXCLUSIONS,
  SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  SHADOW_OUTBOX_SCHEMA_VERSION,
  SHADOW_SCORECARD_SCHEMA_VERSION,
  appendShadowCycle,
  appendShadowDeploymentRevision,
  assertShadowCampaignOutbox,
  assertShadowCampaignState,
  assertShadowCheckpointTransaction,
  assertShadowOutboxManifest,
  createShadowCampaign,
  createShadowCampaignOutbox,
  createShadowCheckpointTransaction,
  sealShadowOutboxManifest,
  verifyShadowCampaignOutbox,
  verifyShadowCampaignState,
  verifyShadowCheckpointTransaction,
  verifyShadowOutboxManifest,
} from './platform/shadow-campaign.ts'
export type * from './agent/config.ts'
export type * from './agent/planner.ts'
export type * from './agent/protocol.ts'
export type * from './agent/runtime.ts'
export type * from './host/agent-client.ts'
export type * from './platform/release-deployment.ts'
export type * from './platform/experiment.ts'
export type * from './platform/handoff.ts'
export type * from './platform/native-contract.ts'
export type * from './platform/shadow-campaign.ts'
export type * from './shared.ts'
