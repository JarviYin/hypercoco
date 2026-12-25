import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string }

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '')
  const apiBaseUrl = process.env.VITE_API_BASE_URL || env.VITE_API_BASE_URL

  if (mode === 'production' && !apiBaseUrl?.trim()) {
    throw new Error(
      'VITE_API_BASE_URL is required for production builds (for example, http://localhost:3000 or your backend URL).',
    )
  }

  return {
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    base: '/',
    plugins: [vue()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    css: {
      preprocessorOptions: {
        scss: {
          additionalData: `@use "${path.resolve(__dirname, 'src/style/mixin.scss')}" as *;`,
        },
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined
            if (id.includes('element-plus')) return 'ui-vendor'
            if (id.includes('/vue/') || id.includes('vue-router') || id.includes('vue-i18n')) return 'vue-vendor'
            if (id.includes('/viem/') || id.includes('/ethers/') || id.includes('@nktkas/hyperliquid')) return 'trading-vendor'
            if (id.includes('lightweight-charts')) return 'chart-vendor'
            return undefined
          },
        },
      },
    },
  }
})
