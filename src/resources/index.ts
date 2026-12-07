import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolDependencies } from '../tools/tool-dependencies.js';
import { registerCreaturesHitDefaultsResource } from './creatures-hit-defaults.resource.js';
import { registerGuideResources } from './guides.resource.js';
import { registerMetaResource } from './meta.resource.js';
import { registerStatusResource } from './status.resource.js';

/**
 * Registers every read-only resource (PLANO §5.2): game data (`tibia://meta/{resource}`),
 * creatures-hit defaults, pt-BR guides and server status.
 */
export function registerResources(server: McpServer, deps: ToolDependencies): void {
  registerMetaResource(server, deps);
  registerCreaturesHitDefaultsResource(server, deps);
  registerGuideResources(server);
  registerStatusResource(server, deps);
}
