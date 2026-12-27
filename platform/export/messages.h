// For a portable game with messages. Use the state from SDL_AppInit on the player thread.
// The request is borrowed for one callback. A delivery copies its words before returning.
#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef void (*RendSend)(void *state, const uint32_t *words, uint32_t count);
typedef void (*RendRest)(void *state, bool resting);
// Reports the current state on registration, then only changes.
void rend_on_rest(void *state, RendRest rest);
void rend_on_send(void *state, RendSend send);
bool rend_deliver(void *state, uint32_t kind, const uint32_t *words, uint32_t count);
