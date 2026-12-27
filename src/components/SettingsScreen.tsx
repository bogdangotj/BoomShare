import type { BoomShareController } from '../hooks/useBoomShare';
import type { ThemeMode } from '../types';
import { isHexColor } from '../lib/format';
import { SEED_PRESETS } from '../lib/storage';
import { GITHUB_URL } from '../lib/updates';
import { Icon } from './Icon';
import { Logo } from './Logo';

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

const THEME_OPTIONS: { id: ThemeMode; label: string; icon: string }[] = [
  { id: 'system', label: 'Система', icon: 'brightness_auto' },
  { id: 'light', label: 'Светлая', icon: 'light_mode' },
  { id: 'dark', label: 'Тёмная', icon: 'dark_mode' },
];

export function SettingsScreen({ boom }: { boom: BoomShareController }) {
  const { settings, info, capabilities, updateSettings, network, receiveRunning, receiveBusy } = boom;

  const dynamicAvailable = capabilities.systemColor && isHexColor(info?.dynamicSeed);
  const usingDynamic = settings.useDynamicColor && dynamicAvailable;
  const platform = info?.platform ?? boom.bridgeKind;
  const dynamicTitle = platform === 'android' ? 'Цвета обоев' : platform === 'windows' ? 'Цвет Windows' : 'Системный цвет';
  const dynamicDescription = dynamicAvailable
    ? platform === 'android'
      ? 'Material You'
      : platform === 'windows'
        ? 'Акцент системы'
        : 'Системная палитра'
    : 'Недоступно';

  const address = boom.receiveAddress;
  const storagePath = network.downloadDir || 'Загрузки › BoomShare';

  const copyAddress = async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      boom.showSnackbar('Адрес скопирован.');
    } catch {
      boom.showSnackbar('Не удалось скопировать адрес.', undefined, undefined, 'error');
    }
  };

  const chooseSeed = (value: string) => {
    updateSettings({ seedColor: value, useDynamicColor: false });
  };

  const version = `Версия ${info?.appVersion || '1.2.2'}`;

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
            </span>
          </label>
        </section>

        <section className="card settings-card">
          <div className="settings-card-head">
            <span className="settings-icon"><Icon name="palette" /></span>
            <h2 className="section-title">Оформление</h2>
          </div>

          <div className="segmented" role="group" aria-label="Тема оформления">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`segmented-item${settings.themeMode === option.id ? ' active' : ''}`}
                onClick={() => updateSettings({ themeMode: option.id })}
                aria-pressed={settings.themeMode === option.id}
              >
                <Icon name={option.icon} filled={settings.themeMode === option.id} />
                {option.label}
              </button>
            ))}
          </div>

          <div className="setting-row">
            <div className="setting-row-text">
              <strong>{dynamicTitle}</strong>
              <span>{dynamicDescription}</span>
            </div>
            <Switch
              checked={usingDynamic}
              onChange={(next) => updateSettings({ useDynamicColor: next })}
              label={dynamicTitle}
              disabled={!dynamicAvailable}
            />
          </div>

          <div className="swatch-block">
            <div className="field-label">Свой цвет</div>
            <div className="swatches">
              {SEED_PRESETS.map((preset) => {
                const selected = !usingDynamic && settings.seedColor.toLowerCase() === preset.value.toLowerCase();
                return (
                  <button
                    key={preset.value}
                    type="button"
                    className={`swatch${selected ? ' selected' : ''}`}
                    style={{ backgroundColor: preset.value }}
                    onClick={() => chooseSeed(preset.value)}
                    aria-label={`Цвет «${preset.name}»`}
                    aria-pressed={selected}
                    title={preset.name}
                  >
                    {selected && <Icon name="check" size={20} />}
                  </button>
                );
              })}
              <label
                className={`swatch swatch-custom${!usingDynamic && !SEED_PRESETS.some((preset) => preset.value.toLowerCase() === settings.seedColor.toLowerCase()) ? ' selected' : ''}`}
                title="Свой цвет"
                style={{ backgroundColor: settings.seedColor }}
              >
                <Icon name="palette" size={20} />
                <input
                  type="color"
                  value={settings.seedColor}
                  onChange={(event) => {
                    if (isHexColor(event.target.value)) chooseSeed(event.target.value);
                  }}
                  aria-label="Выбрать свой цвет"
                />
              </label>
            </div>
          </div>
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

          <div className="address-box">
            <div className="address-text">
              <span className="field-label">Адрес</span>
              <strong className="address-value">{address || 'Нет активной сети'}</strong>
            </div>
            {address && (
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => void copyAddress()}>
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
              <h2 className="about-name">BoomShare</h2>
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
              {boom.updateBusy ? <span className="mini-spinner" aria-hidden="true" /> : <Icon name="system_update" />}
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
