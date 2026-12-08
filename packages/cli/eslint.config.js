import base from '../../eslint.config.js'

export default [
  ...base,
  { ignores: ['test/migrate/fixtures/**'] },
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/index.ts', 'src/io/node-io.ts'],
    rules: {
      'no-console': 'error',
      'no-restricted-globals': ['error', 'process', 'Buffer', 'require', '__dirname', '__filename', 'fetch'],
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['node:*'], message: 'Effects go through CliIo.' }] },
      ],
    },
  },
]
