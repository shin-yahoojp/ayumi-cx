import base from '../../eslint.config.js'

export default [
  ...base,
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'navigator',
        'localStorage',
        'sessionStorage',
        'location',
        'history',
        'name',
        'event',
        'require',
        '__dirname',
        '__filename',
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'Time comes from the Clock port.' },
        { object: 'Math', property: 'random', message: 'Randomness comes from the Random port.' },
        { object: 'crypto', property: 'randomUUID', message: 'Identifiers come from the Random port.' },
      ],
    },
  },
  {
    files: ['src/kernel/ports/clock.ts', 'src/kernel/ports/random.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },
]
