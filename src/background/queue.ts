// Последовательное выполнение асинхронных задач: изменения настроек и синхронизация DNR
// не должны перемежаться (иначе два быстрых клика могли бы оставить DNR в чужом состоянии).

export interface SerialQueue {
  run<T>(task: () => Promise<T>): Promise<T>;
}

/** Выполнить задачу в общей очереди (запоминание хостов, пересборка регистраций и правил). */
export type Schedule = (task: () => Promise<void>) => Promise<void>;

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task, task);
      // Ошибка одной задачи не должна блокировать следующие.
      tail = result.catch(() => undefined);
      return result;
    },
  };
}
