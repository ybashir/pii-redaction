/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#12212d",
        tide: "#d6e2f0",
        mist: "#eef4fb",
        frame: "#c8d4e1",
        low: "#0e9f6e",
        med: "#d97706",
        high: "#b42318",
        brand: "#0f4c81",
        brandDark: "#0b365c",
      },
      boxShadow: {
        panel: "0 18px 48px rgba(15, 76, 129, 0.08)",
      },
      fontFamily: {
        display: ['"Avenir Next"', '"Segoe UI"', "sans-serif"],
        body: ['"IBM Plex Sans"', '"Segoe UI"', "sans-serif"],
      },
    },
  },
  plugins: [],
};
