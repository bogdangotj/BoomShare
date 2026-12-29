import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/roboto-flex/index.css';
import 'material-symbols/rounded.css';
import './styles.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { applyTheme } from './lib/theme';
import { loadSettings } from './lib/storage';

const initialSettings = loadSettings();
applyTheme({
  mode: initialSettings.themeMode,
  systemDark: typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches,
  seedColor: initialSettings.seedColor,
  dynamicSeed: null,
  useDynamicColor: false,
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
