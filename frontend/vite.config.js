import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/recharts/")) return "recharts";
          if (id.includes("/node_modules/d3-")) return "d3";
          if (id.includes("/node_modules/victory-vendor/")) return "chart-utils";
          if (id.includes("/node_modules/three/")) return "three-vendor";
          if (id.includes("/node_modules/@react-three/fiber/")) return "fiber-vendor";
          if (id.includes("/node_modules/@react-three/drei/")) return "drei-vendor";
        },
      },
    },
  },
});
