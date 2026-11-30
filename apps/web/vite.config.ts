import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The web app talks to the API through this proxy, so the browser sees one origin (no CORS, cookies or mixed content).
const target = process.env.API_TARGET ?? "http://localhost:3000";
const proxy = {
  "/v1": { target, changeOrigin: true },
  "/auth": { target, changeOrigin: true },
  "/dev": { target, changeOrigin: true },
  "/health": { target, changeOrigin: true },
  "/ws": { target: target.replace(/^http/, "ws"), ws: true, changeOrigin: true },
};
const port = Number(process.env.WEB_PORT ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port, strictPort: true, host: process.env.WEB_HOST ?? "localhost", proxy },
  preview: { port, strictPort: true, host: process.env.WEB_HOST ?? "localhost", proxy },
});
