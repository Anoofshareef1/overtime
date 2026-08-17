import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL ?? "";
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? "";

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

export type AuthUser = {
  id: string;
  email?: string | null;
};

export async function signUpWithEmail(email: string, password: string) {
  if (!supabase) {
    return { error: new Error("Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.") };
  }

  return supabase.auth.signUp({ email, password });
}

export async function signInWithEmail(email: string, password: string) {
  if (!supabase) {
    return { error: new Error("Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.") };
  }

  return supabase.auth.signInWithPassword({ email, password });
}

export async function signOutUser() {
  if (!supabase) return { error: null };
  return supabase.auth.signOut();
}

export async function getSupabaseSession() {
  if (!supabase) return { data: { session: null }, error: null };
  return supabase.auth.getSession();
}

export function subscribeToAuthChanges(callback: (user: AuthUser | null) => void) {
  if (!supabase) {
    callback(null);
    return { unsubscribe: () => undefined };
  }

  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    callback(session?.user ?? null);
  });

  return data.subscription;
}

export async function saveUserState(userId: string, payload: Record<string, unknown>) {
  if (!supabase || !userId) return { error: null };

  const { error } = await supabase
    .from("overtime_state")
    .upsert({ user_id: userId, data: payload }, { onConflict: "user_id" });

  return { error };
}

export async function loadUserState(userId: string) {
  if (!supabase || !userId) return { data: null, error: null };

  const { data, error } = await supabase
    .from("overtime_state")
    .select("data")
    .eq("user_id", userId)
    .maybeSingle();

  return { data: data?.data ?? null, error };
}
