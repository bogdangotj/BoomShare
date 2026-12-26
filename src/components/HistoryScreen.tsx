import { useMemo, useState } from 'react';
import type { BoomShareController } from '../hooks/useBoomShare';
import type { HistoryEntry } from '../types';
import {
  dayLabel,
  fileIcon,
  formatBytes,
  formatClock,
  transportLabel,
} from '../lib/format';
import { Icon } from './Icon';

type HistoryFilter = 'all' | 'send' | 'receive';

function historyStatus(entry: HistoryEntry): string {
  if (entry.status === 'error') return entry.direction === 'receive' ? 'Ошибка приёма' : 'Ошибка отправки';
  if (entry.status === 'cancelled') return 'Отменено';
  return entry.direction === 'receive' ? 'Получено' : 'Отправлено';
}

function HistoryRow({ entry, boom }: { entry: HistoryEntry; boom: BoomShareController }) {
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
          <span className="history-error">{entry.error}</span>
        )}
      </div>
      <div className="history-actions">
        {canOpen && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => void boom.openEntry(entry)}
            aria-label={`Открыть ${entry.fileName}`}
            title="Открыть"
          >
            <Icon name={isReceive ? 'open_in_new' : 'launch'} />
          </button>
        )}
        {boom.capabilities.openFolder && entry.status === 'done' && entry.path && (
          <button
            type="button"
            className="icon-btn"
            onClick={() => void boom.revealEntry(entry)}
            aria-label={`Показать ${entry.fileName} в папке`}
            title="Показать в папке"
          >
            <Icon name="folder_open" />
          </button>
        )}
      </div>
    </div>
  );
}

export function HistoryScreen({ boom }: { boom: BoomShareController }) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const filtered = useMemo(() => {
    if (filter === 'all') return boom.history;
    return boom.history.filter((entry) => entry.direction === filter);
  }, [boom.history, filter]);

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

  const tabs: { id: HistoryFilter; label: string; count: number }[] = [
    { id: 'all', label: 'Все', count: counts.all },
    { id: 'send', label: 'Отправленные', count: counts.send },
    { id: 'receive', label: 'Полученные', count: counts.receive },
  ];

  return (
    <div className="page history-page">
      <div className="page-head">
        <h1 className="page-title">История</h1>
        {boom.history.length > 0 && (
          <button type="button" className="btn btn-text btn-sm" onClick={() => setConfirmOpen(true)}>
            <Icon name="delete_sweep" />
            Очистить
          </button>
        )}
      </div>

      {boom.history.length > 0 && (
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
            <Icon name={filter === 'send' ? 'upload' : 'download'} size={36} />
          </span>
          <h2>{filter === 'send' ? 'Отправок пока нет' : 'Получений пока нет'}</h2>
        </div>
      ) : (
        <div className="history-groups">
          {groups.map((group) => (
            <section key={group.label} className="history-group">
              <h2 className="group-label">{group.label}</h2>
              <div className="card history-list">
                {group.items.map((entry) => (
                  <HistoryRow key={entry.id} entry={entry} boom={boom} />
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
