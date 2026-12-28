#include "pictures.h"
#include "cartridge.h"
#include "stream.h"

#if defined(REND_BAKED)
enum { RING = 16 };
#elif defined(REND_BLOCKS)
enum { RING = 8 };
#else
enum { RING = 2 };
#endif
enum { STRIP = 256 * 1024 };
#define FILE_NUMBER 0x3fffffffu
#define PENDING 0x80000000u

typedef struct {
    uint32_t file, ticket;
    bool requested, ready;
} Place;

typedef struct {
    unsigned place, ticket, level, width, height, y, rows;
    unsigned end, sent, offset, bytes, format;
#ifdef REND_BAKED
    bool baked;
#endif
    uint8_t *pixels;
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
    unsigned first, used, format;
#ifdef REND_BLOCKS
    unsigned bytes;
#endif
    SDL_AtomicInt queued; // Idle frames skip both the clock and the lock.
    Decoder decoder;
};

// The producer checks the ticket before each read and before publication.
// A cancelled read, even one which failed, cannot affect a newer request.
static bool current(Pictures *s, const Strip *b) {
    return !s->quit && s->slots[b->place].ticket == b->ticket;
}

// A pair of compressed strips can be much smaller than one frame's
// allowance. Stop as soon as a full frame is queued. One last strip
// can take it to at most two frames, including a partially sent front.
static bool full(const Pictures *s, const Strip *b) {
#ifdef REND_BLOCKS
#ifdef REND_BAKED
    // The size-aware exporter mixes baked and runtime-compressed pages.
    // Both share the same one MiB prefetch budget. Reserve a full record
    // before reading it or the exact packed strip before allocating it.
    if (b->format) return s->used == RING || s->bytes > 4*STRIP-(b->baked ? 65536 : b->bytes);
#endif
    if (s->used >= 2 && (!b->format || s->bytes >= STRIP)) return true;
#else
    (void)b;
#endif
    return s->used == RING;
}

static bool room(Pictures *s, const Strip *b) {
    SDL_LockMutex(s->lock);
    while (current(s, b) && full(s, b)) SDL_WaitCondition(s->changed, s->lock);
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
#ifdef REND_BLOCKS
        s->bytes += b.bytes;
#endif
        SDL_SetAtomicInt(&s->queued, 1);
    }
    SDL_UnlockMutex(s->lock);
    if (!ok) SDL_free(b.pixels);
    return ok;
}

static uint32_t read_record(SDL_IOStream *in, uint8_t *dst, unsigned limit) {
    uint32_t n, crc;
    if (!SDL_ReadU32LE(in, &n) || !n || n > limit || !SDL_ReadU32LE(in, &crc) ||
        SDL_ReadIO(in, dst, n) != n || SDL_crc32(0, dst, n) != crc) return 0;
    return n;
}

// Only complete 4-row blocks leave the encoder. Delayed rows join
// the following strip, even when an upload spans several frames.
static unsigned line(unsigned y, unsigned level, unsigned format) {
    return format ? (y >> level) & ~3u : y >> level;
}

// Keep all levels of a band together. A very wide VP8 macroblock row
// can fill a slot on its own, in which case the mips take the next slot.
static bool publish(Pictures *s, Strip b, const uint8_t *src, unsigned total) {
    unsigned base = b.width * b.rows * SESSION_CHANNELS;
    for (unsigned offset = 0; offset < total;) {
        b.bytes = offset ? total - base : total > STRIP ? base : total;
        if (!room(s, &b)) return false;
        b.level = offset ? 1 : 0;
        b.end = b.bytes == base ? 1 : SESSION_CHANNELS;
        b.pixels = SDL_malloc(b.bytes);
        if (!b.pixels) { push(s, b); return false; }
        SDL_memcpy(b.pixels, src + offset, b.bytes);
        if (!push(s, b)) return false;
        offset += b.bytes;
    }
    return true;
}

static bool load(Pictures *s, Strip b, SDL_IOStream *in) {
    uint32_t header[4];
    if (!in || SDL_ReadIO(in, header, sizeof header) != sizeof header || SDL_memcmp(header, "RPI2", 4)) return false;
    b.width = header[1];
    b.height = header[2];
    unsigned codec = header[3];
#ifdef REND_BAKED
    if (codec == 17 || codec == 19) {
        if (SESSION_CHANNELS != 4 || !b.width || !b.height || b.width > 4096 || b.height > 4096 ||
            b.width % 32 || b.height % 32) return false;
        b.baked = s->format == codec-16;
        b.format = b.baked ? s->format : 0;
        for (unsigned level = 0; level < 4; level++) {
            const unsigned w = b.width >> level, h = b.height >> level;
            const unsigned step = (65536 / w) & ~3u;
            for (unsigned y = 0; y < h; y += step) {
                if (!room(s, &b)) return true;
                const unsigned rows = SDL_min(step, h-y);
                const unsigned n = read_record(in, input(&s->decoder), 70000);
                if (!n || (level == 3 && y+rows == h && SDL_TellIO(in) != SDL_GetIOSize(in))) return false;
                const uint8_t *data = unpack(&s->decoder, n, w, rows, !b.baked, codec);
                if (!data) return false;
                b.level = level;
                b.end = level+1;
                b.y = y << level;
                b.rows = rows << level;
                b.bytes = w*rows*(b.baked ? 1 : 4);
                b.pixels = SDL_malloc(b.bytes);
                if (!b.pixels) return false;
                SDL_memcpy(b.pixels, data, b.bytes);
                if (!push(s, b)) return true;
            }
        }
        return true;
    }
#endif
    if (!b.width || !b.height || b.width > 4096 || b.height > 4096 || b.width % 8 || b.height % 8 ||
        (SESSION_CHANNELS == 1 ? codec != 1 : (codec != 4 && codec != 8))) return false;
    if (!(b.width % 32 || b.height % 32)) b.format = s->format;
    Decoder *d = &s->decoder;
    if (codec == 8) {
        uint8_t *state = history(d);
        unsigned n = read_record(in, state + 4, 4096);
        if (!n) return false;
        SDL_memcpy(state, &n, 4);
    }
    const unsigned step = codec == 8 ? 16 : codec == 1 ? STRIP / b.width : 49152 / b.width / 8 * 8;
    for (unsigned row = 0; b.y < b.height; row++) {
        if (!room(s, &b)) return true;
        bool flush = codec == 8 && row * 16 >= b.height;
        unsigned n = flush ? 0 : read_record(in, input(d), PACKED);
        if (!n && !flush) return false;
        b.rows = SDL_min(step, b.height - b.y);
        const uint8_t *pixels = unpack(d, n, b.width, codec == 8 ? b.height : b.rows, row, codec);
        if (!pixels) return false;
        if (codec == 8 && !row) continue; // The first row still needs its lower neighbour.
        if (b.y + b.rows == b.height && SDL_TellIO(in) != SDL_GetIOSize(in)) return false;
        unsigned bytes = b.width * b.rows * SESSION_CHANNELS;
        if (SESSION_CHANNELS == 4) bytes = bytes / 64 * 85;
#ifdef REND_BLOCKS
        if (b.format) {
            bytes = 0;
            for (unsigned i = 0; i < 4; i++)
                bytes += (b.width >> i) * (line(b.y + b.rows, i, b.format) - line(b.y, i, b.format));
            pixels = encode(d, b.width, b.rows, b.y, b.format, bytes);
            if (!pixels || bytes > STRIP) return false;
        }
#endif
        if (!publish(s, b, pixels, bytes)) return true;
        b.y += b.rows;
    }
    return true;
}

static int SDLCALL loader(void *context) {
    Pictures *s = context;
    bool started = decoder_open(&s->decoder);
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
        if ((!started || !load(s, b, in)) && room(s, &b)) push(s, b);
        if (in) SDL_CloseIO(in);
        SDL_LockMutex(s->lock);
    }
    SDL_UnlockMutex(s->lock);
    decoder_close(&s->decoder);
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
        SDL_free(s->queue[(s->first + i) % RING].pixels);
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
#ifdef REND_BLOCKS
        s->format = quads_blocks();
#endif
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
#ifdef REND_BAKED
    bool first_band = true;
#endif
    const Uint64 until = SDL_GetTicksNS() + 1500000;
    for (;;) {
        SDL_LockMutex(s->lock);
        if (!s->used) { SDL_UnlockMutex(s->lock); break; }
        Strip *b = &s->queue[s->first];
        bool valid = current(s, b);
        SDL_UnlockMutex(s->lock);
#ifdef REND_BAKED
        if (valid && b->format && first_band) budget = 4*STRIP;
        if (valid && !b->format && budget > STRIP) return true;
        first_band = false;
#endif
        // The producer cannot reuse this slot until we retire it. Leave
        // partially uploaded bands at the front across frame boundaries.
        while (valid && b->level < b->end && b->pixels) {
            unsigned pitch = (b->width >> b->level) * (b->format ? 1 : SESSION_CHANNELS);
            unsigned y = line(b->y, b->level, b->format) + b->sent;
            unsigned left = line(b->y + b->rows, b->level, b->format) - y;
            if (!left) { b->level++; continue; }
            unsigned rows = SDL_min(left, budget / pitch);
#ifdef REND_BAKED
            if (b->format) rows = SDL_min(rows, 65536 / pitch);
#endif
            if (b->format) rows &= ~3u;
            if (!rows) return true;
            bool last = b->level + 1 == SESSION_CHANNELS && rows == left && b->y + b->rows == b->height;
            if (!quads_strip(s->renderer, SESSION_FIRST + b->place, SESSION_CHANNELS, b->width, b->height,
                             b->format, b->level, y, rows, b->pixels + b->offset, last, error)) return false;
            if (last) s->slots[b->place].ready = true;
            b->offset += rows * pitch;
            budget -= rows * pitch;
            b->sent += rows;
            if (rows == left) { b->sent = 0; b->level++; }
            if (!budget || SDL_GetTicksNS() >= until) break;
        }
        if (valid && !b->pixels) {
            SDL_snprintf(error, REND_ERROR, "Missing or damaged picture %u", s->slots[b->place].file);
            return false;
        }
        if (valid && b->level < b->end) return true;
        SDL_free(b->pixels);
        SDL_LockMutex(s->lock);
#ifdef REND_BLOCKS
        s->bytes -= b->bytes;
#endif
        if (!--s->used) SDL_SetAtomicInt(&s->queued, 0);
        s->first = (s->first + 1) % RING;
        SDL_SignalCondition(s->changed);
        SDL_UnlockMutex(s->lock);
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
