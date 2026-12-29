import { useEffect, useRef, useState } from 'react';
import { BottomNav, MobileTopBar, SideRail, Snackbar } from './components/Navigation';
import { HelpScreen } from './components/HelpScreen';
import { HistoryScreen } from './components/HistoryScreen';
import { HomeScreen, IncomingOfferDialog } from './components/HomeScreen';
import { Icon } from './components/Icon';
import { SettingsScreen } from './components/SettingsScreen';
import { useBoomShare } from './hooks/useBoomShare';

export default function App() {
  const boom = useBoomShare();
  const { snackbar, dismissSnackbar, addDroppedFiles } = boom;
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!snackbar) return;
    const timeout = window.setTimeout(() => dismissSnackbar(), snackbar.tone === 'error' ? 6500 : 4800);
    return () => window.clearTimeout(timeout);
  }, [snackbar, dismissSnackbar]);

  useEffect(() => {
    const hasFiles = (event: DragEvent) => Boolean(event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files'));

    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      if (event.dataTransfer?.files?.length) {
        void addDroppedFiles(event.dataTransfer.files);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [addDroppedFiles]);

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
      {dragging && (
        <div className="drop-overlay" aria-live="polite">
          <div className="drop-overlay-card">
            <span className="drop-overlay-icon">
              <Icon name="upload_file" size={40} />
            </span>
            <strong>Отпустите файлы</strong>
            <span>Добавим их в список для отправки</span>
          </div>
        </div>
      )}
    </div>
  );
}
