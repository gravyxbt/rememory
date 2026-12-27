import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildLaunchAgentPlist, buildSystemdUserUnit, getDaemonPaths } from '../src/daemon/manager.js';
import { ProjectRegistry } from '../src/db/registry.js';
import { createPartSketchFixtures } from '../src/fixtures/partsketch.js';
import { startUiServer, type RunningUiServer } from '../src/ui/server.js';

const cleanupDirs: string[] = [];
let runningServer: RunningUiServer | null = null;
const originalHome = process.env.PROJECT_MEMORY_HOME;

afterEach(async () => {
  if (runningServer) {
    await runningServer.close();
    runningServer = null;
  }
  if (originalHome === undefined) {
    delete process.env.PROJECT_MEMORY_HOME;
  } else {
    process.env.PROJECT_MEMORY_HOME = originalHome;
  }
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

async function connectHttpMcpClient(mcpUrl: string, name: string): Promise<{
  client: Client;
  transport: StreamableHTTPClientTransport;
}> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl));
  const client = new Client({ name, version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
  return { client, transport };
}

describe('Always-on HTTP MCP + Web UI daemon', () => {
  it('serves /health, Streamable HTTP MCP (/mcp), and isolates concurrent multi-project clients', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rememory-http-mcp-'));
    cleanupDirs.push(tempRoot);
    process.env.PROJECT_MEMORY_HOME = path.join(tempRoot, 'app-home');
    const fixtures = createPartSketchFixtures(path.join(tempRoot, 'repos'));

    // Register PartSketch repo and Research folder (leave unrelatedRepo unregistered)
    const reg = new ProjectRegistry();
    let projectAId: string;
    let projectBId: string;
    try {
      const regA = reg.registerProject({
        targetPath: fixtures.mainRepo,
        approvedRoots: [fixtures.worktreesRoot],
        pinnedDocs: ['README.md'],
      });
      const regB = reg.registerProject({
        targetPath: fixtures.researchFolder,
        kind: 'folder',
      });
      projectAId = regA.project.project_id;
      projectBId = regB.project.project_id;
    } finally {
      reg.close();
    }

    runningServer = await startUiServer({ host: '127.0.0.1', port: 0, enableMcp: true });
    expect(runningServer.mcpUrl).toBe(`${runningServer.url}/mcp`);

    // 1. Health endpoint reports daemon status
    const healthResp = await fetch(`${runningServer.url}/health`);
    expect(healthResp.status).toBe(200);
    const healthJson = (await healthResp.json()) as {
      ok: boolean;
      mcp_endpoint: string;
      active_mcp_sessions: number;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.mcp_endpoint).toBe(runningServer.mcpUrl);
    expect(healthJson.active_mcp_sessions).toBe(0);

    // 2. Connect two independent Streamable HTTP MCP clients simultaneously
    const clientA = await connectHttpMcpClient(runningServer.mcpUrl!, 'http-client-a');
    const clientB = await connectHttpMcpClient(runningServer.mcpUrl!, 'http-client-b');

    try {
      expect(runningServer.getActiveMcpSessions()).toBe(2);

      // Verify stable 6-tool surface
      const { tools } = await clientA.client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        'pm_begin',
        'pm_changes',
        'pm_checkpoint',
        'pm_record',
        'pm_resume',
        'pm_search',
      ]);

      // Without checkout_hint in shared HTTP mode, server refuses to guess from daemon cwd
      const unresolved = await clientA.client.callTool({
        name: 'pm_resume',
        arguments: { task: 'Missing checkout hint in HTTP mode' },
      });
      expect(unresolved.isError).toBe(true);
      expect((unresolved.structuredContent as { code: string }).code).toBe('SCOPE_UNRESOLVED');

      // Unregistered repo is strictly rejected
      const unreg = await clientA.client.callTool({
        name: 'pm_resume',
        arguments: { task: 'Try unregistered clone', checkout_hint: fixtures.unrelatedRepo },
      });
      expect(unreg.isError).toBe(true);
      expect((unreg.structuredContent as { code: string }).code).toBe('SCOPE_UNREGISTERED');

      // Client A resumes PartSketch repo and records a unique fact
      const resA = await clientA.client.callTool({
        name: 'pm_resume',
        arguments: {
          task: 'HTTP daemon calibration check',
          checkout_hint: fixtures.mainRepo,
          client_metadata: { provider: 'antigravity-t3', model: 'gemini-4-neon' },
        },
      });
      expect(resA.isError).toBeFalsy();
      const dataA = resA.structuredContent as { project_id: string; session: string };
      expect(dataA.project_id).toBe(projectAId);

      await clientA.client.callTool({
        name: 'pm_record',
        arguments: {
          session: dataA.session,
          kind: 'finding',
          summary: 'HTTP daemon isolated marker_http_7721',
          request_id: 'http-rec-a-1',
        },
      });

      // Client B concurrently resumes Research Folder — completely isolated from Client A
      const resB = await clientB.client.callTool({
        name: 'pm_resume',
        arguments: {
          task: 'HTTP daemon research check',
          checkout_hint: fixtures.researchFolder,
          client_metadata: { provider: 'codex-t3', model: 'gpt-5-codex' },
        },
      });
      expect(resB.isError).toBeFalsy();
      const dataB = resB.structuredContent as { project_id: string; brief: string };
      expect(dataB.project_id).toBe(projectBId);
      expect(dataB.brief).not.toContain('marker_http_7721');

      // Client B search does not see Client A's fact; Client A search DOES see it
      const searchB = await clientB.client.callTool({
        name: 'pm_search',
        arguments: { query: 'marker_http_7721' },
      });
      expect((searchB.structuredContent as { count: number }).count).toBe(0);

      const searchA = await clientA.client.callTool({
        name: 'pm_search',
        arguments: { query: 'marker_http_7721' },
      });
      expect((searchA.structuredContent as { count: number }).count).toBe(1);
    } finally {
      await clientA.transport.terminateSession().catch(() => {});
      await clientB.transport.terminateSession().catch(() => {});
      await clientA.client.close();
      await clientB.client.close();
    }

    // Sessions cleaned up after explicit DELETE termination
    expect(runningServer.getActiveMcpSessions()).toBe(0);
  }, 20000);

  it('rejects cross-origin and invalid-session requests on /mcp', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rememory-http-sec-'));
    cleanupDirs.push(tempRoot);
    process.env.PROJECT_MEMORY_HOME = path.join(tempRoot, 'app-home');

    runningServer = await startUiServer({ host: '127.0.0.1', port: 0, enableMcp: true });
    const mcpUrl = runningServer.mcpUrl!;

    // Foreign Origin rejected with 403
    const badOrigin = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(badOrigin.status).toBe(403);

    // Non-initialize POST without mcp-session-id rejected with 400
    const noSession = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    expect(noSession.status).toBe(400);

    // Unknown mcp-session-id rejected with 404
    const badSession = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': 'nonexistent-session-id',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
    });
    expect(badSession.status).toBe(404);
  });

  it('generates valid macOS launchd plist and Linux systemd unit definitions', () => {
    const paths = getDaemonPaths(4789);
    const plist = buildLaunchAgentPlist(paths);
    expect(plist).toContain('<string>com.rememory.daemon</string>');
    expect(plist).toContain('<string>serve</string>');
    expect(plist).toContain('<string>--http</string>');
    expect(plist).toContain('<string>4789</string>');
    expect(plist).toContain('<key>KeepAlive</key>');
    expect(plist).toContain('<key>RunAtLoad</key>');

    const unit = buildSystemdUserUnit(paths);
    expect(unit).toContain('serve --http --port 4789');
    expect(unit).toContain('Restart=always');
  });
});
