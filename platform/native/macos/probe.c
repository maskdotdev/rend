// Plays the game inside a finished app. export_app.blood loads this library into the app, where it runs before main and
// exits. The loop is that of module_play.blood, and both have to stay the same: every policy plays every seed, followed by
// a run of random input, and seed 1 also draws. The lines read "policy seed tick hash". TICKS, MARK and HOLD come from
// there as well: the length of a run, how often it leaves a line and how long random input holds its keys.
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
typedef uint32_t u32;
typedef struct { u32 *at; size_t size; } Part;
static _Noreturn void fail(const char *what) { fprintf(stderr, "%s\n", what); fflush(stderr); _exit(1); }
static void *find(const char *name) { void *f = dlsym(RTLD_MAIN_ONLY, name); if (!f) fail(name); return f; }
static Part part(size_t size) { u32 *at = aligned_alloc(16, ((size ? size : 1) * 4 + 15) & ~(size_t)15); if (!at) fail("memory"); return (Part){ at, size }; }
static u32 fold(u32 hash, u32 word) { return (hash ^ word) * 16777619u; }
#define P(part) part.at, part.size
#define WORLD(part) part.at, span
__attribute__((constructor)) static void play(int argc, char **argv) {
    if (argc != 15) fail("arguments");
    const u32 packets = (u32)strtoul(argv[11], NULL, 10);
    const size_t span = strtoul(argv[12], NULL, 10); // elements in a world
    const u32 source = (u32)strtoul(argv[13], NULL, 10);
    const size_t list = strtoul(argv[14], NULL, 10); // elements in a frame that holds a list, or 0
    u32 n[8];
    for (int i = 0; i < 8; i++) n[i] = (u32)strtoul(argv[i + 2], NULL, 10);
    const u32 words = n[0] ? n[0] : ((u32 (*)(void))find("rend_size"))() / 4, history = n[1], width = n[2], height = n[3], backdrop = n[4], valid = n[5], policies = n[6], seeds = n[7];
    u32 (*rend_open)(u32, u32, u32, u32, u32 *, size_t, u32 *, size_t, u32 *, size_t, u32 *, size_t) = find("rend_open");
    u32 (*rend_advance)(u32, u32, u32, u32, u32 *, size_t, u32 *, size_t, u32 *, size_t, u32 *, size_t) = find("rend_advance");
    u32 (*rend_prepare)(u32 *, size_t, u32 *, size_t) = find("rend_prepare");
    u32 (*rend_draw)(const u32 *, size_t, const u32 *, size_t, const u32 *, size_t, const u32 *, size_t, u32 *, size_t, u32,
        u32 *, size_t, u32 *, size_t) = find("rend_draw");
    u32 (*rend_agent)(const u32 *, size_t, u32, u32 *, size_t) = find("rend_agent");
    u32 (*rend_profile)(const u32 *, size_t) = find("rend_profile");
    FILE *file = fopen(argv[1], "rb");
    if (!file || fseek(file, 0, SEEK_END)) fail("art");
    const size_t bytes = (size_t)ftell(file), area = (size_t)width * height;
    Part r = part(words), h = part(history), p = part(words), o = part(16), a = part(bytes / 4), wall = part(backdrop ? area : 0), pixels = part(packets ? packets : area);
    memset(wall.at, 0, wall.size * 4);
    memset(pixels.at, 0, pixels.size * 4);
    rewind(file);
    if (fread(a.at, 1, bytes, file) != bytes) fail("art");
    const u32 version = (u32)strtoul(argv[10], NULL, 10);
#define OPEN(seed) (memset(r.at, 0, r.size * 4), memset(h.at, 0, h.size * 4), memset(p.at, 0, p.size * 4), memset(o.at, 0, 64), \
    rend_open(seed, 0, version, 0, WORLD(r), P(h), WORLD(p), P(o)) == 1)
    if (rend_prepare(P(a), P(wall)) != 1) fail("rend_prepare refused the art");
    printf("version %u\n", version);
    for (u32 policy = 0; policy <= policies; policy++) for (u32 seed = 1; seed <= seeds; seed++) {
        if (!OPEN(seed)) fail("rend_open refused a seed");
        u32 hash = 2166136261u, random = seed * 8191 + policy, keys = 0, x = 0, y = 0;
        if (!random) random = 1;
        for (u32 tick = 1; tick <= TICKS; tick++) {
            if (policy < policies) keys = rend_agent(WORLD(r), policy, P(h));
            else if (tick % HOLD == 1) {
                random ^= random << 13; random ^= random >> 17; random ^= random << 5;
                keys = random & valid; x = random % width; y = (random >> 8) % height;
            }
            if (rend_advance(keys, x, y, source, WORLD(r), P(h), WORLD(p), P(o)) != 1) fail("rend_advance refused an input");
            for (int i = 0; i < 8; i++) hash = fold(hash, o.at[i]);
            if (tick % MARK) continue;
            for (size_t i = 0; i < r.size; i++) hash = fold(hash, r.at[i]);
            for (size_t i = 0; i < h.size; i++) hash = fold(hash, h.at[i]);
            hash = fold(hash, rend_profile(WORLD(r)));
            if (seed == 1) {
                if (rend_draw(WORLD(r), P(h), WORLD(p), P(a), P(wall), 256, pixels.at, list ? list : pixels.size, P(o)) != 1) fail("rend_draw refused a state");
                if (packets) {
                    const size_t used = 40 + (list ? 8 * (size_t)(pixels.at[32] + pixels.at[33]) + 4 * (size_t)pixels.at[38] : 12 * (size_t)pixels.at[32]);
                    if (!pixels.at[32] || used > packets) fail("invalid packet count");
                    for (size_t i = 0; i < used; i++) hash = fold(hash, pixels.at[i]);
                } else {
                    for (size_t i = 0; i < area; i++) hash = fold(hash, pixels.at[i] & 0xffffff);
                }
            }
            printf("%u %u %u %u\n", policy, seed, tick, hash);
        }
    }
    fflush(stdout);
    _exit(0);
}
