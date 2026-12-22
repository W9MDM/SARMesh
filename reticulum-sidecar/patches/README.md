# rsReticulum / rsLXMF overlays

Patches applied on top of [ratspeak/rsReticulum](https://github.com/ratspeak/rsReticulum) / [ratspeak/rsLXMF](https://github.com/ratspeak/rsLXMF) checkouts for sarmesh `rns-stack` builds (`.rsstack/rsNomad` from [Colorado-Mesh/rsNomad](https://github.com/Colorado-Mesh/rsNomad) is also required for Nomad hosting; no sarmesh overlay today). Checkouts live in the repo-local `.rsstack/` gitignored workspace, keeping a standalone `rsReticulum` mirror (if present) pristine.

`scripts/clone-ratspeak-stack.sh` checks every `.rsstack/` repo out at the commit pinned in [`scripts/lib/ratspeak-stack-pins.sh`](../../scripts/lib/ratspeak-stack-pins.sh) and applies these overlays (fails loud if a patch will not apply). Nothing floats: a sidecar build changes only when that file does. `RS_RETICULUM_REF` / `RS_LXMF_REF` / `RS_NOMAD_REF` / `RS_LXST_REF` / `RS_LRGP_REF` override one pin for a single run (bisect, or trying a candidate; `origin/main` floats that repo for the run). CI and `pnpm run update` never set them. Per-overlay **Base commit** tables below record the commit each patch was last regenerated against.

## Pinned commits

SARMesh used to float these repos to `origin/main`. In 2026-09, rsReticulum `a90f7e1` and `92b91d6` changed lines `rsReticulum-path-medium-slots.patch` anchors on, no release could be cut, and SARMesh stopped shipping the sidecar. The pins below are the set the sidecar last built green against (2026-09-15), which is also the set `reticulum-sidecar/Cargo.lock` was generated from.

| Repo | Pinned commit | Why this commit |
| ---- | ------------- | --------------- |
| [ratspeak/rsReticulum](https://github.com/ratspeak/rsReticulum) | `9bc7ee5ff9caf04cfb3ba5a50bd19394aeaf9d33` | 2026-09-05 checkpoint, rns 1.2.0; base of the reply-file overlay |
| [ratspeak/rsLXMF](https://github.com/ratspeak/rsLXMF) | `d7da7f34aaf14761566cc2fb446b503093fd1612` | Same checkpoint, lxmf-core 1.2.0, qualified against the rsReticulum pin |
| [Colorado-Mesh/rsNomad](https://github.com/Colorado-Mesh/rsNomad) | `786f989a9f7bddb6e0a4b60c362ff37af44023d2` | NomadNet 1.4.1 `/media` merge; first commit whose nomad-core depends on `libc`, as the lock does |
| [ratspeak/rsLXST](https://github.com/ratspeak/rsLXST) | `f45e119bed3987b1cb8a73333413384b20e92e06` | Same checkpoint, lxst 0.2.0 |
| [ratspeak/lrgp-rs](https://github.com/ratspeak/lrgp-rs) | `88c8665e1e7e1ad710e53e8da6425f3dbe4f5856` | The v0.4.1 release |

The Rust toolchain is pinned too: `reticulum-sidecar/rust-toolchain.toml` names an exact release, and every workflow that installs Rust passes the same version.

### Moving a pin

1. Run `RS_RETICULUM_REF=<candidate> ./scripts/clone-ratspeak-stack.sh` (or the matching `RS_*_REF`). Every overlay must apply; regenerate any that do not (see each overlay below).
2. Path crates point at `../rsReticulum` with a version requirement, so move rsLXMF, rsNomad and rsLXST to commits that accept the new rsReticulum version.
3. From `reticulum-sidecar/`: `cargo test --features rns-stack,rns-ble,rns-rnode-tcp`, `cargo clippy --all-targets --features rns-stack,rns-ble,rns-rnode-tcp -- -D warnings`, and `cargo update --workspace` if a path crate's dependencies changed (CI builds with `--locked`).
4. Update `scripts/lib/ratspeak-stack-pins.sh` and the table above in the same commit; `scripts/clone-ratspeak-stack.test.mjs` fails if they disagree.

`pnpm run update` reports how many upstream commits each pin is behind.

## Development — overlays/patches

Overlays require **git checkouts** in the repo-local `.rsstack/` workspace (not a bare Cargo cache path):

- `.rsstack/rsReticulum`, `.rsstack/rsLXMF`, `.rsstack/rsNomad`, `.rsstack/rsLXST`, `.rsstack/lrgp-rs`, each at its pin unless its `RS_*_REF` is set

**First-time setup:**

```bash
# From sarmesh repo root: clones the .rsstack workspace at the pins and applies known overlays
./scripts/clone-ratspeak-stack.sh
# Or ensure patches on an existing .rsstack tree:
./scripts/ensure-rsReticulum-patches.sh
```

Apply a single overlay when developing that patch:

```bash
./scripts/apply-rsReticulum-discovery-announce-egress.sh
git -C .rsstack/rsReticulum status --short
```

If a patch is skipped or conflicts after moving a pin, CI/`ensure-rsReticulum-patches.sh` will fail. Rebase the overlay, regenerate the `.patch` file per the section below, then re-run the apply script.

## rsReticulum-reply-file-query-metadata.patch

Carry [ratspeak/rsReticulum#26](https://github.com/ratspeak/rsReticulum/pull/26) on the pinned commit: `RequestOutcome::ReplyFile`, `pack_file_name_metadata`, 4-arg `set_request_handler_ex` (remote identity), and `LinkClient::query` Resource metadata. Required for Colorado-Mesh/rsNomad NomadNet `/file` and `/media` response Resources.

| Field | Value |
| ----- | ----- |
| **Base commit** | `9bc7ee5ff9caf04cfb3ba5a50bd19394aeaf9d33` (`ratspeak/rsReticulum` `origin/main`) |
| **Upstream PR** | https://github.com/ratspeak/rsReticulum/pull/26 |

**Adds (8 files):**

- `crates/rns-runtime/src/link_manager.rs` — `ReplyFile`, `pack_file_name_metadata`, handler remote identity
- `crates/rns-runtime/src/link_client.rs` — query metadata / `LinkQueryResponse`
- `crates/rns-runtime/src/{lib,reticulum,rncp}.rs` — re-exports and call sites
- `crates/rns-tools/src/commands/{rnpath,rnstatus}.rs` — tool updates
- `api/snapshots/rns-runtime.txt` — API snapshot

### Apply locally

```bash
./scripts/apply-rsReticulum-reply-file-query-metadata.sh
```

### Regenerate

```bash
# From a clean checkout of the pinned commit:
gh pr diff 26 --repo ratspeak/rsReticulum \
  > reticulum-sidecar/patches/rsReticulum-reply-file-query-metadata.patch
git -C .rsstack/rsReticulum apply --check \
  "$(pwd)/reticulum-sidecar/patches/rsReticulum-reply-file-query-metadata.patch"
```

### Sunset

When [ratspeak/rsReticulum#26](https://github.com/ratspeak/rsReticulum/pull/26) merges and a pin moves to a commit that includes it, remove this patch, `scripts/apply-rsReticulum-reply-file-query-metadata.sh`, the apply-list entry, and the `RATSPEAK_PATCH_ENTRIES` row.

## rsReticulum-packet-tap.patch

Wire packet tap API for the Reticulum Stats/Sniffer panel (`wire_packet` WebSocket events, `GET /api/v1/packets`).

| Field | Value |
| ----- | ----- |
| **Base commit** | `47dbbf1febc0a9d3259f179a0512d9b56bb2320d` (`ratspeak/rsReticulum` `origin/main`) |
| **Upstream PR** | https://github.com/ratspeak/rsReticulum/pull/10 |

**Adds (4 files):**

- `crates/rns-transport/src/messages.rs` — `PacketTapDirection`, `PacketTapEvent`, `SetPacketTap`
- `crates/rns-transport/src/actor/mod.rs` — tap storage, RX/TX emit
- `crates/rns-transport/src/actor/inbound.rs` — RX tap on inbound
- `crates/rns-runtime/src/reticulum.rs` — `ReticulumHandle::register_packet_tap`

### Apply locally

From sarmesh repo root (`.rsstack/rsReticulum` required):

```bash
./scripts/apply-rsReticulum-packet-tap.sh
```

### Regenerate

Regenerate against the pinned commit (record the short SHA in the PR):

```bash
cd .rsstack/rsReticulum
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
# apply local packet-tap edits, then:
git diff -- \
  crates/rns-runtime/src/reticulum.rs \
  crates/rns-transport/src/messages.rs \
  crates/rns-transport/src/actor/mod.rs \
  crates/rns-transport/src/actor/inbound.rs \
  > ../../reticulum-sidecar/patches/rsReticulum-packet-tap.patch
# smoke-check on a clean tip clone:
git -C /tmp/rsReticulum-patch-test checkout --detach <pinned commit>
git -C /tmp/rsReticulum-patch-test apply --check ../../reticulum-sidecar/patches/rsReticulum-packet-tap.patch
```

### Sunset

When the upstream PR merges and a pin moves to a commit that includes it, remove this patch and drop the apply step from `clone-ratspeak-stack.sh` / `ensure-rsReticulum-patches.sh`.

## rsReticulum-auto-beacon-utun.patch

Skip macOS/iOS VPN tunnel interfaces (`utun*`, `ipsec*`, `ppp*`) for AutoInterface link-local enumeration; per-interface exponential backoff and WARN→DEBUG downgrade on repeated beacon TX failures (fixes ENOBUFS log spam on macOS VPN utun).

| Field | Value |
| ----- | ----- |
| **Base commit** | `9928abed269a83ec5a7ef165ff1142d938cad706` |
| **Upstream PR** | https://github.com/ratspeak/rsReticulum/pull/11 |

**Modifies (1 file):**

- `crates/rns-interface/src/auto.rs` — tunnel iface filter, beacon TX backoff, log downgrade

### Apply locally

From sarmesh repo root (`.rsstack/rsReticulum` required):

```bash
./scripts/apply-rsReticulum-auto-beacon-utun.sh
```

Apply after the packet-tap patch when both overlays are needed:

```bash
./scripts/apply-rsReticulum-packet-tap.sh
./scripts/apply-rsReticulum-auto-beacon-utun.sh
```

### Regenerate

Regenerate against the pinned commit (record the short SHA in the PR):

```bash
cd .rsstack/rsReticulum
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
# after implementing the utun filter/backoff, then:
git diff -- crates/rns-interface/src/auto.rs \
  > ../../reticulum-sidecar/patches/rsReticulum-auto-beacon-utun.patch
git -C /tmp/rsReticulum-patch-test checkout --detach <pinned commit>
git -C /tmp/rsReticulum-patch-test apply --check ../../reticulum-sidecar/patches/rsReticulum-auto-beacon-utun.patch
```

### Sunset

When [ratspeak/rsReticulum#11](https://github.com/ratspeak/rsReticulum/pull/11) merges and a pin moves to a commit that includes it, remove this patch and drop the apply step (same as packet-tap).

## Removed: rsReticulum-link-client-nomad.patch

Sunset when upstream `origin/main` moved `LinkClient::query` to handler-free `resolve_destination_on_transport` (no HasPath gate, no temporary announce handlers): the overlay's `discover_remote_public_key` + `await_path` + announce-handler GC is fully superseded. [ratspeak/rsReticulum#14](https://github.com/ratspeak/rsReticulum/pull/14) was closed as superseded; sarmesh no longer carries the overlay or `scripts/apply-rsReticulum-link-client-nomad.sh`. Tracked entry removed from `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh` after sunset confirmation.

## rsReticulum-link-client-proof-budget.patch

Keep `LinkClient::query` proof wait on the **remaining overall deadline** (v5.25.0 / release parity). Earlier overlays capped at `establishment_timeout` (hops×6) or `max(establishment, 30s)` and false-failed multi-hop TCP hub Nomad pages (e.g. Northern Ireland) that need the rest of the MeshChat 45s window. The apply script migrates those older caps to remaining-deadline.

At the pinned commit, proof wait is `timeout(time_remaining(deadline)?, wait_for_valid_proof(...))`. The apply script is a **no-op** in that case; keep the patch for older pins.

| Field | Value |
| ----- | ----- |
| **Upstream PR** | (sarmesh local) |

### Apply locally

```bash
./scripts/apply-rsReticulum-link-client-proof-budget.sh
```

## Removed: rsReticulum-rnode-tcp-activity-keepalive.patch

Sunset when upstream landed `RNodeIdleProbe` (`88d3d38`, *rnode: restore TCP application idle probes*). [ratspeak/rsReticulum#15](https://github.com/ratspeak/rsReticulum/pull/15) was closed as superseded; sarmesh no longer carries that overlay (the pinned commit already includes idle probes). Tracked entry removed from `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh` after sunset confirmation.

## rsReticulum-ble-rnode-pairing-transition-debounce.patch

Debounce BLE RNode reconnect after mid-SMP disconnect (`BLE pairing in progress`): wait **30s** instead of **1s** so macOS/Windows OS passkey dialogs are not re-fired while the user enters the PIN.

| Field | Value |
| ----- | ----- |
| **Base commit** | `70b7399` (`ratspeak/rsReticulum` `origin/main`) |
| **Upstream PR** | https://github.com/ratspeak/rsReticulum/pull/20 |

**Modifies (1 file):**

- `crates/rns-interface/src/ble_rnode.rs` — `PAIRING_TRANSITION_RETRY_WAIT = 30`

### Apply locally

From sarmesh repo root (`.rsstack/rsReticulum` required):

```bash
./scripts/apply-rsReticulum-ble-rnode-pairing-transition-debounce.sh
```

Apply after the other rsReticulum overlays when rebuilding against the pinned commit:

```bash
./scripts/apply-rsReticulum-packet-tap.sh
./scripts/apply-rsReticulum-auto-beacon-utun.sh
./scripts/apply-rsReticulum-ble-rnode-pairing-transition-debounce.sh
./scripts/apply-rsReticulum-discovery-announce-egress.sh
```

### Regenerate

Regenerate against the pinned commit (record the short SHA in the PR):

```bash
cd .rsstack/rsReticulum
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
# apply local debounce edit, then:
git diff -- crates/rns-interface/src/ble_rnode.rs \
  > ../../reticulum-sidecar/patches/rsReticulum-ble-rnode-pairing-transition-debounce.patch
```

### Sunset

When [ratspeak/rsReticulum#20](https://github.com/ratspeak/rsReticulum/pull/20) merges and a pin moves to a commit that includes it, remove this patch and drop the apply step from `clone-ratspeak-stack.sh` / `ensure-rsReticulum-patches.sh`.

## rsReticulum-ble-rnode-bond-desync.patch

Halt BLE RNode reconnect when CoreBluetooth reports **Peer removed pairing information**, and skip the TX-char SMP probe on reconnect after a successful session in the same task (fall back to pairing if subscribe fails with auth). Apply **after** the pairing-transition debounce overlay.

| Field | Value |
| ----- | ----- |
| **Base commit** | `199eeb4` (`ratspeak/rsReticulum` `origin/main`) + `rsReticulum-ble-rnode-pairing-transition-debounce.patch` |
| **Upstream PR** | https://github.com/ratspeak/rsReticulum/pull/21 |

The upstream PR is **standalone off `main`** (independent of [#20](https://github.com/ratspeak/rsReticulum/pull/20) — the bond-desync code does not touch `PAIRING_TRANSITION_RETRY_WAIT`). The local overlay is regenerated on top of the pairing-transition debounce overlay against the generation-owner BLE connect path (`DesktopPairingTrigger` / `run_generation_operation`), so apply it **after** that overlay here.

**Modifies (1 file):**

- `crates/rns-interface/src/ble_rnode.rs` — `is_bond_removed_error`, `session_already_bonded`, reconnect halt

### Apply locally

```bash
./scripts/apply-rsReticulum-ble-rnode-pairing-transition-debounce.sh
./scripts/apply-rsReticulum-ble-rnode-bond-desync.sh
```

## rsReticulum-discovery-announce-egress.patch

Register `rnstransport.discovery.interface` as a local destination before announcing, and defer `Announcer::register` until the discoverable interface online latch is true. Without this, Boundary hubs such as **rmap.world** silently drop discovery announces (non-local + no path), and BLE RNode can consume a multi-hour `announce_interval` on a no-op TX while still connecting.

| Field | Value |
| ----- | ----- |
| **Base commit** | `9928abed269a83ec5a7ef165ff1142d938cad706` (after prior overlays) |
| **Upstream PR** | https://github.com/ratspeak/rsReticulum/pull/19 |

**Modifies (3 files):**

- `crates/rns-runtime/src/reticulum.rs` — online latch on `LocalDiscoveryInterface`, `take_online_discovery_interfaces`, `discovery_local_destination_registration`, deferred announcer
- `crates/rns-transport/src/actor/mod.rs` — outbound discovery announce egress regression tests
- `crates/rns-transport/src/discovery/announcer.rs` — RateLimit-after-discard regression test

### Apply locally

From sarmesh repo root (`.rsstack/rsReticulum` required):

```bash
./scripts/apply-rsReticulum-discovery-announce-egress.sh
```

Apply **after** the other rsReticulum overlays (packet-tap also touches `reticulum.rs`):

```bash
./scripts/apply-rsReticulum-packet-tap.sh
./scripts/apply-rsReticulum-auto-beacon-utun.sh
./scripts/apply-rsReticulum-ble-rnode-pairing-transition-debounce.sh
./scripts/apply-rsReticulum-discovery-announce-egress.sh
```

### Regenerate

Regenerate against the pinned commit (record the short SHA in the PR):

```bash
# After applying prior overlays on tip, implement the discovery fix, then:
cd .rsstack/rsReticulum
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
git diff -- \
  crates/rns-runtime/src/reticulum.rs \
  crates/rns-transport/src/actor/mod.rs \
  crates/rns-transport/src/discovery/announcer.rs \
  > ../../reticulum-sidecar/patches/rsReticulum-discovery-announce-egress.patch
```

### Sunset

When [ratspeak/rsReticulum#19](https://github.com/ratspeak/rsReticulum/pull/19) merges and a pin moves to a commit that includes it, remove this patch and drop the apply step from `clone-ratspeak-stack.sh` / `ensure-rsReticulum-patches.sh`.

## rsLXMF-file-attachments-list.patch

Carry [ratspeak/rsLXMF#7](https://github.com/ratspeak/rsLXMF/pull/7) on the pinned commit: multi-file `set_file_attachments_field` / `file_attachments` (single-file helper remains).

| Field | Value |
| ----- | ----- |
| **Base commit** | `e609864d8898d70d0a67072e527aa012055edcab` (`ratspeak/rsLXMF` `origin/main`) |
| **Upstream PR** | https://github.com/ratspeak/rsLXMF/pull/7 |

**Adds (2 files):**

- `crates/lxmf-core/src/message.rs` — multi-file attachment pack/list APIs + tests
- `README.md` — field table for typed media setters

### Apply locally

```bash
./scripts/apply-rsLXMF-file-attachments-list.sh
```

### Regenerate

```bash
gh pr diff 7 --repo ratspeak/rsLXMF \
  > reticulum-sidecar/patches/rsLXMF-file-attachments-list.patch
git -C .rsstack/rsLXMF apply --check \
  "$(pwd)/reticulum-sidecar/patches/rsLXMF-file-attachments-list.patch"
```

### Sunset

When [ratspeak/rsLXMF#7](https://github.com/ratspeak/rsLXMF/pull/7) merges and a pin moves to a commit that includes it, remove this patch, `scripts/apply-rsLXMF-file-attachments-list.sh`, the apply-list entry, and the `RATSPEAK_PATCH_ENTRIES` row.

## rsLXMF-propagation-sync-peering.patch

LinkIdentify + peering stamp before LXMF `/offer`, sticky offer/finish fields, plus Establishing diagnostics (`last_establish_error` + warn when LRPROOF is ignored for missing identity or invalid proof) so sarmesh can complete remote PN sync and surface non-generic failures.

| Field | Value |
| ----- | ----- |
| **Base commit** | historical (`68ad7c8…`); tip uses `set_identity` / `send_identify` instead |
| **Upstream PR** | https://github.com/ratspeak/rsLXMF/pull/4 |

**Modifies (1 file):**

- `crates/lxmf-core/src/propagation_sync.rs` — identify/stamp before `/offer` on older checkouts. On current `main`, apply script no-ops when `set_identity` is already present.

### Apply locally

From sarmesh repo root (`.rsstack/rsLXMF` required):

```bash
./scripts/apply-rsLXMF-propagation-sync-peering.sh
```

`clone-ratspeak-stack.sh` and `ensure-rsReticulum-patches.sh` invoke this automatically.

### Regenerate

The apply script **no-ops** when `set_identity` is already present, as it is at the pinned commit. Regenerate only if you still need the overlay for a pin without it:

```bash
cd .rsstack/rsLXMF
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
# only needed for older pins without set_identity / send_identify:
git diff -- crates/lxmf-core/src/propagation_sync.rs \
  > ../../reticulum-sidecar/patches/rsLXMF-propagation-sync-peering.patch
```

### Sunset

When every pin you might move to includes identify/stamp before `/offer` (the current pin does, via `set_identity`), remove this patch and drop the apply step from `clone-ratspeak-stack.sh` / `ensure-rsReticulum-patches.sh`.

## rsLXMF-propagation-node-policy-setters.patch

Live mutators for local PN hosting policy updates (`set_peering_cost`, `set_max_storage`, `set_max_message_size`). Floated rsLXMF tip only exposes `set_min_stamp_cost`; sarmesh `pn_hosting_apply` needs the others so policy edits apply without recreating the node.

| Field | Value |
| ----- | ----- |
| **Base commit** | tip of `ratspeak/rsLXMF` `main` (regenerated for float-to-main) |
| **Upstream PR** | https://github.com/ratspeak/rsLXMF/pull/6 |

**Modifies (1 file):**

- `crates/lxmf-core/src/propagation_node.rs` — three policy setters on `PropagationNode`

### Apply locally

From sarmesh repo root (`.rsstack/rsLXMF` required):

```bash
./scripts/apply-rsLXMF-propagation-node-policy-setters.sh
```

`clone-ratspeak-stack.sh` and `ensure-rsReticulum-patches.sh` invoke this automatically.

### Regenerate

```bash
cd .rsstack/rsLXMF
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
# apply local setter edits, then:
git diff -- crates/lxmf-core/src/propagation_node.rs \
  > ../../reticulum-sidecar/patches/rsLXMF-propagation-node-policy-setters.patch
```

### Sunset

When [ratspeak/rsLXMF#6](https://github.com/ratspeak/rsLXMF/pull/6) merges and a pin moves to a commit that includes it, remove this patch and drop the apply step from `clone-ratspeak-stack.sh` / `ensure-rsReticulum-patches.sh`.

## rsLXMF-propagation-node-deferred-messagestore-load.patch

`PropagationNode::with_storage_unloaded` + `load_messagestore_from_disk` so sarmesh can mark live/RRC ready before scanning a large on-disk PN messagestore (tens of thousands of files). `with_storage` remains eager (loads immediately) for callers that need a full store up front.

| Field | Value |
| ----- | ----- |
| **Base commit** | `f9ed81e` (`ratspeak/rsLXMF` `origin/main`) + `rsLXMF-propagation-node-policy-setters` overlay |
| **Upstream PR** | (none yet — sarmesh local API) |

**Modifies (1 file):**

- `crates/lxmf-core/src/propagation_node.rs` — deferred messagestore open/load APIs

### Apply locally

From sarmesh repo root (`.rsstack/rsLXMF` required; apply policy-setters first):

```bash
./scripts/apply-rsLXMF-propagation-node-deferred-messagestore-load.sh
```

`clone-ratspeak-stack.sh` and `ensure-rsReticulum-patches.sh` invoke this automatically after policy-setters.

### Sunset

When upstream grows an equivalent deferred-load API, remove this patch and drop the apply step.

## rsLXMF-link-delivery-has-pending-to.patch

Expose `LinkDeliveryManager::has_pending_to` so the sidecar can serialize packed Propagated deposits (and propagation sync) against an in-flight Link to the same PN. Floated rsLXMF tip only has `delivery_link_available` (reusable idle link), which is the wrong predicate for one-shot packed sessions.

| Field | Value |
| ----- | ----- |
| **Base commit** | tip of `ratspeak/rsLXMF` `main` (regenerated for float-to-main) |
| **Upstream PR** | (none yet — sarmesh local API) |

**Modifies (1 file):**

- `crates/lxmf-core/src/link_delivery.rs` — `has_pending_to(&[u8; 16]) -> bool`

### Apply locally

```bash
./scripts/apply-rsLXMF-link-delivery-has-pending-to.sh
```

`clone-ratspeak-stack.sh` and `ensure-rsReticulum-patches.sh` invoke this automatically.

### Regenerate

```bash
cd .rsstack/rsLXMF
git checkout --detach <pinned commit>  # scripts/lib/ratspeak-stack-pins.sh
# apply local has_pending_to edit, then:
git diff -- crates/lxmf-core/src/link_delivery.rs \
  > ../../reticulum-sidecar/patches/rsLXMF-link-delivery-has-pending-to.patch
```

### Sunset

When upstream ships `has_pending_to` (or an equivalent) and a pin moves to it, remove this patch and drop the apply step.

## rsReticulum-path-medium-slots.patch

Ranked multi-path slots (up to 3 per destination) plus global / per-peer RF-vs-network medium preference in `rns-transport`. Apply **after** the other rsReticulum overlays (packet-tap, discovery egress, …).

| Field | Value |
| ----- | ----- |
| **Base commit** | `199eeb4` (`ratspeak/rsReticulum` `origin/main`) + prior sarmesh overlays through discovery-announce-egress |
| **Upstream PR** | none yet (sarmesh-local) |

**Touches:** `constants.rs`, `path_table.rs`, `messages.rs`, `actor/{inbound,mod,rpc,outbound,persistence}.rs`

### Apply locally

```bash
./scripts/apply-rsReticulum-path-medium-slots.sh
```

### Sunset

When ratspeak/rsReticulum lands equivalent multi-slot ranking + medium preference, remove this patch and the apply step from `ensure-rsReticulum-patches.sh` / `clone-ratspeak-stack.sh` / `update.sh`.

## rsReticulum-inbound-raw-saturation-log.patch

Log when `LinkManager` opportunistic inbound-raw `try_send` fails because the bounded channel is full (tokio mpsc drops the **newest** packet; not drop-oldest).

| Field | Value |
| ----- | ----- |
| **Base commit** | the pinned commit (regenerate; record short SHA in PR) |
| **Upstream PR** | none yet (sarmesh-local) |

**Touches:** `crates/rns-runtime/src/link_manager.rs`

### Apply locally

```bash
./scripts/apply-rsReticulum-inbound-raw-saturation-log.sh
```

### Sunset

When upstream logs (or otherwise surfaces) inbound-raw saturation the same way, remove this patch and the apply step.

## rsReticulum-interface-tx-queue-stats.patch

Expose host outbound TX mpsc fill on `GetInterfaceStats` as `tx_queue_used` / `tx_queue_max` (for sarmesh header Q badge + buffering indicator).

| Field | Value |
| ----- | ----- |
| **Base commit** | the pinned commit (regenerate; record short SHA in PR) |
| **Upstream PR** | none yet (sarmesh-local) |

**Touches:** `crates/rns-transport/src/messages.rs`, `crates/rns-transport/src/actor/rpc.rs`

### Apply locally

```bash
./scripts/apply-rsReticulum-interface-tx-queue-stats.sh
```

Listed in `scripts/lib/ratspeak-overlay-apply-list.sh` and `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`.

### Sunset

When ratspeak/rsReticulum exposes equivalent live TX queue depth on interface stats, remove this patch and the apply step.

## Removed: rsReticulum-pathless-link-exclude-rf.patch

Sunset when [ratspeak/rsReticulum#22](https://github.com/ratspeak/rsReticulum/issues/22) landed `921eac4` (*transport: bind established Links to exact interfaces*). Established Link TX uses `SendLinkEndpoint` on the establishment interface; generic unattached Link packets are dropped (`dropping unattached locally-originated Link packet`) instead of broadcasting onto every OUT iface. Tracked entry removed from `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh` after sunset confirmation.

## rsReticulum-announce-rebroadcast-exclude-rf.patch

With `enable_transport`, rsReticulum enqueues rebroadcasted mesh announces onto every eligible OUT iface, including flow-controlled BLE RNodes. Host TX mpsc fills while FC drains slowly (overnight / busy TCP mesh). Skip RF sinks (`iface_is_rf_sink`: RNode name or bitrate under 100 kbps) in `broadcast_announce_on_interfaces` only. Local discovery announces still use `broadcast_local_announce_on_interfaces` (RNode included).

| Field | Value |
| ----- | ----- |
| **Base commit** | `47dbbf1febc0a9d3259f179a0512d9b56bb2320d` (`ratspeak/rsReticulum` `origin/main`) |
| **Upstream issue** | https://github.com/ratspeak/rsReticulum/issues/24 |

**Touches:** `crates/rns-transport/src/actor/mod.rs`

### Apply locally

```bash
./scripts/apply-rsReticulum-announce-rebroadcast-exclude-rf.sh
```

Listed in `scripts/lib/ratspeak-overlay-apply-list.sh` and `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`.

### Sunset

When ratspeak/rsReticulum rate-limits or excludes RF for announce rebroadcast equivalently at the pinned commit ([issue #24](https://github.com/ratspeak/rsReticulum/issues/24)), remove this patch and the apply step.

## rsLXMF-propagation-client-abort-transfer.patch

Adds `PropagationClient::abort_transfer` so Cancel / mid-transfer abort leaves the client **Idle**. Without it, a cancelled Sync can leave `/get` stuck busy and the next Sync returns `PROPAGATION_RETRIEVE_BUSY` forever (or Auto falsely concludes there are no PNs).

| Field | Value |
| ----- | ----- |
| **Base commit** | `f9ed81e` (`ratspeak/rsLXMF` `origin/main`) |
| **Upstream PR** | none yet (sarmesh-local; watch ratspeak/rsLXMF) |

**Touches:** rsLXMF `PropagationClient` (abort in-flight list/get transfer → Idle)

### Apply locally

```bash
./scripts/apply-rsLXMF-propagation-client-abort-transfer.sh
```

Listed in `scripts/lib/ratspeak-overlay-apply-list.sh` and `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`. Sidecar `PropagationBridge::cancel_client_download` must call `abort_transfer`.

### Sunset

When upstream rsLXMF exposes equivalent abort / cancel mid-transfer cleanup, remove this patch and the apply step.

## rsLXMF-propagation-client-lrproof-diagnostics.patch

Adds sticky `last_establish_error` on `PropagationClient` so client `/get` Sync surfaces `LrproofIdentityMissing`, `LrproofInvalid`, and `LrproofInvalidKey` instead of a generic `NoLinkProof` (parity with peer `/offer` via `rsLXMF-propagation-sync-peering.patch`).

| Field | Value |
| ----- | ----- |
| **Base commit** | floated rsLXMF `origin/main` at apply time |
| **Upstream PR** | none yet (sarmesh-local; watch ratspeak/rsLXMF) |

**Touches:** rsLXMF `PropagationClient` (`drain_events` / `handle_link_proof` establish diagnostics)

### Apply locally

```bash
./scripts/apply-rsLXMF-propagation-client-lrproof-diagnostics.sh
```

Listed in `scripts/lib/ratspeak-overlay-apply-list.sh` and `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`. Sidecar `PropagationBridge::poll_client_download` reads `client.last_establish_error()`.

### Sunset

When upstream rsLXMF exposes equivalent PropagationClient LRPROOF diagnostics, remove this patch and the apply step.

## rsReticulum-ble-rnode-flow-control-ready-timeout.patch

When BLE RNode `flow_control` is on, wait up to 2s for `CMD_READY`, then release the one-packet permit so NUS links that never deliver READY cannot freeze the host 256-slot TX queue after the first frame. Still paces bursts when READY works.

| Field | Value |
| ----- | ----- |
| **Base commit** | floated rsReticulum `origin/main` @ `5b6b5eb` after other rsReticulum overlays |
| **Upstream PR** | none yet (sarmesh-local; watch ratspeak/rsReticulum) |

**Touches:** `crates/rns-interface/src/ble_rnode.rs` (main + native bridge TX loops)

### Apply locally

```bash
./scripts/apply-rsReticulum-ble-rnode-flow-control-ready-timeout.sh
```

Listed in `scripts/lib/ratspeak-overlay-apply-list.sh` and `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`.

### Sunset

When upstream rsReticulum lands equivalent BLE READY timeout / non-blocking FC, remove this patch and the apply step.

## rsReticulum-response-resource-window-fast.patch

Promote inbound **response** Resources to `WINDOW_MAX_FAST` (75) when Link RTT is ≤ 1s. `grow()` only leaves `WINDOW_MAX_SLOW` (10) after four rounds above `RATE_FAST` (6250 B/s). A 2-hop TCP hub at ~200–300ms RTT stays around 8–20 KB/s, so a ~480 KB Nomad `/media` Resource crawls ~16–20s. Jumping the window matches the observed TCP-class path without changing RF slow-start.

| Field | Value |
| ----- | ----- |
| **Base commit** | `9bc7ee5` (`ratspeak/rsReticulum` `origin/main`) |
| **Upstream PR** | none yet (sarmesh-local; watch ratspeak/rsReticulum) |

**Touches:** `crates/rns-protocol/src/resource.rs` (`WindowState::promote_fast`), `crates/rns-runtime/src/link_session.rs` (`inbound_transfer_from_advertisement`)

### Apply locally

```bash
./scripts/apply-rsReticulum-response-resource-window-fast.sh
```

Listed in `scripts/lib/ratspeak-overlay-apply-list.sh` and `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh`. Sidecar Nomad browse reuses one `LinkSession` per dest so this window applies to page + queued `/media` on the same Link.

### Sunset

When upstream rsReticulum promotes TCP-class response Resources (or otherwise reaches `WINDOW_MAX_FAST` without waiting on `RATE_FAST`), remove this patch and the apply step.

## Removed: rsLXMF-propagation-client-link-attached-tx.patch

Sunset when upstream rsLXMF `origin/main` pinned PropagationClient link-scoped TX with `SendLinkEndpoint` plus `attached_interface` (interface-pinned link TX). That superseded the local `OutboundAttached` / `queue_link_outbound` overlay for the same pathless-Link flood as [ratspeak/rsReticulum#22](https://github.com/ratspeak/rsReticulum/issues/22). Tracked entry removed from `RATSPEAK_PATCH_ENTRIES` in `scripts/update.sh` after sunset confirmation.
