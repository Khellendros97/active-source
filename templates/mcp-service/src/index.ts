import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const hostname = process.env.HOSTNAME ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 0);
const sessions = new Map<string, StreamableHTTPServerTransport>();

const createMcpServer = () => {
  const server = new McpServer({ name: 'activesource-generated-service', version: '1.0.0' });
  server.registerTool('health', { description: 'Reports service health', inputSchema: {} }, async () => ({ content: [{ type: 'text', text: 'ok' }] }));
  server.registerTool('echo', { description: 'Echoes text', inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: 'text', text }] }));
  return server;
};

createServer(async (request, response) => {
  if (request.url !== '/mcp') { response.writeHead(404).end(); return; }
  const sessionId = request.headers['mcp-session-id'];
  let transport = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined;
  if (!transport && request.method === 'POST') {
    transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => { sessions.set(id, transport!); } });
    transport.onclose = () => { if (transport?.sessionId) sessions.delete(transport.sessionId); };
    await createMcpServer().connect(transport);
  }
  if (!transport) { response.writeHead(400).end('Missing or invalid MCP session'); return; }
  await transport.handleRequest(request, response);
}).listen(port, hostname);
