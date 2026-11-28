import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

function localApiPlugin() {
  return {
    name: 'local-vercel-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();

        const pathname = new URL(req.url, 'http://localhost').pathname;
        const moduleId = `${pathname}.js`;

        try {
          if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const raw = Buffer.concat(chunks).toString('utf8');
            try { req.body = raw ? JSON.parse(raw) : {}; }
            catch { req.body = {}; }
          }

          // سازگاری کوچک با response helperهای Vercel Functions
          res.status = (code) => { res.statusCode = code; return res; };
          res.json = (value) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(value));
            return res;
          };

          const mod = await server.ssrLoadModule(moduleId);
          if (typeof mod.default !== 'function') {
            res.statusCode = 404;
            res.end('API handler not found');
            return;
          }
          await mod.default(req, res);
        } catch (error) {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
          }
          if (!res.writableEnded) res.end(JSON.stringify({ error: error.message || 'Local API error' }));
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // بارگذاری متغیرها برای Vite و APIهای محلی؛ کلیدها فقط روی سرور محلی خوانده می‌شوند.
  const env = loadEnv(mode, process.cwd(), '');
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }

  return {
    plugins: [react(), localApiPlugin()],
    build: {
      target: 'es2020',
      chunkSizeWarningLimit: 1200, // SDK صوتی Agora حدود ۱ مگابایت است و فقط هنگام تماس لود می‌شود
      rollupOptions: { output: { manualChunks: { react: ['react', 'react-dom'] } } },
    },
  };
});
