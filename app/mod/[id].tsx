import { Ionicons } from '@expo/vector-icons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fontSize, spacing } from '@/constants/theme';
import type { ApprovalRequest } from '@/lib/dapp-provider';
import { getMod } from '@/lib/mods';

// Native uses react-native-webview; the desktop (web) build renders through the
// Electron <webview> shim — same injected scripts and message bus as the dApp
// browser. See app/(tabs)/browser/index.tsx and components/ElectronWebView.tsx.
let WebView: any = null;
if (Platform.OS === 'web') {
  WebView = require('@/components/ElectronWebView').default;
} else {
  WebView = require('react-native-webview').default;
}

const provider = require('@/lib/dapp-provider');
const getInjectedProviderScript = provider.getInjectedProviderScript as () => string;
const handleDappRequest = provider.handleDappRequest;
const ApprovalModal = require('@/components/dapp/ApprovalModal').default;
const evm = require('@/lib/evm-provider');
const getInjectedEthereumScript = evm.getInjectedEthereumScript as () => string;
const handleEvmRequest = evm.handleEvmRequest;

// The provider scripts carry no wallet state, so build the combined injection
// once — identical to the browser's INJECTED_PROVIDER_SCRIPT.
const INJECTED_PROVIDER_SCRIPT = getInjectedProviderScript() + getInjectedEthereumScript();

export default function ModHost() {
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const mod = getMod(id);
  const insets = useSafeAreaInsets();
  const webRef = useRef<any>(null);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  // Tracks the live page URL so a mod's in-site navigation gets the right origin
  // for connect()/signing — the native WebView has no synchronous getURL().
  const [liveUrl, setLiveUrl] = useState<string>(mod?.url ?? '');

  const onMessage = useCallback(
    (event: any) => {
      try {
        const data = JSON.parse(event.nativeEvent.data);
        const isRouge = data?.source === 'rougechain-provider';
        const isEvm = data?.source === 'qwalla-evm';
        if (!isRouge && !isEvm) return;

        let url: string | null = null;
        try {
          url = webRef.current?.getURL?.() ?? null;
        } catch {
          /* native WebView has no getURL */
        }
        const originSource = url || liveUrl || mod?.url || '';
        const origin = originSource ? new URL(originSource).origin : 'unknown';
        const wrapper = { current: webRef.current };
        const onApproval = (req: ApprovalRequest) => setApproval(req);

        if (isEvm) {
          if (!handleEvmRequest) return;
          handleEvmRequest({ id: data.id, method: data.method, params: data.params, origin }, wrapper, onApproval);
          return;
        }
        if (!handleDappRequest) return;
        handleDappRequest({ id: data.id, method: data.method, params: data.params, origin }, wrapper, onApproval);
      } catch {
        /* ignore non-provider messages */
      }
    },
    [liveUrl, mod?.url],
  );

  if (!mod) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={styles.notFound}>
          <Ionicons name="alert-circle-outline" size={32} color={colors.textTertiary} />
          <Text style={styles.notFoundText}>This mod isn&apos;t available.</Text>
          <TouchableOpacity onPress={() => router.back()} style={styles.backLink}>
            <Text style={styles.backLinkText}>Go back</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const tint = mod.tint ?? colors.accent;

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={8} style={styles.hBtn}>
          <Ionicons name="chevron-back" size={26} color={colors.text} />
        </TouchableOpacity>
        <View style={styles.hTitleWrap}>
          <View style={[styles.dot, { backgroundColor: tint }]} />
          <Text style={styles.hTitle} numberOfLines={1}>
            {mod.name}
          </Text>
        </View>
        <TouchableOpacity onPress={() => webRef.current?.reload?.()} hitSlop={8} style={styles.hBtn}>
          <Ionicons name="reload" size={20} color={colors.text} />
        </TouchableOpacity>
      </View>

      <View style={{ flex: 1 }}>
        {WebView && (
          <WebView
            ref={(r: any) => {
              webRef.current = r;
            }}
            source={{ uri: mod.url }}
            style={{ flex: 1, backgroundColor: colors.bg }}
            injectedJavaScriptBeforeContentLoaded={INJECTED_PROVIDER_SCRIPT}
            onMessage={onMessage}
            onNavigationStateChange={(nav: any) => {
              if (nav?.url) setLiveUrl(nav.url);
            }}
            allowsBackForwardNavigationGestures
            javaScriptEnabled
            domStorageEnabled
            startInLoadingState
            incognito={false}
            cacheEnabled
            // Mods like RouGee play video inline (feed/reels) rather than being
            // forced into iOS's native fullscreen player.
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            renderLoading={() => (
              <View style={styles.loading}>
                <ActivityIndicator color={tint} />
              </View>
            )}
          />
        )}
      </View>

      {ApprovalModal && <ApprovalModal request={approval} onClose={() => setApproval(null)} />}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
    backgroundColor: colors.chrome,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  hBtn: { padding: 6 },
  hTitleWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  hTitle: { color: colors.text, fontSize: fontSize.md, fontWeight: '700', maxWidth: '70%' },
  loading: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
  notFound: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  notFoundText: { color: colors.textSecondary, fontSize: fontSize.md },
  backLink: { paddingVertical: spacing.sm, paddingHorizontal: spacing.lg },
  backLinkText: { color: colors.accent, fontSize: fontSize.md, fontWeight: '600' },
});
