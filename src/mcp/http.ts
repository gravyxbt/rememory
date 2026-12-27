import crypto from 'node:crypto';
import type http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createProjectMemoryMcpServer } from './server.js';

interface ActiveMcpSession {
  sessionId: string;
  transport: StreamableHTTPServerTransport;
  closeServer: () => void;
  createdAtMs: number;
  lastActivityMs: number;
}

const MAX_MCP_BODY_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_IDLE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const SWEEP_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export function isAllowedLoopbackHost(hostHeader: string | undefined, expectedPort: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${expectedPort}` ||
    normalized === `localhost:${expectedPort}` ||
    normalized === `[::1]:${expectedPort}` ||
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '[::1]'
  );
}

export function isAllowedMcpOrigin(originHeader: string | undefined, expectedPort: number): boolean {
  if (!originHeader) return true;
  const normalized = originHeader.trim().toLowerCase();
  return (
    normalized === `http://127.0.0.1:${expectedPort}` ||
    normalized === `http://localhost:${expectedPort}` ||
    normalized === `http://[::1]:${expectedPort}`
  );
}

function writeJsonRpcError(
  res: http.ServerResponse,
  httpStatus: number,
  rpcCode: number,
  message: string,
): void {
  if (res.headersSent) return;
  res.writeHead(httpStatus, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(
    JSON.stringify({
      jsonrpc: '2.0',
      error: { code: rpcCode, message },
      id: null,
    }),
  );
}

async function parseJsonRequestBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_MCP_BODY_BYTES) {
        reject(new Error('MCP request body exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON in MCP request body'));
      }
    });
    req.on('error', reject);
  });
}

export interface HttpMcpRouterOptions {
  idleTtlMs?: number;
}

export class HttpMcpRouter {
  private readonly sessions = new Map<string, ActiveMcpSession>();
  private readonly idleTtlMs: number;
  private readonly sweepTimer: NodeJS.Timeout;

  constructor(opts: HttpMcpRouterOptions = {}) {
    this.idleTtlMs = opts.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.sweepTimer = setInterval(() => {
      void this.sweepIdleSessions();
    }, SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  private async cleanupSession(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    this.sessions.delete(sessionId);
    try {
      await entry.transport.close();
    } catch {
      // ignore transport close errors
    }
    try {
      entry.closeServer();
    } catch {
      // ignore sqlite close errors
    }
  }

  private async sweepIdleSessions(): Promise<void> {
    const now = Date.now();
    const expired: string[] = [];
    for (const [id, entry] of this.sessions) {
      if (now - entry.lastActivityMs > this.idleTtlMs) {
        expired.push(id);
      }
    }
    for (const id of expired) {
      await this.cleanupSession(id);
    }
  }

  async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    boundPort: number,
  ): Promise<void> {
    // DNS rebinding and cross-origin browser protection
    if (!isAllowedLoopbackHost(req.headers.host, boundPort)) {
      writeJsonRpcError(res, 403, -32000, 'Forbidden Host header (loopback only)');
      return;
    }
    if (!isAllowedMcpOrigin(req.headers.origin, boundPort)) {
      writeJsonRpcError(res, 403, -32000, 'Forbidden Origin header (loopback only)');
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const rawSessionHeader = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(rawSessionHeader) ? rawSessionHeader[0] : rawSessionHeader;

    if (method === 'POST') {
      let body: unknown;
      try {
        body = await parseJsonRequestBody(req);
      } catch (err) {
        writeJsonRpcError(res, 400, -32700, err instanceof Error ? err.message : 'Parse error');
        return;
      }

      if (sessionId) {
        const existing = this.sessions.get(sessionId);
        if (!existing) {
          writeJsonRpcError(res, 404, -32001, 'MCP session not found or expired; re-initialize.');
          return;
        }
        existing.lastActivityMs = Date.now();
        await existing.transport.handleRequest(req, res, body);
        return;
      }

      // New session must begin with an MCP initialize request
      if (!isInitializeRequest(body)) {
        writeJsonRpcError(
          res,
          400,
          -32000,
          'Bad Request: Missing mcp-session-id header for non-initialize request.',
        );
        return;
      }

      const mcpInstance = createProjectMemoryMcpServer({ mode: 'auto', transport: 'http' });
      let registeredId: string | null = null;
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (newSessionId) => {
          registeredId = newSessionId;
          const now = Date.now();
          this.sessions.set(newSessionId, {
            sessionId: newSessionId,
            transport,
            closeServer: mcpInstance.close,
            createdAtMs: now,
            lastActivityMs: now,
          });
        },
        onsessionclosed: (closedId) => {
          const entry = this.sessions.get(closedId);
          if (entry) {
            this.sessions.delete(closedId);
            try {
              entry.closeServer();
            } catch {
              // ignore
            }
          }
        },
      });

      transport.onclose = () => {
        if (registeredId && this.sessions.has(registeredId)) {
          const entry = this.sessions.get(registeredId)!;
          this.sessions.delete(registeredId);
          try {
            entry.closeServer();
          } catch {
            // ignore
          }
        }
      };

      try {
        await mcpInstance.server.connect(transport);
        await transport.handleRequest(req, res, body);
      } catch (err) {
        if (registeredId) {
          this.sessions.delete(registeredId);
        }
        try {
          mcpInstance.close();
        } catch {
          // ignore
        }
        writeJsonRpcError(
          res,
          500,
          -32603,
          err instanceof Error ? err.message : 'Internal MCP server error',
        );
      }
      return;
    }

    if (method === 'GET' || method === 'DELETE') {
      if (!sessionId) {
        writeJsonRpcError(res, 400, -32000, 'Missing mcp-session-id header.');
        return;
      }
      const existing = this.sessions.get(sessionId);
      if (!existing) {
        writeJsonRpcError(res, 404, -32001, 'MCP session not found or expired.');
        return;
      }
      existing.lastActivityMs = Date.now();
      await existing.transport.handleRequest(req, res);
      return;
    }

    res.writeHead(405, { Allow: 'GET, POST, DELETE' });
    res.end();
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweepTimer);
    const ids = [...this.sessions.keys()];
    for (const id of ids) {
      await this.cleanupSession(id);
    }
  }
}
