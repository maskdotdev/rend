# Sourced from the workspace root. The Windows preview and the game exports
# share this pinned toolchain, just as every build shares the Blood compiler.

# Print the absolute tool prefix for x86_64 or aarch64, fetching LLVM-MinGW on
# first use. LLVM_MINGW points to an existing installation with a bin/
# directory, including for offline use.
rend_mingw_prefix() (
    set -eu
    version=20261215
    compiler=${LLVM_MINGW:-$PWD/.rend/windows/llvm-mingw-$version}
    if [ -z "${LLVM_MINGW:-}" ] && [ ! -d "$compiler" ]; then
        case "$(uname -s)-$(uname -m)" in
            Darwin-*) host=macos-universal
                digest=b4351e7d29b9b0a706802a29e9006b0c617e06608d8d781d521d463c783bf46c ;;
            Linux-x86_64) host=ubuntu-22.04-x86_64
                digest=7f4e94c4c3a22644d55d161c15c3c0cb4aae2373a83af87e460bb8c0af7058be ;;
            Linux-aarch64) host=ubuntu-22.04-aarch64
                digest=8285046ceb5fb848bcdb8db2bdaef075725453b128ab339f8d4498140dd62eb5 ;;
            *) echo 'Set LLVM_MINGW to an LLVM-MinGW installation for this host.' >&2; exit 1 ;;
        esac
        mkdir -p "$PWD/.rend/windows"
        tmp=$(mktemp -d "$PWD/.rend/windows/sdk.XXXXXX")
        trap 'rm -rf "$tmp"' EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM HUP
        archive="llvm-mingw-$version-ucrt-$host.tar.xz"
        echo "Fetching $archive" >&2
        curl -fsSL --retry 2 --proto '=https' -o "$tmp/sdk.tar.xz" \
            "https://github.com/mstorsjo/llvm-mingw/releases/download/$version/$archive"
        if command -v sha256sum >/dev/null; then
            actual=$(sha256sum "$tmp/sdk.tar.xz")
        else
            actual=$(shasum -a 256 "$tmp/sdk.tar.xz")
        fi
        [ "${actual%% *}" = "$digest" ] || { echo "Unexpected checksum for $archive." >&2; exit 1; }
        mkdir "$tmp/sdk"
        tar -xJf "$tmp/sdk.tar.xz" --strip-components=1 -C "$tmp/sdk"
        mv "$tmp/sdk" "$compiler"
    fi

    prefix="$compiler/bin/$1-w64-mingw32"
    [ -x "$prefix-clang" ] || { echo "Missing compiler at $prefix-clang." >&2; exit 1; }
    printf '%s\n' "$(CDPATH='' cd -- "$compiler/bin" && pwd -P)/$1-w64-mingw32"
)
