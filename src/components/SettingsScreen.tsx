import type { BoomShareController } from '../hooks/useBoomShare';
import { APP_VERSION } from '../lib/storage';
import { GITHUB_URL } from '../lib/updates';
import { Icon } from './Icon';
import { Logo, MissingTextureTile } from './Logo';

function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!checked)}
      disabled={disabled}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function SettingsScreen({ boom }: { boom: BoomShareController }) {
  const { settings, info, capabilities, updateSettings, network, receiveRunning, receiveBusy } = boom;

  const platform = info?.platform ?? boom.bridgeKind;
  const address = boom.receiveAddress;
  const secondaryIps = network.ips.slice(1);
  const storagePath = network.downloadDir || 'Загрузки › KostylShare';

  const copyAddress = () => {
    if (!address) return;
    void boom.copyText(address, 'Адрес скопирован.');
  };

  const version = `Версия ${info?.appVersion || APP_VERSION}`;

  return (
    <div className="page settings-page">
      <div className="page-head">
        <h1 className="page-title">Настройки</h1>
      </div>

      <div className="settings-grid">
        <section className="card settings-card">
          <div className="settings-card-head">
            <span className="settings-icon"><Icon name="badge" /></span>
            <h2 className="section-title">Устройство</h2>
          </div>
          <label className="field">
            <span className="field-label">Имя устройства</span>
            <span className="field-input-wrap">
              <Icon name={platform === 'windows' ? 'computer' : platform === 'android' ? 'smartphone' : 'devices'} />
              <input
                className="field-input"
                value={settings.deviceName}
                onChange={(event) => updateSettings({ deviceName: event.target.value.slice(0, 40) })}
                placeholder={info?.defaultName || 'Моё устройство'}
                maxLength={40}
                autoComplete="off"
                spellCheck={false}
              />
              {info?.defaultName && settings.deviceName !== info.defaultName && (
                <button
                  type="button"
                  className="icon-btn field-reset-btn"
                  onClick={() => updateSettings({ deviceName: info.defaultName })}
                  aria-label="Сбросить имя устройства"
                  title={`Вернуть «${info.defaultName}»`}
                >
                  <Icon name="restart_alt" size={18} />
                </button>
              )}
            </span>
          </label>
        </section>

        <section className="card settings-card">
          <div className="settings-card-head">
            <span className="settings-icon"><Icon name="sensors" /></span>
            <h2 className="section-title">Приём</h2>
          </div>

          <div className="setting-row">
            <div className="setting-row-text">
              <strong>Приём файлов</strong>
              <span>{receiveRunning ? 'Включён' : 'Выключен'}</span>
            </div>
            <Switch
              checked={receiveRunning}
              onChange={() => void boom.toggleReceive()}
              label="Приём файлов"
              disabled={receiveBusy || !boom.ready}
            />
          </div>

          <div className="setting-row">
            <div className="setting-row-text">
              <strong>Принимать при запуске</strong>
              <span>Включать приём автоматически</span>
            </div>
            <Switch
              checked={settings.autoReceive}
              onChange={(next) => updateSettings({ autoReceive: next })}
              label="Принимать при запуске"
              disabled={!capabilities.wifi}
            />
          </div>

          <div className="setting-row">
            <div className="setting-row-text">
              <strong>Автоприём файлов</strong>
              <span className={settings.autoAccept ? 'setting-warn' : undefined}>
                {settings.autoAccept
                  ? 'Внимание: любой в вашей сети сможет сохранить файл без запроса'
                  : 'Спрашивать перед сохранением'}
              </span>
            </div>
            <Switch
              checked={settings.autoAccept}
              onChange={(next) => void boom.setAutoAccept(next)}
              label="Автоприём файлов"
              disabled={!capabilities.wifi}
            />
          </div>

          <div className="address-box">
            <div className="address-text">
              <span className="field-label">Адрес</span>
              <strong className="address-value">{address || 'Нет активной сети'}</strong>
              {secondaryIps.length > 0 && (
                <span className="address-extra">
                  Также: {secondaryIps.map((ip) => `${ip}:${network.port}`).join(', ')}
                </span>
              )}
            </div>
            {address && (
              <button type="button" className="btn btn-tonal btn-sm" onClick={copyAddress}>
                <Icon name="content_copy" />
                Копировать
              </button>
            )}
          </div>

          {platform === 'android' && (
            <div className="settings-actions">
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => void boom.openHotspotSettings()}>
                <Icon name="wifi_tethering" />
                Точка доступа
              </button>
              <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.openAppSettings()}>
                <Icon name="settings" />
                Разрешения
              </button>
            </div>
          )}
        </section>

        <section className="card settings-card">
          <div className="settings-card-head">
            <span className="settings-icon"><Icon name="folder" /></span>
            <h2 className="section-title">Хранение</h2>
          </div>
          <div className="storage-path">
            <Icon name="download" />
            <span>{storagePath}</span>
            {network.downloadDir && (
              <button
                type="button"
                className="icon-btn storage-copy-btn"
                onClick={() => void boom.copyText(network.downloadDir!, 'Путь скопирован.')}
                aria-label="Скопировать путь к папке"
                title="Копировать путь"
              >
                <Icon name="content_copy" size={18} />
              </button>
            )}
          </div>
          {(capabilities.openFolder || capabilities.chooseFolder) && (
            <div className="settings-actions">
              {capabilities.openFolder && (
                <button type="button" className="btn btn-tonal btn-sm" onClick={() => void boom.openFolder()}>
                  <Icon name="folder_open" />
                  Открыть папку
                </button>
              )}
              {capabilities.chooseFolder && (
                <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.changeFolder()}>
                  <Icon name="drive_folder_upload" />
                  Изменить папку
                </button>
              )}
            </div>
          )}
        </section>

        <section className="card settings-card about-card">
          <div className="about-brand">
            <Logo size={52} />
            <div>
              <h2 className="about-name">KostylShare</h2>
              <p className="about-version">{version}</p>
              <p className="about-copyright">© 2026 Kostyl Studios</p>
            </div>
          </div>
          <div className="settings-actions">
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={boom.updateBusy}
              onClick={() => void boom.checkForUpdates(true)}
            >
              {boom.updateBusy ? <MissingTextureTile size={20} animated /> : <Icon name="system_update" />}
              {boom.updateBusy ? 'Проверяем…' : 'Проверить обновления'}
            </button>
            {boom.updateInfo?.available && (
              <button type="button" className="btn btn-filled btn-sm" onClick={() => void boom.installUpdate()}>
                <Icon name="download" />
                Обновить до {boom.updateInfo.latestVersion}
              </button>
            )}
            <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.openExternal(GITHUB_URL)}>
              <Icon name="code" />
              GitHub
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
