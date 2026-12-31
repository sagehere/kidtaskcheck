import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY_TARGET || "http://127.0.0.1:3000",
        changeOrigin: true
      }
    }
  },
  test: {
    environment: "node"
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react-dom") || id.includes("node_modules/react")) return "vendor-react";
          if (id.includes("node_modules/lucide-react")) return "vendor-icons";
          if (id.includes("src/lib/emojiData")) return "vendor-emoji";
          if (id.includes("node_modules")) return "vendor-other";
          if (id.includes("AdminApp")) return "app-admin";
          if (id.includes("ParentApp") || id.includes("/src/parent/")) return "app-parent";
          if (id.includes("ChildApp")) return "app-child";
        }
      }
    }
  }
});
