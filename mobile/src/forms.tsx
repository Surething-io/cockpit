import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Field, Header, Notice, useColors } from './controls';
import { CameraOff, ChevronRight, QrCode } from './icons';
import { readLink, type Machine } from './machines';
import { t, type StringKey } from './strings';
import { text } from './theme';

/** Resolves to what went wrong, or null once the computer is in front. */
export type Connect = (link: string, name: string) => Promise<StringKey | null>;
const ON_FIELD: StringKey[] = ['linkInvalid', 'linkTaken'];

export function FirstStart({ onScan, onPaste }: { onScan: () => void; onPaste: () => void }) {
  const c = useColors();
  return (
    <View style={styles.start}>
      <Text accessibilityRole="header" style={[text.heading, { color: c.foreground }]}>{t('startTitle')}</Text>
      <Text style={[text.body, { color: c.muted }]}>{t('startBody')}</Text>
      <Button variant="primary" icon={QrCode} label={t('scan')} onPress={onScan} />
      <Button variant="text" label={t('pasteLink')} onPress={onPaste} />
    </View>
  );
}

/** Adds a computer, or gives `machine` a new link. Starts with what a scan could not connect to. */
export function LinkForm({ machine, tried, connect, onBack, onScan }: { machine?: Machine; tried?: { link: string; error: StringKey }; connect: Connect; onBack: () => void; onScan: () => void }) {
  const c = useColors();
  const [link, setLink] = useState(tried?.link ?? '');
  const [name, setName] = useState('');
  const [error, setError] = useState<StringKey | null>(tried?.error ?? null);
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (pending) return;
    setError(null);
    setPending(true);
    const problem = await connect(link, name);
    setPending(false);
    setError(problem);
  };
  const action = t(machine ? 'newLink' : 'addComputer');
  const onField = error !== null && ON_FIELD.includes(error);
  return (
    <>
      <Header title={machine ? t('newLinkFor', { name: machine.name }) : t('addComputer')} onBack={onBack} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        <Pressable accessibilityRole="button" disabled={pending} onPress={onScan} style={({ pressed }) => [styles.scanCard, { borderColor: c.border, backgroundColor: pressed ? c.pressed : c.card }]}>
          <QrCode size={22} color={c.brand} />
          <View style={styles.grow}>
            <Text style={[text.body, styles.medium, { color: c.foreground }]}>{t('scan')}</Text>
            <Text style={[text.caption, { color: c.muted }]}>{t('scanWhere')}</Text>
          </View>
          <ChevronRight size={18} color={c.muted} />
        </Pressable>
        {error && !onField && (
          <View accessibilityRole="alert" style={[styles.failure, { borderColor: c.errorLine, backgroundColor: c.errorWash }]}>
            <Text style={[text.body, { color: c.foreground }]}>{t(error)}</Text>
          </View>
        )}
        <Field label={t('linkLabel')} hint={t('linkHint')} error={onField ? t(error) : undefined} value={link} onChangeText={(next) => { setLink(next); if (onField) setError(null); }}
          editable={!pending} placeholder="https://…/m?token=…" autoCapitalize="none" autoComplete="off" keyboardType="url" returnKeyType="go" onSubmitEditing={() => void submit()} />
        {!machine && <Field label={t('nameOptional')} hint={t('nameHint')} value={name} onChangeText={setName} editable={!pending} maxLength={60} returnKeyType="go" onSubmitEditing={() => void submit()} />}
        <Button variant="primary" label={pending ? t('connecting') : action} pending={pending} onPress={() => void submit()} />
      </ScrollView>
    </>
  );
}

export function RenameForm({ machine, onBack, onSave }: { machine: Machine; onBack: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(machine.name);
  const [empty, setEmpty] = useState(false);
  const submit = () => (name.trim() ? onSave(name.trim()) : setEmpty(true));
  return (
    <>
      <Header title={t('renameTitle')} onBack={onBack} />
      <View style={styles.form}>
        <Field autoFocus label={t('nameLabel')} hint={t('renameHint')} error={empty ? t('nameEmpty') : undefined} value={name} maxLength={60}
          onChangeText={(next) => { setName(next); setEmpty(false); }} returnKeyType="done" onSubmitEditing={submit} />
        <Button variant="primary" label={t('saveName')} onPress={submit} />
      </View>
    </>
  );
}

export function Scan({ connect, onBack, onFailed }: { connect: Connect; onBack: () => void; onFailed: (link: string, error: StringKey) => void }) {
  const c = useColors();
  const [permission, ask] = useCameraPermissions();
  const [state, setState] = useState<'looking' | 'other' | 'connecting'>('looking');
  const taken = useRef(false); // the camera reports the same code many times a second
  const asked = useRef(false);
  useEffect(() => {
    if (!permission || permission.granted || asked.current) return;
    asked.current = true;
    void ask();
  }, [permission, ask]);

  const found = async (data: string) => {
    if (taken.current) return;
    if (!readLink(data)) { setState('other'); return; }
    taken.current = true;
    setState('connecting');
    const error = await connect(data, '');
    if (error) onFailed(data, error);
  };
  const denied = permission && !permission.granted && !permission.canAskAgain;
  return (
    <>
      <Header title={t('scan')} onBack={onBack} />
      {denied ? (
        <Notice icon={CameraOff} title={t('cameraOffTitle')} body={t('cameraOffBody')}>
          <Button label={t('openSettings')} onPress={() => void Linking.openSettings()} />
          <Button label={t('pasteInstead')} onPress={onBack} />
        </Notice>
      ) : (
        <View style={[styles.grow, { backgroundColor: c.background }]}>
          {permission?.granted && <CameraView style={styles.grow} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => void found(data)} />}
          <Text accessibilityLiveRegion="polite" style={[text.body, styles.scanHint, { color: c.foreground, backgroundColor: c.card }]}>
            {t(state === 'connecting' ? 'connecting' : state === 'other' ? 'scanOther' : 'scanHint')}
          </Text>
          {permission && !permission.granted && <Button variant="text" label={t('pasteInstead')} onPress={onBack} />}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1 },
  medium: { fontWeight: '500' },
  start: { flex: 1, justifyContent: 'center', gap: 16, padding: 24 },
  form: { gap: 18, padding: 16 },
  scanCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderWidth: 1, borderRadius: 8 },
  failure: { padding: 12, borderWidth: 1, borderRadius: 6 },
  scanHint: { padding: 20, textAlign: 'center' },
});
