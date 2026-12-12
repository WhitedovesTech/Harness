# AUR packaging

This directory maintains the [`ocean-bin`](https://aur.archlinux.org/packages/ocean-bin) and
[`ocean-nightly-bin`](https://aur.archlinux.org/packages/ocean-nightly-bin) packages. Both
repackage the official x86_64 and ARM64 AppImages from GitHub Releases.

## Publishing

This fork does not include the AUR publishing workflow. After publishing a GitHub release, run
`packaging/aur/scripts/release.sh` for the stable or nightly package and tag; it updates the
version and both architectures' asset names and checksums, builds for the host architecture,
regenerates `.SRCINFO`, and pushes to the AUR.

To validate a release on Arch Linux:

```bash
sudo pacman -Syu --needed base-devel github-cli jq namcap
GH_TOKEN=$(gh auth token) RELEASE_TAG=v0.1.7 \
  packaging/aur/scripts/release.sh
```
