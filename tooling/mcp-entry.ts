import { startMcp } from '../src/mcp.ts'

void startMcp(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Serveur MCP indisponible.')
  process.exitCode = 3
})
