// Load the game and a stand-in module without opening a window.
// Run ./tools/check-preview to build and exercise both versions.
#include <stdint.h>
#include <stddef.h>
#include <string.h>

#ifdef STAND_IN
// The default probe injects errors. INPUT_PROBE instead responds to the desktop host's
// fixed-stage controls and changes the picture when paused, for input and GL rollback tests.
static int entered;
int32_t blood_thread_enter(void) { entered++; return 0; }
void blood_thread_leave(void) { entered--; }
int32_t blood_last_trap_code(void) { return 7; }
const char *blood_last_trap_msg(void) { return "stand-in trap"; }

uint32_t rend_frame(const uint32_t *in, size_t in_len, uint32_t *out, size_t out_len) {
    if (in_len != 40 || out_len != 12328 || in[0] != 2) return 2;
    if (entered != 1) return 99;
#ifndef INPUT_PROBE
    if (in[5]) return in[5] - 100;
#endif
    memset(out, 0, out_len * sizeof *out);
    memcpy(out, in + 8, 32 * sizeof *out);
    out[0] = 1;
    out[1] += in[1];
    if (!out[9]) out[9] = 1;
    out[32] = 3;
    static const uint32_t packets[36] = {
        2, 4096, 4096, 960, 540, 0, 0, 0, 0, 0xffffffff, 0, 0,
        1, 0, 8191, 4096, 1, 1000, 500, 24, 12, 0xffffffff, 1000, 1000,
        4, 4100, 4100, 64, 64, 0, 0, 0, 0, 0x00ffffff, 1000, 0,
    };
    memcpy(out + 40, packets, sizeof packets);
#ifdef INPUT_PROBE
    uint32_t op = in[2], x = in[3], y = in[4], pointer = in[5];
    uint32_t control = y == 48 && x == 906 ? 3 : 0;
    if (y >= 288 && y <= 292) {
        if (x >= 343 && x <= 347) control = 1;
        if (x >= 613 && x <= 617) control = 2;
    }
    if (op == 1 && !out[5] && control) out[4] = control, out[5] = pointer;
    if ((op == 2 || op == 3) && pointer && pointer == out[5]) {
        if (op == 2 && control == out[4]) {
            out[33] = control;
            if (control == 3) out[35] = 1;
            else {
                out[34] = control;
                out[2]++;
                out[7] += control == 2;
                out[9] = 3 - control;
            }
        }
        out[4] = out[5] = 0;
    }
    if (op == 4) memset(out + 1, 0, 8 * sizeof *out), out[9] = 1;
    if (op == 5) out[6] ^= 1;
    if (op == 6 || op == 7) out[10] = op == 6;
    out[64] = 3; // A glow changes when the host swaps material.
    out[73] = in[7] ? 0xff0000ff : 0x00ff00ff;
    out[74] = 0;
#else
    if (in[3] < out_len) out[in[3]] = in[4];
#endif
    return 1;
}
#else
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>

static char err[REND_ERROR];
static uint32_t in[40], out[REND_WORDS], checks;

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "line %d: %s\nlast error: %s\n", __LINE__, #ok, err); exit(1); } } while (0)

static void boot(void) {
    memset(in, 0, sizeof in);
    in[0] = 2;
    in[3] = in[4] = in[6] = UINT32_MAX;
}

static void save(void) { memcpy(in + 8, out, 32 * sizeof *in); }

// The frame must fail with this diagnostic and leave the caller's last frame untouched.
static void refused(Game *game, const char *reason) {
    static uint32_t before[REND_WORDS];
    memcpy(before, out, sizeof out);
    err[0] = 0;
    CHECK(!game_frame(game, in, out, err));
    CHECK(strstr(err, reason));
    CHECK(!memcmp(before, out, sizeof out));
}

static void changed(Game *game, uint32_t word, uint32_t value, const char *reason) {
    in[3] = word;
    in[4] = value;
    refused(game, reason);
}

static void status(Game *game, uint32_t code, const char *reason) {
    in[5] = code + 100;
    refused(game, reason);
    in[5] = 0;
}

static void reload(const char *path, int times) {
    Game *active = game_load(path, err);
    CHECK(active);
    boot();
    CHECK(game_frame(active, in, out, err));
    save();
    for (int i = 0; i < times; i++) {
        Game *staged = game_load(path, err);
        CHECK(staged);
        CHECK(game_frame(staged, in, out, err));
        CHECK(!memcmp(in + 8, out, 32 * sizeof *in));
        uint32_t hash = frame_hash(out);
        CHECK(game_frame(active, in, out, err));
        CHECK(frame_hash(out) == hash);
        // Alternate a committed and an aborted load.
        game_destroy(i % 2 ? staged : active);
        if (i % 2 == 0) active = staged;
    }
    game_destroy(active);
    // With no game left, the next load starts from a fresh runtime.
    for (int i = 0; i < times; i++) {
        Game *alone = game_load(path, err);
        CHECK(alone);
        CHECK(game_frame(alone, in, out, err));
        game_destroy(alone);
    }
}

int main(int argc, char **argv) {
    if (argc < 2) return fprintf(stderr, "usage: native-module STAND_IN [GAME]\n"), 2;
    CHECK(!game_load("missing-module", err) && strstr(err, "cannot load"));
    CHECK(!game_load(argv[0], err));
    game_destroy(NULL);

    Game *game = game_load(argv[1], err);
    CHECK(game);
    boot();
    CHECK(game_frame(game, in, out, err));
    CHECK(out[32] == 3 && out[9] == 1);
    uint32_t hash = 2166136261u;
    for (int i = 0; i < 76; i++) hash = (hash ^ out[i]) * 16777619u;
    CHECK(frame_hash(out) == hash);
    out[76]++; // past the last packet
    CHECK(frame_hash(out) == hash);

    changed(game, 32, 0, "draw count");
    changed(game, 32, 1025, "draw count");
    changed(game, 32, UINT32_MAX, "draw count");
    changed(game, 32, 4, "draw packet 3: size");
    changed(game, 0, 2, "state schema");
    changed(game, 6, 2, "help open");
    changed(game, 8, 5, "progress");
    changed(game, 9, 3, "next target");
    changed(game, 10, 2, "suspended");
    changed(game, 34, 3, "command");
    changed(game, 35, 2, "pause request");
    for (uint32_t i = 36; i < 40; i++) changed(game, i, 1, "reserved");
    changed(game, 40, 6, "draw packet 0: unknown kind");
    changed(game, 41, 8192, "position");
    changed(game, 42, UINT32_MAX, "position");
    changed(game, 43, 0, "size");
    changed(game, 44, 4097, "size");
    changed(game, 45, 1, "source set");
    changed(game, 50, 1, "unused parameter");
    changed(game, 57, 1001, "draw packet 1: source outside");
    changed(game, 57, UINT32_MAX, "source outside");
    changed(game, 58, 501, "source outside");
    changed(game, 59, 0, "source outside");
    changed(game, 60, UINT32_MAX, "source outside");
    changed(game, 62, 1001, "effect or extra");
    changed(game, 75, 1, "draw packet 2: unused parameter");

    boot();
    CHECK(game_frame(game, in, out, err));
    save();
    changed(game, 20, 9, "changed state word 20");
    in[1] = 1; // the same change is legal when time advances
    CHECK(game_frame(game, in, out, err) && out[20] == 9 && out[1] == 1);
    in[1] = 0;
    in[3] = UINT32_MAX;

    status(game, 0, "trapped (code 7): stand-in trap");
    status(game, 2, "ABI");
    status(game, 3, "restart explicitly");
    status(game, 4, "checkpoint");
    status(game, 5, "stale input");
    status(game, 6, "invalid request");
    status(game, 9, "unknown status 9");
    CHECK(game_frame(game, in, out, err)); // still usable after every rejection
    game_destroy(game);

    for (int i = 1; i < argc; i++) reload(argv[i], 100);
    printf("ok: %u checks\n", checks);
    return 0;
}
#endif
