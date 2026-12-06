#!/bin/sh
# Install the artifact CLI from the latest GitHub release.
#
#   curl -fsSL https://raw.githubusercontent.com/frinfo702/artifact-server/main/install.sh | sh
#
# ARTIFACT_VERSION=v2.1.0 picks a release; ARTIFACT_INSTALL_DIR (default ~/.local/bin) picks where.
set -eu

repo=frinfo702/artifact-server
dir=${ARTIFACT_INSTALL_DIR:-$HOME/.local/bin}

case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "install: unsupported OS $(uname -s); use: go install github.com/$repo/cmd/artifact@latest" >&2; exit 1 ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) echo "install: unsupported CPU $(uname -m)" >&2; exit 1 ;;
esac

if [ -n "${ARTIFACT_VERSION:-}" ]; then
  base=https://github.com/$repo/releases/download/$ARTIFACT_VERSION
else
  base=https://github.com/$repo/releases/latest/download
fi
name=artifact_${os}_${arch}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/$name" "$base/$name"
curl -fsSL -o "$tmp/checksums.txt" "$base/checksums.txt"

want=$(grep " $name\$" "$tmp/checksums.txt" | cut -d' ' -f1)
if command -v sha256sum >/dev/null; then
  got=$(sha256sum "$tmp/$name" | cut -d' ' -f1)
else
  got=$(shasum -a 256 "$tmp/$name" | cut -d' ' -f1)
fi
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "install: checksum mismatch for $name" >&2; exit 1; }

mkdir -p "$dir"
chmod +x "$tmp/$name"
mv "$tmp/$name" "$dir/artifact"
echo "Installed $("$dir/artifact" --version) to $dir/artifact"
case ":$PATH:" in
  *":$dir:"*) ;;
  *) echo "Add $dir to your PATH to run it as 'artifact'." ;;
esac
