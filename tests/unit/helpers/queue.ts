import type { Schedule } from '../../../src/background/queue.ts';

/** Вместо общей очереди service worker: задача выполняется сразу. */
export const runNow: Schedule = (task) => task();
