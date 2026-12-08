import base from '../eslint.config.js'

export default [
  ...base,
  { ignores: ['playwright-report/**', 'test-results/**'] },
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
]
