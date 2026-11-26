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
        sap: {
          shell: '#1B2A38',
          'shell-active': '#24394E',
          blue: '#0070F2',
          'blue-hover': '#0057D2',
          'blue-deep': '#0040B0',
          'blue-tint': '#EBF5FF',
          ink: '#1D2D3E',
          muted: '#556B82',
          canvas: '#F5F6F7',
          border: '#D9DFE6',
          positive: '#188918',
          warning: '#C35500',
          critical: '#AA0808',
        },
        mk: {
          navy: '#1D2D3E',
          royal: '#0070F2',
          'navy-mid': '#0057D2',
          'navy-light': '#4DB1FF',
          'navy-deep': '#1B2A38',
          tint: '#EBF5FF',
          gold: '#0070F2',
          'gold-dark': '#0057D2',
          'gold-light': '#4DB1FF',
          'gold-soft': '#EBF5FF',
          canvas: '#F5F6F7',
          border: '#D9DFE6',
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
