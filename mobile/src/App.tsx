import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, KeyboardAvoidingView, Platform, StyleSheet, useColorScheme } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CockpitView, Shown, type CockpitHandle } from './CockpitView';
import { ColorsContext } from './controls';
import { FirstStart, LinkForm, RenameForm, Scan, type Connect } from './forms';
import { MachineBar, MachineList, MachineMenu } from './MachineList';
import { t, type StringKey } from './strings';
import { COLORS } from './theme';
import { useMachines } from './useMachines';
import { useUpdate } from './useUpdate';

/** `id`: the computer it is about; for a link or a scan, none means a new one. */
type Screen =
  | { at: 'page' | 'list' }
  | { at: 'rename'; id: string }
  | { at: 'scan'; id?: string }
  | { at: 'link'; id?: string; tried?: { link: string; error: StringKey } };

/** Pages kept open, so that going back and forth does not load them again. Each is a whole web page in memory. */
const KEPT_PAGES = 3;

export function App() {
  const system = useColorScheme() === 'dark' ? 'dark' : 'light';
  const all = useMachines();
  const update = useUpdate();
  const { machines, activeId } = all;
  const active = machines.find((m) => m.id === activeId);
  const [screen, setScreen] = useState<Screen>({ at: 'page' });
  const [menuId, setMenuId] = useState<string | null>(null);
  const pages = useRef(new Map<string, CockpitHandle>());
  const [opened, setOpened] = useState<string[]>([]);
  if (activeId && opened[0] !== activeId) setOpened([activeId, ...opened.filter((id) => id !== activeId)].slice(0, KEPT_PAGES));

  const theme = active?.theme ?? system;
  const colors = COLORS[theme];
  const onPage = screen.at === 'page' && active !== undefined;
  const menu = machines.find((m) => m.id === menuId);
  const about = 'id' in screen ? machines.find((m) => m.id === screen.id) : undefined;

  const showList = () => { setScreen({ at: 'list' }); all.checkAll(); };
  const leaveForm = () => setScreen({ at: 'list' });
  const connectTo = (id?: string): Connect => async (link, name) => {
    const error = await all.connect(link, name, id);
    if (!error) setScreen({ at: 'page' });
    return error;
  };
  const askRemove = (id: string, name: string) => {
    setMenuId(null);
    Alert.alert(t('removeTitle', { name }), t('removeDetail'), [
      { text: t('cancel'), style: 'cancel' },
      { text: t('remove'), style: 'destructive', onPress: () => all.remove(id) },
    ], { cancelable: true });
  };

  /** System Back (Android). False leaves the app. */
  const back = useRef<() => boolean>(() => false);
  useEffect(() => {
    back.current = () => {
      if (menuId) setMenuId(null);
      else if (onPage) { if (!pages.current.get(active.id)?.goBack()) showList(); }
      else if (screen.at === 'scan') setScreen({ at: 'link', id: screen.id });
      else if (screen.at === 'link' || screen.at === 'rename') leaveForm();
      else return false;
      return true;
    };
  });
  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => back.current());
    return () => listener.remove();
  }, []);

  const front = () => {
    if (!all.ready || onPage) return null;
    if (screen.at === 'scan') {
      return <Scan connect={connectTo(screen.id)} onBack={() => setScreen({ at: 'link', id: screen.id })} onFailed={(link, error) => setScreen({ at: 'link', id: screen.id, tried: { link, error } })} />;
    }
    if (screen.at === 'link') {
      return <LinkForm machine={about} tried={screen.tried} connect={connectTo(screen.id)} onBack={leaveForm} onScan={() => setScreen({ at: 'scan', id: screen.id })} />;
    }
    if (screen.at === 'rename' && about) {
      return <RenameForm machine={about} onBack={leaveForm} onSave={(name) => { all.change(about.id, { name }); leaveForm(); }} />;
    }
    if (machines.length === 0) return <FirstStart onScan={() => setScreen({ at: 'scan' })} onPaste={() => setScreen({ at: 'link' })} />;
    return <MachineList update={update} machines={machines} activeId={activeId} statusOf={all.statusOf} onOpen={(id) => { all.select(id); setScreen({ at: 'page' }); }} onAdd={() => setScreen({ at: 'link' })} onMore={setMenuId} />;
  };

  return (
    <SafeAreaProvider>
      <ColorsContext value={colors}>
        <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
        <SafeAreaView style={[styles.fill, { backgroundColor: colors.card }]}>
          <KeyboardAvoidingView style={[styles.fill, { backgroundColor: colors.background }]} behavior="padding" enabled={Platform.OS === 'android' || !onPage}>
            {onPage && <MachineBar machine={active} newsElsewhere={machines.reduce((sum, m) => sum + (m.id === activeId ? 0 : all.statusOf(m.id).news), 0)} onPress={showList} />}
            {/* Stay open below the list and the forms. */}
            <Shown when={onPage}>
              {machines.filter((m) => opened.includes(m.id)).map((m) => (
                <CockpitView key={`${m.id}.${all.linkOf(m.id)}`} machine={m} token={all.tokenOf(m.id)} reach={all.statusOf(m.id).reach} visible={onPage && m.id === activeId}
                  ref={(handle) => { if (handle) pages.current.set(m.id, handle); else pages.current.delete(m.id); }}
                  onFail={() => all.fail(m.id)} onDenied={() => all.deny(m.id)} onRetry={() => all.check(m.id)}
                  onNewLink={() => setScreen({ at: 'link', id: m.id })}
                  onTheme={(next) => { if (m.theme !== next) all.change(m.id, { theme: next }); }} />
              ))}
            </Shown>
            {front()}
          </KeyboardAvoidingView>
          {menu && (
            <MachineMenu machine={menu} first={machines[0].id === menu.id} last={machines.at(-1)?.id === menu.id} onClose={() => setMenuId(null)}
              onRename={() => { setMenuId(null); setScreen({ at: 'rename', id: menu.id }); }}
              onNewLink={() => { setMenuId(null); setScreen({ at: 'link', id: menu.id }); }}
              onMove={(by) => all.move(menu.id, by)} onRemove={() => askRemove(menu.id, menu.name)} />
          )}
        </SafeAreaView>
      </ColorsContext>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
