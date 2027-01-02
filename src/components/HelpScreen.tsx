import type { BoomShareController } from '../hooks/useBoomShare';
import { APP_VERSION } from '../lib/storage';
import { GITHUB_URL } from '../lib/updates';
import { Icon } from './Icon';
import { MissingTextureTile } from './Logo';

export function HelpScreen({ boom }: { boom: BoomShareController }) {
  const platform = boom.info?.platform ?? boom.bridgeKind;
  const version = boom.info?.appVersion ?? APP_VERSION;
  const { updateInfo, updateBusy, updateError } = boom;
  const isWindows = platform === 'windows' || platform === 'web';

  return (
    <div className="page help-page">
      <div className="page-head">
        <h1 className="page-title">Справка</h1>
      </div>

      <div className="help-grid">
        <section className="card help-card">
          <h2 className="section-title">Как отправить</h2>
          <ol className="help-steps">
            <li>{platform === 'windows' ? 'Перетащите файлы в окно или нажмите «Отправить файлы».' : 'Нажмите «Отправить файлы» и выберите файлы.'}</li>
            <li>Включите приём на втором устройстве.</li>
            <li>Выберите устройство в списке «Рядом».</li>
            <li>{platform === 'android' ? 'Подтвердите приём на втором устройстве (в приложении или из уведомления).' : 'Нажмите «Принять» на втором устройстве.'}</li>
          </ol>
        </section>

        <section className="card help-card">
          <h2 className="section-title">Способы связи</h2>
          <div className="help-row">
            <span className="help-icon"><Icon name="wifi" /></span>
            <div>
              <strong>Один Wi‑Fi</strong>
              <span>Оба устройства в одной сети. Самый быстрый способ.</span>
            </div>
          </div>
          <div className="help-row">
            <span className="help-icon"><Icon name="wifi_tethering" /></span>
            <div>
              <strong>Точка доступа</strong>
              <span>Включите на одном устройстве, подключите второе. Интернет не нужен.</span>
            </div>
          </div>
          {boom.capabilities.bluetooth && (
            <div className="help-row">
              <span className="help-icon"><Icon name="bluetooth" /></span>
              <div>
                <strong>Bluetooth</strong>
                <span>Сопрягите устройства. Работает без сети, но медленнее.</span>
              </div>
            </div>
          )}
          {platform === 'android' && (
            <div className="settings-actions">
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => void boom.openHotspotSettings()}>
                <Icon name="wifi_tethering" />
                Точка доступа
              </button>
            </div>
          )}
        </section>

        <section className="card help-card">
          <h2 className="section-title">Подключение по IP</h2>
          <p className="help-text">Адрес и порт показаны на главном экране второго устройства. Введите их в окне «По IP».</p>
          {boom.receiveAddress && (
            <div className="help-address">
              <Icon name="lan" size={18} />
              <span>{boom.receiveAddress}</span>
              <button
                type="button"
                className="icon-btn help-copy-btn"
                onClick={() => void boom.copyText(boom.receiveAddress!, 'Адрес скопирован.')}
                aria-label="Скопировать адрес"
                title="Копировать"
              >
                <Icon name="content_copy" size={18} />
              </button>
            </div>
          )}
        </section>

        <section className="card help-card">
          <h2 className="section-title">Файлы и разрешения</h2>
          <p className="help-text">
            {platform === 'android'
              ? 'Принятые файлы сохраняются в «Загрузки › KostylShare». Открыть файл можно из истории или из карточки передачи.'
              : 'Принятые файлы сохраняются в папку из настроек.'}
          </p>
          {platform === 'android' && (
            <div className="settings-actions">
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => void boom.openAppSettings()}>
                <Icon name="settings" />
                Разрешения приложения
              </button>
            </div>
          )}
        </section>

        <section className="card help-card">
          <h2 className="section-title">Если устройства не видны</h2>
          <ul className="help-steps">
            <li>Проверьте, что оба устройства подключены к одному Wi‑Fi (не гостевой сети с изоляцией клиентов).</li>
            <li>На Windows разрешите KostylShare в брандмауэре для портов UDP 47820 и TCP 47821–47830.</li>
            <li>Если автопоиск блокирует роутер, используйте кнопку «По IP» или включите точку доступа.</li>
          </ul>
        </section>

        <section className="card help-card help-update-card">
          <h2 className="section-title">Обновления</h2>
          <p className="help-text">Текущая версия: {version}</p>
          {updateInfo?.available ? (
            <div className="update-box">
              <strong>Доступна версия {updateInfo.latestVersion}</strong>
              {isWindows && <span>Скачайте новый файл и замените старый.</span>}
              <div className="settings-actions">
                <button type="button" className="btn btn-filled btn-sm" onClick={() => void boom.installUpdate()}>
                  <Icon name="system_update" />
                  {isWindows ? 'Скачать' : 'Обновить'}
                </button>
                <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.openExternal(updateInfo.url)}>
                  <Icon name="open_in_new" />
                  Релиз на GitHub
                </button>
              </div>
            </div>
          ) : (
            <div className="settings-actions">
              <button type="button" className="btn btn-tonal btn-sm" disabled={updateBusy} onClick={() => void boom.checkForUpdates(true)}>
                {updateBusy ? <MissingTextureTile size={20} animated /> : <Icon name="refresh" />}
                {updateBusy ? 'Проверяем…' : 'Проверить обновления'}
              </button>
              <button type="button" className="btn btn-text btn-sm" onClick={() => void boom.openExternal(GITHUB_URL)}>
                <Icon name="code" />
                Исходники
              </button>
            </div>
          )}
          {updateInfo && !updateInfo.available && <p className="help-text">Установлена последняя версия.</p>}
          {updateError && <p className="help-text">{updateError}</p>}
        </section>
      </div>
    </div>
  );
}
