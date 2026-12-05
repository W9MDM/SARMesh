#!/usr/bin/env bash
# pnpm audit --audit-level=high gate, with documented ignores for advisories
# whose only patched floor is tar v8.0.0+. tar v8 breaks @stoprocent/noble's
# postinstall (`gyp ERR! TypeError: extract needs input or file`): old node-gyp
# calls tar.x() positionally, which tar v8 refuses. All ignored advisories fire
# through electron-builder's build helpers or node-gyp install; the app runtime
# never extracts untrusted archives. Revisit once node-gyp drops a tar v8-
# compatible release (or @stoprocent/noble switches to prebuild binaries).
#
# To add or remove an ignore, edit the IGNORE list below. Keep it alphabetical.
set -euo pipefail

IGNORE=(
  GHSA-25mm-r35j-6hgm
  GHSA-3wwj-8j6r-q339
  GHSA-4pf9-5fpx-xmr6
  GHSA-6wwr-g865-f46r
  GHSA-72fp-85cc-g945
  GHSA-7c32-79xj-j3jp
  GHSA-9239-v992-p74f
  GHSA-98v3-7xjr-fg83
  GHSA-9hmx-4f52-v64x
  GHSA-ffhw-4r4q-5cwv
  GHSA-gvrf-jx37-rjv5
  GHSA-hqgx-p3r3-2cfg
  GHSA-jmj2-9c5q-vw73
  GHSA-mhqm-9wj8-w7r4
  GHSA-mpg7-vg3p-wc3m
  GHSA-qv2w-fc3h-pm27
  GHSA-rgjp-p5j7-w36x
  GHSA-wpwg-r92p-fjjh
  GHSA-xm6h-2993-3ch9
)

args=(audit --audit-level=high)
for g in "${IGNORE[@]}"; do
  args+=(--ignore "$g")
done

exec pnpm "${args[@]}"
