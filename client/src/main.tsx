import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import './index.css';

function syncIosStandaloneViewportHeight(): void {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone ===
      true;

  const isIos =
    /iPad|iPhone|iPod/.test(window.navigator.userAgent) ||
    (window.navigator.platform === 'MacIntel' &&
      window.navigator.maxTouchPoints > 1);

  if (!isStandalone || !isIos) {
    document.documentElement.style.removeProperty('--app-height');
    return;
  }

  const orientationMedia = window.matchMedia('(orientation: portrait)');
  const isPortrait = orientationMedia.matches;
  const screenPortraitHeight = Math.max(
    window.screen.height,
    window.screen.width,
  );
  const screenLandscapeHeight = Math.min(
    window.screen.height,
    window.screen.width,
  );
  const expectedFullWidth = isPortrait
    ? screenLandscapeHeight
    : screenPortraitHeight;

  if (Math.abs(window.innerWidth - expectedFullWidth) > 12) {
    document.documentElement.style.removeProperty('--app-height');
    return;
  }

  const expectedHeight = isPortrait
    ? screenPortraitHeight
    : screenLandscapeHeight;
  const targetHeight = Math.max(window.innerHeight, expectedHeight);

  document.documentElement.style.setProperty(
    '--app-height',
    `${targetHeight}px`,
  );
}

syncIosStandaloneViewportHeight();
window.addEventListener('resize', syncIosStandaloneViewportHeight);
window
  .matchMedia('(orientation: portrait)')
  .addEventListener('change', syncIosStandaloneViewportHeight);
window.addEventListener('orientationchange', () => {
  syncIosStandaloneViewportHeight();
  window.setTimeout(syncIosStandaloneViewportHeight, 120);
});
window.addEventListener('pageshow', syncIosStandaloneViewportHeight);

registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
