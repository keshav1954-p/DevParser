import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Analysis } from './Analysis';
import { checkHealth } from './health';
import './style.css';

function Workspace() {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Checking');
  const [report, setReport] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    checkHealth(controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setStatus(result.status);
      if (attempt > 0) {
        setReport('Check #' + attempt + ' at ' + new Date().toLocaleTimeString() + ' · ' + result.detail);
      }
    });
    return () => controller.abort();
  }, [attempt]);

  return <>
    <header><strong>DevParser</strong><span>Understand. Debug. Simplify.</span></header>
    <main><h1>Code workspace</h1><Analysis /><footer><span role="status">API · {status}</span>
      <button disabled={status === 'Checking'} onClick={() => { setStatus('Checking'); setAttempt(n => n + 1); }}>Check connection</button>
    </footer>
    {attempt > 0 && <section aria-label="Connection report" aria-live="polite" className="report">
      <h2>Connection report</h2>
      <code>GET /api/v1/health</code>
      <p>{status === 'Checking' ? 'Checking connection…' : report}</p>
    </section>}</main>
  </>;
}
createRoot(document.getElementById('root')!).render(<Workspace />);


