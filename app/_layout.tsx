import 'react-native-get-random-values';
// Register this app's platform adapters with @qwalla/core before any core
// storage/wallet code runs.
import '@/lib/host-adapters';

import { DarkTheme, ThemeProvider } from '@react-navigation/native';
import { useFonts } from 'expo-font';
import * as Linking from 'expo-linking';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import * as Updates from 'expo-updates';
import { useEffect, useState, useCallback, useRef } from 'react';
import { StatusBar, Alert, Platform, AppState, View, StyleSheet, type AppStateStatus } from 'react-native';
import 'react-native-reanimated';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import ApprovalModal from '@/components/dapp/ApprovalModal';
import { DesktopFrame } from '@/components/DesktopFrame';
import LockScreen from '@/components/LockScreen';
import SetPasswordGate from '@/components/SetPasswordGate';
import { ToastHost } from '@/components/ui/Toast';
import { colors } from '@/constants/theme';
import { useInitialUnreadCounts } from '@/hooks/useInitialUnreadCounts';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import { useRealtimeNotifications } from '@/hooks/useRealtimeNotifications';
import type { ApprovalRequest } from '@/lib/dapp-provider';
import { parsePairingUri, startPairingSession } from '@/lib/dapp-session';
import { useLangStore } from '@/lib/i18n';
import { useNetworkStore } from '@/stores/network';
import { loadTokenDecimals } from '@/lib/token-decimals';
import { useSettingsStore } from '@/stores/settings';
import { useModsStore } from '@/stores/mods';
import { useMutedConversations } from '@/stores/muted-conversations';
import { useTrashedConversations } from '@/stores/trashed-conversations';
import { useWalletStore } from '@/stores/wallet';

export { ErrorBoundary } from 'expo-router';

export const unstable_settings = {
  initialRouteName: 'index',
};

SplashScreen.preventAutoHideAsync();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bg,
    card: colors.chrome,
    text: colors.text,
    border: colors.border,
    primary: colors.accent,
  },
};

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });
  const hydrate = useWalletStore((s) => s.hydrate);
  const hydrated = useWalletStore((s) => s.hydrated);
  const hydrateNetwork = useNetworkStore((s) => s.hydrate);
  const hydrateSettings = useSettingsStore((s) => s.hydrate);
  const isLocked = useWalletStore((s) => s.isLocked);
  const hasPassword = useWalletStore((s) => s.hasPassword);
  const needsPasswordSetup = useWalletStore((s) => s.needsPasswordSetup);
  const lock = useWalletStore((s) => s.lock);
  const [pairingApproval, setPairingApproval] = useState<ApprovalRequest | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  // When the app last entered the background — drives the auto-lock grace period.
  const backgroundedAtRef = useRef<number | null>(null);

  const handleDeepLink = useCallback(
    (url: string) => {
      if (!url || Platform.OS === 'web') return;
      const params = parsePairingUri(url);
      if (!params) return;

      const wallet = useWalletStore.getState().wallet;
      if (!wallet) {
        Alert.alert('No Wallet', 'Create or import a wallet before pairing.');
        return;
      }

      Alert.alert(
        'Pair with dApp?',
        `Connect to relay ${params.relay.replace(/^wss?:\/\//, '')}?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Pair',
            onPress: async () => {
              const ok = await startPairingSession(params, (req) =>
                setPairingApproval(req),
              );
              if (!ok) {
                Alert.alert('Pairing Failed', 'Could not connect to the relay.');
              }
            },
          },
        ],
      );
    },
    [],
  );

  useEffect(() => {
    if (Platform.OS === 'web') return;
    Linking.getInitialURL().then((url) => {
      if (url) handleDeepLink(url);
    });
    const sub = Linking.addEventListener('url', (event) => handleDeepLink(event.url));
    return () => sub.remove();
  }, [handleDeepLink]);

  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    // Restore the persisted network first so the wallet re-registers,
    // fetches balances, and opens the WS against the right chain.
    void hydrateNetwork().then(() => hydrate());
  }, [hydrateNetwork, hydrate]);

  useEffect(() => {
    // Load the auto-lock preference (independent of wallet/network hydration).
    void hydrateSettings();
    // Load the per-conversation mute list so alerts are filtered from first event.
    void useMutedConversations.getState().hydrate();
    // Load the trashed-conversation list so soft-deleted chats stay hidden.
    void useTrashedConversations.getState().hydrate();
    // Load the saved language preference (overrides device-locale default).
    void useLangStore.getState().hydrate();
    // Load pinned mods so the mods sidebar is correct from first render.
    void useModsStore.getState().hydrate();
  }, [hydrateSettings]);

  // Load the token decimals map (/api/tokens) once, and refresh it on network
  // switch, so amounts everywhere use each token's real decimals.
  const networkId = useNetworkStore((s) => s.networkId);
  useEffect(() => {
    void loadTokenDecimals();
  }, [networkId]);

  useEffect(() => {
    if (loaded && hydrated) {
      SplashScreen.hideAsync();
    }
  }, [loaded, hydrated]);

  // Collapse the usual two-launch OTA lag into one. At cold start — right after
  // hydration but before the user has unlocked/interacted — check for a pending
  // update, download it, and reload straight into it. This is the SAFE window
  // for reloadAsync(): a cold start already (re-)locks encrypted wallets, and we
  // additionally bail if an unlocked wallet session is somehow already in use,
  // which is the mid-session re-lock/read race the old "Update now" banner hit.
  const updateCheckedRef = useRef(false);
  useEffect(() => {
    if (!hydrated || updateCheckedRef.current) return;
    updateCheckedRef.current = true;
    if (Platform.OS === 'web' || __DEV__) return;
    void (async () => {
      try {
        const { isAvailable } = await Updates.checkForUpdateAsync();
        if (!isAvailable) return;
        await Updates.fetchUpdateAsync();
        // Don't hot-swap out from under an active, unlocked session.
        const { wallet: w, isLocked: locked, hasPassword: hasPw } = useWalletStore.getState();
        const unlockedInUse = !!w && hasPw && !locked;
        if (!unlockedInUse) await Updates.reloadAsync();
        // Otherwise the fetched update simply applies on the next cold start,
        // exactly as before — no regression, just faster when it's safe.
      } catch {
        /* offline, or updates disabled (dev/simulator) — ignore */
      }
    })();
  }, [hydrated]);

  // Auto-lock based on the user's configured grace period (Settings → Wallet
  // lock), instead of on every background event. With a grace period, quick trips
  // out of the app — copying an address, the share / document-picker sheet,
  // glancing at another app to grab a message — come back without re-entering the
  // password, while leaving the app for longer still locks it. Testers hit the old
  // lock-on-every-background behavior as "it asks for the password every time, even
  // after switching back from another app." 'Immediately' (0) keeps the strict
  // lock-on-background behavior for anyone who wants it.
  //
  // iOS/Android fire 'inactive' for transient interruptions (app switcher,
  // permission/share sheets, the biometric prompt) — those must NOT arm the
  // timer, so only 'background' does. Keys stay in memory during the grace window;
  // a cold start always locks (hydrate() → isLocked for encrypted wallets).
  useEffect(() => {
    if (Platform.OS === 'web') return;

    const lockIfProtected = () => {
      const { hasPassword: hasPw, wallet: w } = useWalletStore.getState();
      if (hasPw && w) void lock();
    };

    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;

      const autoLockMs = useSettingsStore.getState().autoLockMs;

      if (nextState === 'background') {
        if (autoLockMs <= 0) {
          lockIfProtected(); // 'Immediately' — lock as soon as we background
          return;
        }
        if (backgroundedAtRef.current == null) backgroundedAtRef.current = Date.now();
        return;
      }

      if (nextState === 'active' && prev !== 'active') {
        const since = backgroundedAtRef.current;
        backgroundedAtRef.current = null;
        if (since == null) return;
        if (Date.now() - since < autoLockMs) return; // within grace — stay unlocked
        lockIfProtected();
      }
    });

    return () => sub.remove();
  }, [lock]);

  useRealtimeNotifications();
  usePushNotifications();
  useInitialUnreadCounts();

  if (!loaded || !hydrated) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <ThemeProvider value={navTheme}>
          <StatusBar barStyle="light-content" />
          <Stack screenOptions={{ contentStyle: { backgroundColor: colors.bg } }}>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="(auth)" options={{ headerShown: false }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="mod/[id]" options={{ headerShown: false, animation: 'slide_from_right' }} />
            <Stack.Screen name="mods" options={{ headerShown: false, animation: 'slide_from_right' }} />
            <Stack.Screen name="help" options={{ headerShown: true, title: 'How Qwalla works' }} />
          </Stack>
          <ToastHost />
          {/* No in-app "Update now" banner: reloadAsync() restarts the runtime
              mid-session and forced a wallet re-lock/read race. OTAs still ship —
              expo-updates downloads them in the background and applies them on the
              next natural cold start (which is reliable). */}
          <ApprovalModal
            request={pairingApproval}
            onClose={() => setPairingApproval(null)}
          />
          {/*
            Lock screen is an OVERLAY on top of the (still-mounted) navigator,
            not a replacement for it. Swapping the whole tree out on lock
            remounted the navigator, so unlocking reset navigation to the
            default tab — users saw "it always reopens on the Chats screen"
            after switching apps. Keeping the navigator mounted underneath
            preserves the exact screen; unlocking just hides this overlay.
          */}
          {isLocked && (
            <View style={StyleSheet.absoluteFill}>
              <DesktopFrame>
                <LockScreen />
              </DesktopFrame>
            </View>
          )}
          {/* Mandatory password for a persisted PASSWORDLESS wallet (legacy /
              interrupted onboarding). Overlay only — no navigation, no wipe; it
              just encrypts the already-loaded wallet. Never fires mid-onboarding
              (the flag is set solely by hydrate's legacy branch). */}
          {needsPasswordSetup && !isLocked && (
            <View style={StyleSheet.absoluteFill}>
              <DesktopFrame>
                <SetPasswordGate />
              </DesktopFrame>
            </View>
          )}
        </ThemeProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
