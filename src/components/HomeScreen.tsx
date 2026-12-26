import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { BoomShareController } from '../hooks/useBoomShare';
import type { FileRef, Peer, UiTransfer } from '../types';
import {
  fileIcon,
  formatBytes,
  formatPercent,
  formatSpeed,
  transportLabel,
} from '../lib/format';
import { Icon } from './Icon';

type PeerFilter = 'all' | 'wifi' | 'bluetooth';

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds)} с`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `${minutes} мин ${rest} с` : `${minutes} мин`;
}

function RadarArt({ live }: { live: boolean }) {
  return (
    <div className={`radar${live ? ' is-live' : ''}`} aria-hidden="true">
      <span className="radar-ring r1" />
      <span className="radar-ring r2" />
      <span className="radar-ring r3" />
      <span className="radar-sweep" />
      <span className="radar-core">
        <Icon name={live ? 'sensors' : 'swap_horiz'} size={34} />
      </span>
      <span className="radar-chip chip-wifi">
        <Icon name="wifi" size={20} />
      </span>
      <span className="radar-chip chip-bt">
        <Icon name="bluetooth" size={20} />
      </span>
      <span className="radar-chip chip-file">
        <Icon name="description" size={20} />
      </span>
    </div>
  );
}

function HeroCard({ boom }: { boom: BoomShareController }) {
  const { settings, info, receiveRunning, receiveBusy, picking, receiveAddress, capabilities } = boom;
  const platformIcon = info?.platform === 'windows' ? 'computer' : info?.platform === 'android' ? 'smartphone' : 'language';
  const receiveLabel = receiveRunning ? 'Приём включён' : receiveBusy ? 'Включаем…' : 'Принимать файлы';

  return (
    <section className={`hero${receiveRunning ? ' receiving' : ''}`}>
      <div className="hero-inner">
        <div className="hero-copy">
          <span className="hero-device hero-device-row">
            <Icon name={platformIcon} size={16} />
            {settings.deviceName || info?.defaultName || 'BoomShare'}
          </span>
          <h1 className="hero-title">
            Файлы летят
            <span className="hero-title-mark">быстрее слов.</span>
          </h1>

          <div className="hero-actions">
            <button
              type="button"
              className="btn btn-filled btn-lg hero-btn"
              onClick={() => void boom.selectFiles()}
              disabled={!boom.ready || picking}
            >
              <Icon name={picking ? 'hourglass_top' : 'send'} filled />
              {picking ? 'Выбираем файлы…' : 'Отправить файлы'}
            </button>
            <button
              type="button"
              className={`btn btn-lg hero-btn ${receiveRunning ? 'btn-hero-active' : 'btn-tonal'}`}
              onClick={() => void boom.toggleReceive()}
              disabled={!boom.ready || receiveBusy}
              aria-pressed={receiveRunning}
            >
              <Icon name={receiveRunning ? 'stop_circle' : 'sensors'} filled={receiveRunning} />
              {receiveLabel}
            </button>
          </div>

          {receiveRunning && (
            <div className="receive-banner">
              <span className="receive-pulse" aria-hidden="true" />
              <div className="receive-banner-text">
                <strong>Ждём файлы</strong>
                {receiveAddress && <span>{receiveAddress}</span>}
              </div>
              <button type="button" className="receive-stop" onClick={() => void boom.stopReceive()} disabled={receiveBusy}>
                Выключить
              </button>
            </div>
          )}
          {!receiveRunning && !capabilities.wifi && (
            <span className="hero-device">Обмен файлами доступен в приложении</span>
          )}
        </div>
        <div className="hero-art">
          <RadarArt live={receiveRunning} />
        </div>
      </div>
    </section>
  );
}

function SelectedFilesPanel({ boom }: { boom: BoomShareController }) {
  const { selectedFiles, selectedTotalSize, picking } = boom;
  if (selectedFiles.length === 0) return null;
  return (
    <section className="card selection-card" aria-live="polite">
      <div className="section-head">
        <h2 className="section-title">
          {boom.helperText.selectedLabel(selectedFiles.length, selectedTotalSize)}
        </h2>
        <div className="row-actions">
          <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.addMoreFiles()} disabled={picking}>
            <Icon name="add" />
            Ещё
          </button>
          <button type="button" className="btn btn-text btn-sm" onClick={boom.clearSelected}>
            <Icon name="delete_sweep" />
            Очистить
          </button>
        </div>
      </div>
      <div className="file-chips">
        {selectedFiles.map((file: FileRef) => (
          <div className="file-chip" key={file.id}>
            <span className="file-chip-icon">
              <Icon name={fileIcon(file.mime, file.name)} />
            </span>
            <span className="file-chip-text">
              <span className="file-chip-name" title={file.name}>{file.name}</span>
              <span className="file-chip-size">{formatBytes(file.size)}</span>
            </span>
            <button
              type="button"
              className="file-chip-remove"
              onClick={() => boom.removeSelected(file.id)}
              aria-label={`Убрать ${file.name}`}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function transferStatusText(transfer: UiTransfer): string {
  const target = transfer.direction === 'receive' ? `от ${transfer.peerName}` : `для ${transfer.peerName}`;
  switch (transfer.status) {
    case 'offered':
      return `Входящий файл · от ${transfer.peerName}`;
    case 'queued':
      return `В очереди · ${target}`;
    case 'started':
      return `Подключение… · ${target}`;
    case 'progress':
      return `${transfer.direction === 'receive' ? 'Получение' : 'Отправка'} · ${target}`;
    case 'done':
      return `${transfer.direction === 'receive' ? 'Сохранено' : 'Отправлено'} · ${transportLabel(transfer.transport)}`;
    case 'error':
      return transfer.error || 'Не удалось передать файл';
    case 'cancelled':
      return 'Передача отменена';
    default:
      return '';
  }
}

function TransferCard({ transfer, boom }: { transfer: UiTransfer; boom: BoomShareController }) {
  const active = transfer.status === 'queued' || transfer.status === 'started' || transfer.status === 'progress';
  const offered = transfer.status === 'offered';
  const percent = formatPercent(transfer.bytes, transfer.fileSize);
  const remainingSeconds = transfer.speed > 0 ? Math.max(0, (transfer.fileSize - transfer.bytes) / transfer.speed) : 0;
  const eta = transfer.status === 'progress' ? formatEta(remainingSeconds) : '';
  const isReceive = transfer.direction === 'receive';

  return (
    <article className={`transfer-card status-${transfer.status}`}>
      <div className="transfer-main">
        <span className="transfer-file-icon">
          <Icon name={fileIcon(transfer.mime ?? '', transfer.fileName)} />
          <span className={`direction-badge ${isReceive ? 'in' : 'out'}`}>
            <Icon name={isReceive ? 'arrow_downward' : 'arrow_upward'} size={13} />
          </span>
        </span>
        <div className="transfer-info">
          <div className="transfer-name-row">
            <h3 className="transfer-name" title={transfer.fileName}>{transfer.fileName}</h3>
            {active && <span className="transfer-percent">{transfer.status === 'progress' ? `${percent}%` : ''}</span>}
          </div>
          <p className="transfer-status-line">{transferStatusText(transfer)}</p>
        </div>
        {offered ? (
          <span className="transfer-result-icon">
            <Icon name="download" />
          </span>
        ) : active ? (
          <button
            type="button"
            className="icon-btn transfer-cancel"
            onClick={() => void boom.cancelTransfer(transfer.id)}
            aria-label={`Отменить передачу ${transfer.fileName}`}
            title="Отменить"
          >
            <Icon name="close" />
          </button>
        ) : (
          <span className="transfer-result-icon">
            <Icon
              name={transfer.status === 'done' ? 'check_circle' : transfer.status === 'error' ? 'error' : 'cancel'}
              filled
            />
          </span>
        )}
      </div>

      {active && (
        <div className={`progress-track${transfer.status === 'started' ? ' indeterminate' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={transfer.status === 'progress' ? percent : undefined}>
          <span className="progress-fill" style={{ width: `${transfer.status === 'progress' ? percent : 0}%` }} />
        </div>
      )}

      <div className="transfer-foot">
        <span>
          {transfer.status === 'progress' || transfer.status === 'started' || transfer.status === 'queued'
            ? `${formatBytes(transfer.bytes)} из ${formatBytes(transfer.fileSize)}`
            : transfer.status === 'error'
              ? `${formatBytes(transfer.bytes)} из ${formatBytes(transfer.fileSize)} · ${transportLabel(transfer.transport)}`
              : `${formatBytes(transfer.fileSize)} · ${transportLabel(transfer.transport)}`}
        </span>
        {offered ? (
          <div className="offer-actions">
            <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.respondOffer(transfer.id, false)}>
              Отклонить
            </button>
            <button type="button" className="btn btn-filled btn-sm" onClick={() => void boom.respondOffer(transfer.id, true)}>
              <Icon name="download" />
              Принять
            </button>
          </div>
        ) : (
          <span>
            {transfer.status === 'progress' && (
              <>
                {transfer.speed > 0 ? formatSpeed(transfer.speed) : 'Передача…'}
                {eta ? ` · осталось ${eta}` : ''}
              </>
            )}
            {transfer.status === 'done' && isReceive && transfer.uri && (
              <button
                type="button"
                className="transfer-open-btn"
                onClick={() =>
                  void boom.openEntry({
                    id: transfer.id,
                    direction: 'receive',
                    transport: transfer.transport,
                    status: 'done',
                    fileName: transfer.fileName,
                    fileSize: transfer.fileSize,
                    bytes: transfer.bytes,
                    mime: transfer.mime,
                    peerName: transfer.peerName,
                    uri: transfer.uri,
                    path: transfer.path,
                    timestamp: transfer.timestamp,
                  })
                }
              >
                Открыть
              </button>
            )}
          </span>
        )}
      </div>
    </article>
  );
}

function ActiveTransfersPanel({ boom }: { boom: BoomShareController }) {
  const { activeTransfers } = boom;
  if (activeTransfers.length === 0) return null;
  const inProgress = activeTransfers.filter((t) => t.status === 'offered' || t.status === 'queued' || t.status === 'started' || t.status === 'progress').length;
  return (
    <section className="transfers-section" aria-live="polite">
      <div className="section-head">
        <h2 className="section-title">Передачи</h2>
        {inProgress > 0 && <span className="count-pill">{inProgress} в процессе</span>}
      </div>
      <div className="transfer-list">
        {activeTransfers.map((transfer) => (
          <TransferCard key={transfer.id} transfer={transfer} boom={boom} />
        ))}
      </div>
    </section>
  );
}

function DeviceRow({ peer, boom }: { peer: Peer; boom: BoomShareController }) {
  const isBluetooth = peer.transport === 'bluetooth';
  const needsPairing = isBluetooth && !peer.paired;
  const iconName = peer.kind === 'computer' ? 'computer' : peer.kind === 'phone' ? 'smartphone' : 'devices';
  const meta = isBluetooth
    ? `Bluetooth · ${peer.paired ? 'сопряжено' : 'не сопряжено'}`
    : `Wi‑Fi · ${peer.host}`;
  return (
    <button
      type="button"
      className={`device-row${needsPairing ? ' needs-pairing' : ''}`}
      onClick={() => void boom.sendToPeer(peer)}
    >
      <span className={`device-icon ${isBluetooth ? 'bt' : 'wifi'}`}>
        <Icon name={iconName} filled />
      </span>
      <span className="device-info">
        <span className="device-name">{peer.name}</span>
        <span className="device-meta">
          <Icon name={isBluetooth ? 'bluetooth' : 'wifi'} size={14} />
          {meta}
        </span>
      </span>
      {needsPairing ? (
        <span className="pair-btn">
          <Icon name="link" size={16} />
          Сопрячь
        </span>
      ) : (
        <span className="device-action">
          <Icon name={isBluetooth ? 'send' : 'arrow_forward'} size={20} />
        </span>
      )}
    </button>
  );
}

function DevicesCard({ boom, onManual }: { boom: BoomShareController; onManual: () => void }) {
  const [filter, setFilter] = useState<PeerFilter>('all');
  const { capabilities, refreshBluetooth, refreshAll, refreshPeers, btEnabled, btScanning } = boom;
  const btCheckedRef = useRef(false);

  useEffect(() => {
    if (filter === 'bluetooth' && capabilities.bluetooth && !btCheckedRef.current) {
      btCheckedRef.current = true;
      void refreshBluetooth(false);
    }
  }, [capabilities.bluetooth, filter, refreshBluetooth]);

  const peers = useMemo(() => {
    if (filter === 'bluetooth') return boom.btPeers;
    if (filter === 'wifi') return boom.wifiPeers;
    return boom.allPeers;
  }, [boom.allPeers, boom.btPeers, boom.wifiPeers, filter]);

  const scanning = boom.discovering || btScanning;
  const hasFiles = boom.selectedFiles.length > 0;
  const showBtTab = capabilities.bluetooth;

  const onRefresh = () => {
    if (filter === 'bluetooth') {
      void refreshBluetooth(btEnabled);
    } else {
      void refreshAll();
    }
  };

  const onTab = (value: PeerFilter) => setFilter(value);

  const tabs: { id: PeerFilter; label: string; count: number; show: boolean }[] = [
    { id: 'all', label: 'Все', count: boom.allPeers.length, show: true },
    { id: 'wifi', label: 'Wi‑Fi', count: boom.wifiPeers.length, show: true },
    { id: 'bluetooth', label: 'Bluetooth', count: boom.btPeers.length, show: showBtTab },
  ];

  return (
    <section className="card devices-card" aria-busy={scanning}>
      <div className="section-head devices-head">
        <h2 className="section-title">{hasFiles ? 'Куда отправить?' : 'Рядом'}</h2>
        <div className="row-actions">
          <button type="button" className="btn btn-text btn-sm ip-btn" onClick={onManual}>
            <Icon name="add_link" />
            По IP
          </button>
          <button
            type="button"
            className={`icon-btn${boom.discovering ? ' spinning' : ''}`}
            onClick={onRefresh}
            disabled={boom.discovering || (filter === 'bluetooth' && btScanning && !btEnabled)}
            aria-label="Обновить список устройств"
            title="Обновить"
          >
            <Icon name="refresh" />
          </button>
        </div>
      </div>

      {showBtTab && (
        <div className="filter-chips" role="group" aria-label="Способ связи">
          {tabs.filter((tab) => tab.show).map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`filter-chip${filter === tab.id ? ' active' : ''}`}
              onClick={() => onTab(tab.id)}
              aria-pressed={filter === tab.id}
            >
              {tab.label}
              {tab.count > 0 && <span className="filter-count">{tab.count}</span>}
            </button>
          ))}
        </div>
      )}

      {scanning && <div className="scan-bar" aria-hidden="true"><span /></div>}

      {filter === 'bluetooth' && showBtTab && (
        <div className="bt-tools">
          {!boom.btEnabled ? (
            <div className="bt-off">
              <span className="bt-off-icon"><Icon name="bluetooth_disabled" /></span>
              <div className="bt-off-text">
                <strong>Bluetooth выключен</strong>
              </div>
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => void boom.requestEnableBluetooth()}>
                Включить
              </button>
            </div>
          ) : (
            <div className="bt-scan-row">
              {btScanning ? (
                <button type="button" className="btn btn-tonal btn-sm" onClick={() => void boom.stopBluetoothScan()}>
                  <span className="mini-spinner" aria-hidden="true" />
                  Остановить
                </button>
              ) : (
                <button type="button" className="btn btn-tonal btn-sm" onClick={() => void refreshBluetooth(true)}>
                  <Icon name="radar" />
                  Найти устройства
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {peers.length > 0 ? (
        <div className="device-list">
          {peers.map((peer) => (
            <DeviceRow key={peer.id} peer={peer} boom={boom} />
          ))}
        </div>
      ) : filter === 'bluetooth' && showBtTab && !boom.btEnabled ? null : (
        <div className="empty-state compact">
          <span className="empty-icon">
            <Icon name={filter === 'bluetooth' ? 'bluetooth_searching' : boom.wifiBlocked ? 'wifi_lock' : 'wifi_tethering'} size={30} />
          </span>
          {filter === 'bluetooth' ? (
            <>
              <h3>{btScanning ? 'Ищем устройства…' : 'Ничего не найдено'}</h3>
              <p>Сопрягите устройство в Bluetooth или нажмите «Найти устройства».</p>
            </>
          ) : boom.wifiBlocked ? (
            <>
              <h3>Нет доступа к сети</h3>
              <div className="empty-actions">
                <button type="button" className="btn btn-tonal btn-sm" onClick={() => void refreshPeers(true)}>
                  <Icon name="refresh" />
                  Попробовать снова
                </button>
                <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.openAppSettings()}>
                  Настройки
                </button>
              </div>
            </>
          ) : (
            <>
              <h3>{boom.discovering ? 'Ищем устройства…' : 'Пока никого рядом'}</h3>
              <div className="empty-actions">
                <button type="button" className="btn btn-tonal btn-sm" onClick={() => void refreshPeers(true)} disabled={boom.discovering}>
                  <Icon name="refresh" />
                  Обновить
                </button>
                <button type="button" className="btn btn-text btn-sm" onClick={onManual}>
                  <Icon name="add_link" />
                  По IP
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function parseAddress(input: string, portInput: string): { host: string; port: number } {
  let value = input.trim();
  value = value.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  let host = value;
  let portString = portInput.trim();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    if (end > 0) {
      host = value.slice(1, end);
      const rest = value.slice(end + 1);
      if (rest.startsWith(':')) portString = rest.slice(1);
    }
  } else if (value.split(':').length === 2) {
    const [left, right] = value.split(':');
    host = left;
    portString = right || portString;
  }
  const port = Number(portString);
  if (!host) throw new Error('Введите IP-адрес или имя устройства.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Порт должен быть числом от 1 до 65535.');
  return { host, port };
}

function ManualConnectDialog({ open, onClose, boom }: { open: boolean; onClose: () => void; boom: BoomShareController }) {
  const [address, setAddress] = useState('');
  const [port, setPort] = useState(String(boom.network.port || 47821));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy(false);
    setPort(String(boom.network.port || 47821));
  }, [open, boom.network.port]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    let parsed: { host: string; port: number };
    try {
      parsed = parseAddress(address, port);
    } catch (parseError) {
      setError(parseError instanceof Error ? parseError.message : 'Проверьте адрес.');
      return;
    }
    setBusy(true);
    try {
      const peer = await boom.probeManual(parsed.host, parsed.port);
      if (peer) {
        setAddress('');
        onClose();
      } else {
        setError('Устройство не отвечает. Проверьте адрес и включён ли на нём приём.');
      }
    } catch (probeError) {
      const message = probeError instanceof Error ? probeError.message : 'Не удалось подключиться.';
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="dialog-scrim"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="manual-title">
        <div className="dialog-head">
          <span className="dialog-icon"><Icon name="add_link" /></span>
          <div>
            <h2 id="manual-title">Подключение по IP</h2>
          </div>
        </div>
        <form onSubmit={(event) => void submit(event)} className="dialog-form">
          <label className="field">
            <span className="field-label">IP-адрес или имя</span>
            <span className="field-input-wrap">
              <Icon name="lan" />
              <input
                className="field-input"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="192.168.1.42"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
              />
            </span>
          </label>
          <label className="field field-port">
            <span className="field-label">Порт</span>
            <span className="field-input-wrap">
              <Icon name="settings_ethernet" />
              <input
                className="field-input"
                value={port}
                onChange={(event) => setPort(event.target.value.replace(/[^\d]/g, ''))}
                placeholder="47821"
                inputMode="numeric"
              />
            </span>
          </label>
          {error && (
            <p className="field-error" role="alert">
              <Icon name="error" size={18} />
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
              Отмена
            </button>
            <button type="submit" className="btn btn-filled" disabled={busy || !address.trim()}>
              {busy ? <span className="mini-spinner dark" aria-hidden="true" /> : <Icon name="link" />}
              {busy ? 'Подключаемся…' : 'Подключиться'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function IncomingOfferDialog({ boom }: { boom: BoomShareController }) {
  const offer = boom.offeredTransfers[0];
  if (!offer) return null;
  return (
    <div className="dialog-scrim" role="presentation">
      <div className="dialog dialog-small" role="alertdialog" aria-modal="true" aria-labelledby="offer-title">
        <div className="dialog-head">
          <span className="dialog-icon"><Icon name="download" /></span>
          <div>
            <h2 id="offer-title">Принять файл?</h2>
            <p>{offer.fileName}</p>
          </div>
        </div>
        <p className="offer-meta">{formatBytes(offer.fileSize)} · от {offer.peerName}</p>
        <div className="dialog-actions">
          <button type="button" className="btn btn-text" onClick={() => void boom.respondOffer(offer.id, false)}>
            Отклонить
          </button>
          <button type="button" className="btn btn-filled" onClick={() => void boom.respondOffer(offer.id, true)}>
            <Icon name="download" />
            Принять
          </button>
        </div>
      </div>
    </div>
  );
}

export function HomeScreen({ boom }: { boom: BoomShareController }) {
  const [manualOpen, setManualOpen] = useState(false);

  return (
    <div className="home">
      {boom.bridgeKind === 'web' && (
        <div className="notice-card">
          <Icon name="info" filled />
          <div>
            <strong>Предпросмотр интерфейса</strong>
          </div>
        </div>
      )}
      {boom.initError && (
        <div className="notice-card error">
          <Icon name="error" filled />
          <div>
            <strong>Ошибка запуска</strong>
            <p>{boom.initError}</p>
          </div>
        </div>
      )}

      <HeroCard boom={boom} />
      <SelectedFilesPanel boom={boom} />
      <ActiveTransfersPanel boom={boom} />
      <DevicesCard boom={boom} onManual={() => setManualOpen(true)} />

      <ManualConnectDialog open={manualOpen} onClose={() => setManualOpen(false)} boom={boom} />
    </div>
  );
}
