import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ApiMetaRepository } from './cache/meta-repository.js';
import { loadConfig } from './config.js';
import { ApiDamageEngine } from './engine/api-damage-engine.js';
import { createServer } from './server.js';

/** Entry point for local use (Claude Code / Claude Desktop) over stdio. */
async function main(): Promise<void> {
  const config = loadConfig();
  const engine = new ApiDamageEngine({ config });
  const meta = new ApiMetaRepository({ config });
  const server = createServer({ engine, meta, config });

  await server.connect(new StdioServerTransport());
  // stdout is the protocol channel; diagnostics go to stderr only.
  process.stderr.write(`tibia-damage-mcp ready (engine: ${config.tibiatoolsApiUrl})\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`tibia-damage-mcp failed to start: ${String(error)}\n`);
  process.exit(1);
});
