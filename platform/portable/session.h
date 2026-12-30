// The callable subset of the session used by a standalone player. Each slice takes
// two i32 arguments, offset and length. Only rend_take has a double (two cells).
#pragma once
#include "stage.h"

typedef enum { VM_OPEN, VM_ADVANCE, VM_PREPARE, VM_DRAW, VM_ROUTE, VM_START, VM_TAKE, VM_PROFILE,
               VM_BLEND, VM_KEYS, VM_CANCEL, VM_REST,
#ifdef REND_FACTS // a game with messages.facts
               VM_FACTS,
#endif
#ifdef REND_OPENING
               VM_OPENING,
#endif
#ifdef REND_PIECES // a game with painted pieces, whose desk is in platform/pieces/src/session.blood
               VM_DESK_SIZE, VM_DESK_OPEN, VM_DESK_SETTLE, VM_DESK_BUDGET, VM_DESK_NEXT, VM_DESK_PAINTED, VM_DESK_ENDED,
               VM_DESK_LOST, VM_DESK_EMPTY, VM_DESK_UNFINISHED, VM_DESK_USED,
#endif
               VM_METHODS } Method;
typedef struct { uint32_t at, words; } Slice;
bool vm_slice(Game *game, const char *name, uint32_t words, Slice *slice, char *error);
uint32_t *vm_view(Game *game, Slice slice); // Borrowed only until the next guest call.
// The answer goes to the first of the cells, so there is always one.
bool vm_call(Game *game, Method method, uint32_t *cells, size_t count, char *error);
#ifdef REND_COMPILED
bool game_compiled(const Game *game); // Whether machine code plays. It writes pixels with blue first. See either.c.
#else
static inline bool game_compiled(const Game *game) { (void)game; return false; }
#endif
