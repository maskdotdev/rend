// One validator for native and interpreted game output. Copy only complete, accepted frames.
// REND_SPRITES accepts only what its renderer in draw.c can draw, at the one size those games have.
#include "stage.h"
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

enum { STATE_IN = 8, COUNT = 32, PACKETS = 40, STRIDE = 12, DRAWS = 1024 };
#ifdef REND_SPRITES
enum { ATLAS_WIDTH = 512, ATLAS_HEIGHT = 256 };
#else
enum { ATLAS_WIDTH = 1024, ATLAS_HEIGHT = 512 };
#endif

static bool fail(char *err, const char *format, ...) {
    va_list args;
    va_start(args, format);
    vsnprintf(err, REND_ERROR, format, args);
    va_end(args);
    return false;
}

static bool reject(uint32_t status, const uint32_t *input, char *err) {
    switch (status) {
    case 2: return fail(err, "game rejected the buffers or ABI version %u", input[0]);
    case 3: return fail(err, "saved state (schema %u) is incompatible with this game; restart explicitly to use it", input[STATE_IN]);
    case 4: return fail(err, "game rejected an invalid checkpoint");
    case 5: return fail(err, "stale input: expected tick %u, game is at tick %u", input[6], input[STATE_IN + 1]);
    case 6: return fail(err, "game rejected an invalid request (operation %u, ticks %u)", input[2], input[1]);
    default: return fail(err, "game returned unknown status %u", status);
    }
}

typedef struct {
    uint32_t word, low, high;
    const char *name;
} Bound;

#ifdef REND_SPRITES
static const Bound sprite_bounds[] = {
    {COUNT, 1, DRAWS, "draw count"},
    {0, DYNAMIC_SCHEMA, DYNAMIC_SCHEMA, "state schema"},
    {10, 0, 1, "suspended"},
    {34, 0, 65535, "command"},
    {35, 0, 1, "pause request"},
    {STAGE_W_WORD, STAGE_W, STAGE_W, "stage width"},
    {STAGE_H_WORD, STAGE_H, STAGE_H, "stage height"},
    {38, 0, 0, "reserved"},
    {39, 0, 0, "reserved"},
};
#else
// The words before the packets that docs/preview-protocol.md bounds. Everything else there is opaque.
static const Bound fixed_bounds[] = {
    {COUNT, 1, DRAWS, "draw count"},
    {0, FIXED_SCHEMA, FIXED_SCHEMA, "state schema"},
    {6, 0, 1, "help open"},
    {8, 0, 4, "progress"},
    {9, 1, 2, "next target"},
    {10, 0, 1, "suspended"},
    {34, 0, 2, "command"},
    {35, 0, 1, "pause request"},
    {36, 0, 0, "reserved"},
    {37, 0, 0, "reserved"},
    {38, 0, 0, "reserved"},
    {39, 0, 0, "reserved"},
};

// The same for games with a dynamic stage, which own more of their checkpoint.
static const Bound dynamic_bounds[] = {
    {COUNT, 1, DRAWS, "draw count"},
    {10, 0, 1, "suspended"},
    {34, 0, 65535, "command"},
    {35, 0, 1, "pause request"},
    {STAGE_W_WORD, 1, STAGE_MAX, "stage width"},
    {STAGE_H_WORD, 1, STAGE_MAX, "stage height"},
    {38, 0, 0, "reserved"},
    {39, 0, 0, "reserved"},
};
#endif

// Packet: kind, x, y, width, height, source x, y, width, height, color, effect, extra.
static const char *packet_fault(const uint32_t *p) {
    enum { RECT, SPRITE, LAKE, GLOW, RING, ELLIPSE };
    if (p[0] > ELLIPSE) return "unknown kind";
#ifdef REND_SPRITES
    if (p[0] > SPRITE) return "the sprite renderer draws only kinds 0 and 1";
    if (p[10] | p[11]) return "the sprite renderer has no effect or extra";
#endif
    if (p[1] > 8191 || p[2] > 8191) return "position out of range";
    if (p[3] - 1 > 4095 || p[4] - 1 > 4095) return "size out of range"; // 0 wraps
    if (p[10] > 1000 || p[11] > 1000) return "effect or extra above 1000";
    if (p[0] == SPRITE) {
        if (!p[7] || !p[8] || p[5] > ATLAS_WIDTH || p[7] > ATLAS_WIDTH - p[5] ||
            p[6] > ATLAS_HEIGHT || p[8] > ATLAS_HEIGHT - p[6]) return "source outside the atlas";
        return NULL;
    }
    if (p[5] | p[6] | p[7] | p[8]) return "source set on a kind without one";
    if (p[11] || (p[10] && p[0] != RING)) return "unused parameter is not zero";
    return NULL;
}

static bool validate(const uint32_t *input, const uint32_t *frame, char *err) {
#ifdef REND_SPRITES
    const Bound *bounds = sprite_bounds;
    size_t count = REND_COUNT(sprite_bounds);
#else
    bool dynamic = dynamic_stage(frame);
    const Bound *bounds = dynamic ? dynamic_bounds : fixed_bounds;
    size_t count = dynamic ? REND_COUNT(dynamic_bounds) : REND_COUNT(fixed_bounds);
#endif
    for (size_t i = 0; i < count; i++) {
        uint32_t value = frame[bounds[i].word];
        if (value < bounds[i].low || value > bounds[i].high)
            return fail(err, "invalid frame: %s (word %u) is %u, expected %u to %u", bounds[i].name,
                        bounds[i].word, value, bounds[i].low, bounds[i].high);
    }
    if (input[STATE_IN] && frame[0] != input[STATE_IN])
        return fail(err, "invalid frame: the state schema changed from %u to %u", input[STATE_IN], frame[0]);
    // A render with no input and no ticks must return an existing state unchanged.
    if (!input[1] && !input[2] && !input[5] && input[STATE_IN])
        for (uint32_t i = 0; i < REND_STATE; i++)
            if (frame[i] != input[STATE_IN + i])
                return fail(err, "invalid frame: rendering changed state word %u from %u to %u", i,
                            input[STATE_IN + i], frame[i]);
    const uint32_t *p = frame + PACKETS;
    for (uint32_t i = 0; i < frame[COUNT]; i++, p += STRIDE) {
        const char *fault = packet_fault(p);
        if (fault)
            return fail(err, "invalid draw packet %u: %s (kind %u, position %u,%u, size %ux%u, "
                        "source %u,%u %ux%u, effect %u, extra %u)", i, fault, p[0], p[1], p[2],
                        p[3], p[4], p[5], p[6], p[7], p[8], p[10], p[11]);
    }
    return true;
}

bool accept_frame(uint32_t status, const uint32_t *input, const uint32_t *frame, uint32_t *output, char *err) {
    if (status != 1) return reject(status, input, err);
    if (!validate(input, frame, err)) return false;
    // A statically linked game can write directly into an unpublished candidate.
    if (output != frame) memcpy(output, frame, (PACKETS + STRIDE * (size_t)frame[COUNT]) * sizeof *output);
    return true;
}

static size_t used_words(const uint32_t *frame) {
    return PACKETS + STRIDE * (size_t)frame[COUNT];
}

#ifdef REND_OTA
bool same_frame(const uint32_t *a, const uint32_t *b) {
    return a[COUNT] == b[COUNT] && !memcmp(a, b, used_words(a) * sizeof *a);
}
#endif

uint32_t frame_hash(const uint32_t *frame) {
    uint32_t hash = 2166136261u;
    size_t end = used_words(frame);
    for (size_t i = 0; i < end; i++) hash = (hash ^ frame[i]) * 16777619u;
    return hash;
}
