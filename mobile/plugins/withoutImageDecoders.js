const { withGradleProperties } = require('expo/config-plugins');

/** The template adds GIF and WebP decoders for native images. This app has none: pictures are in the web view. */
module.exports = (config) => withGradleProperties(config, (c) => {
  for (const key of ['expo.gif.enabled', 'expo.webp.enabled']) {
    c.modResults = c.modResults.filter((p) => p.type !== 'property' || p.key !== key);
    c.modResults.push({ type: 'property', key, value: 'false' });
  }
  return c;
});
