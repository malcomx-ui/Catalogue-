/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        mk: {
          navy: '#0F2354',
          royal: '#1B3B8B',
          'navy-mid': '#162E6B',
          'navy-light': '#24489E',
          'navy-deep': '#0B1528',
          tint: '#EDF2FA',
          gold: '#C99A3B',
          'gold-dark': '#9E7422',
          'gold-light': '#E2B75B',
          'gold-soft': '#FBF6EA',
          canvas: '#F6F8FB',
          border: '#E2E8F0',
        },
      },
      fontFamily: {
        display: [
          '"Plus Jakarta Sans"',
          '"DM Sans"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        sans: [
          '"DM Sans"',
          '"Plus Jakarta Sans"',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'sans-serif',
        ],
      },
    },
  },
  plugins: [],
};
