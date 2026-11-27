# Build and run Bloodboard

To play immediately, use the [hosted game](https://bloodboard-match.onrender.com/). To work on the source, clone the public repository and use a current Node.js 22 release (22.12 or later) or a newer supported version.

```sh
git clone https://github.com/YDD060404/Bloodboard-public.git
cd Bloodboard-public
npm ci
npm run build
npm start
```

Open [the local game](http://127.0.0.1:8790/). The server bound by `npm start` is accessible on your own computer. To host for other devices, follow the [LAN guide](LAN.md). The hosted site is also accessible from a phone.

## What the build creates

- `dist/web/` contains the browser game, artwork, bundled coaches and a build manifest. You can open `dist/web/index.html` directly for offline play.
- `lan/engine.mjs` is the matching rules engine for the Node.js room server. Build once before starting the server or running its tests.
- `dist/web/build-info.json` contains the product version, engine and rules fingerprints, and SHA-256 hashes of the browser assets. When comparing with the [hosted manifest](https://bloodboard-match.onrender.com/build-info.json), compare the fingerprints and file hashes. The build timestamp records when each copy was assembled.

## Verify the public checkout

```sh
npm run typecheck
npm run test:network
```

The network suite starts temporary loopback servers. These checks run without a hosted room, API credentials or private match files. Some historical replay tests in `tests/` require private match fixtures and are outside this public check.

For optional components, see [online coaches](ONLINE_COACHES.md), [Sevens coaching and spectating](../online/sevens/README.md) and the [hosted room compatibility guide](HOSTED-RULES-COMPAT.zh-CN.md). Native host builds use the bridge dependencies installed under `online/node_modules`; the build script also accepts `--bridge-modules`. See [the native host builder](../scripts/build-unified-hosts.mjs).
