# mesh-client-reticulum sidecar

Headless Reticulum/LXMF daemon spawned by sarmesh Electron main process.

## Prerequisites

Install [rustup](https://rustup.rs/). The toolchain is pinned in `rust-toolchain.toml` (1.98.1, edition 2024), so rustup installs that exact release the first time you build here. See [docs/development-environment.md](../docs/development-environment.md#reticulum-sidecar-optional).

## Build

**First-time setup**: from the sarmesh repo root, clone the repo-local `.rsstack/` workspace at its pins and apply overlays:

```bash
./scripts/clone-ratspeak-stack.sh
```

That checks out `rsReticulum` / `rsLXMF` / `rsNomad` / `rsLXST` / `lrgp-rs` under `.rsstack/` at the commits pinned in `scripts/lib/ratspeak-stack-pins.sh` (`RS_RETICULUM_REF` / `RS_LXMF_REF` / `RS_NOMAD_REF` / `RS_LXST_REF` / `RS_LRGP_REF` override one pin for a single run). Open upstream feature PRs needed before they land on `main` (e.g. ReplyFile, multi-file LXMF attachments) are applied as overlays; see [patches/README.md](patches/README.md). Peer default avatars use [LXMFace](https://github.com/ratspeak/LXMFace) in the **renderer** (`src/renderer/lib/reticulum/lxmface.ts`), not this sidecar.

**Default (stub stack)** — builds without `--features rns-stack`; Cargo still requires the `.rsstack/` checkouts on disk (CI runs `clone-ratspeak-stack.sh`; locally use the script above):

```bash
pnpm run reticulum:sidecar:build
```

**Full rsReticulum + rsLXMF + rsNomad + rsLXST + lrgp-rs** — repo-local workspace (Ratspeak crates + Colorado-Mesh rsNomad + LXST voice + LRGP games):

```
sarmesh/
  .rsstack/
    rsReticulum/
    rsLXMF/
    rsLXST/
    lrgp-rs/
    rsNomad/
  reticulum-sidecar/
```

Prefer `./scripts/clone-ratspeak-stack.sh` (or `./scripts/ensure-rsReticulum-patches.sh` on an existing `.rsstack` tree). Individual apply scripts remain for single-overlay work:

```bash
./scripts/apply-rsReticulum-packet-tap.sh
./scripts/apply-rsReticulum-auto-beacon-utun.sh
./scripts/apply-rsReticulum-ble-rnode-pairing-transition-debounce.sh
./scripts/apply-rsReticulum-discovery-announce-egress.sh
./scripts/apply-rsLXMF-propagation-sync-peering.sh
./scripts/apply-rsLXMF-propagation-node-policy-setters.sh
./scripts/apply-rsLXMF-propagation-node-deferred-messagestore-load.sh
```

See [patches/README.md](patches/README.md) for overlay regen against the pinned commits and for moving a pin.

```bash
cd reticulum-sidecar
cargo build --release --features rns-stack
```

Optional: `--features rns-stack,rns-serial,rns-ble,rns-rnode-tcp`

## Dev

```bash
pnpm run reticulum:sidecar:dev
curl -s http://127.0.0.1:19437/api/v1/status
```

Or **Reticulum tab → Connection → Start stack** (sidecar must be running before identity or Network configuration).

**Startup order (listen-first):** bootstrap persist → bind HTTP → accept `/api/v1/status` (`status: ok`) → `attach_live` (RNS/LXMF; sets `rns_ready` / `lxmf_ready`). PN messagestore loads in the background; local-prop serve waits for that load. Electron health polls `status: ok` only — not the ready flags.

## Lint and coverage

Toolchain components (`clippy`, `rustfmt`, `llvm-tools-preview`) come from [`rust-toolchain.toml`](rust-toolchain.toml).

| Command | Purpose |
| ------- | ------- |
| `pnpm run reticulum:sidecar:fmt` | `cargo fmt` |
| `pnpm run reticulum:sidecar:fmt:check` | `cargo fmt --check` |
| `pnpm run reticulum:sidecar:clippy` | Clippy stub build (`-D warnings`) |
| `pnpm run reticulum:sidecar:clippy:full` | Clippy with `rns-stack,rns-ble,rns-rnode-tcp` |
| `pnpm run reticulum:rsnomad:fmt:check` | Sibling `rsNomad` `cargo fmt --check` |
| `pnpm run reticulum:rsnomad:clippy` | Sibling `rsNomad` Clippy (`-D warnings`) |
| `pnpm run check:reticulum-sidecar` | Pre-commit: rsNomad + sidecar fmt/clippy/test |
| `pnpm run reticulum:sidecar:coverage` | Optional local HTML coverage (`cargo llvm-cov`; no threshold) |

Install coverage tooling once: `cargo install cargo-llvm-cov`.

- **Pre-commit** runs sibling `rsNomad` fmt/clippy plus sidecar stub fmt/clippy/test when `cargo` is on `PATH` (no coverage).
- **CI lint** (`reticulum-sidecar.yaml`): `rsNomad` fmt/clippy, then full-feature sidecar `fmt --check` + Clippy.
- **CI coverage** (`tests.yaml`): `cargo llvm-cov --fail-under-lines 45` when sidecar paths change (ratchet toward ~52%; ignores `rsReticulum`/`rsLXMF`/`rsNomad` path deps).
- **Ratspeak / Nomad / LXST / LRGP siblings:** `scripts/clone-ratspeak-stack.sh` checks out `rsReticulum` / `rsLXMF` / `rsNomad` / `rsLXST` / `lrgp-rs` at their pins (`RS_*_REF` overrides one for a single run); overlays must apply for rsReticulum/rsLXMF.
- **Locked builds:** CI runs every sidecar `cargo` build, test and clippy with `--locked`, so `Cargo.lock` is part of the pin.
- **Advisory floors:** `serde_json` (1.0.157), `tokio` (1.53.3) and `rustix` (1.1.6) are locked at or above the patch releases that fixed their RustSec advisories; `src/main/reticulum-sidecar-pins.contract.test.ts` fails if a lock refresh goes below them. Update one crate with `cargo update -p <crate>` from this directory with the pinned Ratspeak stack cloned, then check that `cargo metadata --locked` accepts the lock.

## API

[docs/reticulum-sidecar-ipc.md](../docs/reticulum-sidecar-ipc.md)

## License

AGPL-3.0-or-later (separate process from GPL-3.0-or-later sarmesh app).
