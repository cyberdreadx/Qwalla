import { Ionicons } from '@expo/vector-icons';
import { useHeaderHeight } from '@react-navigation/elements';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { SafeAreaView } from 'react-native-safe-area-context';

import QRScanner from '@/components/dapp/QRScanner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { colors, radius, spacing } from '@/constants/theme';
import { useT } from '@/lib/i18n';
import { bindWallet, verifyChainId } from '@/lib/chain-id';
import { getActiveNetworkId, rc } from '@/lib/rougechain';
import { resolvePublicKeyByAddress } from '@/lib/wallet-directory';
import { useNetworkStore } from '@/stores/network';
import { useWalletStore } from '@/stores/wallet';
import { isRougeAddress } from '@rougechain/sdk';

/**
 * Native "Send NFT": transfers a collectible this wallet owns to another owner
 * (`rc.nft.transfer` → signed `nft_transfer`, POST /v2/nft/transfer). NFT
 * ownership is keyed by public key (the node indexes `getByOwner(pubkey)`), so a
 * rouge1 recipient is resolved to its public key before signing; a raw public
 * key passes through. A plain transfer — no sale price (listing for sale is a
 * separate, future flow).
 */

/** Resolve a recipient to the public key that will own the NFT. */
async function resolveOwner(input: string, t: (k: string) => string): Promise<string> {
  const trimmed = input.trim();
  // Already a public key (not a rouge1 address) — the owner key the node indexes.
  if (!isRougeAddress(trimmed)) return trimmed;
  // A rouge1 is a one-way hash of the key; recover the key from the chain, then
  // the messenger directory, so an NFT can go to any address that has a known key.
  const resolved = await rc.resolveAddress(trimmed).catch(() => null);
  if (resolved?.publicKey) return resolved.publicKey;
  const fromDirectory = await resolvePublicKeyByAddress(trimmed).catch(() => null);
  if (fromDirectory) return fromDirectory;
  throw new Error(t('nsend_resolve_fail'));
}

/**
 * Whether this wallet still owns the token. Used to tell a genuine failure from a
 * weak-signal broadcast that actually landed: after a transfer errors, if the NFT
 * is no longer ours it went through. Unknown (lookup failed / unexpected shape) is
 * treated as "still owned" so we never claim a send succeeded that we can't confirm.
 */
async function stillOwns(pubkey: string, collectionId: string, tokenId: string): Promise<boolean> {
  try {
    const owned = await rc.nft.getByOwner(pubkey);
    if (!Array.isArray(owned)) return true;
    return owned.some(
      (n) =>
        String((n as { collection_id?: unknown }).collection_id) === collectionId &&
        String((n as { token_id?: unknown }).token_id) === tokenId,
    );
  } catch {
    return true;
  }
}

export default function SendNftScreen() {
  const { t } = useT();
  const headerHeight = useHeaderHeight();
  const wallet = useWalletStore((s) => s.wallet);
  const isLocked = useWalletStore((s) => s.isLocked);
  const network = useNetworkStore((s) => s.network);

  const params = useLocalSearchParams<{
    collectionId?: string;
    tokenId?: string;
    name?: string;
    image?: string;
    collectionName?: string;
  }>();
  const collectionId = typeof params.collectionId === 'string' ? params.collectionId : '';
  const tokenId = typeof params.tokenId === 'string' ? params.tokenId : '';
  const name = typeof params.name === 'string' && params.name ? params.name : `NFT #${tokenId}`;
  const image = typeof params.image === 'string' ? params.image : undefined;
  const collectionName = typeof params.collectionName === 'string' ? params.collectionName : '';

  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [showScanner, setShowScanner] = useState(false);

  // A scanned QR is normally a bare rouge1 address; tolerate a `scheme:addr?query`.
  const onScanAddress = (data: string) => {
    let s = (data || '').trim();
    const m = s.match(/^[a-z][a-z0-9+.-]*:(.+)$/i);
    if (m) s = m[1];
    s = s.split('?')[0].replace(/\s/g, '');
    if (s) setTo(s);
  };

  async function onSend() {
    if (isLocked || !wallet) {
      Alert.alert(t('nsend_locked_title'), t('nsend_locked_msg'));
      return;
    }
    if (!collectionId || !tokenId) {
      Alert.alert(t('nsend_failed_title'), t('nsend_error'));
      return;
    }
    if (!to.trim()) {
      Alert.alert(t('nsend_check_recipient_title'), t('nsend_check_recipient_msg'));
      return;
    }
    setBusy(true);
    try {
      const recipient = await resolveOwner(to, t);
      // Signed for the selected network only: the wallet is bound to its chain id
      // (cross-checked with its node — refuses to sign on a mismatch).
      const chainId = await verifyChainId(getActiveNetworkId());
      const signer = bindWallet(wallet, chainId);
      let res: { success: boolean; error?: string };
      try {
        res = await rc.nft.transfer(signer, { collectionId, tokenId, to: recipient });
      } catch (sendErr) {
        // The broadcast errored — on weak signal the transfer may still have landed.
        // Confirm by ownership before saying "Failed", so the user doesn't re-send a
        // transfer that already went through.
        setChecking(true);
        const owned = await stillOwns(wallet.publicKey, collectionId, tokenId);
        setChecking(false);
        if (owned) throw sendErr; // still ours → it really failed
        res = { success: true }; // no longer ours → it went through
      }
      if (!res.success) {
        Alert.alert(t('nsend_failed_title'), res.error ?? t('nsend_error'));
        return;
      }
      const shortTo = to.trim().length > 16 ? `${to.trim().slice(0, 10)}…${to.trim().slice(-4)}` : to.trim();
      Alert.alert(t('nsend_sent_title'), `${name}${t('nsend_sent_msg')}${shortTo}.`);
      router.back();
    } catch (e) {
      Alert.alert(t('nsend_failed_title'), e instanceof Error ? e.message : t('nsend_error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={headerHeight}>
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}>
          {/* Collectible preview */}
          <Card style={styles.card}>
            <Text style={styles.fieldLabel}>{t('nsend_collectible')}</Text>
            <View style={styles.nftRow}>
              {image ? (
                <Image source={{ uri: image }} style={styles.nftImage} />
              ) : (
                <View style={[styles.nftImage, styles.nftImagePlaceholder]}>
                  <Ionicons name="images-outline" size={26} color={colors.textTertiary} />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <Text style={styles.nftName} numberOfLines={1}>{name}</Text>
                {collectionName ? (
                  <Text style={styles.nftSub} numberOfLines={1}>{collectionName}</Text>
                ) : null}
                <Text style={styles.nftSub} numberOfLines={1}>#{tokenId}</Text>
              </View>
            </View>
          </Card>

          {/* Recipient */}
          <Card style={styles.card}>
            <View style={styles.recipientLabelRow}>
              <Text style={styles.fieldLabel}>{t('nsend_recipient')}</Text>
              <Pressable onPress={() => setShowScanner(true)} style={styles.scanBtn} hitSlop={8}>
                <Ionicons name="qr-code-outline" size={15} color={colors.accent} />
                <Text style={styles.scanBtnText}>{t('nsend_scan')}</Text>
              </Pressable>
            </View>
            <TextInput
              value={to}
              onChangeText={(v) => setTo(v.replace(/\s/g, ''))}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t('nsend_recipient_placeholder')}
              placeholderTextColor={colors.textTertiary}
              style={styles.recipientInput}
              multiline
            />
            <View style={styles.feeRow}>
              <Ionicons name="information-circle-outline" size={13} color={colors.textTertiary} />
              <Text style={styles.feeText}>{t('nsend_fee_label')}1 XRGE</Text>
            </View>
          </Card>

          <QRScanner
            visible={showScanner}
            onClose={() => setShowScanner(false)}
            onScanned={onScanAddress}
            hint={t('nsend_scan_hint')}
          />

          <View style={styles.warningRow}>
            <Ionicons name="warning" size={14} color={colors.warning} />
            <Text style={styles.warningText}>{t('nsend_hint')}</Text>
          </View>

          <Button
            title={checking ? t('nsend_confirming') : busy ? t('nsend_sending') : t('nsend_send')}
            loading={busy}
            onPress={onSend}
            disabled={!to.trim()}
          />

          {network.web ? (
            <Pressable
              onPress={() =>
                router.push({ pathname: '/(tabs)/browser', params: { url: `${network.web}/nfts/${collectionId}` } })
              }
              style={({ pressed }) => [styles.explorerBtn, pressed && { opacity: 0.8 }]}>
              <Ionicons name="open-outline" size={15} color={colors.accent} />
              <Text style={styles.explorerText}>{t('nsend_view_explorer')}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  scroll: { padding: spacing.lg, paddingBottom: spacing.xxl },

  card: { marginBottom: spacing.md },
  fieldLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.3,
    marginBottom: 8,
  },

  nftRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  nftImage: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.input },
  nftImagePlaceholder: { justifyContent: 'center', alignItems: 'center' },
  nftName: { color: colors.text, fontSize: 15, fontWeight: '700' },
  nftSub: { color: colors.textTertiary, fontSize: 12, marginTop: 2 },

  recipientLabelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    paddingHorizontal: 6,
    marginBottom: 8,
    borderRadius: radius.sm,
  },
  scanBtnText: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  recipientInput: {
    fontSize: 13,
    fontFamily: 'SpaceMono',
    color: colors.text,
    backgroundColor: colors.input,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 48,
  },
  feeRow: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.sm, gap: 5 },
  feeText: { color: colors.textTertiary, fontSize: 11 },

  warningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(253,203,110,0.08)',
    padding: spacing.sm,
    borderRadius: radius.sm,
    marginBottom: spacing.md,
  },
  warningText: { color: colors.warning, fontSize: 11, flex: 1, lineHeight: 16 },

  explorerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    marginTop: spacing.sm,
  },
  explorerText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
});
