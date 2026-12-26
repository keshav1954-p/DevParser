import axios from 'axios';
import { useAccount, references } from './account';
import { useEffect, useRef, useState } from 'react';
import { editor } from 'monaco-editor/editor/editor.api.js';
import type { Bug } from './Intelligence';

type Change = {
  id: string;
  start: number;
  end: number;
  description: string;
  reason: string;
  benefit: string;
  risk: string;
  impact: string;
  source: string;
  dependencies: string[];
  assumptions: string[];
};
type Report = {
  revision: string;
  candidate: string;
  changes: Change[];
  warnings: string[];
  validation: {
    status: string;
    syntax: string;
    runtime: string;
    risks: string[];
    location?: { line: number };
    stages: Record<string, Record<string, string>>;
    before: Record<string, number>;
    after: Record<string, number>;
    introduced: string[];
    resolved: string[];
    unresolved: string[];
  };
};
type Props = {
  current: React.RefObject<editor.IStandaloneCodeEditor | null>;
  findings: { id: string; description: string; start_line: number }[];
  bugs: Bug[];
};

export function Diff({
  original,
  candidate,
  language = 'python',
}: {
  original: string;
  candidate: string;
  language?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const view = editor.createDiffEditor(host.current, {
      readOnly: true,
      automaticLayout: true,
      renderSideBySide: true,
      ignoreTrimWhitespace: false,
      minimap: { enabled: false },
    });
    const left = editor.createModel(original, language);
    const right = editor.createModel(candidate, language);
    view.setModel({ original: left, modified: right });
    return () => {
      view.dispose();
      left.dispose();
      right.dispose();
    };
  }, [original, candidate, language]);
  return <div ref={host} style={{ height: 340 }} />;
}

export function Refactor({ current, findings, bugs }: Props) {
  const { api, prefs, revision, select, language } = useAccount();
  const [mode, setMode] = useState(prefs.refactoring_mode);
  const [provider, setProvider] = useState('');
  const [instructions, setInstructions] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [accepted, setAccepted] = useState<string[]>([]);
  const [original, setOriginal] = useState('');
  const [restore, setRestore] = useState<string>();
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const listener = current.current?.onDidChangeModelContent(() => {
      setReport(undefined);
      setSelected([]);
      setError('');
    });
    return () => listener?.dispose();
  }, [current]);
  const issues = [
    ...findings,
    ...bugs.map((b, i) => ({ id: 'ai-' + i, description: b.title, start_line: b.line })),
  ];
  async function preview(ids?: string[], commit = false) {
    const model = current.current?.getModel();
    if (!model?.getValue().trim()) return setError('Enter code first.');
    const version = model.getVersionId();
    const code = model.getValue();
    if (ids && code !== original) return setError('Source changed. Generate a new plan.');
    setBusy(true);
    setError('');
    const payload = ids
      ? { language, code, changes: report?.changes, revision: report?.revision, accepted: ids }
      : {
          language,
          code,
          mode,
          provider: provider || null,
          cloud_consent: provider === 'gemini',
          instructions,
          selected: selected.length ? selected : null,
          ai_findings: bugs,
        };
    try {
      const refs = references(revision, code);
      const persist =
        commit &&
        !!refs.revision_id &&
        window.confirm(
          'Replace the editor and save these changes as a new Supabase revision? Runtime behavior is unverified. Cancel to choose editor only.',
        );
      const response = await api.post<{ data: Report }>(
        '/v1/refactor' + (ids ? '/apply' : ''),
        payload,
        {
          params: {
            ...refs,
            mode,
            origin: provider || undefined,
            save_revision: persist,
            save_history: ids && !persist ? false : undefined,
          },
          timeout: 270000,
        },
      );
      if (model.getVersionId() !== version) return setError('Source changed. Request a fresh plan.');
      const next = response.data.data;
      if (
        commit &&
        next.validation.status !== 'validation failed' &&
        next.validation.syntax === 'passed' &&
        next.candidate === report?.candidate
      ) {
        if (
          persist ||
          window.confirm(
            'Replace editor contents with the reviewed changes? Runtime behavior is unverified. ' +
              next.validation.status +
              ' · ' +
              next.validation.risks.join(', '),
          )
        ) {
          if (persist) select(response.headers['x-revision-id']);
          setRestore(code);
          model.setValue(next.candidate);
        }
        return;
      }
      setOriginal(code);
      setReport(ids && report ? { ...next, warnings: report.warnings } : next);
      setAccepted(ids ?? next.changes.map((c) => c.id));
    } catch (cause) {
      const detail = axios.isAxiosError(cause) && cause.response?.data?.error;
      setError(typeof detail === 'string' ? detail : 'Refactoring failed. Original retained.');
    } finally {
      setBusy(false);
    }
  }
  const v = report?.validation;
  return (
    <section className="report refactor" aria-label="Refactoring">
      <h2>Refactor code</h2>
      <fieldset
        disabled={busy}
        onChange={() => {
          setReport(undefined);
          setError('');
        }}
      >
        <div className="actions">
          <select aria-label="Refactoring mode" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="conservative">Conservative</option>
            <option value="balanced">Balanced</option>
            <option value="aggressive">Aggressive</option>
          </select>
          <select
            aria-label="Refactoring provider"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
          >
            <option value="">{language === 'python' ? 'Ruff only' : 'No AI'}</option>
            <option value="ollama">Ollama</option>
            <option value="gemini">Gemini</option>
          </select>
          {provider && (
            <input
              placeholder="Optional constraints"
              aria-label="Refactoring instructions"
              maxLength={1500}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          )}
        </div>
        {provider === 'gemini' && (
          <p>
            Refactor Code sends masked source, evidence and instructions to Google. Remove secrets first.
            Charges may apply.
          </p>
        )}
        {!provider && language === 'python' && (
          <p>Only Ruff safe fixes are available offline. Select AI for deeper changes.</p>
        )}
        {issues.map((f) => (
          <label key={f.id}>
            <input
              type="checkbox"
              checked={selected.includes(f.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked ? [...selected, f.id] : selected.filter((id) => id !== f.id),
                )
              }
            />{' '}
            L{f.start_line} · {f.description}
          </label>
        ))}
        {mode === 'conservative' && !selected.length && <p>Run analysis and select an issue first.</p>}
        <button disabled={mode === 'conservative' && !selected.length} onClick={() => preview()}>
          Refactor Code
        </button>
      </fieldset>
      {restore !== undefined && (
        <button
          disabled={busy}
          onClick={() => {
            if (window.confirm('Replace current edits with the saved original?')) {
              current.current?.setValue(restore);
              setRestore(undefined);
            }
          }}
        >
          Restore original
        </button>
      )}
      <div role="status">{busy ? 'Building and validating preview…' : error}</div>
      {!busy && report && v && (
        <>
          {report.warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
          <h3>
            Plan · {accepted.length} of {report.changes.length} included
          </h3>
          {!report.changes.length && <p>No applicable changes proposed.</p>}
          {report.changes.map((c) => (
            <article key={c.id}>
              <strong>
                {c.id} · L{c.start}–{c.end} · {c.description}
              </strong>
              <p>
                {c.source} · {c.risk} risk · {c.reason} · {c.benefit}
              </p>
              <p>
                {c.impact} {c.assumptions.join(' ')}
              </p>
              {!!c.dependencies.length && <p>Requires: {c.dependencies.join(', ')}</p>}
              <button
                onClick={() =>
                  preview(
                    accepted.includes(c.id) ? accepted.filter((id) => id !== c.id) : [...accepted, c.id],
                  )
                }
              >
                {accepted.includes(c.id) ? 'Reject' : 'Accept'} {c.id}
              </button>
            </article>
          ))}
          {!!report.changes.length && (
            <>
              <div className="actions">
                <button onClick={() => preview(report.changes.map((c) => c.id))}>Accept All</button>
                <button onClick={() => preview([])}>Reject All</button>
              </div>
              <h3>Original → Proposed</h3>
              <Diff language={language} original={original} candidate={report.candidate} />
            </>
          )}
          <h3>Validation · {v.status}</h3>
          <p>
            Syntax: {v.syntax} {v.location && 'at line ' + v.location.line} · Runtime: {v.runtime}
          </p>
          {Object.entries(v.stages).map(([name, tools]) => (
            <p key={name}>
              {name}:{' '}
              {Object.entries(tools)
                .map(([k, s]) => k + ' ' + s)
                .join(' · ')}
            </p>
          ))}
          {!!v.risks.length && <p>Review changes to: {v.risks.join(', ')}</p>}
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {Object.keys(v.before).map((k) => (
                <tr key={k}>
                  <td>{k.replaceAll('_', ' ')}</td>
                  <td>{v.before[k]}</td>
                  <td>{v.after[k] ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(['resolved', 'unresolved', 'introduced'] as const).map((k) => (
            <p key={k}>
              {k}: {v[k].join('; ') || '—'}
            </p>
          ))}
          <div className="actions">
            <button
              disabled={!accepted.length || v.status === 'validation failed' || v.syntax !== 'passed'}
              onClick={() => preview(accepted, true)}
            >
              Apply to editor
            </button>
            <button
              onClick={() =>
                navigator.clipboard
                  .writeText(report.candidate)
                  .catch(() => setError('Clipboard unavailable.'))
              }
            >
              Copy proposed code
            </button>
          </div>
        </>
      )}
    </section>
  );
}
