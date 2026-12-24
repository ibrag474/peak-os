#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 ]]; then
    printf 'Usage: %s DESKTOP_ARCHIVE NODE_ARCHIVE OUTPUT_DIRECTORY [PACKAGE ...]\n' "$0" >&2
    exit 2
fi

recipe=$(cd -- "$(dirname -- "$0")" && pwd)
project=$(cd -- "$recipe/../.." && pwd)
desktop_archive=$1
node_archive=$2
mkdir -p -- "$3"
output=$(realpath -- "$3")
shift 3
if [[ $# == 0 ]]; then
    set -- peak-desktop-environment peak-node-runtime peak-os peak-session peak-terminal
fi
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
version=0.2.0+preview1
node=$scratch/peak-node-runtime/usr/lib/peak-node-runtime

make_deb() {
    local name=$1 package_version=$2 arch=$3 depends=$4 description=$5
    local root=$scratch/$name
    mkdir -p "$root/DEBIAN"
    cat > "$root/DEBIAN/control" <<EOF
Package: $name
Version: $package_version
Architecture: $arch
Maintainer: Peak OS project
Section: misc
Priority: optional
Depends: $depends
Description: $description
EOF
    dpkg-deb --root-owner-group -Zxz --build "$root" "$output/${name}_${package_version}_${arch}.deb"
}

build_desktop() {
    local desktop=$scratch/peak-desktop-environment/usr/lib/peak-desktop-environment
    desktop_archive=$(realpath -- "$desktop_archive")
    mkdir -p "$desktop"
    tar -xf "$desktop_archive" --no-same-owner --strip-components=1 -C "$desktop"
    test -x "$desktop/firefox"
    test -f "$desktop/browser/omni.ja"
    install -Dm644 "$recipe/session/policies.json" "$desktop/distribution/policies.json"
    make_deb peak-desktop-environment "$version" amd64 \
        'ca-certificates, fontconfig, libasound2t64, libdbus-glib-1-2, libgtk-3-0t64, libpci3, libstdc++6, libx11-xcb1, libxtst6' \
        'Peak Desktop Environment with the Peak workspace and dock'
}

prepare_node() {
    # The runtime, daemon, and terminal use the same pinned Node.js binary.
    node_version=$(cat "$project/.nvmrc")
    node_archive=$(realpath -- "$node_archive")
    printf '%s  %s\n' "$(cat "$recipe/node-linux-x64.sha256")" "$node_archive" |
        sha256sum --check --status
    mkdir -p "$node"
    tar -xf "$node_archive" --no-same-owner --strip-components=1 -C "$node" \
        "node-v$node_version-linux-x64/bin/node" "node-v$node_version-linux-x64/LICENSE"
    [[ $("$node/bin/node" --version) == "v$node_version" ]]
    mkdir -p "$scratch/peak-node-runtime/usr/share/doc/peak-node-runtime"
    mv "$node/LICENSE" "$scratch/peak-node-runtime/usr/share/doc/peak-node-runtime/copyright"
}

build_os() {
    local os=$scratch/peak-os/usr/lib/peak-os
    mkdir -p "$os"/{apps/settings,apps/terminal,services/peakd,packages/contracts,node_modules/@peak-os}
    cp -a "$project/apps/settings/dist" "$os/apps/settings/"
    cp -a "$project/apps/terminal/dist" "$os/apps/terminal/"
    cp -a "$project/services/peakd/"{dist,helpers,package.json} "$os/services/peakd/"
    cp -a "$project/packages/contracts/"{dist,package.json} "$os/packages/contracts/"
    cp -a "$project/docs" "$os/"
    if [[ -f "$project/../new-docs/index.html" ]]; then
        install -m644 "$project/../new-docs/index.html" "$os/docs/index.html"
    fi
    ln -s ../../packages/contracts "$os/node_modules/@peak-os/contracts"
    find "$os/services/peakd/helpers" -name __pycache__ -type d -prune -exec rm -rf {} +
    (cd "$project" && npm ls --omit=dev --workspace @peak-os/peakd --all --parseable) > "$scratch/modules"
    local module destination
    while IFS= read -r module; do
        case "$module" in
            "$project"|"$project/node_modules/@peak-os/peakd"|"$project/node_modules/@peak-os/contracts") continue ;;
            "$project/"*/node_modules/*|"$project/node_modules/"*) ;;
            *) printf 'Unexpected dependency location: %s\n' "$module" >&2; exit 1 ;;
        esac
        destination=$os/${module#"$project"/}
        mkdir -p "$(dirname -- "$destination")"
        [[ -e $destination ]] || cp -a -- "$module" "$destination"
    done < "$scratch/modules"
    "$node/bin/node" --input-type=module -e 'await import(process.argv[1])' "$os/services/peakd/dist/app.js"
    make_deb peak-os "$version" all \
        "peak-node-runtime (= $node_version-1), network-manager, python3, python3-dbus, python3-gi, systemd" \
        'Peak OS Settings, Terminal frontend, offline Help, and NetworkManager integration'
}

build_terminal() {
    local terminal=$scratch/peak-terminal/usr/lib/peak-os pty_source
    mkdir -p "$terminal"/{services/terminal,node_modules}
    cp -a "$project/services/terminal/"{dist,package.json} "$terminal/services/terminal/"
    pty_source=$(
        cd "$project/services/terminal"
        "$node/bin/node" -p 'require("node:path").dirname(require.resolve("node-pty/package.json"))'
    )
    cp -a "$pty_source" "$terminal/node_modules/node-pty"
    "$node/bin/node" -e 'require(process.argv[1])' "$terminal/node_modules/node-pty"
    make_deb peak-terminal "$version" amd64 \
        "peak-os (= $version), ncurses-base, libgcc-s1, libstdc++6" \
        'Private Linux pseudoterminal backend for Peak OS Terminal'
}

build_session() {
    local session=$scratch/peak-session
    install -Dm644 "$recipe/session/peak-session.mjs" "$session/usr/lib/peak-session/peak-session.mjs"
    install -Dm755 "$recipe/session/peak-cage-client" "$session/usr/lib/peak-session/peak-cage-client"
    install -Dm755 "$recipe/session/peak-greetd-config" "$session/usr/lib/peak-session/peak-greetd-config"
    install -Dm644 "$recipe/session/peak-greetd.conf" "$session/usr/lib/systemd/system/greetd.service.d/peak.conf"
    make_deb peak-session "$version" all \
        "peak-desktop-environment (= $version), peak-os (= $version), peak-terminal (= $version), cage, greetd, dbus-user-session, libpam-systemd, polkitd, pipewire-audio, wpasupplicant, wlr-randr, brightnessctl, brightness-udev" \
        'Cage kiosk session for Peak Desktop Environment'
}

# Prepare Node once when any selected package requires it.
for name in "$@"; do
    case "$name" in
        peak-node-runtime|peak-os|peak-terminal) prepare_node; break ;;
    esac
done

for name in "$@"; do
    case "$name" in
        peak-desktop-environment) build_desktop ;;
        peak-node-runtime)
            make_deb peak-node-runtime "$node_version-1" amd64 'libc6, libgcc-s1, libstdc++6' \
                'Private Node.js runtime for Peak OS Settings'
            ;;
        peak-os) build_os ;;
        peak-session) build_session ;;
        peak-terminal) build_terminal ;;
        *) printf 'Unknown package: %s\n' "$name" >&2; exit 2 ;;
    esac
done
