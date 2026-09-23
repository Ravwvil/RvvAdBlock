import { describe, expect, it } from 'vitest';
import { createSerialQueue } from '../../../src/background/queue.ts';

describe('createSerialQueue', () => {
  it('выполняет задачи строго по очереди', async () => {
    const queue = createSerialQueue();
    const log: string[] = [];
    const task = (name: string, ms: number) => () =>
      new Promise<string>((resolve) =>
        setTimeout(() => {
          log.push(name);
          resolve(name);
        }, ms),
      );
    const results = await Promise.all([queue.run(task('a', 20)), queue.run(task('b', 1))]);
    expect(results).toEqual(['a', 'b']);
    expect(log).toEqual(['a', 'b']);
  });

  it('ошибка одной задачи не блокирует следующие', async () => {
    const queue = createSerialQueue();
    const failing = queue.run(() => Promise.reject(new Error('boom')));
    const next = queue.run(() => Promise.resolve('ok'));
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });
});
