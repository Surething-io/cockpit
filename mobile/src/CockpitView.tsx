import Constants from 'expo-constants';
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Button, Notice, useColors } from './controls';
import { KeyRound, WifiOff } from './icons';
import { hostOf, isDown, isOn, type Machine, type Reach, type Theme } from './machines';
import { t } from './strings';
import { text } from './theme';

/** Tells the bar above the page which theme the page has. One word, and nothing comes back. */
const REPORT_THEME = `(function () {
  var root = document.documentElement, last;
  function say() {
    var now = root.classList.contains('dark') ? 'dark' : 'light';
    if (now !== last) window.ReactNativeWebView.postMessage(last = now);
  }
  new MutationObserver(say).observe(root, { attributes: true, attributeFilter: ['class'] });
  say();
})(); true;`;

export interface CockpitHandle {
  /** System Back: false when the page has nothing to go back to. */
  goBack(): boolean;
}

interface Props {
  ref: Ref<CockpitHandle>;
  machine: Machine;
  token: string | null;
  reach: Reach;
  visible: boolean;
  /** The page did not load. */
  onFail: () => void;
  /** The computer does not accept the token. */
  onDenied: () => void;
  onRetry: () => Promise<void>;
  onNewLink: () => void;
  onTheme: (theme: Theme) => void;
}

/**
 * Keeps its content alive while it is not shown. Not with `display: none`, which takes the native
 * views out on iOS, where a web view then loses its page; and not collapsable for the same reason:
 * starting or ending to be flattened moves the views inside.
 */
export function Shown({ when, children }: { when: boolean; children: ReactNode }) {
  return (
    <View collapsable={false} style={[styles.fill, !when && styles.hidden]} pointerEvents={when ? 'auto' : 'none'}
      accessibilityElementsHidden={!when} importantForAccessibility={when ? 'auto' : 'no-hide-descendants'}>
      {children}
    </View>
  );
}

/**
 * The phone page of one computer, unchanged, and what shows in its place while it cannot be.
 * /m can preview any local HTML file, which then runs on the same origin, so the page gets no
 * access to the app: the one message taken from it is a word about its theme. Another web app
 * (`machine.url`) is shown the same way, and not even asked for that.
 */
export function CockpitView({ ref, machine, token, reach, visible, onFail, onDenied, onRetry, onNewLink, onTheme }: Props) {
  const c = useColors();
  const { origin, url: site } = machine;
  const view = useRef<WebView<object>>(null);
  const canGoBack = useRef(false);
  /** This web view got an error for the page. Android may say so before it says that loading began. */
  const broken = useRef(false);
  const [ready, setReady] = useState(false);
  /** The cookie of an earlier visit usually does; the token is only shown to a page that asks. */
  const [withToken, setWithToken] = useState(false);
  /** Bumped to load the page in a new web view. */
  const [life, setLife] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const restart = (showToken = false) => {
    broken.current = false;
    canGoBack.current = false;
    setReady(false);
    setWithToken(showToken);
    setLife((n) => n + 1);
  };
  const failed = () => { broken.current = true; setReady(false); onFail(); };

  useImperativeHandle(ref, () => ({
    goBack: () => {
      if (!ready || reach === 'signin' || !canGoBack.current) return false;
      view.current?.goBack();
      return true;
    },
  }), [ready, reach]);

  // It answers again: a page that never loaded gets another try. One that did reconnects by itself.
  const before = useRef(reach);
  useEffect(() => {
    if (before.current !== 'online' && reach === 'online' && (!ready || before.current === 'signin')) restart();
    before.current = reach;
  }, [reach, ready]);

  // Otherwise the keyboard stays, and types into a page nobody sees.
  useEffect(() => { if (!visible) view.current?.injectJavaScript('document.activeElement?.blur(); true;'); }, [visible]);

  const openOutside = (url: string) => { void Linking.openURL(url).catch(() => {}); };
  const away = reach === 'signin' || (reach === 'offline' && !ready);
  return (
    <Shown when={visible}>
      {!away && (
        // `object`: the library's default type argument turns every prop into `never`.
        <WebView<object>
          key={life}
          ref={view}
          source={{ uri: site ?? `${origin}/m${withToken && token ? `?token=${encodeURIComponent(token)}` : ''}` }}
          style={[styles.fill, { backgroundColor: c.card }]}
          // Tells this app apart in mobile-scroll-freezes.json.
          applicationNameForUserAgent={`OpenCockpitMobile/${Constants.expoConfig?.version}`}
          originWhitelist={['*']}
          setDisplayZoomControls={false}
          setSupportMultipleWindows
          allowsInlineMediaPlayback
          // Cockpit's page has its own horizontal swipes. On iOS another app has no other way back.
          allowsBackForwardNavigationGestures={site !== undefined}
          bounces={false}
          webviewDebuggingEnabled={__DEV__}
          injectedJavaScript={site ? undefined : REPORT_THEME}
          onMessage={site ? undefined : ({ nativeEvent: { data } }) => { if (data === 'light' || data === 'dark') onTheme(data); }}
          onNavigationStateChange={(state) => { canGoBack.current = state.canGoBack; }}
          onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
            if (isTopFrame === false || isOn(origin, url) || url.startsWith('about:') || url.startsWith('blob:')) return true;
            // It signs in on pages of other addresses and comes back.
            if (site && /^https?:/i.test(url)) return true;
            openOutside(url);
            return false;
          }}
          onOpenWindow={({ nativeEvent: { targetUrl } }) => {
            // A page of this computer needs the sign-in, which only this view has.
            if (isOn(origin, targetUrl)) view.current?.injectJavaScript(`location.assign(${JSON.stringify(targetUrl)}); true;`);
            else openOutside(targetUrl);
          }}
          onLoadEnd={() => { if (!broken.current) setReady(true); }}
          onError={failed}
          onHttpError={({ nativeEvent: { statusCode, url } }) => {
            if (site) { if (!ready && isOn(origin, url) && isDown(statusCode)) failed(); return; }
            if (!/^\/m([/?#]|$)/.test(url.slice(origin.length)) || !isOn(origin, url)) return;
            if (statusCode === 401 && token && !withToken) restart(true);
            else if (statusCode === 401 || statusCode === 429) { broken.current = true; onDenied(); }
            else if (statusCode >= 500) failed(); // also a tunnel in front of a Cockpit that is not there (502)
          }}
          onRenderProcessGone={() => restart()}
          onContentProcessDidTerminate={() => restart()}
        />
      )}
      {!away && !ready && (
        <View style={[styles.cover, { backgroundColor: c.card }]}>
          <ActivityIndicator color={c.brand} />
          <Text style={[text.body, { color: c.muted }]}>{t('connectingTo', { name: machine.name })}</Text>
        </View>
      )}
      {away && (reach === 'offline' ? (
        <Notice icon={WifiOff} title={t('offlineTitle', { name: machine.name })} body={t('offlineBody')} note={hostOf(machine)}>
          <Button variant="primary" label={t('retry')} pending={retrying} onPress={() => { setRetrying(true); void onRetry().finally(() => setRetrying(false)); }} />
          <Button label={t('newLink')} disabled={retrying} onPress={onNewLink} />
        </Notice>
      ) : (
        <Notice icon={KeyRound} title={t('signInTitle', { name: machine.name })} body={t('signInBody')} note={hostOf(machine)}>
          <Button variant="primary" label={t('newLink')} onPress={onNewLink} />
        </Notice>
      ))}
    </Shown>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { ...StyleSheet.absoluteFill, opacity: 0 },
  cover: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 12 },
});
