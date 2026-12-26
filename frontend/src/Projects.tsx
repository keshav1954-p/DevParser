import { useEffect, useRef, useState } from 'react';
import { CloudUpload, GitBranch, FolderOpen, RefreshCw, ArrowRight } from 'lucide-react';
import axios from 'axios';
import { editor } from 'monaco-editor/editor/editor.api.js';
import { useAccount } from './account';
import { Diff } from './Refactor';

type FileRow = { path: string; language: string; code: string; hash: string; duplicate_of?: string };
type Origin = { repository: string; branch: string; commit: string };
type Source = { files: FileRow[]; excluded?: number } & Partial<Origin>;
type Snapshot = { id: string; project_id: string; created_at: string; origin: Origin | null };
type Ref = { path: string; line: number; explanation: string; status: string };
type Review = { path: string; candidate: string; validation: unknown };
type Patch = {
  path: string;
  digest: string;
  changes: { id: string; reason: string; risk: string; impact: string; dependencies: string[] }[];
  accepted: string[];
};
type Report = {
  ranges?: { path: string; start: number; end: number }[];
  limitations?: string;
  findings?: Ref[];
  patches?: Patch[];
  review?: Review[];
  result?: Snapshot;
};
type Job = {
  id: string;
  status: string;
  records: {
    path: string;
    statuses: Record<string, string>;
    symbols: { name: string; line: number }[];
    findings: { rule_id: string; start_line: number }[];
    truncated: boolean;
  }[];
  graph?: {
    edges: { path: string; line: number; kind: string; name: string; target: string | null }[];
    cycles: string[];
    coupled: string[];
    no_incoming: string[];
    large: [string, number][];
  };
};
const root = '/v1/projects';
function Reader({
  file,
  line,
  drafts,
  editable,
  onEdit,
}: {
  file: FileRow;
  line: number;
  drafts: Map<string, string>;
  editable: boolean;
  onEdit: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const view = editor.create(host.current, {
      value: drafts.get(file.path) ?? file.code,
      language: file.language,
      readOnly: !editable,
      automaticLayout: true,
      minimap: { enabled: false },
    });
    view.setPosition({ lineNumber: line, column: 1 });
    view.revealLineInCenter(line);
    const change = view.onDidChangeModelContent(() => {
      const code = view.getValue();
      if (code === file.code) drafts.delete(file.path);
      else drafts.set(file.path, code);
      onEdit();
    });
    return () => {
      change.dispose();
      view.dispose();
    };
  }, [file, line, editable, drafts]);
  return <div ref={host} style={{ height: 320 }} />;
}
export function Projects() {
  const { api, prefs } = useAccount();
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [snap, setSnap] = useState<Snapshot>();
  const [source, setSource] = useState<Source>({ files: [] });
  const [path, setPath] = useState('');
  const [line, setLine] = useState(1);
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [question, setQuestion] = useState('');
  const [provider, setProvider] = useState('');
  const [job, setJob] = useState<Job>();
  const [jobList, setJobList] = useState<{ id: string; status: string }[]>([]);
  const [runs, setRuns] = useState<{ id: string; kind: string; report: Report }[]>([]);
  const [answer, setAnswer] = useState<Report>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [save, setSave] = useState(false);
  const cancel = useRef(false);
  const keyInput = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const drafts = useRef(new Map<string, string>());
  const [dirty, setDirty] = useState(0);
  const file = source.files.find((f) => f.path === path);
  const base = root + '/snapshots/' + snap?.id;
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try {
      await action();
    } catch (e) {
      setNotice(
        axios.isAxiosError(e)
          ? e.response?.data?.error || 'Request failed. Check connectivity.'
          : e instanceof Error
            ? e.message
            : 'Operation failed.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function list() {
    setProjects((await api.get(root)).data.data);
  }
  useEffect(() => {
    alive.current = true;
    void perform(list);
    return () => {
      alive.current = false;
      cancel.current = true;
    };
  }, [api]);
  function jump(p: string, l = 1) {
    setPath(p);
    setLine(l);
  }
  function load(data: Source, snapshot?: Snapshot) {
    drafts.current.clear();
    setDirty(0);
    setSource(data);
    jump(data.files[0]?.path ?? '');
    setSnap(snapshot);
    setAnswer(undefined);
    setJob(undefined);
    setRuns([]);
    setJobList([]);
    if (data.repository) {
      setRepo(data.repository);
      setBranch(data.branch || 'main');
    }
  }
  async function history(id: string) {
    const prefix = root + '/snapshots/' + id;
    setRuns((await api.get(prefix + '/runs')).data.data);
    setJobList((await api.get(prefix + '/jobs')).data.data);
  }
  async function open(id: string) {
    const { snapshot, files } = (await api.get(root + '/snapshots/' + id)).data.data;
    load({ files, ...snapshot.origin }, snapshot);
    await history(id);
  }
  async function versions(id: string) {
    const rows = (await api.get(root + '/' + id + '/snapshots')).data.data;
    setSnapshots(rows);
    if (rows.length) await open(rows[0].id);
  }
  async function preview(files: File[]) {
    if (!files.length) return;
    if (files.length > 64 || files.reduce((a, b) => a + b.size, 0) > 1048576)
      throw Error('Select a smaller source set.');
    const zip = files.length === 1 && files[0].name.toLowerCase().endsWith('.zip');
    const body = zip
      ? files[0]
      : {
          files: await Promise.all(
            files.map(async (f) => ({
              path: f.webkitRelativePath || f.name,
              code: new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()),
            })),
          ),
        };
    load(
      (
        await api.post(
          root + (zip ? '/zip' : '/preview'),
          body,
          zip ? { headers: { 'Content-Type': 'application/zip' } } : {},
        )
      ).data.data,
    );
  }
  async function persist(previous?: string) {
    const title = previous
      ? 'Refresh'
      : prompt('Save all previewed files to Supabase as a new project? Enter name:')?.trim();
    if (!title || (previous && !confirm('Save this preview as a new immutable snapshot?'))) return;
    const row = (
      await api.post(root + '/snapshots', {
        title,
        previous,
        files: source.files.map(({ path, code }) => ({ path, code })),
        origin: source.repository ? { repository: source.repository, branch: source.branch } : undefined,
        commit: source.commit,
      })
    ).data.data;
    await list();
    await versions(row.project_id);
  }
  async function analyze(id?: string) {
    cancel.current = false;
    let state: Job = id
      ? (await api.get(root + '/jobs/' + id)).data.data
      : (await api.post(base + '/jobs')).data.data;
    setJob(state);
    while (alive.current && !cancel.current && ['queued', 'running'].includes(state.status)) {
      state = (await api.post(root + '/jobs/' + state.id + '/advance', null, { timeout: 95000 })).data
        .data;
      if (!cancel.current) setJob(state);
    }
    if (snap) await history(snap.id);
  }
  async function reviewDrafts() {
    const patches = source.files
      .filter((f) => drafts.current.has(f.path))
      .map((f) => ({
        path: f.path,
        digest: f.hash,
        accepted: ['draft'],
        changes: [
          {
            id: 'draft',
            related: [],
            start: 1,
            end: f.code.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n?|\n/).length,
            original: f.code,
            replacement: drafts.current.get(f.path),
            source: 'developer',
            description: 'Manual edit',
            reason: 'Developer draft',
            benefit: 'Requested changes',
            risk: 'high',
            impact: 'Behavior not verified',
            dependencies: [],
            assumptions: [],
          },
        ],
      }));
    setAnswer((await api.post(base + '/patches', { patches }, { timeout: 300000 })).data.data);
  }
  async function ask(propose: boolean) {
    if (
      provider === 'gemini' &&
      !confirm(
        'Send the question, selected source excerpts and evidence to Gemini? Redaction is best effort.',
      )
    )
      return;
    setAnswer(undefined);
    setAnswer(
      (
        await api.post(
          base + '/ask',
          {
            question,
            provider: provider || null,
            focus: path,
            propose,
            save,
            cloud_consent: provider === 'gemini',
          },
          { timeout: 300000 },
        )
      ).data.data,
    );
    if (snap && save) await history(snap.id);
  }
  return (
    <div className="projects">
      <div className="row">
        <h1>Repository workspace</h1>
        <span className="badge">{source.files.length} files</span>
      </div>
      <p>
        Preview files before saving them to a project. Analysis jobs save results with each snapshot.
      </p>
      <div role="status">
        {busy ? 'Working... ' : ''}
        {notice}
      </div>
      {busy && job && ['queued', 'running'].includes(job.status) && (
        <button
          onClick={async () => {
            cancel.current = true;
            try {
              setJob((await api.post(root + '/jobs/' + job.id + '/cancel')).data.data);
            } catch {
              setNotice('Reload job status.');
            }
          }}
        >
          Cancel after current file
        </button>
      )}
      <fieldset disabled={busy}>
        <fieldset disabled={dirty > 0}>
          <div className="import-grid">
            <label
              className="drop-zone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dirty || busy) return;
                const files = Array.from(e.dataTransfer.files);
                if (files.length) void perform(() => preview(files));
              }}
            >
              <CloudUpload />
              <strong>Drop source files or a ZIP here</strong>
              <span>Python, Java, JavaScript, TypeScript</span>
              <span className="browse">Browse files</span>
              <input
                type="file"
                multiple
                accept=".py,.java,.js,.ts,.mjs,.cjs,.zip"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = '';
                  void perform(() => preview(files));
                }}
              />
            </label>
            <div className="git-import">
              <h2>
                <GitBranch />
                Import from GitHub
              </h2>
              <div className="repo-fields">
                <label>
                  Repository
                  <input
                    placeholder="owner/repository"
                    aria-label="GitHub repository"
                    value={repo}
                    onChange={(e) => setRepo(e.target.value)}
                  />
                </label>
                <label>
                  Branch
                  <input
                    aria-label="Branch"
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                  />
                </label>
              </div>
              <details>
                <summary>Private repository access</summary>
                <p>
                  Use a short-lived, fine-grained token with read-only Contents access to this
                  repository. It is sent only to GitHub through the API.
                </p>
                <input
                  ref={keyInput}
                  type="password"
                  autoComplete="off"
                  placeholder="Optional read-only GitHub token"
                  aria-label="Optional GitHub token"
                />
              </details>
              <button
                className="primary"
                disabled={!repo.trim() || !branch.trim()}
                onClick={() =>
                  perform(async () => {
                    const credential = keyInput.current?.value;
                    if (keyInput.current) keyInput.current.value = '';
                    const result = await api.post(
                      root + '/github',
                      { repository: repo, branch },
                      { timeout: 45000, headers: credential ? { 'X-GitHub-Token': credential } : {} },
                    );
                    load(result.data.data);
                  })
                }
              >
                Fetch preview <ArrowRight />
              </button>
            </div>
          </div>
          <div className="row saved-heading">
            <h2>Saved projects</h2>
            <button className="quiet" onClick={() => perform(list)}>
              <RefreshCw />
              Refresh projects
            </button>
          </div>
          {!projects.length && !busy && (
            <div className="empty-report">
              <FolderOpen />
              <div>
                <strong>No saved projects yet</strong>
                <p>Import files above, then save a snapshot to get started.</p>
              </div>
            </div>
          )}
          <div className="actions">
            {projects.map((p) => (
              <button key={p.id} onClick={() => perform(() => versions(p.id))}>
                {p.name}
              </button>
            ))}
            {snapshots.length > 0 && (
              <select
                aria-label="Snapshot"
                value={snap?.id || ''}
                onChange={(e) => perform(() => open(e.target.value))}
              >
                <option disabled value="">
                  Snapshot history
                </option>
                {snapshots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.created_at}
                  </option>
                ))}
              </select>
            )}
            {snap && (
              <button
                onClick={() =>
                  perform(async () => {
                    if (!confirm('Delete this project with all snapshots, jobs and reports?')) return;
                    await api.delete(root + '/' + snap.project_id);
                    load({ files: [] });
                    setSnapshots([]);
                    await list();
                  })
                }
              >
                Delete project
              </button>
            )}
          </div>
        </fieldset>
        {!!source.files.length && (
          <>
            <p>
              {snap ? 'Saved ' + snap.id : 'Preview / excluded ' + source.excluded} {source.commit}
            </p>
            {!snap && (
              <>
                <button className="primary" onClick={() => perform(() => persist())}>
                  Save new project
                </button>
                {snapshots[0] && (
                  <button onClick={() => perform(() => persist(snapshots[0].id))}>
                    Append to {projects.find((p) => p.id === snapshots[0].project_id)?.name}
                  </button>
                )}
              </>
            )}
            <div className="desk">
              <aside>
                {source.files.map((f) => (
                  <button key={f.path} aria-pressed={f.path === path} onClick={() => jump(f.path)}>
                    {f.path} {f.duplicate_of && 'duplicate of ' + f.duplicate_of}
                  </button>
                ))}
              </aside>
              <div className="document">
                <nav>
                  {source.files.map((f) => (
                    <button key={f.path} aria-pressed={f.path === path} onClick={() => jump(f.path)}>
                      {f.path.split('/').pop()}
                    </button>
                  ))}
                </nav>
                {file && (
                  <Reader
                    file={file}
                    line={line}
                    drafts={drafts.current}
                    editable={!!snap && !busy}
                    onEdit={() => {
                      setDirty(drafts.current.size);
                      setAnswer(undefined);
                      setJob(undefined);
                    }}
                  />
                )}
              </div>
            </div>
            {snap && (
              <>
                {!!dirty && (
                  <>
                    <p>{dirty} unsaved files / up to five per group</p>
                    <button disabled={dirty > 5} onClick={() => perform(reviewDrafts)}>
                      Validate and compare drafts
                    </button>
                    <button
                      onClick={() => {
                        if (confirm('Discard all file edits?')) {
                          drafts.current.clear();
                          setDirty(0);
                          setAnswer(undefined);
                          setSource({ ...source, files: source.files.map((f) => ({ ...f })) });
                        }
                      }}
                    >
                      Discard drafts
                    </button>
                  </>
                )}
                <fieldset disabled={dirty > 0}>
                  <button className="primary" onClick={() => perform(() => analyze())}>
                    Analyze and save job
                  </button>
                  {jobList.map((j) => (
                    <span key={j.id}>
                      <button onClick={() => perform(() => analyze(j.id))}>
                        {j.status} / {j.id.slice(0, 8)}
                      </button>
                      <button
                        aria-label="Delete job"
                        onClick={() =>
                          perform(async () => {
                            if (confirm('Delete this analysis?')) {
                              await api.delete(root + '/jobs/' + j.id);
                              setJob(undefined);
                              await history(snap.id);
                            }
                          })
                        }
                      >
                        x
                      </button>
                    </span>
                  ))}
                  {job && (
                    <>
                      <p>
                        {job.status} / {job.records.length} of {source.files.length}
                      </p>
                      {job.records.map((r) => (
                        <details key={r.path}>
                          <summary>
                            {r.path} {JSON.stringify(r.statuses)} {r.truncated && 'truncated'}
                          </summary>
                          {r.findings.map((f, i) => (
                            <button key={i} onClick={() => jump(r.path, f.start_line)}>
                              {f.rule_id} L{f.start_line}
                            </button>
                          ))}
                          {r.symbols.map((s, i) => (
                            <button key={i} onClick={() => jump(r.path, s.line)}>
                              {s.name} L{s.line}
                            </button>
                          ))}
                        </details>
                      ))}
                      {job.graph && (
                        <details open>
                          <summary>Dependency graph / inferred, not runtime evidence</summary>
                          <p>
                            Cycle candidates: {job.graph.cycles.join(', ') || 'none'} | High coupling:{' '}
                            {job.graph.coupled.join(', ') || 'none'} | No incoming imports:{' '}
                            {job.graph.no_incoming.join(', ')} | Large declarations:{' '}
                            {JSON.stringify(job.graph.large)}
                          </p>
                          <div className="edges">
                            {job.graph.edges.slice(0, 300).map((e, i) => (
                              <div key={i}>
                                <button onClick={() => jump(e.path, e.line)}>
                                  {e.path}:{e.line}
                                </button>{' '}
                                {e.kind} {e.name} &rarr;{' '}
                                {e.target ? (
                                  <button onClick={() => jump(e.target!)}>{e.target}</button>
                                ) : (
                                  'unresolved'
                                )}
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </>
                  )}
                  <div className="actions">
                    <input
                      aria-label="Repository question"
                      placeholder="Ask about this snapshot"
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                    />
                    <select
                      aria-label="Repository provider"
                      value={provider}
                      onChange={(e) => setProvider(e.target.value)}
                    >
                      <option value="">Evidence only</option>
                      <option value="ollama">Ollama</option>
                      <option disabled={!prefs.cloud_processing_consent} value="gemini">
                        Gemini (cloud)
                      </option>
                    </select>
                    <label>
                      <input
                        type="checkbox"
                        checked={save}
                        onChange={(e) => setSave(e.target.checked)}
                      />
                      Save report and patches
                    </label>
                    <button disabled={!question} onClick={() => perform(() => ask(false))}>
                      Retrieve / ask
                    </button>
                    <button disabled={!provider || !question} onClick={() => perform(() => ask(true))}>
                      Propose changes
                    </button>
                  </div>
                  {runs.map((r) => (
                    <span key={r.id}>
                      <button
                        onClick={() =>
                          perform(async () => {
                            if (r.report.patches?.length) {
                              const fresh = await api.post(
                                base + '/patches',
                                { patches: r.report.patches },
                                { timeout: 300000 },
                              );
                              setAnswer({ ...r.report, review: fresh.data.data.review });
                            } else setAnswer({ ...r.report, review: undefined });
                          })
                        }
                      >
                        {r.kind} / {r.id.slice(0, 8)}
                      </button>
                      <button
                        aria-label="Delete saved report"
                        onClick={() =>
                          perform(async () => {
                            await api.delete(root + '/runs/' + r.id);
                            setAnswer(undefined);
                            await history(snap.id);
                          })
                        }
                      >
                        x
                      </button>
                    </span>
                  ))}
                </fieldset>
                {answer && (
                  <>
                    <p>{answer.limitations}</p>
                    {answer.ranges?.map((r) => (
                      <button key={r.path} onClick={() => jump(r.path, r.start)}>
                        {r.path}:{r.start}-{r.end}
                      </button>
                    ))}
                    {answer.findings?.map((f, i) => (
                      <button key={i} onClick={() => jump(f.path, f.line)}>
                        {f.status}: {f.explanation} ({f.path}:{f.line})
                      </button>
                    ))}
                    {answer.review?.map((r) => (
                      <section key={r.path}>
                        <h3>{r.path}</h3>
                        <pre>
                          {JSON.stringify(
                            answer.patches?.find((p) => p.path === r.path)?.changes,
                            null,
                            2,
                          )}
                        </pre>
                        <Diff
                          original={source.files.find((f) => f.path === r.path)?.code || ''}
                          candidate={r.candidate}
                          language={source.files.find((f) => f.path === r.path)?.language}
                        />
                        <details>
                          <summary>Static validation</summary>
                          <pre>{JSON.stringify(r.validation, null, 2)}</pre>
                        </details>
                      </section>
                    ))}
                    {!!answer.review?.length && (
                      <button
                        onClick={() =>
                          perform(async () => {
                            if (
                              !confirm(
                                'Accept the entire reviewed group as a new snapshot? No runtime verification.',
                              )
                            )
                              return;
                            await api.post(
                              base + '/patches',
                              { patches: answer.patches, apply: true },
                              { timeout: 300000 },
                            );
                            await versions(snap.project_id);
                          })
                        }
                      >
                        Revalidate and accept group
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
    </div>
  );
}
