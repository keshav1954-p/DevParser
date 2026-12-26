import axios from 'axios';
import { createClient } from '@supabase/supabase-js';
import { createContext, useContext } from 'react';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const base = import.meta.env.VITE_API_URL || '/api';
export const auth =
  url &&
  key?.startsWith('sb_publishable_') &&
  /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(url) &&
  /^\/[\w/-]+$/.test(base) &&
  !base.startsWith('//')
    ? createClient(url, key).auth
    : null;

export function clientFor(user: string) {
  const api = axios.create({ baseURL: base, timeout: 15000 });
  api.interceptors.request.use(async (config) => {
    const session = (await auth?.getSession())?.data.session;
    if (!session || session.user.id !== user) throw new Error('Sign in again.');
    config.headers.Authorization = 'Bearer ' + session.access_token;
    return config;
  });
  return api;
}

export type Prefs = {
  theme: string;
  explanation_level: string;
  preferred_provider: string;
  refactoring_mode: string;
  save_history: boolean;
  cloud_processing_consent: boolean;
};
export type Revision = {
  id: string;
  workspace_id: string;
  source_code: string;
  filename: string;
  revision_number: number;
  change_summary: string;
};
export type Account = {
  language:string;
  api: ReturnType<typeof clientFor>;
  prefs: Prefs;
  revision?: Revision;
  saved: (revision: Revision) => void;
  filename: string;
  select: (revisionId: string) => void;
};
export const Context = createContext<Account | null>(null);
export function useAccount() {
  const account = useContext(Context);
  if (!account) throw new Error('Sign in required');
  return account;
}
export function references(revision: Revision | undefined, code: string) {
  return revision?.source_code === code
    ? { revision_id: revision.id, workspace_id: revision.workspace_id }
    : {};
}
