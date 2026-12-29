import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import {
  Animated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fontSize, radius, spacing } from '@/constants/theme';
import { getMod, type Mod } from '@/lib/mods';
import { useModsStore } from '@/stores/mods';

/**
 * A slide-in drawer of pinned mods, anchored to the right edge — the same
 * mental model as the browser's Opera-GX web panels, extended app-wide. Tapping
 * a mod opens it full-screen; "Manage mods" opens the pin/reorder screen. This
 * is the mods customization surface, so it never has to compete with the 5-tab
 * bottom bar for space.
 */
export function ModsSidebar({
  visible,
  onClose,
  onOpenMod,
  onManage,
}: {
  visible: boolean;
  onClose: () => void;
  onOpenMod: (mod: Mod) => void;
  onManage: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const panelW = Math.min(320, Math.round(width * 0.82));
  const mods = useModsStore((s) => s.enabledIds)
    .map((id) => getMod(id))
    .filter((m): m is Mod => !!m);

  const tx = useRef(new Animated.Value(panelW)).current;
  const fade = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      Animated.parallel([
        Animated.timing(tx, { toValue: 0, duration: 220, useNativeDriver: true }),
        Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }),
      ]).start();
    } else {
      tx.setValue(panelW);
      fade.setValue(0);
    }
  }, [visible, panelW, tx, fade]);

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.root}>
        <Animated.View style={[styles.backdrop, { opacity: fade }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>

        <Animated.View
          style={[
            styles.panel,
            {
              width: panelW,
              paddingTop: insets.top + spacing.md,
              paddingBottom: insets.bottom + spacing.md,
              transform: [{ translateX: tx }],
            },
          ]}
        >
          <View style={styles.header}>
            <Text style={styles.title}>Mods</Text>
            <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingVertical: spacing.sm }}
            showsVerticalScrollIndicator={false}
          >
            {mods.length === 0 ? (
              <View style={styles.empty}>
                <Ionicons name="apps-outline" size={28} color={colors.textTertiary} />
                <Text style={styles.emptyText}>No mods pinned yet.</Text>
              </View>
            ) : (
              mods.map((mod) => (
                <Pressable
                  key={mod.id}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  onPress={() => onOpenMod(mod)}
                >
                  <View style={[styles.icon, !mod.logo && { backgroundColor: (mod.tint ?? colors.accent) + '22' }]}>
                    {mod.logo ? (
                      <Image source={mod.logo} style={styles.logo} resizeMode="cover" />
                    ) : (
                      <Ionicons name={mod.icon as any} size={20} color={mod.tint ?? colors.accent} />
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowName} numberOfLines={1}>
                      {mod.name}
                    </Text>
                    <Text style={styles.rowTag} numberOfLines={1}>
                      {mod.tagline}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
                </Pressable>
              ))
            )}
          </ScrollView>

          <Pressable
            style={({ pressed }) => [styles.manage, pressed && styles.rowPressed]}
            onPress={onManage}
          >
            <Ionicons name="options-outline" size={18} color={colors.accent} />
            <Text style={styles.manageText}>Manage mods</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
  panel: {
    backgroundColor: colors.chrome,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  title: { color: colors.text, fontSize: fontSize.xl, fontWeight: '700' },
  closeBtn: { padding: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
  },
  rowPressed: { backgroundColor: colors.input },
  icon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logo: { width: 40, height: 40, borderRadius: radius.md },
  rowName: { color: colors.text, fontSize: fontSize.md, fontWeight: '600' },
  rowTag: { color: colors.textSecondary, fontSize: fontSize.xs, marginTop: 1 },
  empty: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
  emptyText: { color: colors.textTertiary, fontSize: fontSize.sm },
  manage: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm + 2,
    marginTop: spacing.xs,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  manageText: { color: colors.accent, fontSize: fontSize.md, fontWeight: '600' },
});
