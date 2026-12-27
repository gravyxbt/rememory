import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createPartSketchFixtures } from '../fixtures/partsketch.js';
import { getPackageRoot } from '../paths.js';

interface McpClientHandle {
  client: Client;
  transport: StdioClientTransport;
  close: () => Promise<void>;
}

async function spawnMcpClient(params: {
  name: string;
  projectId: string;
  appHome: string;
  cwd: string;
}): Promise<McpClientHandle> {
  const cliPath = path.join(getPackageRoot(), 'dist', 'cli.js');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliPath, 'serve', '--project', params.projectId],
    cwd: params.cwd,
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
      HOME: process.env.HOME || os.homedir(),
      PROJECT_MEMORY_HOME: params.appHome,
    },
    stderr: 'pipe',
  });
  const client = new Client(
    { name: params.name, version: '0.1.0' },
    { capabilities: {} },
  );
  await client.connect(transport);
  return {
    client,
    transport,
    close: async () => {
      await client.close();
    },
  };
}

function runCli(args: string[], appHome: string): string {
  const cliPath = path.join(getPackageRoot(), 'dist', 'cli.js');
  return execFileSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
      HOME: process.env.HOME || os.homedir(),
      PROJECT_MEMORY_HOME: appHome,
    },
  });
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
      HOME: process.env.HOME || os.homedir(),
      GIT_AUTHOR_NAME: 'PartSketch Dev',
      GIT_AUTHOR_EMAIL: 'dev@partsketch.local',
      GIT_COMMITTER_NAME: 'PartSketch Dev',
      GIT_COMMITTER_EMAIL: 'dev@partsketch.local',
    },
  });
}

async function runDemo(): Promise<void> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'project-memory-demo-'));
  const appHome = path.join(tempRoot, 'app-home');
  const fixtures = createPartSketchFixtures(path.join(tempRoot, 'repos'));

  console.log('=== Project Memory for T3 Code — Isolated End-to-End Demo ===');
  console.log(`Isolated data dir: ${appHome}`);
  console.log(`Primary repo:      ${fixtures.mainRepo}`);
  console.log(`Linked worktree:   ${fixtures.linkedWorktree}`);
  console.log(`Unrelated repo:    ${fixtures.unrelatedRepo}\n`);

  // Register PartSketch with worktreesRoot approved & README.md pinned
  const regRaw = runCli(
    [
      'register',
      fixtures.mainRepo,
      '--approve-root',
      fixtures.worktreesRoot,
      '--pin',
      'README.md',
      '--pin',
      'PLAN.md',
      '--pin',
      'docs/calibration.md',
      '--json',
    ],
    appHome,
  );
  const reg = JSON.parse(regRaw) as { project: { project_id: string } };
  const projectId = reg.project.project_id;
  console.log(`[Setup] Registered PartSketch as ${projectId}`);

  // -------------------------------------------------------------------------
  // Step 1: Client A (Codex route simulation) discovers competing plans,
  // human confirms standalone choice, records failed check & checkpoint.
  // -------------------------------------------------------------------------
  console.log('\n--- Step 1: Client A (Codex) discovers competing plans & checkpoints ---');
  const clientA = await spawnMcpClient({
    name: 'sim-codex-client-a',
    projectId,
    appHome,
    cwd: tempRoot, // deliberately outside repo to prove checkout_hint resolution
  });

  const toolsList = await clientA.client.listTools();
  console.log(`Discovered ${toolsList.tools.length} tools: ${toolsList.tools.map((t) => t.name).join(', ')}`);

  const resA = await clientA.client.callTool({
    name: 'pm_resume',
    arguments: {
      task: 'Implement photo calibration worker and resolve architecture plan conflict',
      checkout_hint: fixtures.mainRepo,
      client_metadata: {
        provider: 'codex-t3',
        model: 'gpt-5-codex',
        thread_id: 'thr_monday_1',
      },
    },
  });
  const dataA = resA.structuredContent as Record<string, unknown>;
  const sessionA = String(dataA.session);
  const conflictsA = dataA.unresolved_conflicts as Array<{ kind: string; paths: string[] }>;
  console.log(`Client A session=${sessionA}, competing conflicts found=${conflictsA.length}`);

  const propA = await clientA.client.callTool({
    name: 'pm_record',
    arguments: {
      session: sessionA,
      kind: 'decision',
      scope: 'project',
      summary: 'Keep photo calibration in a standalone worker service instead of inside the main app.',
      rationale: 'Isolates heavy OpenCV/sharp image-processing dependencies from the main UI bundle.',
      alternatives: ['Embed photo calibration directly inside the main app (per legacy PLAN.md)'],
      evidence: ['README.md#Architecture', 'PLAN.md#Photo Calibration'],
      request_id: 'demo-a-decision-1',
    },
  });
  const propAData = propA.structuredContent as { record: { id: string; state: string } };
  console.log(`Client A proposed decision ${propAData.record.id} (state=${propAData.record.state})`);

  // Human confirms standalone choice locally via CLI review command
  runCli(
    [
      'review',
      projectId,
      'accept',
      propAData.record.id,
      '--reason',
      'Confirmed README.md supersedes legacy PLAN.md.',
    ],
    appHome,
  );
  runCli(['review', projectId, 'set-authoritative-doc', 'README.md'], appHome);
  console.log(`Local human review accepted ${propAData.record.id} and set README.md authoritative.`);

  const failA = await clientA.client.callTool({
    name: 'pm_record',
    arguments: {
      session: sessionA,
      kind: 'test_outcome',
      scope: 'work',
      summary: 'Calibration checkerboard check FAILED on fixtures/lens_24mm.json: reprojection error 1.42 px exceeds 0.45 px tolerance.',
      evidence: ['docs/calibration.md', 'src/calibration.ts'],
      request_id: 'demo-a-test-fail-1',
    },
  });
  const failRev = (failA.structuredContent as { revision: number }).revision;

  await clientA.client.callTool({
    name: 'pm_checkpoint',
    arguments: {
      session: sessionA,
      completed: 'Confirmed standalone worker split and ran initial lens_24mm calibration fixture.',
      verification: 'Checkerboard fixture check ran and FAILED (1.42 px vs 0.45 px max).',
      next_action: 'Inspect radial distortion matrix normalization in src/calibration.ts and re-run lens_24mm fixture first.',
      blockers: ['Reprojection error above threshold on 24mm lens fixture'],
      expected_revision: failRev,
      request_id: 'demo-a-chk-1',
    },
  });
  await clientA.close();
  console.log('Client A checkpointed and exited.');

  // -------------------------------------------------------------------------
  // Step 2: Client B (Antigravity / Gemini Neon fresh thread) resumes from storage
  // and records an uncommitted finding (Grok review style)
  // -------------------------------------------------------------------------
  console.log('\n--- Step 2: Client B (fresh process) resumes & records uncommitted finding ---');
  const clientB = await spawnMcpClient({
    name: 'sim-antigravity-client-b',
    projectId,
    appHome,
    cwd: tempRoot,
  });

  const resB = await clientB.client.callTool({
    name: 'pm_resume',
    arguments: {
      task: 'Continue the calibration work. What should we test first?',
      checkout_hint: fixtures.mainRepo,
      client_metadata: {
        provider: 'antigravity-t3',
        model: 'gemini-4-neon',
        thread_id: 'thr_tuesday_2',
      },
    },
  });
  const dataB = resB.structuredContent as { session: string; brief: string; brief_word_count: number; memory_revision: number };
  const sessionB = dataB.session;
  console.log(`Client B recovered brief (${dataB.brief_word_count} words, rev=${dataB.memory_revision}):\n`);
  console.log(dataB.brief);

  // Save sample brief if --write-sample-brief flag passed
  const sampleArgIdx = process.argv.indexOf('--write-sample-brief');
  if (sampleArgIdx !== -1 && process.argv[sampleArgIdx + 1]) {
    const outPath = path.resolve(process.argv[sampleArgIdx + 1]!);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(
      outPath,
      `# Sample Generated Project Memory Brief\n\nGenerated live from the isolated PartSketch demo (Client B resuming after Client A checkpointed and human confirmed the architecture decision).\n\n- **Word count:** ${dataB.brief_word_count}\n- **Memory revision:** ${dataB.memory_revision}\n\n\`\`\`text\n${dataB.brief}\n\`\`\`\n`,
      'utf8',
    );
    console.log(`\n[Saved sample brief to ${outPath}]`);
  }

  // Record a review finding without committing code + announce intended paths
  await clientB.client.callTool({
    name: 'pm_begin',
    arguments: {
      session: sessionB,
      task: 'Reviewing distortion matrix normalization',
      intended_paths: ['src/calibration.ts'],
      ttl_seconds: 2,
      request_id: 'demo-b-begin-1',
    },
  });

  await clientB.client.callTool({
    name: 'pm_record',
    arguments: {
      session: sessionB,
      kind: 'finding',
      scope: 'work',
      summary: 'Uncommitted review finding: calibrateLens skips tangential k2 coefficient, causing 1.42 px drift.',
      evidence: ['src/calibration.ts'],
      request_id: 'demo-b-finding-1',
    },
  });

  // -------------------------------------------------------------------------
  // Step 3: Client C on linked worktree sees origin-labeled finding + overlap warning
  // + stale checkpoint conflict + duplicate request_id idempotency
  // -------------------------------------------------------------------------
  console.log('\n--- Step 3: Client C on linked worktree (overlaps, conflict, idempotency) ---');
  const clientC = await spawnMcpClient({
    name: 'sim-grok-client-c',
    projectId,
    appHome,
    cwd: tempRoot,
  });

  const resC = await clientC.client.callTool({
    name: 'pm_resume',
    arguments: {
      task: 'Inspect calibration worker progress on feature branch',
      checkout_hint: fixtures.linkedWorktree,
      client_metadata: {
        provider: 'grok-acp-t3',
        model: 'grok-code',
        thread_id: 'thr_wed_3',
      },
    },
  });
  const dataC = resC.structuredContent as { session: string; memory_revision: number; brief: string };
  const sessionC = dataC.session;
  console.log(`Client C on linked worktree sees origin label: ${dataC.brief.includes('[ORIGIN:')}`);

  const beginC = await clientC.client.callTool({
    name: 'pm_begin',
    arguments: {
      session: sessionC,
      task: 'Editing calibration worker implementation',
      intended_paths: ['src/calibration.ts'],
      request_id: 'demo-c-begin-1',
    },
  });
  const beginCData = beginC.structuredContent as { overlap_warning: boolean; overlaps: unknown[] };
  console.log(`Client C overlap warning triggered: ${beginCData.overlap_warning} (${beginCData.overlaps.length} overlap)`);

  // Duplicate request_id check
  const beginCDup = await clientC.client.callTool({
    name: 'pm_begin',
    arguments: {
      session: sessionC,
      task: 'Editing calibration worker implementation',
      intended_paths: ['src/calibration.ts'],
      request_id: 'demo-c-begin-1',
    },
  });
  console.log(`Duplicate request_id replayed cleanly: ${(beginCDup.structuredContent as { replayed: boolean }).replayed}`);

  // Stale checkpoint test: Client B writes another record, Client C tries stale expected_revision
  await clientB.client.callTool({
    name: 'pm_record',
    arguments: {
      session: sessionB,
      kind: 'progress',
      summary: 'Drafted k2 matrix formula note on main checkout.',
      request_id: 'demo-b-progress-2',
    },
  });

  const staleChk = await clientC.client.callTool({
    name: 'pm_checkpoint',
    arguments: {
      session: sessionC,
      completed: 'Scaffolded worker entry point in feature branch.',
      verification: 'Not run yet.',
      next_action: 'Port k2 fix once verified.',
      expected_revision: dataC.memory_revision, // now stale!
      request_id: 'demo-c-chk-stale',
    },
  });
  console.log(`Stale checkpoint rejected: isError=${staleChk.isError}, code=${(staleChk.structuredContent as { code: string }).code}`);

  const changesC = await clientC.client.callTool({
    name: 'pm_changes',
    arguments: { session: sessionC, since_revision: dataC.memory_revision },
  });
  const latestRevC = (changesC.structuredContent as { current_revision: number }).current_revision;
  await clientC.client.callTool({
    name: 'pm_checkpoint',
    arguments: {
      session: sessionC,
      completed: 'Scaffolded worker entry point in feature branch after syncing intervening changes.',
      verification: 'Typecheck not run yet.',
      next_action: 'Apply and verify k2 distortion fix in worktree.',
      expected_revision: latestRevC,
      request_id: 'demo-c-chk-retry',
    },
  });
  console.log(`Client C synced via pm_changes and checkpointed at rev ${latestRevC + 1}.`);
  await clientC.close();

  // -------------------------------------------------------------------------
  // Step 4: Kill Client B without checkpoint, change pinned doc + Git commit,
  // restart Client D -> detects new Git commit, changed doc, incomplete work & expiry
  // -------------------------------------------------------------------------
  console.log('\n--- Step 4: Abrupt crash without checkpoint + Git commit + pinned doc edit ---');
  await clientB.close(); // closed WITHOUT calling pm_checkpoint!

  fs.appendFileSync(
    path.join(fixtures.mainRepo, 'README.md'),
    '\n## Calibration Tolerance Update\nTolerance tightened to 0.35 px for 24mm lens fixtures.\n',
  );
  git(fixtures.mainRepo, ['add', 'README.md']);
  git(fixtures.mainRepo, ['commit', '-m', 'Tighten calibration tolerance in README.md']);

  // Wait briefly for Client B's 2s advisory notice to expire
  await new Promise((r) => setTimeout(r, 2200));

  const clientD = await spawnMcpClient({
    name: 'sim-codex-client-d',
    projectId,
    appHome,
    cwd: tempRoot,
  });
  const resD = await clientD.client.callTool({
    name: 'pm_resume',
    arguments: {
      task: 'Resume calibration after interruption',
      checkout_hint: fixtures.mainRepo,
    },
  });
  const dataD = resD.structuredContent as {
    git_snapshot: { commits_since_checkpoint: unknown[]; changed_pinned_docs: unknown[] };
    uncheckpointed_sessions: unknown[];
    active_overlapping_work: unknown[];
  };
  console.log(`Client D detected new commits: ${dataD.git_snapshot.commits_since_checkpoint.length}`);
  console.log(`Client D detected changed pinned docs: ${dataD.git_snapshot.changed_pinned_docs.length}`);
  console.log(`Client D detected incomplete/uncheckpointed session: ${dataD.uncheckpointed_sessions.length}`);
  console.log(`Client B expired advisory notice cleared from active list: ${dataD.active_overlapping_work.length === 0}`);

  // -------------------------------------------------------------------------
  // Step 5: Unrelated same-name repo blocked + secret redacted + repo untouched
  // -------------------------------------------------------------------------
  console.log('\n--- Step 5: Scope isolation, secret redaction, and clean repo verification ---');
  const unrelatedRes = await clientD.client.callTool({
    name: 'pm_resume',
    arguments: {
      task: 'Try to read PartSketch memory from unrelated clone',
      checkout_hint: fixtures.unrelatedRepo,
    },
  });
  console.log(`Unrelated PartSketch repo blocked: isError=${unrelatedRes.isError}, code=${(unrelatedRes.structuredContent as { code: string }).code}`);

  const searchSecret = await clientD.client.callTool({
    name: 'pm_search',
    arguments: { query: 'FAKE1234567890' },
  });
  const searchData = searchSecret.structuredContent as { count: number };
  console.log(`Dummy secret absent from FTS index: ${searchData.count === 0}`);

  const gitStatusAfter = git(fixtures.mainRepo, ['status', '--porcelain']).trim();
  console.log(`Source repo working tree untouched by scanning: ${gitStatusAfter === ''}`);

  await clientD.close();

  // -------------------------------------------------------------------------
  // Step 6: Doctor diagnostic
  // -------------------------------------------------------------------------
  console.log('\n--- Step 6: Setup & Route Diagnostics ---');
  console.log(runCli(['doctor', projectId], appHome));

  // Cleanup temp demo folder
  fs.rmSync(tempRoot, { recursive: true, force: true });
  console.log('=== Demo completed cleanly and temporary fixtures removed. ===');
}

runDemo().catch((err) => {
  console.error('Demo failed:', err);
  process.exit(1);
});
