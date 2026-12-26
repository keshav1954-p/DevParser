import { useRef, type ReactNode } from 'react';
import {
  BookOpen,
  ChevronDown,
  CodeXml,
  GitFork,
  LogOut,
  Moon,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { auth } from './account';

type Props = {
  children?: ReactNode;
  email?: string;
  theme?: string;
  toggle?: () => void;
  signedIn?: boolean;
};
export function Topbar({ children, email, theme, toggle, signedIn }: Props) {
  const guide = useRef<HTMLDialogElement>(null);
  return (
    <header className="topbar">
      <div className="bar-inner">
        <div className="brand">
          <img src="/mark.svg" alt="" width="35" height="35" />
          DevParser
        </div>
        {children}
        <div className="utilities">
          <button className="quiet" onClick={() => guide.current?.showModal()} aria-label="Quick guide">
            <BookOpen />
            <span>Quick guide</span>
          </button>
          {toggle && (
            <button
              className="theme"
              onClick={toggle}
              aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
            >
              {theme === 'dark' ? <Moon /> : <Sun />}
              <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
            </button>
          )}
          {signedIn && (
            <details className="account">
              <summary aria-label="Account">
                <b>{email?.[0].toUpperCase() || 'U'}</b>
                <ChevronDown size={14} />
              </summary>
              <div>
                <small>{email}</small>
                <button onClick={() => auth?.signOut({ scope: 'local' })}>
                  <LogOut />
                  Sign out
                </button>
              </div>
            </details>
          )}
        </div>
        <dialog ref={guide} aria-labelledby="guide-title">
          <div className="row">
            <h2 id="guide-title">Quick guide</h2>
            <button onClick={() => guide.current?.close()} aria-label="Close guide">
              <X />
            </button>
          </div>
          <h3>
            <CodeXml />
            Analyze a file
          </h3>
          <p>
            Sign in, select your language and paste code into the editor. Choose a check, then select
            Analyze. Click a finding to jump to its line.
          </p>
          <h3>
            <GitFork />
            Explore a repository
          </h3>
          <p>
            Preview a ZIP, source files, or a GitHub branch in Repositories. Save a snapshot to analyze
            dependencies or review edits across files.
          </p>
          <h3>
            <ShieldCheck />
            Control what you share
          </h3>
          <p>
            Scratch analysis does not save your code. Saved workspaces and snapshots use Supabase. Gemini
            sends masked content to Google when you opt in. Remove secrets first.
          </p>
        </dialog>
      </div>
    </header>
  );
}
