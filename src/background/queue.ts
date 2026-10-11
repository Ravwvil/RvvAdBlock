// Последовательное выполнение асинхронных задач: изменения настроек, запоминание хостов и
// синхронизация DNR не должны перемежаться (иначе два быстрых клика могли бы оставить DNR в чужом
// состоянии).

/** Выполнить задачу в общей очереди; результат — результат задачи. */
export type Schedule = <T>(task: () => Promise<T>) => Promise<T>;

export function createSerialQueue(): Schedule {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const result = tail.then(task, task);
    // Ошибка одной задачи не должна блокировать следующие.
    tail = result.catch(() => undefined);
    return result;
  };
}
