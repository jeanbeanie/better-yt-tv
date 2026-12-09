<h1 align="center">YT Catchup</h1>
 
<p align="center">
  <a href="https://github.com/jeanbeanie/better-yt-tv/tags"><img src="https://img.shields.io/github/v/tag/jeanbeanie/better-yt-tv?label=release&amp;sort=semver" alt="Latest release" /></a>
  <a href="https://github.com/jeanbeanie/better-yt-tv/actions/workflows/ci.yml"><img src="https://github.com/jeanbeanie/better-yt-tv/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jeanbeanie/better-yt-tv" alt="License" /></a>
  <a href="https://ytcatchup.com"><img src="https://img.shields.io/website?url=https%3A%2F%2Fytcatchup.com&amp;label=live" alt="Live site" /></a>
</p>
 
A personal YouTube viewing dashboard that lets you watch the most recent uploads from only the channels you're subscribed to. You can also build custom Lists from a hand picked set of channels, like programming your own TV stations. Think of YTCatchup as a TV queue for your subscriptions.
 
Live at [ytcatchup.com](https://ytcatchup.com) (invite only). No invite? Try the demo at [ytcatchup.com/demo](https://ytcatchup.com/demo). GIF and screenshots of the full app below!
 
<p align="center">
  <img src="docs/ytcatchup_demo.gif" alt="YT Catchup demo" />
</p>

## Features
 
- **All**: the main queue, recent uploads across all your enabled channels, in round-robin order.
- **Lists**: custom lists that scope the queue to a subset of your subscribed channels.
- **Settings**: per channel preferences (enable/disable in All, enable/disable Live, exclude Shorts), with bulk edit controls.
- **Catch-up mode**: autoplay straight through your unwatched videos instead of picking each one manually.
- **Changelog**: a page summarizing what shipped, grouped by date.
- **Demo**: a no login demo at `/demo` that runs on sample channels, videos and lists and never calls the real API.
  
## Engineering highlights
 
- **Built to run on YouTube's free daily quota**: the queue is served from videos cached in Postgres, with a refresh time tracked per channel, so the YouTube Data API is only called to refresh stale channels or resync subscriptions.
- **Secure Google login**: an OAuth state check protects the login flow against CSRF, and Google refresh tokens are encrypted at rest, kept separate from the app's own session cookie.
- **Tested and checked in CI**: Vitest and React Testing Library tests, plus lint and accessibility checks (jsx-a11y, vitest-axe), run on every pull request with GitHub Actions.
- **Observability**: an admin dashboard with live YouTube quota tracking and a refresh kill switch, plus Grafana dashboards on real usage data.
 
## Screenshots
 
<details>
<summary>Show screenshots</summary>
**All**: the main queue, recent uploads across all your enabled channels, in round-robin order.
<p align="center">
  <img src="docs/screenshots/1-landing.png" alt="All queue" width="900" />
</p>
**Lists**: custom lists that scope the queue to a subset of your subscribed channels.
<p align="center">
  <img src="docs/screenshots/2-lists.png" alt="Lists" width="900" />
</p>
**Settings: Channels**: per-channel preferences (enable/disable in All, enable/disable Live, exclude Shorts), with bulk-edit controls.
<p align="center">
  <img src="docs/screenshots/3-settings-channels.png" alt="Settings: Channels" width="900" />
</p>
**Settings: Lists**: manage which channels belong to each list.
<p align="center">
  <img src="docs/screenshots/4-settings-lists.png" alt="Settings: Lists" width="900" />
</p>
**Admin**: YouTube quota usage, the refresh kill switch, and invite management.
<p align="center">
  <img src="docs/screenshots/5-admin.png" alt="Admin" width="900" />
</p>
</details>

## Tech stack
 
### Frontend
- Vite + React + TypeScript SPA
- Custom `Player` component built around the YouTube IFrame API for managing playback, watched state, and autoplay.
### Backend
- Node/Express API (TypeScript) for handling Google/YouTube OAuth, storing encrypted refresh tokens, and syncing the user's subscriptions into Postgres.
### Database
- Postgres does the heavy lifting: joining cached videos with watched state and filtering per user preferences directly in SQL, leaving the API to handle round-robin ordering and queue shaping.
## Getting started
 
1. Install dependencies:
```bash
   pnpm install
```
2. Set up environment files:
```bash
   cp .env.example .env
   cp .env.dbmate.example .env.dbmate
   cp client/.env.example client/.env
```
   Fill in `.env` with a Google OAuth client ID/secret (for Google/YouTube login) and generate a value for `TOKEN_ENCRYPTION_KEY`.
3. Start Postgres and apply migrations:
```bash
   pnpm db:up
```
4. Run the app (client + server together):
```bash
   pnpm dev
```
 
## Scripts
 
| Command | What it does |
|---|---|
| `pnpm dev` | Runs the client (Vite) and server (`tsx watch`) together |
| `pnpm db:up` | Applies pending Postgres migrations via dbmate |
| `pnpm db:status` | Shows migration status |
| `pnpm db:new` | Creates a new migration file |
| `pnpm --filter client build` | Type-checks and builds the client for production |
| `pnpm --filter client lint` | Lints the client |
| `pnpm --filter client test` | Runs client tests (vitest + React Testing Library) |
| `pnpm --filter server lint` | Lints the server |
| `pnpm --filter server test` | Runs server tests (vitest) |
| `pnpm test` | Runs the client, server and release script tests one after another, stopping at the first failure |
| `pnpm db:status:production` | Shows migration status against the production database |
| `pnpm db:up:production` | Applies pending migrations to the production database |
| `pnpm format` | Formats the repo with Prettier |
| `pnpm format:check` | Checks formatting without writing any file |
| `pnpm release [minor\|patch] [--dry-run]` | Edits the version and changelog marker for a release, prints the git commands, never runs git. See CONTRIBUTING |
| `pnpm release:tag` | Prints the commands to tag a merged release |
| `pnpm test:scripts` | Runs the release script tests (vitest) |
 
## TODO / Future additions
 
- Independent `pg_dump` backup script for the production database, separate from whatever Railway's managed Postgres provides by default
- Prune channels whose uploads playlist 404s from `channel_recent_cache_state` and `user_subscriptions`, since they currently just fail and retry indefinitely every ttl cycle
- Export/import for Lists, with the option to subscribe to any channels in an imported list you're not already subscribed to
- Remove saved video keys (`betterYtTv.selectedVideoId.list.<id>` and the demo `betterYtTv.demo.selectedVideoId.list.<id>`) of deleted lists from localStorage, the home page still sends them in its resume hint, demo created lists leave one behind on every refresh because the demo store is in memory
- Reduce the load of `GET /api/lists/summary`, it reads every cached video of every list on each home visit and builds the queues in JS, so it grows with cached videos, try counting in SQL and selecting title and thumbnail only for the featured rows
 
