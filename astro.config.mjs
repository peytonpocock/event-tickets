// @ts-check
import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";

// Webflow Cloud sets `base` and `build.assetsPrefix` at build time from the app's mount path
// (for example /tickets), so they are deliberately left out here. For local testing you can
// set DEV_BASE=/tickets to mimic that.
export default defineConfig({
  output: "server",
  base: process.env.DEV_BASE || undefined,
  adapter: cloudflare({ platformProxy: { enabled: true } }),
  // Requests reach the app through Webflow's proxy, so the Host header the app sees can differ
  // from the browser's Origin. Admin cookies are SameSite=Strict instead, which blocks
  // cross-site form posts from carrying a session.
  security: { checkOrigin: false },
});
