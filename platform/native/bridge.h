// Native player boundary. The OS delivers facts and performs effects. Blood owns the loop.
#ifndef REND_NATIVE_BRIDGE_H
#define REND_NATIVE_BRIDGE_H
#include <stddef.h>
#include <stdint.h>

// Keep the numeric values in sync with the Blood event, save, screen and reporting adapters.
enum {
    RP_NONE, RP_MOUSE_DOWN, RP_MOUSE_UP, RP_SPACE_DOWN, RP_SPACE_UP, RP_UP_DOWN, RP_UP_UP,
    RP_RESTART, RP_BLUR, RP_HIDE, RP_SHOW, RP_DAMAGE, RP_QUIT, RP_DISPLAY
};
enum { RP_NO_SAVE, RP_FOUND, RP_BAD_SAVE, RP_UNAVAILABLE };
enum { RP_NOT_SHOWN, RP_SHOWN, RP_BUSY };
enum { RP_SAVE_FAILED = 1, RP_SAVE_OK, RP_REJECTED, RP_GAME_FAILED, RP_SCREEN_FAILED };

int32_t rp_run(void); // Blood. Returns 0 on clean quit, nonzero on fatal.
uint64_t rp_now(void); // monotonic nanoseconds
uint32_t rp_event(uint64_t wait_ns); // one event or RP_NONE after deadline, zero polls
uint32_t rp_refresh(void); // refresh rate in millihertz or 0
// Both slices are 40 words. The header starts with the 32-word checkpoint.
// Return 1 for a valid frame. Only a successful publish replaces the next frame for rp_show.
// This lets Blood settle an active gesture for a save without changing the live picture.
uint32_t rp_evaluate(uint32_t publish, const uint32_t *request, size_t count, uint32_t *header, size_t capacity);
// Draws and swaps the published frame. RP_NOT_SHOWN is a failure, which is fatal if it lasts.
// RP_BUSY means the system still reads every buffer. An earlier picture stays up, so just retry later.
uint32_t rp_show(void);
uint32_t rp_read(uint32_t *state, size_t count); // 32 words, RP_NO_SAVE etc.
uint32_t rp_write(const uint32_t *state, size_t count); // 32 words, 1 success
void rp_reject(void); // quarantine invalid save
void rp_report(uint32_t code);
#endif
