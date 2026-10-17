import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';

/** Настройки по умолчанию (режим «только на выбранных сайтах») с изменениями. */
export const defaultsWith = (patch: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  ...patch,
});

/** То же в режиме «везде, кроме белого списка»: так написано большинство тестов. */
export const allModeWith = (patch: Partial<Settings> = {}): Settings =>
  defaultsWith({ mode: 'all', ...patch });
