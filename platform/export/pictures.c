#include "pictures.h"
#include "cartridge.h"

enum { STRIP = 256 * 1024, PACKED = 280000, RING = 2 };
#define FILE_NUMBER 0x3fffffffu
#define PENDING 0x80000000u

typedef struct {
    uint32_t file, ticket;
    bool requested, ready;
} Place;

typedef struct {
    unsigned place, ticket, level, width, height, y, rows;
    bool last;
    SDL_Surface *surface;
} Strip;

struct Pictures {
    char folder[REND_PATH];
    Quads *renderer;
    SDL_Thread *worker;
    SDL_Mutex *lock;
    SDL_Condition *changed;
    bool quit;
    Place slots[SESSION_PLACES];
    Strip queue[RING];
    unsigned first, used;
    SDL_AtomicInt queued; // Idle frames skip both the clock and the lock.
    uint8_t packed[PACKED];
};

// The producer checks the ticket before each read and before publication.
// A cancelled read, even one which failed, cannot affect a newer request.
static bool current(Pictures *s, const Strip *b) {
    return !s->quit && s->slots[b->place].ticket == b->ticket;
}

static bool room(Pictures *s, const Strip *b) {
    SDL_LockMutex(s->lock);
    while (current(s, b) && s->used == RING) SDL_WaitCondition(s->changed, s->lock);
    bool ok = current(s, b);
    SDL_UnlockMutex(s->lock);
    return ok;
}

static bool push(Pictures *s, Strip b) {
    SDL_LockMutex(s->lock);
    bool ok = current(s, &b);
    if (ok) {
        s->queue[(s->first + s->used) % RING] = b;
        s->used++;
        SDL_SetAtomicInt(&s->queued, 1);
    }
    SDL_UnlockMutex(s->lock);
    if (!ok && b.surface) SDL_DestroySurface(b.surface);
    return ok;
}

static SDL_Surface *decode(Pictures *s, SDL_IOStream *in, unsigned pitch, unsigned rows) {
    uint32_t size, crc;
    if (!SDL_ReadU32LE(in, &size) || !SDL_ReadU32LE(in, &crc) || size < 57 || size > PACKED) return NULL;
    const uint8_t *bytes = s->packed;
    if (SDL_ReadIO(in, s->packed, size) != size || SDL_crc32(0, bytes, size) != crc ||
        SDL_memcmp(bytes, "\211PNG\r\n\032\n\0\0\0\rIHDR", 16) ||
        SDL_memcmp(bytes + 24, "\10\6\0\0\0", 5)) return NULL;
    uint32_t w, h;
    SDL_memcpy(&w, bytes + 16, 4);
    SDL_memcpy(&h, bytes + 20, 4);
    if (SDL_Swap32BE(w) != pitch / 4 || SDL_Swap32BE(h) != rows) return NULL;
    SDL_IOStream *part = SDL_IOFromConstMem(bytes, size);
    SDL_Surface *image = part ? SDL_LoadPNG_IO(part, true) : NULL;
    if (image && image->format != SDL_PIXELFORMAT_RGBA32) {
        SDL_Surface *rgba = SDL_ConvertSurface(image, SDL_PIXELFORMAT_RGBA32);
        SDL_DestroySurface(image);
        image = rgba;
    }
    if (image && (image->pitch != (int)pitch || image->w != (int)pitch / 4 || image->h != (int)rows)) {
        SDL_DestroySurface(image);
        image = NULL;
    }
    return image;
}

static void load(Pictures *s, Strip b, SDL_IOStream *in) {
    uint32_t head[4];
    if (in && SDL_ReadIO(in, head, sizeof head) == sizeof head && !SDL_memcmp(head, "RPI1", 4) &&
        head[3] == SESSION_CHANNELS && head[1] && head[2] && head[1] <= 4096 && head[2] <= 4096 &&
        !(head[1] % 8 || head[2] % 8)) {
        b.width = head[1];
        b.height = head[2];
        for (b.level = 0; b.level < SESSION_CHANNELS; b.level++) {
            const unsigned pitch = (b.width >> b.level) * SESSION_CHANNELS, h = b.height >> b.level;
            for (b.y = 0; b.y < h; b.y += b.rows) {
                if (!room(s, &b)) return;
                b.rows = SDL_min(h - b.y, SDL_min(4096u, STRIP / pitch));
                b.last = b.level + 1 == SESSION_CHANNELS && b.y + b.rows == h;
                b.surface = decode(s, in, pitch, b.rows);
                if (b.surface && b.last && SDL_TellIO(in) != SDL_GetIOSize(in)) {
                    SDL_DestroySurface(b.surface);
                    b.surface = NULL;
                }
                bool ok = b.surface != NULL;
                if (!push(s, b) || !ok) return;
            }
        }
    } else if (room(s, &b)) push(s, b); // A missing surface reports a failed file.
}

static int SDLCALL loader(void *context) {
    Pictures *s = context;
    unsigned next = 0;
    SDL_LockMutex(s->lock);
    while (!s->quit) {
        unsigned i = 0;
        while (i < SESSION_PLACES && !s->slots[next].requested) {
            next = (next + 1) % SESSION_PLACES;
            i++;
        }
        if (i == SESSION_PLACES) {
            SDL_WaitCondition(s->changed, s->lock);
            continue;
        }
        Strip b = { .place = next, .ticket = s->slots[next].ticket };
        uint32_t file = s->slots[next].file;
        s->slots[next].requested = false;
        next = (next + 1) % SESSION_PLACES;
        SDL_UnlockMutex(s->lock);
        char path[REND_PATH];
        SDL_IOStream *in = SDL_snprintf(path, sizeof path, "%sp%u.rpi", s->folder, file) < REND_PATH ?
            SDL_IOFromFile(path, "rb") : NULL;
        load(s, b, in);
        if (in) SDL_CloseIO(in);
        SDL_LockMutex(s->lock);
    }
    SDL_UnlockMutex(s->lock);
    return 0;
}

void pictures_close(Pictures *s) {
    if (!s) return;
    if (s->worker) {
        SDL_LockMutex(s->lock);
        s->quit = true;
        SDL_SignalCondition(s->changed);
        SDL_UnlockMutex(s->lock);
        SDL_WaitThread(s->worker, NULL);
    }
    for (unsigned i = 0; i < s->used; i++) {
        SDL_Surface *image = s->queue[(s->first + i) % RING].surface;
        if (image) SDL_DestroySurface(image);
    }
    if (s->changed) SDL_DestroyCondition(s->changed);
    if (s->lock) SDL_DestroyMutex(s->lock);
    SDL_free(s);
}

Pictures *pictures_open(const char *folder, Quads *renderer, char *error) {
    if (!quads_places(renderer, SESSION_FIRST, SESSION_PLACES, error)) return NULL;
    Pictures *s = SDL_calloc(1, sizeof *s);
    if (s) {
        SDL_strlcpy(s->folder, folder, sizeof s->folder);
        s->renderer = renderer;
        s->lock = SDL_CreateMutex();
        s->changed = SDL_CreateCondition();
        if (s->lock && s->changed) s->worker = SDL_CreateThread(loader, "Rend pictures", s);
        if (s->worker) return s;
        pictures_close(s);
    }
    SDL_snprintf(error, REND_ERROR, "Cannot start the picture loader: %s", SDL_GetError());
    return NULL;
}

void pictures_follow(Pictures *s, const uint32_t *wanted) {
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        Place *slot = &s->slots[i];
        uint32_t file = wanted[i] & FILE_NUMBER;
        if (slot->file == file) continue;
        if (slot->file) quads_drop(s->renderer, SESSION_FIRST + i);
        SDL_LockMutex(s->lock);
        slot->ticket++;
        slot->file = file;
        slot->requested = file != 0;
        slot->ready = false;
        SDL_SignalCondition(s->changed);
        SDL_UnlockMutex(s->lock);
    }
}

bool pictures_upload(Pictures *s, char *error) {
    if (!SDL_GetAtomicInt(&s->queued)) return true;
    unsigned budget = STRIP;
    const Uint64 until = SDL_GetTicksNS() + 1500000;
    for (;;) {
        SDL_LockMutex(s->lock);
        if (!s->used) { SDL_UnlockMutex(s->lock); break; }
        Strip b = s->queue[s->first];
        bool valid = current(s, &b);
        unsigned size = b.rows * (b.width >> b.level) * SESSION_CHANNELS;
        if (valid && size > budget) { SDL_UnlockMutex(s->lock); break; }
        if (!--s->used) SDL_SetAtomicInt(&s->queued, 0);
        s->first = (s->first + 1) % RING;
        SDL_SignalCondition(s->changed);
        SDL_UnlockMutex(s->lock);
        if (valid) {
            if (!b.surface) {
                SDL_snprintf(error, REND_ERROR, "Missing or damaged picture %u", s->slots[b.place].file);
                return false;
            }
            bool ok = quads_strip(s->renderer, SESSION_FIRST + b.place, SESSION_CHANNELS, b.width, b.height,
                                  b.level, b.y, b.rows, b.surface->pixels, b.last, error);
            SDL_DestroySurface(b.surface);
            if (!ok) return false;
            if (b.last) s->slots[b.place].ready = true;
            budget -= size;
        } else if (b.surface) SDL_DestroySurface(b.surface);
        if (!budget || SDL_GetTicksNS() >= until) break;
    }
    return true;
}

uint32_t pictures_arrivals(Pictures *s, const uint32_t *wanted, uint32_t *inbox) {
    uint32_t n = 0;
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        if ((wanted[i] & PENDING) && s->slots[i].ready && (wanted[i] & FILE_NUMBER) == s->slots[i].file) {
            inbox[2 + n++] = i;
            inbox[2 + n++] = s->slots[i].file;
        }
    }
    if (!n) return 0;
    inbox[0] = SESSION_ARRIVAL;
    inbox[1] = n;
    return n + 2;
}

int pictures_ready(Pictures *s, const uint32_t *wanted, const uint32_t *batch, uint32_t n) {
    // A context reset can strand a page the simulation has already seen.
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        if (wanted[i] && !(wanted[i] & PENDING) && !s->slots[i].ready) return 0;
    }
    for (uint32_t at = 0; at < n; at += 2 + batch[at + 1]) {
        if (n - at < 2 || batch[at + 1] > n - at - 2) return -1;
        if (batch[at] != SESSION_ARRIVAL) continue;
        uint32_t size = batch[at + 1], seen = 0;
        if (!size || size % 2) return -1;
        int ready = 1;
        for (uint32_t i = at + 2; i < at + 2 + size; i += 2) {
            unsigned place = batch[i], file = batch[i + 1];
            if (place >= SESSION_PLACES || (seen & (1u << place)) || !file || file > SESSION_PICTURES ||
                !(wanted[place] & PENDING) || (wanted[place] & FILE_NUMBER) != file || s->slots[place].file != file) return -1;
            seen |= 1u << place;
            if (!s->slots[place].ready) ready = 0;
        }
        return ready;
    }
    return 1;
}
