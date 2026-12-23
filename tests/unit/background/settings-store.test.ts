import { describe, expect, it } from 'vitest';
import { installChromeMock } from '../helpers/chrome-mock.ts';

describe('loadSettings', () => {
  it('первый запуск делит одно чтение и сохраняет значения по умолчанию', async () => {
    const mock = await installChromeMock();
    const { initializeSettings, loadSettings } =
      await import('../../../src/background/settings-store.ts');
    const [first, second] = await Promise.all([initializeSettings(), loadSettings()]);
    expect(first).toEqual(second);
    await initializeSettings();
    expect(mock.chrome.storage.local.get).toHaveBeenCalledTimes(1);
    expect(mock.chrome.storage.local.set).toHaveBeenCalledTimes(1);
    expect(mock.state.storage.settings).toEqual(first);
  });

  it('сбой чтения хранилища не кэшируется: следующий вызов читает заново', async () => {
    const mock = await installChromeMock();
    const { loadSettings } = await import('../../../src/background/settings-store.ts');
    mock.chrome.storage.local.get.mockImplementationOnce(() =>
      Promise.reject(new Error('хранилище недоступно')),
    );
    await expect(loadSettings()).rejects.toThrow('хранилище недоступно');
    await expect(loadSettings()).resolves.toMatchObject({ enabled: true, mode: 'selected' });
    // Удачный результат кэшируется.
    await loadSettings();
    expect(mock.chrome.storage.local.get).toHaveBeenCalledTimes(2);
  });
});
