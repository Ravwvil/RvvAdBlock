import { describe, expect, it } from 'vitest';
import { buildManifest, referencedFiles } from '../../scripts/lib/manifest.ts';

const template = {
  manifest_version: 3,
  version: '0.0.0',
  icons: { '16': 'icons/icon-16.png' },
  action: { default_popup: 'popup/popup.html', default_icon: { '16': 'icons/icon-16.png' } },
  background: { service_worker: 'background.js', type: 'module' },
};

describe('buildManifest', () => {
  it('подставляет версию и не меняет шаблон', () => {
    const manifest = buildManifest(template, { version: '1.2.3', rulesets: [] });
    expect(manifest.version).toBe('1.2.3');
    expect(template.version).toBe('0.0.0');
    expect(manifest).not.toHaveProperty('declarative_net_request');
  });

  it('добавляет rule_resources для rulesets', () => {
    const manifest = buildManifest(template, {
      version: '1.0',
      rulesets: [
        { id: 'easylist', path: 'rulesets/easylist.json', enabled: true },
        { id: 'ruadlist', path: 'rulesets/ruadlist.json', enabled: false },
      ],
    });
    expect(manifest.declarative_net_request).toEqual({
      rule_resources: [
        { id: 'easylist', enabled: true, path: 'rulesets/easylist.json' },
        { id: 'ruadlist', enabled: false, path: 'rulesets/ruadlist.json' },
      ],
    });
  });

  it.each(['1.2.3.4.5', '01.2', '1.70000', 'v1', ''])('отклоняет версию "%s"', (version) => {
    expect(() => buildManifest(template, { version, rulesets: [] })).toThrow(/версия/);
  });
});

describe('referencedFiles', () => {
  it('собирает иконки, popup, service worker и rulesets', () => {
    const manifest = buildManifest(template, {
      version: '1.0',
      rulesets: [{ id: 'a', path: 'rulesets/a.json', enabled: true }],
    });
    expect(referencedFiles(manifest).sort()).toEqual(
      ['background.js', 'icons/icon-16.png', 'popup/popup.html', 'rulesets/a.json'].sort(),
    );
  });
});
