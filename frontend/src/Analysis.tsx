import { Refactor } from './Refactor';
import { Intelligence, type Bug } from './Intelligence';
import axios from 'axios';
import { useRef, useState } from 'react';
import type { editor } from 'monaco-editor/editor/editor.api.js';
import { Editor } from './Editor';

type NodeInfo = {
  kind: string; name?: string; names?: string[]; line: number; depth: number;
  method: boolean; parameters?: string[];
};
type Finding = {
  id: string; source: string; rule_id: string; description: string; start_line: number;
  severity?: string; confidence?: string; suggested_fix?: string;
};
type Report = {
  statuses: Record<string, string>;
  structure: { nodes: NodeInfo[]; syntax_error: { line?: number; column?: number } | null };
  findings: Finding[];
  metrics: null | {
    functions: { name: string; line: number; complexity: number }[];
    loc: number; sloc: number; lloc: number; blank: number; comments: number;
    cyclomatic_complexity: number; maintainability_index: number;
  };
};

export function Analysis() {
  const [bugs,setBugs]=useState<Bug[]>([]);
  const current = useRef<editor.IStandaloneCodeEditor | null>(null);
  const [mode, setMode] = useState('all');
  const [report, setReport] = useState<Report>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    const model = current.current?.getModel();
    if (!model || !model.getValue().trim()) {
      setMessage('Enter Python code first.');
      return;
    }
    const version = model.getVersionId();
    setReport(undefined);
    setBusy(true);
    setMessage('Analyzing Python…');
    try {
      const payload = { language: 'python', code: model.getValue(),
        analysis_types: mode === 'parse' || mode === 'all' ? undefined : [mode] };
      const endpoint = mode === 'parse' ? 'parse' : 'analyze';
      const { data } = await axios.post<{data: Report}>('/api/v1/' + endpoint, payload, { timeout: 40000 });
      if (!data.data?.structure) throw new Error();
      if (version === model.getVersionId()) {
        setReport(data.data);
        setMessage('');
      } else setMessage('Code changed. Run analysis again.');
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      setMessage(status === 413 || status === 422 ? 'Check the input: maximum 32,000 characters and 64 KiB per request.' : 'Analysis unavailable. Check the API and retry.');
    } finally {
      setBusy(false);
    }
  }

  function jump(line: number) {
    current.current?.setPosition({ lineNumber: line, column: 1 });
    current.current?.revealLineInCenter(line);
    current.current?.focus();
  }

  const syntax = report?.structure.syntax_error;
  const metrics = report?.metrics;
  const incomplete = report && Object.values(report.statuses).some(s => s === 'failed' || s === 'timeout');
  return <>
    <section aria-label="Source editor">
      <div className="tab"><b>scratch.py</b><span>Python</span></div>
      <Editor current={current} onEdit={() => setReport(undefined)} />
    </section>
    <div className="actions">
      <select aria-label="Analysis type" value={mode} disabled={busy}
        onChange={event => { setMode(event.target.value); setReport(undefined); setMessage(''); }}>
        <option value="all">All checks</option><option value="parse">Structure only</option>
        <option value="bugs">Code quality</option><option value="complexity">Complexity</option>
        <option value="security">Security</option>
      </select>
      <button disabled={busy} onClick={submit}>Analyze Python</button>
    </div>
    <div aria-live="polite">{message}</div>
    {report && <section className="report analysis" aria-label="Analysis report">
      <h2>{syntax ? 'Invalid syntax' : incomplete ? 'Partial results · syntax parsed' : 'Syntax parsed'}</h2>
      {syntax?.line && <button onClick={() => jump(syntax.line!)}>Syntax error · line {syntax.line}, column {syntax.column}</button>}
      <p>{Object.entries(report.statuses).map(([tool, state]) => tool + ': ' + state).join(' · ')}</p>
      <details><summary>Structure · {report.structure.nodes.length} entries</summary>
        {report.structure.nodes.map((node, index) => <button key={index} onClick={() => jump(node.line)}>
          L{node.line} · depth {node.depth} · {node.kind} {node.method && 'method'} {node.name} {node.names?.join(', ')}
          {node.parameters && '(' + node.parameters.join(', ') + ')'}
        </button>)}
      </details>
      {metrics && <>
        <h3>Complexity</h3>
        <p>Cyclomatic complexity: {metrics.cyclomatic_complexity} · Maintainability index: {metrics.maintainability_index}</p>
        <p>Lines: {metrics.loc} · Source: {metrics.sloc} · Logical: {metrics.lloc} · Comments: {metrics.comments} · Blank: {metrics.blank}</p>
        {metrics.functions.map(fn => <button key={fn.line} onClick={() => jump(fn.line)}>L{fn.line} · {fn.name} · complexity {fn.complexity}</button>)}
      </>}
      {['ruff', 'bandit'].map(tool => {
        if (report.statuses[tool] !== 'passed') return null;
        const findings = report.findings.filter(f => f.source === tool);
        return <div key={tool}><h3>{tool === 'ruff' ? 'Code quality' : 'Security'} · {tool}</h3>
          {!findings.length && <p>No findings reported by {tool}.</p>}
          {findings.map(f => <button key={f.id} onClick={() => jump(f.start_line)}>
            L{f.start_line} · {f.rule_id} · {f.description}
            {f.severity && ' · Severity: ' + f.severity}{f.confidence && ' · Confidence: ' + f.confidence}
            {f.suggested_fix && ' · ' + f.suggested_fix}
          </button>)}</div>;
      })}
      <p>Static evidence only. Code was not executed.</p>
    </section>}
    <Intelligence current={current} jump={jump} onBugs={setBugs} />
    <Refactor current={current} bugs={bugs} findings={report?.findings??[]} />
  </>;
}


