import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: { "/vendor": "http://localhost:3000", "/api": "http://localhost:3000", "/hooks": "http://localhost:3000", "/watch.html": "http://localhost:3000", "/rsvp.html": "http://localhost:3000", "/theme.css": "http://localhost:3000" }
  }
});
