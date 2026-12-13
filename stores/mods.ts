import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { AVAILABLE_MODS, getMod, type Mod } from '@/lib/mods';

const STORAGE_KEY = 'qwalla_mods_v1';

/** First run: every mod that ships in this build is pinned, in registry order. */
const DEFAULT_ENABLED = AVAILABLE_MODS.map((m) => m.id);

/** Keep only ids that exist in this build, drop dupes, preserve the given order. */
function sanitize(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [...DEFAULT_ENABLED];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    if (seen.has(raw)) continue;
    if (!getMod(raw)) continue; // unknown or compliance-filtered on this platform
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

type ModsState = {
  /** True once the persisted pins have loaded. */
  hydrated: boolean;
  /** Ordered list of pinned mod ids — the order they appear in the sidebar. */
  enabledIds: string[];
  hydrate: () => Promise<void>;
  isEnabled: (id: string) => boolean;
  /** The pinned mods resolved to Mod objects, in sidebar order. */
  enabledMods: () => Mod[];
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** Move a pinned mod up (-1) or down (+1) in the sidebar order. */
  move: (id: string, dir: -1 | 1) => Promise<void>;
};

async function persist(ids: string[]) {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ enabledIds: ids }));
  } catch {
    /* non-fatal — the pins just won't persist */
  }
}

export const useModsStore = create<ModsState>((set, get) => ({
  hydrated: false,
  enabledIds: DEFAULT_ENABLED,

  hydrate: async () => {
    let enabledIds = [...DEFAULT_ENABLED];
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw != null) {
        const parsed = JSON.parse(raw) as { enabledIds?: unknown };
        // A stored record (even an empty list) is the user's explicit choice, so
        // honour it; only fall back to the default when nothing was ever saved.
        enabledIds = sanitize(parsed?.enabledIds ?? []);
      }
    } catch {
      /* fall back to defaults */
    }
    set({ hydrated: true, enabledIds });
  },

  isEnabled: (id: string) => get().enabledIds.includes(id),

  enabledMods: () =>
    get()
      .enabledIds.map((id) => getMod(id))
      .filter((m): m is Mod => !!m),

  setEnabled: async (id: string, enabled: boolean) => {
    if (!getMod(id)) return;
    const current = get().enabledIds;
    let next: string[];
    if (enabled) {
      if (current.includes(id)) return;
      next = [...current, id];
    } else {
      if (!current.includes(id)) return;
      next = current.filter((x) => x !== id);
    }
    set({ enabledIds: next });
    await persist(next);
  },

  move: async (id: string, dir: -1 | 1) => {
    const current = get().enabledIds;
    const i = current.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= current.length) return;
    const next = [...current];
    [next[i], next[j]] = [next[j], next[i]];
    set({ enabledIds: next });
    await persist(next);
  },
}));
