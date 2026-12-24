import type { CapacitorConfig } from '@capacitor/cli';

// Native shell config for the Caremid Family app, wrapping the built web app
// in dist/. The app is self-contained: it bundles the web build and talks to
// whichever backend the company code resolved to, over HTTPS — so updates to
// screens ship by rebuilding the app, not by pointing at a URL.
//
// Deliberately NOT copied from the carer app: that one sets
// `scrollEnabled: false` and `contentInset: 'never'` because it has a fixed
// 100dvh shell with its own inner scroll area and reads safe-area insets in
// CSS. The family portal scrolls the document normally (see index.css), so
// turning the WebView's scrolling off would leave families unable to scroll a
// care plan at all. iOS defaults are correct here; the status-bar gap is
// handled by the `.native` padding in index.css instead.
const config: CapacitorConfig = {
  appId: 'uk.co.caremid.family',
  appName: 'Caremid Family',
  webDir: 'dist',
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      backgroundColor: '#1E3A5F',
      showSpinner: false,
      launchAutoHide: true,
    },
    Keyboard: {
      resize: 'native',
    },
  },
};

export default config;
