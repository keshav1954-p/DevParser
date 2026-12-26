import { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { Auth } from './Auth';
import { RefreshCw } from 'lucide-react';
import type { User } from '@supabase/supabase-js';
import { checkHealth } from './health';
import './style.css';

const Dashboard = lazy(async () => ({ default: (await import('./Dashboard')).Dashboard }));

function Workspace({ user }: { user: User }) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Checking');
  const [report, setReport] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    checkHealth(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setStatus(result.status);
      if (attempt > 0) {
        setReport(
          'Check #' + attempt + ' at ' + new Date().toLocaleTimeString() + ' · ' + result.detail,
        );
      }
    });
    return () => controller.abort();
  }, [attempt]);

  return (
    <>
      <Suspense
        fallback={
          <main className="loading" role="status">
            Opening workspace…
          </main>
        }
      >
        <Dashboard user={user.id} email={user.email} />
      </Suspense>
      <div className="connection">
        <footer>
          <span role="status" className={status === 'Connected' ? 'connected' : ''}>
            API {status}
          </span>
          <button
            disabled={status === 'Checking'}
            onClick={() => {
              setStatus('Checking');
              setAttempt((n) => n + 1);
            }}
          >
            <RefreshCw />
            Check connection
          </button>
        </footer>
        {attempt > 0 && (
          <section aria-label="Connection report" aria-live="polite" className="report">
            <h2>Connection report</h2>
            <code>GET /api/v1/health</code>
            <p>{status === 'Checking' ? 'Checking connection…' : report}</p>
          </section>
        )}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <Auth>{(user) => <Workspace key={user.id} user={user} />}</Auth>,
);
