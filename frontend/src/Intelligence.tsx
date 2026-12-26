import axios from 'axios';
import { useAccount, references } from './account';
import { useEffect, useState } from 'react';
import type { editor } from 'monaco-editor/editor/editor.api.js';

type Ref = { line: number; explanation: string };
export type Bug = Ref & {
  title: string;
  category: string;
  confidence: string;
  severity: string;
  evidence: string;
  trigger: string | null;
  suggested_fix: string;
};
type Estimate = Ref & {
  time: string;
  auxiliary_space: string;
  assumptions: string;
  best_case: string | null;
  worst_case: string | null;
  bottleneck: string | null;
};
type Result = {
  purpose: string;
  inputs: string;
  outputs: string;
  concepts: string[];
  assumptions: string[];
  functions: (Ref & { name: string })[];
  flow: Ref[];
  bugs?: Bug[];
  estimates?: Estimate[];
  improvements?: Ref[];
};
type Response = { data: Result; statuses: Record<string, string> };

export function Intelligence({
  current,
  jump,
  onBugs,
}: {
  onBugs: (bugs: Bug[]) => void;
  current: React.RefObject<editor.IStandaloneCodeEditor | null>;
  jump: (line: number) => void;
}) {
  const { api, revision, prefs, language } = useAccount();
  const [providers, setProviders] = useState<Record<string, boolean>>();
  const [provider, setProvider] = useState(prefs.preferred_provider);
  const [level, setLevel] = useState(prefs.explanation_level);
  const [answer, setAnswer] = useState<Response>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api
      .get('/v1/providers', { timeout: 5000 })
      .then(({ data }) => setProviders(data.data))
      .catch(() => setError('Provider status unavailable. Reload to retry.'));
    const listener = current.current?.onDidChangeModelContent(() => {
      setAnswer(undefined);
      setError('');
    });
    return () => listener?.dispose();
  }, [current]);

  async function run(task: string) {
    const model = current.current?.getModel();
    if (!model?.getValue().trim()) return setError('Enter code first.');
    const version = model.getVersionId();
    setBusy(true);
    setError('');
    setAnswer(undefined);
    try {
      const response = await api.post<Response>(
        '/v1/explain',
        {
          language,
          code: model.getValue(),
          provider,
          level,
          task,
          cloud_consent: provider === 'gemini',
        },
        { params: references(revision, model.getValue()), timeout: 220000 },
      );
      if (version === model.getVersionId()) setAnswer(response.data);
      else setError('Code changed. Request a new review.');
    } catch (cause) {
      const detail = axios.isAxiosError(cause) && cause.response?.data?.error;
      setError(typeof detail === 'string' ? detail : 'AI unavailable. Static checks still work.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => onBugs(answer?.data.bugs ?? []), [answer, onBugs]);
  const result = answer?.data;
  const link = (ref: Ref) => <button onClick={() => jump(ref.line)}>Line {ref.line}</button>;
  return (
    <section className="report intelligence" aria-label="AI assistance">
      <h2>AI assistance</h2>
      <div className="actions">
        <select
          aria-label="Provider"
          disabled={busy}
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value);
            setAnswer(undefined);
            setError('');
          }}
        >
          {['ollama', 'gemini'].map((p) => (
            <option key={p} value={p}>
              {p} · {providers ? (providers[p] ? 'configured' : 'not configured') : 'unknown'}
            </option>
          ))}
        </select>
        <select
          aria-label="Explanation level"
          disabled={busy}
          value={level}
          onChange={(e) => {
            setLevel(e.target.value);
            setAnswer(undefined);
          }}
        >
          <option value="beginner">Beginner</option>
          <option value="intermediate">Intermediate</option>
          <option value="advanced">Advanced</option>
        </select>
      </div>
      {provider === 'gemini' ? (
        <p>
          Both actions send masked source and static evidence to Google Gemini. Redaction is best effort.
          Remove secrets first. API charges may apply.
        </p>
      ) : (
        <p>Uses the local Ollama server. No fallback to Gemini.</p>
      )}
      <div className="actions">
        <button disabled={busy || !providers?.[provider]} onClick={() => run('explain')}>
          Explain code
        </button>
        <button disabled={busy || !providers?.[provider]} onClick={() => run('review')}>
          AI review
        </button>
      </div>
      <div role="status">{busy ? 'Gathering evidence and requesting AI…' : error}</div>
      {result && (
        <>
          <h3>AI explanation · {provider}</h3>
          <p>
            {Object.entries(answer.statuses)
              .map(([key, value]) => key + ': ' + value)
              .join(' · ')}
          </p>
          <p>{result.purpose}</p>
          <p>Inputs: {result.inputs}</p>
          <p>Outputs: {result.outputs}</p>
          {result.functions.map((f) => (
            <p key={f.line}>
              {link(f)} {f.name}: {f.explanation}
            </p>
          ))}
          <h3>Execution flow</h3>
          {result.flow.map((r, i) => (
            <p key={i}>
              {link(r)} {r.explanation}
            </p>
          ))}
          {!!result.concepts.length && <p>Concepts: {result.concepts.join('; ')}</p>}
          {!!result.assumptions.length && <p>Assumptions: {result.assumptions.join('; ')}</p>}
          {result.bugs && <h3>AI suspicions · unverified ({result.bugs.length})</h3>}
          {result.bugs?.map((b, i) => (
            <article key={i}>
              {link(b)} <strong>{b.title}</strong> · {b.category} · severity {b.severity} · confidence{' '}
              {b.confidence}
              <p>{b.explanation}</p>
              <p>Evidence: {b.evidence}</p>
              {b.trigger && <p>Trigger: {b.trigger}</p>}
              <p>Suggested fix: {b.suggested_fix}</p>
            </article>
          ))}
          {result.estimates && <h3>AI estimates · not benchmarks</h3>}
          {result.estimates?.map((e, i) => (
            <article key={i}>
              {link(e)} Time: {e.time} · Auxiliary space: {e.auxiliary_space}
              {e.best_case && ' · Best: ' + e.best_case}
              {e.worst_case && ' · Worst: ' + e.worst_case}
              <p>{e.explanation}</p>
              <p>Assumptions: {e.assumptions}</p>
              {e.bottleneck && <p>Bottleneck: {e.bottleneck}</p>}
            </article>
          ))}
          {result.improvements && <h3>Suggestions ({result.improvements.length})</h3>}
          {result.improvements?.map((r, i) => (
            <p key={i}>
              {link(r)} {r.explanation}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
