#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
    printf 'Usage: %s PACKAGE_DIRECTORY NEW_OUTPUT_DIRECTORY\n' "$0" >&2
    exit 2
fi

if ! command -v lb >/dev/null || [[ $EUID != 0 ]]; then
    printf 'Run this in the Debian 13 builder with live-build installed and root privileges.\n' >&2
    exit 1
fi

. /etc/os-release
if [[ ${ID:-}/${VERSION_CODENAME:-}/$(dpkg --print-architecture) != debian/trixie/amd64 ]]; then
    printf 'The image builder requires Debian 13 amd64.\n' >&2
    exit 1
fi

recipe=$(cd -- "$(dirname -- "$0")" && pwd)
packages=$(realpath -- "$1")
mkdir -- "$2"
output=$(realpath -- "$2")
cd "$output"

lb config --mode debian --distribution trixie --architecture amd64 \
    --binary-image iso-hybrid --bootloaders 'grub-pc grub-efi' --uefi-secure-boot auto \
    --archive-areas 'main non-free-firmware' --security true --updates true \
    --apt-recommends true --apt-indices true --firmware-chroot true --firmware-binary true \
    --debian-installer live --debian-installer-distribution trixie \
    --image-name peak-os-preview-trixie --iso-volume 'Peak OS Preview' \
    --iso-application 'Peak OS' --iso-publisher 'Peak OS project' \
    --bootappend-live 'boot=live components'

mkdir -p config/packages.chroot config/package-lists config/hooks/live
for name in peak-desktop-environment peak-node-runtime peak-os peak-session; do
    candidates=("$packages/${name}_"*.deb)
    if [[ ${#candidates[@]} != 1 || ! -f ${candidates[0]} ]]; then
        printf 'Expected one %s package in %s.\n' "$name" "$packages" >&2
        exit 1
    fi
    cp -- "${candidates[0]}" config/packages.chroot/
done
printf '%s\n' live-task-standard > config/package-lists/debian-standard.list.chroot
install -m644 "$recipe/live/peak.list.chroot" config/package-lists/peak.list.chroot
install -m755 "$recipe/live/0500-peak-session.hook.chroot" config/hooks/live/0500-peak-session.hook.chroot
lb build 2>&1 | tee build.log
images=(peak-os-preview-trixie*.iso)
if [[ ${#images[@]} != 1 || ! -f ${images[0]} ]]; then
    printf 'The build did not produce exactly one Peak OS ISO.\n' >&2
    exit 1
fi
image=peak-os-preview-trixie-amd64.iso
if [[ ${images[0]} != "$image" ]]; then mv -- "${images[0]}" "$image"; fi
sha256sum "$image" > SHA256SUMS
