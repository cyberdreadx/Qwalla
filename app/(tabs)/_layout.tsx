import { Ionicons } from '@expo/vector-icons';
import { router, Tabs } from 'expo-router';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DesktopShell } from '@/components/DesktopShell';
import { ModsSidebar } from '@/components/ModsSidebar';
import { OnboardingTour } from '@/components/OnboardingTour';
import { colors } from '@/constants/theme';
import { IS_BROWSER_APP } from '@/lib/app-mode';
import { AVAILABLE_MODS } from '@/lib/mods';
import { useNotificationStore } from '@/stores/notifications';
import { useSettingsStore } from '@/stores/settings';
import { useWalletStore } from '@/stores/wallet';

function isStandalonePWA() {
  if (Platform.OS !== 'web') return false;
  if (typeof window === 'undefined') return false;
  return (
    (window.matchMedia?.('(display-mode: standalone)')?.matches) ||
    (window.navigator as any)?.standalone === true
  );
}

export default function TabLayout() {
  const insets = useSafeAreaInsets();
  const pwa = Platform.OS === 'web' && isStandalonePWA();
  const bottomPad = pwa ? 24 : Math.max(insets.bottom, Platform.OS === 'web' ? 10 : 6);
  const unreadChats = useNotificationStore((s) => s.unreadChats);
  const unreadMail = useNotificationStore((s) => s.unreadMail);
  const { width } = useWindowDimensions();
  // On wide web the DesktopShell shows a left rail instead, so hide the bottom bar.
  const desktop = Platform.OS === 'web' && width >= 760;

  // First-run tour: once the wallet exists and settings have hydrated, show it
  // until dismissed. Skipped in the standalone browser app (no chats/mail/wallet).
  const seenTutorial = useSettingsStore((s) => s.seenTutorial);
  const settingsHydrated = useSettingsStore((s) => s.hydrated);
  const setSeenTutorial = useSettingsStore((s) => s.setSeenTutorial);
  const hasWallet = useWalletStore((s) => !!s.wallet);
  const showTour = settingsHydrated && !seenTutorial && hasWallet && !IS_BROWSER_APP;

  // Mods sidebar: a right-edge pull tab opens a slide-in drawer of pinned mods.
  // App-wide on mobile (the desktop build has the browser's web panels instead),
  // gated to a real wallet and to builds that actually ship at least one mod.
  const [modsOpen, setModsOpen] = useState(false);
  // Native only for v1: the full-screen mod host uses react-native-webview, which
  // on web falls back to the Electron shim (desktop) — plain mobile web has no
  // equivalent, so the drawer stays off there. Desktop uses the browser panels.
  const showMods = Platform.OS !== 'web' && !IS_BROWSER_APP && hasWallet && AVAILABLE_MODS.length > 0;

  return (
    <DesktopShell>
    <Tabs
      initialRouteName={IS_BROWSER_APP ? 'browser' : 'messenger'}
      screenOptions={{
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '600' },
        tabBarStyle: desktop
          ? { display: 'none' }
          : {
          backgroundColor: colors.chrome,
          borderTopColor: colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          paddingTop: pwa ? 10 : 6,
          paddingBottom: bottomPad,
          minHeight: pwa ? 70 : undefined,
        },
        tabBarLabelStyle: {
          fontSize: pwa ? 11 : 10,
          fontWeight: '600',
          marginTop: 1,
        },
        tabBarIconStyle: pwa ? { marginTop: 2 } : undefined,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textTertiary,
      }}>
      <Tabs.Screen
        name="messenger"
        options={{
          title: 'Chats',
          headerShown: false,
          // Hidden in the standalone browser app (browser + wallet only).
          href: IS_BROWSER_APP ? null : undefined,
          tabBarBadge: unreadChats > 0 ? unreadChats : undefined,
          tabBarBadgeStyle: unreadChats > 0 ? styles.badge : undefined,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="chatbubble" size={size ?? 22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="mail"
        options={{
          title: 'Mail',
          headerShown: false,
          href: IS_BROWSER_APP ? null : undefined,
          tabBarBadge: unreadMail > 0 ? unreadMail : undefined,
          tabBarBadgeStyle: unreadMail > 0 ? styles.badge : undefined,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="mail" size={size ?? 22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          title: 'Wallet',
          headerShown: false,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="wallet" size={size ?? 22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="browser"
        options={{
          title: 'Browser',
          headerShown: false,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="compass" size={size ?? 22} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          headerShown: false,
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="settings-sharp" size={size ?? 22} color={color} />
          ),
        }}
      />
    </Tabs>
    {showMods && (
      <Pressable
        onPress={() => setModsOpen(true)}
        accessibilityLabel="Open mods"
        style={[styles.modsTab, { bottom: bottomPad + 72 }]}
      >
        <Ionicons name="apps" size={20} color={colors.accent} />
      </Pressable>
    )}
    <ModsSidebar
      visible={modsOpen}
      onClose={() => setModsOpen(false)}
      onOpenMod={(mod) => {
        setModsOpen(false);
        router.push({ pathname: '/mod/[id]', params: { id: mod.id } });
      }}
      onManage={() => {
        setModsOpen(false);
        router.push('/mods');
      }}
    />
    <OnboardingTour visible={showTour} onClose={() => void setSeenTutorial(true)} />
    </DesktopShell>
  );
}

const styles = StyleSheet.create({
  modsTab: {
    position: 'absolute',
    right: 0,
    width: 34,
    height: 52,
    borderTopLeftRadius: 16,
    borderBottomLeftRadius: 16,
    backgroundColor: colors.chrome,
    borderWidth: StyleSheet.hairlineWidth,
    borderRightWidth: 0,
    borderColor: colors.borderLight,
    alignItems: 'center',
    justifyContent: 'center',
    // Sit above the bottom tab bar, flush to the right edge like a drawer handle.
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 6, shadowOffset: { width: -2, height: 0 } },
      android: { elevation: 6 },
      default: {},
    }),
  },
  badge: {
    backgroundColor: colors.accent,
    color: colors.bg,
    fontSize: 10,
    fontWeight: '700',
    minWidth: 18,
    height: 18,
    borderRadius: 9,
  },
});
