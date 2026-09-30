// Сборка итогового manifest.json из шаблона src/manifest.json.

export interface RulesetResource {
  readonly id: string;
  readonly path: string;
  readonly enabled: boolean;
}

export interface ManifestOptions {
  readonly version: string;
  readonly rulesets: readonly RulesetResource[];
  /**
   * Заглушки для $redirect (пути в пакете). declarativeNetRequest может перенаправить запрос
   * страницы только на web accessible resource, поэтому они объявляются в
   * web_accessible_resources — с use_dynamic_url, чтобы сайт не мог найти расширение по
   * постоянному адресу файла.
   */
  readonly redirectFiles?: readonly string[];
}

export type Manifest = Record<string, unknown>;

const VERSION_RE = /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/;

/** Возвращает новый объект манифеста: подставляет версию, rule_resources и заглушки. */
export function buildManifest(template: Manifest, options: ManifestOptions): Manifest {
  // Chrome принимает 1–4 числа через точку, каждое 0–65535, без ведущих нулей.
  if (!VERSION_RE.test(options.version) || options.version.split('.').some((p) => +p > 65535)) {
    throw new Error(`Недопустимая версия для manifest.json: "${options.version}"`);
  }
  const manifest: Manifest = { ...template, version: options.version };
  if (options.rulesets.length > 0) {
    manifest.declarative_net_request = {
      rule_resources: options.rulesets.map(({ id, path, enabled }) => ({ id, enabled, path })),
    };
  } else {
    delete manifest.declarative_net_request;
  }
  const redirectFiles = options.redirectFiles ?? [];
  if (redirectFiles.length > 0) {
    manifest.web_accessible_resources = [
      { resources: [...redirectFiles], matches: ['<all_urls>'], use_dynamic_url: true },
    ];
  } else {
    delete manifest.web_accessible_resources;
  }
  return manifest;
}

/** Собирает все пути к файлам, на которые ссылается манифест (для проверки после сборки). */
export function referencedFiles(manifest: Manifest): string[] {
  const files = new Set<string>();
  const addIcons = (icons: unknown): void => {
    if (icons && typeof icons === 'object') {
      for (const path of Object.values(icons)) if (typeof path === 'string') files.add(path);
    }
  };
  const m = manifest as {
    icons?: unknown;
    action?: { default_icon?: unknown; default_popup?: string };
    options_ui?: { page?: string };
    background?: { service_worker?: string };
    content_scripts?: { js?: string[]; css?: string[] }[];
    declarative_net_request?: { rule_resources?: { path: string }[] };
    web_accessible_resources?: { resources?: string[] }[];
  };
  addIcons(m.icons);
  addIcons(m.action?.default_icon);
  if (m.action?.default_popup) files.add(m.action.default_popup);
  if (m.options_ui?.page) files.add(m.options_ui.page);
  if (m.background?.service_worker) files.add(m.background.service_worker);
  for (const cs of m.content_scripts ?? []) {
    for (const f of [...(cs.js ?? []), ...(cs.css ?? [])]) files.add(f);
  }
  for (const r of m.declarative_net_request?.rule_resources ?? []) files.add(r.path);
  for (const war of m.web_accessible_resources ?? []) {
    for (const f of war.resources ?? []) files.add(f);
  }
  return [...files];
}
