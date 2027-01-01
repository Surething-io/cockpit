import { StyleSheet } from 'react-native';
import type { Theme } from './machines';

// Cockpit's own tokens (src/app/globals.css), copied as in desktop/src/launcher/theme.css.
const light = {
  background: '#ffffff', card: '#ffffff', popover: '#ffffff', foreground: '#1d2126', muted: '#60636c',
  accent: 'rgba(0, 0, 60, 0.063)', border: 'rgba(0, 0, 0, 0.12)', input: 'rgba(0, 0, 0, 0.16)', pressed: 'rgba(0, 0, 60, 0.09)',
  brand: '#3a7877', brandWash: 'rgba(58, 120, 119, 0.15)', onBrand: '#ffffff',
  running: '#a13812', runningWash: 'rgba(161, 56, 18, 0.15)',
  error: '#ce2c31', errorLine: 'rgba(229, 72, 77, 0.3)', errorWash: 'rgba(229, 72, 77, 0.1)',
};
export type Colors = typeof light;
const dark: Colors = {
  background: '#111113', card: '#1b1b1d', popover: '#1f1f23', foreground: '#c7cad1', muted: '#acb0b9',
  accent: 'rgba(220, 220, 255, 0.069)', border: 'rgba(255, 255, 255, 0.16)', input: 'rgba(255, 255, 255, 0.2)', pressed: 'rgba(220, 220, 255, 0.108)',
  brand: '#4ab5b3', brandWash: 'rgba(74, 181, 179, 0.15)', onBrand: '#111113',
  running: '#ffad5c', runningWash: 'rgba(255, 173, 92, 0.15)',
  error: '#f18e96', errorLine: 'rgba(229, 72, 77, 0.3)', errorWash: 'rgba(229, 72, 77, 0.1)',
};
export const COLORS: Record<Theme, Colors> = { light, dark };

/** Text sizes of a phone app: one step above the page's, as the system's own lists are. */
export const text = StyleSheet.create({
  heading: { fontSize: 20, fontWeight: '600' },
  title: { fontSize: 16 },
  body: { fontSize: 15, lineHeight: 21 },
  caption: { fontSize: 13, lineHeight: 18 },
});
