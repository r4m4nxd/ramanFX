import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Journal } from './merge';

// Same project and table as the classic app, so both read and write the same journal.
// The anon key is public by design; row-level security on rfx_journal scopes rows to the user.
const SUPA_URL = 'https://dqjzufofmblerslcynzr.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRxanp1Zm9mbWJsZXJzbGN5bnpyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA1MTc0ODksImV4cCI6MjA5NjA5MzQ4OX0.87JYtH1p04bZgYqGtkCuxU-E_EuH4r3AlCogFEu53Hc';

let client: SupabaseClient | null = null;
export const supa = () => (client ??= createClient(SUPA_URL, SUPA_KEY));

const SESSION_KEY = 'sb-dqjzufofmblerslcynzr-auth-token';
/** The signed-in user. Offline (token refresh can't reach the server) a stored session still counts: the data is on this device. */
export async function currentUser(): Promise<User | null> {
  const stored = (): User | null => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null')?.user ?? null; } catch { return null; } };
  // An expired token makes getSession wait on a refresh that, offline, keeps retrying — don't hold the app on it.
  const timeout = new Promise<'timeout'>(res => setTimeout(() => res('timeout'), 3500));
  try {
    const r = await Promise.race([supa().auth.getSession(), timeout]);
    if (r !== 'timeout') { if (r.data.session?.user) return r.data.session.user; if (navigator.onLine) return null; }
  } catch { /* fall through */ }
  // Offline or unreachable: a stored session still counts — the journal is on this device. A revoked one signs out once online.
  return stored();
}
export const signIn = (email: string, password: string) => supa().auth.signInWithPassword({ email, password });
export const signOut = () => supa().auth.signOut();
/** Is this account a RamanFX member (table rfx_members: the project also holds another app's accounts)? true / false,
 *  or null when it could not be checked (offline, timeout): never lock a member out for that; the journal tables
 *  refuse non-members on the server either way. */
export async function isMember(userId: string): Promise<boolean | null> {
  try {
    const q = supa().from('rfx_members').select('user_id').eq('user_id', userId).limit(1);
    const r = await Promise.race([q, new Promise<null>(res => setTimeout(() => res(null), 6000))]);
    if (!r || r.error) return null;
    return (r.data?.length ?? 0) > 0;
  } catch { return null; }
}
export const NO_ACCESS = 'This account has no access to RamanFX.';

const COLS: [keyof Journal, string][] = [
  ['trades', 'trades'], ['accounts', 'accounts'], ['exitData', 'exit_data'], ['openPositions', 'open_positions'], ['workingOrders', 'working_orders'],
  ['deposits', 'deposits'], ['notes', 'notes'], ['dayNotes', 'day_notes'], ['strategies', 'strategies'], ['notebook', 'notebook'],
  ['notebookFolders', 'notebook_folders'], ['checklist', 'checklist'], ['checklistDays', 'checklist_days'], ['riskRules', 'risk_rules'],
  ['tagCategories', 'tag_categories'], ['tagCategoryMap', 'tag_category_map'], ['attachments', 'attachments'], ['plans', 'plans'], ['zones', 'zones'],
];

export async function pull(userId: string): Promise<Partial<Journal> | null> {
  const { data, error } = await supa().from('rfx_journal').select('*').eq('user_id', userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const out: Partial<Journal> = {};
  for (const [k, col] of COLS) if (data[col] != null) (out as Record<string, unknown>)[k] = data[col];
  return out;
}

export async function push(userId: string, j: Journal): Promise<void> {
  const row: Record<string, unknown> = { user_id: userId, updated_at: new Date().toISOString() };
  for (const [k, col] of COLS) row[col] = j[k];
  const { error } = await supa().from('rfx_journal').upsert(row, { onConflict: 'user_id' });
  if (error) throw new Error(error.message);
}

export async function uploadImage(userId: string, tradeKey: string, attId: string, blob: Blob): Promise<string | null> {
  const path = `${userId}/${tradeKey}/${attId}.jpg`;
  const { error } = await supa().storage.from('attachments').upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
  if (error) return null;
  return supa().storage.from('attachments').getPublicUrl(path).data.publicUrl ?? null;
}

/** Downscale to 1920px and re-encode as JPEG 85% before upload. */
export function compressImage(file: File): Promise<Blob> {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const k = Math.min(1, 1920 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => resolve(b ?? file), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}
