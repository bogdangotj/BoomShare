import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { BoomShareController } from '../hooks/useBoomShare';
import type { HistoryEntry } from '../types';
import {
  dayLabel,
  fileIcon,
  formatBytes,
  formatClock,
  plural,
  transportLabel,
} from '../lib/format';
import { Icon } from './Icon';

type HistoryFilter = 'all' | 'send' | 'receive';

function historyStatus(entry: HistoryEntry): string {
  if (entry.status === 'error') return entry.direction === 'receive' ? 'Ошибка приёма' : 'Ошибка отправки';
  if (entry.status === 'cancelled') return 'Отменено';
  return entry.direction === 'receive' ? 'Получено' : 'Отправлено';
}

const HistoryRow = memo(function HistoryRow({
  entry,
  canOpenFolder,
  onOpen,
  onReveal,
  onRemove,
}: {
  entry: HistoryEntry;
  canOpenFolder: boolean;
  onOpen: (entry: HistoryEntry) => void;
  onReveal: (entry: HistoryEntry) => void;
  onRemove: (id: string) => void;
}) {
  const isReceive = entry.direction === 'receive';
  const canOpen = entry.status === 'done' && Boolean(entry.uri || entry.path);
  return (
    <div className={`history-row${entry.status === 'error' ? ' failed' : ''}`}>
      <span className="history-icon">
        <Icon name={fileIcon(entry.mime ?? '', entry.fileName)} />
        <span className={`direction-badge ${isReceive ? 'in' : 'out'}`}>
          <Icon name={isReceive ? 'arrow_downward' : 'arrow_upward'} size={13} />
        </span>
      </span>
      <div className="history-info">
        <span className="history-name" title={entry.fileName}>{entry.fileName}</span>
        <span className="history-meta">
          {historyStatus(entry)} · {entry.peerName} · {transportLabel(entry.transport)} · {formatBytes(entry.fileSize)} · {formatClock(entry.timestamp)}
        </span>
        {entry.status === 'error' && entry.error && (
          <span className="history-error" title={entry.error}>{entry.error}</span>
        )}
      </div>
      <div className="history-actions">
        {canOpen && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => onOpen(entry)}
            aria-label={`Открыть ${entry.fileName}`}
            title="Открыть"
          >
            <Icon name={isReceive ? 'open_in_new' : 'launch'} />
          </button>
        )}
        {canOpenFolder && entry.status === 'done' && entry.path && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => onReveal(entry)}
            aria-label={`Показать ${entry.fileName} в папке`}
            title="Показать в папке"
          >
            <Icon name="folder_open" />
          </button>
        )}
        <button
          type="button"
          className="icon-btn history-delete-btn"
          onClick={() => onRemove(entry.id)}
          aria-label={`Удалить запись ${entry.fileName}`}
          title="Удалить из истории"
        >
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  );
});

export function HistoryScreen({ boom }: { boom: BoomShareController }) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [query, setQuery] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!confirmOpen) return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirmOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prevFocusRef.current?.focus();
    };
  }, [confirmOpen]);

  const trimmedQuery = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    return boom.history.filter((entry) => {
      if (filter !== 'all' && entry.direction !== filter) return false;
      if (!trimmedQuery) return true;
      return (
        entry.fileName.toLowerCase().includes(trimmedQuery) ||
        entry.peerName.toLowerCase().includes(trimmedQuery)
      );
    });
  }, [boom.history, filter, trimmedQuery]);

  const groups = useMemo(() => {
    const result: { label: string; items: HistoryEntry[] }[] = [];
    for (const entry of filtered) {
      const label = dayLabel(entry.timestamp);
      const last = result[result.length - 1];
      if (last && last.label === label) last.items.push(entry);
      else result.push({ label, items: [entry] });
    }
    return result;
  }, [filtered]);

  const counts = useMemo(
    () => ({
      all: boom.history.length,
      send: boom.history.filter((entry) => entry.direction === 'send').length,
      receive: boom.history.filter((entry) => entry.direction === 'receive').length,
    }),
    [boom.history],
  );

  const totalSize = useMemo(
    () => boom.history.reduce((sum, entry) => sum + (entry.status === 'done' ? entry.fileSize : 0), 0),
    [boom.history],
  );

  const tabs: { id: HistoryFilter; label: string; count: number }[] = [
    { id: 'all', label: 'Все', count: counts.all },
    { id: 'send', label: 'Отправленные', count: counts.send },
    { id: 'receive', label: 'Полученные', count: counts.receive },
  ];

  return (
    <div className="page history-page">
      <div className="page-head">
        <div>
          <h1 className="page-title">История</h1>
          {boom.history.length > 0 && (
            <p className="history-stats">
              {boom.history.length} {plural(boom.history.length, 'запись', 'записи', 'записей')}
              {totalSize > 0 ? ` · ${formatBytes(totalSize)}` : ''}
            </p>
          )}
        </div>
        {boom.history.length > 0 && (
          <button type="button" className="btn btn-text btn-sm" onClick={() => setConfirmOpen(true)}>
            <Icon name="delete_sweep" />
            Очистить
          </button>
        )}
      </div>

      {boom.history.length > 0 && (
        <div className="history-toolbar">
          <div className="filter-chips" role="group" aria-label="Фильтр истории">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`filter-chip${filter === tab.id ? ' active' : ''}`}
                onClick={() => setFilter(tab.id)}
                aria-pressed={filter === tab.id}
              >
                {tab.label}
                {tab.count > 0 && <span className="filter-count">{tab.count}</span>}
              </button>
            ))}
          </div>
          {boom.history.length > 5 && (
            <label className="field-input-wrap history-search" aria-label="Поиск по истории">
              <Icon name="search" size={20} />
              <input
                className="field-input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск по файлу или устройству"
                autoComplete="off"
                spellCheck={false}
              />
              {query && (
                <button
                  type="button"
                  className="icon-btn history-search-clear"
                  onClick={() => setQuery('')}
                  aria-label="Очистить поиск"
                >
                  <Icon name="close" size={18} />
                </button>
              )}
            </label>
          )}
        </div>
      )}

      {boom.history.length === 0 ? (
        <div className="card empty-page">
          <span className="empty-page-art">
            <Icon name="history" size={44} />
          </span>
          <h2>Пока пусто</h2>
          <p>Здесь появятся отправленные и полученные файлы.</p>
          <button type="button" className="btn btn-filled" onClick={() => void boom.selectFiles()}>
            <Icon name="send" filled />
            Отправить первый файл
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="card empty-page small">
          <span className="empty-page-art">
            <Icon name={trimmedQuery ? 'search_off' : filter === 'send' ? 'upload' : 'download'} size={36} />
          </span>
          <h2>{trimmedQuery ? 'Ничего не найдено' : filter === 'send' ? 'Отправок пока нет' : 'Получений пока нет'}</h2>
        </div>
      ) : (
        <div className="history-groups">
          {groups.map((group) => (
            <section key={group.label} className="history-group">
              <h2 className="group-label">{group.label}</h2>
              <div className="card history-list">
                {group.items.map((entry) => (
                  <HistoryRow
                    key={entry.id}
                    entry={entry}
                    canOpenFolder={boom.capabilities.openFolder}
                    onOpen={boom.openEntry}
                    onReveal={boom.revealEntry}
                    onRemove={boom.removeHistoryEntry}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {confirmOpen && (
        <div
          className="dialog-scrim"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConfirmOpen(false);
          }}
        >
          <div className="dialog dialog-small" role="alertdialog" aria-modal="true" aria-labelledby="clear-title">
            <div className="dialog-head">
              <span className="dialog-icon"><Icon name="delete_sweep" /></span>
              <div>
                <h2 id="clear-title">Очистить историю?</h2>
                <p>Записи исчезнут, файлы останутся.</p>
              </div>
            </div>
            <div className="dialog-actions">
              <button type="button" className="btn btn-text" onClick={() => setConfirmOpen(false)}>
                Отмена
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  boom.clearHistory();
                  setQuery('');
                  setConfirmOpen(false);
                }}
              >
                Очистить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
