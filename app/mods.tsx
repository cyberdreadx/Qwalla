import { Ionicons } from '@expo/vector-icons';
import { router, Stack } from 'expo-router';
import {
  Image,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fontSize, radius, spacing } from '@/constants/theme';
import { AVAILABLE_MODS } from '@/lib/mods';
import { useModsStore } from '@/stores/mods';

/**
 * Mods manager — pin/unpin mods and reorder the pinned ones. The pinned set and
 * its order drive the Mods sidebar. First-party registry only (lib/mods.ts), so
 * there is no "add a URL" field by design.
 */
export default function ModsManager() {
  const insets = useSafeAreaInsets();
  const enabledIds = useModsStore((s) => s.enabledIds);
  const setEnabled = useModsStore((s) => s.setEnabled);
  const move = useModsStore((s) => s.move);

  return (
    <View style={styles.container}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={8} style={styles.hBtn}>
          <Ionicons name="chevron-back" size={26} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.hTitle}>Mods</Text>
        <View style={styles.hBtn} />
      </View>

      <ScrollView contentContainerStyle={{ padding: spacing.md, paddingBottom: insets.bottom + spacing.xl }}>
        <Text style={styles.intro}>
          Mods are built-in apps that open full-screen with your wallet connected. Pin the ones you
          use — pinned mods show up in the mods sidebar.
        </Text>

        {AVAILABLE_MODS.map((mod) => {
          const pinned = enabledIds.includes(mod.id);
          const pos = enabledIds.indexOf(mod.id);
          const tint = mod.tint ?? colors.accent;
          return (
            <View key={mod.id} style={styles.card}>
              <View style={[styles.icon, !mod.logo && { backgroundColor: tint + '22' }]}>
                {mod.logo ? (
                  <Image source={mod.logo} style={styles.logo} resizeMode="cover" />
                ) : (
                  <Ionicons name={mod.icon as any} size={22} color={tint} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.name}>{mod.name}</Text>
                <Text style={styles.tag} numberOfLines={2}>
                  {mod.tagline}
                </Text>
                {pinned && (
                  <View style={styles.actions}>
                    <TouchableOpacity
                      onPress={() => router.push({ pathname: '/mod/[id]', params: { id: mod.id } })}
                      style={styles.openBtn}
                    >
                      <Ionicons name="open-outline" size={14} color={colors.accent} />
                      <Text style={styles.openText}>Open</Text>
                    </TouchableOpacity>
                    <View style={{ flex: 1 }} />
                    <TouchableOpacity
                      onPress={() => void move(mod.id, -1)}
                      disabled={pos <= 0}
                      hitSlop={6}
                      style={styles.orderBtn}
                    >
                      <Ionicons
                        name="arrow-up"
                        size={18}
                        color={pos <= 0 ? colors.textTertiary : colors.textSecondary}
                      />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => void move(mod.id, 1)}
                      disabled={pos < 0 || pos >= enabledIds.length - 1}
                      hitSlop={6}
                      style={styles.orderBtn}
                    >
                      <Ionicons
                        name="arrow-down"
                        size={18}
                        color={
                          pos < 0 || pos >= enabledIds.length - 1
                            ? colors.textTertiary
                            : colors.textSecondary
                        }
                      />
                    </TouchableOpacity>
                  </View>
                )}
              </View>
              <Switch
                value={pinned}
                onValueChange={(v) => void setEnabled(mod.id, v)}
                trackColor={{ false: colors.input, true: colors.accentMid }}
                thumbColor={pinned ? colors.accent : colors.textTertiary}
              />
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
    backgroundColor: colors.chrome,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  hBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  hTitle: { color: colors.text, fontSize: fontSize.lg, fontWeight: '700' },
  intro: { color: colors.textSecondary, fontSize: fontSize.sm, lineHeight: 19, marginBottom: spacing.md },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  icon: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  logo: { width: 44, height: 44, borderRadius: radius.md },
  name: { color: colors.text, fontSize: fontSize.md, fontWeight: '600' },
  tag: { color: colors.textSecondary, fontSize: fontSize.xs, marginTop: 2 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm },
  openBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  openText: { color: colors.accent, fontSize: fontSize.xs, fontWeight: '600' },
  orderBtn: { padding: 4 },
});
