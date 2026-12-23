import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { listFiles } from '../../scripts/lib/paths.ts';
import { sha256, verifyVendor } from '../../scripts/lib/vendor.ts';

it('сборка игнорирует метаданные Finder, но обнаруживает посторонние файлы в vendor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rvv vendor '));
  try {
    mkdirSync(join(dir, 'src'));
    const bytes = Buffer.from('export const x = 1;');
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({ files: { 'src/code.js': sha256(bytes) } }),
    );
    writeFileSync(join(dir, 'src', 'code.js'), bytes);
    writeFileSync(join(dir, '.DS_Store'), '');
    writeFileSync(join(dir, 'src', '._code.js'), '');
    expect(listFiles(dir).sort()).toEqual([join(dir, 'meta.json'), join(dir, 'src', 'code.js')]);
    expect(() => verifyVendor(dir)).not.toThrow();
    writeFileSync(join(dir, 'src', '.extra.js'), '');
    expect(() => verifyVendor(dir)).toThrow('лишний файл src/.extra.js');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
