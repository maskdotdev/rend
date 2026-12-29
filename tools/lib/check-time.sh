# Optional wall time between phases. Leave commands, output and set -e
# alone. Only the two top-level check scripts source this file.
check_label=
check_phase() {
    [ "${REND_TIMINGS:-}" = 1 ] || return 0
    check_now=$(date +%s)
    if [ -n "$check_label" ]; then
        printf '[%s] %4d s  %s\n' "${0##*/}" "$((check_now - check_start))" "$check_label" >&2
    fi
    check_start=$check_now
    check_label=${1:-}
}
