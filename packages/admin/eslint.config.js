import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import base from '../../eslint.config.js'

export default [
  ...base,
  reactHooks.configs.flat['recommended-latest'],
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    rules: {
      'no-restricted-globals': ['error', 'eval', 'process', 'Buffer', 'require'],
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: ['src/api/**'],
    rules: {
      'no-restricted-globals': ['error', 'eval', 'process', 'Buffer', 'require', 'fetch', 'XMLHttpRequest'],
    },
  },
]
