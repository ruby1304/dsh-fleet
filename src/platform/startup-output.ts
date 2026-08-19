export function formatStartupOutput(httpUrl: string, consoleTokenPath: string, a2aTokenPath: string): string {
  return [
    `Aibaji 业务 Agent: ${httpUrl}/`,
    `Console token file: ${consoleTokenPath}`,
    `A2A token file: ${a2aTokenPath}`,
  ].join('\n') + '\n'
}
