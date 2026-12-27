// Plays the fixed course of tools/pixels/devices.mjs and prints what became of it as one line of JSON. There is no window,
// clock or input, so two devices that print the same digests played the same ticks and drew the same pictures.
//
// It calls the game through session.h, as the players do. Link it with native.c for machine code or with interpreter.c
// for a module. course.mjs does the same in a browser and must stay the same step for step.
#include "../portable/session.h"
#include "project.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { MAGIC = 0x31524352, HEAD = 6, LEG = 4, OUTPUTS = 16, SEEDED = 0, RECORDING = 2, WHOLE = 256 };

typedef struct { uint32_t *words; size_t count; } File;

static bool read_file(const char *path, File *file) {
    FILE *in = fopen(path, "rb");
    if (!in) return false;
    long size = fseek(in, 0, SEEK_END) ? -1 : ftell(in);
    rewind(in);
    file->words = size > 0 && size % 4 == 0 ? malloc((size_t)size) : NULL;
    file->count = (size_t)(size > 0 ? size : 0) / 4;
    bool ok = file->words && fread(file->words, 4, file->count, in) == file->count;
    fclose(in);
    return ok;
}

// One digest carried on from one world to the next. Each step can be undone, so one difference stays in it. The shift
// brings high bits down. Without it a wrong top bit touches only the top bit, and a second one would hide the first.
static inline uint32_t mix(uint32_t hash, uint32_t word) {
    hash = (hash ^ word) * 16777619u;
    return hash ^ hash >> 15;
}

static uint32_t digest(uint32_t hash, const uint32_t *words, size_t count) {
    for (size_t i = 0; i < count; i++) hash = mix(hash, words[i]);
    return hash;
}

// Machine code writes the pixels as a Mac shows them, with blue first. Read them as a browser has them.
static uint32_t picture_digest(uint32_t hash, const uint32_t *words, size_t count) {
#if !COURSE_PACKETS && !defined(REND_SESSION) // which interpreter.c needs
    for (size_t i = 0; i < count; i++) {
        const uint32_t p = words[i];
        hash = mix(hash, (p & 0xff00ff00u) | (p >> 16 & 255) | (p & 255) << 16);
    }
    return hash;
#else
    return digest(hash, words, count);
#endif
}

static double now(void) {
    struct timespec t;
#if defined(_WIN32)
    timespec_get(&t, TIME_UTC);
#else
    clock_gettime(CLOCK_MONOTONIC, &t);
#endif
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}

static FILE *out;
static bool begun; // the list of checkpoints is open

static int stopped(const char *why) {
    fprintf(out, begun ? "],\"error\":\"" : "{\"error\":\"");
    for (; *why; why++) if (*why >= ' ' && *why != '"' && *why != '\\') putc(*why, out);
    fprintf(out, "\"}\n");
    return 1;
}

#define PART(slice) (slice).at, (slice).words
#define WORLD(slice) (slice).at, COURSE_SPAN
#define CALL(method, ...) (vm_call(game, method, memcpy(cells, (uint32_t[]){__VA_ARGS__}, sizeof((uint32_t[]){__VA_ARGS__})), \
    sizeof((uint32_t[]){__VA_ARGS__}) / 4, error) && cells[0] == 1)

/** Writes the line to `to`. `world_at` names a tick after which to print the world itself instead, or is 0. */
int course(FILE *to, const char *module, const char *path, const char *art_path, uint32_t world_at) {
    static char error[REND_ERROR];
    out = to;
    begun = false;
    error[0] = 0;
    uint32_t cells[16];
    File plan, art = {0};
    if (!read_file(path, &plan) || plan.count < HEAD || plan.words[0] != MAGIC) return stopped("cannot read the course");
    if (COURSE_ART && !read_file(art_path, &art)) return stopped("cannot read the artwork");
    const uint32_t total = plan.words[1], legs = plan.words[2], every = plan.words[3], report = plan.words[4];
    if (plan.words[5] != COURSE_WORLD || !every || !report) return stopped("the course belongs to another build");

    Game *game = game_load(module, error);
    Slice run, history, before, output, wall, frame, sprites;
    if (!game || !vm_slice(game, "run", COURSE_WORLD, &run, error) || !vm_slice(game, "history", COURSE_HISTORY, &history, error) ||
        !vm_slice(game, "previous", COURSE_WORLD, &before, error) || !vm_slice(game, "output", OUTPUTS, &output, error) ||
        !vm_slice(game, "wall", COURSE_BACKDROP ? COURSE_WIDTH * COURSE_HEIGHT : 0, &wall, error) ||
        !vm_slice(game, "frame", COURSE_FRAME, &frame, error) || !vm_slice(game, "art", (uint32_t)art.count, &sprites, error))
        return stopped(error);
    if (art.count) memcpy(vm_view(game, sprites), art.words, art.count * 4);
    if (!CALL(VM_PREPARE, PART(sprites), PART(wall))) return stopped(error[0] ? error : "rend_prepare refused the artwork");

    uint32_t tick = 0, worlds = 2166136261u, pictures = worlds, screens = worlds, frames = 0;
    double ticking = 0, drawing = 0, slowest = 0;
    if (!world_at) begun = fprintf(out, "{\"checkpoints\":[") > 0;
    const uint32_t *next = plan.words + HEAD, *end = plan.words + plan.count;
    for (uint32_t leg = 0; leg < legs; leg++) {
        if (end - next < LEG || (size_t)(end - next - LEG) / 3 < next[2]) return stopped("the course ends early");
        const uint32_t runs = next[2], version = next[3];
        if (!CALL(VM_OPEN, next[0], next[1], version, SEEDED, WORLD(run), PART(history), WORLD(before), PART(output)))
            return stopped(error[0] ? error : "rend_open refused a leg");
        next += LEG;
        for (uint32_t i = 0; i < runs; i++, next += 3) {
            for (uint32_t n = next[2]; n--;) {
                const double from = now();
                if (!CALL(VM_ADVANCE, next[0], next[1] & 0xffff, next[1] >> 16, RECORDING, WORLD(run), PART(history), WORLD(before), PART(output)))
                    return stopped(error[0] ? error : "rend_advance refused an input");
                const double took = now() - from;
                ticking += took;
                if (took > slowest) slowest = took;
                tick++;
                worlds = digest(worlds, vm_view(game, run), COURSE_WORLD);
                screens = digest(screens, vm_view(game, output), OUTPUTS);
                if (tick == world_at) {
                    const uint32_t *w = vm_view(game, run);
                    for (uint32_t j = 0; j < COURSE_WORLD; j++) fprintf(out, "%08x\n", w[j]);
                    return 0;
                }
                if (tick % every == 0) {
                    const double start = now();
                    // A new blend for every frame, as on a screen that refreshes at its own pace.
                    if (!CALL(VM_DRAW, WORLD(run), PART(history), WORLD(before), PART(sprites), PART(wall),
                              tick / every * 37 % (WHOLE + 1), frame.at, COURSE_LIST ? 1 : frame.words, PART(output)))
                        return stopped(error[0] ? error : "rend_draw refused a frame");
                    drawing += now() - start;
                    frames++;
                    const uint32_t *shown = vm_view(game, frame); // behind a list lies what earlier ones left
                    pictures = picture_digest(pictures, shown, COURSE_LIST ? 40 + 8 * (size_t)(shown[32] + shown[33]) + 4 * (size_t)shown[38] : COURSE_FRAME);
                }
                if (tick % report == 0 || tick == total) {
                    fprintf(out, "%s[%u,\"%08x\",\"%08x\",\"%08x\"]", tick <= report ? "" : ",", tick, worlds, pictures, screens);
                }
            }
        }
    }
    if (tick != total) return stopped("the course has another length");
    fprintf(out, "],\"ticks\":%u,\"frames\":%u,\"tickMs\":%.6f,\"slowestMs\":%.4f,\"drawMs\":%.4f}\n",
           tick, frames, ticking / tick, slowest, frames ? drawing / frames : 0);
    game_destroy(game);
    return 0;
}

#ifndef REND_COURSE_APP // An app has a main of its own.
int main(int count, char **args) {
    out = stdout;
    if (count < 4) return stopped("usage: course MODULE COURSE ART [TICK]");
    return course(stdout, args[1], args[2], args[3], count > 4 ? (uint32_t)strtoul(args[4], NULL, 10) : 0);
}
#endif
