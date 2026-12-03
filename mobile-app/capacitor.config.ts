import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'ph.shopledger.mobile',
  appName: 'Shop Ledger PH',
  webDir: 'www/app',
  plugins: {
    SplashScreen: {
      launchShowDuration: 800,
      backgroundColor: '#0f172a',
    },
  },
};

export default config;
