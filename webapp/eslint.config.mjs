import js from '@eslint/js';
import globals from 'globals';
import prettier from 'eslint-config-prettier/flat';

export default [
  { ignores: ['**/*-polyfill.*', 'output/**'] },
  {
    files: ['src/**/*.{js,mjs}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } }
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-promise-executor-return': 'error',
      'no-var': 'warn',
      'no-unused-private-class-members': 'error',
      'no-await-in-loop': 'error',
      'array-callback-return': 'error',
      'no-implicit-globals': 'error',
      'no-unused-vars': ['error', { vars: 'local', caughtErrors: 'none', argsIgnorePattern: '^_' }]
    }
  },
  {
    files: ['src/app-version.mjs'],
    languageOptions: { globals: globals.node }
  },
  {
    files: ['src/adblock-main.js'],
    languageOptions: { globals: { __YTAF_DEBUG__: 'readonly', require: 'readonly' } }
  },
  prettier
];
