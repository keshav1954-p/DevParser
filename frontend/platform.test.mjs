// Opt-in local test only. Never read a hosted project URL or an admin key.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const local = 'http://127.0.0.1:54321';
const api = 'http://127.0.0.1:8000/api/v1';
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
if (!key?.startsWith('sb_publishable_')) throw Error('Set the local Supabase publishable key.');
const mail = 'http://127.0.0.1:54324/api/v1/messages';
async function signup() {
  const { auth } = createClient(local, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = randomUUID() + '@example.com';
  const password = randomUUID() + 'Az1!';
  const registered = await auth.signUp({ email, password });
  if (registered.error) throw Error('Local signup failed: ' + registered.error.code);
  if (!registered.data.session) {
    let verified = false;
    for (let i = 0; i < 20 && !verified; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const list = await (await fetch(mail)).json();
      const message = list.messages.find((m) => m.To.some((to) => to.Address === email));
      if (!message) continue;
      const detail = await (await fetch(mail.replace('/messages', '/message/') + message.ID)).json();
      const link = detail.HTML.replaceAll('&amp;', '&').match(
        /https?:\/\/[^"\s<>]+\/verify\?[^"\s<>]+/,
      )?.[0];
      if (!link || new URL(link).origin !== local) throw Error('Unexpected verification URL');
      const result = await fetch(link, { redirect: 'manual' });
      verified = result.status === 302 || result.status === 303;
    }
    assert.ok(verified, 'Local verification email not found');
  }
  const login = await auth.signInWithPassword({ email, password });
  assert.ok(login.data.session, 'Login failed');
  assert.ok((await auth.refreshSession()).data.session, 'Session refresh failed');
  async function request(path, method = 'GET', body) {
    const token = (await auth.getSession()).data.session?.access_token;
    const res = await fetch(api + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    return { status: res.status, data: json.data, revision: res.headers.get('X-Revision-Id') };
  }
  return { auth, request };
}

const a = await signup();
const b = await signup();
const code = 'import os\nprint(1)\n';
const created = await a.request('/workspaces', 'POST', { name: 'Local fixture', code });
assert.equal(created.status, 200, 'Workspace creation');
const row = created.data;
const path = '/workspaces/' + row.workspace_id;
assert.equal((await b.request(path)).status, 404);
assert.equal((await b.request('/revisions/' + row.id)).status, 404);
assert.equal((await b.request(path, 'DELETE')).status, 404);
const query = '?revision_id=' + row.id;
assert.equal((await a.request('/parse' + query, 'POST', { code })).status, 200);
assert.equal((await a.request('/history')).data.length, 0);
assert.equal((await a.request('/preferences', 'PATCH', { save_history: true })).status, 200);
assert.equal((await a.request('/analyze' + query, 'POST', { code })).status, 200);
const plan = await a.request('/refactor' + query, 'POST', { code });
assert.equal(plan.status, 200);
const apply = await a.request('/refactor/apply' + query + '&save_revision=true', 'POST', {
  code,
  revision: plan.data.revision,
  changes: plan.data.changes,
  accepted: plan.data.changes.map((c) => c.id),
});
assert.ok(apply.revision, 'Atomic refactoring save');
const runs = (await a.request('/history')).data;
assert.equal(runs.length, 3);
for (const run of runs) {
  assert.equal((await b.request('/history/' + run.id)).status, 404);
  assert.equal((await b.request('/history/' + run.id, 'DELETE')).status, 404);
}
const writes = await Promise.all(
  ['first', 'second'].map((value) =>
    a.request(path + '/revisions', 'POST', {
      code: value,
      parent_revision_id: apply.revision,
    }),
  ),
);
assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
const head = (await a.request(path)).data.current;
const restored = await a.request('/revisions/' + row.id + '/restore?parent=' + head.id, 'POST');
assert.equal(restored.status, 200);
assert.equal(restored.data.parent_revision_id, head.id);
assert.equal(restored.data.revision_number, head.revision_number + 1);
assert.ok(restored.data.source_code === code);
assert.equal((await a.request('/history/' + runs[0].id, 'DELETE')).status, 200);
assert.equal((await a.request('/history')).data.length, 2);
assert.equal((await a.request('/revisions/' + row.id)).status, 200);
assert.equal((await b.request('/preferences')).data.save_history, false);
assert.equal((await b.request('/usage')).data.length, 0);
assert.ok((await a.request('/usage')).data.length >= 4);
assert.equal((await a.request(path, 'DELETE')).status, 200);
assert.equal((await a.request('/history')).data.length, 0);
const files = [
  { path: 'a.py', code: 'import b\n' },
  { path: 'b.py', code: 'import a\n' },
];
const project = await a.request('/projects/snapshots', 'POST', { title: 'Local project', files });
assert.equal(project.status, 200, 'snapshot create');
const snapshot = '/projects/snapshots/' + project.data.id;
assert.equal((await b.request(snapshot)).status, 404);
assert.equal((await a.request(snapshot)).data.files.length, 2);
const jobPath = async () => '/projects/jobs/' + (await a.request(snapshot + '/jobs', 'POST')).data.id;
const stopped = await jobPath();
assert.equal((await b.request(stopped + '/cancel', 'POST')).status, 404);
assert.equal((await a.request(stopped + '/cancel', 'POST')).data.status, 'cancelled');
assert.equal((await a.request(stopped + '/advance', 'POST')).data.status, 'cancelled');
const job = await jobPath();
assert.equal((await a.request(job + '/advance', 'POST')).data.status, 'running');
const done = await a.request(job + '/advance', 'POST');
assert.deepEqual(done.data.graph.cycles, ['a.py', 'b.py']);
assert.equal((await b.request(job)).status, 404);
assert.equal(
  (await a.request(snapshot + '/ask', 'POST', { question: 'describe a.py', save: true })).status,
  200,
);
assert.equal((await a.request(snapshot + '/runs')).data.length, 1);
assert.equal((await b.request(snapshot + '/runs')).status, 404);
const patches = (await a.request(snapshot)).data.files.map((f) => ({
  path: f.path,
  digest: f.hash,
  accepted: ['edit'],
  changes: [
    {
      id: 'edit',
      reason: 'fixture',
      description: 'fixture',
      risk: 'low',
      benefit: 'fixture',
      impact: 'fixture',
      assumptions: [],
      related: [],
      dependencies: [],
      source: 'developer',
      start: 1,
      end: 1,
      original: f.code,
      replacement: 'x = 1\n',
    },
  ],
}));
const applyProject = () => a.request(snapshot + '/patches', 'POST', { patches, apply: true });
assert.equal((await applyProject()).status, 200, 'atomic project patch');
assert.equal((await applyProject()).status, 409);
assert.equal((await a.request(snapshot)).data.files[0].code, files[0].code);
assert.equal((await a.request('/projects/' + project.data.project_id, 'DELETE')).status, 200);
assert.equal((await a.request(snapshot)).status, 404);
console.log(
  'Project isolation, cancellation, graph, retrieval, group application and stale snapshot passed.',
);
await a.auth.signOut();
await b.auth.signOut();
assert.equal((await a.request('/users/me')).status, 401);
console.log(
  'Local signup, verification, refresh, isolation, history, atomic apply, concurrent saves, deletion and logout passed.',
);
