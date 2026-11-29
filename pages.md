# GitHub Pages setup (repo name: `autocall`)

The app is a static Vite build of `web/`. There is no hosted demo at the moment; run it locally (see the README Quick start). A GitHub Pages workflow is in the repo and can publish `web/dist`, but on 29 Nov 2026 (Asia/Nicosia) no URL served the app: `https://solwhalelabs.github.io/autocall/` redirected to `https://solwhalelabs.com/autocall/`, which returned HTTP 404 (the site-wide upgrading page, not the app). Until a demo page is added, do not treat either URL as a live demo.

If the GitHub repository is renamed, change `/autocall/` to `/<repo-name>/` in `web/package.json` (`build:pages`), `.github/workflows/pages.yml`, and `web/vite.config.ts` (via `PAGES_BASE`), then rebuild.

## Recommended: GitHub Actions (already in the repo)

The workflow `.github/workflows/pages.yml` builds `web/` with `PAGES_BASE=/autocall/` and publishes `web/dist`. It runs on pushes to `main` and on `workflow_dispatch`.

To (re)enable or debug:

1. Open the repo → **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **GitHub Actions** (not "Deploy from a branch").
3. Push to `main` (or run the workflow from the Actions tab: **Deploy GitHub Pages** → **Run workflow**).
4. Wait for the workflow to go green. The site URL appears on the Pages settings page and on the workflow summary.
5. After a demo URL is added and serving the app, confirm it loads and that assets (JS/CSS) are not 404s — a 404 usually means `PAGES_BASE` does not match the repo name. Until then, run the web app locally (`cd web && npm run dev`).

Local equivalent of the Pages build:

```bash
cd web
npm ci
npm run build:pages    # writes web/dist with base /autocall/
```

`web/.env.production` supplies the Solana devnet RPC, mUSDC mint, Spark faucet and the keeper pubkey. There are no secrets in that file.

## Fallback: deploy from a branch (no Actions)

If Actions cannot be enabled, you can build and publish the static files from a branch. **Do not use `rm -rf docs` at the repo root.** That directory already holds `DEVNET-PROOF.md`, architecture notes and screenshots, which must not be replaced by the Vite `dist` output.

If this fallback is ever needed, publish the built files to a dedicated folder (for example `pages-dist/`) or a `gh-pages` branch, not to `docs/`. Prefer Actions so built files stay out of `main`.

## What Pages does *not* host

The keeper (`npm run keeper`) is a long-running Node process and is not part of the static site. It stays on a host machine (planned to run through 15 Dec 2026, the end of judging). Builder keypairs never go in this repository.
