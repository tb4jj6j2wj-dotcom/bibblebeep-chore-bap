// ─────────────────────────────────────────────
// Storage layer for Bibble Board
//
// Two modes, auto-detected:
//   ☁️  CLOUD — if VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY are set,
//       state lives in Supabase and syncs across devices in real time.
//   📱 LOCAL — otherwise falls back to localStorage (this device only).
//
// localStorage is always written as a cache either way, so the app
// still opens instantly and works offline; cloud writes catch up.
// ─────────────────────────────────────────────
import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const CLOUD = Boolean(url && anon);

// Random per-session id so we can ignore our own realtime echoes
const CLIENT_ID = crypto.randomUUID();

const supabase = CLOUD ? createClient(url, anon) : null;

export const storage = {
  async get(key) {
    const local = localStorage.getItem(key);
    if (!CLOUD) {
      return local == null ? null : { key, value: local };
    }
    try {
      const { data, error } = await supabase
        .from("board_state")
        .select("value")
        .eq("key", key)
        .maybeSingle();
      if (error) throw error;
      if (data?.value != null) {
        localStorage.setItem(key, data.value); // refresh cache
        return { key, value: data.value };
      }
      // Nothing in the cloud yet — seed it from local cache if we have one
      if (local != null) {
        await this.set(key, local);
        return { key, value: local };
      }
      return null;
    } catch (e) {
      console.error("cloud read failed, using local cache", e);
      return local == null ? null : { key, value: local };
    }
  },

  async set(key, value) {
    localStorage.setItem(key, value); // cache first — app never blocks on network
    if (!CLOUD) return { key, value };
    try {
      const { error } = await supabase.from("board_state").upsert({
        key,
        value,
        client_id: CLIENT_ID,
        updated_at: new Date().toISOString(),
      });
      if (error) throw error;
    } catch (e) {
      console.error("cloud save failed (local cache is intact)", e);
    }
    return { key, value };
  },

  // Live sync: fires callback when ANOTHER device writes this key.
  // Returns an unsubscribe function.
  subscribe(key, onRemoteChange) {
    if (!CLOUD) return () => {};
    const channel = supabase
      .channel(`board_state:${key}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "board_state", filter: `key=eq.${key}` },
        (payload) => {
          const row = payload.new;
          if (!row?.value || row.client_id === CLIENT_ID) return; // ignore our own writes
          localStorage.setItem(key, row.value);
          onRemoteChange(row.value);
        }
      )
      .subscribe();
    return () => supabase.removeChannel(channel);
  },
};
