import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  if (command === "build" && process.env.VERCEL_ENV === "production") {
    const env = loadEnv(mode, process.cwd());
    const required = [
      env.VITE_API_BASE_URL,
      env.VITE_SUPABASE_URL,
      env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || env.VITE_SUPABASE_ANON_KEY,
    ];
    if (required.some((value) => !value?.trim()) || env.VITE_DEMO_MODE === "true") {
      throw new Error("Production needs the GymOS API URL, Supabase URL and public auth key, with demo mode disabled.");
    }
  }
  return {
    plugins: [react(), tailwindcss()],
    server: { port: 5173 },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
              return "vendor-react";
            }
            if (id.includes("node_modules/motion")) return "vendor-motion";
            if (id.includes("node_modules/@tanstack")) return "vendor-table";
            if (id.includes("node_modules/react-hook-form") || id.includes("node_modules/zod")) {
              return "vendor-form";
            }
            if (id.includes("node_modules/date-fns")) return "vendor-date";
          },
        },
      },
      chunkSizeWarningLimit: 1000,
    },
  };
});
