/** Token colour backed by an RGB-channel CSS variable (supports `/opacity`). */
const token = (name) => `rgb(var(--c-${name}) / <alpha-value>)`

const mira = {
  50: '#f0f7ff',
  100: '#e0efff',
  200: '#b9dfff',
  300: '#7cc5ff',
  400: '#36a9ff',
  500: '#0c90f5',
  600: '#0070d2',
  700: '#0059aa',
  800: '#064b8c',
  900: '#0a3f73',
  950: '#07274a',
}

// Sizes are rem-based (root = 14px by default) so the font-size preference
// still scales the whole UI. Comments show px at the default root size.
const rem = (px) => `${+(px / 14).toFixed(4)}rem`

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/**/*.{js,ts,jsx,tsx,html}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // MIRA brand palette (also replaces Tailwind's default blue)
        mira,
        blue: mira,
        ink: {
          600: '#283a5c',
          700: '#1a2944',
          800: '#111d33',
          850: '#0c1729',
          900: '#09121f',
          950: '#060d1b',
        },
        // Surface/background tokens
        surface: {
          base: token('surface-base'),
          raised: token('surface-raised'),
          elevated: token('surface-elevated'),
          overlay: token('surface-overlay'),
          sunken: token('surface-sunken'),
          hover: 'rgb(var(--c-tint) / 0.045)',
          active: 'rgb(var(--c-tint) / 0.08)',
        },
        border: {
          subtle: token('border-subtle'),
          default: token('border-default'),
          muted: token('border-muted'),
          strong: token('border-muted'),
        },
        text: {
          primary: token('text-primary'),
          secondary: token('text-secondary'),
          muted: token('text-muted'),
          link: token('text-link'),
        },
        accent: {
          DEFAULT: token('accent-blue'),
          hover: token('accent-hover'),
          fg: token('accent-fg'),
          blue: token('accent-blue'),
          green: token('accent-green'),
          orange: token('accent-orange'),
          red: token('accent-red'),
          purple: token('accent-purple'),
        },
        success: token('accent-green'),
        warning: token('accent-orange'),
        danger: token('accent-red'),
        // Syntax highlighting
        syntax: {
          keyword: token('syntax-keyword'),
          string: token('syntax-string'),
          comment: token('syntax-comment'),
          function: token('syntax-function'),
          number: token('syntax-number'),
          operator: token('syntax-operator'),
        },
      },
      fontFamily: {
        sans: [
          'Inter Variable',
          'Inter',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'sans-serif',
        ],
        mono: [
          'JetBrains Mono Variable',
          'JetBrains Mono',
          'SF Mono',
          'Cascadia Code',
          'Consolas',
          'monospace',
        ],
      },
      fontSize: {
        '2xs': [rem(11), { lineHeight: rem(16) }],
        xs: [rem(12), { lineHeight: rem(16) }],
        sm: [rem(13), { lineHeight: rem(20) }],
        base: [rem(14), { lineHeight: rem(22) }],
        md: [rem(15), { lineHeight: rem(24) }],
        lg: [rem(17), { lineHeight: rem(26) }],
        xl: [rem(20), { lineHeight: rem(28) }],
        '2xl': [rem(24), { lineHeight: rem(32), letterSpacing: '-0.01em' }],
        '3xl': [rem(30), { lineHeight: rem(38), letterSpacing: '-0.02em' }],
      },
      borderRadius: {
        sm: '4px',
        DEFAULT: '6px',
        md: '6px',
        lg: '8px',
        xl: '12px',
        '2xl': '16px',
        '3xl': '20px',
        '4xl': '2rem',
      },
      transitionDuration: {
        DEFAULT: '120ms',
        fast: '120ms',
        base: '180ms',
        slow: '240ms',
      },
      transitionTimingFunction: {
        DEFAULT: 'cubic-bezier(0.2, 0, 0, 1)',
        out: 'cubic-bezier(0.2, 0, 0, 1)',
      },
      animation: {
        shimmer: 'shimmer 2s linear infinite',
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'fade-in': 'fadeIn 0.2s ease-out',
        'slide-up': 'slideUp 0.3s ease-out',
        'slide-down': 'slideDown 0.3s ease-out',
        'spin-slow': 'spin 3s linear infinite',
        typing: 'typing 1.2s steps(3, end) infinite',
      },
      keyframes: {
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { transform: 'translateY(8px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        slideDown: {
          '0%': { transform: 'translateY(-8px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        typing: {
          '0%, 100%': { content: '.' },
          '33%': { content: '..' },
          '66%': { content: '...' },
        },
      },
      boxShadow: {
        popover: 'var(--shadow-popover)',
        dialog: 'var(--shadow-dialog)',
        composer: 'var(--shadow-composer)',
        'glow-blue': '0 0 20px rgb(12 144 245 / 0.25)',
        'glow-green': '0 0 20px rgb(63 182 122 / 0.25)',
        'inner-glow': 'inset 0 1px 0 rgb(255 255 255 / 0.06)',
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic': 'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
        'shimmer-gradient':
          'linear-gradient(90deg, transparent, rgba(255,255,255,0.05), transparent)',
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
}
