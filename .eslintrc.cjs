/** @type {import('eslint').Linter.Config} */
module.exports = {
  root: true,
  env: {
    browser: true,
    node: true,
    es2022: true,
  },
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  },
  plugins: ['@typescript-eslint', 'react', 'react-hooks'],
  extends: [
    'plugin:@typescript-eslint/recommended',
    'plugin:react/recommended',
    'plugin:react-hooks/recommended',
  ],
  settings: {
    react: { version: 'detect' },
  },
  rules: {
    // TypeScript
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/no-unused-vars': [
      'warn',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
    ],
    '@typescript-eslint/no-non-null-assertion': 'warn',
    '@typescript-eslint/no-require-imports': 'error',
    '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],

    // React
    'react/react-in-jsx-scope': 'off', // Not needed in React 18
    'react/prop-types': 'off', // We use TypeScript for prop types
    'react/display-name': 'warn',
    'react-hooks/rules-of-hooks': 'error',
    'react-hooks/exhaustive-deps': 'warn',
    // React Compiler advisories (react-hooks v7); warn until components are refactored.
    'react-hooks/set-state-in-effect': 'warn',
    'react-hooks/purity': 'warn',

    // General
    'no-console': ['warn', { allow: ['warn', 'error'] }],
    'no-debugger': 'error',
    'prefer-const': 'error',
    'no-var': 'error',
    eqeqeq: ['error', 'always', { null: 'ignore' }],
    'no-duplicate-imports': 'error',
  },
  overrides: [
    // Renderer UI — design-token guard (see MIRA_UI_REFRESH_PLAN.md §5). Warning during beta.
    {
      files: ['src/renderer/**/*.tsx'],
      rules: {
        'no-restricted-syntax': [
          'warn',
          {
            selector: 'Literal[value=/\\btext-\\[\\d+px\\]/]',
            message: 'Use the type scale (text-2xs … text-3xl) instead of text-[Npx].',
          },
          {
            selector: 'TemplateElement[value.raw=/\\btext-\\[\\d+px\\]/]',
            message: 'Use the type scale (text-2xs … text-3xl) instead of text-[Npx].',
          },
          {
            selector:
              'Literal[value=/\\b(bg|text|border|ring|fill|stroke)-(gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|pink|rose)-\\d+\\b/]',
            message: 'Use semantic colour tokens (surface-*, text-*, border-*, accent-*).',
          },
          {
            selector:
              'TemplateElement[value.raw=/\\b(bg|text|border|ring|fill|stroke)-(gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|pink|rose)-\\d+\\b/]',
            message: 'Use semantic colour tokens (surface-*, text-*, border-*, accent-*).',
          },
          {
            selector: 'Literal[value=/^#[0-9a-fA-F]{3,8}$/]',
            message:
              'Avoid hex colours; use tokens (Tailwind classes, var(--…), or lib/plot-theme).',
          },
        ],
      },
    },
    // Main process — Node-only environment
    {
      files: ['src/main/**/*.ts', 'src/preload/**/*.ts', 'scripts/**/*.ts'],
      env: { browser: false, node: true },
      rules: {
        'no-console': 'off', // electron-log is used but some console is OK in main
      },
    },
    // Test files
    {
      files: ['**/__tests__/**/*.ts', '**/*.test.ts', '**/*.spec.ts'],
      env: { jest: true },
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
        'no-console': 'off',
        // Test files legitimately use require() for Jest module isolation patterns
        // (dynamic require inside describe blocks, jest.resetModules(), etc.)
        '@typescript-eslint/no-require-imports': 'off',
        '@typescript-eslint/no-var-requires': 'off',
      },
    },
    // Config / build scripts
    {
      files: ['*.config.{ts,js,cjs,mjs}', 'electron-builder.config.js', 'scripts/**/*.js'],
      rules: {
        '@typescript-eslint/no-require-imports': 'off',
        '@typescript-eslint/no-var-requires': 'off',
        'no-console': 'off',
      },
    },
  ],
}
