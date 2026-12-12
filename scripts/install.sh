#!/bin/sh
set -eu

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) printf '%s\n' 'Unsupported OS. On Windows, use scripts/install.ps1.' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) printf '%s\n' 'Unsupported architecture. Vataha requires x64 or arm64.' >&2; exit 1 ;;
esac
command -v curl >/dev/null 2>&1 || { printf '%s\n' 'Install curl, then try again.' >&2; exit 1; }
if command -v sha256sum >/dev/null 2>&1; then
  hash=sha256sum
elif command -v shasum >/dev/null 2>&1; then
  hash=shasum
else
  printf '%s\n' 'Install sha256sum or shasum, then try again.' >&2; exit 1
fi
asset="vataha-$os-$arch"
base='https://github.com/oleksiijko/vataha/releases/latest/download'
bin="$HOME/.local/bin"
mkdir -p "$bin"
work=$(mktemp -d "$bin/.vataha-install.XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM
printf 'Downloading %s from the latest published release.\n' "$asset"
curl --fail --show-error --location --proto '=https' --tlsv1.2 --retry 3 "$base/$asset" -o "$work/$asset"
curl --fail --show-error --location --proto '=https' --tlsv1.2 --retry 3 "$base/$asset.sha256" -o "$work/$asset.sha256"
expected=$(awk -v name="$asset" 'NF == 2 && $2 == name {print $1}' "$work/$asset.sha256")
case "$expected" in *[!0-9a-fA-F]*|'') printf '%s\n' 'Malformed checksum; nothing installed.' >&2; exit 1 ;; esac
[ "${#expected}" -eq 64 ] || { printf '%s\n' 'Malformed checksum; nothing installed.' >&2; exit 1; }
if [ "$hash" = sha256sum ]; then
  actual=$(sha256sum "$work/$asset" | awk '{print $1}')
else
  actual=$(shasum -a 256 "$work/$asset" | awk '{print $1}')
fi
[ "$actual" = "$expected" ] || { printf '%s\n' 'Checksum mismatch; nothing installed.' >&2; exit 1; }
printf 'Verified SHA-256 for %s.\n' "$asset"
chmod 755 "$work/$asset"
mv -f "$work/$asset" "$bin/vataha"
printf 'Installed %s.\n' "$bin/vataha"
case ":$PATH:" in
  *":$bin:"*) printf '%s\n' 'The install folder is already on PATH.' ;;
  *)
    case "${SHELL:-}" in
      */zsh) profile="${ZDOTDIR:-$HOME}/.zshrc"; line='export PATH="$HOME/.local/bin:$PATH"' ;;
      */fish)
        profile="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/vataha.fish"
        mkdir -p "$(dirname "$profile")"
        line='fish_add_path --path "$HOME/.local/bin"' ;;
      */bash)
        if [ "$os" = darwin ]; then profile="$HOME/.bash_profile"; else profile="$HOME/.bashrc"; fi
        line='export PATH="$HOME/.local/bin:$PATH"' ;;
      *) profile="$HOME/.profile"; line='export PATH="$HOME/.local/bin:$PATH"' ;;
    esac
    if [ -f "$profile" ] && grep -Fqx "$line" "$profile"; then
      printf 'PATH entry already exists in %s.\n' "$profile"
    else
      printf '\n%s\n' "$line" >> "$profile"
      printf 'Added ~/.local/bin to PATH in %s.\n' "$profile"
    fi
    printf '%s\n' 'Open a new terminal to use vataha.' ;;
esac
printf 'Run %s to start. Start at login was not changed.\n' "$bin/vataha"
