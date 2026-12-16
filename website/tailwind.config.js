/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        // Plus Jakarta Sans is warm and rounded without being soft - it reads
        // human, which matters when the buyer's whole job is looking after
        // people. The stack falls back to the system UI font if it fails.
        sans: ['"Plus Jakarta Sans"', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
      },
      colors: {
        // Taken from the Caremid mark itself: a deep navy hand cradling a
        // teal house. The old site used a generic blue that matched nothing.
        ink: {
          950: '#040A14',
          900: '#07121F',
          800: '#0B1D33',
          700: '#112A48',
          600: '#17365C',
          500: '#1E3A5F',
          400: '#2C5181',
        },
        teal: {
          50: '#ECFDF9',
          100: '#CFF8EE',
          200: '#A2F0DF',
          300: '#6BE2CB',
          400: '#38CEB4',
          500: '#1DB29A',
          600: '#128F7E',
          700: '#107266',
          800: '#115B53',
          900: '#114B45',
        },
      },
      maxWidth: {
        '7xl': '80rem',
      },
      borderRadius: {
        '4xl': '2rem',
      },
      keyframes: {
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(24px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-10px)' },
        },
        'pulse-ring': {
          '0%': { opacity: '0.55', transform: 'scale(0.9)' },
          '70%': { opacity: '0', transform: 'scale(1.6)' },
          '100%': { opacity: '0' },
        },
        marquee: {
          from: { transform: 'translateX(0)' },
          to: { transform: 'translateX(-50%)' },
        },
      },
      animation: {
        'fade-up': 'fade-up 0.7s cubic-bezier(0.16, 1, 0.3, 1) both',
        float: 'float 7s ease-in-out infinite',
        'pulse-ring': 'pulse-ring 2.4s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        marquee: 'marquee 38s linear infinite',
      },
    },
  },
  plugins: [],
};
