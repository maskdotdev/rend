#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// The game owns the cue buffer until rift_audio_stop returns.
// Pass a zero mask to silence playing voices.
void rift_audio_start(const uint32_t *art, size_t count);
void rift_audio_play(uint32_t mask);
void rift_audio_stop(void);
void rift_audio_set_paused(bool paused);
uint32_t rift_pad(void);
