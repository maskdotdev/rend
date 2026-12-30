// Test only. ./tools/check-fractara --live --pace includes this in its scratch copy of platform/desktop/main.c.
// Keeps the time of each successful swap in memory from a resume command to the next pause command,
// then writes pace.log in the host's working directory. Its first line is "count width height". The
// times follow in ns, one per line. The first is the resume and the last is the pause's own swap.
#include "wire.h"
#include <SDL3/SDL.h>
#include <stdio.h>

enum { PACE_TIMES = 32768 }; // 300 s at 60 Hz needs about 18,000.

static struct {
    SDL_Window *window;
    bool recording;
    size_t count; // Runs on past PACE_TIMES, so the reader sees that times are missing.
    Uint64 times[PACE_TIMES];
} pace;

static inline void pace_mark(void) {
    Uint64 now = SDL_GetTicksNS();
    if (pace.count < PACE_TIMES) pace.times[pace.count] = now;
    pace.count++;
}

static inline bool pace_swap(SDL_Window *window) {
    if (!SDL_GL_SwapWindow(window)) return false;
    pace.window = window;
    if (pace.recording) pace_mark();
    return true;
}

// A log that is missing or cut short fails in pace.mjs.
static inline void pace_write(void) {
    int width = 0, height = 0;
    SDL_GetWindowSizeInPixels(pace.window, &width, &height);
    FILE *log = fopen("pace.log", "w");
    if (!log) return;
    fprintf(log, "%zu %d %d\n", pace.count, width, height);
    for (size_t i = 0; i < pace.count && i < PACE_TIMES; i++) fprintf(log, "%" SDL_PRIu64 "\n", pace.times[i]);
    fclose(log);
}

// A command's receipt follows its swap. Id 0 is device input. A device pause ends the recording unwritten.
static inline bool pace_frame(uint32_t id, const char *revision, bool paused, const uint32_t *frame,
                              uint32_t activated, uint32_t command) {
    if (paused) {
        if (pace.recording && id) pace_write();
        pace.recording = false;
    } else if (id && !pace.recording) {
        pace.recording = true;
        pace.count = 0;
        pace_mark();
    }
    return wire_frame(id, revision, paused, frame, activated, command);
}

// Defined last, so the calls above still reach the originals.
#define SDL_GL_SwapWindow pace_swap
#define wire_frame pace_frame
