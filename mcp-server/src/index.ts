#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DuMalSceneStore } from './state.js';
import { StudioBridgeServer } from './bridge.js';
import { ColabH100Client } from './colabClient.js';
import { createDuMalMcpServer } from './server.js';

async function main(): Promise<void> {
  const bridgePort = Number(process.env.DUMAL_BRIDGE_PORT ?? '4173');
  const store = new DuMalSceneStore();
  const bridge = new StudioBridgeServer(store, bridgePort);
  const colab = new ColabH100Client();

  await bridge.start();

  const mcpServer = createDuMalMcpServer({ store, bridge, colab });
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);

  console.error('[DuMalEngine MCP] Server ready over stdio');

  const shutdown = async () => {
    await bridge.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[DuMalEngine MCP] Fatal error:', err);
  process.exit(1);
});
