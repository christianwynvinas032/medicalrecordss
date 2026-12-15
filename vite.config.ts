import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import tailwindcss from "@tailwindcss/vite";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";

export default defineConfig({
  plugins: [
    TanStackRouterVite(),
    react(),
    tailwindcss(),
    tsconfigPaths(),
  ],
  build: {
    outDir: 'dist',
  },
  preview: {
    allowedHosts: ['medicalrecordss.onrender.com', '.onrender.com'],
  },
  server: {
    allowedHosts: ['medicalrecordss.onrender.com', '.onrender.com'],
  },
});