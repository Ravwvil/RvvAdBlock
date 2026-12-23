// Конфигурация ESLint (flat config). Типизированный линт через typescript-eslint.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

// Запреты из правил проекта: никакого eval/new Function и вставки HTML-строк в DOM.
const unsafeDomSyntax = [
  {
    selector: "AssignmentExpression[left.property.name='innerHTML']",
    message: 'innerHTML запрещён: используйте textContent и createElement.',
  },
  {
    selector: "AssignmentExpression[left.property.name='outerHTML']",
    message: 'outerHTML запрещён.',
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: 'insertAdjacentHTML запрещён.',
  },
  {
    selector: "CallExpression[callee.object.name='document'][callee.property.name=/^write(ln)?$/]",
    message: 'document.write запрещён.',
  },
  {
    selector: "CallExpression[callee.property.name='createContextualFragment']",
    message: 'createContextualFragment разбирает HTML-строку: стройте DOM через createElement.',
  },
  {
    selector:
      "CallExpression[callee.property.name='parseFromString'][callee.object.property.name='DOMParser']",
    message: 'DOMParser.parseFromString создаёт узлы из HTML-строки.',
  },
  // Присваивание строк в srcdoc и script.text вставляет код строкой.
  {
    selector:
      'AssignmentExpression[left.property.name=/^(srcdoc|text)$/][right.type=/^(Literal|TemplateLiteral)$/]',
    message: 'Присваивание строк в srcdoc/text — вставка кода строкой.',
  },
];

export default tseslint.config(
  {
    ignores: [
      'node_modules/',
      'dist/',
      'dist-e2e/',
      'build/',
      'artifacts/',
      'filters/raw/',
      '**/._*',
      // Чужой код как есть: uBlock Origin, AdGuard Scriptlets (см. AGENTS.md и scripts/lib/vendor.ts).
      'vendor/',
      'test-results/',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'off',
      '@typescript-eslint/no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-syntax': ['error', ...unsafeDomSyntax],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } },
  },
  {
    files: ['scripts/**/*.ts', 'tests/**/*.ts', '*.config.ts', 'eslint.config.js'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['eslint.config.js'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
