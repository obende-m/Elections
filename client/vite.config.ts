import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * Link previews (WhatsApp, Facebook, Telegram, X) need absolute URLs. With VITE_PUBLIC_SITE_URL set to the
 * deployed address (e.g. https://elections.example.org), the build writes the absolute og:image and og:url;
 * without it they stay relative, which works for most browsers but not for every preview crawler.
 */
function absoluteLinkPreview(siteUrl: string | undefined): Plugin {
  const base = (siteUrl ?? '').trim().replace(/\/+$/, '')
  return {
    name: 'absolute-link-preview',
    transformIndexHtml(html) {
      if (!/^https?:\/\/[^\s"'<>]+$/.test(base)) return html
      return html
        .replace('content="/og-image.png"', `content="${base}/og-image.png"`)
        .replace('<meta property="og:type" content="website" />', `<meta property="og:type" content="website" />
    <meta property="og:url" content="${base}/" />`)
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    absoluteLinkPreview(loadEnv(mode, process.cwd(), 'VITE_').VITE_PUBLIC_SITE_URL),
  ],
  build: {
    rollupOptions: {
      output: {
        // Vendor chunking. Route splitting (voter flow vs. admin pages) is done with dynamic imports in src/router.tsx.
        manualChunks(id) {
          const normalized = id.split('\\').join('/')
          if (normalized.includes('/node_modules/')) {
            if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) return 'react-vendor'
            if (/\/node_modules\/(react-router|react-router-dom|@remix-run)\//.test(normalized)) return 'router-vendor'
            if (/\/node_modules\/@tanstack\//.test(normalized)) return 'query-vendor'
            // Only admin forms use these, so they stay out of the voter path.
            if (/\/node_modules\/(react-hook-form|@hookform|zod)\//.test(normalized)) return 'forms-vendor'
            return undefined
          }
          return undefined
        },
      },
    },
  },
}))
