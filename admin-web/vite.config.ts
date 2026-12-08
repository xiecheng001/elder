import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// 后台网页端：开发端口 5175，通过 /api 代理到后端 server。
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5175,
    proxy: {
      '/api': {
        target: process.env.VITE_API_BASE_URL || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
