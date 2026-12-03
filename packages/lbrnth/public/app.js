const $ = id => document.getElementById(id);
const state = { repos: [], repo: null, branch: 'main', history: [], commit: null, product: document.documentElement.dataset.product ?? 'spectre', dirty: false, busy: false, binary: null, sourceBytes: null, audit: [], identity: null };
const notice = message => { $('notice').textContent = message; };
// HRVST usage (app "lbrnth"): action names plus product/ok/status only; never repository names, paths, content or credentials.
// Off unless the host page names an HRVST endpoint (src/usage.ts). The token is the person's Cumulus://ID token from the host.
const cumulusToken = () => {
  try { const t = window.CumulusID?.token?.(); if (t) return t; } catch {}
  try { const s = JSON.parse(sessionStorage.getItem(`cumulus-id:${state.product}`) || 'null'); return s && s.until > Date.now() && typeof s.token === 'string' ? s.token : null; } catch { return null; }
};
const usage = (() => {
  const endpoint = document.querySelector('meta[name="hrvst-usage-endpoint"]')?.content;
  try { return endpoint && window.HRVSTUsage ? window.HRVSTUsage.init({ app: 'lbrnth', endpoint, token: cumulusToken }) : null; } catch { return null; }
})();
const track = (name, props) => { try { usage?.track(name, props); } catch {} };
// Google AdMob through the Infinitum host app's ads bridge (Android JavascriptInterface InfinitumAds, iOS
// WKScriptMessageHandler infinitumAds). TEST ids: replace with LABYRINTH production ids (src/ads.ts). A plain browser has no bridge: no ads, no ad slot.
const ADMOB = Object.freeze({ appId: 'ca-app-pub-3940256099942544~3347511713', banner: 'ca-app-pub-3940256099942544/6300978111', interstitial: 'ca-app-pub-3940256099942544/1033173712', test: true });
const ads = (() => {
  const android = window.InfinitumAds && typeof window.InfinitumAds.postMessage === 'function' ? window.InfinitumAds : null;
  const ios = window.webkit?.messageHandlers?.infinitumAds ?? null;
  if (!android && !ios) return null;
  const send = message => { try { const m = { app: 'lbrnth', appId: ADMOB.appId, test: ADMOB.test, ...message }; if (android) android.postMessage(JSON.stringify(m)); else ios.postMessage(m); } catch {} };
  // No ad is requested until the host reports Google UMP consent (plus App Tracking Transparency on iOS) through
  // window.infinitumAdsConsent({ canRequestAds, nonPersonalized, privacyOptionsRequired }). Until then, and when canRequestAds is false, nothing loads.
  let consent = null, wantBanner = false, bannerShown = false, commits = 0, lastInterstitial = 0;
  const may = () => consent?.canRequestAds === true;
  const ad = message => send({ ...message, nonPersonalized: consent?.nonPersonalized !== false });
  const sync = () => {
    if (wantBanner && may() && !bannerShown) { bannerShown = true; ad({ type: 'banner', unit: ADMOB.banner }); }
    else if (!wantBanner && bannerShown) { bannerShown = false; send({ type: 'banner-hide' }); }
    else if (!may() && bannerShown) { bannerShown = false; send({ type: 'banner-hide' }); }
  };
  window.infinitumAdsConsent = state => {
    consent = state && typeof state === 'object' ? { canRequestAds: state.canRequestAds === true, nonPersonalized: state.nonPersonalized !== false, privacyOptionsRequired: state.privacyOptionsRequired === true } : null;
    sync();
    const choices = $('ad-choices'); if (choices) choices.hidden = !(consent?.privacyOptionsRequired);
  };
  send({ type: 'consent-request' });
  return {
    platform: android ? 'android' : 'ios',
    banner(show) { wantBanner = show; sync(); },
    committed() { commits++; const now = Date.now(); if (may() && commits % 5 === 0 && now - lastInterstitial >= 600000) { lastInterstitial = now; ad({ type: 'interstitial', unit: ADMOB.interstitial }); } },
    privacyOptions() { send({ type: 'privacy-options' }); },
  };
})();
class RequestError extends Error { constructor(status) { super(({ 400: 'Invalid name, path or request. Check the entered values.', 401: 'Your Cumulus://ID session is missing or expired. Sign in through the host product.', 403: 'Access denied. Check your organization plan, repository role and consent permissions.', 404: 'This file or version was not found. Refresh the repository.', 409: 'The branch changed since you opened it. Your text is preserved. Copy your changes, refresh, then apply them to the latest version.', 413: 'This artifact exceeds the HTTP request limit. Use a smaller text file.', 429: 'The organization request or storage limit was reached. Wait a minute before retrying, or ask your administrator.', 503: 'Labyrinth is not configured on this host. An operator must configure encrypted storage and organization entitlements.' })[status] ?? 'Labyrinth is unavailable. Your unsaved text is preserved.'); this.status = status; } }
async function rpc(action, args = {}) {
  let response;
  try { response = await fetch('/api/labyrinth', { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { 'content-type': 'application/json', 'x-labyrinth': '1' }, body: JSON.stringify({ action, product: state.product, ...args }), signal: AbortSignal.timeout(10000) }); }
  catch (error) { track(`do.${action}`, { product: state.product, ok: false, status: 0 }); throw error; }
  track(`do.${action}`, { product: state.product, ok: response.ok, status: response.status });
  if (!response.ok) throw new RequestError(response.status);
  return response.json();
}
async function run(task) {
  if (state.busy) return;
  state.busy = true;
  const enabled = [...document.querySelectorAll('button,select,input,textarea')].filter(el => !el.disabled);
  enabled.forEach(el => el.disabled = true);
  try { await task(); } catch (error) { notice(error instanceof RequestError ? error.message : 'Connection failed. Your unsaved text is preserved. Reconnect and try again.'); }
  finally { state.busy = false; enabled.forEach(el => el.disabled = false); }
}
function element(tag, text, className) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; }
function option(value, label) { const el = element('option', label); el.value = value; return el; }
function table(target, columns, rows) {
  const t = element('table'); const head = element('tr'); columns.forEach(c => head.append(element('th', c))); const thead = element('thead'); thead.append(head); t.append(thead);
  const body = element('tbody'); rows.forEach(row => { const tr = element('tr'); row.forEach(value => tr.append(element('td', String(value ?? '—')))); body.append(tr); }); t.append(body); $(target).replaceChildren(t);
}
function discard() { return !state.dirty || window.confirm('Discard unsaved file changes?'); }
function clearEditor() { $('editor').reset(); $('content').readOnly = false; state.binary = null; state.sourceBytes = null; state.dirty = false; }
function clearPrivateState() {
  state.repos = []; state.repo = null; state.history = []; state.commit = null; state.audit = [];
  for (const id of ['repositories', 'files', 'history', 'members', 'audit', 'changes', 'tags']) $(id).replaceChildren();
  clearEditor(); $('repo-detail').hidden = true; $('more-audit').hidden = true;
}
async function connect() {
  try {
    const session = await rpc('session');
    $('create-organization').hidden = !!session.organization;
    if (!session.organization) {
      clearPrivateState(); state.identity = session.cid;
      $('identity').textContent = session.cid;
      $('connect').hidden = false; $('app').hidden = true; $('provision').hidden = true;
      notice('Signed in. Create your organization in First-time organization setup.'); return;
    }
    const identity = `${session.cid}/${session.organization.id}`;
    if (state.identity !== identity) clearPrivateState();
    state.identity = identity;
    $('identity').textContent = `${session.organization.name} / ${session.cid} · ${session.organization.id}`;
    $('provision').hidden = !session.organization.admin;
    $('consent-level').value = session.scopes.includes('repo:admin') ? 'admin' : session.scopes.includes('repo:write') ? 'write' : 'read';
    await list(); $('connect').hidden = true; $('app').hidden = false;
    notice('Workspace connected. All repositories are private.');
    ads?.banner(true);
  } catch (error) { if (error.status === 401) { ads?.banner(false); clearPrivateState(); state.identity = null; $('identity').textContent = 'Cumulus://ID sign-in required'; } $('connect').hidden = false; $('app').hidden = true; throw error; }
}
function renderRepos() {
  $('repo-count').textContent = String(state.repos.length);
  $('repositories').replaceChildren(...state.repos.map(repo => { const b = element('button', repo.name, 'repo-link'); b.type = 'button'; b.setAttribute('aria-current', String(repo.id === state.repo?.id)); b.addEventListener('click', () => run(async () => { if (!discard()) return; state.repo = repo; state.branch = Object.hasOwn(repo.branches, 'main') ? 'main' : Object.keys(repo.branches)[0]; clearEditor(); await openRepo(); })); return b; }));
}
async function list() {
  state.repos = await rpc('list');
  if (state.repo) state.repo = state.repos.find(repo => repo.id === state.repo.id) ?? null;
  renderRepos();
  if (state.repo) await openRepo();
  else { $('repo-detail').hidden = true; $('empty').hidden = false; $('repo-title').textContent = 'Select a repository.'; }
}
async function openRepo() {
  const repo = state.repo; if (!repo) return;
  $('repo-title').textContent = repo.name; $('empty').hidden = true; $('repo-detail').hidden = false;
  if (!Object.hasOwn(repo.branches, state.branch)) state.branch = Object.keys(repo.branches)[0];
  $('branch').replaceChildren(...Object.keys(repo.branches).map(name => option(name, name))); $('branch').value = state.branch;
  $('merge-source').replaceChildren(...Object.keys(repo.branches).filter(name => name !== state.branch).map(name => option(name, name)));
  $('compare-source').replaceChildren(...Object.keys(repo.branches).filter(name => name !== state.branch).map(name => option(name, name)));
  $('pick-target').replaceChildren(...Object.keys(repo.branches).filter(name => name !== state.branch).map(name => option(name, name)));
  state.history = await rpc('history', { repo: repo.id, branch: state.branch, limit: 100 });
  state.commit = state.history[0] ?? null;
  $('revision').replaceChildren(...state.history.map(c => option(c.id, `${c.id.slice(0, 9)} — ${c.message}`)));
  if (!state.history.length) $('revision').append(option('', 'No commits yet'));
  renderHistory();
  const guarded = repo.protectedBranches ?? [];
  $('tags').textContent = (guarded.length ? `Protected: ${guarded.join(', ')} · ` : '') + Object.entries(repo.tags).map(([name, id]) => `${name} → ${id.slice(0, 10)}`).join(' · ') || 'No tags yet.';
  $('changes').textContent = ''; renderFiles(); renderRepos();
}
function renderHistory() {
  $('history').replaceChildren(...state.history.map(c => { const b = element('button', `${c.id.slice(0, 10)} · ${c.message} · ${new Date(c.at).toLocaleString()}`, 'history-link'); b.type = 'button'; b.addEventListener('click', () => { if (state.busy || !discard()) return; state.commit = c; $('revision').value = c.id; clearEditor(); renderFiles(); }); return b; }));
  $('more-history').hidden = !state.history.at(-1)?.parent;
}
function showBytes(bytes) {
  state.binary = null; state.sourceBytes = bytes; $('content').readOnly = false;
  try {
    if (bytes.includes(0)) throw new Error('binary');
    $('content').value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { state.binary = bytes; $('content').readOnly = true; $('content').value = `Binary artifact · ${bytes.length.toLocaleString()} bytes\n\nDownload to view, or import a replacement file to commit a new version.`; }
}
function base64(bytes) {
  let result = ''; for (let i = 0; i < bytes.length; i += 32768) result += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(result);
}
function renderFiles() {
  const prefix = `products/${state.product}/`;
  const paths = Object.keys(state.commit?.tree ?? {}).filter(path => path.startsWith(prefix)).sort();
  $('files').replaceChildren(...paths.map(path => {
    const relative = path.slice(prefix.length); const b = element('button', relative, 'file-link'); b.type = 'button';
    b.addEventListener('click', () => run(async () => {
      if (!discard()) return;
      const result = await rpc('load', { repo: state.repo.id, commit: state.commit.id, path: relative, encoding: 'base64' });
      $('file-path').value = relative; showBytes(Uint8Array.from(atob(result.content), c => c.charCodeAt(0)));  $('message').value = ''; state.dirty = false;
      notice(`Opened ${relative} at ${state.commit.id.slice(0, 10)}.`);
    })); return b;
  }));
  if (!paths.length) $('files').append(element('p', 'No artifacts for this product in this version.', 'muted'));
}
function bind(id, event, task) { $(id).addEventListener(event, e => { e.preventDefault(); void run(() => task(e)); }); }
function head() {
  if (!state.repo) throw new RequestError(404);
  const expected = state.repo.branches[state.branch];
  if ((state.commit?.id ?? null) !== expected) throw new Error('historical');
  return expected;
}
async function afterChange(message) { state.dirty = false; await list(); notice(message); }
bind('create-organization', 'submit', async () => { await rpc('organization', { name: $('organization-name').value.trim() }); await connect(); });
bind('retry', 'click', connect);
bind('refresh', 'click', async () => { if (!discard()) return; clearEditor(); await connect(); });
bind('consent', 'click', async () => { const scopes = ['repo:read']; if (['write', 'admin'].includes($('consent-level').value)) scopes.push('repo:write'); if ($('consent-level').value === 'admin') scopes.push('repo:admin'); await rpc('consent', { scopes }); notice('Permissions recorded. An entitled organization admin may now provision the workspace.'); });
bind('provision', 'click', async () => { await rpc('provision'); await connect(); });
bind('create-repo', 'submit', async () => { if (!discard()) return; const repo = await rpc('create', { name: $('repo-name').value.trim() }); state.repo = repo; state.branch = 'main'; $('create-repo').reset(); clearEditor(); await afterChange('Private repository created.'); });
bind('product', 'change', async () => { if (!discard()) { $('product').value = state.product; return; } state.product = $('product').value; clearEditor(); renderFiles(); notice('Product artifact namespace selected.'); });
bind('branch', 'change', async () => { if (!discard()) { $('branch').value = state.branch; return; } state.branch = $('branch').value; clearEditor(); await openRepo(); });
bind('revision', 'change', async () => { if (!discard()) { $('revision').value = state.commit?.id ?? ''; return; } state.commit = state.history.find(c => c.id === $('revision').value) ?? null; clearEditor(); renderFiles(); notice('Historical version selected. Select the branch head before committing.'); });
bind('editor', 'submit', async () => {
  let expectedHead; try { expectedHead = head(); } catch { notice('Select the latest version before committing. Your text is preserved.'); return; }
  await rpc('save', { repo: state.repo.id, branch: state.branch, path: $('file-path').value.trim(), content: state.sourceBytes ? base64(state.sourceBytes) : $('content').value, encoding: state.sourceBytes ? 'base64' : 'utf-8', expectedHead, message: $('message').value.trim() });
  await afterChange('Change committed. Earlier versions remain available.');
  ads?.committed();
});
bind('remove', 'click', async () => {
  let expectedHead; try { expectedHead = head(); } catch { notice('Select the latest version before deleting.'); return; }
  const path = $('file-path').value.trim(); if (!path || !expectedHead || !Object.hasOwn(state.commit.tree, `products/${state.product}/${path}`)) { notice('Select an existing file to delete.'); return; }
  if (!window.confirm(`Delete ${path} from ${state.branch}? Earlier versions will retain it.`)) return;
  await rpc('remove', { repo: state.repo.id, branch: state.branch, path, expectedHead, message: $('message').value.trim() || `Delete ${path}` }); clearEditor(); await afterChange('File deleted in a new commit.'); ads?.committed();
});
bind('rename', 'click', async () => {
  let expectedHead; try { expectedHead = head(); } catch { notice('Select the latest version before renaming.'); return; }
  const from = $('file-path').value.trim(); if (!from || !expectedHead || !Object.hasOwn(state.commit.tree, `products/${state.product}/${from}`)) { notice('Select an existing file to rename.'); return; }
  const to = (window.prompt(`New path for ${from}:`, from) ?? '').trim();
  if (!to || to === from) return;
  await rpc('rename', { repo: state.repo.id, branch: state.branch, from, to, expectedHead, message: $('message').value.trim() || `Rename ${from} to ${to}` });
  clearEditor(); await afterChange(`Renamed ${from} to ${to} in a new commit.`); ads?.committed();
});
bind('download', 'click', async () => {
  if (!$('file-path').value) return;
  const blob = URL.createObjectURL(new Blob([state.sourceBytes ?? $('content').value], { type: state.binary ? 'application/octet-stream' : 'text/plain;charset=utf-8' }));
  const a = element('a'); a.href = blob; a.download = $('file-path').value.split('/').pop(); a.click(); setTimeout(() => URL.revokeObjectURL(blob), 1000);
});
bind('create-branch', 'submit', async () => { if (!discard()) return; const name = $('branch-name').value.trim(); await rpc('branch', { repo: state.repo.id, name, from: state.commit?.id ?? null }); state.branch = name; clearEditor(); $('create-branch').reset(); await afterChange('Branch created from the selected version.'); });
bind('compare-branch', 'submit', async () => {
  const other = $('compare-source').value;
  if (!other) { notice('Create another branch before comparing.'); return; }
  const r = await rpc('compare', { repo: state.repo.id, base: state.branch, head: other });
  $('compare-results').textContent = `${other} is ${r.aheadTotal} version${r.aheadTotal === 1 ? '' : 's'} ahead of and ${r.behind} behind ${state.branch}.\n` + r.ahead.map(c => `${c.id.slice(0, 10)}  ${new Date(c.at).toLocaleString()}  ${c.message}`).join('\n') + (r.truncated ? '\n(newest versions only)' : '');
});
bind('merge-branch', 'submit', async () => {
  if (!discard()) return; const source = $('merge-source').value;
  if (!source) { notice('Create another branch before merging.'); return; }
  const result = await rpc('merge', { repo: state.repo.id, source, target: state.branch, expectedHead: state.repo.branches[state.branch] });
  if (result.status === 'conflict') { notice(`Not merged: ${source} and ${state.branch} both changed ${result.conflicts.join(', ')}. Nothing was written.`); return; }
  clearEditor();
  await afterChange(result.status === 'up-to-date' ? `${state.branch} already contains ${source}.` : result.status === 'fast-forward' ? `${state.branch} moved forward to ${source}.` : `Merged ${source} into ${state.branch}.${result.textMerged?.length ? ` ${result.textMerged.length} text file${result.textMerged.length === 1 ? ' was' : 's were'} combined line by line.` : ''}`);
  if (result.status === 'merged') ads?.committed();
});
bind('revert-version', 'submit', async () => {
  if (!state.commit) { notice('Select a version to revert.'); return; }
  if (!discard()) return;
  const result = await rpc('revert', { repo: state.repo.id, branch: state.branch, commit: state.commit.id, expectedHead: state.repo.branches[state.branch] ?? null });
  if (result.status === 'conflict') { notice(`Not reverted: ${result.conflicts.join(', ')} changed since that version. Nothing was written.`); return; }
  clearEditor();
  await afterChange(`Reverted ${state.commit.id.slice(0, 9)} on ${state.branch}.${result.textMerged?.length ? ` ${result.textMerged.length} text file${result.textMerged.length === 1 ? ' was' : 's were'} combined line by line.` : ''}`);
  ads?.committed();
});
bind('restore-file', 'click', async () => {
  const path = $('file-path').value.trim();
  if (!state.commit || !path) { notice('Open a file in the version to bring back first.'); return; }
  const expectedHead = state.repo.branches[state.branch] ?? null;
  if (state.commit.id === expectedHead) { notice('Select an earlier version first; the latest version already has this file as it is.'); return; }
  if (!discard()) return;
  await rpc('restore', { repo: state.repo.id, branch: state.branch, commit: state.commit.id, path, expectedHead, message: $('message').value.trim() || `Restore ${path} from ${state.commit.id.slice(0, 8)}` });
  clearEditor(); await afterChange(`Restored ${path} from ${state.commit.id.slice(0, 9)} in a new commit.`); ads?.committed();
});
bind('pick-version', 'submit', async () => {
  if (!state.commit) { notice('Select a version to copy.'); return; }
  const target = $('pick-target').value;
  if (!target) { notice('Create another branch before copying a version.'); return; }
  if (!discard()) return;
  const result = await rpc('cherry-pick', { repo: state.repo.id, branch: target, commit: state.commit.id, expectedHead: state.repo.branches[target] ?? null });
  if (result.status === 'conflict') { notice(`Not copied: ${result.conflicts.join(', ')} changed on ${target}. Nothing was written.`); return; }
  clearEditor();
  await afterChange(`Copied ${state.commit.id.slice(0, 9)} onto ${target}.${result.textMerged?.length ? ` ${result.textMerged.length} text file${result.textMerged.length === 1 ? ' was' : 's were'} combined line by line.` : ''}`);
  ads?.committed();
});
bind('protect-branch', 'submit', async () => {
  const name = state.branch; const on = !(state.repo.protectedBranches ?? []).includes(name);
  await rpc('protect-branch', { repo: state.repo.id, name, protect: on });
  await afterChange(on ? `${name} is protected: it changes only by merge.` : `${name} is no longer protected.`);
});
bind('delete-branch', 'submit', async () => {
  const name = state.branch;
  if (name === 'main') { notice('The main branch cannot be deleted.'); return; }
  if (!discard()) return;
  await rpc('delete-branch', { repo: state.repo.id, name, expectedHead: state.repo.branches[name] ?? null });
  state.branch = 'main'; clearEditor();
  await afterChange(`Deleted branch ${name}. Its versions and tags are kept.`);
});
bind('rename-branch', 'submit', async () => {
  const name = state.branch;
  if (name === 'main') { notice('The main branch cannot be renamed.'); return; }
  if (!discard()) return;
  const to = (window.prompt(`New name for branch ${name}:`, name) ?? '').trim();
  if (!to || to === name) return;
  await rpc('rename-branch', { repo: state.repo.id, name, to, expectedHead: state.repo.branches[name] ?? null });
  state.branch = to; clearEditor();
  await afterChange(`Renamed branch ${name} to ${to}. Its versions and tags are kept.`);
});
bind('rename-repo', 'submit', async () => {
  const old = state.repo.name;
  if (!discard()) return;
  const name = (window.prompt(`New name for repository ${old}:`, old) ?? '').trim();
  if (!name || name === old) return;
  await rpc('rename-repository', { repo: state.repo.id, name });
  await afterChange(`Renamed repository ${old} to ${name}. Its versions and tags are kept.`);
});
bind('delete-repo', 'submit', async () => {
  const old = state.repo.name;
  if (!discard()) return;
  const typed = (window.prompt(`This permanently deletes ${old} with all its versions, branches and tags. Type the repository name to confirm:`, '') ?? '').trim();
  if (!typed) return;
  if (typed !== old) { notice('The name did not match. Nothing was deleted.'); return; }
  await rpc('delete-repository', { repo: state.repo.id, name: typed });
  state.repo = null; state.branch = 'main'; clearEditor();
  await afterChange(`Deleted repository ${old}.`);
});
bind('create-tag', 'submit', async () => { if (!state.commit) { notice('Commit a file before creating a tag.'); return; } await rpc('tag', { repo: state.repo.id, name: $('tag-name').value.trim(), commit: state.commit.id }); $('create-tag').reset(); const repo = state.repos.find(r => r.id === state.repo.id); if (repo) { const updated = (await rpc('list')).find(r => r.id === repo.id); if (updated) { state.repo.tags = updated.tags; $('tags').textContent = Object.entries(updated.tags).map(([name, id]) => `${name} → ${id.slice(0, 10)}`).join(' · '); } } notice('Immutable tag created.'); });
bind('more-history', 'click', async () => {
  const before = state.history.at(-1)?.id; if (!before) return;
  const earlier = await rpc('history', { repo: state.repo.id, branch: state.branch, limit: 100, before });
  state.history.push(...earlier);
  $('revision').append(...earlier.map(c => option(c.id, `${c.id.slice(0, 9)} — ${c.message}`)));
  renderHistory(); notice(`${state.history.length} versions loaded.`);
});
bind('diff', 'click', async () => { if (!state.commit) return; const changes = await rpc('diff', { repo: state.repo.id, from: state.commit.parent, to: state.commit.id, patch: true }); $('changes').textContent = changes.map(c => `${c.kind.toUpperCase()}  ${c.path}\n  ${c.before ?? '∅'} → ${c.after ?? '∅'}${typeof c.patch === 'string' ? `\n\n${c.patch}` : c.before && c.after ? '\n  (binary or too large to show line changes)' : ''}`).join('\n\n') || 'No file changes.'; });
bind('file-history', 'click', async () => {
  const path = $('file-path').value.trim();
  if (!path) { notice('Open a file first.'); return; }
  const r = await rpc('file-history', { repo: state.repo.id, branch: state.branch, path: `products/${state.product}/${path}` });
  $('file-history-results').textContent = (r.commits.map(c => `${c.id.slice(0, 10)}  ${new Date(c.at).toLocaleString()}  ${c.message}`).join('\n') || 'No versions changed this file.') + (r.truncated ? '\n(newest versions only)' : '');
});
bind('archive', 'click', async () => {
  if (!state.commit) { notice('Select a saved version first.'); return; }
  const r = await rpc('archive', { repo: state.repo.id, commit: state.commit.id, folder: `products/${state.product}` });
  const blob = URL.createObjectURL(new Blob([Uint8Array.from(atob(r.content), c => c.charCodeAt(0))], { type: 'application/zip' }));
  const a = element('a'); a.href = blob; a.download = `${state.repo.name}-${state.commit.id.slice(0, 10)}.zip`; a.click(); setTimeout(() => URL.revokeObjectURL(blob), 1000);
  notice(`Downloaded ${r.files} file${r.files === 1 ? '' : 's'} from this version.`);
});
bind('blame', 'click', async () => {
  const path = $('file-path').value.trim();
  if (!state.commit || !path) { notice('Open a file in a saved version first.'); return; }
  const r = await rpc('blame', { repo: state.repo.id, commit: state.commit.id, path: `products/${state.product}/${path}` });
  $('blame-results').textContent = r.lines.map((l, i) => `${r.commits[l.commit].id.slice(0, 10)}  ${String(i + 1).padStart(4)}  ${l.text}`).join('\n') || 'The file is empty.';
});
bind('search-files', 'submit', async () => {
  if (!state.commit) { notice('Commit a file before searching.'); return; }
  const r = await rpc('search', { repo: state.repo.id, commit: state.commit.id, query: $('search-text').value });
  $('search-results').textContent = (r.matches.map(m => `${m.path}:${m.line}  ${m.text}`).join('\n') || 'No matches.') + (r.truncated ? '\n(first matches only; narrow the search)' : '') + (r.skipped ? `\n${r.skipped} binary or oversized file(s) not searched.` : '');
});
async function loadMembers() { const members = await rpc('members'); table('members', ['Member CID', 'Role'], members.map(m => [m.cid, m.role])); }
bind('load-members', 'click', loadMembers);
function clearAgentToken() { $('agent-token').value = ''; $('agent-token-box').hidden = true; }
bind('issue-agent-token', 'click', async () => {
  const issued = await rpc('token');
  $('agent-token').value = issued.token;
  $('agent-token-expiry').textContent = `Expires ${new Date(issued.expiresAt).toLocaleTimeString()}. Paste it into OpenClaw now; it is not shown again.`;
  $('agent-token-box').hidden = false;
  setTimeout(clearAgentToken, Math.max(0, new Date(issued.expiresAt).getTime() - Date.now()));
  notice('OpenClaw credential issued.');
});
bind('copy-agent-token', 'click', async () => { await navigator.clipboard.writeText($('agent-token').value); notice('Credential copied.'); });
bind('clear-agent-token', 'click', async () => clearAgentToken());

bind('set-member', 'submit', async () => { const memberRole = $('member-role').value; if (!window.confirm('Apply this organization repository access change?')) return; await rpc('set-member', { member: $('member-cid').value.trim(), memberRole: memberRole === 'remove' ? null : memberRole }); await loadMembers(); notice('Member access updated.'); });
async function loadAudit(reset = false) {
  if (reset) state.audit = [];
  const entries = await rpc('audit', { after: state.audit.at(-1)?.sequence ?? 0, limit: 100 });
  state.audit.push(...entries);
  table('audit', ['#', 'Time', 'Actor', 'Operation', 'Repository', 'Hash'], state.audit.map(e => [e.sequence, new Date(e.at).toLocaleString(), e.actor, e.action, e.repoId, e.hash]));
  $('more-audit').hidden = entries.length < 100;
  notice(`${state.audit.length} accepted audit entries loaded.`);
}
bind('load-audit', 'click', () => loadAudit(true));
bind('more-audit', 'click', () => loadAudit());
bind('artifact-upload', 'change', async () => {
  const file = $('artifact-upload').files[0]; if (!file) return;
  if (file.size > 1024 * 1024) { notice('Import a file up to 1 MiB. Larger artifacts require the server SDK.'); $('artifact-upload').value = ''; return; }
  showBytes(new Uint8Array(await file.arrayBuffer()));
  if (!$('file-path').value) $('file-path').value = file.name;
  state.dirty = true; $('artifact-upload').value = ''; notice('Artifact imported. Enter a commit message to save this version.');
});
$('editor').addEventListener('input', event => { state.dirty = true; if (event.target.id === 'content') state.sourceBytes = null; });
window.addEventListener('beforeunload', e => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
bind('ad-choices', 'click', () => ads?.privacyOptions());
// Google and Apple sign-in live inside Cumulus://ID: name only the ones this host's Cumulus://ID has enabled.
fetch('/api/auth/providers', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : []).then(list => {
  const found = (Array.isArray(list) ? list : []).filter(p => p && (p.id === 'google' || p.id === 'apple') && typeof p.label === 'string');
  const names = found.map(p => p.label);
  for (const p of found) { const link = $('cid-' + p.id); if (link) link.hidden = false; }
  if (names.length) { $('cid-methods').textContent = ` Cumulus://ID also offers ${names.join(' and ')} sign-in.`; $('cid-methods').hidden = false; }
}).catch(() => {});
$('product').value = state.product;
track('app.open', { platform: ads?.platform ?? 'web', product: state.product });
void run(connect);
