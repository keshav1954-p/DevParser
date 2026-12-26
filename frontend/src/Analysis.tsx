import {
  FileCode2,
  Play,
  ScanSearch,
  Sparkles,
  WandSparkles,
  LoaderCircle,
  CodeXml,
} from 'lucide-react';
import { Refactor } from './Refactor';
import { Intelligence, type Bug } from './Intelligence';
import axios from 'axios';
import { useAccount, references } from './account';
import { useEffect, useState, useRef } from 'react';
import { editor } from 'monaco-editor/editor/editor.api.js';
import { Editor } from './Editor';

type NodeInfo = {
  kind: string;
  name?: string;
  names?: string[];
  line: number;
  depth: number;
  method: boolean;
  parameters?: string[];
};
type Finding = {
  id: string;
  source: string;
  rule_id: string;
  title: string;
  description: string;
  start_line: number;
  severity?: string;
  confidence?: string;
  suggested_fix?: string;
};
type Report = {
  language_metrics?: Record<string, number>;
  statuses: Record<string, string>;
  structure: { nodes: NodeInfo[]; syntax_error: { line?: number; column?: number } | null };
  findings: Finding[];
  metrics: null | {
    functions: { name: string; line: number; complexity: number }[];
    loc: number;
    sloc: number;
    lloc: number;
    blank: number;
    comments: number;
    cyclomatic_complexity: number;
    maintainability_index: number;
  };
};

export function Analysis({
  current,
}: {
  current: React.RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const { api, revision, filename, language } = useAccount();
  const [bugs, setBugs] = useState<Bug[]>([]);

  const [panel, setPanel] = useState('Results');
  const assisted = ['python', 'java'].includes(language);
  const panels = assisted ? ['Results', 'AI assistance', 'Refactor'] : ['Results'];
  function sample() {
    const m = current.current?.getModel();
    if (!m) return;
    if (
      m.getValue().trim() &&
      m.getValue().trim() !== '# Write your Python code here' &&
      !confirm('Replace your current editor contents with the example?')
    )
      return;
    const samples: Record<string, string> = {
      python:
        'import os\n\ndef average(values):\n    total = sum(values)\n    return total / len(values)\n\nprint(average([]))\n',
      java: 'import java.util.List;\n\nclass Example {\n    int twice(int value) {\n        int result = 0;\n        return value * 2;\n    }\n}\n',
      javascript:
        'const total = 10;\n\nfunction double(value) {\n  return value * 2;\n}\n\nconsole.log(double(count));\n',
      typescript:
        'const count: number = "3";\n\nfunction double(value: number) {\n  return value * 2;\n}\n\nconsole.log(double(count));\n',
    };
    m.pushStackElement();
    m.pushEditOperations([], [{ range: m.getFullModelRange(), text: samples[language] }], () => null);
    m.pushStackElement();
    current.current?.focus();
  }
  const [mode, setMode] = useState('all');
  const [report, setReport] = useState<Report>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = results.current;
    if (report && box && box.getBoundingClientRect().top > window.innerHeight - 175) {
      box.scrollIntoView({ block: 'start' });
    }
  }, [report]);

  useEffect(() => {
    const m = current.current?.getModel();
    if (m) {
      editor.setModelLanguage(m, language);
      if (m.getValue() === '# Write your Python code here\n' && language !== 'python') m.setValue('');
    }
    setPanel('Results');
    setMode('all');
    setBugs([]);
    setReport(undefined);
    setMessage('');
  }, [language]);
  async function submit() {
    const model = current.current?.getModel();
    if (!model || !model.getValue().trim()) {
      setMessage('Enter source code first.');
      return;
    }
    const version = model.getVersionId();
    setReport(undefined);
    setPanel('Results');
    setBusy(true);
    setMessage('Analyzing…');
    try {
      const payload = {
        language,
        code: model.getValue(),
        analysis_types: mode === 'parse' || mode === 'all' ? undefined : [mode],
      };
      const endpoint = mode === 'parse' ? 'parse' : 'analyze';
      const { data } = await api.post<{ data: Report }>('/v1/' + endpoint, payload, {
        params: references(revision, payload.code),
        timeout: 40000,
      });
      if (!data.data?.structure) throw new Error();
      if (language === model.getLanguageId() && version === model.getVersionId()) {
        setReport(data.data);
        setMessage('');
      } else setMessage('Code changed. Run analysis again.');
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      setMessage(
        status === 413 || status === 422
          ? 'Check the input: maximum 32,000 characters and 64 KiB per request.'
          : 'Analysis unavailable. Check the API and retry.',
      );
    } finally {
      setBusy(false);
    }
  }

  function jump(line: number) {
    current.current?.setPosition({ lineNumber: line, column: 1 });
    current.current?.revealLineInCenter(line);
    current.current?.focus();
    current.current?.getDomNode()?.scrollIntoView({ block: 'nearest' });
  }

  const syntax = report?.structure.syntax_error;
  const metrics = report?.metrics;
  const incomplete =
    report && Object.values(report.statuses).some((s) => s === 'failed' || s === 'timeout');
  return (
    <>
      <section className="code-card" aria-label="Source editor">
        <div className="tab">
          <b>
            <FileCode2 />
            {language === 'python'
              ? filename
              : (
                  { java: 'Scratch.java', javascript: 'scratch.js', typescript: 'scratch.ts' } as Record<
                    string,
                    string
                  >
                )[language]}
          </b>
          <div className="actions">
            {!revision && (
              <button
                aria-label="Load example"
                title="Load example"
                className="quiet sample"
                onClick={sample}
                disabled={busy}
              >
                <CodeXml />
                Load example
              </button>
            )}
            <select
              aria-label="Analysis type"
              value={mode}
              disabled={busy}
              onChange={(event) => {
                setMode(event.target.value);
                setReport(undefined);
                setMessage('');
              }}
            >
              <option value="all">All checks</option>
              <option value="parse">Structure only</option>
              <option value="bugs">Code quality</option>
              <option value="complexity">Complexity</option>
              {language === 'python' && <option value="security">Security</option>}
            </select>
            <button className="primary" disabled={busy} onClick={submit}>
              {busy ? <LoaderCircle className="spin" /> : <Play fill="currentColor" />}
              {busy ? 'Analyzing…' : 'Analyze'}
            </button>
          </div>
        </div>
        <Editor
          current={current}
          onEdit={() => {
            setReport(undefined);
            setMessage('');
          }}
        />
      </section>
      <div className="tools" ref={results}>
        <nav className="panel-nav" aria-label="Analysis panels">
          {panels.map((p, i) => {
            const Icon = [ScanSearch, Sparkles, WandSparkles][i];
            return (
              <button key={p} aria-pressed={p === panel} onClick={() => setPanel(p)}>
                <Icon />
                {p}
                {i === 0 && report && <span className="badge">{report.findings.length}</span>}
              </button>
            );
          })}
        </nav>
        <div hidden={panel !== 'Results'}>
          <div aria-live="polite" className="feedback">
            {message}
          </div>
          {!report && !message && (
            <div className="empty-report">
              <ScanSearch />
              <div>
                <strong>Ready to analyze</strong>
                <p>Paste code or load an example, then select Analyze to see findings here.</p>
              </div>
            </div>
          )}
          {report && (
            <section className="report analysis" aria-label="Analysis report">
              <h2>
                {syntax
                  ? 'Invalid syntax'
                  : incomplete
                    ? 'Partial results · syntax parsed'
                    : 'Syntax parsed'}
              </h2>
              {syntax?.line && (
                <button onClick={() => jump(syntax.line!)}>
                  Syntax error · line {syntax.line}, column {syntax.column}
                </button>
              )}
              <div className="tool-badges">
                {Object.entries(report.statuses).map(([tool, state]) => (
                  <span key={tool} data-state={state}>
                    {tool} · {state}
                  </span>
                ))}
              </div>
              <details>
                <summary>Structure · {report.structure.nodes.length} entries</summary>
                {report.structure.nodes.map((node, index) => (
                  <button key={index} onClick={() => jump(node.line)}>
                    L{node.line} · depth {node.depth} · {node.kind} {node.method && 'method'} {node.name}{' '}
                    {node.names?.join(', ')}
                    {node.parameters && '(' + node.parameters.join(', ') + ')'}
                  </button>
                ))}
              </details>
              {report.language_metrics && (
                <p>
                  {Object.entries(report.language_metrics)
                    .map(([k, v]) => k + ': ' + v)
                    .join(' / ')}
                </p>
              )}
              {metrics && (
                <>
                  <h3>Complexity</h3>
                  <div className="metrics">
                    <div>
                      Cyclomatic complexity<strong>{metrics.cyclomatic_complexity}</strong>
                    </div>
                    <div>
                      Maintainability index<strong>{metrics.maintainability_index}</strong>
                    </div>
                    <div>
                      Lines of code<strong>{metrics.loc}</strong>
                    </div>
                  </div>
                  <p>
                    Source: {metrics.sloc} · Logical: {metrics.lloc} · Comments: {metrics.comments} ·
                    Blank: {metrics.blank}
                  </p>
                  {!!metrics.functions.length && (
                    <details>
                      <summary>Function metrics</summary>
                      {metrics.functions.map((fn) => (
                        <button key={fn.line} onClick={() => jump(fn.line)}>
                          L{fn.line} · {fn.name} · complexity {fn.complexity}
                        </button>
                      ))}
                    </details>
                  )}
                </>
              )}
              {Object.keys(report.statuses)
                .filter((t) => !['ast', 'radon', 'typescript'].includes(t))
                .map((tool) => {
                  if (report.statuses[tool] !== 'passed') return null;
                  const findings = report.findings.filter((f) => f.source === tool);
                  return (
                    <div key={tool}>
                      <h3>
                        {tool === 'bandit' ? 'Security' : 'Code quality'} · {tool}
                      </h3>
                      {!findings.length && <p>No findings reported by {tool}.</p>}
                      {findings.map((f) => (
                        <button className="finding" key={f.id} onClick={() => jump(f.start_line)}>
                          <span className="badge">L{f.start_line}</span>
                          <b>{f.rule_id}</b>
                          <span>{f.description === f.rule_id ? f.title : f.description}</span>
                          {f.severity && ' · Severity: ' + f.severity}
                          {f.confidence && ' · Confidence: ' + f.confidence}
                          {f.suggested_fix && ' · ' + f.suggested_fix}
                        </button>
                      ))}
                    </div>
                  );
                })}
              <p>Static evidence only. Code was not executed.</p>
            </section>
          )}
        </div>
        {assisted && (
          <div key={language}>
            <div hidden={panel !== 'AI assistance'}>
              <Intelligence current={current} jump={jump} onBugs={setBugs} />
            </div>
            <div hidden={panel !== 'Refactor'}>
              <Refactor current={current} bugs={bugs} findings={report?.findings ?? []} />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
