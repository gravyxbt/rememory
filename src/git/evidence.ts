import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSensitivePath, resolveSafeRepoRelativePath } from '../paths.js';
import { redactText, sanitizeUntrustedExcerpt } from '../redaction.js';
import type {
  CommitSummary,
  DocConflict,
  DocSnapshot,
  GitSnapshot,
  ProjectRegistration,
} from '../types.js';
import { detectGitIdentity, runGitSafe } from './identity.js';

const DEFAULT_DOC_PATTERNS: RegExp[] = [
  /^README\.md$/i,
  /^PROJECT_STATE\.md$/i,
  /^PROGRESS\.md$/i,
  /^PLAN\.md$/i,
  /^ARCHITECTURE\.md$/i,
  /^HANDOFF[^/]*\.md$/i,
  /^docs\/(handoffs?|adr|decisions?|architecture|plans?)\/[^/]+\.md$/i,
  /^docs\/[^/]+\.md$/i,
];

const MAX_SCANNED_DOCS = 20;
const MAX_DOC_BYTES = 64 * 1024;
const MAX_EXCERPT_CHARS = 500;

function extractHeadings(markdown: string): string[] {
  const headings: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (m) {
      headings.push(m[2]!.trim());
    }
    if (headings.length >= 12) break;
  }
  return headings;
}

function extractRelativeMarkdownLinks(docRelPath: string, markdown: string): string[] {
  const links = new Set<string>();
  const baseDir = path.posix.dirname(docRelPath);
  const regex = /\[[^\]]+\]\(([^)#\s]+(?:\.md)?)(?:#[^)\s]+)?\)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const rawTarget = match[1]!.trim();
    if (/^(?:https?:|mailto:|data:|#)/i.test(rawTarget)) continue;
    if (!rawTarget.toLowerCase().endsWith('.md')) continue;
    const joined = baseDir === '.' ? rawTarget : path.posix.join(baseDir, rawTarget);
    const normalized = path.posix.normalize(joined);
    if (!normalized.startsWith('../') && normalized !== '..' && !path.posix.isAbsolute(normalized)) {
      links.add(normalized);
    }
  }
  return [...links];
}

function buildCompactExcerpt(markdown: string): string {
  const lines = markdown
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('<!--'));
  const joined = lines.join(' ').replace(/\s+/g, ' ');
  if (joined.length <= MAX_EXCERPT_CHARS) return joined;
  return `${joined.slice(0, MAX_EXCERPT_CHARS - 3)}...`;
}

function parseGitLog(raw: string): CommitSummary[] {
  const commits: CommitSummary[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 4) continue;
    commits.push({
      sha: parts[0]!,
      short_sha: parts[1]!,
      date: parts[2]!,
      subject: redactText(parts.slice(3).join('\t')).text,
    });
  }
  return commits;
}

function listTrackedFilesAtHead(checkoutPath: string): Set<string> {
  try {
    const out = runGitSafe(checkoutPath, ['ls-tree', '-r', '--name-only', 'HEAD']);
    return new Set(
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

function readTrackedFileAtHead(checkoutPath: string, relPath: string): string | null {
  try {
    const content = runGitSafe(checkoutPath, ['show', `HEAD:${relPath}`]);
    if (Buffer.byteLength(content, 'utf8') > MAX_DOC_BYTES) {
      return content.slice(0, MAX_DOC_BYTES);
    }
    return content;
  } catch {
    return null;
  }
}

function detectCompetingPlanConflicts(
  docs: DocSnapshot[],
  authoritativeDoc: string | null,
): DocConflict[] {
  const conflicts: DocConflict[] = [];
  const planDocs = docs.filter((d) => /(^|\/)(plan|roadmap|old[-_]?plan)[^/]*\.md$/i.test(d.doc_path));
  const currentDocs = docs.filter((d) => /^(README|PROJECT_STATE|ARCHITECTURE)\.md$/i.test(d.doc_path));

  const mainAppRegex = /\b(in(?:side)?\s+the\s+main\s+app|monolith|embedded\s+in\s+main|inside\s+main\s+application|in-process)\b/i;
  const separateRegex = /\b(standalone|separate(?:d|s)?|isolated|decoupled|dedicated\s+worker|separate\s+service|outside\s+the\s+main\s+app)\b/i;

  for (const plan of planDocs) {
    for (const curr of currentDocs) {
      const planSaysMain = mainAppRegex.test(plan.excerpt);
      const currSaysSeparate = separateRegex.test(curr.excerpt);
      const planSaysSeparate = separateRegex.test(plan.excerpt);
      const currSaysMain = mainAppRegex.test(curr.excerpt);
      const explicitSupersede = /\b(supersed|replaced|instead\s+of|previously|no\s+longer|do\s+not\s+embed)\b/i.test(
        curr.excerpt,
      );

      if ((planSaysMain && currSaysSeparate) || (planSaysSeparate && currSaysMain) || (planSaysMain && explicitSupersede)) {
        if (authoritativeDoc && (authoritativeDoc === curr.doc_path || authoritativeDoc === plan.doc_path)) {
          continue;
        }
        conflicts.push({
          kind: 'competing_plan',
          paths: [plan.doc_path, curr.doc_path],
          description: `Competing architecture guidance between ${plan.doc_path} and ${curr.doc_path}. No authoritative source selected yet; confirm via local review.`,
          authoritative_doc: authoritativeDoc,
        });
      }
    }
  }
  return conflicts;
}

export function collectGitEvidence(params: {
  project: ProjectRegistration;
  checkoutPath: string;
  previousSnapshots: DocSnapshot[];
  lastCheckpointHeadSha?: string | null;
}): GitSnapshot {
  const now = new Date().toISOString();
  const { project, checkoutPath, previousSnapshots, lastCheckpointHeadSha } = params;

  if (project.kind === 'folder') {
    const scannedDocs = scanFolderDocs(checkoutPath, project);
    const { changedDocs, changeConflicts } = compareSnapshots(previousSnapshots, scannedDocs, project.authoritative_doc);
    const competing = detectCompetingPlanConflicts(scannedDocs, project.authoritative_doc);

    return {
      kind: 'folder',
      checkout_path: checkoutPath,
      git_common_dir: null,
      branch: null,
      head_sha: null,
      head_short_sha: null,
      is_dirty: false,
      staged_paths: [],
      unstaged_paths: [],
      untracked_paths: [],
      dirty_pinned_docs: [],
      recent_commits: [],
      commits_since_checkpoint: [],
      changed_pinned_docs: changedDocs,
      scanned_docs: scannedDocs,
      doc_conflicts: [...competing, ...changeConflicts],
      captured_at: now,
    };
  }

  const identity = detectGitIdentity(checkoutPath);
  let branch: string | null = null;
  let headSha: string | null = null;
  let headShortSha: string | null = null;

  try {
    const b = runGitSafe(checkoutPath, ['symbolic-ref', '--short', 'HEAD']).trim();
    branch = b || null;
  } catch {
    try {
      const sha = runGitSafe(checkoutPath, ['rev-parse', '--short', 'HEAD']).trim();
      branch = sha ? `detached@${sha}` : null;
    } catch {
      branch = null;
    }
  }

  try {
    headSha = runGitSafe(checkoutPath, ['rev-parse', 'HEAD']).trim() || null;
    headShortSha = headSha ? headSha.slice(0, 7) : null;
  } catch {
    headSha = null;
    headShortSha = null;
  }

  const stagedPaths: string[] = [];
  const unstagedPaths: string[] = [];
  const untrackedPaths: string[] = [];

  try {
    const statusOut = runGitSafe(checkoutPath, ['status', '--porcelain=v1', '-uall']);
    for (const line of statusOut.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const x = line[0]!;
      const y = line[1]!;
      const rawPath = line.slice(3).trim();
      const displayPath = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop()! : rawPath;
      if (x === '?' && y === '?') {
        untrackedPaths.push(displayPath);
      } else {
        if (x !== ' ' && x !== '?') stagedPaths.push(displayPath);
        if (y !== ' ' && y !== '?') unstagedPaths.push(displayPath);
      }
    }
  } catch {
    // Empty repo or status unavailable
  }

  let recentCommits: CommitSummary[] = [];
  if (headSha) {
    try {
      const logRaw = runGitSafe(checkoutPath, ['log', '-n', '5', '--format=%H%x09%h%x09%aI%x09%s']);
      recentCommits = parseGitLog(logRaw);
    } catch {
      recentCommits = [];
    }
  }

  let commitsSinceCheckpoint: CommitSummary[] = [];
  if (headSha && lastCheckpointHeadSha && lastCheckpointHeadSha !== headSha) {
    try {
      const deltaRaw = runGitSafe(checkoutPath, [
        'log',
        '-n',
        '10',
        `${lastCheckpointHeadSha}..HEAD`,
        '--format=%H%x09%h%x09%aI%x09%s',
      ]);
      commitsSinceCheckpoint = parseGitLog(deltaRaw);
    } catch {
      commitsSinceCheckpoint = [];
    }
  }

  // Scan selected tracked Markdown strictly at HEAD
  const scannedDocs: DocSnapshot[] = [];
  if (headSha) {
    const tracked = listTrackedFilesAtHead(checkoutPath);
    const candidateQueue: string[] = [];
    const queued = new Set<string>();

    const enqueue = (relPath: string) => {
      const safe = resolveSafeRepoRelativePath(checkoutPath, relPath);
      if (!safe) return;
      if (!tracked.has(safe)) return;
      if (isSensitivePath(safe)) return;
      if (queued.has(safe)) return;
      queued.add(safe);
      candidateQueue.push(safe);
    };

    for (const pinned of project.pinned_docs) {
      enqueue(pinned);
    }
    if (project.authoritative_doc) {
      enqueue(project.authoritative_doc);
    }
    for (const file of [...tracked].sort()) {
      if (DEFAULT_DOC_PATTERNS.some((re) => re.test(file))) {
        enqueue(file);
      }
    }

    let idx = 0;
    while (idx < candidateQueue.length && scannedDocs.length < MAX_SCANNED_DOCS) {
      const relPath = candidateQueue[idx++]!;
      const rawContent = readTrackedFileAtHead(checkoutPath, relPath);
      if (rawContent === null) continue;

      const hash = crypto.createHash('sha256').update(rawContent).digest('hex').slice(0, 16);
      const links = extractRelativeMarkdownLinks(relPath, rawContent);
      for (const link of links) {
        enqueue(link);
      }

      const redactedRes = redactText(rawContent);
      const sanitizedRes = sanitizeUntrustedExcerpt(redactedRes.text);
      const headings = extractHeadings(sanitizedRes.text);
      const excerpt = buildCompactExcerpt(sanitizedRes.text);

      scannedDocs.push({
        doc_path: relPath,
        source_commit: headSha,
        content_hash: hash,
        headings,
        excerpt,
        links,
        injection_flags: sanitizedRes.flags,
        redacted: redactedRes.redacted,
        authoritative: project.authoritative_doc === relPath,
        scanned_at: now,
      });
    }
  }

  const dirtySet = new Set([...stagedPaths, ...unstagedPaths]);
  const scannedPathSet = new Set(scannedDocs.map((d) => d.doc_path));
  const dirtyPinnedDocs = [...dirtySet].filter(
    (p) => project.pinned_docs.includes(p) || scannedPathSet.has(p),
  );

  const { changedDocs, changeConflicts } = compareSnapshots(
    previousSnapshots,
    scannedDocs,
    project.authoritative_doc,
  );
  const competingConflicts = detectCompetingPlanConflicts(scannedDocs, project.authoritative_doc);

  const dirtyDocConflicts: DocConflict[] = dirtyPinnedDocs.map((docPath) => ({
    kind: 'dirty_pinned_doc',
    paths: [docPath],
    description: `Document ${docPath} has uncommitted working-tree changes; committed HEAD evidence may be stale.`,
    authoritative_doc: project.authoritative_doc,
  }));

  return {
    kind: 'git',
    checkout_path: checkoutPath,
    git_common_dir: identity?.gitCommonDir ?? project.git_common_dir,
    branch,
    head_sha: headSha,
    head_short_sha: headShortSha,
    is_dirty: stagedPaths.length > 0 || unstagedPaths.length > 0 || untrackedPaths.length > 0,
    staged_paths: stagedPaths,
    unstaged_paths: unstagedPaths,
    untracked_paths: untrackedPaths,
    dirty_pinned_docs: dirtyPinnedDocs,
    recent_commits: recentCommits,
    commits_since_checkpoint: commitsSinceCheckpoint,
    changed_pinned_docs: changedDocs,
    scanned_docs: scannedDocs,
    doc_conflicts: [...competingConflicts, ...changeConflicts, ...dirtyDocConflicts],
    captured_at: now,
  };
}

function compareSnapshots(
  previousSnapshots: DocSnapshot[],
  currentSnapshots: DocSnapshot[],
  authoritativeDoc: string | null,
): {
  changedDocs: GitSnapshot['changed_pinned_docs'];
  changeConflicts: DocConflict[];
} {
  const prevMap = new Map(previousSnapshots.map((s) => [s.doc_path, s]));
  const changedDocs: GitSnapshot['changed_pinned_docs'] = [];
  const changeConflicts: DocConflict[] = [];

  for (const curr of currentSnapshots) {
    const prev = prevMap.get(curr.doc_path);
    if (prev && prev.content_hash !== curr.content_hash) {
      changedDocs.push({
        doc_path: curr.doc_path,
        previous_commit: prev.source_commit,
        current_commit: curr.source_commit,
        previous_hash: prev.content_hash,
        current_hash: curr.content_hash,
      });
      changeConflicts.push({
        kind: 'changed_since_snapshot',
        paths: [curr.doc_path],
        description: `Pinned/tracked document ${curr.doc_path} changed since last snapshot (${prev.source_commit.slice(0, 7)} -> ${curr.source_commit.slice(0, 7)}). Verify prior notes against updated doc.`,
        authoritative_doc: authoritativeDoc,
      });
    }
  }
  return { changedDocs, changeConflicts };
}

function scanFolderDocs(folderRoot: string, project: ProjectRegistration): DocSnapshot[] {
  const now = new Date().toISOString();
  const results: DocSnapshot[] = [];
  const candidates = new Set<string>(project.pinned_docs);

  try {
    for (const entry of fs.readdirSync(folderRoot, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        candidates.add(entry.name);
      }
    }
    const docsDir = path.join(folderRoot, 'docs');
    if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
      for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          candidates.add(`docs/${entry.name}`);
        }
      }
    }
  } catch {
    return results;
  }

  for (const rel of [...candidates].sort()) {
    if (results.length >= MAX_SCANNED_DOCS) break;
    const safe = resolveSafeRepoRelativePath(folderRoot, rel);
    if (!safe) continue;
    const full = path.join(folderRoot, safe);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const raw = fs.readFileSync(full, 'utf8').slice(0, MAX_DOC_BYTES);
    const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
    const redactedRes = redactText(raw);
    const sanitizedRes = sanitizeUntrustedExcerpt(redactedRes.text);
    results.push({
      doc_path: safe,
      source_commit: 'folder-manual',
      content_hash: hash,
      headings: extractHeadings(sanitizedRes.text),
      excerpt: buildCompactExcerpt(sanitizedRes.text),
      links: extractRelativeMarkdownLinks(safe, raw),
      injection_flags: sanitizedRes.flags,
      redacted: redactedRes.redacted,
      authoritative: project.authoritative_doc === safe,
      scanned_at: now,
    });
  }
  return results;
}
