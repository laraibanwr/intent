# Intent

Distraction-free, minimalist YouTube PWA separated into independent `client/` and `server/` packages.

## Structure

```text
intent/
├── client/   # React + TypeScript + Tailwind + Vite PWA (IndexedDB via Dexie)
└── server/   # Innertube metadata/search API + yt-dlp HLS stream extractor & proxy
```

## Run Locally (Two Terminals)

Install local prerequisites once on macOS (or Linux):
```bash
brew install yt-dlp ffmpeg
```

### Terminal 1 — Backend (`server/`)
```bash
cd server
npm install
npm run dev
```
Runs on `http://localhost:3001` (or configure `PORT` in `server/.env`).

### Terminal 2 — Frontend (`client/`)
```bash
cd client
npm install
cp .env.example .env
npm run dev
```
Runs on `http://localhost:5173` and automatically connects to `http://localhost:3001` in local development (or `VITE_API_BASE_URL` if set).

## Production deployment on Cloudflare Pages

Build and preview from `client/` with `npm run build && npm run preview`. In a fresh browser session, check the manifest and service worker under **Application** in DevTools at `http://localhost:4173`.

In [Cloudflare Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), import the GitHub repository into a Pages project on the Free plan. Use these build settings.

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | `client` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Production environment variable | `VITE_API_BASE_URL=https://your-backend-url` |

Pages serves the frontend over HTTPS on its `pages.dev` domain. Vite copies `client/public/_redirects` into `dist`, where Pages uses it to serve `/watch?v=VIDEO_ID` with the SPA shell. Pages also falls back to `index.html` for other unmatched paths.

### Backend

Intent uses the Node backend in `server/` for video search and playback. Deploy `server/Dockerfile` on a host that can run the container, or run `npm ci && npm run build` from `server/` on a machine with `yt-dlp` and `ffmpeg` installed and expose it through a Cloudflare Tunnel. A named tunnel with a hostname in a Cloudflare-managed domain gives the backend a stable HTTPS URL. A Quick Tunnel is suitable for a temporary test and issues a new URL on restart.

Set `CORS_ORIGIN` to the exact HTTPS frontend origin and `PUBLIC_BASE_URL` to the HTTPS backend origin when starting the server. For a tunnel running on the same machine, set `HOST=127.0.0.1` and use `http://127.0.0.1:3001` as the tunnel target. Set `VITE_API_BASE_URL` to the backend origin in Pages and redeploy after changing it.

Check that an `OPTIONS` request to the backend `/search` with the deployed frontend's `Origin` returns `204` and the same origin in `Access-Control-Allow-Origin`. Open the live frontend, refresh `/watch?v=VIDEO_ID`, and verify search and playback.
