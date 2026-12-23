// Настройки записываются только в каноническом виде.
import { normalizeSettings, SETTINGS_KEY, type Settings } from '../shared/settings.ts';
import { localValue } from './local-value.ts';

const settings = localValue(SETTINGS_KEY, normalizeSettings);

export const loadSettings = settings.load;

export function saveSettings(value: Settings): Promise<Settings> {
  return settings.save(normalizeSettings(value));
}

/** При первой установке записываем значения по умолчанию. При старте достаточно одного чтения. */
export async function initializeSettings(): Promise<Settings> {
  const { exists, value } = await settings.read();
  return exists ? value : settings.save(value);
}
