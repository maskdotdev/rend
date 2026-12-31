// The recording of a run in pieces, for a game with tape.pieces. docs/pixel-tape.md has the format. The game's library writes a
// piece with engine/pieces into memory of this file, which keeps the finished ones of the last hour, as platform/web/pixels.mjs
// does in a page. pixels.m includes this file once, after the state of the run. Main thread only.
#pragma once

// A player that follows a recording writes an ordinary one beside it, and goes on with that after the end.
static bool reeling;
static uint32_t *reel, reel_words; // The piece that is being written.
static NSMutableArray<NSData *> *reel_kept;

static NSData *reel_cut(void) { return [NSData dataWithBytes:reel length:rend_reel_cut(run, WORDS, reel, reel_words) * sizeof *reel]; }

static void reel_begin(uint32_t number) {
    must("rend_reel", rend_reel(number, seed, rend_profile(run, WORLD), run, WORDS, history, HISTORY, out, OUTPUTS, reel, reel_words));
}

// The run has opened and played nothing.
static void reel_start(void) {
    reeling = !watching;
    if (!reeling) return;
    reel_kept = [NSMutableArray new];
    reel_words = rend_reel_size();
    reel = reallocf(reel, reel_words * sizeof *reel);
    if (!reel) die(@"Not enough memory for the recording.");
    reel_begin(0);
}

static void reel_note(uint32_t keys, uint32_t x, uint32_t y, const uint32_t *batch, uint32_t count) {
    if (recording.failed) return;
    recording.length++;
    if (!rend_reel_note(keys, x, y, batch, count, reel, reel_words)) return;
    [reel_kept addObject:reel_cut()];
    if (reel_kept.count > 3600 / REND_PIECES - 1) [reel_kept removeObjectAtIndex:0];
    reel_begin(1);
}

// All of it in one file. The run goes on in the piece that this ends for now.
static const uint32_t *reel_bytes(size_t *count) {
    static NSMutableData *all;
    *count = 0;
    if (recording.failed || !recording.length) return NULL;
    all = [NSMutableData new];
    for (NSData *piece in reel_kept) [all appendData:piece];
    [all appendData:reel_cut()];
    *count = all.length;
    return all.bytes;
}
