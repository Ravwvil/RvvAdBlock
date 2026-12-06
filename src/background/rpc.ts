// Запросы от страниц расширения (popup, настройки): чтение и изменение настроек.
import { RpcError, type UiResponse } from '../shared/messages.ts';
import type { Schedule } from './queue.ts';
import { isUiRequest } from './requests.ts';
import { isExtensionPage } from './sender.ts';
import { changeSettings } from './settings-change.ts';

export async function handleUiRequest(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  schedule: Schedule,
): Promise<UiResponse> {
  if (!isExtensionPage(sender)) return { ok: false, error: 'errorForbidden' };
  if (!isUiRequest(message)) return { ok: false, error: 'errorBadRequest' };
  try {
    const change = await changeSettings(schedule, () => message);
    // null changeSettings возвращает, только когда запроса нет, — здесь он есть всегда.
    return change
      ? change.pending
        ? { ok: true, settings: change.settings, pending: true }
        : { ok: true, settings: change.settings }
      : { ok: false, error: 'errorUnknown' };
  } catch (error) {
    if (error instanceof RpcError) return { ok: false, error: error.code };
    console.error('Ошибка обработки запроса', message.type, error);
    return { ok: false, error: 'errorUnknown' };
  }
}
