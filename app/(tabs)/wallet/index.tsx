import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  InteractionManager,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { PriceChart, type PoolStatsLike, type PricePoint } from '@/components/PriceChart';
import RemoteImage from '@/components/RemoteImage';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CollapsibleSection } from '@/components/ui/CollapsibleSection';
import { Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { BaseAssets, type BaseAssetsHandle } from '@/components/wallet/BaseAssets';
import { TokenIcon } from '@/components/wallet/TokenIcon';
import { AccountSwitcher } from '@/components/wallet/AccountSwitcher';
import { XrgeMark } from '@/components/wallet/XrgeMark';
import { TRANSFER_FEE } from '@/constants/config';
import { colors, fontSize, radius, spacing } from '@/constants/theme';
import { getSuggestedFee } from '@/lib/fees';
import { useT } from '@/lib/i18n';
import { readCache, writeCache } from '@/lib/message-cache';
import { rc } from '@/lib/rougechain';
import { formatNumber, formatXrge, formatUsd, l1ToHuman, formatL1Human, l1TokenDecimals } from '@/lib/format';
import { normalizePoolStats, normalizePriceHistory } from '@/lib/price-history';
import { pickXrgeBalance, pickTokenBalances } from '@/lib/token-decimals';
import { getShieldedBalance } from '@/lib/note-store';
import { fetchWalletUsdPrices, usdValue, type UsdPrices } from '@/lib/token-prices';
import { useNetworkStore } from '@/stores/network';
import { useSettingsStore } from '@/stores/settings';
import { useWalletStore } from '@/stores/wallet';
import { formatAddress } from '@rougechain/sdk';
import { nativePubkeyToAddress } from '@qwalla/core/wallet';
import { EXCHANGE_FEATURES_ENABLED } from '@/lib/compliance';

const FALLBACK_TOTAL_SUPPLY = 36_000_000_000;
const CHROME_STORE_URL =
  'https://chromewebstore.google.com/detail/rougechain-wallet/ilkbgjgphhaolfdjkfefdfiifipmhakj';

type Tx = Record<string, unknown>;
type NftItem = {
  collection_id: string;
  token_id: number;
  name: string;
  metadata_uri?: string;
};

// Encrypted-at-rest snapshot for instant wallet open (balances/txs are public
// on-chain data; kept in the same encrypted cache for consistency).
type WalletCache = {
  balance: number | null;
  tokens: Record<string, number>;
  shieldedBal: number;
  txs: Tx[];
  /**
   * Chart points in HUMAN units, already oriented as XRGE-in-quote. A new field
   * name (was `prices`, raw node units) so caches from older builds are ignored
   * instead of painting a price that's off by 10^decimals.
   */
  chartPrices?: PricePoint[];
  chartQuote?: string;
  totalSupply: number;
  circulatingSupply: number;
};

// How many recent transactions the wallet home renders inline. The rest live
// on the explorer, reached via "View more" — keeps this screen light.
const RECENT_TX_SHOWN = 5;

// Cross-platform balance sizing: adjustsFontSizeToFit is a no-op on
// react-native-web, so scale the hero font by the displayed string length too
// — large balances shrink instead of pushing XRGE off the card on web/desktop.
function balanceFontSize(len: number): number {
  if (len <= 9) return fontSize.hero; // up to "9,999,999"
  if (len <= 11) return 27;
  if (len <= 13) return 23; // e.g. "102,822,383.3"
  if (len <= 16) return 19;
  return 16;
}

export default function WalletHomeScreen() {
  const { t } = useT();
  const wallet = useWalletStore((s) => s.wallet);
  const displayName = useWalletStore((s) => s.displayName);
  const avatarUrl = useWalletStore((s) => s.avatarUrl);
  const logout = useWalletStore((s) => s.logout);

  const [initialLoad, setInitialLoad] = useState(true);
  // Gates the heaviest below-the-fold sections (Base assets, recent activity,
  // price chart) until after the tab transition, so pressing Wallet paints the
  // hero + actions immediately instead of building the whole tree up front.
  const [heavyReady, setHeavyReady] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [shieldedBal, setShieldedBal] = useState<number>(0);
  const [tokens, setTokens] = useState<Record<string, number>>({});
  // NFTs the wallet owns + a collectionId -> {image,name} map for thumbnails.
  const [nfts, setNfts] = useState<NftItem[]>([]);
  const [nftCollections, setNftCollections] = useState<Record<string, { image?: string; name?: string }>>({});
  // The NFT whose action sheet (Send / View) is open, or null when closed.
  const [nftAction, setNftAction] = useState<NftItem | null>(null);
  const [prices, setPrices] = useState<PricePoint[]>([]);
  const [poolLabel, setPoolLabel] = useState('XRGE');
  // The non-XRGE side of the charted pool (e.g. qUSDC), for the chart's labels.
  const [quoteSym, setQuoteSym] = useState('');
  // volume_24h / trades_24h / tvl for the charted pool, or null while loading.
  const [poolStats, setPoolStats] = useState<PoolStatsLike>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [rougeAddr, setRougeAddr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [totalSupply, setTotalSupply] = useState<number>(FALLBACK_TOTAL_SUPPLY);
  const [circulatingSupply, setCirculatingSupply] = useState<number>(0);
  const [minting, setMinting] = useState(false);
  const [selectedToken, setSelectedToken] = useState<string | null>(null);
  const [selectedTx, setSelectedTx] = useState<number | null>(null);
  const network = useNetworkStore((s) => s.network);
  const [fee, setFee] = useState<number>(TRANSFER_FEE);
  const [usdPrices, setUsdPrices] = useState<UsdPrices>({});
  const hideBalances = useSettingsStore((s) => s.hideBalances);
  const toggleHideBalances = useSettingsStore((s) => s.toggleHideBalances);
  const baseRef = useRef<BaseAssetsHandle>(null);
  const insets = useSafeAreaInsets();
  const [showAccounts, setShowAccounts] = useState(false);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const toastOpacity = useRef(new Animated.Value(0)).current;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showToast(message: string, type: 'success' | 'error' = 'success') {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    Animated.timing(toastOpacity, { toValue: 1, duration: 250, useNativeDriver: true }).start();
    toastTimer.current = setTimeout(() => {
      Animated.timing(toastOpacity, { toValue: 0, duration: 300, useNativeDriver: true }).start(
        () => setToast(null)
      );
    }, 3500);
  }

  const load = useCallback(async () => {
    if (!wallet) return;
    // Prefer the address-scoped tx endpoint: it returns only THIS wallet's
    // transactions, so we fetch a handful instead of pulling 200 global txs and
    // filtering client-side (faster, and reliable even when the wallet's txs are
    // buried deep in global history). Falls back to the global feed if the
    // rouge1 address can't be derived.
    const myAddr = (() => {
      try { return nativePubkeyToAddress(wallet.publicKey); } catch { return null; }
    })();
    try {
      // Fire the independent reads concurrently instead of awaiting in series —
      // total latency becomes the slowest call, not the sum of all of them.
      const [balRes, shieldRes, holdersRes, poolsRes, txRes, nftRes, nftColRes] = await Promise.allSettled([
        rc.getBalance(wallet.publicKey),
        getShieldedBalance(wallet.publicKey),
        rc.get('/token/XRGE/holders'),
        rc.dex.getPools(),
        myAddr
          ? rc.get(`/address/${myAddr}/transactions?limit=25`)
          : rc.getTransactions({ limit: 200 }),
        rc.nft.getByOwner(wallet.publicKey),
        rc.nft.getCollections(),
      ]);

      if (nftRes.status === 'fulfilled' && Array.isArray(nftRes.value)) {
        setNfts(nftRes.value as NftItem[]);
      }
      if (nftColRes.status === 'fulfilled' && Array.isArray(nftColRes.value)) {
        const map: Record<string, { image?: string; name?: string }> = {};
        for (const c of nftColRes.value as { collection_id: string; image?: string; name?: string }[]) {
          if (c?.collection_id) map[c.collection_id] = { image: c.image, name: c.name };
        }
        setNftCollections(map);
      }

      if (balRes.status === 'fulfilled') {
        const b = balRes.value as any;
        // Prefer the node's exact *_raw integer fields (1.6.4+) when present.
        setBalance(pickXrgeBalance(b));
        setTokens(pickTokenBalances(b));
      }

      if (shieldRes.status === 'fulfilled') setShieldedBal(shieldRes.value);

      if (holdersRes.status === 'fulfilled') {
        const holdersData = holdersRes.value as {
          success?: boolean;
          total_supply?: number;
          circulating_supply?: number;
          holders?: { balance: number }[];
        };
        if (holdersData?.success) {
          if (holdersData.total_supply && holdersData.total_supply > 0) {
            setTotalSupply(holdersData.total_supply);
          }
          if (holdersData.holders && holdersData.holders.length > 0) {
            const holderSum = holdersData.holders.reduce((sum, h) => sum + h.balance, 0);
            if (holderSum > 0) setCirculatingSupply(holderSum);
          } else if (holdersData.circulating_supply && holdersData.circulating_supply > 0) {
            setCirculatingSupply(holdersData.circulating_supply);
          }
        }
      } else {
        try {
          const statsRaw = (await rc.getStats()) as Record<string, unknown>;
          const supply = Number(
            statsRaw.circulatingSupply ?? statsRaw.circulating_supply ?? statsRaw.totalMinted ?? 0
          );
          if (supply > 0) setCirculatingSupply(supply);
        } catch {
          /* stats optional */
        }
      }

      if (poolsRes.status === 'fulfilled') {
        // The daemon returns `pool_id` (and token_a/token_b); older code read `.id`, which is
        // undefined, so poolId came back empty and the price chart never populated.
        const pools = poolsRes.value as {
          pool_id?: string; id?: string;
          token_a?: string; token_b?: string;
          token_a_symbol?: string; token_b_symbol?: string;
          reserve_a?: number; reserve_b?: number;
        }[];
        const poolIdOf = (p?: (typeof pools)[number]) => p?.pool_id ?? p?.id;
        const STABLES = ['qUSDC', 'XUSD', 'USDC'];
        const symsOf = (p: (typeof pools)[number]) => ({
          a: String(p.token_a_symbol ?? p.token_a ?? ''),
          b: String(p.token_b_symbol ?? p.token_b ?? ''),
        });
        const isStable = (s: string) => STABLES.some((x) => x.toLowerCase() === s.toLowerCase());
        const hasXrge = (p: (typeof pools)[number]) => {
          const { a, b } = symsOf(p);
          return a === 'XRGE' || b === 'XRGE' || String(poolIdOf(p) ?? '').includes('XRGE');
        };
        // The "XRGE PRICE" chart must track XRGE's value, so prefer the pool that
        // pairs XRGE with a stablecoin (≈ USD). Fall back to any XRGE pool only if
        // there's no stable pair (otherwise we'd show e.g. QTEK priced in XRGE).
        const xrgePool =
          pools.find((p) => {
            const { a, b } = symsOf(p);
            return (a === 'XRGE' && isStable(b)) || (b === 'XRGE' && isStable(a));
          }) ?? pools.find(hasXrge);
        const poolId = poolIdOf(xrgePool) ?? poolIdOf(pools[0]);
        if (poolId) {
          const chartPool = xrgePool ?? pools[0];
          const syms = chartPool ? symsOf(chartPool) : { a: '', b: '' };
          const quote = syms.a === 'XRGE' ? syms.b : syms.a;
          // The node reports prices and volumes in RAW base units; convert with each
          // token's real decimals and orient as XRGE-in-quote (lib/price-history).
          const side = {
            baseIsA: syms.a === 'XRGE' || syms.b !== 'XRGE',
            decA: l1TokenDecimals(syms.a),
            decB: l1TokenDecimals(syms.b),
          };
          setQuoteSym(quote);
          setPoolLabel(quote ? `XRGE / ${quote}` : String(poolId));
          try {
            const hist = await rc.dex.getPriceHistory(String(poolId));
            setPrices(normalizePriceHistory(hist, side));
          } catch {
            setPrices([]);
          }
          try {
            const st = await rc.dex.getPoolStats(String(poolId));
            setPoolStats(normalizePoolStats(st, chartPool, side));
          } catch {
            setPoolStats(null);
          }
        } else {
          setPrices([]);
          setPoolStats(null);
        }
      }

      if (txRes.status === 'fulfilled') {
        const raw = txRes.value;

        let rawArr: Record<string, unknown>[] = [];
        if (Array.isArray(raw)) {
          rawArr = raw as Record<string, unknown>[];
        } else if (raw && typeof raw === 'object') {
          const obj = raw as Record<string, unknown>;
          const found = obj.txs ?? obj.transactions ?? obj.data;
          if (Array.isArray(found)) rawArr = found as Record<string, unknown>[];
        }

        const flat: Tx[] = rawArr.map((entry) => {
          const inner = (entry.tx ?? {}) as Record<string, unknown>;
          const payload = (inner.payload ?? {}) as Record<string, unknown>;
          return {
            txId: entry.txId ?? entry.tx_id ?? entry.hash ?? entry.id,
            blockHeight: entry.blockHeight ?? entry.block_height,
            blockTime: entry.blockTime ?? entry.block_time,
            txType:
              inner.tx_type ?? inner.txType ?? inner.type ?? entry.type,
            from:
              inner.from_pub_key ??
              inner.fromPubKey ??
              inner.from ??
              inner.sender ??
              entry.from ??
              entry.sender,
            to:
              payload.to_pub_key_hex ??
              payload.toPubKeyHex ??
              payload.to ??
              payload.recipient ??
              inner.to ??
              entry.to,
            amount: payload.amount ?? payload.amount_in ?? inner.amount ?? entry.amount ?? 0,
            fee: payload.fee ?? inner.fee ?? entry.fee,
            token:
              payload.token_symbol ??
              payload.tokenSymbol ??
              payload.token ??
              payload.token_a_symbol ?? // swap: the input token (amount is its raw units)
              inner.token ??
              'XRGE',
            tokenIn: payload.token_in ?? inner.token_in ?? payload.token_a_symbol,
            tokenOut: payload.token_out ?? inner.token_out ?? payload.token_b_symbol,
            faucet: payload.faucet,
            reason: payload.reason,
          };
        });

        // The address endpoint already returns only this wallet's txs, so trust
        // it. On the global fallback, filter to "mine": a tx records the
        // counterparty as either the raw pubkey OR the rouge1 address, so match
        // both — matching only the pubkey missed this wallet's own sends.
        let mine: Tx[];
        if (myAddr) {
          mine = flat;
        } else {
          const pk = wallet.publicKey.toLowerCase();
          let addr: string | null = null;
          try {
            addr = nativePubkeyToAddress(wallet.publicKey).toLowerCase();
          } catch {
            /* address derivation optional — fall back to pubkey match only */
          }
          mine = flat.filter((v) => {
            const from = String(v.from ?? '').toLowerCase();
            const to = String(v.to ?? '').toLowerCase();
            return (
              from === pk ||
              to === pk ||
              (addr !== null && (from === addr || to === addr))
            );
          });
        }

        // Newest-first (defensive — don't rely on endpoint ordering), then keep
        // just the latest few: rendering/caching a long history is a big part of
        // what made the wallet screen heavy; "View more" opens the full history
        // on the explorer.
        const recent = [...mine].sort(
          (a, b) =>
            (Number(b.blockTime ?? b.blockHeight ?? 0)) -
            (Number(a.blockTime ?? a.blockHeight ?? 0)),
        );
        setTxs(recent.slice(0, RECENT_TX_SHOWN));
      } else {
        setTxs([]);
      }
    } catch (e) {
      if (Platform.OS === 'web') console.error('Wallet load error', e);
      else Alert.alert(t('w_net_error_title'), e instanceof Error ? e.message : t('w_load_failed'));
    } finally {
      setInitialLoad(false);
    }
  }, [wallet]);

  useEffect(() => {
    if (!wallet) return;
    try {
      setRougeAddr(nativePubkeyToAddress(wallet.publicKey));
    } catch {
      setRougeAddr(null);
    }
  }, [wallet]);

  async function onRefresh() {
    setRefreshing(true);
    await Promise.all([load(), baseRef.current?.refresh() ?? Promise.resolve()]);
    setRefreshing(false);
  }

  useEffect(() => {
    // Defer the network work until the tab transition/mount has painted, so
    // pressing the Wallet tab feels instant (the skeletons render first).
    const task = InteractionManager.runAfterInteractions(() => {
      setHeavyReady(true);
      void load();
    });
    void getSuggestedFee().then(setFee).catch(() => {});
    void fetchWalletUsdPrices().then(setUsdPrices).catch(() => {});
    return () => task.cancel();
  }, [load, network.id]);

  // Cache-first: paint the last-known snapshot instantly, then the network load
  // above refreshes it — so the Wallet tab opens with data, not skeletons.
  useEffect(() => {
    if (!wallet) return;
    let cancelled = false;
    void (async () => {
      // `_v2` retires caches written before the Recent Activity fix — those
      // persisted the whole chain's tx feed, which would otherwise keep getting
      // painted on open even after the filter was corrected.
      const c = await readCache<WalletCache>(wallet.publicKey, `wallet_v2_${network.id}`);
      if (cancelled || !c) return;
      if (typeof c.balance === 'number') setBalance((p) => (p ?? c.balance));
      setTokens((p) => (Object.keys(p).length ? p : c.tokens ?? {}));
      setShieldedBal((p) => (p ? p : c.shieldedBal ?? 0));
      setTxs((p) => (p.length ? p : c.txs ?? []));
      setPrices((p) => (p.length ? p : c.chartPrices ?? []));
      if (c.chartQuote) setQuoteSym((q) => q || c.chartQuote!);
      if (c.totalSupply) setTotalSupply((p) => (p && p !== FALLBACK_TOTAL_SUPPLY ? p : c.totalSupply));
      if (c.circulatingSupply) setCirculatingSupply((p) => (p ? p : c.circulatingSupply));
      setInitialLoad(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [wallet, network.id]);

  // Persist the snapshot whenever it changes (after the first real load).
  useEffect(() => {
    if (initialLoad || !wallet) return;
    void writeCache(wallet.publicKey, `wallet_v2_${network.id}`, {
      balance,
      tokens,
      shieldedBal,
      txs,
      chartPrices: prices,
      chartQuote: quoteSym,
      totalSupply,
      circulatingSupply,
    } satisfies WalletCache);
  }, [
    initialLoad,
    wallet,
    network.id,
    balance,
    tokens,
    shieldedBal,
    txs,
    prices,
    quoteSym,
    totalSupply,
    circulatingSupply,
  ]);

  async function onFaucet() {
    if (!wallet) return;
    setMinting(true);
    try {
      const result = await rc.faucet(wallet);
      if (!result.success) {
        showToast(result.error ?? t('w_faucet_failed'), 'error');
        return;
      }
      showToast(t('w_faucet_claimed'));
      await load();
      for (const ms of [800, 1600, 2400]) {
        await new Promise((r) => setTimeout(r, ms));
        await load();
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('w_faucet_error'), 'error');
    } finally {
      setMinting(false);
    }
  }

  async function copyAddr() {
    const line = rougeAddr ?? wallet?.publicKey;
    if (!line) return;
    await Clipboard.setStringAsync(line);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleDisconnect() {
    if (Platform.OS === 'web') {
      if (window.confirm(t('w_disconnect_confirm'))) {
        void logout();
      }
    } else {
      Alert.alert(t('w_disconnect_title'), t('w_disconnect_msg'), [
        { text: t('w_cancel'), style: 'cancel' },
        { text: t('w_disconnect'), style: 'destructive', onPress: () => void logout() },
      ]);
    }
  }

  // No wallet yet (e.g. a fresh Qwalla Browser). Show a create/import prompt
  // instead of a blank screen.
  if (!wallet) {
    return (
      <SafeAreaView style={styles.noWallet}>
        <View style={styles.noWalletIcon}>
          <Ionicons name="wallet-outline" size={40} color={colors.accent} />
        </View>
        <Text style={styles.noWalletTitle}>{t('w_no_wallet_title')}</Text>
        <Text style={styles.noWalletSub}>{t('w_no_wallet_sub')}</Text>
        <View style={styles.noWalletBtns}>
          <Button title={t('w_create_wallet')} onPress={() => router.push('/(auth)/create-wallet')} />
          <Button
            title={t('w_import_wallet')}
            variant="secondary"
            onPress={() => router.push('/(auth)/import-wallet')}
          />
        </View>
      </SafeAreaView>
    );
  }

  const MASK = '••••••';
  const balStr = balance !== null ? formatXrge(balance) : '—';
  // XRGE has no decimals on-chain, so `balance` is already the human amount.
  const balUsd = balance !== null ? usdValue('XRGE', balance, usdPrices) : null;
  const supplyPct =
    circulatingSupply > 0 ? ((circulatingSupply / totalSupply) * 100).toFixed(4) : '0';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {toast && (
        <Animated.View
          style={[
            styles.toast,
            toast.type === 'error' ? styles.toastError : styles.toastSuccess,
            { opacity: toastOpacity, top: insets.top + 8 },
          ]}>
          <Ionicons
            name={toast.type === 'error' ? 'close-circle' : 'checkmark-circle'}
            size={18}
            color="#fff"
          />
          <Text style={styles.toastText}>{toast.message}</Text>
        </Animated.View>
      )}

      {/* Header */}
      <View style={styles.topBar}>
        <Pressable
          style={({ pressed }) => [styles.brandRow, pressed && { opacity: 0.7 }]}
          onPress={() => setShowAccounts(true)}>
          {avatarUrl ? (
            <Image source={{ uri: avatarUrl }} style={styles.mascot} />
          ) : (
            <Image source={require('@/assets/images/koala-mascot.png')} style={styles.mascot} />
          )}
          <View>
            <Text style={styles.screenTitle}>QWALLA</Text>
            <View style={styles.brandSubRow}>
              <Text style={styles.screenSub} numberOfLines={1}>{displayName || t('w_wallet')}</Text>
              <Ionicons name="chevron-down" size={12} color={colors.textTertiary} />
            </View>
          </View>
        </Pressable>
        <View style={styles.headerRight}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hideBalances ? t('w_show_balances') : t('w_hide_balances')}
            onPress={() => void toggleHideBalances()}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.6 }]}>
            <Ionicons
              name={hideBalances ? 'eye-off-outline' : 'eye-outline'}
              size={19}
              color={colors.textSecondary}
            />
          </Pressable>
          <Pressable
            onPress={() => router.push('/(tabs)/settings')}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.6 }]}>
            <Ionicons name="key-outline" size={18} color={colors.textSecondary} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onRefresh}
            style={({ pressed }) => [styles.iconBtn, pressed && { opacity: 0.6 }]}>
            {refreshing ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : (
              <Ionicons name="refresh" size={20} color={colors.textSecondary} />
            )}
          </Pressable>
        </View>
      </View>

      <AccountSwitcher visible={showAccounts} onClose={() => setShowAccounts(false)} />

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
        }>
        {/* Balance card */}
        <LinearGradient
          colors={['#12151D', '#161B28', '#1A1F30']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.hero}>
          <View style={styles.heroTop}>
            <XrgeMark size={48} />
            <View style={styles.heroInfo}>
              <View style={styles.pillRow}>
                <View style={[styles.pill, { borderColor: network.color }]}>
                  <View style={[styles.netDot, { backgroundColor: network.color }]} />
                  <Text style={[styles.pillLabel, { color: network.color }]}>{network.label}</Text>
                </View>
                <View style={[styles.pill, styles.pillAccent]}>
                  <Text style={styles.pillAccentLabel}>ML-DSA-65</Text>
                </View>
              </View>
              <View style={styles.balRow}>
                {initialLoad ? (
                  <Skeleton width={150} height={38} radius={8} />
                ) : (
                  <>
                    <Text
                      style={[styles.balNum, { fontSize: balanceFontSize((hideBalances ? MASK : balStr).length) }]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.5}>
                      {hideBalances ? MASK : balStr}
                    </Text>
                    <Text style={styles.balSym}>XRGE</Text>
                  </>
                )}
              </View>
              {!initialLoad && (hideBalances || balUsd != null) && (
                <Text style={styles.balUsd}>≈ {hideBalances ? MASK : formatUsd(balUsd ?? 0)}</Text>
              )}
              <Text style={styles.feeHint}>{t('w_transfer_fee')} · {formatNumber(fee, 4)} XRGE</Text>
              {shieldedBal > 0 && (
                <View style={styles.shieldedRow}>
                  <Ionicons name="shield-checkmark" size={12} color={colors.accent} />
                  <Text style={styles.shieldedText}>
                    {formatNumber(shieldedBal)} XRGE {t('w_shielded')}
                  </Text>
                </View>
              )}
            </View>
          </View>

          <Pressable onPress={copyAddr} style={styles.addrRow}>
            <Ionicons name="copy-outline" size={13} color={colors.textTertiary} />
            <Text style={styles.addrText} numberOfLines={1}>
              {rougeAddr
                ? formatAddress(rougeAddr, 14, 6)
                : `${wallet.publicKey.slice(0, 14)}…`}
            </Text>
            {copied ? <Text style={styles.copiedTag}>{t('w_copied')}</Text> : null}
          </Pressable>
        </LinearGradient>

        {/* Quick actions — matches reference layout */}
        <Text style={styles.section}>{t('w_quick_actions')}</Text>
        <View style={styles.actionGrid}>
          <Pressable
            onPress={() => router.push('/(tabs)/wallet/send')}
            style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
            <View style={[styles.actionIcon, { backgroundColor: 'rgba(31,224,197,0.12)' }]}>
              <Ionicons name="arrow-up" size={18} color={colors.accent} />
            </View>
            <Text style={styles.actionLabel}>{t('w_send')}</Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/(tabs)/wallet/receive')}
            style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
            <View style={[styles.actionIcon, { backgroundColor: 'rgba(46,230,168,0.12)' }]}>
              <Ionicons name="arrow-down" size={18} color={colors.success} />
            </View>
            <Text style={styles.actionLabel}>{t('w_receive')}</Text>
          </Pressable>

          {/* Swap / Bridge / Stake are exchange services and are not surfaced
              on iOS — App Review Guideline 3.1.5(iii). See lib/compliance.ts. */}
          {EXCHANGE_FEATURES_ENABLED && (
            <>
              <Pressable
                onPress={() => router.push('/(tabs)/wallet/swap')}
                style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
                <View style={[styles.actionIcon, { backgroundColor: 'rgba(31,224,197,0.12)' }]}>
                  <Ionicons name="swap-horizontal" size={18} color={colors.accent} />
                </View>
                <Text style={styles.actionLabel}>{t('w_swap')}</Text>
              </Pressable>

              <Pressable
                onPress={() => router.push('/(tabs)/wallet/bridge')}
                style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
                <View style={[styles.actionIcon, { backgroundColor: 'rgba(108,92,231,0.12)' }]}>
                  <Ionicons name="git-compare" size={18} color={colors.purple} />
                </View>
                <Text style={styles.actionLabel}>{t('w_bridge')}</Text>
              </Pressable>

              <Pressable
                onPress={() => router.push('/(tabs)/wallet/stake')}
                style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
                <View style={[styles.actionIcon, { backgroundColor: 'rgba(46,230,168,0.12)' }]}>
                  <Ionicons name="trending-up" size={18} color={colors.success} />
                </View>
                <Text style={styles.actionLabel}>{t('w_stake')}</Text>
              </Pressable>
            </>
          )}

          {network.faucet && (
            <Pressable
              onPress={onFaucet}
              disabled={minting}
              style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
              <View style={[styles.actionIcon, { backgroundColor: 'rgba(108,92,231,0.12)' }]}>
                {minting ? (
                  <ActivityIndicator size="small" color={colors.purple} />
                ) : (
                  <Ionicons name="water" size={18} color={colors.purple} />
                )}
              </View>
              <Text style={styles.actionLabel}>{t('w_faucet')}</Text>
            </Pressable>
          )}

          <Pressable
            onPress={() => router.push('/(tabs)/wallet/shield')}
            style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
            <View style={[styles.actionIcon, { backgroundColor: 'rgba(31,224,197,0.12)' }]}>
              <Ionicons name="shield-checkmark" size={18} color={colors.accent} />
            </View>
            <Text style={styles.actionLabel}>{t('w_shield')}</Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/(tabs)/wallet/create-token')}
            style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
            <View style={[styles.actionIcon, { backgroundColor: 'rgba(31,224,197,0.12)' }]}>
              <Ionicons name="add" size={18} color={colors.accent} />
            </View>
            <Text style={styles.actionLabel}>{t('w_create')}</Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/(tabs)/settings')}
            style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
            <View style={[styles.actionIcon, { backgroundColor: 'rgba(253,203,110,0.12)' }]}>
              <Ionicons name="key" size={18} color={colors.warning} />
            </View>
            <Text style={styles.actionLabel}>{t('w_backup')}</Text>
          </Pressable>

          <Pressable
            onPress={handleDisconnect}
            style={({ pressed }) => [styles.actionCell, pressed && { opacity: 0.8 }]}>
            <View style={[styles.actionIcon, { backgroundColor: 'rgba(255,107,107,0.12)' }]}>
              <Ionicons name="log-out-outline" size={18} color={colors.error} />
            </View>
            <Text style={styles.actionLabel}>{t('w_disconnect')}</Text>
          </Pressable>
        </View>

        {/* XRGE Token Info — matches reference */}
        <CollapsibleSection title={t('w_xrge_token_info')} defaultOpen={false}>
        <Card style={styles.infoCard}>
          <View style={styles.infoSubCard}>
            <Text style={styles.infoSubLabel}>{t('w_token_type')}</Text>
            <Text style={styles.infoSubValue}>{t('w_native_chain_token')}</Text>
            <Text style={styles.infoSubHint}>{t('w_native_currency_hint')}</Text>
          </View>

          <View style={styles.infoGrid}>
            <View style={styles.infoGridCell}>
              <Text style={styles.infoStatLabel}>{t('w_name')}</Text>
              <Text style={styles.infoStatValue}>XRGE</Text>
            </View>
            <View style={styles.infoGridCell}>
              <Text style={styles.infoStatLabel}>{t('w_network')}</Text>
              <Text style={styles.infoStatValue}>{network.label}</Text>
            </View>
          </View>

          <View style={styles.infoRow}>
            <Text style={styles.infoRowLabel}>{t('w_total_supply')}</Text>
            <Text style={styles.infoRowValue}>{formatNumber(totalSupply)}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoRowLabel}>{t('w_circulating')}</Text>
            <Text style={styles.infoRowValue}>{formatNumber(circulatingSupply)}</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoRowLabel}>{t('w_remaining')}</Text>
            <Text style={[styles.infoRowValue, { color: colors.accent }]}>
              {formatNumber(totalSupply - circulatingSupply)}
            </Text>
          </View>

          <View style={styles.supplyBarBg}>
            <View
              style={[
                styles.supplyBarFill,
                { width: `${Math.min(100, Number(supplyPct))}%` },
              ]}
            />
          </View>
          <Text style={styles.supplyPct}>{supplyPct}% {t('w_in_circulation')}</Text>
        </Card>
        </CollapsibleSection>

        {/* Assets */}
        <CollapsibleSection title={t('w_assets')}>
        <Card>
          {initialLoad ? (
            <SkeletonRows count={3} />
          ) : Object.keys(tokens).length === 0 ? (
            <View style={styles.emptyTokens}>
              <Ionicons name="layers-outline" size={24} color={colors.textTertiary} />
              <Text style={styles.mutedText}>
                {t('w_no_tokens')}
              </Text>
            </View>
          ) : (
            Object.entries(tokens).map(([sym, amt]) => {
              const raw = Number(amt);
              const isStable = sym === 'qUSDC';
              const display = l1ToHuman(sym, raw);
              const tUsd = usdValue(sym, display, usdPrices);
              const isOpen = selectedToken === sym;
              return (
                <View key={sym}>
                  <Pressable
                    onPress={() => setSelectedToken(isOpen ? null : sym)}
                    style={({ pressed }) => [styles.tokenRow, pressed && { opacity: 0.7 }]}
                  >
                    <View style={styles.tokenLeft}>
                      <TokenIcon symbol={sym} size={28} />
                      <Text style={styles.tokenSym}>{sym}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={styles.tokenAmt}>
                          {hideBalances ? MASK : formatL1Human(sym, display)}
                        </Text>
                        {(hideBalances || tUsd != null) && (
                          <Text style={styles.tokenUsd}>
                            {hideBalances ? MASK : formatUsd(tUsd ?? 0)}
                          </Text>
                        )}
                      </View>
                      <Ionicons
                        name={isOpen ? 'chevron-up' : 'chevron-down'}
                        size={14}
                        color={colors.textTertiary}
                      />
                    </View>
                  </Pressable>
                  {isOpen && (
                    <View style={styles.tokenDetail}>
                      <View style={styles.tokenDetailRow}>
                        <Text style={styles.tokenDetailLabel}>{t('w_symbol')}</Text>
                        <Text style={styles.tokenDetailValue}>{sym}</Text>
                      </View>
                      <View style={styles.tokenDetailRow}>
                        <Text style={styles.tokenDetailLabel}>{t('w_balance')}</Text>
                        <Text style={styles.tokenDetailValue}>
                          {hideBalances ? MASK : `${formatL1Human(sym, display)} ${sym}`}
                        </Text>
                      </View>
                      {(hideBalances || tUsd != null) && (
                        <View style={styles.tokenDetailRow}>
                          <Text style={styles.tokenDetailLabel}>{t('w_value_usd')}</Text>
                          <Text style={styles.tokenDetailValue}>
                            {hideBalances ? MASK : formatUsd(tUsd ?? 0)}
                          </Text>
                        </View>
                      )}
                      <View style={styles.tokenDetailRow}>
                        <Text style={styles.tokenDetailLabel}>{t('w_raw_units')}</Text>
                        <Text style={styles.tokenDetailValue}>
                          {hideBalances ? MASK : formatNumber(raw, 0)}
                        </Text>
                      </View>
                      {isStable && (
                        <View style={styles.tokenDetailRow}>
                          <Text style={styles.tokenDetailLabel}>{t('w_decimals')}</Text>
                          <Text style={styles.tokenDetailValue}>6</Text>
                        </View>
                      )}
                      <View style={styles.tokenDetailRow}>
                        <Text style={styles.tokenDetailLabel}>{t('w_network')}</Text>
                        <Text style={styles.tokenDetailValue}>RougeChain {network.label}</Text>
                      </View>
                      <Pressable
                        onPress={() =>
                          router.push({
                            pathname: '/(tabs)/browser',
                            params: { url: `${network.web}/token/${sym}` },
                          })
                        }
                        style={styles.tokenDetailLink}
                      >
                        <Ionicons name="open-outline" size={12} color={colors.accent} />
                        <Text style={styles.tokenDetailLinkText}>{t('w_view_on_explorer')}</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })
          )}
        </Card>
        </CollapsibleSection>

        {/* Below-the-fold: mounted after the tab transition so opening Wallet
            paints the hero + actions + assets instantly, then fills in. */}
        {heavyReady && (
        <>
        {/* Base (L2) assets — ETH + XRGE with USD, derived from the same seed */}
        <BaseAssets ref={baseRef} />

        {/* NFTs / collectibles owned by this wallet */}
        {nfts.length > 0 && (
          <CollapsibleSection title={t('w_collectibles')}>
            <View style={styles.nftGrid}>
              {nfts.map((n) => {
                const col = nftCollections[n.collection_id];
                return (
                  <Pressable
                    key={`${n.collection_id}:${n.token_id}`}
                    style={({ pressed }) => [styles.nftCard, pressed && { opacity: 0.8 }]}
                    onPress={() => setNftAction(n)}>
                    <RemoteImage
                      uri={col?.image}
                      style={styles.nftImage}
                      fallback={
                        <View style={[styles.nftImage, styles.nftImagePlaceholder]}>
                          <Ionicons name="images-outline" size={28} color={colors.textTertiary} />
                        </View>
                      }
                    />
                    <Text style={styles.nftName} numberOfLines={1}>
                      {n.name || col?.name || 'NFT'}
                    </Text>
                    <Text style={styles.nftId} numberOfLines={1}>#{n.token_id}</Text>
                  </Pressable>
                );
              })}
            </View>
          </CollapsibleSection>
        )}

        {/* NFT action sheet: Send (native) or View on the explorer. */}
        <Modal visible={nftAction !== null} transparent animationType="fade" onRequestClose={() => setNftAction(null)}>
          <Pressable style={styles.nftSheetOverlay} onPress={() => setNftAction(null)}>
            <Pressable style={styles.nftSheet} onPress={() => {}}>
              {nftAction && (() => {
                const col = nftCollections[nftAction.collection_id];
                return (
                  <>
                    <View style={styles.nftSheetHeader}>
                      <RemoteImage
                        uri={col?.image}
                        style={styles.nftSheetImage}
                        fallback={
                          <View style={[styles.nftSheetImage, { justifyContent: 'center', alignItems: 'center' }]}>
                            <Ionicons name="images-outline" size={24} color={colors.textTertiary} />
                          </View>
                        }
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.nftSheetName} numberOfLines={1}>
                          {nftAction.name || col?.name || 'NFT'}
                        </Text>
                        <Text style={styles.nftSheetSub} numberOfLines={1}>#{nftAction.token_id}</Text>
                      </View>
                    </View>
                    <Pressable
                      style={({ pressed }) => [styles.nftSheetAction, pressed && { opacity: 0.7 }]}
                      onPress={() => {
                        const n = nftAction;
                        setNftAction(null);
                        // Only pass a short, remote image URL as a route param — a base64
                        // data: URI (some collections use one) can blow past Android's
                        // intent/URL size limits, so omit it and let the screen placeholder.
                        const img = col?.image;
                        const safeImg = img && !img.startsWith('data:') && img.length < 512 ? img : '';
                        router.push({
                          pathname: '/(tabs)/wallet/send-nft',
                          params: {
                            collectionId: n.collection_id,
                            tokenId: String(n.token_id),
                            name: n.name || col?.name || '',
                            image: safeImg,
                            collectionName: col?.name ?? '',
                          },
                        });
                      }}>
                      <Ionicons name="paper-plane-outline" size={18} color={colors.accent} />
                      <Text style={styles.nftSheetActionText}>{t('nsend_send')}</Text>
                    </Pressable>
                    <Pressable
                      style={({ pressed }) => [styles.nftSheetAction, pressed && { opacity: 0.7 }]}
                      onPress={() => {
                        const n = nftAction;
                        setNftAction(null);
                        router.push({
                          pathname: '/(tabs)/browser',
                          params: { url: `${network.web}/nfts/${n.collection_id}` },
                        });
                      }}>
                      <Ionicons name="open-outline" size={18} color={colors.textSecondary} />
                      <Text style={styles.nftSheetActionTextMuted}>{t('nsend_view_explorer')}</Text>
                    </Pressable>
                  </>
                );
              })()}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Recent activity */}
        <CollapsibleSection title={t('w_recent_activity')}>
        <Card style={styles.txCard}>
          {initialLoad ? (
            <SkeletonRows count={4} />
          ) : txs.length === 0 ? (
            <View style={styles.emptyTokens}>
              <Ionicons name="receipt-outline" size={24} color={colors.textTertiary} />
              <Text style={styles.mutedText}>{t('w_no_transactions')}</Text>
            </View>
          ) : (
            txs.map((tx, i) => {
              const from = String(tx.from ?? '');
              const to = String(tx.to ?? '');
              const pk = wallet.publicKey.toLowerCase();
              const isSend = from.toLowerCase() === pk;
              const counterparty = isSend ? to : from;
              const rawAmt = Number(tx.amount ?? 0);
              const sym = String(tx.token ?? 'XRGE');
              const amt = l1ToHuman(sym, rawAmt);
              const txType = String(tx.txType ?? '');
              const txId = String(tx.txId ?? '');

              const isFaucet = txType.includes('faucet') || tx.faucet != null;
              const isSwap = txType === 'swap' || txType.includes('swap') || (tx.tokenIn != null && tx.tokenOut != null);
              const isDeploy = txType.includes('deploy') || txType.includes('create');

              let timeStr = '';
              const bt = tx.blockTime;
              if (bt && typeof bt === 'number') {
                try {
                  const d = new Date(bt > 1e12 ? bt : bt * 1000);
                  if (!isNaN(d.getTime())) {
                    const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
                    if (diffMin < 1) timeStr = t('w_just_now');
                    else if (diffMin < 60) timeStr = `${diffMin}${t('w_min_ago')}`;
                    else if (diffMin < 1440) timeStr = `${Math.floor(diffMin / 60)}${t('w_hour_ago')}`;
                    else
                      timeStr = d.toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                      });
                  }
                } catch {
                  /* ignore */
                }
              }

              let label: string;
              let iconName: string;
              let iconColor: string;
              let iconBg: string;

              const isShield = txType === 'shield';
              const isUnshield = txType === 'unshield';

              if (isShield) {
                label = t('w_shield');
                iconName = 'shield-checkmark';
                iconColor = colors.accent;
                iconBg = 'rgba(31,224,197,0.1)';
              } else if (isUnshield) {
                label = t('w_unshield');
                iconName = 'shield-outline';
                iconColor = colors.success;
                iconBg = 'rgba(46,230,168,0.1)';
              } else if (isFaucet) {
                label = t('w_faucet');
                iconName = 'water';
                iconColor = colors.purple;
                iconBg = 'rgba(108,92,231,0.1)';
              } else if (isDeploy) {
                label = t('w_contract');
                iconName = 'code-slash';
                iconColor = colors.warning;
                iconBg = 'rgba(253,203,110,0.1)';
              } else if (isSwap) {
                const tIn = String(tx.tokenIn ?? '');
                const tOut = String(tx.tokenOut ?? '');
                label = tIn && tOut ? `${t('w_swap')} ${tIn} → ${tOut}` : t('w_swap');
                iconName = 'swap-horizontal';
                iconColor = '#E9A820';
                iconBg = 'rgba(233,168,32,0.1)';
              } else if (isSend) {
                label = t('w_sent');
                iconName = 'arrow-up-circle';
                iconColor = colors.error;
                iconBg = 'rgba(255,107,107,0.1)';
              } else {
                label = t('w_received');
                iconName = 'arrow-down-circle';
                iconColor = colors.success;
                iconBg = 'rgba(46,230,168,0.1)';
              }

              const isTxOpen = selectedTx === i;
              const blockH = tx.blockHeight ? String(tx.blockHeight) : null;
              const feeVal = tx.fee != null ? Number(tx.fee) : null;

              return (
                <View key={`${txId || 'tx'}-${i}`}>
                  <Pressable
                    onPress={() => setSelectedTx(isTxOpen ? null : i)}
                    style={({ pressed }) => [
                      styles.txRow,
                      !isTxOpen && i < txs.length - 1 && styles.txRowBorder,
                      pressed && { opacity: 0.7 },
                    ]}>
                    <View style={[styles.txIcon, { backgroundColor: iconBg }]}>
                      <Ionicons
                        name={iconName as 'arrow-up-circle'}
                        size={20}
                        color={iconColor}
                      />
                    </View>
                    <View style={styles.txInfo}>
                      <Text style={styles.txLabel}>{label}</Text>
                      {counterparty ? (
                        <Text style={styles.txAddr} numberOfLines={1}>
                          {counterparty.length > 16
                            ? `${counterparty.slice(0, 10)}…${counterparty.slice(-4)}`
                            : counterparty}
                        </Text>
                      ) : txId ? (
                        <Text style={styles.txAddr} numberOfLines={1}>
                          {txId.slice(0, 14)}…
                        </Text>
                      ) : null}
                    </View>
                    <View style={styles.txRight}>
                      {amt > 0 ? (
                        <Text
                          style={[
                            styles.txAmount,
                            isSend && !isFaucet ? styles.txAmountSend : styles.txAmountRecv,
                          ]}>
                          {isSend && !isFaucet ? '−' : '+'}
                          {formatL1Human(sym, amt)} {sym}
                        </Text>
                      ) : (
                        <Text style={[styles.txAmount, { color: colors.textTertiary }]}>
                          {txType || '—'}
                        </Text>
                      )}
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        {timeStr ? <Text style={styles.txTime}>{timeStr}</Text> : null}
                        <Ionicons
                          name={isTxOpen ? 'chevron-up' : 'chevron-down'}
                          size={12}
                          color={colors.textTertiary}
                        />
                      </View>
                    </View>
                  </Pressable>
                  {isTxOpen && (
                    <View style={styles.txDetail}>
                      <View style={styles.txDetailRow}>
                        <Text style={styles.txDetailLabel}>{t('w_type')}</Text>
                        <Text style={styles.txDetailValue}>{txType || label}</Text>
                      </View>
                      {amt > 0 && (
                        <View style={styles.txDetailRow}>
                          <Text style={styles.txDetailLabel}>{t('w_amount')}</Text>
                          <Text style={styles.txDetailValue}>
                            {formatL1Human(sym, amt)} {sym}
                          </Text>
                        </View>
                      )}
                      {feeVal != null && feeVal > 0 && (
                        <View style={styles.txDetailRow}>
                          <Text style={styles.txDetailLabel}>{t('w_fee')}</Text>
                          <Text style={styles.txDetailValue}>{formatXrge(feeVal)} XRGE</Text>
                        </View>
                      )}
                      {from ? (
                        <View style={styles.txDetailRow}>
                          <Text style={styles.txDetailLabel}>{t('w_from')}</Text>
                          <Text style={styles.txDetailValue} numberOfLines={1}>
                            {from.length > 20 ? `${from.slice(0, 12)}…${from.slice(-6)}` : from}
                          </Text>
                        </View>
                      ) : null}
                      {to ? (
                        <View style={styles.txDetailRow}>
                          <Text style={styles.txDetailLabel}>{t('w_to')}</Text>
                          <Text style={styles.txDetailValue} numberOfLines={1}>
                            {to.length > 20 ? `${to.slice(0, 12)}…${to.slice(-6)}` : to}
                          </Text>
                        </View>
                      ) : null}
                      {isSwap && tx.tokenIn != null && tx.tokenOut != null && (
                        <>
                          <View style={styles.txDetailRow}>
                            <Text style={styles.txDetailLabel}>{t('w_swap')}</Text>
                            <Text style={styles.txDetailValue}>
                              {String(tx.tokenIn)} → {String(tx.tokenOut)}
                            </Text>
                          </View>
                        </>
                      )}
                      {blockH && (
                        <View style={styles.txDetailRow}>
                          <Text style={styles.txDetailLabel}>{t('w_block')}</Text>
                          <Text style={styles.txDetailValue}>#{formatNumber(Number(blockH), 0)}</Text>
                        </View>
                      )}
                      {txId ? (
                        <View style={styles.txDetailRow}>
                          <Text style={styles.txDetailLabel}>{t('w_tx_hash')}</Text>
                          <Pressable
                            onPress={async () => {
                              await Clipboard.setStringAsync(txId);
                              showToast(t('w_tx_hash_copied'));
                            }}>
                            <Text style={[styles.txDetailValue, { color: colors.accent }]} numberOfLines={1}>
                              {txId.slice(0, 16)}… <Ionicons name="copy-outline" size={10} color={colors.accent} />
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}
                      <View style={styles.txDetailRow}>
                        <Text style={styles.txDetailLabel}>{t('w_network')}</Text>
                        <Text style={styles.txDetailValue}>RougeChain {network.label}</Text>
                      </View>
                    </View>
                  )}
                </View>
              );
            })
          )}
          {!initialLoad && txs.length > 0 && (
            <Pressable
              onPress={() =>
                router.push({
                  pathname: '/(tabs)/browser',
                  params: {
                    url: `${network.explorer}/address/${rougeAddr ?? wallet.publicKey}`,
                  },
                })
              }
              style={styles.viewMoreRow}>
              <Text style={styles.viewMoreText}>{t('w_view_more_activity')}</Text>
              <Ionicons name="open-outline" size={13} color={colors.accent} />
            </Pressable>
          )}
        </Card>
        </CollapsibleSection>

        {/* Price history. Headed "DEX Price" only where the exchange ships —
            on iOS the app surfaces no exchange, and a section labelled DEX on
            the wallet home is exactly what a reviewer scrolls past. The chart
            itself is unchanged: it is price information, not a trading UI. */}
        <CollapsibleSection
          title={EXCHANGE_FEATURES_ENABLED ? t('w_dex_price') : t('w_xrge_price')}
          defaultOpen={false}>
        <Card style={styles.chartCard}>
          {initialLoad ? (
            <Skeleton width="100%" height={140} radius={8} />
          ) : (
            <PriceChart
              points={prices}
              baseSymbol="XRGE"
              quoteSymbol={quoteSym || poolLabel}
              quoteIsUsd={['QUSDC', 'XUSD', 'USDC'].includes(quoteSym.toUpperCase())}
              stats={poolStats}
            />
          )}
        </Card>
        </CollapsibleSection>

        {/* Security Status — matches reference */}
        <CollapsibleSection title={t('w_security')} defaultOpen={false}>
        <Card style={styles.infoCard}>
          <View style={styles.secRow}>
            <Ionicons name="shield-checkmark" size={18} color={colors.accent} />
            <View style={styles.secInfo}>
              <Text style={styles.secTitle}>{t('w_signatures')}</Text>
              <Text style={styles.secDetail}>{t('w_sig_detail')}</Text>
            </View>
          </View>
          <View style={styles.secRow}>
            <Ionicons name="lock-closed" size={18} color={colors.accent} />
            <View style={styles.secInfo}>
              <Text style={styles.secTitle}>{t('w_encryption')}</Text>
              <Text style={styles.secDetail}>ML-KEM-768 (FIPS 203) + AES-256-GCM</Text>
            </View>
          </View>
          <View style={styles.secRow}>
            <Ionicons name="finger-print" size={18} color={colors.accent} />
            <View style={styles.secInfo}>
              <Text style={styles.secTitle}>{t('w_key_storage')}</Text>
              <Text style={styles.secDetail}>
                {Platform.OS === 'web' ? t('w_browser_storage') : t('w_device_store')}
              </Text>
            </View>
          </View>
          <View style={[styles.secRow, { borderBottomWidth: 0 }]}>
            <Ionicons name="desktop-outline" size={18} color={colors.accent} />
            <View style={styles.secInfo}>
              <Text style={styles.secTitle}>{t('w_signing')}</Text>
              <Text style={styles.secDetail}>{t('w_signing_detail')}</Text>
            </View>
          </View>
        </Card>
        </CollapsibleSection>

        {/* Extension promo — matches reference */}
        <Pressable
          onPress={() => void Linking.openURL(CHROME_STORE_URL)}
          style={({ pressed }) => [styles.extPromo, pressed && { opacity: 0.85 }]}>
          <View style={styles.extIcon}>
            <Ionicons name="extension-puzzle" size={22} color={colors.accent} />
          </View>
          <View style={styles.extInfo}>
            <Text style={styles.extTitle}>{t('w_ext_title')}</Text>
            <Text style={styles.extSub}>Chrome · Edge · Brave · Firefox · Arc · Opera</Text>
          </View>
          <Ionicons name="open-outline" size={16} color={colors.textTertiary} />
        </Pressable>
        </>
        )}

        <View style={{ height: spacing.xxl }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  noWallet: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  noWalletIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.accentDim,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  noWalletTitle: {
    color: colors.text,
    fontSize: fontSize.xl,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: spacing.xs,
  },
  noWalletSub: {
    color: colors.textSecondary,
    fontSize: fontSize.sm,
    lineHeight: 22,
    textAlign: 'center',
    maxWidth: 340,
    marginBottom: spacing.xl,
  },
  noWalletBtns: { width: '100%', maxWidth: 340, gap: spacing.sm },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  screenTitle: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandSubRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  mascot: { width: 32, height: 32, borderRadius: 16 },
  screenSub: { color: colors.textSecondary, fontSize: 12, marginTop: 1 },
  iconBtn: { padding: spacing.sm },
  scroll: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },

  toast: {
    position: 'absolute',
    top: 8,
    left: spacing.lg,
    right: spacing.lg,
    zIndex: 100,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: radius.md,
  },
  toastSuccess: { backgroundColor: colors.success },
  toastError: { backgroundColor: colors.error },
  toastText: { color: '#fff', fontWeight: '600', fontSize: 14, flex: 1 },

  hero: {
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  heroInfo: { flex: 1 },
  pillRow: { flexDirection: 'row', gap: 6, marginBottom: 8 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  netDot: { width: 6, height: 6, borderRadius: 3 },
  pillLabel: { color: colors.textTertiary, fontSize: 10, fontWeight: '700' },
  pillAccent: { backgroundColor: colors.accentDim },
  pillAccentLabel: { color: colors.accent, fontSize: 10, fontWeight: '700' },
  balRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  balNum: {
    color: colors.text,
    fontSize: fontSize.hero,
    fontWeight: '800',
    letterSpacing: -1,
    // Shrink to fit so a huge balance scales down instead of pushing XRGE off
    // the card edge; XRGE never shrinks and stays pinned beside it.
    flexShrink: 1,
  },
  balSym: { color: colors.accent, fontSize: fontSize.md, fontWeight: '700', flexShrink: 0 },
  balUsd: { color: colors.textSecondary, fontSize: 13, fontWeight: '600', marginTop: 2 },
  feeHint: { color: colors.textTertiary, fontSize: 11, marginTop: 4 },
  shieldedRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  shieldedText: { color: colors.accent, fontSize: 11, fontWeight: '600' },
  addrRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  addrText: {
    flex: 1,
    color: colors.textTertiary,
    fontSize: 12,
    fontFamily: 'SpaceMono',
  },
  copiedTag: { color: colors.accent, fontSize: 11, fontWeight: '600' },

  section: {
    color: colors.textTertiary,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
  },

  actionGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: spacing.lg,
  },
  actionCell: {
    width: '31%',
    flexGrow: 1,
    alignItems: 'center',
    paddingVertical: 14,
    gap: 6,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: {
    color: colors.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },

  infoCard: { marginBottom: spacing.md },
  infoSubCard: {
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  infoSubLabel: { color: colors.textTertiary, fontSize: 10, marginBottom: 2 },
  infoSubValue: { color: colors.text, fontSize: 12, fontWeight: '600' },
  infoSubHint: { color: colors.textTertiary, fontSize: 10, marginTop: 4 },
  infoGrid: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: spacing.md,
  },
  infoGridCell: {
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.02)',
    borderRadius: radius.sm,
    padding: spacing.sm,
  },
  infoStatLabel: { color: colors.textTertiary, fontSize: 10 },
  infoStatValue: { color: colors.text, fontSize: 12, fontWeight: '600', marginTop: 2 },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
  },
  infoRowLabel: { color: colors.textTertiary, fontSize: 12 },
  infoRowValue: { color: colors.text, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  supplyBarBg: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surface,
    marginTop: spacing.sm,
    overflow: 'hidden',
  },
  supplyBarFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  supplyPct: {
    color: colors.textTertiary,
    fontSize: 10,
    textAlign: 'center',
    marginTop: 4,
  },

  chartCard: { marginBottom: spacing.md, paddingVertical: spacing.sm },
  emptyTokens: { alignItems: 'center', paddingVertical: spacing.md, gap: spacing.sm },
  nftGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  nftCard: {
    width: '31%',
    flexGrow: 1,
    maxWidth: '48%',
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    padding: 8,
  },
  nftImage: { width: '100%', aspectRatio: 1, borderRadius: radius.sm, backgroundColor: colors.bg },
  nftImagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  nftName: { color: colors.text, fontSize: 13, fontWeight: '600', marginTop: 8 },
  nftId: { color: colors.textTertiary, fontSize: 11, marginTop: 2 },
  nftSheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
  nftSheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
    paddingHorizontal: spacing.lg,
  },
  nftSheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: spacing.md },
  nftSheetImage: { width: 48, height: 48, borderRadius: radius.sm, backgroundColor: colors.bg },
  nftSheetName: { color: colors.text, fontSize: 15, fontWeight: '700' },
  nftSheetSub: { color: colors.textTertiary, fontSize: 12, marginTop: 2 },
  nftSheetAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
  },
  nftSheetActionText: { color: colors.accent, fontSize: 15, fontWeight: '700' },
  nftSheetActionTextMuted: { color: colors.textSecondary, fontSize: 15, fontWeight: '600' },
  mutedText: {
    color: colors.textSecondary,
    textAlign: 'center',
    fontSize: 13,
    lineHeight: 19,
  },
  tokenRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  tokenLeft: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  tokenDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.accent,
    opacity: 0.7,
  },
  tokenSym: { color: colors.text, fontWeight: '700', fontSize: 15 },
  tokenAmt: { color: colors.textSecondary, fontWeight: '600', fontSize: 15 },
  tokenUsd: { color: colors.textTertiary, fontWeight: '500', fontSize: 12, marginTop: 1 },
  tokenDetail: {
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    marginBottom: spacing.sm,
    gap: 6,
  },
  tokenDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  tokenDetailLabel: { color: colors.textTertiary, fontSize: 11 },
  tokenDetailValue: { color: colors.text, fontSize: 11, fontWeight: '600', fontFamily: 'SpaceMono' },
  tokenDetailLink: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 4,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(31,224,197,0.08)',
  },
  tokenDetailLinkText: { color: colors.accent, fontSize: 11, fontWeight: '600' },

  txDetail: {
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.sm,
    marginBottom: spacing.sm,
    gap: 6,
  },
  txDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  txDetailLabel: { color: colors.textTertiary, fontSize: 11 },
  txDetailValue: { color: colors.text, fontSize: 11, fontWeight: '600', fontFamily: 'SpaceMono', maxWidth: '60%' },

  txCard: { marginBottom: spacing.md },
  viewMoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: spacing.md,
    marginTop: 2,
  },
  viewMoreText: { color: colors.accent, fontSize: 13, fontWeight: '700' },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    gap: spacing.sm,
  },
  txRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  txIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  txInfo: { flex: 1 },
  txLabel: { color: colors.text, fontWeight: '600', fontSize: 14 },
  txAddr: {
    color: colors.textTertiary,
    fontSize: 11,
    fontFamily: 'SpaceMono',
    marginTop: 2,
  },
  txRight: { alignItems: 'flex-end' },
  txAmount: { fontWeight: '700', fontSize: 14 },
  txAmountSend: { color: colors.error },
  txAmountRecv: { color: colors.success },
  txTime: { color: colors.textTertiary, fontSize: 11, marginTop: 2 },

  secRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  secInfo: { flex: 1 },
  secTitle: { color: colors.text, fontSize: 13, fontWeight: '600' },
  secDetail: { color: colors.textTertiary, fontSize: 11, marginTop: 2, lineHeight: 16 },

  extPromo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    marginTop: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'rgba(31,224,197,0.2)',
  },
  extIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: 'rgba(31,224,197,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  extInfo: { flex: 1 },
  extTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
  extSub: { color: colors.textTertiary, fontSize: 11, marginTop: 2 },
});
