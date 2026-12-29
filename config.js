/* Hupage configuration: the one place to set the server address.
   API_BASE = the Cloudflare Worker URL printed by `wrangler deploy`, e.g. https://hupage-api.<your-subdomain>.workers.dev
   While it still says REPLACE-ME the app runs in demo mode only (no server). */
window.HUPAGE_CONFIG = {
  API_BASE: 'https://hupage-api.REPLACE-ME.workers.dev',
};
