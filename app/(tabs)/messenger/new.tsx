import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, radius, spacing } from '@/constants/theme';
import QRScanner from '@/components/dapp/QRScanner';
import { WalletAvatar } from '@/components/WalletAvatar';
import { rc } from '@/lib/rougechain';
import { acceptChat } from '@/lib/message-requests';
import { resolvePublicKeyByAddress } from '@/lib/wallet-directory';
import { useWalletStore } from '@/stores/wallet';
import { nativePubkeyToAddress } from '@qwalla/core/wallet';
import { useT } from '@/lib/i18n';
import { isRougeAddress } from '@rougechain/sdk';

/** A pasted query that could address someone not in the directory: a rouge1 address or a raw hex key. */
function looksLikeTarget(q: string): boolean {
  return isRougeAddress(q) || /^[0-9a-fA-F]{64,}$/.test(q);
}

type RegWallet = {
  publicKey?: string;
  signingPublicKey?: string;
  signing_public_key?: string;
  encryptionPublicKey?: string;
  encryption_public_key?: string;
  encPublicKey?: string;
  displayName?: string;
  display_name?: string;
};

function getPk(w: RegWallet): string {
  return w.publicKey ?? w.signingPublicKey ?? w.signing_public_key ?? '';
}

export default function NewChatScreen() {
  const { t } = useT();
  const wallet = useWalletStore((s) => s.wallet);
  const [contacts, setContacts] = useState<RegWallet[]>([]);
  const [addrMap, setAddrMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [showScanner, setShowScanner] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const w = await rc.messenger.getWallets();
        const list = (Array.isArray(w) ? w : []) as RegWallet[];
        setContacts(list);

        const map: Record<string, string> = {};
        await Promise.all(
          list.map(async (c) => {
            const pk = getPk(c);
            if (!pk) return;
            try {
              map[pk] = nativePubkeyToAddress(pk);
            } catch { /* skip */ }
          })
        );
        setAddrMap(map);
      } catch {
        setContacts([]);
      }
    })();
  }, []);

  function startWith(peer: RegWallet) {
    return startWithPk(getPk(peer));
  }

  // Message a public key directly — shared by the directory rows and the
  // "message this address" affordance (which resolves an address to its key first).
  async function startWithPk(peerPk: string) {
    if (!wallet || busy) return;
    if (!peerPk || peerPk === wallet.publicKey) {
      Alert.alert(t('mnew_invalid_contact'));
      return;
    }
    setBusy(true);
    try {
      const result = await rc.messenger.createConversation(wallet, [wallet.publicKey, peerPk]);
      const raw = result.data as Record<string, unknown> | undefined;
      const convo = (raw?.conversation ?? raw) as Record<string, unknown> | undefined;
      const cid =
        (convo?.id as string) ??
        (convo?.conversation_id as string) ??
        (convo?.conversationId as string) ??
        (raw?.conversation_id as string) ??
        (raw?.conversationId as string) ??
        (raw?.id as string) ??
        '';

      if (cid) {
        // You started this chat — auto-accept so it lands in Primary, not Requests.
        await acceptChat(cid);
        router.replace({
          pathname: '/(tabs)/messenger/[id]',
          params: { id: cid, peer: peerPk },
        });
        return;
      }

      if (!result.success) {
        Alert.alert(t('mnew_could_not_create_title'), result.error ?? t('mnew_unknown'));
        return;
      }

      router.back();
    } catch (e) {
      Alert.alert(t('mnew_error_title'), e instanceof Error ? e.message : t('mnew_failed'));
    } finally {
      setBusy(false);
    }
  }

  const q = query.trim();
  const ql = q.toLowerCase();
  const filtered = contacts.filter((c) => {
    if (getPk(c) === wallet?.publicKey) return false;
    if (!ql) return true;
    const name = String(c.displayName || c.display_name || '').toLowerCase();
    const pk = getPk(c).toLowerCase();
    const addr = (addrMap[getPk(c)] || '').toLowerCase();
    return name.includes(ql) || pk.includes(ql) || addr.includes(ql);
  });
  // Offer to message a pasted address/key that isn't already an exact row above,
  // so you can reach anyone — even someone who never registered a display name.
  const exactListed = filtered.some(
    (c) => getPk(c).toLowerCase() === ql || (addrMap[getPk(c)] || '').toLowerCase() === ql,
  );
  const showMessageAddress = looksLikeTarget(q) && !exactListed;

  const onScanAddress = (data: string) => {
    let s = (data || '').trim();
    const m = s.match(/^[a-z][a-z0-9+.-]*:(.+)$/i);
    if (m) s = m[1];
    s = s.split('?')[0].replace(/\s/g, '');
    if (s) setQuery(s);
  };

  // Resolve the pasted query to a public key (a rouge1 address → key via the
  // directory, then the chain), then open the chat. A raw key is used as-is.
  async function onMessageAddress() {
    if (busy) return;
    let peerPk = q;
    if (isRougeAddress(q)) {
      peerPk =
        (await resolvePublicKeyByAddress(q).catch(() => undefined)) ??
        (await rc.resolveAddress(q).catch(() => null))?.publicKey ??
        '';
      if (!peerPk) {
        Alert.alert(t('mnew_resolve_fail'));
        return;
      }
    }
    await startWithPk(peerPk);
  }

  return (
    <SafeAreaView style={styles.safe}>
      {/* Search / paste an address */}
      <View style={styles.searchRow}>
        <Ionicons name="search" size={16} color={colors.textTertiary} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('mnew_search_placeholder')}
          placeholderTextColor={colors.textTertiary}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.searchInput}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8}>
            <Ionicons name="close-circle" size={16} color={colors.textTertiary} />
          </Pressable>
        ) : (
          <Pressable onPress={() => setShowScanner(true)} hitSlop={8} style={styles.scanBtn}>
            <Ionicons name="qr-code-outline" size={15} color={colors.accent} />
            <Text style={styles.scanBtnText}>{t('mnew_scan')}</Text>
          </Pressable>
        )}
      </View>

      <QRScanner
        visible={showScanner}
        onClose={() => setShowScanner(false)}
        onScanned={onScanAddress}
        hint={t('mnew_scan_hint')}
      />

      {showMessageAddress && (
        <Pressable
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }, busy && { opacity: 0.5 }]}
          onPress={onMessageAddress}
          disabled={busy}>
          <View style={styles.groupIcon}>
            <Ionicons name="send" size={18} color={colors.accent} />
          </View>
          <View style={styles.rowInfo}>
            <Text style={styles.name}>{busy ? t('mnew_resolving') : t('mnew_message_address')}</Text>
            <Text style={styles.addr} numberOfLines={1}>{q.length > 24 ? `${q.slice(0, 18)}…${q.slice(-4)}` : q}</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
        </Pressable>
      )}

      <Pressable
        style={({ pressed }) => [styles.groupBtn, pressed && { opacity: 0.7 }]}
        onPress={() => router.push('/(tabs)/messenger/new-group')}>
        <View style={styles.groupIcon}>
          <Ionicons name="people" size={20} color={colors.accent} />
        </View>
        <Text style={styles.groupLabel}>{t('mnew_new_group_chat')}</Text>
        <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
      </Pressable>
      <Text style={styles.hint}>
        {t('mnew_choose_1on1')}
      </Text>
      <FlatList
        data={filtered}
        keyExtractor={(c) => getPk(c) || Math.random().toString()}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          <Text style={styles.empty}>{q ? t('mnew_no_match') : t('mnew_no_wallets')}</Text>
        }
        renderItem={({ item }) => {
          const pk = getPk(item);
          const addr = addrMap[pk];
          return (
            <Pressable
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }, busy && { opacity: 0.5 }]}
              onPress={() => startWith(item)}
              disabled={busy}>
              <WalletAvatar
                id={pk}
                name={String(item.displayName || item.display_name || '')}
                size={38}
              />
              <View style={styles.rowInfo}>
                <Text style={styles.name}>
                  {item.displayName || item.display_name || t('mnew_anonymous')}
                </Text>
                <Text style={styles.addr} numberOfLines={1}>
                  {addr ? `${addr.slice(0, 14)}…${addr.slice(-6)}` : `${pk.slice(0, 16)}…`}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: spacing.md,
    marginTop: spacing.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: colors.input,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: 14, padding: 0 },
  scanBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  scanBtnText: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  hint: { color: colors.textSecondary, padding: spacing.md, lineHeight: 20, fontSize: 14 },
  list: { paddingHorizontal: spacing.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  rowInfo: { flex: 1 },
  name: { color: colors.text, fontWeight: '600', fontSize: 15 },
  addr: { color: colors.accent, fontSize: 12, marginTop: 2, fontFamily: 'SpaceMono', opacity: 0.7 },
  empty: { color: colors.textSecondary, padding: spacing.lg, textAlign: 'center' },
  groupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: spacing.md,
    gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  groupIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.accentDim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupLabel: { flex: 1, color: colors.text, fontWeight: '600', fontSize: 15 },
});
