export interface UiPageParams {
  csrfToken: string;
  appHome: string;
}

export function renderUiHtml(params: UiPageParams): string {
  const safeToken = JSON.stringify(params.csrfToken);
  const safeAppHome = JSON.stringify(params.appHome);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Rememory — Local Project Memory Console</title>
  <style>
    :root {
      --bg: #0f1117;
      --bg-elev: #161a23;
      --bg-card: #1b202c;
      --bg-input: #11151e;
      --border: #2a3142;
      --border-strong: #3a445b;
      --text: #e6ebf5;
      --text-muted: #98a3b8;
      --accent: #6aa4ff;
      --accent-soft: rgba(106, 164, 255, 0.14);
      --green: #3dd68c;
      --green-soft: rgba(61, 214, 140, 0.14);
      --amber: #f5b942;
      --amber-soft: rgba(245, 185, 66, 0.14);
      --red: #f76c75;
      --red-soft: rgba(247, 108, 117, 0.14);
      --purple: #b58cff;
      --purple-soft: rgba(181, 140, 255, 0.14);
      --radius: 10px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; height: 100%;
      background: var(--bg); color: var(--text);
      font-family: var(--sans); font-size: 14px; line-height: 1.5;
    }
    .app {
      display: grid;
      grid-template-columns: 270px 1fr;
      height: 100vh;
      overflow: hidden;
    }
    aside {
      background: var(--bg-elev);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .brand {
      padding: 16px 16px 12px;
      border-bottom: 1px solid var(--border);
    }
    .brand h1 {
      margin: 0; font-size: 15px; font-weight: 700; letter-spacing: 0.01em;
      display: flex; align-items: center; gap: 8px;
    }
    .dot-local {
      width: 8px; height: 8px; border-radius: 999px; background: var(--green);
      box-shadow: 0 0 8px var(--green);
      display: inline-block;
    }
    .brand-sub {
      font-size: 11px; color: var(--text-muted); margin-top: 4px;
      font-family: var(--mono); word-break: break-all;
    }
    .sidebar-actions {
      padding: 12px 14px;
      display: flex; gap: 8px;
      border-bottom: 1px solid var(--border);
    }
    .project-list {
      flex: 1; overflow-y: auto; padding: 10px;
      display: flex; flex-direction: column; gap: 6px;
    }
    .project-item {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text);
      text-align: left;
      cursor: pointer;
      width: 100%;
      transition: background 0.12s, border-color 0.12s;
    }
    .project-item:hover { background: var(--bg-card); border-color: var(--border); }
    .project-item.active { background: var(--accent-soft); border-color: var(--accent); }
    .project-item-top {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      font-weight: 600; font-size: 13.5px;
    }
    .project-item-meta {
      margin-top: 4px; font-size: 11.5px; color: var(--text-muted);
      display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
    }
    .sidebar-footer {
      padding: 10px 14px;
      border-top: 1px solid var(--border);
      font-size: 11px;
      color: var(--text-muted);
    }
    main {
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }
    header.topbar {
      padding: 12px 22px;
      border-bottom: 1px solid var(--border);
      background: var(--bg-elev);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .topbar-left { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .topbar-title { font-size: 16px; font-weight: 700; margin: 0; }
    .tabs {
      display: flex; gap: 4px; padding: 0 22px;
      background: var(--bg-elev);
      border-bottom: 1px solid var(--border);
      overflow-x: auto;
    }
    .tab-btn {
      background: transparent; border: none; color: var(--text-muted);
      padding: 10px 14px; font-size: 13px; font-weight: 600; cursor: pointer;
      border-bottom: 2px solid transparent; white-space: nowrap;
      display: inline-flex; align-items: center; gap: 6px;
    }
    .tab-btn:hover { color: var(--text); }
    .tab-btn.active { color: var(--accent); border-bottom-color: var(--accent); }
    .content {
      flex: 1; overflow-y: auto; padding: 20px 22px 40px;
    }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
    .stack { display: flex; flex-direction: column; gap: 16px; }
    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    .card-header {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      margin-bottom: 12px; flex-wrap: wrap;
    }
    .card-title { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: 0.01em; }
    .muted { color: var(--text-muted); }
    .mono { font-family: var(--mono); font-size: 12px; }
    .badge {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
      border: 1px solid transparent;
    }
    .badge-blue { background: var(--accent-soft); color: var(--accent); border-color: rgba(106,164,255,0.3); }
    .badge-green { background: var(--green-soft); color: var(--green); border-color: rgba(61,214,140,0.3); }
    .badge-amber { background: var(--amber-soft); color: var(--amber); border-color: rgba(245,185,66,0.3); }
    .badge-red { background: var(--red-soft); color: var(--red); border-color: rgba(247,108,117,0.3); }
    .badge-purple { background: var(--purple-soft); color: var(--purple); border-color: rgba(181,140,255,0.3); }
    .badge-neutral { background: rgba(152,163,184,0.12); color: var(--text-muted); border-color: var(--border); }

    button.btn {
      background: var(--bg-input);
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      padding: 6px 12px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.12s, border-color 0.12s;
      display: inline-flex; align-items: center; gap: 6px;
    }
    button.btn:hover { background: #22293a; border-color: var(--accent); }
    button.btn-primary { background: var(--accent); color: #0b1020; border-color: var(--accent); }
    button.btn-primary:hover { background: #82b4ff; }
    button.btn-green { background: var(--green-soft); color: var(--green); border-color: rgba(61,214,140,0.4); }
    button.btn-green:hover { background: rgba(61,214,140,0.24); }
    button.btn-danger { background: var(--red-soft); color: var(--red); border-color: rgba(247,108,117,0.4); }
    button.btn-danger:hover { background: rgba(247,108,117,0.24); }
    button.btn-sm { padding: 4px 9px; font-size: 11.5px; }

    input, select, textarea {
      background: var(--bg-input);
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      padding: 7px 10px;
      font-family: var(--sans);
      font-size: 13px;
      outline: none;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--accent); }
    textarea { width: 100%; resize: vertical; }
    pre.code-box {
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      margin: 0;
      overflow-x: auto;
    }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .field label { font-size: 12px; font-weight: 600; color: var(--text-muted); }
    .item-box {
      border: 1px solid var(--border);
      background: rgba(15, 17, 23, 0.45);
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 10px;
    }
    .item-box:last-child { margin-bottom: 0; }
    .kv-grid {
      display: grid; grid-template-columns: 140px 1fr; gap: 6px 12px; font-size: 13px;
    }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td {
      text-align: left; padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th { color: var(--text-muted); font-weight: 600; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.04em; }
    .empty-state {
      text-align: center; padding: 48px 20px; color: var(--text-muted);
    }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(0, 0, 0, 0.65);
      display: none; align-items: center; justify-content: center; z-index: 100;
      padding: 20px;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--bg-card); border: 1px solid var(--border-strong);
      border-radius: 12px; width: 100%; max-width: 560px; max-height: 88vh; overflow-y: auto;
      padding: 20px;
    }
    .toast {
      position: fixed; bottom: 20px; right: 20px; z-index: 200;
      background: var(--bg-elev); border: 1px solid var(--accent);
      color: var(--text); padding: 10px 14px; border-radius: 8px;
      box-shadow: 0 8px 28px rgba(0,0,0,0.45);
      display: none; max-width: 420px; font-size: 13px;
    }
    .toast.show { display: block; }
    .toast.error { border-color: var(--red); color: var(--red); }
    @media (max-width: 820px) {
      .app { grid-template-columns: 1fr; }
      aside { display: none; }
    }
  </style>
</head>
<body>
<div class="app">
  <aside>
    <div class="brand">
      <h1><span class="dot-local"></span> Rememory</h1>
      <div class="brand-sub" id="dataDirLabel">Local-only • 127.0.0.1</div>
    </div>
    <div class="sidebar-actions">
      <button class="btn btn-primary" style="flex:1" id="openRegisterBtn">+ Register Project</button>
      <button class="btn" id="refreshAllBtn" title="Refresh projects">↻</button>
    </div>
    <div class="project-list" id="projectList"></div>
    <div class="sidebar-footer">
      Bound to <code>127.0.0.1</code> only. Never writes to <code>~/.t3/userdata/settings.json</code>.
    </div>
  </aside>

  <main>
    <header class="topbar">
      <div class="topbar-left">
        <h2 class="topbar-title" id="activeProjectTitle">Select or register a project</h2>
        <span class="badge badge-neutral mono" id="activeProjectIdBadge" style="display:none"></span>
        <span class="badge badge-blue" id="activeRevisionBadge" style="display:none"></span>
      </div>
      <div class="row" id="topbarControls" style="display:none">
        <select id="checkoutSelect" title="Active checkout or linked worktree"></select>
        <button class="btn" id="refreshProjectBtn">↻ Refresh</button>
      </div>
    </header>

    <nav class="tabs" id="tabBar" style="display:none">
      <button class="tab-btn active" data-tab="overview">Where I'm At</button>
      <button class="tab-btn" data-tab="review">Decisions &amp; Review <span class="badge badge-amber" id="pendingBadge" style="display:none">0</span></button>
      <button class="tab-btn" data-tab="records">Search &amp; History</button>
      <button class="tab-btn" data-tab="setup">T3 Setup &amp; Rules</button>
      <button class="tab-btn" data-tab="diagnostics">Activity &amp; Diagnostics</button>
    </nav>

    <div class="content" id="mainContent">
      <div class="empty-state">
        <h3>Welcome to Rememory</h3>
        <p>Register a Git repository or folder on the left to inspect briefs, checkpoints, decisions, and copyable T3 Code configuration.</p>
      </div>
    </div>
  </main>
</div>

<!-- Register Project Modal -->
<div class="modal-backdrop" id="registerModal">
  <div class="modal">
    <div class="card-header">
      <h3 class="card-title">Register Project</h3>
      <button class="btn btn-sm" id="closeRegisterBtn">✕</button>
    </div>
    <div class="field">
      <label>Absolute Repository or Folder Path *</label>
      <input id="regPath" placeholder="/path/to/your/repo" />
    </div>
    <div class="row">
      <div class="field" style="flex:1">
        <label>Display Name (optional)</label>
        <input id="regName" placeholder="Auto-detected from folder" />
      </div>
      <div class="field" style="width:150px">
        <label>Scope Kind</label>
        <select id="regKind">
          <option value="">Auto-detect</option>
          <option value="git">Git repository</option>
          <option value="folder">Manual folder (no Git)</option>
        </select>
      </div>
    </div>
    <div class="field">
      <label>Pinned Tracked Docs (comma-separated, optional)</label>
      <input id="regPinned" placeholder="README.md, docs/architecture.md" />
    </div>
    <div class="field">
      <label>Additional Approved Worktree Root(s) (comma-separated, optional)</label>
      <input id="regRoots" placeholder="/path/to/worktrees" />
    </div>
    <div class="item-box" style="margin-top:8px">
      <div style="font-size:12px; font-weight:700; margin-bottom:6px">One-Click Onboarding Options</div>
      <label class="row" style="font-size:12.5px; margin-bottom:4px; cursor:pointer"><input type="checkbox" id="regAutoPinReadme" checked /> Auto-pin <code>README.md</code> if present</label>
      <label class="row" style="font-size:12.5px; margin-bottom:4px; cursor:pointer"><input type="checkbox" id="regInstallAgents" checked /> Install managed <code>AGENTS.md</code> policy (Codex, Antigravity, Grok)</label>
      <label class="row" style="font-size:12.5px; cursor:pointer"><input type="checkbox" id="regInstallGemini" /> Also install <code>GEMINI.md</code> companion block (Antigravity fallback)</label>
    </div>
    <div class="row" style="justify-content:flex-end; margin-top:12px">
      <button class="btn" id="regDryRunBtn">Dry-Run Preview</button>
      <button class="btn btn-primary" id="regSubmitBtn">Register &amp; Onboard</button>
    </div>
    <pre class="code-box" id="regPreviewBox" style="display:none; margin-top:12px"></pre>
  </div>
</div>

<div class="toast" id="toast"></div>

<script>
(() => {
  const CSRF_TOKEN = ${safeToken};
  const APP_HOME = ${safeAppHome};

  const state = {
    projects: [],
    activeProjectId: null,
    activeTab: 'overview',
    selectedCheckout: '',
    briefTask: 'Resume current project work',
    overview: null,
    health: null,
    searchQuery: '',
    searchScope: 'all',
    searchHistorical: false,
    searchResults: null,
    instructionPreview: null,
  };

  document.getElementById('dataDirLabel').textContent = APP_HOME;

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg, isError = false) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3600);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.method && opts.method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      headers['X-PM-Token'] = CSRF_TOKEN;
    }
    const resp = await fetch(path, { ...opts, headers });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || ('HTTP ' + resp.status));
    }
    return data;
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied ' + label + ' to clipboard');
    } catch {
      showToast('Clipboard blocked — copy from text box manually', true);
    }
  }

  function stateBadge(s) {
    const map = {
      human_confirmed: 'badge-green',
      observed: 'badge-blue',
      agent_reported: 'badge-purple',
      proposed: 'badge-amber',
      rejected: 'badge-red',
      superseded: 'badge-neutral',
    };
    return '<span class="badge ' + (map[s] || 'badge-neutral') + '">' + esc(s) + '</span>';
  }

  function renderSidebar() {
    const list = document.getElementById('projectList');
    if (state.projects.length === 0) {
      list.innerHTML = '<div class="muted" style="padding:14px; font-size:12.5px">No projects registered yet.<br/>Click <b>+ Register Project</b> above.</div>';
      return;
    }
    list.innerHTML = state.projects.map(p => {
      const active = p.project_id === state.activeProjectId ? ' active' : '';
      const pending = p.proposed_count > 0 ? '<span class="badge badge-amber">' + p.proposed_count + ' review</span>' : '';
      const notices = p.active_notices_count > 0 ? '<span class="badge badge-purple">' + p.active_notices_count + ' active</span>' : '';
      return '<button class="project-item' + active + '" data-pid="' + esc(p.project_id) + '">' +
        '<div class="project-item-top"><span>' + esc(p.name) + '</span><span class="badge badge-neutral">' + esc(p.kind) + '</span></div>' +
        '<div class="project-item-meta"><span class="mono">rev ' + esc(p.revision) + '</span>' + pending + notices + '</div>' +
        '</button>';
    }).join('');

    list.querySelectorAll('.project-item').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeProjectId = btn.dataset.pid;
        state.selectedCheckout = '';
        state.searchResults = null;
        state.instructionPreview = null;
        loadOverview();
      });
    });
  }

  function renderTopbar() {
    const titleEl = document.getElementById('activeProjectTitle');
    const idBadge = document.getElementById('activeProjectIdBadge');
    const revBadge = document.getElementById('activeRevisionBadge');
    const controls = document.getElementById('topbarControls');
    const tabBar = document.getElementById('tabBar');
    const pendingBadge = document.getElementById('pendingBadge');

    if (!state.overview) {
      titleEl.textContent = 'Select or register a project';
      idBadge.style.display = 'none';
      revBadge.style.display = 'none';
      controls.style.display = 'none';
      tabBar.style.display = 'none';
      return;
    }

    const p = state.overview.project;
    titleEl.textContent = p.name;
    idBadge.textContent = p.project_id;
    idBadge.style.display = 'inline-flex';
    revBadge.textContent = 'rev ' + state.overview.revision;
    revBadge.style.display = 'inline-flex';
    controls.style.display = 'flex';
    tabBar.style.display = 'flex';

    const proposedCount = state.overview.records.filter(r => r.state === 'proposed').length;
    pendingBadge.textContent = String(proposedCount);
    pendingBadge.style.display = proposedCount > 0 ? 'inline-flex' : 'none';

    const sel = document.getElementById('checkoutSelect');
    const worktrees = state.overview.worktrees || [p.primary_root];
    sel.innerHTML = worktrees.map(wt => {
      const selected = wt === state.overview.selected_checkout ? ' selected' : '';
      const label = wt === p.primary_root ? 'Primary: ' + wt : 'Worktree: ' + wt;
      return '<option value="' + esc(wt) + '"' + selected + '>' + esc(label) + '</option>';
    }).join('');

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
    });
  }

  function renderOverviewTab(ov) {
    const g = ov.git;
    const chk = ov.latest_scope_checkpoint;
    const activeNotices = ov.active_notices || [];
    const unchk = ov.uncheckpointed_sessions || [];
    const conflicts = g.doc_conflicts || [];

    const gitStatusBadge = g.kind === 'folder'
      ? '<span class="badge badge-neutral">Manual folder (no Git)</span>'
      : g.is_dirty
        ? '<span class="badge badge-amber">DIRTY working tree</span>'
        : '<span class="badge badge-green">Clean working tree</span>';

    let html = '<div class="stack">';

    // 1. Live Brief Card (what agents actually receive)
    html += '<div class="card">' +
      '<div class="card-header">' +
        '<div><h3 class="card-title">Agent Resume Brief (Privacy Preview)</h3>' +
        '<div class="muted" style="font-size:12px">Exact compact brief returned on <code>pm_resume</code> (' + esc(ov.brief.word_count) + ' words). Untrusted historical evidence only.</div></div>' +
        '<div class="row">' +
          '<button class="btn btn-sm" id="copyBriefBtn">Copy Brief</button>' +
          '<button class="btn btn-sm" id="copyFallbackBtn">Copy T3 Fallback Line</button>' +
        '</div>' +
      '</div>' +
      '<div class="row" style="margin-bottom:10px">' +
        '<input id="briefTaskInput" style="flex:1" value="' + esc(state.briefTask) + '" placeholder="Focus brief on a specific task..." />' +
        '<button class="btn btn-primary btn-sm" id="rerunBriefBtn">Update Brief</button>' +
      '</div>' +
      '<pre class="code-box">' + esc(ov.brief.text) + '</pre>' +
    '</div>';

    // 2. Two-column summary: Latest Checkpoint + Verified Git Evidence
    html += '<div class="grid-2">';

    // Checkpoint card
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Latest Checkpoint (This Scope)</h3>' +
      (chk ? '<span class="badge badge-blue mono">' + esc(chk.checkpoint_id) + ' • rev ' + esc(chk.revision) + '</span>' : '<span class="badge badge-neutral">None yet</span>') +
      '</div>';
    if (chk) {
      html += '<div class="kv-grid">' +
        '<div class="muted">Next Action</div><div><b>' + esc(chk.next_action) + '</b></div>' +
        '<div class="muted">Completed</div><div>' + esc(chk.completed) + '</div>' +
        '<div class="muted">Verification</div><div>' + esc(chk.verification) + ' <span class="badge badge-purple">agent-reported</span></div>' +
        '<div class="muted">Blockers</div><div>' + (chk.blockers.length ? esc(chk.blockers.join('; ')) : '<span class="muted">None</span>') + '</div>' +
        '<div class="muted">Branch / HEAD</div><div class="mono">' + esc(chk.branch || 'folder') + ' @ ' + esc((chk.head_sha || 'none').slice(0, 7)) + '</div>' +
        '<div class="muted">Saved At</div><div class="mono">' + esc(chk.created_at) + '</div>' +
      '</div>';
    } else {
      html += '<div class="muted">No checkpoint saved for this checkout/branch yet. When an agent finishes a task, it calls <code>pm_checkpoint</code>.</div>';
    }
    html += '</div>';

    // Verified Git card
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Verified Git Snapshot</h3>' + gitStatusBadge + '</div>' +
      '<div class="kv-grid">' +
        '<div class="muted">Checkout</div><div class="mono">' + esc(g.checkout_path) + '</div>' +
        '<div class="muted">Branch / HEAD</div><div class="mono">' + esc(g.branch || 'n/a') + ' @ ' + esc(g.head_short_sha || 'n/a') + '</div>' +
        '<div class="muted">Staged / Unstaged</div><div class="mono">' + esc(g.staged_paths.length) + ' staged, ' + esc(g.unstaged_paths.length) + ' unstaged, ' + esc(g.untracked_paths.length) + ' untracked</div>' +
        '<div class="muted">Authoritative Doc</div><div class="mono">' + esc(ov.project.authoritative_doc || 'Not set') + '</div>' +
        '<div class="muted">Scanned HEAD Docs</div><div>' + esc(g.scanned_docs.length) + ' file(s)</div>' +
      '</div>';
    if (g.recent_commits && g.recent_commits.length > 0) {
      html += '<div style="margin-top:12px"><div class="muted" style="font-size:11.5px; margin-bottom:6px">RECENT COMMITS (VERIFIED GIT)</div>';
      html += g.recent_commits.slice(0, 4).map(c =>
        '<div class="mono" style="margin-bottom:3px"><span style="color:var(--accent)">' + esc(c.short_sha) + '</span> ' + esc(c.subject) + '</div>'
      ).join('');
      html += '</div>';
    }
    html += '</div></div>';

    // 3. Conflicts, Active Notices, Interrupted Work
    if (conflicts.length > 0 || activeNotices.length > 0 || unchk.length > 0) {
      html += '<div class="grid-2">';
      if (conflicts.length > 0) {
        html += '<div class="card"><div class="card-header"><h3 class="card-title">Document Conflicts &amp; Drift</h3><span class="badge badge-amber">' + conflicts.length + '</span></div>';
        for (const c of conflicts) {
          html += '<div class="item-box"><div class="row" style="margin-bottom:6px"><span class="badge badge-amber">' + esc(c.kind) + '</span><span class="mono muted">' + esc(c.paths.join(', ')) + '</span></div>' +
            '<div>' + esc(c.description) + '</div></div>';
        }
        html += '</div>';
      }
      html += '<div class="card"><div class="card-header"><h3 class="card-title">Active Work &amp; Uncheckpointed Sessions</h3></div>';
      if (activeNotices.length === 0 && unchk.length === 0) {
        html += '<div class="muted">No active advisory work notices or uncheckpointed sessions.</div>';
      }
      for (const n of activeNotices) {
        html += '<div class="item-box"><div class="row" style="margin-bottom:4px"><span class="badge badge-purple">ACTIVE NOTICE</span><span class="mono">' + esc(n.branch || 'folder') + '</span></div>' +
          '<div><b>' + esc(n.task) + '</b></div>' +
          '<div class="mono muted" style="margin-top:4px">Paths: ' + esc(n.intended_paths.join(', ') || '(none)') + ' • Expires: ' + esc(n.expires_at) + '</div></div>';
      }
      for (const u of unchk) {
        html += '<div class="item-box"><div class="row" style="margin-bottom:4px"><span class="badge badge-red">UNCHECKPOINTED</span><span class="mono">' + esc(u.session.session_id) + '</span></div>' +
          '<div>Task: ' + esc(u.session.task) + '</div>' +
          '<div class="mono muted">Last seen: ' + esc(u.session.last_seen_at) + '</div></div>';
      }
      html += '</div></div>';
    }

    html += '</div>';
    return html;
  }

  function renderReviewTab(ov) {
    const proposed = ov.records.filter(r => r.state === 'proposed');
    const confirmed = ov.records.filter(r => r.state === 'human_confirmed');
    const historical = ov.records.filter(r => r.state === 'rejected' || r.state === 'superseded');

    let html = '<div class="stack">';

    // Pending Human Review Queue
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Pending Review Queue (Proposed by Agents)</h3><span class="badge badge-amber">' + proposed.length + ' pending</span></div>';
    if (proposed.length === 0) {
      html += '<div class="muted">No proposed project-wide decisions awaiting review.</div>';
    } else {
      for (const r of proposed) {
        html += '<div class="item-box">' +
          '<div class="row" style="justify-content:space-between; margin-bottom:6px">' +
            '<div class="row">' + stateBadge(r.state) + '<span class="badge badge-neutral">' + esc(r.kind) + '</span><span class="mono muted">' + esc(r.id) + '</span></div>' +
            '<div class="row">' +
              '<button class="btn btn-green btn-sm" data-action="accept" data-id="' + esc(r.id) + '">Accept</button>' +
              '<button class="btn btn-danger btn-sm" data-action="reject" data-id="' + esc(r.id) + '">Reject</button>' +
              (confirmed.length > 0 ? '<button class="btn btn-sm" data-action="supersede" data-id="' + esc(r.id) + '">Supersede Existing…</button>' : '') +
            '</div>' +
          '</div>' +
          '<div style="font-weight:600">' + esc(r.summary) + '</div>' +
          (r.rationale ? '<div class="muted" style="margin-top:4px"><b>Rationale:</b> ' + esc(r.rationale) + '</div>' : '') +
          (r.alternatives.length ? '<div class="muted" style="margin-top:2px"><b>Alternatives:</b> ' + esc(r.alternatives.join('; ')) + '</div>' : '') +
          (r.evidence.length ? '<div class="mono muted" style="margin-top:4px">Evidence: ' + esc(r.evidence.join(', ')) + '</div>' : '') +
        '</div>';
      }
    }
    html += '</div>';

    // Add Human-Confirmed Decision / Constraint Form
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Add Human-Confirmed Decision or Constraint</h3><span class="badge badge-green">human_confirmed</span></div>' +
      '<div class="row">' +
        '<div class="field" style="width:180px"><label>Kind</label><select id="newRecKind">' +
          '<option value="decision">decision</option><option value="constraint">constraint</option><option value="purpose">purpose</option><option value="rejected_approach">rejected_approach</option><option value="finding">finding (work)</option>' +
        '</select></div>' +
        '<div class="field" style="flex:1"><label>Summary *</label><input id="newRecSummary" placeholder="e.g. Separate photo calibration into a standalone worker service." /></div>' +
      '</div>' +
      '<div class="row">' +
        '<div class="field" style="flex:1"><label>Rationale</label><input id="newRecRationale" placeholder="Why this decision was made" /></div>' +
        '<div class="field" style="flex:1"><label>Alternatives Ruled Out (comma-separated)</label><input id="newRecAlts" placeholder="In-process OpenCV in main app" /></div>' +
      '</div>' +
      '<div class="row">' +
        '<div class="field" style="flex:1"><label>Evidence References (comma-separated)</label><input id="newRecEvidence" placeholder="README.md#Architecture" /></div>' +
        '<button class="btn btn-primary" id="addRecordBtn" style="margin-top:10px">Save Confirmed Record</button>' +
      '</div>' +
    '</div>';

    // Confirmed Project Truth
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Confirmed Project-Wide Decisions &amp; Constraints</h3><span class="badge badge-green">' + confirmed.length + '</span></div>';
    if (confirmed.length === 0) {
      html += '<div class="muted">No confirmed decisions yet.</div>';
    } else {
      for (const r of confirmed) {
        html += '<div class="item-box">' +
          '<div class="row" style="justify-content:space-between; margin-bottom:6px">' +
            '<div class="row">' + stateBadge(r.state) + '<span class="badge badge-neutral">' + esc(r.kind) + '</span><span class="mono muted">' + esc(r.id) + ' • rev ' + esc(r.revision) + '</span></div>' +
            '<div class="row">' +
              '<button class="btn btn-sm" data-action="correct" data-id="' + esc(r.id) + '">Correct</button>' +
              '<button class="btn btn-danger btn-sm" data-action="purge" data-id="' + esc(r.id) + '">Purge (DB+FTS)</button>' +
            '</div>' +
          '</div>' +
          '<div><b>' + esc(r.summary) + '</b></div>' +
          (r.rationale ? '<div class="muted" style="margin-top:4px">Rationale: ' + esc(r.rationale) + '</div>' : '') +
          (r.review_reason ? '<div class="muted" style="margin-top:2px">Review note: ' + esc(r.review_reason) + '</div>' : '') +
          (r.evidence.length ? '<div class="mono muted" style="margin-top:4px">Evidence: ' + esc(r.evidence.join(', ')) + '</div>' : '') +
        '</div>';
      }
    }
    html += '</div>';

    // Historical Superseded / Rejected
    if (historical.length > 0) {
      html += '<div class="card"><div class="card-header"><h3 class="card-title">Historical (Superseded / Rejected)</h3><span class="badge badge-neutral">' + historical.length + '</span></div>';
      for (const r of historical) {
        html += '<div class="item-box"><div class="row" style="margin-bottom:4px">' + stateBadge(r.state) + '<span class="mono muted">' + esc(r.id) + '</span></div>' +
          '<div class="muted">' + esc(r.summary) + '</div>' +
          (r.review_reason ? '<div class="mono muted" style="margin-top:3px">Reason: ' + esc(r.review_reason) + '</div>' : '') +
        '</div>';
      }
      html += '</div>';
    }

    html += '</div>';
    return html;
  }

  function renderRecordsTab(ov) {
    const shownRecords = state.searchResults !== null ? state.searchResults : ov.records;
    let html = '<div class="stack">';

    html += '<div class="card"><div class="card-header"><h3 class="card-title">Full-Text Search (SQLite FTS5 — This Project Only)</h3></div>' +
      '<div class="row">' +
        '<input id="searchInput" style="flex:1" value="' + esc(state.searchQuery) + '" placeholder="Search decisions, findings, test outcomes, blockers..." />' +
        '<select id="searchScopeSelect">' +
          '<option value="all"' + (state.searchScope === 'all' ? ' selected' : '') + '>All scopes</option>' +
          '<option value="project"' + (state.searchScope === 'project' ? ' selected' : '') + '>Project-wide</option>' +
          '<option value="work"' + (state.searchScope === 'work' ? ' selected' : '') + '>Work-specific</option>' +
        '</select>' +
        '<label class="row" style="font-size:12.5px; cursor:pointer"><input type="checkbox" id="searchHistCheck"' + (state.searchHistorical ? ' checked' : '') + ' /> Include superseded/rejected</label>' +
        '<button class="btn btn-primary btn-sm" id="runSearchBtn">Search</button>' +
        (state.searchResults !== null ? '<button class="btn btn-sm" id="clearSearchBtn">Clear</button>' : '') +
      '</div></div>';

    html += '<div class="card"><div class="card-header"><h3 class="card-title">' + (state.searchResults !== null ? 'Search Results (' + shownRecords.length + ')' : 'All Memory Records (' + shownRecords.length + ')') + '</h3></div>';
    if (shownRecords.length === 0) {
      html += '<div class="muted">No matching records.</div>';
    } else {
      for (const r of shownRecords) {
        const origin = r.branch ? (r.checkout_path ? r.checkout_path.split('/').pop() + '@' + r.branch : r.branch) : 'project-wide';
        html += '<div class="item-box">' +
          '<div class="row" style="justify-content:space-between; margin-bottom:4px">' +
            '<div class="row">' + stateBadge(r.state) + '<span class="badge badge-neutral">' + esc(r.scope_level + '/' + r.kind) + '</span><span class="badge badge-blue mono">' + esc(origin) + '</span><span class="mono muted">' + esc(r.id) + ' • rev ' + esc(r.revision) + '</span></div>' +
            '<button class="btn btn-danger btn-sm" data-action="purge" data-id="' + esc(r.id) + '">Purge</button>' +
          '</div>' +
          '<div>' + esc(r.summary) + '</div>' +
          (r.rationale ? '<div class="muted" style="margin-top:3px">Rationale: ' + esc(r.rationale) + '</div>' : '') +
          (r.evidence.length ? '<div class="mono muted" style="margin-top:3px">Evidence: ' + esc(r.evidence.join(', ')) + '</div>' : '') +
          (r.redacted ? '<div style="margin-top:4px"><span class="badge badge-amber">Secret(s) redacted: ' + esc(r.redaction_notes || 'yes') + '</span></div>' : '') +
        '</div>';
      }
    }
    html += '</div>';

    // Checkpoints table
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Task Checkpoints (' + ov.checkpoints.length + ')</h3></div>';
    if (ov.checkpoints.length === 0) {
      html += '<div class="muted">No checkpoints recorded yet.</div>';
    } else {
      html += '<table><thead><tr><th>ID / Rev</th><th>Scope</th><th>Completed</th><th>Verification</th><th>Next Action</th></tr></thead><tbody>';
      for (const c of ov.checkpoints) {
        html += '<tr>' +
          '<td class="mono">' + esc(c.checkpoint_id) + '<br/>rev ' + esc(c.revision) + '</td>' +
          '<td class="mono">' + esc(c.branch || 'folder') + '<br/>' + esc((c.head_sha || '').slice(0, 7)) + '</td>' +
          '<td>' + esc(c.completed) + '</td>' +
          '<td>' + esc(c.verification) + '</td>' +
          '<td><b>' + esc(c.next_action) + '</b></td>' +
        '</tr>';
      }
      html += '</tbody></table>';
    }
    html += '</div></div>';
    return html;
  }

  function renderSetupTab(ov) {
    const autoCfg = ov.t3_auto_config;
    const cfg = ov.t3_config;
    const p = ov.project;
    let html = '<div class="stack">';

    // 1. Recommended ONE-TIME global auto-scoped setup for T3 Code Nightly
    if (autoCfg) {
      html += '<div class="card" style="border-color: var(--accent)">' +
        '<div class="card-header"><div><h3 class="card-title">Recommended: One-Time T3 Code Setup (All Opted-In Projects)</h3>' +
        '<div class="muted" style="font-size:12px">Add this <b>once</b> in T3 Settings → Labs (turn ON <b>MCP gateway</b>) → Tools → Add an MCP server. Automatically routes to whichever registered repo you open—only 6 tools total.</div></div>' +
          '<div class="row">' +
            '<button class="btn btn-primary btn-sm" id="copyAutoArgsBtn">Copy Arguments (one per line)</button>' +
            '<button class="btn btn-sm" id="copyAutoCmdBtn">Copy Command</button>' +
            '<button class="btn btn-sm" id="copyAutoJsonBtn">Copy JSON</button>' +
          '</div>' +
        '</div>' +
        '<div class="kv-grid" style="margin-bottom:10px">' +
          '<div class="muted">Name</div><div class="mono">' + esc(autoCfg.serverKey) + '</div>' +
          '<div class="muted">Command</div><div class="mono">' + esc(autoCfg.command) + '</div>' +
        '</div>' +
        '<div class="muted" style="font-size:11.5px; margin-bottom:4px">ARGUMENTS, ONE PER LINE (PASTE DIRECTLY INTO T3 CODE):</div>' +
        '<pre class="code-box">' + esc(autoCfg.argsOnePerLine) + '</pre>' +
        '<div class="muted" style="font-size:12px; margin-top:10px">' + autoCfg.versionNotes.map(n => '• ' + esc(n)).join('<br/>') + '</div>' +
      '</div>';
    }

    // 1b. Optional per-project pinned T3 Code config
    html += '<div class="card">' +
      '<div class="card-header"><h3 class="card-title">Optional: Per-Project Pinned Config (' + esc(p.name) + ' only)</h3>' +
        '<div class="row">' +
          '<button class="btn btn-sm" id="copyT3ArgsBtn">Copy Arguments (one per line)</button>' +
          '<button class="btn btn-sm" id="copyT3CmdBtn">Copy Command</button>' +
          '<button class="btn btn-sm" id="copyT3JsonBtn">Copy JSON</button>' +
        '</div>' +
      '</div>' +
      '<div class="kv-grid" style="margin-bottom:10px">' +
        '<div class="muted">Server Key</div><div class="mono">' + esc(cfg.serverKey) + '</div>' +
        '<div class="muted">Command</div><div class="mono">' + esc(cfg.command) + '</div>' +
      '</div>' +
      '<div class="muted" style="font-size:11.5px; margin-bottom:4px">ARGUMENTS, ONE PER LINE:</div>' +
      '<pre class="code-box">' + esc(cfg.argsOnePerLine) + '</pre>' +
    '</div>';

    // 2. Standing Agent Instructions Manager
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Standing Agent Instructions (AGENTS.md / GEMINI.md / CLAUDE.md)</h3></div>' +
      '<div class="row" style="margin-bottom:10px">' +
        '<select id="instrRoutes">' +
          '<option value="all">All routes (AGENTS.md + GEMINI.md + CLAUDE.md)</option>' +
          '<option value="codex">Shared primary only (AGENTS.md — Codex / Antigravity / Grok)</option>' +
          '<option value="antigravity">Antigravity (AGENTS.md + GEMINI.md)</option>' +
          '<option value="grok">Grok (AGENTS.md)</option>' +
          '<option value="claude">Claude Code direct (CLAUDE.md)</option>' +
        '</select>' +
        '<button class="btn btn-sm" id="previewInstrBtn">Preview</button>' +
        '<button class="btn btn-primary btn-sm" id="installInstrBtn">Install Managed Sections</button>' +
        '<button class="btn btn-danger btn-sm" id="rollbackInstrBtn">Rollback Managed Sections</button>' +
      '</div>' +
      '<div class="muted" style="font-size:12px">Uses idempotent <code>&lt;!-- BEGIN PROJECT-MEMORY-POLICY --&gt;</code> markers and preserves all existing user content.</div>';
    if (state.instructionPreview) {
      html += '<div style="margin-top:12px">';
      for (const e of state.instructionPreview.edits) {
        html += '<div class="item-box"><div class="row" style="margin-bottom:6px"><span class="badge badge-blue">' + esc(e.action) + '</span><span class="mono">' + esc(e.absPath) + '</span></div>' +
          '<div class="muted" style="font-size:12px; margin-bottom:6px">Routes: ' + esc(e.routes.join(', ')) + '</div>' +
          (e.previewContent ? '<pre class="code-box">' + esc(e.previewContent) + '</pre>' : '<div class="muted mono">(empty / removed)</div>') +
        '</div>';
      }
      html += '</div>';
    }
    html += '</div>';

    // 3. Roots, Pinned Docs & Authoritative Source
    html += '<div class="grid-2">';
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Approved Checkout &amp; Worktree Roots</h3></div>' +
      p.approved_roots.map(r => '<div class="mono" style="margin-bottom:4px"><span class="badge badge-neutral">' + esc(r.label) + '</span> ' + esc(r.root_path) + '</div>').join('') +
      '<div class="row" style="margin-top:10px">' +
        '<input id="newApprovedRoot" style="flex:1" placeholder="/path/to/worktrees-parent" />' +
        '<button class="btn btn-sm" id="addApprovedRootBtn">Approve Root</button>' +
      '</div></div>';

    html += '<div class="card"><div class="card-header"><h3 class="card-title">Pinned &amp; Authoritative Docs</h3></div>' +
      '<div class="field"><label>Authoritative Document</label><div class="row">' +
        '<input id="authDocInput" style="flex:1" value="' + esc(p.authoritative_doc || '') + '" placeholder="README.md" />' +
        '<button class="btn btn-sm" id="setAuthDocBtn">Save</button>' +
      '</div></div>' +
      '<div class="field"><label>Pinned Tracked Docs: <span class="mono">' + esc(p.pinned_docs.join(', ') || 'none') + '</span></label><div class="row">' +
        '<input id="pinDocInput" style="flex:1" placeholder="docs/calibration.md" />' +
        '<button class="btn btn-sm" id="addPinDocBtn">Pin Doc</button>' +
      '</div></div></div>';
    html += '</div>';

    // 4. Backup & Unregister
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Maintenance: Backup &amp; Unregister</h3></div>' +
      '<div class="row">' +
        '<button class="btn" id="backupBtn">Create SQLite Backup</button>' +
        '<button class="btn btn-danger" id="unregisterBtn">Unregister Project…</button>' +
      '</div></div>';

    html += '</div>';
    return html;
  }

  function renderDiagnosticsTab(ov) {
    const h = state.health;
    let html = '<div class="stack">';

    // Route Diagnostics
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Per-Route Diagnostics (Most Recent Successful MCP Calls)</h3></div>';
    if (!ov.route_diagnostics || ov.route_diagnostics.length === 0) {
      html += '<div class="muted">No MCP tool calls recorded for this project yet. Start a T3 thread and run <code>pm_resume</code> to populate route diagnostics.</div>';
    } else {
      html += '<table><thead><tr><th>Provider</th><th>Model</th><th>Metadata Source</th><th>Last Resume</th><th>Last Record</th><th>Last Checkpoint</th></tr></thead><tbody>';
      for (const rd of ov.route_diagnostics) {
        html += '<tr>' +
          '<td class="mono">' + esc(rd.provider) + '</td>' +
          '<td class="mono">' + esc(rd.model) + '</td>' +
          '<td><span class="badge badge-neutral">' + esc(rd.metadata_source) + '</span></td>' +
          '<td class="mono">' + esc(rd.last_resume || 'none') + '</td>' +
          '<td class="mono">' + esc(rd.last_record || 'none') + '</td>' +
          '<td class="mono">' + esc(rd.last_checkpoint || 'none') + '</td>' +
        '</tr>';
      }
      html += '</tbody></table>';
    }
    html += '</div>';

    // System Health
    if (h) {
      html += '<div class="card"><div class="card-header"><h3 class="card-title">Local Environment Doctor</h3><span class="badge badge-green">Healthy</span></div>' +
        '<div class="kv-grid">' +
          '<div class="muted">Node.js</div><div class="mono">' + esc(h.node_version) + ' (' + esc(h.node_path) + ')</div>' +
          '<div class="muted">Git CLI</div><div class="mono">' + esc(h.git_version) + '</div>' +
          '<div class="muted">CLI Entry</div><div class="mono">' + esc(h.cli_entry) + '</div>' +
          '<div class="muted">Data Directory</div><div class="mono">' + esc(h.data_dir) + ' (mode ' + esc(h.data_dir_mode) + ')</div>' +
          '<div class="muted">Project SQLite</div><div class="mono">' + esc(ov.db_path) + '</div>' +
        '</div></div>';
    }

    // Event Log
    html += '<div class="card"><div class="card-header"><h3 class="card-title">Event Log (' + ov.events.length + ' most recent)</h3></div>';
    if (ov.events.length === 0) {
      html += '<div class="muted">No events recorded yet.</div>';
    } else {
      html += '<table><thead><tr><th>Time</th><th>Event</th><th>Status</th><th>Route (Provider / Model)</th><th>Rev</th><th>Details</th></tr></thead><tbody>';
      for (const e of ov.events) {
        const stBadge = e.status === 'ok' ? 'badge-green' : e.status === 'conflict' ? 'badge-amber' : 'badge-red';
        html += '<tr>' +
          '<td class="mono">' + esc(e.created_at) + '</td>' +
          '<td class="mono">' + esc(e.event_type) + '</td>' +
          '<td><span class="badge ' + stBadge + '">' + esc(e.status) + '</span></td>' +
          '<td class="mono">' + esc(e.provider) + ' / ' + esc(e.model) + ' (' + esc(e.metadata_source) + ')</td>' +
          '<td class="mono">' + esc(e.revision) + '</td>' +
          '<td class="mono muted">' + esc(JSON.stringify(e.details)) + '</td>' +
        '</tr>';
      }
      html += '</tbody></table>';
    }
    html += '</div></div>';
    return html;
  }

  function renderMain() {
    renderTopbar();
    const container = document.getElementById('mainContent');
    if (!state.overview) {
      container.innerHTML = '<div class="empty-state"><h3>Welcome to Rememory</h3><p>Register a Git repository or folder on the left to inspect briefs, checkpoints, decisions, and copyable T3 Code configuration.</p></div>';
      return;
    }
    const ov = state.overview;
    if (state.activeTab === 'overview') container.innerHTML = renderOverviewTab(ov);
    else if (state.activeTab === 'review') container.innerHTML = renderReviewTab(ov);
    else if (state.activeTab === 'records') container.innerHTML = renderRecordsTab(ov);
    else if (state.activeTab === 'setup') container.innerHTML = renderSetupTab(ov);
    else if (state.activeTab === 'diagnostics') container.innerHTML = renderDiagnosticsTab(ov);

    bindMainHandlers(ov);
  }

  function bindMainHandlers(ov) {
    const pid = ov.project.project_id;

    // Overview handlers
    const copyBriefBtn = document.getElementById('copyBriefBtn');
    if (copyBriefBtn) copyBriefBtn.onclick = () => copyText(ov.brief.text, 'brief');
    const copyFallbackBtn = document.getElementById('copyFallbackBtn');
    if (copyFallbackBtn) copyFallbackBtn.onclick = () => copyText('Resume this project using Project Memory.', 'T3 fallback phrase');
    const rerunBriefBtn = document.getElementById('rerunBriefBtn');
    if (rerunBriefBtn) {
      rerunBriefBtn.onclick = () => {
        state.briefTask = document.getElementById('briefTaskInput').value.trim() || 'Resume current project work';
        loadOverview();
      };
    }

    // Record action buttons (accept / reject / supersede / correct / purge)
    document.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.action;
        const id = btn.dataset.id;
        try {
          if (action === 'accept') {
            const reason = prompt('Optional review note for accepting ' + id + ':') || undefined;
            await api('/api/projects/' + pid + '/review/accept', { method: 'POST', body: JSON.stringify({ recordId: id, reason }) });
            showToast('Accepted ' + id);
          } else if (action === 'reject') {
            const reason = prompt('Reason for rejecting ' + id + ':') || undefined;
            await api('/api/projects/' + pid + '/review/reject', { method: 'POST', body: JSON.stringify({ recordId: id, reason }) });
            showToast('Rejected ' + id);
          } else if (action === 'supersede') {
            const oldId = prompt('Enter the older record ID that ' + id + ' supersedes:');
            if (!oldId) return;
            const reason = prompt('Reason for superseding ' + oldId + ':') || undefined;
            await api('/api/projects/' + pid + '/review/supersede', { method: 'POST', body: JSON.stringify({ oldRecordId: oldId.trim(), newRecordId: id, reason }) });
            showToast('Superseded ' + oldId + ' with ' + id);
          } else if (action === 'correct') {
            const summary = prompt('Enter the corrected statement for ' + id + ':');
            if (!summary) return;
            await api('/api/projects/' + pid + '/review/correct', { method: 'POST', body: JSON.stringify({ recordId: id, summary }) });
            showToast('Recorded correction for ' + id);
          } else if (action === 'purge') {
            if (!confirm('Hard-delete ' + id + ' from BOTH SQLite and the FTS5 search index? This cannot be undone.')) return;
            const reason = prompt('Reason for purging ' + id + ':', 'local sensitive data removal') || 'local sensitive data removal';
            await api('/api/projects/' + pid + '/review/purge', { method: 'POST', body: JSON.stringify({ recordId: id, reason }) });
            showToast('Purged ' + id + ' from SQLite and FTS5');
          }
          await refreshAll();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });

    // Add confirmed record
    const addRecBtn = document.getElementById('addRecordBtn');
    if (addRecBtn) {
      addRecBtn.onclick = async () => {
        const kind = document.getElementById('newRecKind').value;
        const summary = document.getElementById('newRecSummary').value.trim();
        const rationale = document.getElementById('newRecRationale').value.trim();
        const alternatives = document.getElementById('newRecAlts').value.split(',').map(s => s.trim()).filter(Boolean);
        const evidence = document.getElementById('newRecEvidence').value.split(',').map(s => s.trim()).filter(Boolean);
        if (!summary) { showToast('Summary is required', true); return; }
        try {
          await api('/api/projects/' + pid + '/records', {
            method: 'POST',
            body: JSON.stringify({ kind, summary, rationale: rationale || undefined, alternatives, evidence }),
          });
          showToast('Saved human-confirmed record');
          await refreshAll();
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }

    // Search handlers
    const runSearchBtn = document.getElementById('runSearchBtn');
    if (runSearchBtn) {
      runSearchBtn.onclick = async () => {
        state.searchQuery = document.getElementById('searchInput').value.trim();
        state.searchScope = document.getElementById('searchScopeSelect').value;
        state.searchHistorical = document.getElementById('searchHistCheck').checked;
        try {
          const qs = new URLSearchParams({
            q: state.searchQuery,
            scope: state.searchScope,
            historical: String(state.searchHistorical),
          });
          const res = await api('/api/projects/' + pid + '/search?' + qs.toString());
          state.searchResults = res.records;
          renderMain();
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }
    const clearSearchBtn = document.getElementById('clearSearchBtn');
    if (clearSearchBtn) {
      clearSearchBtn.onclick = () => {
        state.searchQuery = '';
        state.searchResults = null;
        renderMain();
      };
    }

    // Setup handlers
    const copyAutoArgsBtn = document.getElementById('copyAutoArgsBtn');
    if (copyAutoArgsBtn && ov.t3_auto_config) copyAutoArgsBtn.onclick = () => copyText(ov.t3_auto_config.argsOnePerLine, 'auto arguments (one per line)');
    const copyAutoCmdBtn = document.getElementById('copyAutoCmdBtn');
    if (copyAutoCmdBtn && ov.t3_auto_config) copyAutoCmdBtn.onclick = () => copyText(ov.t3_auto_config.command, 'Node command path');
    const copyAutoJsonBtn = document.getElementById('copyAutoJsonBtn');
    if (copyAutoJsonBtn && ov.t3_auto_config) copyAutoJsonBtn.onclick = () => copyText(JSON.stringify(ov.t3_auto_config.t3SettingsJsonSnippet, null, 2), 'auto T3 JSON config');

    const copyT3ArgsBtn = document.getElementById('copyT3ArgsBtn');
    if (copyT3ArgsBtn) copyT3ArgsBtn.onclick = () => copyText(ov.t3_config.argsOnePerLine, 'arguments (one per line)');
    const copyT3JsonBtn = document.getElementById('copyT3JsonBtn');
    if (copyT3JsonBtn) copyT3JsonBtn.onclick = () => copyText(JSON.stringify(ov.t3_config.t3SettingsJsonSnippet, null, 2), 'T3 JSON config');
    const copyT3CmdBtn = document.getElementById('copyT3CmdBtn');
    if (copyT3CmdBtn) copyT3CmdBtn.onclick = () => copyText(ov.t3_config.command, 'Node command path');

    const runInstr = async (mode) => {
      const routes = document.getElementById('instrRoutes').value;
      if (mode === 'install' && !confirm('Write idempotent managed policy sections into ' + ov.project.primary_root + '? Existing content will be preserved.')) return;
      if (mode === 'rollback' && !confirm('Remove Project Memory managed sections from ' + ov.project.primary_root + '?')) return;
      try {
        const res = await api('/api/projects/' + pid + '/instructions', {
          method: 'POST',
          body: JSON.stringify({ routes, mode }),
        });
        state.instructionPreview = res;
        showToast(mode === 'preview' ? 'Preview generated' : 'Instructions ' + mode + ' complete');
        renderMain();
      } catch (err) {
        showToast(err.message, true);
      }
    };
    const previewInstrBtn = document.getElementById('previewInstrBtn');
    if (previewInstrBtn) previewInstrBtn.onclick = () => runInstr('preview');
    const installInstrBtn = document.getElementById('installInstrBtn');
    if (installInstrBtn) installInstrBtn.onclick = () => runInstr('install');
    const rollbackInstrBtn = document.getElementById('rollbackInstrBtn');
    if (rollbackInstrBtn) rollbackInstrBtn.onclick = () => runInstr('rollback');

    const addApprovedRootBtn = document.getElementById('addApprovedRootBtn');
    if (addApprovedRootBtn) {
      addApprovedRootBtn.onclick = async () => {
        const rootPath = document.getElementById('newApprovedRoot').value.trim();
        if (!rootPath) return;
        try {
          await api('/api/projects/' + pid + '/approve-root', { method: 'POST', body: JSON.stringify({ rootPath }) });
          showToast('Approved root added');
          await refreshAll();
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }

    const setAuthDocBtn = document.getElementById('setAuthDocBtn');
    if (setAuthDocBtn) {
      setAuthDocBtn.onclick = async () => {
        const docPath = document.getElementById('authDocInput').value.trim();
        try {
          await api('/api/projects/' + pid + '/authoritative-doc', { method: 'POST', body: JSON.stringify({ docPath: docPath || null }) });
          showToast('Updated authoritative doc');
          await refreshAll();
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }

    const addPinDocBtn = document.getElementById('addPinDocBtn');
    if (addPinDocBtn) {
      addPinDocBtn.onclick = async () => {
        const docPath = document.getElementById('pinDocInput').value.trim();
        if (!docPath) return;
        try {
          await api('/api/projects/' + pid + '/pin-doc', { method: 'POST', body: JSON.stringify({ docPath }) });
          showToast('Pinned ' + docPath);
          await refreshAll();
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }

    const backupBtn = document.getElementById('backupBtn');
    if (backupBtn) {
      backupBtn.onclick = async () => {
        try {
          const res = await api('/api/projects/' + pid + '/backup', { method: 'POST', body: '{}' });
          showToast('Backup saved to ' + res.backupDir);
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }

    const unregisterBtn = document.getElementById('unregisterBtn');
    if (unregisterBtn) {
      unregisterBtn.onclick = async () => {
        if (!confirm('Unregister "' + ov.project.name + '"? (Your Git repository files are never touched.)')) return;
        const purgeData = confirm('Also delete local Project Memory SQLite history for this project? Click Cancel to keep the database file.');
        try {
          await api('/api/projects/' + pid + '/unregister', { method: 'POST', body: JSON.stringify({ purgeData }) });
          showToast('Unregistered ' + ov.project.name);
          state.activeProjectId = null;
          state.overview = null;
          await refreshAll();
        } catch (err) {
          showToast(err.message, true);
        }
      };
    }
  }

  async function loadOverview() {
    if (!state.activeProjectId) {
      state.overview = null;
      renderSidebar();
      renderMain();
      return;
    }
    try {
      const qs = new URLSearchParams({ task: state.briefTask });
      if (state.selectedCheckout) qs.set('checkout', state.selectedCheckout);
      state.overview = await api('/api/projects/' + state.activeProjectId + '/overview?' + qs.toString());
      renderSidebar();
      renderMain();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function refreshAll() {
    try {
      const [projRes, healthRes] = await Promise.all([api('/api/projects'), api('/api/health')]);
      state.projects = projRes.projects;
      state.health = healthRes;
      if (!state.activeProjectId && state.projects.length > 0) {
        state.activeProjectId = state.projects[0].project_id;
      }
      renderSidebar();
      await loadOverview();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // Global bindings
  document.getElementById('refreshAllBtn').onclick = refreshAll;
  document.getElementById('refreshProjectBtn').onclick = loadOverview;
  document.getElementById('checkoutSelect').onchange = (e) => {
    state.selectedCheckout = e.target.value;
    loadOverview();
  };
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      renderMain();
    });
  });

  // Register modal bindings
  const modal = document.getElementById('registerModal');
  document.getElementById('openRegisterBtn').onclick = () => {
    document.getElementById('regPreviewBox').style.display = 'none';
    modal.classList.add('open');
  };
  document.getElementById('closeRegisterBtn').onclick = () => modal.classList.remove('open');
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('open'); });

  async function submitRegister(dryRun) {
    const targetPath = document.getElementById('regPath').value.trim();
    const name = document.getElementById('regName').value.trim() || undefined;
    const kind = document.getElementById('regKind').value || undefined;
    const pinnedDocs = document.getElementById('regPinned').value.split(',').map(s => s.trim()).filter(Boolean);
    const approvedRoots = document.getElementById('regRoots').value.split(',').map(s => s.trim()).filter(Boolean);
    const autoPinReadme = document.getElementById('regAutoPinReadme').checked;
    const installAgentsMd = document.getElementById('regInstallAgents').checked;
    const installGeminiMd = document.getElementById('regInstallGemini').checked;
    if (!targetPath) { showToast('Target path is required', true); return; }
    try {
      const res = await api('/api/projects/register', {
        method: 'POST',
        body: JSON.stringify({ targetPath, name, kind, pinnedDocs, approvedRoots, autoPinReadme, installAgentsMd, installGeminiMd, dryRun }),
      });
      if (dryRun) {
        const box = document.getElementById('regPreviewBox');
        box.textContent = JSON.stringify(res, null, 2);
        box.style.display = 'block';
      } else {
        modal.classList.remove('open');
        state.activeProjectId = res.project.project_id;
        showToast('Registered ' + res.project.name);
        await refreshAll();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  }
  document.getElementById('regDryRunBtn').onclick = () => submitRegister(true);
  document.getElementById('regSubmitBtn').onclick = () => submitRegister(false);

  refreshAll();
})();
</script>
</body>
</html>`;
}
