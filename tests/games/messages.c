// The real SDL player, with the clock stopped so each press and delivery has a known tick.
#define SDL_MAIN_HANDLED 1
#include "../../platform/export/session.c"
#include <assert.h>

static uint32_t sent, reports, asked, handed;
static bool resting, answer = true;

static void pause_server(void *state, bool stopped) {
    assert(state && (!reports || stopped != resting));
    resting = stopped;
    reports++;
}

static void reply(void *state, const uint32_t *words, uint32_t count) {
    Player *p = state;
    const uint32_t *world = vm_view(p->game, p->run);
    assert(count == 2 && words[0] == world[0] && words[1] == world[1] && !resting);
    sent++;
    if (answer) assert(rend_deliver(state, 16, words, 1));
}

// Right before a tick of live play. What it hands over belongs to that tick.
static void feed(void *state) {
    assert(state && !resting && rend_room(state) == TAPE_QUEUE - ((Player *)state)->count);
    asked++;
    for (uint32_t i = 0; i < handed; i++) if (!rend_deliver(state, 19, NULL, 0)) break;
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
    rend_on_rest(p, pause_server);
    assert(reports == 1 && resting);
    rend_on_send(p, reply);
    rend_on_tick(p, feed);
    while (p->source == RECORDING) assert(step(p));
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &bytes);
    assert(data && p->capture.final_hash == p->watch.final_hash);
    assert(fwrite(data, 1, bytes, stdout) == bytes);
    assert(rend_deliver(p, 17, NULL, 0) && rend_room(p) == TAPE_QUEUE - 1);
    assert(step(p) && !sent && p->count == 1);
    tap(p, 1);
    assert(step(p) && !asked && sent == 1 && p->count == 1 && p->pending[0] == 16);
    assert(reports == 2 && !resting);
    p->down[SDL_SCANCODE_SPACE] = true;
    leave(p);
    assert(!p->down[SDL_SCANCODE_SPACE] && resting == !SESSION_CONTINUOUS);
    assert(step(p) && sent == 1 + SESSION_CONTINUOUS && p->count == 1 && asked == SESSION_CONTINUOUS);
    tap(p, 1);
    assert(step(p) && !resting);
    assert(step(p)); // release the key before asking for another press
    SDL_Event event = { .type = SDL_EVENT_WINDOW_MINIMIZED };
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE && resting);
    assert(rend_deliver(p, 17, NULL, 0));
    event.type = SDL_EVENT_WINDOW_RESTORED;
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE && resting == !SESSION_CONTINUOUS);
    tap(p, 1);
    assert(step(p) && !resting && p->count == 1);
    handed = 1;
    const uint32_t before = asked, *h = vm_view(p->game, p->history);
    assert(step(p) && asked == before + 1 && h[INBOX] == 16 && h[INBOX + 3] == 19);
    handed = 0;

    // With one queued reply at the restart, a steady stream fills the tail first.
    // Turn replies off to hit the tick limit instead. Both runs must go on sending.
    p->access = SEEDED;
    for (unsigned pass = 0; pass < 2; pass++) {
        answer = pass == 0;
        uint32_t limit = answer ? TAPE_MESSAGE_LIMIT / 5 : TAPE_MAX_TICKS;
        assert(restart(p) && p->count == 1 && resting == !SESSION_CONTINUOUS);
        tap(p, 1);
        uint32_t before = sent;
        for (unsigned i = 0; i < limit; i++) assert(step(p) && !p->capture.failed);
        assert(p->capture.length == limit);
        for (unsigned i = 0; i < 10; i++) {
            if (!answer) assert(rend_deliver(p, 16, NULL, 0));
            assert(step(p) && p->capture.failed && p->capture.length == limit && p->count == answer);
        }
        assert(sent == before + limit + 10 && !p->error[0]);
        assert(!tape_bytes(&p->capture, vm_view(p->game, p->run), &bytes));
    }
    handed = TAPE_QUEUE + 1;
    assert(!step(p) && strstr(p->error, "queue is full"));
    p->error[0] = 0;
    p->used = p->count = handed = 0;
    report_rest(p);
    assert(rend_deliver(p, 18, NULL, 0));
    for (unsigned i = 1; i < TAPE_QUEUE; ++i) assert(rend_deliver(p, 18, NULL, 0));
    assert(!rend_deliver(p, 18, NULL, 0) && strstr(p->error, "queue is full") && resting);
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
