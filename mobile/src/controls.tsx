import { createContext, useContext, useId, type ComponentType, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { ChevronLeft } from './icons';
import { t } from './strings';
import { COLORS, text, type Colors } from './theme';

export const ColorsContext = createContext<Colors>(COLORS.light);
export const useColors = () => useContext(ColorsContext);
export type Icon = ComponentType<{ size?: number; color?: string }>;

interface ButtonProps { label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'text'; icon?: Icon; pending?: boolean; disabled?: boolean }

export function Button({ label, onPress, variant = 'secondary', icon: Mark, pending = false, disabled = false }: ButtonProps) {
  const c = useColors();
  const color = variant === 'primary' ? c.onBrand : c.foreground;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ busy: pending, disabled }} disabled={pending || disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, {
        backgroundColor: variant === 'primary' ? c.brand : pressed ? c.pressed : 'transparent',
        borderColor: variant === 'secondary' ? c.input : 'transparent',
        opacity: disabled || (pressed && variant === 'primary') ? 0.6 : 1,
      }]}>
      {pending ? <ActivityIndicator size="small" color={color} /> : Mark && <Mark size={18} color={color} />}
      <Text style={[text.body, styles.medium, { color }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({ label, icon: Mark, onPress }: { label: string; icon: Icon; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: c.pressed }]}>
      <Mark size={22} color={c.muted} />
    </Pressable>
  );
}

export function Header({ title, onBack, children }: { title: string; onBack?: () => void; children?: ReactNode }) {
  const c = useColors();
  return (
    <View style={[styles.header, { backgroundColor: c.card, borderColor: c.border }]}>
      {onBack && <IconButton label={t('back')} icon={ChevronLeft} onPress={onBack} />}
      <Text accessibilityRole="header" numberOfLines={1} style={[text.title, styles.medium, styles.grow, !onBack && styles.headerStart, { color: c.foreground }]}>{title}</Text>
      {children}
    </View>
  );
}

export function Field({ label, hint, error, ...input }: { label: string; hint: string; error?: string } & TextInputProps) {
  const c = useColors();
  const id = useId();
  return (
    <View style={styles.field}>
      <Text nativeID={id} style={[text.caption, styles.medium, { color: c.foreground }]}>{label}</Text>
      <TextInput accessibilityLabel={label} accessibilityLabelledBy={id} accessibilityHint={error || hint} placeholderTextColor={c.muted} autoCorrect={false} {...input}
        style={[text.title, styles.input, { color: c.foreground, backgroundColor: c.card, borderColor: error ? c.error : c.input }]} />
      {error ? <Text accessibilityLiveRegion="polite" style={[text.caption, { color: c.error }]}>{error}</Text> : null}
      <Text style={[text.caption, { color: c.muted }]}>{hint}</Text>
    </View>
  );
}

/** Instead of content: what is the matter, and what can be done. */
export function Notice({ icon: Mark, title, body, note, children }: { icon: Icon; title: string; body: string; note?: string; children: ReactNode }) {
  const c = useColors();
  return (
    <View style={styles.notice}>
      <Mark size={28} color={c.muted} />
      <Text style={[text.title, styles.medium, styles.centered, { color: c.foreground }]}>{title}</Text>
      <Text style={[text.body, styles.centered, { color: c.muted }]}>{body}</Text>
      {note && <Text style={[text.caption, styles.centered, { color: c.muted }]}>{note}</Text>}
      <View style={styles.noticeActions}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  medium: { fontWeight: '500' },
  centered: { textAlign: 'center' },
  button: { flexDirection: 'row', gap: 8, minHeight: 46, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 8 },
  iconButton: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  header: { flexDirection: 'row', alignItems: 'center', height: 52, paddingHorizontal: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  headerStart: { paddingLeft: 12 },
  field: { gap: 6 },
  input: { minHeight: 46, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 10 },
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 28 },
  noticeActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 10 },
});
