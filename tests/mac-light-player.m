// The light player's startup, frames and shutdown against recording stand-ins. No AppKit window.
#define main player_main
#include "../platform/native/macos/player.m"
#undef main

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "mac-light-player.m:%d: %s\n", __LINE__, #x); exit(1); } } while (0)

static char calls[64]; // One letter each.
static uint32_t presented;
static bool screen_fails, screen_busy;
static __weak NSObject *leftover;
static void called(char c) { calls[strlen(calls)] = c; }

int window_open(const char *title, char *err) { (void)err; CHECK(!strcmp(title, REND_TITLE)); called('w'); return 1; }
void window_close(void) { called('x'); }
int window_size(int *w, int *h) { (void)w, (void)h; CHECK(false); return 0; }
void window_title(const char *title) { CHECK(!strcmp(title, REND_TITLE " | Paused")); called('t'); }
int light_attach(NSView *view, char *err) { (void)view, (void)err; return 1; }
void light_resize(void) {}
void light_close(void) {}
int light_open(const char *path, char *err) {
    (void)err;
    CHECK(strlen(path) > 14 && !strcmp(path + strlen(path) - 14, "/game/atlas.r8"));
    called('a');
    return 1;
}
int light_present(const uint32_t *frame, char *err) {
    NSObject *__autoreleasing made = [NSObject new];
    leftover = made;
    if (screen_fails) { snprintf(err, REND_ERROR, "no frame"); return RP_NOT_SHOWN; }
    if (screen_busy) return RP_BUSY;
    presented = frame[1];
    called('p');
    return RP_SHOWN;
}
Game *game_load(const char *path, char *err) {
    (void)err;
    CHECK(!strcmp(path + strlen(path) - 15, "/game/game.wasm"));
    called('g');
    return (Game *)calls;
}
void game_destroy(Game *g) { CHECK(g == (Game *)calls); called('d'); }
bool game_frame(Game *g, const uint32_t *input, uint32_t *output, char *err) {
    (void)g, (void)err;
    memset(output, 0, 40 * sizeof *output);
    output[0] = 3;
    output[1] = input[1];
    return true;
}
int32_t blood_last_trap_code(void) { return 0; }
const char *blood_last_trap_msg(void) { return NULL; }

int32_t rp_run(void) {
    uint32_t request[REND_INPUT] = {2, 7}, header[40];
    CHECK(!rp_show()); // Nothing is published yet.
    CHECK(rp_evaluate(1, request, REND_INPUT, header, 40) && rp_show() == RP_SHOWN && presented == 7);
    CHECK(!leftover); // Each frame drains its own pool.
    request[1] = 9;
    CHECK(rp_evaluate(0, request, REND_INPUT, header, 40) && rp_show() && presented == 7); // Not published.
    screen_fails = true;
    CHECK(!rp_show() && !strcmp(error, "no frame"));
    screen_fails = false;
    request[PAUSED] = 1;
    // The title waits with the picture. A busy screen passes through as such, and the latest frame follows.
    screen_busy = true;
    CHECK(rp_evaluate(1, request, REND_INPUT, header, 40));
    for (int i = 0; i < 3; i++) CHECK(rp_show() == RP_BUSY && presented == 7 && !strchr(calls, 't') && !leftover);
    screen_busy = false;
    CHECK(rp_show() == RP_SHOWN && presented == 9);
    return 0;
}

int main(void) {
    CHECK(getenv("CFFIXED_USER_HOME")); // Startup makes the save folder. Never in the real home.
    CHECK(player_main() == 0);
    CHECK(!strcmp(calls, "wagppptdx"));
    puts("light player passed");
}
