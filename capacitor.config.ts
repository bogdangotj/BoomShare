import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.boomshare.app',
  appName: 'BoomShare',
  webDir: 'dist',
  android: {
    backgroundColor: '#f7f3f9',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      style: 'DEFAULT',
    },
  },
};

export default config;
