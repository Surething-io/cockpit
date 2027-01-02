const { withMainActivity } = require('expo/config-plugins');

/**
 * Keep window insets from reaching the web view. The app already stays clear of the system bars
 * and the keyboard; a recent Android WebView also reports them to the page as
 * `env(safe-area-inset-*)`, and older ones do not, so the page would leave the room twice on some
 * phones only. React Native and safe-area-context read the root insets, which this leaves alone.
 */
module.exports = (config) => withMainActivity(config, (result) => {
  const source = result.modResults.contents;
  const call = 'super.onCreate(null)';
  if (!source.includes(call)) throw new Error('withConsumedInsets: MainActivity.onCreate has changed');
  // prebuild without --clean runs over its own output.
  if (!source.includes('setOnApplyWindowInsetsListener')) {
    result.modResults.contents = source.replace(call, `${call}
    androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { _, _ ->
      androidx.core.view.WindowInsetsCompat.CONSUMED
    }`);
  }
  return result;
});
