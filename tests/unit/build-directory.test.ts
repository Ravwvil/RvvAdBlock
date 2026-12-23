import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildDirectory } from '../../scripts/lib/build-directory.ts';

it('только проверенная сборка заменяет установленное расширение', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rvv build '));
  const dist = join(root, 'dist');
  const work = join(root, 'build');
  const installed = () => readFileSync(join(dist, 'manifest.json'), 'utf8');
  try {
    await buildDirectory(dist, work, (dir) => {
      writeFileSync(join(dir, 'manifest.json'), 'old');
      writeFileSync(join(dir, 'obsolete.js'), 'old');
    });
    await expect(
      buildDirectory(dist, work, (dir) => {
        writeFileSync(join(dir, 'manifest.json'), 'invalid');
        throw new Error('Сбой проверки');
      }),
    ).rejects.toThrow('Сбой проверки');
    expect(installed()).toBe('old');
    expect(readdirSync(work)).toEqual([]);

    await buildDirectory(dist, work, (dir) => {
      writeFileSync(join(dir, 'manifest.json'), 'new');
      expect(installed()).toBe('old');
    });
    expect(installed()).toBe('new');
    expect(existsSync(join(dist, 'obsolete.js'))).toBe(false);
    expect(readdirSync(work)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
