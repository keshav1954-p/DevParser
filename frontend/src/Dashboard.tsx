import { useEffect, useMemo, useRef, useState } from 'react';
import { editor } from 'monaco-editor/editor/editor.api.js';
import axios from 'axios';
import { clientFor, Context, type Prefs, type Revision } from './account';
import { Topbar } from './Topbar';
import {
  CodeXml,
  FolderGit2,
  FolderOpen,
  History,
  GitBranch,
  WandSparkles,
  ChartNoAxesColumn,
  Settings2,
  Plus,
  Save,
  Upload,
  RefreshCw,
  FolderPlus,
  FileCode2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Projects } from './Projects';
import { Analysis } from './Analysis';
import { Diff } from './Refactor';

type Space = { id: string; name: string; description: string; current: Revision };
type Entry = {
  id: string;
  name?: string;
  description?: string;
  revision_number?: number;
  change_summary?: string;
  analysis_type?: string;
  operation?: string;
  status?: string;
  provider?: string;
  duration_ms?: number;
  created_at: string;
};
const choices = {
  theme: ['dark', 'light'],
  explanation_level: ['beginner', 'intermediate', 'advanced'],
  preferred_provider: ['ollama', 'gemini'],
  refactoring_mode: ['balanced', 'conservative', 'aggressive'],
};
const tabs = ['Workspaces', 'Revisions', 'History', 'Refactors', 'Usage', 'Settings'];

const icons = [FolderOpen, GitBranch, History, WandSparkles, ChartNoAxesColumn, Settings2];
export function Dashboard({ user, email }: { user: string; email?: string }) {
  const [repository, setRepository] = useState(false);
  const [language, setLanguage] = useState('python');
  const [catalog, setCatalog] = useState<
    { language: string; operations: string[]; analysis_types: Record<string, string> }[]
  >([]);
  const api = useMemo(() => clientFor(user), [user]);
  useEffect(() => {
    api
      .get('/v1/languages')
      .then((r) => setCatalog(r.data.data))
      .catch(() => setNotice('Language list unavailable'));
  }, [api]);
  const current = useRef<editor.IStandaloneCodeEditor | null>(null);
  const [prefs, setPrefs] = useState<Prefs>();
  const workspaceDialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<Entry>();
  const [revision, setRevision] = useState<Revision>();
  const [modified, setModified] = useState(false);
  useEffect(() => {
    const model = current.current?.getModel();
    if (!revision || !model) {
      setModified(false);
      return;
    }
    const compare = () => setModified(model.getValue() !== revision.source_code);
    compare();
    const listener = model.onDidChangeContent(compare);
    return () => listener.dispose();
  }, [revision]);
  const [filename, setFilename] = useState('scratch.py');
  const [tab, setTab] = useState('Workspaces');
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [items, setItems] = useState<Entry[]>([]);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [detail, setDetail] = useState('');
  const [comparison, setComparison] = useState<Revision>();
  const [kind, setKind] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [scoped, setScoped] = useState(false);
  const [loading, setLoading] = useState(false);
  const history = tab === 'History' || tab === 'Refactors';
  useEffect(() => {
    api
      .get('/v1/preferences')
      .then((r) => setPrefs(r.data.data))
      .catch(() => setNotice('Cannot load preferences. Check the API and Supabase migration.'));
  }, [api, refresh]);
  useEffect(() => {
    if (!prefs) return;
    editor.setTheme(prefs.theme === 'dark' ? 'devparser-dark' : 'devparser-light');
    document.documentElement.dataset.theme = prefs.theme;
    return () => {
      delete document.documentElement.dataset.theme;
    };
  }, [prefs]);
  useEffect(() => {
    const controller = new AbortController();
    setItems([]);
    setDetail('');
    setComparison(undefined);
    if (tab === 'Settings' || (tab === 'Revisions' && !revision)) {
      setLoading(false);
      return;
    }
    const path =
      tab === 'Revisions'
        ? '/workspaces/' + revision?.workspace_id + '/revisions'
        : history
          ? '/history'
          : '/' + tab.toLowerCase();
    const params = history
      ? {
          page,
          workspace_id: scoped ? revision?.workspace_id : undefined,
          analysis_type:
            tab === 'Refactors' ? (kind === 'apply' ? 'apply' : 'refactor') : kind || undefined,
          since: since || undefined,
          until: until || undefined,
        }
      : { page };
    setLoading(true);
    api
      .get('/v1' + path, { params, signal: controller.signal })
      .then((r) => setItems(r.data.data))
      .catch(() => {
        if (!controller.signal.aborted) setNotice('List unavailable. Retry refresh.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, revision, refresh, tab, page, kind, since, until, scoped, history]);

  async function perform(action: () => Promise<void>) {
    setPending(true);
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(
        axios.isAxiosError(error)
          ? error.response?.data?.error || 'API unavailable. Retry.'
          : 'Operation failed.',
      );
    } finally {
      setPending(false);
    }
  }
  function load(row?: Revision, code = '', file = 'scratch.py') {
    if (
      current.current?.getValue() &&
      !confirm('Replace the editor contents? Unsaved changes will be lost.')
    )
      return;
    setLanguage('python');
    current.current?.setValue(row?.source_code ?? code);
    setRevision(row);
    setFilename(row?.filename ?? file);
    setComparison(undefined);
    setPage(0);
  }
  function saved(row: Revision) {
    setRevision(row);
    setFilename(row.filename);
    setNotice('Saved revision ' + row.revision_number);
    setRefresh((n) => n + 1);
  }
  function showWorkspace(item?: Entry) {
    setEditing(item);
    setNotice('');
    workspaceDialog.current?.showModal();
  }
  async function saveWorkspace(form: HTMLFormElement) {
    const data = new FormData(form);
    const fields = {
      name: String(data.get('name')).trim(),
      description: String(data.get('description')).trim(),
    };
    if (editing) {
      await api.patch('/v1/workspaces/' + editing.id, fields);
      setRefresh((n) => n + 1);
      setNotice('Workspace updated.');
    } else {
      const code = current.current?.getValue() ?? '';
      saved((await api.post('/v1/workspaces', { ...fields, code, filename })).data.data);
    }
    workspaceDialog.current?.close();
    form.reset();
  }
  async function saveRevision() {
    const code = current.current?.getValue() ?? '';
    if (revision) {
      saved(
        (
          await api.post('/v1/workspaces/' + revision.workspace_id + '/revisions', {
            code,
            filename,
            parent_revision_id: revision.id,
          })
        ).data.data,
      );
    }
  }
  async function inspect(item: Entry) {
    if (history) setDetail(JSON.stringify((await api.get('/v1/history/' + item.id)).data.data, null, 2));
    if (tab === 'Workspaces') {
      const space: Space = (await api.get('/v1/workspaces/' + item.id)).data.data;
      load(space.current);
    }
    if (tab === 'Revisions') setComparison((await api.get('/v1/revisions/' + item.id)).data.data);
  }
  async function remove(item: Entry) {
    if (!confirm(history ? 'Delete saved report?' : 'Delete workspace, all revisions and reports?'))
      return;
    await api.delete('/v1/' + (history ? 'history' : 'workspaces') + '/' + item.id);
    if (item.id === revision?.workspace_id) setRevision(undefined);
    setRefresh((n) => n + 1);
  }
  async function update(values: Partial<Prefs>) {
    setPrefs((await api.patch('/v1/preferences', values)).data.data);
    setNotice('Settings saved.');
  }
  if (!prefs)
    return (
      <>
        <Topbar signedIn email={email} />
        <main className="loading">
          {notice || 'Loading settings…'} <button onClick={() => setRefresh((n) => n + 1)}>Retry</button>
        </main>
      </>
    );
  return (
    <Context.Provider
      value={{
        api,
        language,
        prefs,
        revision,
        saved,
        filename,
        select: (id) =>
          void perform(async () => {
            saved((await api.get('/v1/revisions/' + id)).data.data);
          }),
      }}
    >
      <Topbar
        signedIn
        email={email}
        theme={prefs.theme}
        toggle={() => perform(() => update({ theme: prefs.theme === 'dark' ? 'light' : 'dark' }))}
      >
        <nav className="switcher" aria-label="Workspace view">
          <button aria-pressed={!repository} onClick={() => setRepository(false)}>
            <CodeXml />
            Editor
          </button>
          <button aria-pressed={repository} onClick={() => setRepository(true)}>
            <FolderGit2 />
            Repositories
          </button>
        </nav>
      </Topbar>
      <dialog
        ref={workspaceDialog}
        className="workspace-modal"
        aria-labelledby="workspace-dialog-title"
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <form
          key={editing?.id ?? 'new'}
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            void perform(() => saveWorkspace(form));
          }}
        >
          <h2 id="workspace-dialog-title">{editing ? 'Edit workspace' : 'Save as workspace'}</h2>
          {!editing && (
            <p>Save the current source as a private revision in Supabase. Remove any secrets first.</p>
          )}
          <label>
            Workspace name
            <input
              name="name"
              required
              pattern=".*\S.*"
              maxLength={120}
              defaultValue={editing?.name}
              placeholder="e.g. Data utilities"
            />
          </label>
          <label>
            Description (optional)
            <input name="description" maxLength={1000} defaultValue={editing?.description} />
          </label>
          {notice && <p role="status">{notice}</p>}
          <div className="actions">
            <button type="button" disabled={pending} onClick={() => workspaceDialog.current?.close()}>
              Cancel
            </button>
            <button className="primary" disabled={pending}>
              {pending ? 'Saving…' : editing ? 'Update workspace' : 'Save workspace'}
            </button>
          </div>
        </form>
      </dialog>
      <main className="workspace">
        <div hidden={!repository}>
          <Projects />
        </div>
        <div hidden={repository}>
          <div className="workspace-title">
            <div>
              <h1>Code workspace</h1>
              <div className="file-state">
                <FileCode2 />
                {revision ? 'Revision ' + revision.revision_number : 'Scratch file'}
                <i />
                {revision ? (modified ? 'Unsaved changes' : 'Saved') : 'Not saved'}
              </div>
            </div>
            <div className="actions toolbar">
              <select
                aria-label="Language"
                disabled={!!revision}
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
              >
                {!catalog.length && <option value="python">Python</option>}
                {catalog.map((c) => (
                  <option key={c.language}>{c.language}</option>
                ))}
              </select>

              <button disabled={pending || language !== 'python'} onClick={() => showWorkspace()}>
                <FolderPlus />
                {revision ? 'Save a copy' : 'Save as workspace'}
              </button>
              {revision && (
                <button
                  className="primary"
                  disabled={pending || !modified}
                  onClick={() => perform(saveRevision)}
                >
                  <Save />
                  Save changes
                </button>
              )}
              <button onClick={() => load()}>
                <Plus />
                New scratch
              </button>
              <label className="file-button">
                <Upload />
                Load Python
                <input
                  type="file"
                  accept=".py"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file)
                      void perform(async () => {
                        const result = await api.post('/v1/upload', file, {
                          params: { filename: file.name },
                          headers: { 'Content-Type': 'application/octet-stream' },
                        });
                        load(undefined, result.data.data.code, file.name);
                      });
                  }}
                />
              </label>
            </div>
          </div>
          <div className="desk">
            <aside className="sidebar">
              <nav aria-label="Workspace tools">
                {tabs.map((t, i) => {
                  const Icon = icons[i];
                  return (
                    <button
                      key={t}
                      aria-pressed={tab === t}
                      onClick={() => {
                        setTab(t);
                        setPage(0);
                        setKind('');
                      }}
                    >
                      <Icon />
                      {t}
                    </button>
                  );
                })}
              </nav>
              <div className="sidebar-body">
                <div className="row">
                  <h2>{tab}</h2>
                  <button
                    className="quiet"
                    aria-label="Refresh"
                    onClick={() => setRefresh((n) => n + 1)}
                  >
                    <RefreshCw />
                  </button>
                </div>
                {history && (
                  <>
                    <select
                      aria-label="Report type"
                      value={kind}
                      onChange={(e) => {
                        setKind(e.target.value);
                        setPage(0);
                      }}
                    >
                      {(tab === 'Refactors'
                        ? ['refactor', 'apply']
                        : ['', 'parse', 'analyze', 'explain', 'review', 'validate', 'refactor', 'apply']
                      ).map((k) => (
                        <option key={k} value={k}>
                          {k || 'All reports'}
                        </option>
                      ))}
                    </select>
                    <label>
                      From{' '}
                      <input
                        type="date"
                        value={since}
                        onChange={(e) => {
                          setSince(e.target.value);
                          setPage(0);
                        }}
                      />
                    </label>
                    <label>
                      To{' '}
                      <input
                        type="date"
                        value={until}
                        onChange={(e) => {
                          setUntil(e.target.value);
                          setPage(0);
                        }}
                      />
                    </label>
                    {revision && (
                      <label>
                        <input
                          type="checkbox"
                          checked={scoped}
                          onChange={(e) => {
                            setScoped(e.target.checked);
                            setPage(0);
                          }}
                        />{' '}
                        This workspace
                      </label>
                    )}
                  </>
                )}
                {tab === 'Settings' ? (
                  <fieldset disabled={pending}>
                    {Object.entries(choices).map(([k, options]) => (
                      <label key={k}>
                        {k.replaceAll('_', ' ')}
                        <select
                          value={String(prefs[k as keyof Prefs])}
                          onChange={(e) => perform(() => update({ [k]: e.target.value }))}
                        >
                          {options.map((value) => (
                            <option key={value}>{value}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                    <label>
                      <input
                        type="checkbox"
                        checked={prefs.save_history}
                        onChange={(e) => perform(() => update({ save_history: e.target.checked }))}
                      />{' '}
                      Save reports for saved revisions in Supabase
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={prefs.cloud_processing_consent}
                        onChange={(e) =>
                          perform(() => update({ cloud_processing_consent: e.target.checked }))
                        }
                      />{' '}
                      Allow masked source to Gemini when selected
                    </label>
                    <p>Ollama inference is local. Saved code and reports are stored in Supabase.</p>
                  </fieldset>
                ) : (
                  <>
                    {loading ? (
                      'Loading…'
                    ) : !items.length ? (
                      <div className="empty-side">
                        <FolderOpen />
                        <strong>
                          {tab === 'Workspaces' ? 'No workspaces yet' : 'Nothing here yet'}
                        </strong>
                        <p>
                          {tab === 'Workspaces'
                            ? 'Save a Python scratch file to keep its revisions here.'
                            : tab === 'Revisions'
                              ? 'Open a saved workspace to see its revisions.'
                              : 'Records will appear here when available.'}
                        </p>
                      </div>
                    ) : null}
                    {tab === 'Usage' && (
                      <p>
                        {items.length} operations on page ·{' '}
                        {items.reduce((sum, i) => sum + (i.duration_ms ?? 0), 0)} ms
                      </p>
                    )}
                    {items.map((item) => (
                      <article key={item.id}>
                        {tab !== 'Usage' && (
                          <button disabled={pending} onClick={() => perform(() => inspect(item))}>
                            {item.name || item.analysis_type || 'Compare v' + item.revision_number}
                          </button>
                        )}
                        <p>
                          {[
                            item.description || item.change_summary || item.operation,
                            item.status,
                            item.provider,
                            new Date(item.created_at).toLocaleString(),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                        {tab === 'Workspaces' && (
                          <button onClick={() => showWorkspace(item)}>Edit</button>
                        )}
                        {(history || tab === 'Workspaces') && (
                          <button disabled={pending} onClick={() => perform(() => remove(item))}>
                            Delete
                          </button>
                        )}
                      </article>
                    ))}
                    {(page > 0 || items.length === 20) && (
                      <div className="row">
                        <button disabled={!page} onClick={() => setPage(page - 1)}>
                          <ChevronLeft />
                          Previous
                        </button>
                        <button disabled={items.length < 20} onClick={() => setPage(page + 1)}>
                          Next
                          <ChevronRight />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
              <p role="status">{pending ? 'Working…' : notice}</p>
            </aside>
            <div className="document">
              {detail && (
                <details open>
                  <summary>Historical report · not current analysis</summary>
                  <pre>{detail}</pre>
                </details>
              )}
              {comparison && revision && (
                <>
                  <h3>
                    Saved v{revision.revision_number} → v{comparison.revision_number}
                  </h3>
                  <Diff original={revision.source_code} candidate={comparison.source_code} />
                  <button onClick={() => load(comparison)}>Open previous revision</button>
                  <button
                    disabled={pending}
                    onClick={() =>
                      perform(async () => {
                        if (!confirm('Restore as a new saved revision and replace current edits?'))
                          return;
                        const space: Space = (await api.get('/v1/workspaces/' + revision.workspace_id))
                          .data.data;
                        if (
                          space.current.id !== revision.id &&
                          !confirm(
                            'The latest saved revision is v' +
                              space.current.revision_number +
                              '. Restore on top of it?',
                          )
                        )
                          return;
                        const row = (
                          await api.post('/v1/revisions/' + comparison.id + '/restore', null, {
                            params: { parent: space.current.id },
                          })
                        ).data.data;
                        current.current?.setValue(row.source_code);
                        saved(row);
                      })
                    }
                  >
                    Restore as new revision
                  </button>
                </>
              )}
              <Analysis current={current} />
            </div>
          </div>
        </div>
      </main>
    </Context.Provider>
  );
}
