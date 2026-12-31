#include "named.h"
#include "cartridge.h"
#include "../pieces/native/library.h"
#include <stdlib.h>
#include <string.h>

static struct {
    Game *game;
    Quads *quads;
    Slice world, state, table;
    SDL_IOStream *file;
    uint32_t layers, pack;
    bool begun;
    char *error; // Of the call that is running.
} n;

#define STATE n.state.at, 1
#define ASK(method, ...) ask(method, (uint32_t[]){__VA_ARGS__}, sizeof((uint32_t[]){__VA_ARGS__}) / sizeof(uint32_t))

static uint32_t ask(Method method, uint32_t *cells, size_t count) {
    return !*n.error && vm_call(n.game, method, cells, count, n.error) ? cells[0] : 0;
}

static bool refuse(const char *why) {
    if (!*n.error) SDL_strlcpy(n.error, why, REND_ERROR);
    return false;
}

static uint32_t milliseconds(void) { return (uint32_t)SDL_GetTicks(); }

uint64_t library_clock(void) { return SDL_GetTicksNS(); }
void library_say(const char *what, bool damaged) { (void)damaged; SDL_Log("%s: %s", SESSION_NAME, what); }

bool library_read(size_t at, size_t size, void *to) {
    return SDL_SeekIO(n.file, (Sint64)at, SDL_IO_SEEK_SET) >= 0 && SDL_ReadIO(n.file, to, size) == size;
}

bool library_room(size_t size, LibraryRoom *room) { return (room->bytes = malloc(size)) != NULL; }
void library_leave(LibraryRoom room) { free(room.bytes); }

void library_copy(LibraryRoom room, const LibraryCopy *c) {
    quads_library_part(n.quads, c->level, c->x, c->y, c->width, c->height, room.bytes + c->at);
}

uint32_t library_ask(LibraryCall call, uint32_t a, uint32_t b, uint32_t act[8]) {
    switch (call) {
    case LIBRARY_BUDGET: return ASK(VM_LIBRARY_BUDGET, STATE, a, b, 16);
    case LIBRARY_NEXT: {
        const uint32_t what = ASK(VM_LIBRARY_NEXT, STATE, a, b);
        if (what) memcpy(act, vm_view(n.game, n.state), 32);
        return what;
    }
    case LIBRARY_DECODE: return ASK(VM_LIBRARY_DECODE, STATE);
    case LIBRARY_ARRIVED: return ASK(VM_LIBRARY_ARRIVED, STATE, a, b);
    case LIBRARY_FAILED: return ASK(VM_LIBRARY_FAILED, STATE, a, b);
    }
    return 0;
}

bool named_open(Game *game, Slice world, const char *folder, char *error) {
    n.game = game;
    n.world = world;
    n.error = error;
    char name[REND_PATH];
    if (SDL_snprintf(name, sizeof name, "%slibrary.bin", folder) >= REND_PATH) return refuse("Cannot locate library.bin");
    n.file = SDL_IOFromFile(name, "rb");
    const Sint64 bytes = n.file ? SDL_GetIOSize(n.file) : 0;
    if (bytes <= 0 || !library_open((size_t)bytes)) return refuse("library.bin is missing or damaged");
    uint32_t size[1] = {0};
    size_t words;
    const uint32_t *table = library_table(&words);
    if (!vm_call(game, VM_LIBRARY_SIZE, size, 0, error) || !vm_slice(game, "library", (size[0] + 3) / 4, &n.state, error) ||
        !vm_slice(game, "library table", (uint32_t)words, &n.table, error)) return false;
    memcpy(vm_view(game, n.table), table, 4 * words);
    return true;
}

// The policy begins with an empty card that has blocks or not. The answer is the most layers that the game and the card let it have.
static uint32_t begin(void) {
    memset(vm_view(n.game, n.state), 0, (size_t)n.state.words * 4);
    return ASK(VM_LIBRARY_OPEN, STATE, n.table.at, n.table.words, SESSION_LIBRARY_MEMORY * 1024, n.pack != 0, quads_side());
}

bool named_show(Quads *quads, char *error) {
    n.error = error;
    n.quads = quads;
#ifdef REND_LIBRARY_BLOCKS
    const uint32_t best = quads_library_pack();
#else
    const uint32_t best = 0;
#endif
    // A card of the same kind most likely has the same room, and what this one is asked for goes on where it was.
    const bool again = n.begun && best == n.pack;
    if (!again) {
        n.pack = best;
        n.layers = begin();
    }
    for (;;) {
        if (n.layers < 2) return refuse("Give library.memoryMiB room for at least two layers");
        bool made = false;
        while (n.layers > 1) {
            ASK(VM_LIBRARY_LOST, STATE, n.layers);
            const uint32_t wide = ASK(VM_LIBRARY_SIDE, STATE, 0), high = ASK(VM_LIBRARY_SIDE, STATE, 1);
            if (*error) return false;
            if ((made = quads_library(quads, wide, high, n.pack))) break;
            n.layers = n.layers == 3 ? 2 : n.layers / 2;
        }
        if (made) break;
        if (!n.pack) return refuse("The graphics card has no memory for the pictures of the library");
        n.pack = 0; // A driver may name blocks that it does not take.
        n.layers = begin();
    }
    library_card(n.pack);
    return n.begun = !*error;
}

bool named_settle(Slice list, uint32_t width, uint32_t height, char *error) {
    n.error = error;
    if (!ASK(VM_LIBRARY_SETTLE, n.world.at, n.world.words, STATE, list.at, list.words, width, height, milliseconds())) return refuse("The game drew no valid picture");
    library_settled();
    return !*error;
}

bool named_fill(bool drawn, uint64_t began, char *error) {
    n.error = error;
    return library_fill(drawn, began) && !*error;
}

void named_told(uint32_t counts[3], char *error) {
    n.error = error;
    counts[0] = ASK(VM_LIBRARY_MISSING, STATE);
    counts[1] = ASK(VM_LIBRARY_UNSHARP, STATE);
    counts[2] = ASK(VM_LIBRARY_USED, STATE);
}

void named_close(void) {
    library_close();
    if (n.file) SDL_CloseIO(n.file);
    memset(&n, 0, sizeof n);
}
