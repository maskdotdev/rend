// Only the signed proof player includes this driver. Exercise the same display
// clock, surfaces and sound as the regular game. Never write to player saves.
#include <libproc.h>
#include <sys/resource.h>

static FILE *record, *times;
static uint32_t policy, calls, stop_at, old_mode = UINT32_MAX, old_wave;
static bool all_frames, qa_finished;
static void qa_input(const uint32_t *s, uint32_t *keys, uint32_t *px, uint32_t *py) {
    if (qa_finished) return;
    if (!record) {
        const char *path = getenv("RIFT_PROOF");
        if (!path || chdir(path) || !(record = fopen("inputs.bin", "wx")) ||
            !(times = fopen("frames.csv", "wx"))) exit(2);
        policy = getenv("RIFT_POLICY") ? (uint32_t)atoi(getenv("RIFT_POLICY")) : 1;
        stop_at = getenv("RIFT_STOP") ? (uint32_t)atoi(getenv("RIFT_STOP")) : 16000;
        all_frames = getenv("RIFT_CAPTURE") != NULL;
        fprintf(times, "input,mode,room,tick,alpha,work_ms,target,submitted,bytes,peak,shot\n");
    }
    *px = *py = 0;
    const bool draft = s[0] == 2 && s[4] < 40;
    *keys = calls >= 20 && !draft ? rf_agent(s, 16384, policy) : 0;
    uint32_t input[] = {*keys, *px, *py};
    if (fwrite(input, sizeof(input), 1, record) != 1) exit(2);
    ++calls;
}

static void qa_frame(const uint32_t *s, const uint32_t *p, uint32_t alpha, double work, double target) {
    if (qa_finished) return;
    const double submitted = CACurrentMediaTime();
    struct rusage_info_v4 usage;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage)) exit(2);
    const bool done = ((s[0] == 4 || s[0] == 5) && s[4] >= 20) || calls >= stop_at;
    const bool shot = all_frames && (done || old_mode != s[0] || old_wave != s[13] ||
                     (s[0] == 1 && s[41] == 85 && alpha >= 128));
    if (shot) {
        char file[80];
        snprintf(file, sizeof file, "%u-%u.bgra", calls, alpha);
        FILE *out = fopen(file, "wx");
        if (!out || fwrite(p, 4, 960 * 540, out) != 960 * 540 || fclose(out)) exit(2);
    }
    old_mode = s[0];
    old_wave = s[13];
    fprintf(times, "%u,%u,%u,%u,%u,%.6f,%.9f,%.9f,%llu,%llu,%u\n",
            calls, s[0], s[5], s[3], alpha, work * 1000, target, submitted,
            usage.ri_phys_footprint, usage.ri_lifetime_max_phys_footprint, shot);
    if (done) {
        qa_finished = true;
        FILE *out = fopen("final.bin", "wx");
        if (!out || fwrite(s, 4, 16384, out) != 16384 || fclose(out) || fclose(times) || fclose(record)) exit(2);
        dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
    }
}
