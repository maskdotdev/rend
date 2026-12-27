// The real SDL player, with the clock stopped so each press and delivery has a known tick.
#define SDL_MAIN_HANDLED 1
#include "../../platform/export/session.c"
#include <assert.h>

static uint32_t sent;

static void reply(void *state, const uint32_t *words, uint32_t count) {
    Player *p = state;
    assert(count == 2 && words[0] == p->capture.length && words[1] == vm_view(p->game, p->run)[1]);
    sent++;
    assert(rend_deliver(state, 16, words, 1));
}

#undef main
int main(void) {
    unsigned char file[4096];
    size_t bytes = fread(file, 1, sizeof file, stdin);
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p);
    if (!tape_open(&p->watch, file, bytes)) {
        SDL_free(p);
        return 2;
    }
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO));
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(load_game(p) && restart(p));
    rend_on_send(p, reply);
    while (p->source == RECORDING) assert(step(p));
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &bytes);
    assert(data && p->capture.final_hash == p->watch.final_hash);
    assert(fwrite(data, 1, bytes, stdout) == bytes);
    assert(rend_deliver(p, 17, NULL, 0));
    assert(step(p) && !sent && p->count == 1);
    tap(p, 1);
    assert(step(p) && sent == 1 && p->count == 1 && p->pending[0] == 16);
    leave(p);
    assert(step(p) && sent == 1 && p->count == 1);
    tap(p, 1);
    assert(step(p) && sent == 2);
    for (unsigned i = 1; i < TAPE_QUEUE; ++i) assert(rend_deliver(p, 18, NULL, 0));
    assert(!rend_deliver(p, 18, NULL, 0) && strstr(p->error, "queue is full"));
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
