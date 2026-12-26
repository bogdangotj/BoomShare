import { useEffect } from 'react';
import { BottomNav, MobileTopBar, SideRail, Snackbar } from './components/Navigation';
import { HelpScreen } from './components/HelpScreen';
import { HistoryScreen } from './components/HistoryScreen';
import { HomeScreen, IncomingOfferDialog } from './components/HomeScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { useBoomShare } from './hooks/useBoomShare';

export default function App() {
  const boom = useBoomShare();
  const { snackbar, dismissSnackbar } = boom;

  useEffect(() => {
    if (!snackbar) return;
    const timeout = window.setTimeout(() => dismissSnackbar(), snackbar.tone === 'error' ? 6500 : 4800);
    return () => window.clearTimeout(timeout);
  }, [snackbar, dismissSnackbar]);

  return (
    <div className="app-shell">
      <SideRail boom={boom} />
      <div className="app-main">
        <MobileTopBar boom={boom} />
        <main className="screen" key={boom.screen}>
          {boom.screen === 'home' && <HomeScreen boom={boom} />}
          {boom.screen === 'history' && <HistoryScreen boom={boom} />}
          {boom.screen === 'help' && <HelpScreen boom={boom} />}
          {boom.screen === 'settings' && <SettingsScreen boom={boom} />}
        </main>
      </div>
      <BottomNav boom={boom} />
      <IncomingOfferDialog boom={boom} />
      <Snackbar boom={boom} />
    </div>
  );
}
