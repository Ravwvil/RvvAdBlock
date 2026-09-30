// Content script: просит service worker применить косметику к этому документу. Данных фильтров
// здесь нет: стили вставляет сам service worker через chrome.scripting.insertCSS, а в ответ
// присылает процедурные фильтры для этой страницы (если они есть) — их выполняет движок
// src/content/procedural.ts.
import type { CosmeticRequest } from '../shared/messages.ts';
import type { ProceduralFilter } from '../shared/procedural.ts';
import { startProcedural } from './procedural.ts';

/** Случайное имя атрибута-маркера для процедурных фильтров этого документа. */
function randomToken(): string {
  const values = crypto.getRandomValues(new Uint32Array(3));
  return `rvv${Array.from(values, (v) => v.toString(36).padStart(7, '0')).join('')}`;
}

const token = randomToken();
const request: CosmeticRequest = { type: 'cosmetic:request', token };

function onResponse(response: unknown): void {
  const procedural = (response as { procedural?: unknown } | undefined)?.procedural;
  if (Array.isArray(procedural) && procedural.length > 0) {
    startProcedural(procedural as ProceduralFilter[], token);
  }
}

try {
  chrome.runtime
    .sendMessage(request)
    .then(onResponse)
    .catch(() => {
      // Расширение перезагружено или обновлено — контекст content script недействителен.
    });
} catch {
  // То же, но синхронно (контекст уже недействителен).
}
