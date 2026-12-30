# One private runner per suite. Keep each check in its own process, including
# those that launch another copy of themselves to exercise crash recovery.
checks_program=
run_check() {
    if [ -z "$checks_program" ]; then
        checks_root=$(pwd -P)
        mkdir -p "$checks_root/.rend/checks"
        checks_program=$(mktemp "$checks_root/.rend/checks/run.XXXXXX")
        trap 'rm -f "$checks_program"' EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM HUP
        "$checks_root/rend" blood build checks.main --release -o "$checks_program" </dev/null >&2
        case $(uname -s) in Darwin) checks_os=darwin ;; *) checks_os=linux ;; esac
    fi
    REND_OS=$checks_os "$checks_program" "$checks_root" "$@"
}
