# WPC VPN — Desktop App

Geometry Dash–styled Electron wrapper for `wpc`. One toggle: install Homebrew if missing, install Cloudflare WARP if missing, register the device, switch to full-device mode, connect.

## Run from source

```bash
cd app
npm install
npm start
```

## Build a `.app` / `.dmg`

```bash
npm install
npm run build:mac
```

Output lands in `app/dist/`.

## What the toggle does

1. Looks for `warp-cli` in `/Applications/Cloudflare WARP.app/...` and PATH.
2. If WARP is missing, finds `brew` (`/opt/homebrew/bin/brew` or `/usr/local/bin/brew`).
3. If `brew` is missing, opens Terminal to run the official Homebrew installer (needs your password — that part can't be done silently inside an Electron sandbox).
4. `brew install --cask cloudflare-warp`.
5. `warp-cli registration new` (if needed).
6. `warp-cli mode warp` (falls back to `warp+doh`).
7. `warp-cli connect` and waits for the tunnel.

Closing the window disconnects the tunnel.
