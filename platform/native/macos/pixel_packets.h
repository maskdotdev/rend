// The session owns input, time, the world and its IOSurfaces. The presenter owns only
// the staged GPU resources and an offscreen GL context. All calls are on the main thread.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// Keep the artwork alive until the next successful prepare or close. A background can
// be read again on a change of scene. A refused reload leaves the previous artwork active.
bool packet_prepare(const uint32_t *art, uint32_t words, uint32_t width, uint32_t height, char error[512]);
bool packet_present(const uint32_t *frame, uint32_t *bgra, char error[512]);
void packet_close(void);
