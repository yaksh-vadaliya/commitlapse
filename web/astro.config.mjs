import react from '@astrojs/react';
import { defineConfig } from 'astro/config';

export default defineConfig({
  integrations: [react()],
  // `npm run dev` passes API calls to a server started with server/compose.yaml.
  // The security policy allows fonts from this site only, so none may be written into the CSS.
  vite: { build: { assetsInlineLimit: 0 }, server: { proxy: { '/api': 'http://localhost:8080' } } },
  security: {
    // The page can only talk to the site it came from, so an opened file has nowhere to go.
    csp: {
      directives: [
        "default-src 'self'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ],
    },
  },
});
