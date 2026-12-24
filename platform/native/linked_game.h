// A fixed arcade game linked into the player. The generated header uses its own Blood trap prefix.
#ifndef REND_LINKED_GAME_H
#define REND_LINKED_GAME_H
#include "../desktop/stage.h"
#include "linked.h"
#include <stdio.h>

// The caller owns REND_WORDS of scratch. Never publish a failed request.
static inline bool linked_frame(const uint32_t *request, uint32_t *candidate, char *err) {
    uint32_t status = rend_frame(request, REND_INPUT, candidate, REND_WORDS);
    if (game_last_trap_code()) {
        const char *reason = game_last_trap_msg();
        snprintf(err, REND_ERROR, "game: %s", reason ? reason : "Blood trap");
        return false;
    }
    return accept_frame(status, request, candidate, candidate, err);
}
#endif
