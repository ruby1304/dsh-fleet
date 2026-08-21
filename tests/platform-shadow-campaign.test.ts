import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import { canonicalSha256 } from '../src/platform/delivery.ts'
import { scanSanitizedPayload } from '../src/platform/handoff.ts'
import type { AgentDeployment } from '../src/platform/release-deployment.ts'
import type { NativeExperimentBundle } from '../src/platform/native-contract.ts'
import {
  SHADOW_OUTBOX_EXCLUSIONS,
  SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
  appendShadowCycle,
  appendShadowDeploymentRevision,
  createShadowCampaign,
  createShadowCampaignOutbox,
  sealShadowOutboxManifest,
  verifyShadowCampaignOutbox,
  verifyShadowCampaignState,
  verifyShadowOutboxManifest,
  type ShadowCampaignOutbox,
  type ShadowCampaignState,
  type ShadowOutboxManifest,
} from '../src/platform/shadow-campaign.ts'

const nativePath = 'docs/delivery/experiment-shadow-loop-v1/native-bundle.json'
const implementationPath = 'src/platform/shadow-campaign.ts'
const checkpointPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json'
const outboxPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json'
const sourceCommit = 'b93aaca19ab2d57bf1d66427990564658b58651a'

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const fileSha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

let native: NativeExperimentBundle
let implementationText: string

beforeAll(async () => {
  const [nativeText, sourceText] = await Promise.all([
    readFile(nativePath, 'utf8'),
    readFile(implementationPath, 'utf8'),
  ])
  native = JSON.parse(nativeText) as NativeExperimentBundle
  implementationText = sourceText
})

function createState(): ShadowCampaignState {
  return createShadowCampaign(native, {
    campaignId: 'aibaji-business-auditor-shadow-v1',
    windowId: 'phase3-window-20260821',
    createdAt: native.occurredAt,
    plannedCycleCount: 14,
  })
}

function appendFullCycle(state = createState()): ShadowCampaignState {
  return appendShadowCycle(state, {
    cycleId: 'phase3-cycle-0001',
    sequence: 1,
    startedAt: native.occurredAt,
    observedAt: native.observedAt,
    runRecords: native.payload.experiment.runRecords,
  })
}

function sealDeployment(value: Omit<AgentDeployment, 'deploymentDigest'>): AgentDeployment {
  return { ...value, deploymentDigest: canonicalSha256(value) }
}

function resealState(value: ShadowCampaignState): ShadowCampaignState {
  const { stateDigest: _ignored, ...body } = value
  return { ...body, stateDigest: canonicalSha256(body) }
}

function buildManifest(state: ShadowCampaignState, outbox: ShadowCampaignOutbox): {
  manifest: ShadowOutboxManifest
  files: { checkpoint: string; outbox: string; implementation: string }
} {
  const checkpointText = `${JSON.stringify(state, null, 2)}\n`
  const outboxText = `${JSON.stringify(outbox, null, 2)}\n`
  const manifest = sealShadowOutboxManifest({
    schemaVersion: SHADOW_OUTBOX_MANIFEST_SCHEMA_VERSION,
    createdAt: state.updatedAt,
    producer: {
      project: 'dsh-fleet',
      sourceBaseCommit: sourceCommit,
      implementation: { path: implementationPath, fileSha256: fileSha(implementationText) },
    },
    artifacts: {
      checkpoint: { path: checkpointPath, fileSha256: fileSha(checkpointText), stateDigest: state.stateDigest },
      outbox: { path: outboxPath, fileSha256: fileSha(outboxText), envelopeDigest: outbox.envelopeDigest },
    },
    ingressMetadata: {
      campaignId: state.campaign.campaignId,
      sequence: outbox.sequence,
      idempotencyKey: outbox.idempotencyKey,
      authentication: 'required-external',
      authenticated: false,
    },
    exclusions: [...SHADOW_OUTBOX_EXCLUSIONS],
  })
  return { manifest, files: { checkpoint: checkpointText, outbox: outboxText, implementation: implementationText } }
}

describe('Shadow campaign runtime checkpoint', () => {
  it('derives a deterministic schedule and keeps Promotion on hold', () => {
    const initial = createState()
    expect(initial.campaign.schedule).toHaveLength(6)
    expect(new Set(initial.campaign.schedule.map(item => item.scheduleKey))).toHaveLength(6)
    expect(verifyShadowCampaignState(initial)).toBe(true)

    const state = appendFullCycle(initial)
    expect(state.cycles).toHaveLength(1)
    expect(state.cycles[0]).toMatchObject({ sequence: 1, status: 'complete', expectedRunCount: 6 })
    expect(state.partialScorecard).toMatchObject({
      plannedCycleCount: 14,
      completedCycleCount: 1,
      observedRunCount: 6,
      productionPromotionAllowed: false,
    })
    expect(Object.fromEntries(state.partialScorecard.gates.map(gate => [gate.id, gate.status]))).toMatchObject({
      'experiment.automatic': 'passed',
      'campaign.cycle-coverage': 'hold',
      'shadow.duration-7d': 'hold',
      'usage.cost-observed': 'hold',
      'review.human-blind': 'hold',
      'promotion.production': 'hold',
    })
    expect(verifyShadowCampaignState(state)).toBe(true)
  })

  it('is append-only, replay-idempotent, partial-cycle aware, and ordered', () => {
    const initial = createState()
    const input = {
      cycleId: 'phase3-cycle-0001',
      sequence: 1,
      startedAt: native.occurredAt,
      observedAt: native.observedAt,
      runRecords: native.payload.experiment.runRecords,
    }
    const state = appendShadowCycle(initial, input)
    expect(appendShadowCycle(state, input)).toBe(state)
    expect(() => appendShadowCycle(state, { ...input, runRecords: input.runRecords.slice(0, 1) })).toThrow(/conflicts/)
    expect(() => appendShadowCycle(initial, { ...input, sequence: 2 })).toThrow(/out of order/)
    expect(() => appendShadowCycle(initial, { ...input, runRecords: [input.runRecords[0]!, input.runRecords[0]!] })).toThrow(/duplicate/)

    const partial = appendShadowCycle(initial, { ...input, runRecords: input.runRecords.slice(0, 2) })
    expect(partial.cycles[0]).toMatchObject({ status: 'partial' })
    expect(partial.partialScorecard).toMatchObject({ completedCycleCount: 0, partialCycleCount: 1, observedRunCount: 2 })
  })

  it('separates frozen Release identity from mutable Deployment revisions', () => {
    const state = appendFullCycle()
    const current = native.payload.deployment
    const { deploymentDigest: _ignored, ...body } = current
    const revision = sealDeployment({
      ...clone(body),
      revision: current.revision + 1,
      updatedAt: '2026-08-21T04:00:00.000Z',
    })
    const updated = appendShadowDeploymentRevision(state, revision, revision.updatedAt)
    expect(updated.campaign.release).toEqual(state.campaign.release)
    expect(updated.deploymentHistory).toHaveLength(2)
    expect(updated.deploymentHistory[1]).toMatchObject({ sequence: 2, deploymentDigest: revision.deploymentDigest })
    expect(verifyShadowCampaignState(updated)).toBe(true)
    expect(appendShadowDeploymentRevision(updated, revision, revision.updatedAt)).toBe(updated)
  })

  it('rejects digest drift, truth drift, Production, active Deployment, and invalid ordering', () => {
    const state = appendFullCycle()
    const digestDrift = clone(state)
    digestDrift.stateRevision += 1
    expect(verifyShadowCampaignState(digestDrift)).toBe(false)

    const liveClaim = clone(state)
    liveClaim.campaign.truth.live = true as false
    const { campaignDigest: _campaignDigest, ...campaignBody } = liveClaim.campaign
    liveClaim.campaign.campaignDigest = canonicalSha256(campaignBody)
    expect(verifyShadowCampaignState(resealState(liveClaim))).toBe(false)

    const current = native.payload.deployment
    const { deploymentDigest: _ignored, ...body } = current
    for (const forged of [
      sealDeployment({ ...clone(body), environment: 'production', status: 'production', active: false, revision: current.revision + 1, updatedAt: '2026-08-21T04:00:00.000Z' }),
      sealDeployment({ ...clone(body), active: true, revision: current.revision + 1, updatedAt: '2026-08-21T04:00:00.000Z' }),
    ]) {
      expect(() => appendShadowDeploymentRevision(state, forged, forged.updatedAt)).toThrow(/active or Production/)
    }
  })

  it('produces replay-safe, digest-bound outbox metadata without claiming transfer', () => {
    const state = appendFullCycle()
    const outbox = createShadowCampaignOutbox(state)
    expect(createShadowCampaignOutbox(state)).toEqual(outbox)
    expect(outbox).toMatchObject({
      sequence: 1,
      truth: { transferPrepared: true, authenticatedTransfer: false, live: false },
      ingress: { authentication: 'required-external', authenticated: false },
    })
    expect(verifyShadowCampaignOutbox(outbox, state)).toBe(true)

    const authenticated = clone(outbox)
    authenticated.ingress.authenticated = true as false
    const { envelopeDigest: _digest, ...body } = authenticated
    authenticated.envelopeDigest = canonicalSha256(body)
    expect(verifyShadowCampaignOutbox(authenticated, state)).toBe(false)

    const { manifest, files } = buildManifest(state, outbox)
    expect(verifyShadowOutboxManifest(manifest, files)).toBe(true)
    const driftedFiles = { ...files, checkpoint: `${files.checkpoint} ` }
    expect(verifyShadowOutboxManifest(manifest, driftedFiles)).toBe(false)
    const forgedManifest = sealShadowOutboxManifest({
      ...clone(manifest),
      ingressMetadata: { ...manifest.ingressMetadata, authenticated: true as false },
    })
    expect(verifyShadowOutboxManifest(forgedManifest, files)).toBe(false)
  })

  it('rejects raw content, credentials, and absolute user paths before handoff', () => {
    expect(scanSanitizedPayload({ rawOutput: 'business text' })).not.toEqual([])
    expect(scanSanitizedPayload({ credential: 'not-a-real-secret' })).not.toEqual([])
    expect(scanSanitizedPayload({ sourceRef: '/Users/example/private/file.json' })).not.toEqual([])
  })

  it('verifies the frozen Phase 3 checkpoint and transfer manifest byte for byte', async () => {
    const manifestPath = 'docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json'
    const [checkpointText, outboxText, manifestText] = await Promise.all([
      readFile(checkpointPath, 'utf8'),
      readFile(outboxPath, 'utf8'),
      readFile(manifestPath, 'utf8'),
    ])
    const state = JSON.parse(checkpointText) as ShadowCampaignState
    const outbox = JSON.parse(outboxText) as ShadowCampaignOutbox
    const manifest = JSON.parse(manifestText) as ShadowOutboxManifest
    expect(verifyShadowCampaignState(state)).toBe(true)
    expect(verifyShadowCampaignOutbox(outbox, state)).toBe(true)
    expect(verifyShadowOutboxManifest(manifest, {
      checkpoint: checkpointText,
      outbox: outboxText,
      implementation: implementationText,
    })).toBe(true)
    expect(manifest.artifacts.checkpoint.fileSha256).toBe(fileSha(checkpointText))
    expect(manifest.artifacts.outbox.fileSha256).toBe(fileSha(outboxText))
    expect(manifest.producer.implementation.fileSha256).toBe(fileSha(implementationText))
    expect(manifest.producer.sourceBaseCommit).toBe(sourceCommit)
    expect(outbox.truth).toMatchObject({ transferPrepared: true, authenticatedTransfer: false, live: false })
  })
})
