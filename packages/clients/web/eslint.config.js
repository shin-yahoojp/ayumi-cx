import base from '../../../eslint.config.js'

export default [
  { ignores: ['releases/**'] },
  ...base,
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
]
