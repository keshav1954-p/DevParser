import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite();
await db.exec(`create role authenticated; create role anon; create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$;
grant usage on schema auth to authenticated;
insert into auth.users values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');`);
await db.exec(
  readFileSync(
    new URL('../supabase/migrations/20261216000100_devparser.sql', import.meta.url),
    'utf8',
  ).replace(/^\uFEFF/, ''),
);
await db.exec(
  readFileSync(new URL('../supabase/migrations/20261219000100_projects.sql', import.meta.url), 'utf8'),
);
const asUser = (n) =>
  db.exec("set role authenticated; set test.uid='00000000-0000-4000-8000-00000000000" + n + "'");
await asUser(1);
const first = (await db.query("select * from save_revision(null,null,'abc','a.py','','first')")).rows[0];
assert.equal(first.revision_number, 1);
const save =
  "select * from save_revision('" + first.workspace_id + "','" + first.id + "','next','a.py',''";
await assert.rejects(db.query(save + ",run=>'{}')"));
assert.equal((await db.query(save + ')')).rows[0].revision_number, 2);
await assert.rejects(db.query(save + ')'));
await assert.rejects(db.query("update revisions set source_code='bad'"));
await assert.rejects(db.query('update workspaces set user_id=gen_random_uuid()'));
for (const kind of ['analyze', 'refactor'])
  await db.query(
    "insert into runs(workspace_id,revision_id,analysis_type,status,report,duration_ms) values($1,$2,$3,'ok','{}',1)",
    [first.workspace_id, first.id, kind],
  );
await asUser(2);
for (const table of ['workspaces', 'revisions', 'runs'])
  assert.equal((await db.query('select * from ' + table)).rows.length, 0);
assert.equal((await db.query('delete from runs')).affectedRows, 0);
assert.equal((await db.query("update workspaces set name='bad'")).affectedRows, 0);
await assert.rejects(db.query(save + ')'));
await asUser(1);
assert.equal((await db.query('select * from runs')).rows.length, 2);
await db.query('delete from workspaces');
await db.exec('reset role');
for (const table of ['workspaces', 'revisions', 'runs'])
  assert.equal((await db.query('select * from ' + table)).rows.length, 0);
await asUser(1);
const append = async (parent) =>
  (
    await db.query("select * from append_snapshot('example',$1,$2,null)", [
      parent,
      JSON.stringify([{ path: 'a.py', code: 'x=1' }]),
    ])
  ).rows[0];
const snapshot = await append(null);
await append(snapshot.id);
await assert.rejects(append(snapshot.id));
assert.equal((await db.query('select * from project_sources')).rows.length, 1);
await db.query(
  "insert into project_runs(project_id,snapshot_id,kind,report) values($1,$2,'index','{}')",
  [snapshot.project_id, snapshot.id],
);
await db.query('insert into project_jobs(project_id,snapshot_id) values($1,$2)', [
  snapshot.project_id,
  snapshot.id,
]);
await asUser(2);
for (const t of ['projects', 'snapshots', 'project_runs', 'project_sources', 'project_jobs'])
  assert.equal((await db.query('select * from ' + t)).rows.length, 0);
await assert.rejects(append(snapshot.id));
const other = await append(null);
await assert.rejects(
  db.query(
    "insert into project_runs(project_id,snapshot_id,kind,report) values($1,$2,'proposal','{}')",
    [other.project_id, snapshot.id],
  ),
);
await assert.rejects(db.query("update snapshots set manifest='[]'"));
await db.query('delete from projects');
await asUser(1);
assert.equal((await db.query('select * from projects')).rows.length, 1);
await db.query('delete from projects');
await db.close();
console.log('Migration, RLS, rollback, immutability, stale writes and cascade passed');
