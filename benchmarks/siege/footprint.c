// For one dedicated Playwright installation, report each process's ancestry
// flag, physical footprint and executable name. Keep process IDs local.
#include <errno.h>
#include <inttypes.h>
#include <libproc.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

// Node starts this helper directly, so our parent is also the browser's ancestor.
static int ours(pid_t pid) {
  struct proc_bsdshortinfo info;
  const pid_t node = getppid();
  while (pid > 1 && pid != node) {
    if (proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof(info)) != (int)sizeof(info)) return 0;
    pid = (pid_t)info.pbsi_ppid;
  }
  return pid > 1;
}

int main(int argc, char **argv) {
  static pid_t pids[32768];
  if (argc != 2 || argv[1][0] != '/' ||
      (!strstr(argv[1], "/chromium-") && !strstr(argv[1], "/webkit-"))) return 2;
  const size_t prefix = strlen(argv[1]);
  if (argv[1][prefix - 1] != '/') return 2;
  int bytes = proc_listpids(PROC_UID_ONLY, getuid(), pids, sizeof(pids));
  if (bytes <= 0 || bytes >= (int)sizeof(pids)) return 1;
  int count = bytes / (int)sizeof(*pids);
  for (int i = 0; i < count; i++) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    struct rusage_info_v4 usage;
    if (proc_pidpath(pids[i], path, sizeof(path)) <= 0 || strncmp(path, argv[1], prefix)) continue;
    if (proc_pid_rusage(pids[i], RUSAGE_INFO_V4, (rusage_info_t *)&usage)) {
      if (errno == ESRCH) continue; // It exited after the path check.
      perror("proc_pid_rusage");
      return 1;
    }
    printf("%d\t%" PRIu64 "\t%s\n", ours(pids[i]), usage.ri_phys_footprint, strrchr(path, '/') + 1);
  }
  return 0;
}
