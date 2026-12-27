import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('Local Web GUI server (127.0.0.1)', () => {
  it('refuses binding to non-loopback hosts', async () => {
    await expect(startUiServer({ host: '0.0.0.0', port: 0 })).rejects.toThrow(/non-loopback/i);
  });

  it('enforces CSRF token and loopback Origin checks, and supports full project review workflow', async () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-ui-test-'));
    cleanupDirs.push(tempRoot);
    process.env.PROJECT_MEMORY_HOME = path.join(tempRoot, 'app-home');
    const fixtures = createPartSketchFixtures(path.join(tempRoot, 'repos'));

    runningServer = await startUiServer({ host: '127.0.0.1', port: 0 });
    const baseUrl = runningServer.url;
    const token = runningServer.token;

    // 1. HTML page served with CSP header
    const pageResp = await fetch(`${baseUrl}/`);
    expect(pageResp.status).toBe(200);
    const html = await pageResp.text();
    expect(html).toContain('Rememory — Local Project Memory Console');
    expect(pageResp.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

    // 2. Rejects POST without CSRF token
    const noTokenResp = await fetch(`${baseUrl}/api/projects/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetPath: fixtures.mainRepo }),
    });
    expect(noTokenResp.status).toBe(403);

    // 3. Rejects foreign Origin
    const badOriginResp = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(badOriginResp.status).toBe(403);

    // 4. Dry-run register then real register
    const dryResp = await fetch(`${baseUrl}/api/projects/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: JSON.stringify({ targetPath: fixtures.mainRepo, dryRun: true }),
    });
    expect(dryResp.status).toBe(200);
    const dryJson = (await dryResp.json()) as { ok: boolean; dryRun: boolean };
    expect(dryJson.dryRun).toBe(true);

    const regResp = await fetch(`${baseUrl}/api/projects/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: JSON.stringify({
        targetPath: fixtures.mainRepo,
        approvedRoots: [fixtures.worktreesRoot],
        pinnedDocs: ['README.md', 'PLAN.md'],
      }),
    });
    expect(regResp.status).toBe(200);
    const regJson = (await regResp.json()) as { project: { project_id: string } };
    const pid = regJson.project.project_id;

    // 5. Add human-confirmed decision through UI API
    const addRecResp = await fetch(`${baseUrl}/api/projects/${pid}/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: JSON.stringify({
        kind: 'decision',
        summary: 'Use standalone worker for photo calibration.',
        rationale: 'Keeps OpenCV out of the main UI runtime.',
        evidence: ['README.md#Architecture'],
      }),
    });
    expect(addRecResp.status).toBe(200);
    const addRecJson = (await addRecResp.json()) as { record: { id: string; state: string } };
    expect(addRecJson.record.state).toBe('human_confirmed');

    // 6. Overview returns brief, verified Git, worktrees, and T3 config
    const ovResp = await fetch(`${baseUrl}/api/projects/${pid}/overview`);
    expect(ovResp.status).toBe(200);
    const ov = (await ovResp.json()) as {
      brief: { text: string };
      t3_config: { command: string; args: string[] };
      worktrees: string[];
    };
    expect(ov.brief.text).toContain('Use standalone worker for photo calibration');
    expect(ov.t3_config.args).toContain(pid);
    expect(ov.worktrees.length).toBe(2);

    // 7. FTS search via UI API finds the decision, and purge removes it cleanly
    const search1 = (await (await fetch(`${baseUrl}/api/projects/${pid}/search?q=standalone+worker`)).json()) as {
      count: number;
    };
    expect(search1.count).toBe(1);

    const purgeResp = await fetch(`${baseUrl}/api/projects/${pid}/review/purge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: JSON.stringify({ recordId: addRecJson.record.id, reason: 'UI test purge' }),
    });
    expect(purgeResp.status).toBe(200);

    const search2 = (await (await fetch(`${baseUrl}/api/projects/${pid}/search?q=standalone+worker&historical=true`)).json()) as {
      count: number;
    };
    expect(search2.count).toBe(0);

    // 8. Instructions preview -> install -> rollback via UI API
    const prevInstr = (await (
      await fetch(`${baseUrl}/api/projects/${pid}/instructions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
        body: JSON.stringify({ routes: 'codex', mode: 'preview' }),
      })
    ).json()) as { edits: Array<{ action: string }> };
    expect(prevInstr.edits[0]!.action).toBe('create');

    await fetch(`${baseUrl}/api/projects/${pid}/instructions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: JSON.stringify({ routes: 'codex', mode: 'install' }),
    });
    expect(fs.existsSync(path.join(fixtures.mainRepo, 'AGENTS.md'))).toBe(true);

    await fetch(`${baseUrl}/api/projects/${pid}/instructions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: JSON.stringify({ routes: 'codex', mode: 'rollback' }),
    });
    expect(fs.existsSync(path.join(fixtures.mainRepo, 'AGENTS.md'))).toBe(false);

    // 9. Backup via UI API
    const bakResp = await fetch(`${baseUrl}/api/projects/${pid}/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PM-Token': token },
      body: '{}',
    });
    expect(bakResp.status).toBe(200);
    const bakJson = (await bakResp.json()) as { backupDir: string };
    expect(fs.existsSync(path.join(bakJson.backupDir, 'memory.db'))).toBe(true);
  });
});
