import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// 子女端 App：开发端口 5173，通过 /api 代理到后端 server（默认 :3000）。
// 真实部署时把 VITE_API_BASE_URL 设为网关地址即可脱离代理。
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_BASE_URL || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
