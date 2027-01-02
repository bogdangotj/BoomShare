import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.boomshare.app',
  appName: 'KostylShare',
  webDir: 'dist',
  android: {
    backgroundColor: '#07060A',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      style: 'DEFAULT',
    },
  },
};

export default config;
