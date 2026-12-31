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
// Right before each tick of live play takes its messages. Hand over there what arrived since the last one. A tick that ends a rest
// takes what waited and does not ask.
typedef void (*RendTick)(void *state);
void rend_on_tick(void *state, RendTick tick);
// How many more messages fit before the next tick takes them. A full queue stops the game.
uint32_t rend_room(void *state);

// For a world that keeps a rend.Server, as the browser's adapter has onAsk and facts. `run` and `number` together name a request
// for as long as the player is open, also when it is sent again. One that is `latest` is worth nothing once a newer one is there.
// Its words are borrowed for one callback.
typedef struct { uint32_t run, number, count; bool latest; const uint32_t *words; } RendAsk;
typedef void (*RendAsked)(void *state, const RendAsk *ask);
void rend_on_ask(void *state, RendAsked asked);
// Delivers the number of the request and then these words. Returns false without a message once the run that asked is over.
bool rend_answer(void *state, uint32_t run, uint32_t number, uint32_t kind, const uint32_t *words, uint32_t count);
// What is true now, by its place in messages.facts. A list has as many rows as you say, every other fact has one. The world
// gets the difference with its next tick, and also after a restart. The words are copied before this returns.
bool rend_fact(void *state, uint32_t fact, const uint32_t *words, uint32_t rows);
