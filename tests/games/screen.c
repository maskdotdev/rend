// A recorded turn through the real portable player. No window or clock is needed.
#define SDL_MAIN_HANDLED 1
#include "../../platform/export/session.c"
#include <assert.h>

#undef main
int main(void) {
    unsigned char file[4096];
    size_t bytes = fread(file, 1, sizeof file, stdin);
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p && tape_open(&p->watch, file, bytes));
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO));
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(load_game(p) && restart(p));
    assert(p->width == 390 && p->height == 844);
    while (p->source == RECORDING) assert(step(p));
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &bytes);
    assert(data && p->capture.final_hash == p->watch.final_hash);
    assert(fwrite(data, 1, bytes, stdout) == bytes);
    assert(restart(p) && p->width == WIDTH && p->height == HEIGHT);
    tap(p, 1);
    assert(step(p) && p->capture.length == 1 && p->capture.used == 0);
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
