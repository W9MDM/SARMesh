#!/usr/bin/env bash
# Pinned upstream commits for the Ratspeak stack the Reticulum sidecar builds against.
# Sourced by clone-ratspeak-stack.sh (the default refs) and update.sh (pin-age report).
# shellcheck shell=bash
#
# Why pinned: the stack used to float every repo to origin/main, so any upstream
# commit could stop an overlay in reticulum-sidecar/patches/ from applying, and
# then no release could be cut. That happened in 2026-09: rsReticulum a90f7e1 and
# 92b91d6 both changed lines rsReticulum-path-medium-slots.patch anchors on, and
# SARMesh stopped shipping the sidecar rather than stay unreleasable. With these
# pins a build only changes when this file does.
#
# The set is the one the sidecar last built green against (2026-09-15) and that
# reticulum-sidecar/Cargo.lock was generated from: rsReticulum, rsLXMF and rsLXST
# at their 2026-09-05 checkpoint (rns 1.2.0, lxmf-core 1.2.0, lxst 0.2.0), rsNomad
# at its NomadNet 1.4.1 /media merge (the first commit whose nomad-core depends on
# libc, as the lock does), and lrgp-rs at its v0.4.1 release.
#
# To move a pin: set RS_*_REF to the candidate, run scripts/clone-ratspeak-stack.sh
# (every overlay must apply), run the sidecar tests and clippy, regenerate
# Cargo.lock if a path crate's dependencies changed, then update the SHA here and
# the "Pinned commits" table in reticulum-sidecar/patches/README.md together.

RS_RETICULUM_PIN='9bc7ee5ff9caf04cfb3ba5a50bd19394aeaf9d33'
RS_LXMF_PIN='d7da7f34aaf14761566cc2fb446b503093fd1612'
RS_NOMAD_PIN='786f989a9f7bddb6e0a4b60c362ff37af44023d2'
RS_LXST_PIN='f45e119bed3987b1cb8a73333413384b20e92e06'
RS_LRGP_PIN='88c8665e1e7e1ad710e53e8da6425f3dbe4f5856'
