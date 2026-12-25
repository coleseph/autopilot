// Browser entry for the screenshot test (tools/mobile/screenshots.e2e.test.ts). It draws one gallery
// entry with react-native-web: ?id=<entry>&theme=light|dark&scale=<text scale>.
/* global window, document, location, URLSearchParams */
/* eslint-disable no-restricted-imports -- a build entry for the screenshot test: it bundles the app's gallery, nothing imports it back */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GALLERY } from '../../apps/mobile/src/ui/gallery.tsx';
import { FontScaleProvider } from '../../apps/mobile/src/ui/accessibility.ts';
import { PARITY } from '../../apps/mobile/src/ui/parity.ts';
import { ThemeProvider } from '../../apps/mobile/src/ui/theme.tsx';

const q = new URLSearchParams(location.search);
const entry = GALLERY.find((e) => e.id === q.get('id'));
const theme = q.get('theme') === 'dark' ? 'dark' : 'light';
const scale = Number(q.get('scale') ?? '1') || 1;
const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};
window.__META = { gallery: GALLERY.map(({ id, covers }) => ({ id, covers })), parity: PARITY };
document.body.style.margin = '0';
document.body.style.background = theme === 'dark' ? '#000' : '#fff';
document.documentElement.setAttribute('data-ready', 'true');
if (entry) {
  createRoot(document.getElementById('root')).render(
    createElement(
      SafeAreaProvider,
      { initialMetrics: metrics },
      createElement(
        ThemeProvider,
        { preference: theme },
        createElement(FontScaleProvider, { scale }, entry.render()),
      ),
    ),
  );
}
