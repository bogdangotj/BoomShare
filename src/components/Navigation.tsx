import type { Screen } from '../types';
import type { BoomShareController } from '../hooks/useBoomShare';
import { Icon } from './Icon';
import { Logo } from './Logo';

interface NavigationProps {
  boom: BoomShareController;
}

const ITEMS: { id: Screen; label: string; icon: string; activeIcon: string }[] = [
  { id: 'home', label: 'Главная', icon: 'home', activeIcon: 'home' },
  { id: 'history', label: 'История', icon: 'history', activeIcon: 'history' },
  { id: 'help', label: 'Справка', icon: 'help', activeIcon: 'help' },
  { id: 'settings', label: 'Настройки', icon: 'settings', activeIcon: 'settings' },
];

function useActiveCount(boom: BoomShareController): number {
  return boom.activeTransfers.filter((t) => t.status === 'offered' || t.status === 'queued' || t.status === 'started' || t.status === 'progress').length;
}

export function SideRail({ boom }: NavigationProps) {
  const activeCount = useActiveCount(boom);
  const ip = boom.network.ips[0];
  return (
    <aside className="side-rail">
      <div className="brand">
        <Logo size={44} />
        <div className="brand-text">
          <span className="brand-name">KostylShare</span>
        </div>
      </div>

      <nav className="rail-nav" aria-label="Разделы">
        {ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`rail-item${boom.screen === item.id ? ' active' : ''}`}
            onClick={() => boom.setScreen(item.id)}
            aria-current={boom.screen === item.id ? 'page' : undefined}
          >
            <Icon name={boom.screen === item.id ? item.activeIcon : item.icon} filled={boom.screen === item.id} />
            <span>{item.label}</span>
            {item.id === 'home' && activeCount > 0 && <span className="nav-badge">{activeCount}</span>}
          </button>
        ))}
      </nav>

      <div className="rail-footer">
        <div className={`rail-status${boom.receiveRunning ? ' on' : ''}`}>
          <span className="status-dot" aria-hidden="true" />
          <div className="rail-status-text">
            <strong>{boom.receiveRunning ? 'Приём включён' : 'Приём выключен'}</strong>
            {boom.receiveRunning && ip && <span>{ip}:{boom.network.port}</span>}
          </div>
        </div>
      </div>
    </aside>
  );
}

export function MobileTopBar({ boom }: NavigationProps) {
  const ip = boom.network.ips[0];
  return (
    <header className="mobile-topbar">
      <div className="brand">
        <Logo size={36} />
        <div className="brand-text">
          <span className="brand-name">KostylShare</span>
          {boom.receiveRunning && (
            <span className="topbar-status">
              <span className="status-dot" aria-hidden="true" />
              Приём · {ip ?? 'ожидание'}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}

export function BottomNav({ boom }: NavigationProps) {
  const activeCount = useActiveCount(boom);
  return (
    <nav className="bottom-nav" aria-label="Разделы">
      {ITEMS.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`bottom-nav-item${boom.screen === item.id ? ' active' : ''}`}
          onClick={() => boom.setScreen(item.id)}
          aria-current={boom.screen === item.id ? 'page' : undefined}
        >
          <span className="bottom-nav-icon-wrap">
            <Icon name={boom.screen === item.id ? item.activeIcon : item.icon} filled={boom.screen === item.id} />
            {item.id === 'home' && activeCount > 0 && <span className="nav-badge">{activeCount}</span>}
          </span>
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  );
}

export function Snackbar({ boom }: NavigationProps) {
  const { snackbar, dismissSnackbar } = boom;
  if (!snackbar) return null;
  const isError = snackbar.tone === 'error';
  return (
    <div className={`snackbar${isError ? ' error' : ''}`} role={isError ? 'alert' : 'status'}>
      <Icon name={isError ? 'error' : 'check_circle'} filled className="snackbar-icon" />
      <span className="snackbar-text">{snackbar.text}</span>
      {snackbar.actionLabel && snackbar.action && (
        <button
          type="button"
          className="snackbar-action"
          onClick={() => {
            snackbar.action?.();
            dismissSnackbar();
          }}
        >
          {snackbar.actionLabel}
        </button>
      )}
      <button type="button" className="snackbar-close" onClick={dismissSnackbar} aria-label="Закрыть уведомление">
        <Icon name="close" />
      </button>
    </div>
  );
}
