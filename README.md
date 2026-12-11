# Hirotaka Clone

A browser-rendered frontend reconstruction tool. The dashboard is a static GitHub Pages site; the API runs on Cloudflare Workers using Cloudflare Browser Run (formerly Browser Rendering).

## Included

- Rendered HTML capture after client-side JavaScript runs.
- Same-site multi-page discovery with configurable crawl depth and page cap.
- Captures publicly requested images, SVG, fonts, CSS and JavaScript resources.
- ZIP export with HTML pages, captured assets and a README.
- Dark dashboard, Privacy Policy, Terms of Service, Cookie Policy and a consent banner.

## Deploy the Cloudflare backend

Requirements: a Cloudflare account with Browser Run enabled.

1. Open Cloudflare and enable Browser Run for your account.
2. In `worker/`, install dependencies with `npm install`.
3. Edit `ALLOWED_ORIGIN` in `worker/wrangler.toml`. The GitHub Pages origin is `https://hirotakaio.github.io` (the project URL includes `/Clone/`, but CORS uses the origin only).
4. Run `npx wrangler login`, then `npx wrangler deploy` from `worker/`.
5. Test the returned Worker URL at `/api/health`.

The Worker uses the Cloudflare Browser Run browser binding named `BROWSER`. Cloudflare's current Puppeteer package is installed as `@cloudflare/puppeteer`.

## Deploy the GitHub Pages frontend

1. In GitHub repository Settings → Pages, choose **GitHub Actions** as the source.
2. Edit `assets/app.js` and replace `https://YOUR-WORKER.your-subdomain.workers.dev` with the deployed Worker URL.
3. Confirm `ALLOWED_ORIGIN` in `worker/wrangler.toml` is `https://hirotakaio.github.io`.
4. Push the reviewed changes to `main`. The Pages workflow publishes the frontend.

Expected project URL: `https://hirotakaio.github.io/Clone/`.

For automatic Worker deployment, add repository Actions secrets named `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The Worker workflow uses these secrets; never put API tokens in frontend files.

## Safety and security

This app is intended only for websites you own or have explicit permission to reproduce. It rejects localhost, common private/reserved IP literals and non-HTTP(S) schemes, and blocks browser requests to disallowed hostnames. It does not bypass authentication, paywalls, access controls, or private-network protections.

The hostname checks are defense-in-depth, not a complete DNS-rebinding or network-isolation guarantee. Review Cloudflare's current outbound network controls and configure Cloudflare rate limiting/WAF before exposing the Worker publicly. The backend is a public API protected by origin checks, not user authentication; CORS alone is not an access-control system.

## Resource limits

The UI offers a configurable page count up to 50, with depth up to 4. The Worker also caps captured assets (300) and total asset bytes (25 MB). Cloudflare currently documents 10 minutes of Browser Run time per day on the Workers Free plan, up to 3 concurrent browser sessions, and a 60-second browser timeout. Actual capacity also depends on target site speed and Worker limits. Large crawls may time out; a durable job queue and object storage are needed for reliable large-scale jobs.

## Known limitations

This is a best-effort frontend reconstruction, not a source-code decompiler. Server-side code, private APIs, login sessions, application data, some canvas/WebGL rendering, and some third-party resources cannot be exported reliably. CSS files may retain remote asset references. Review links, forms, scripts, asset licenses and responsive behavior before publishing.

Privacy, Terms and Cookie pages are starter templates, not legal advice. Add the operator's real contact details and review the disclosures for the actual deployment and jurisdictions.
