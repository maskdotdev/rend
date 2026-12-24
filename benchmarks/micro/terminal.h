// Shows a banded 320x180 picture in Ghostty or Kitty and reads its keyboard. One thread only.
#ifndef REND_TERMINAL_H
#define REND_TERMINAL_H
#include <stdbool.h>
#include <stdint.h>

enum { TERM_WIDTH = 320, TERM_HEIGHT = 180, TERM_BAND = 12 };

int term_begin(void); // 1 success. 0 failure, explained on stderr, with the terminal as it was.
uint32_t term_event(uint64_t wait_ns); // Next RP_* fact, or RP_NONE after the wait. Zero polls. RP_QUIT once the terminal is lost.
// Consumes TERM_WIDTH * TERM_BAND pixels, overwriting BGRA with packed RGB before compression.
// Supply whole frames in order from row 0. Returns 0 for a wrong row or a lost terminal.
int term_band(uint32_t *pixels, unsigned first_row);
bool term_stopping(void); // A signal requested a normal exit, possibly during a partial write.
void term_end(void); // Safe to repeat, after any failure and before term_begin.
#endif
