import { requireNativeModule } from 'expo';

/**
 * The web view's cookies. Pages sign in with an HttpOnly cookie, which neither a script nor
 * react-native-webview can take away, so removing a computer needs this.
 */
const native = requireNativeModule<{ clear(url: string): Promise<void> }>('SessionCookies');

/** Sign out of a computer: forget the cookies its address left in the web view. */
export const clearCookies = (origin: string) => native.clear(origin);
