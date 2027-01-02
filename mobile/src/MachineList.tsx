import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Header, IconButton, useColors, type Icon } from './controls';
import { ArrowDown, ArrowUp, ChevronDown, Download, Ellipsis, KeyRound, Link2, Pencil, Plus, Trash2, WifiOff } from './icons';
import { initialsOf, type Machine, type Status } from './machines';
import { t } from './strings';
import { text } from './theme';
import type { Update } from './useUpdate';

/** Which computer this is, and the way to the others. The dot: another one has something to look at. */
export function MachineBar({ machine, newsElsewhere, onPress }: { machine: Machine; newsElsewhere: number; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={{ top: 8 }}
      accessibilityLabel={`${t('switchComputer')}: ${machine.name}${newsElsewhere ? `, ${t('newsElsewhere', { count: newsElsewhere })}` : ''}`}
      style={({ pressed }) => [styles.bar, { borderColor: c.border, backgroundColor: pressed ? c.pressed : c.card }]}>
      <Text numberOfLines={1} style={[text.caption, styles.barName, { color: c.foreground }]}>{machine.name}</Text>
      <ChevronDown size={14} color={c.muted} />
      {newsElsewhere > 0 && <View style={[styles.dot, { backgroundColor: c.running }]} />}
    </Pressable>
  );
}

function describe({ reach, news, running }: Status): string {
  if (reach === 'offline') return t('offline');
  if (reach === 'signin') return t('needsLink');
  return [news > 0 && t('news', { count: news }), running > 0 && t('running', { count: running })].filter(Boolean).join(' · ') || t('online');
}

interface ListProps {
  update: Update;
  machines: Machine[];
  activeId: string | null;
  statusOf: (id: string) => Status;
  onOpen: (id: string) => void;
  onAdd: () => void;
  onMore: (id: string) => void;
}

export function MachineList({ update, machines, activeId, statusOf, onOpen, onAdd, onMore }: ListProps) {
  const c = useColors();
  return (
    <>
      <Header title={t('computers')}><IconButton label={t('addComputer')} icon={Plus} onPress={onAdd} /></Header>
      <ScrollView style={styles.grow}>
        {machines.map((m) => {
          const status = statusOf(m.id);
          const current = m.id === activeId;
          const busy = status.running > 0;
          const Mark = status.reach === 'offline' ? WifiOff : status.reach === 'signin' ? KeyRound : null;
          return (
            <View key={m.id} style={[styles.row, { borderColor: c.border }]}>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: current }} accessibilityLabel={`${m.name}, ${describe(status)}`} onPress={() => onOpen(m.id)}
                style={({ pressed }) => [styles.machine, pressed && { backgroundColor: c.pressed }]}>
                <View style={[styles.square, { backgroundColor: busy ? c.runningWash : current ? c.brandWash : c.accent, borderColor: busy ? c.running : 'transparent', opacity: status.reach === 'online' ? 1 : 0.6 }]}>
                  <Text style={[text.caption, styles.medium, { color: busy ? c.running : current ? c.brand : c.muted }]}>{initialsOf(m.name)}</Text>
                </View>
                <View style={styles.grow}>
                  <Text numberOfLines={1} style={[text.title, current && styles.medium, { color: current ? c.brand : c.foreground }]}>{m.name}</Text>
                  <Text numberOfLines={1} style={[text.caption, { color: c.muted }]}>{describe(status)}</Text>
                </View>
                {Mark && <Mark size={18} color={c.muted} />}
                {status.news > 0 && <Text style={[text.caption, styles.news, { color: c.running, backgroundColor: c.runningWash }]}>{status.news > 99 ? '99+' : status.news}</Text>}
              </Pressable>
              <IconButton label={`${t('more')}: ${m.name}`} icon={Ellipsis} onPress={() => onMore(m.id)} />
            </View>
          );
        })}
      </ScrollView>
      <Version {...update} />
    </>
  );
}

const SAID = { pending: 'updateChecking', latest: 'updateNone', failed: 'updateFailed' } as const;

/** The app's own version; a tap asks for a newer one. With one there, a tap downloads it. */
function Version({ version, newer, state, check }: Update) {
  const c = useColors();
  if (newer) {
    return (
      <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(newer.url).catch(() => {})}
        style={({ pressed }) => [styles.newer, { borderColor: c.border, backgroundColor: pressed ? c.pressed : c.card }]}>
        <Download size={18} color={c.brand} />
        <View style={styles.grow}>
          <Text style={[text.body, styles.medium, { color: c.brand }]}>{t('updateDownload', { version: newer.version })}</Text>
          <Text style={[text.caption, { color: c.muted }]}>{t('updateHow', { version })}</Text>
        </View>
      </Pressable>
    );
  }
  const line = <Text accessibilityLiveRegion="polite" style={[text.caption, styles.centered, { color: c.muted }]}>{`OpenCockpit ${version}${state ? ` · ${t(SAID[state])}` : ''}`}</Text>;
  if (!check) return <View style={styles.version}>{line}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityHint={t('updateCheck')} disabled={state === 'pending'} onPress={check}
      style={({ pressed }) => [styles.version, pressed && { backgroundColor: c.pressed }]}>{line}</Pressable>
  );
}

interface MenuProps {
  machine: Machine;
  first: boolean;
  last: boolean;
  onClose: () => void;
  onRename: () => void;
  onNewLink: () => void;
  onMove: (by: 1 | -1) => void;
  onRemove: () => void;
}

export function MachineMenu({ machine, first, last, onClose, onRename, onNewLink, onMove, onRemove }: MenuProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets(); // it lies over the edge that the screens keep clear
  const item = (Mark: Icon, label: string, onPress: () => void, color = c.foreground) => (
    <Pressable accessibilityRole="menuitem" onPress={onPress} style={({ pressed }) => [styles.item, pressed && { backgroundColor: c.pressed }]}>
      <Mark size={18} color={color} />
      <Text style={[text.body, { color }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.overlay} accessibilityViewIsModal>
      <Pressable accessibilityRole="button" accessibilityLabel={t('closeMenu')} onPress={onClose} style={styles.scrim} />
      <View accessibilityRole="menu" style={[styles.sheet, { paddingBottom: bottom + 8, backgroundColor: c.popover, borderColor: c.border }]}>
        <Text numberOfLines={1} style={[text.title, styles.medium, styles.sheetTitle, { color: c.foreground }]}>{machine.name}</Text>
        {item(Pencil, t('rename'), onRename)}
        {item(Link2, t('newLink'), onNewLink)}
        {!first && item(ArrowUp, t('moveUp'), () => onMove(-1))}
        {!last && item(ArrowDown, t('moveDown'), () => onMove(1))}
        {item(Trash2, t('remove'), onRemove, c.error)}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  medium: { fontWeight: '500' },
  centered: { textAlign: 'center' },
  bar: { flexDirection: 'row', height: 32, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  barName: { flexShrink: 1, fontWeight: '500' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  machine: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingLeft: 16, paddingRight: 8 },
  square: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 8 },
  news: { minWidth: 22, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 11, overflow: 'hidden', textAlign: 'center', fontWeight: '500' },
  version: { minHeight: 46, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  newer: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  overlay: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: { borderTopWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 14, borderTopRightRadius: 14 },
  sheetTitle: { paddingHorizontal: 18, paddingVertical: 14 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 48, paddingHorizontal: 18 },
});
