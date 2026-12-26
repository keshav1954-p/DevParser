import { useState, useEffect, type ReactNode } from 'react';
import type { User } from '@supabase/supabase-js';
import { Topbar } from './Topbar';
import { ArrowRight, Eye, EyeOff, Mail, LockKeyhole, ShieldCheck } from 'lucide-react';
import { auth } from './account';

export function Auth({ children }: { children: (user: User) => ReactNode }) {
  const [user, setUser] = useState<User | null>();
  const [mode, setMode] = useState('Sign in');
  const [theme, setTheme] = useState('light');
  const [visible, setVisible] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const listener = auth?.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') setMode('New password');
      if (event === 'SIGNED_OUT') {
        setMode('Sign in');
        setNotice('');
      }
      if (event === 'SIGNED_OUT' || event === 'PASSWORD_RECOVERY') setVisible(false);
      setUser(session?.user ?? null);
    });
    return () => listener?.data.subscription.unsubscribe();
  }, []);
  if (!auth)
    return (
      <main>
        <h1>DevParser</h1>Configure the Supabase URL and publishable key in the frontend environment,
        then restart Vite.
      </main>
    );
  if (user === undefined) return <main>Restoring session…</main>;
  if (user && mode !== 'New password') return children(user);
  async function submit(form: HTMLFormElement) {
    if (!auth) return;
    setSent(false);
    setNotice('');
    setBusy(true);
    const fields = new FormData(form);
    const email = String(fields.get('email')).trim();
    const password = String(fields.get('password'));
    try {
      const result =
        mode === 'Register'
          ? await auth.signUp({ email, password, options: { emailRedirectTo: location.origin } })
          : mode === 'Reset password'
            ? await auth.resetPasswordForEmail(email, { redirectTo: location.origin })
            : mode === 'New password'
              ? await auth.updateUser({ password })
              : await auth.signInWithPassword({ email, password });
      if (result.error) {
        setNotice(result.error.message);
        return;
      }
      form.reset();
      setVisible(false);
      setSent(true);
      setNotice(
        mode === 'Register'
          ? 'Check your inbox to verify your email.'
          : mode === 'Reset password'
            ? 'Check your email for a reset link.'
            : '',
      );
      setMode('Sign in');
    } catch {
      setNotice('Authentication unavailable. Try again.');
    } finally {
      setBusy(false);
    }
  }
  function change(next: string) {
    setMode(next);
    setNotice('');
    setVisible(false);
    setSent(false);
  }
  const login = mode === 'Sign in';
  const register = mode === 'Register';
  const recovery = mode === 'Reset password';
  const localInbox =
    import.meta.env.DEV && import.meta.env.VITE_SUPABASE_URL === 'http://127.0.0.1:54321';
  return (
    <div className="auth-page" data-theme={theme}>
      <Topbar theme={theme} toggle={() => setTheme(theme === 'light' ? 'dark' : 'light')} />
      <main className="auth-main">
        <div className="auth-card">
          <div className="showcase">
            <img src="/stack.svg" alt="" className="stack" />
            <h2>Code clarity, built in.</h2>
            <p>Find issues, understand dependencies, and review changes in one workspace.</p>
            <div className="languages">
              {['Python', 'Java', 'JavaScript', 'TypeScript'].map((name) => (
                <span key={name}>{name}</span>
              ))}
            </div>
          </div>
          <div className="auth-body">
            <div className="auth-form">
              <h1>
                {login
                  ? 'Welcome back'
                  : register
                    ? 'Create an account'
                    : recovery
                      ? 'Reset password'
                      : 'Choose a new password'}
              </h1>
              <p>
                {login
                  ? 'Sign in to your DevParser workspace.'
                  : register
                    ? 'Create your private DevParser workspace.'
                    : recovery
                      ? 'Enter your email to receive a reset link.'
                      : 'Enter a new password for your account.'}
              </p>
              <form
                key={mode}
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit(event.currentTarget);
                }}
              >
                {mode !== 'New password' && (
                  <label>
                    Email address
                    <span className="field">
                      <Mail />
                      <input
                        type="email"
                        required
                        name="email"
                        autoComplete="email"
                        placeholder="you@example.com"
                      />
                    </span>
                  </label>
                )}
                {!recovery && (
                  <div>
                    <div className="row">
                      <label htmlFor="password">Password</label>
                      {login && (
                        <button
                          type="button"
                          className="link"
                          disabled={busy}
                          onClick={() => change('Reset password')}
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <span className="field">
                      <LockKeyhole />
                      <input
                        id="password"
                        name="password"
                        type={visible ? 'text' : 'password'}
                        placeholder={login ? 'Enter your password' : 'Create a password'}
                        required
                        autoComplete={login ? 'current-password' : 'new-password'}
                      />
                      <button
                        type="button"
                        className="quiet"
                        onClick={() => setVisible(!visible)}
                        aria-label={visible ? 'Hide password' : 'Show password'}
                      >
                        {visible ? <EyeOff /> : <Eye />}
                      </button>
                    </span>
                  </div>
                )}
                <button className="primary submit" disabled={busy}>
                  {busy
                    ? 'Please wait…'
                    : login
                      ? 'Sign in'
                      : register
                        ? 'Create account'
                        : recovery
                          ? 'Send reset link'
                          : 'Update password'}
                  {!busy && <ArrowRight />}
                </button>
              </form>
              {notice && (
                <div className={sent ? 'notice' : 'notice error'} role="status">
                  {notice}{' '}
                  {sent && localInbox && (
                    <a href="http://127.0.0.1:54324/" target="_blank" rel="noreferrer">
                      Open local inbox
                    </a>
                  )}
                </div>
              )}
              {mode !== 'New password' && (
                <p className="auth-switch">
                  {login ? "Don't have an account? " : register ? 'Already have an account? ' : ''}
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() => change(login ? 'Register' : 'Sign in')}
                  >
                    {login ? 'Create account' : register ? 'Sign in' : 'Back to sign in'}
                  </button>
                </p>
              )}
            </div>
          </div>
        </div>
        <div className="privacy">
          <ShieldCheck /> Your code is analyzed, never executed.
        </div>
      </main>
    </div>
  );
}
