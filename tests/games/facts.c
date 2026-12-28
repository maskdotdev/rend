// The real SDL player with a rend.Server, and this test as its adapter. The clock stands still, so each tick is known.
#define SDL_MAIN_HANDLED 1
#include "../../platform/export/session.c"
#include <assert.h>

enum { SHIPS, TIDE, CREW };
enum { STEERS = 1, BURST = 2, ANEW = 4, WIDE = 8, MANY = 10000 };
static RendAsk heard[16];
static uint32_t words[16][WIDE], hears, fleet[MANY + 5][WIDE];

static void asked(void *state, const RendAsk *ask) {
    assert(state && hears < 16);
    memcpy(words[hears], ask->words, ask->count * sizeof(uint32_t));
    heard[hears++] = *ask;
}

static uint32_t world(Player *p, uint32_t at) { return vm_view(p->game, p->run)[at]; }
static bool tick(Player *p, uint32_t keys) {
    hears = 0;
    if (keys) tap(p, keys);
    return step(p);
}

#undef main
int main(void) {
    static unsigned char file[1 << 20];
    size_t bytes = fread(file, 1, sizeof file, stdin);
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p);
    if (!tape_open(&p->watch, file, bytes)) return 2;
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO));
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(load_game(p) && restart(p));
    rend_on_ask(p, asked);
    for (uint32_t i = 0; i < MANY + 5; i++) for (uint32_t j = 0; j < WIDE; j++) fleet[i][j] = j ? i * 7919 + j : i + 1;
    // The adapter speaks while a recording plays. Its world stays as it was recorded, and nothing is asked.
    const uint32_t tide[] = { 30, 31 };
    assert(rend_fact(p, SHIPS, fleet[0], MANY + 5) && rend_fact(p, TIDE, tide, 1));
    while (p->source == RECORDING) assert(step(p) && !hears);
    size_t size = 0;
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &size);
    assert(data && size == bytes && !memcmp(data, file, bytes));

    // The first tick of play brings all of it, the next one nothing.
    assert(tick(p, 0) && !p->sent && world(p, COUNTS) == 9); // it still waits for a press, so nothing is compared
    assert(tick(p, STEERS) && p->sent && world(p, COUNTS) == MANY && world(p, COUNTS + SESSION_FACTS) == MANY + 5);
    assert(tick(p, 0) && !p->sent);
    assert(rend_fact(p, TIDE, tide, 1) && tick(p, 0) && !p->sent); // the same again

    // Three things in one tick, in order. The numbers go on.
    p->x = 2;
    assert(tick(p, STEERS | BURST) && hears == 3);
    assert(heard[0].latest && !heard[1].latest && heard[0].count == 3 && words[0][0] == 5 && words[0][1] == 2);
    assert(words[1][1] == 0 && words[2][1] == 1 && heard[1].number == heard[0].number + 1 && heard[2].number == heard[1].number + 1);
    assert(tick(p, 0) && !hears);
    const RendAsk old = heard[0];
    assert(rend_answer(p, old.run, old.number, 20, tide, 1) && p->count == 1 && p->pending[1] == 2 && p->pending[2] == old.number);

    // A game that throws its world away gets everything again. So does a new run, and an answer to the old one is dropped.
    assert(tick(p, ANEW) && world(p, COUNTS) == 0);
    assert(tick(p, 0) && p->sent && world(p, COUNTS) == MANY);
    // It throws its world away and then has to wait. What is missing still comes with the first tick after that.
    assert(tick(p, ANEW) && world(p, COUNTS) == 0);
    CALL(VM_REST, PART(p->output));
    p->out[FLAGS] = vm_view(p->game, p->output)[FLAGS];
    p->down[SDL_SCANCODE_SPACE] = true; // a new press that the world refuses to count as one: it was held before
    vm_view(p->game, p->output)[HELD] = p->out[HELD] = STEERS;
    for (int i = 0; i < 3; i++) assert(tick(p, 0) && !p->sent && world(p, COUNTS) == 0);
    p->down[SDL_SCANCODE_SPACE] = false;
    assert(tick(p, 0) && tick(p, STEERS) && p->sent && world(p, COUNTS) == MANY);
    assert(restart(p) && world(p, COUNTS) == 0);
    assert(!rend_answer(p, old.run, old.number, 20, tide, 1) && !p->count);
    assert(tick(p, STEERS) && world(p, COUNTS) == MANY && hears == 1 && heard[0].number == 1 && heard[0].run == old.run + 1);
    // One row changes, and the list turns around.
    fleet[77][5] = 1234567;
    assert(rend_fact(p, SHIPS, fleet[0], 100) && tick(p, 0) && p->sent < 30 && world(p, COUNTS) == 100);
    for (uint32_t i = 0; i < 50; i++) for (uint32_t j = 0; j < WIDE; j++) {
        uint32_t row = fleet[i][j];
        fleet[i][j] = fleet[99 - i][j];
        fleet[99 - i][j] = row;
    }
    assert(rend_fact(p, SHIPS, fleet[0], 100) && tick(p, 0) && p->sent == 2 + 3 + 50);
    data = tape_bytes(&p->capture, vm_view(p->game, p->run), &size);
    assert(data && fwrite(data, 1, size, stdout) == size);

    p->x = 7;
    assert(!tick(p, BURST) && strstr(p->error, "messages.requests") && !hears);
    p->error[0] = 0;
    assert(!rend_fact(p, 3, fleet[0], 1) && strstr(p->error, "messages.facts"));
    p->error[0] = 0;
    assert(!rend_fact(p, TIDE, tide, 2) && strstr(p->error, "one row"));
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
