import { describe, expect, it } from 'vitest'
import { formatStartupOutput } from '../src/platform/startup-output.ts'

describe('platform startup output', () => {
  it('prints paths and the console URL without embedding either token', () => {
    const output = formatStartupOutput(
      'http://127.0.0.1:3214',
      '/private/console.token',
      '/private/a2a.token',
    )
    expect(output).toContain('http://127.0.0.1:3214/')
    expect(output).toContain('/private/console.token')
    expect(output).toContain('/private/a2a.token')
    expect(output).not.toContain('#token=')
    expect(output).not.toContain('opaque-secret-value')
  })
})
