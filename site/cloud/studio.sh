#!/bin/sh
# Copied to the root of the downloadable Rend Studio kit.
set -eu
cd -P "$(dirname "$0")"
case "${1:-}" in
  -h|--help)
    echo "Run ./studio --check to inspect this computer or ./studio to start Rend Studio."
    exit 0 ;;
  ""|--check) ;;
  *) echo "Use ./studio or ./studio --check." >&2; exit 2 ;;
esac

problems=0
missing() {
  printf '  - %s\n' "$1" >&2
  problems=1
}
os=$(uname -s)
install_hint() {
  case "$os" in
    Darwin) missing "$1 On Mac, run $2" ;;
    Linux) missing "$1 On Ubuntu 26.04, run $3" ;;
    *) missing "$1" ;;
  esac
}
case "$os-$(uname -m)" in
  Darwin-arm64)
    [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 15 ] || missing 'Use macOS 15 or later.'
    xcode-select -p >/dev/null 2>&1 || missing 'Install the Xcode Command Line Tools with xcode-select --install'
    for tool in lockf codesign zip; do
      command -v "$tool" >/dev/null || missing "Missing $tool. Restore the system path with export PATH=/usr/bin:/bin:\$PATH"
    done ;;
  Linux-aarch64|Linux-arm64|Linux-x86_64)
    command -v flock >/dev/null || missing 'Install flock. On Ubuntu, run sudo apt-get install util-linux' ;;
  *) missing 'Local Studio needs an Apple silicon Mac or Linux on x86-64 or arm64. Try the online Studio at https://rend.unyth.com/#build.' ;;
esac

if ! command -v node >/dev/null || ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number)
  process.exit(major > 22 || major === 22 && minor >= 16 ? 0 : 1)
'; then
  install_hint 'Install Node.js 22.16 or newer.' 'brew install node' 'sudo apt-get install nodejs npm'
elif ! command -v npm >/dev/null; then
  install_hint 'Install npm.' 'brew install node' 'sudo apt-get install npm'
fi
for tool in git curl tar; do
  command -v "$tool" >/dev/null && continue
  case "$tool" in
    git) mac_command='xcode-select --install' ;;
    *) mac_command='export PATH=/usr/bin:/bin:$PATH' ;;
  esac
  install_hint "Install $tool." "$mac_command" "sudo apt-get install $tool"
done
if ! command -v bun >/dev/null; then
  install_hint 'Install Bun.' 'brew install oven-sh/bun/bun' 'npm install --global --prefix "$HOME/.local" bun && export PATH="$HOME/.local/bin:$PATH"'
fi
if ! command -v shasum >/dev/null && ! command -v sha256sum >/dev/null; then
  install_hint 'Install shasum or sha256sum.' 'brew install coreutils' 'sudo apt-get install coreutils'
fi

# A compiler on PATH may be built without the WebAssembly backend. Probe
# before selecting it, and respect explicit tool paths even when they fail.
select_clang() {
  if [ -n "${BLOOD_CLANG:-}" ]; then set -- "$BLOOD_CLANG"; fi
  for candidate do
    compiler=$(command -v "$candidate") || continue
    if "$compiler" --target=wasm32-unknown-unknown -x c -c /dev/null -o /dev/null >/dev/null 2>&1; then
      printf '%s\n' "$compiler"
      return 0
    fi
  done
  return 1
}
select_linker() {
  if [ -n "${BLOOD_WASM_LD:-}" ]; then set -- "$BLOOD_WASM_LD"; fi
  for candidate do
    linker=$(command -v "$candidate") || continue
    if "$linker" --version >/dev/null 2>&1; then
      printf '%s\n' "$linker"
      return 0
    fi
  done
  return 1
}
if ! BLOOD_CLANG=$(select_clang clang-20 clang /opt/homebrew/opt/llvm/bin/clang /usr/bin/clang); then
  install_hint 'Install Clang with WebAssembly support or set BLOOD_CLANG to its path.' 'brew install llvm' 'sudo apt-get install clang-20'
fi
if ! BLOOD_WASM_LD=$(select_linker "$PWD/.rend/llvm/bin/wasm-ld" wasm-ld-20 wasm-ld \
    /opt/homebrew/opt/lld/bin/wasm-ld /opt/homebrew/opt/llvm/bin/wasm-ld); then
  install_hint 'Install wasm-ld from LLVM LLD or set BLOOD_WASM_LD to its path.' 'brew install lld' 'sudo apt-get install lld-20'
fi
if [ "$problems" != 0 ]; then
  echo 'See START HERE.md for the installation commands. Run ./studio --check again when ready.' >&2
  exit 1
fi
export BLOOD_CLANG BLOOD_WASM_LD
echo "Ready for Rend Studio on $(uname -sm)."
printf '  Clang    %s\n  wasm-ld  %s\n' "$BLOOD_CLANG" "$BLOOD_WASM_LD"
[ "${1:-}" = --check ] && exit 0

if [ ! -f site/Grand-Siege.html ] || [ ! -x ./rend ]; then
  echo "Extract the full Studio archive before starting." >&2
  exit 1
fi
[ -d tools/art/node_modules/@napi-rs/canvas ] || npm ci --prefix tools/art --no-audit --no-fund
[ -x site/node_modules/.bin/playwright ] || npm ci --prefix site --no-audit --no-fund
# Only the local rollback trial uses this browser. WebKit is optional for contributors running tests.
site/node_modules/.bin/playwright install --only-shell chromium
echo 'Preparing Blood and the game packages. The first compiler download is about 120 MB.'
./rend blood-path --prepare >/dev/null
echo 'Building the local games…'
exec node site/server.mjs
