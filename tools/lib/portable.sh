# Sourced from the workspace root. The portable builds and desktop tests share
# a single interpreter revision. Only opt-in commands need this source tree.

# Runs a command while no other one holds the lock file $1. Two builds at once would spoil each other's folder.
rend_in_turn() {
    lock=$1
    shift
    {
        if command -v flock >/dev/null 2>&1; then flock -x 9
        elif command -v lockf >/dev/null 2>&1; then lockf 9
        fi
        "$@" 9>&-
    } 9>>"$lock"
}

# The folder appears whole, so nobody has to wait for one that exists.
rend_clone() {
    [ ! -e "$1" ] || return 0
    rm -rf "$1.new"
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$2" "$3" "$1.new" && mv "$1.new" "$1"
}

rend_pinned_source() {
    directory=$1
    if [ ! -e "$directory" ]; then rend_in_turn "$directory.lock" rend_clone "$directory" "$2" "$3" || exit 1; fi
    if [ "$(git -C "$directory" rev-parse HEAD)" != "$4" ]; then
        echo "Expected $2 at $4 in $directory." >&2
        exit 1
    fi
    (CDPATH='' cd -- "$directory" && pwd -P)
}

rend_sdl_source() {
    mkdir -p .rend/deps
    rend_pinned_source "${SDL_SOURCE:-$PWD/.rend/deps/SDL-3.4.20}" release-3.4.20 \
        https://github.com/libsdl-org/SDL.git f00dc919ca35b9756316e86c4777392de442f9b2
}

rend_wamr_source() {
    mkdir -p .rend/scene
    rend_pinned_source "${WAMR_SOURCE:-$PWD/.rend/scene/WAMR-2.4.6}" WAMR-2.4.6 \
        https://github.com/wasm-micro-runtime/wasm-micro-runtime.git 0fa421193212b3fb45c7f59ec53662cc2851fcc7
}

rend_make_wamr() {
    folder=$1
    shift
    cmake -B "$folder" "$@" && cmake --build "$folder" --target vmlib --parallel 4
}

# Return a host static library built without JIT, AOT, SIMD, WASI or signal handlers.
rend_wamr_library() (
    runtime=$1
    build=$PWD/.rend/scene
    mkdir -p "$build"
    case $(uname -s) in
        Darwin) host=darwin; set -- "-DCMAKE_OSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-15.0}" ;;
        Linux) host=linux; set -- ;;
        *) echo 'Building the host interpreter requires a macOS or Linux development host.' >&2; exit 2 ;;
    esac
    for tool in cmake git cc; do
        command -v "$tool" >/dev/null 2>&1 || { echo "Install $tool to build the host interpreter." >&2; exit 2; }
    done

    # CMake caches the absolute source directory. Keep a separate build for
    # each checkout so WAMR_SOURCE can be set or unset between runs.
    source_id=$(printf '%s' "$runtime" | cksum | cut -d' ' -f1)
    cache=$build/wamr-$source_id
    rend_in_turn "$cache.lock" rend_make_wamr "$cache" -S "$runtime/product-mini/platforms/$host" "$@" \
        -DCMAKE_BUILD_TYPE=Release -DWAMR_BUILD_INTERP=1 -DWAMR_BUILD_FAST_INTERP=1 \
        -DWAMR_BUILD_AOT=0 -DWAMR_BUILD_JIT=0 -DWAMR_BUILD_FAST_JIT=0 \
        -DWAMR_BUILD_LIBC_BUILTIN=0 -DWAMR_BUILD_LIBC_WASI=0 -DWAMR_BUILD_SIMD=0 \
        -DWAMR_BUILD_LIB_PTHREAD=0 -DWAMR_BUILD_MULTI_MODULE=0 \
        -DWAMR_DISABLE_HW_BOUND_CHECK=1 -DWAMR_BUILD_DUMP_CALL_STACK=0 \
        -DWAMR_BUILD_REF_TYPES=1 -DWAMR_BUILD_BULK_MEMORY=1 >&2 || exit 1
    printf '%s\n' "$cache/libiwasm.a"
)
