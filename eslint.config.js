// Shared lint configuration for both workspaces (npm run lint --workspace=server|client).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': ['warn', { allow: ['error'] }],
    },
  },
  { files: ['**/tests/**'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
  { files: ['server/src/api/scripts/**', 'scripts/**'], rules: { 'no-console': 'off' } },
);
