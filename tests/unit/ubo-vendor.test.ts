import { describe, expect, it } from 'vitest';
import {
  ADGUARD_REDIRECT_NAMES,
  loadRedirectCatalog,
  verifyUboVendor,
} from '../../scripts/lib/ubo-vendor.ts';

describe('код uBO в vendor/ubo', () => {
  it('файлы совпадают с meta.json', () => {
    const meta = verifyUboVendor();
    expect(meta.license).toBe('GPL-3.0-or-later');
    expect(Object.keys(meta.files)).toContain('js/resources/scriptlets.js');
  });

  it('заглушки находятся по именам uBO и псевдонимам AdGuard и ABP', async () => {
    const { resolve, files } = await loadRedirectCatalog();
    expect(resolve('noop.js')?.path).toBe('/web_accessible_resources/noop.js');
    expect(resolve('noopjs')?.path).toBe('/web_accessible_resources/noop.js');
    expect(resolve('abp-resource:blank-js')?.path).toBe('/web_accessible_resources/noop.js');
    expect(resolve('noopvast-3.0')?.path).toBe('/web_accessible_resources/noop-vast3.xml');
    expect(resolve('google-ima3')?.path).toBe('/web_accessible_resources/google-ima.js');
    expect(resolve('noopmp4-1s')?.types).toContain('media');
    expect(resolve('noop.js')?.types).toEqual(['object', 'other', 'script', 'xmlhttprequest']);
    // click2load.html требует параметров — для DNR не годится.
    expect(resolve('click2load.html')).toBeNull();
    expect(resolve('nope.js')).toBeNull();
    expect(files).toContain('noop-1s.mp4');
  });

  it('имена заглушек AdGuard, которых нет в uBO, ведут на файлы uBO', async () => {
    const { resolve, files } = await loadRedirectCatalog();
    expect(resolve('google-analytics')?.path).toBe(
      '/web_accessible_resources/google-analytics_analytics.js',
    );
    expect(resolve('amazon-apstag')?.path).toBe('/web_accessible_resources/amazon_apstag.js');
    expect(resolve('noopcss')?.types).toContain('stylesheet');
    expect(resolve('prevent-fab-3.2.0')?.path).toBe('/web_accessible_resources/nofab.js');
    // Каждое имя таблицы ведёт на существующий файл и не перекрывает псевдоним uBO.
    for (const [name, file] of Object.entries(ADGUARD_REDIRECT_NAMES)) {
      expect(files, name).toContain(file);
      expect(resolve(name)?.path, name).toBe(`/web_accessible_resources/${file}`);
    }
    // У этих заглушек AdGuard аналога в uBO нет.
    expect(resolve('metrika-yandex-tag')).toBeNull();
    expect(resolve('gemius')).toBeNull();
  });
});
