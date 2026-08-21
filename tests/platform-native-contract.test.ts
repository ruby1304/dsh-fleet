import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import { canonicalSha256 } from '../src/platform/delivery.ts'
import {
  createExperimentScorecard,
  runExperiment,
  sealExperimentSuite,
  type ExperimentClock,
  type ExperimentRunRecord,
} from '../src/platform/experiment.ts'
import {
  NATIVE_BUNDLE_SCHEMA_ID,
  REQUIRED_NATIVE_TRANSFER_EXCLUSIONS,
  assertNativeExperimentBundle,
  assertNativeTransferManifest,
  verifyNativeExperimentBundle,
  verifyNativeTransferManifest,
  type NativeExperimentBundle,
  type NativeTransferFiles,
  type NativeTransferManifest,
} from '../src/platform/native-contract.ts'

const deliveryDir = 'docs/delivery/experiment-shadow-loop-v1'
const nativePath = `${deliveryDir}/native-bundle.json`
const schemaPath = `${deliveryDir}/native-bundle.schema.json`
const manifestPath = `${deliveryDir}/native-transfer-manifest.json`
const legacyPath = `${deliveryDir}/legacy-incompatibility-report.json`
const validatorPath = 'src/platform/native-contract.ts'

let nativeText: string
let schemaText: string
let manifestText: string
let legacyText: string
let validatorText: string
let native: NativeExperimentBundle
let manifest: NativeTransferManifest
let transferFiles: NativeTransferFiles

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const fileSha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

function resealEnvelope(value: NativeExperimentBundle): NativeExperimentBundle {
  value.payloadDigest = canonicalSha256(value.payload)
  return value
}

function resealRecord(value: ExperimentRunRecord): ExperimentRunRecord {
  const { recordDigest: _ignored, ...body } = value
  value.recordDigest = canonicalSha256(body)
  return value
}

class ExpandedClock implements ExperimentClock {
  private wall = Date.parse('2026-08-21T04:00:00.000Z')
  private monotonic = 0
  now(): Date { const value = new Date(this.wall); this.wall += 1; return value }
  monotonicMs(): number { return this.monotonic++ }
}

beforeAll(async () => {
  [nativeText, schemaText, manifestText, legacyText, validatorText] = await Promise.all([
    readFile(nativePath, 'utf8'),
    readFile(schemaPath, 'utf8'),
    readFile(manifestPath, 'utf8'),
    readFile(legacyPath, 'utf8'),
    readFile(validatorPath, 'utf8'),
  ])
  native = JSON.parse(nativeText) as NativeExperimentBundle
  manifest = JSON.parse(manifestText) as NativeTransferManifest
  transferFiles = {
    nativeBundle: Buffer.from(nativeText),
    schema: Buffer.from(schemaText),
    validatorImplementation: Buffer.from(validatorText),
    legacyCompatibility: Buffer.from(legacyText),
  }
})

describe('native Experiment & Shadow Loop producer contract', () => {
  it('accepts the frozen Phase 1 bundle and verifies every transfer binding', () => {
    expect(() => assertNativeExperimentBundle(native)).not.toThrow()
    expect(verifyNativeExperimentBundle(native)).toBe(true)
    expect(() => assertNativeTransferManifest(manifest, transferFiles)).not.toThrow()
    expect(verifyNativeTransferManifest(manifest, transferFiles)).toBe(true)
    expect(fileSha(nativeText)).toBe('05c3a851aa3003e1af68ba69d15d375e5ddf803a3230bef38f3e7d8fafa15f42')
    expect(native.payloadDigest).toBe('c95609336acd59c1db008dcf63907c5c33f4152ce79f4d105b7afa9ada39b8f7')
    expect(native.payload.experiment.runRecords).toHaveLength(6)
    expect(manifest.artifacts.nativeBundle).toMatchObject({
      fileSha256: fileSha(nativeText),
      payloadDigest: native.payloadDigest,
      runCount: native.payload.experiment.runRecords.length,
    })
    expect(manifest.artifacts.schema.fileSha256).toBe(fileSha(schemaText))
    expect(manifest.sourceIdentity.sourceSha256).toBe(native.payload.release.identity.sourceSha256)
    expect(manifest.producer.contractImplementation.path).toBe(validatorPath)
    expect(manifest.producer.contractImplementation.fileSha256).toBe(fileSha(validatorText))
    expect(manifest.artifacts.legacyCompatibility.fileSha256).toBe(fileSha(legacyText))
    const { manifestDigest, ...body } = manifest
    expect(manifestDigest).toBe(canonicalSha256(body))
  })

  it('keeps every fixed JSON object closed while allowing only the candidate digest map to be dynamic', () => {
    const schema = JSON.parse(schemaText) as Record<string, unknown>
    expect(schema.$id).toBe(NATIVE_BUNDLE_SCHEMA_ID)
    const dynamicPaths: string[] = []
    const visit = (value: unknown, path: string): void => {
      if (Array.isArray(value)) {
        value.forEach((item, index) => visit(item, `${path}[${index}]`))
        return
      }
      if (typeof value !== 'object' || value === null) return
      const item = value as Record<string, unknown>
      if (item.type === 'object') {
        expect(item).toHaveProperty('additionalProperties')
        if (path.endsWith('.expectedOutputDigests')) {
          expect(item.additionalProperties).toEqual({ $ref: '#/$defs/digest' })
          dynamicPaths.push(path)
        } else {
          expect(item.additionalProperties).toBe(false)
        }
      }
      for (const [key, child] of Object.entries(item)) visit(child, `${path}.${key}`)
    }
    visit(schema, '$schema')
    expect(dynamicPaths).toEqual(['$schema.$defs.case.properties.expectedOutputDigests'])
  })

  it('derives run cardinality from candidates x cases x seeds instead of fixing six records', async () => {
    const expanded = clone(native)
    const baseSuite = native.payload.experiment.suite
    const firstCandidate = baseSuite.candidates[0]
    if (firstCandidate === undefined) throw new Error('fixture candidate missing')
    const secondCandidate = {
      ...firstCandidate,
      candidateId: 'candidate-o2',
      variant: 'deterministic-fixture-adapter-2',
      implementationDigest: canonicalSha256('candidate-o2'),
    }
    const candidates = [firstCandidate, secondCandidate]
    const cases = baseSuite.cases.map(item => {
      const outputDigest = canonicalSha256({ caseId: item.caseId })
      return { ...item, expectedOutputDigests: Object.fromEntries(candidates.map(candidate => [candidate.candidateId, outputDigest])) }
    })
    const suite = sealExperimentSuite({
      schemaVersion: baseSuite.schemaVersion,
      experimentId: 'aibaji-business-auditor-phase1-expanded',
      orderSeed: baseSuite.orderSeed,
      seeds: baseSuite.seeds,
      candidates,
      cases,
    })
    const records = await runExperiment(suite, async ({ case: item }) => ({
      output: { caseId: item.caseId },
      hardGatePassed: true,
      modelInvocations: { status: 'available', value: { count: 0 }, sourceRef: 'runner://expanded-fixture' },
      toolCalls: { status: 'available', value: { count: 0, names: [] }, sourceRef: 'runner://expanded-fixture' },
      usage: { status: 'not-applicable', reasonCode: 'no-model-invocation' },
      cost: { status: 'not-applicable', reasonCode: 'no-billable-provider-call' },
      evidence: [{ type: 'frozen.fixture', digest: item.fixtureDigest, occurredAt: '2026-08-20T00:00:00.000Z', sourceRef: `fixture://${item.fixtureId}` }],
    }), new ExpandedClock())
    const scorecard = createExperimentScorecard(suite, records, '2026-08-21T04:00:00.100Z')
    expanded.occurredAt = '2026-08-21T04:00:00.000Z'
    expanded.observedAt = '2026-08-21T04:00:01.000Z'
    expanded.payload.executor.health.completedRunCount = records.length
    expanded.payload.experiment = { suite, runRecords: records, scorecard }
    expanded.payload.blockers = scorecard.gates
      .filter(gate => gate.status !== 'passed')
      .map(gate => ({ id: gate.id, status: gate.status as 'blocked' | 'deferred', reason: gate.reason }))
    expanded.payload.evidence = [
      ...candidates.map(candidate => ({ type: 'implementation', digest: candidate.implementationDigest, occurredAt: expanded.occurredAt, sourceRef: 'repo://phase1-modules' })),
      { type: 'experiment-suite', digest: suite.suiteDigest, occurredAt: expanded.occurredAt, sourceRef: 'record://experiment-suite' },
      { type: 'scorecard', digest: scorecard.scorecardDigest, occurredAt: scorecard.createdAt, sourceRef: 'record://experiment-scorecard' },
    ]
    resealEnvelope(expanded)
    expect(records).toHaveLength(12)
    expect(() => assertNativeExperimentBundle(expanded)).not.toThrow()
  })

  it.each([
    ['unknown field', (value: NativeExperimentBundle) => { (value.payload as unknown as Record<string, unknown>).unexpected = true }],
    ['raw response field', (value: NativeExperimentBundle) => { (value.payload.executor.health as unknown as Record<string, unknown>).response = 'raw' }],
    ['credential field', (value: NativeExperimentBundle) => { (value.payload.executor.health as unknown as Record<string, unknown>).apiToken = 'hidden' }],
    ['credential-like value', (value: NativeExperimentBundle) => { value.payload.executor.health.basis = 'api_key=abcdefghijklmnop' }],
    ['absolute user path', (value: NativeExperimentBundle) => { value.payload.executor.health.basis = '/Users/example/private/file' }],
    ['truth drift', (value: NativeExperimentBundle) => { (value.payload.truth as unknown as { live: boolean }).live = true }],
  ])('rejects %s after the envelope is resealed', (_name, mutate) => {
    const value = clone(native)
    mutate(value)
    resealEnvelope(value)
    expect(() => assertNativeExperimentBundle(value)).toThrow()
  })

  it('rejects missing and duplicate candidate/case/seed combinations', () => {
    const missing = clone(native)
    missing.payload.experiment.runRecords.pop()
    resealEnvelope(missing)
    expect(() => assertNativeExperimentBundle(missing)).toThrow(/candidates x cases x seeds/)

    const duplicate = clone(native)
    duplicate.payload.experiment.runRecords[5] = clone(duplicate.payload.experiment.runRecords[0] as ExperimentRunRecord)
    resealEnvelope(duplicate)
    expect(() => assertNativeExperimentBundle(duplicate)).toThrow(/duplicates a candidate\/case\/seed combination/)
  })

  it('rejects a resealed RunRecord whose reference no longer closes over the suite', () => {
    const value = clone(native)
    const record = value.payload.experiment.runRecords[0]
    if (record === undefined) throw new Error('fixture RunRecord missing')
    record.caseId = 'missing-case'
    resealRecord(record)
    resealEnvelope(value)
    expect(() => assertNativeExperimentBundle(value)).toThrow(/does not reference a suite case/)
  })

  it.each([
    ['record digest', (value: NativeExperimentBundle) => { const record = value.payload.experiment.runRecords[0]; if (record !== undefined) record.recordDigest = canonicalSha256('record-drift') }],
    ['suite digest', (value: NativeExperimentBundle) => { value.payload.experiment.suite.suiteDigest = canonicalSha256('suite-drift') }],
    ['scorecard digest', (value: NativeExperimentBundle) => { value.payload.experiment.scorecard.scorecardDigest = canonicalSha256('scorecard-drift') }],
  ])('rejects %s drift even when the envelope digest is recomputed', (_name, mutate) => {
    const value = clone(native)
    mutate(value)
    resealEnvelope(value)
    expect(() => assertNativeExperimentBundle(value)).toThrow(/digest verification failed/)
  })

  it('rejects envelope digest drift', () => {
    const value = clone(native)
    value.payload.executor.health.basis = 'tampered without resealing'
    expect(() => assertNativeExperimentBundle(value)).toThrow(/payloadDigest/)
  })

  it('rejects both Deployment and Scorecard Production promotion claims', () => {
    const deploymentClaim = clone(native)
    const deployment = deploymentClaim.payload.deployment as unknown as Record<string, unknown>
    deployment.environment = 'production'
    deployment.status = 'production'
    deployment.active = true
    const { deploymentDigest: _ignored, ...deploymentBody } = deployment
    deployment.deploymentDigest = canonicalSha256(deploymentBody)
    resealEnvelope(deploymentClaim)
    expect(() => assertNativeExperimentBundle(deploymentClaim)).toThrow(/environment|status|active/)

    const scorecardClaim = clone(native)
    const scorecard = scorecardClaim.payload.experiment.scorecard as unknown as Record<string, unknown>
    scorecard.productionPromotionAllowed = true
    const { scorecardDigest: _scorecardDigest, ...scorecardBody } = scorecard
    scorecard.scorecardDigest = canonicalSha256(scorecardBody)
    resealEnvelope(scorecardClaim)
    expect(() => assertNativeExperimentBundle(scorecardClaim)).toThrow(/productionPromotionAllowed/)
  })

  it('keeps the legacy adapter conclusion incompatible and not importable', () => {
    const legacy = JSON.parse(legacyText) as { status: string; importable: boolean }
    expect(legacy).toMatchObject({ status: 'incompatible', importable: false })
    expect(fileSha(legacyText)).toBe('1e087f3bb39bad40f765d0c11d6476a59b775e82325d00158a2a84ad28c3f7d0')
  })

  it('rejects transfer drift without relying on a self-referential file digest', () => {
    expect([...manifest.exclusions].sort()).toEqual([...REQUIRED_NATIVE_TRANSFER_EXCLUSIONS])
    const nativeDrift = { ...transferFiles, nativeBundle: Buffer.from(`${nativeText}\n`) }
    expect(verifyNativeTransferManifest(manifest, nativeDrift)).toBe(false)
    const schemaDrift = { ...transferFiles, schema: Buffer.from(`${schemaText}\n`) }
    expect(verifyNativeTransferManifest(manifest, schemaDrift)).toBe(false)
    const sourceDrift = { ...transferFiles, validatorImplementation: Buffer.from(`${validatorText}\n`) }
    expect(verifyNativeTransferManifest(manifest, sourceDrift)).toBe(false)
    const legacyDrift = { ...transferFiles, legacyCompatibility: Buffer.from(`${legacyText}\n`) }
    expect(verifyNativeTransferManifest(manifest, legacyDrift)).toBe(false)
    expect(manifest).not.toHaveProperty('fileSha256')
  })
})
