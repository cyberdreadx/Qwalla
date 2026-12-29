/**
 * Mods — curated, first-party dApp integrations that open full-screen inside
 * Qwalla with the native `window.rougechain` provider, instead of as a plain
 * browser tab. A mod is just a known origin we present as an app: same provider
 * bridge, same approval sheets, but native chrome and no address bar.
 *
 * The registry is FIRST-PARTY ONLY — there is no way for a user to add an
 * arbitrary mod URL. Every mod is a known, reviewed origin, which is the same
 * Guideline 4.7 posture as the bundled browser bookmarks. Each entry is run
 * through `isBundledBookmarkListed()`, so exchange origins (rougechain.io)
 * never surface as mods on iOS. See lib/compliance.ts.
 */
import { isBundledBookmarkListed } from '@/lib/compliance';

export interface Mod {
  /**
   * Stable id — the route param (`/mod/<id>`) and the persistence key. Never
   * reuse or renumber an id; disabling a mod is done by dropping it from the
   * enabled list, not by changing its id.
   */
  id: string;
  name: string;
  /** Load target. Must be https. */
  url: string;
  /** Ionicon name, used when there is no bundled logo. */
  icon: string;
  /** Short tagline for the manager list. */
  tagline: string;
  /** Bundled logo image (wins over the Ionicon). */
  logo?: number;
  /** Accent used to tint the mod's header. Defaults to the app accent. */
  tint?: string;
}

const ALL_MODS: Mod[] = [
  {
    id: 'rougee',
    name: 'RouGee',
    url: 'https://rougee.app',
    icon: 'people',
    logo: require('@/assets/images/rougee.png'),
    tagline: 'Social feed & posting on RougeChain',
    tint: '#1FE0C5',
  },
  {
    id: 'music',
    name: 'RouGee Music',
    url: 'https://music.rougee.app',
    icon: 'musical-notes',
    logo: require('@/assets/images/rougee-music.png'),
    tagline: 'Stream and support artists',
    tint: '#6C5CE7',
  },
  {
    id: 'antireddit',
    name: 'antiReddit',
    url: 'https://antireddit.com',
    icon: 'chatbubbles',
    logo: require('@/assets/images/antireddit.png'),
    tagline: 'Communities & discussion',
    tint: '#FF6B6B',
  },
];

/**
 * The mods that ship in THIS build. Exchange origins are filtered out on iOS by
 * the compliance gate, exactly like the browser's bundled bookmark index.
 */
export const AVAILABLE_MODS: Mod[] = ALL_MODS.filter((m) => isBundledBookmarkListed(m.url));

export function getMod(id: string | null | undefined): Mod | undefined {
  if (!id) return undefined;
  return AVAILABLE_MODS.find((m) => m.id === id);
}
