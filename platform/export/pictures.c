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
#ifdef SESSION_RESIDENCY
    unsigned base;
    // The texture on screen: its base and whether all of it has arrived.
    // The display thread changes these under the queue lock.
    unsigned held;
    bool whole, keep, undo;
#endif
#ifdef SESSION_MIP_FIRST
    unsigned resume, width, height, mode;
#endif
} Place;

#ifdef SESSION_RESIDENCY
// A texture without a place, newest first. Taken ones already belong to a
// place again and stay in the list until the next plan has seen them.
typedef struct { uint32_t file; unsigned base, slot, taken; bool gone; } Spare;
#endif

typedef struct {
    unsigned place, ticket, level, width, height, y, rows;
    unsigned end, sent, offset, bytes, format;
#ifdef REND_BAKED
    bool baked;
#ifdef SESSION_MIP_FIRST
    bool early, reverse;
    unsigned resume, mode;
#ifdef SESSION_RESIDENCY
    unsigned base;
    bool keep;
#endif
#endif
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
#if defined(SESSION_FORECAST) || defined(SESSION_RESIDENCY)
    uint32_t guess, cached;
    unsigned length;
    uint8_t *warm;
#endif
#ifdef SESSION_RESIDENCY
    uint32_t plan[160];
    Spare spares[PARKED];
    unsigned spared;
    SDL_AtomicInt tidy; // The plan gave a texture up.
    Uint64 due;
    bool news;
    // Only the display thread touches previous. All grants and feedback
    // are protected by the queue lock. Never call the worker VM from GL.
    Uint64 previous;
    uint32_t grants[2];
    unsigned sent, busy, gap, kind;
    bool schedule_error;
    bool dirty;
#endif
    Decoder decoder;
};

#ifdef SESSION_RESIDENCY
static void feedback(Pictures *s) {
    if (!s->sent || s->schedule_error) return;
    uint32_t *grant = &s->grants[s->kind];
    *grant = upload_plan(&s->decoder, *grant, s->sent, s->busy, s->gap, s->kind);
    if (!(*grant & 31)) s->schedule_error = true;
    s->sent = 0;
}
#endif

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
    while (current(s, b) && full(s, b)) {
        SDL_WaitCondition(s->changed, s->lock);
#ifdef SESSION_RESIDENCY
        feedback(s);
#endif
    }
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
#ifdef SESSION_MIP_FIRST
        // Source-encoded refinements retain the preview until levels 0..2
        // are all complete. Never overwrite the visible mip in strips.
        if (b.early && b.end == 4) b.end = 3;
#endif
        b.pixels = SDL_malloc(b.bytes);
        if (!b.pixels) { push(s, b); return false; }
        SDL_memcpy(b.pixels, src + offset, b.bytes);
        if (!push(s, b)) return false;
        offset += b.bytes;
    }
    return true;
}

#ifdef SESSION_MIP_FIRST
enum { PREVIEW_LIMIT = 4 * (70000 + 8) + 24 };

static bool mip_header(const uint32_t *head) {
    return !SDL_memcmp(head, "RMP1", 4) && head[1] && head[2] && head[1] <= 4096 && head[2] <= 4096 &&
        !(head[1]%32 || head[2]%32) && (head[3] == 1 || head[3] == 3) && head[4] && head[4] <= PREVIEW_LIMIT-24;
}
#if defined(SESSION_FORECAST) || defined(SESSION_RESIDENCY)
#ifdef SESSION_FORECAST
static const uint32_t forecast[] = SESSION_FORECAST;
#endif
// Only the loader touches the cached bytes. A miss discards at most one
// compressed mip. Never allocate a speculative GL texture or post an event.
static void prefetch(Pictures *s, unsigned file, SDL_IOStream *in) {
    uint32_t head[6];
    if (!in || SDL_ReadIO(in, head, sizeof head) != sizeof head || !mip_header(head)) return;
    SDL_free(s->warm);
    s->cached = 0;
    s->length = 24 + head[4];
    s->warm = SDL_malloc(s->length);
    if (!s->warm) return;
    SDL_memcpy(s->warm, head, 24);
    if (SDL_ReadIO(in, s->warm + 24, head[4]) == head[4]) s->cached = file;
}
#endif
#endif

#ifdef REND_BAKED
static bool levels(Pictures *s, Strip b, SDL_IOStream *in, unsigned mode, int first, int last, int stepLevel) {
    if (SESSION_CHANNELS != 4 || !b.width || !b.height || b.width > 4096 || b.height > 4096 ||
        b.width % 32 || b.height % 32) return false;
    b.baked = s->format == mode;
    b.format = b.baked ? mode : 0;
    for (int level = first; ; level += stepLevel) {
        const unsigned w = b.width >> level, h = b.height >> level, step = (65536 / w) & ~3u;
        for (unsigned y = 0; y < h; y += step) {
            if (!room(s, &b)) return true;
            const unsigned rows = SDL_min(step, h-y);
            const unsigned n = read_record(in, input(&s->decoder), 70000);
            if (!n) return false;
            if (level == last && y+rows == h && (first != 2 || last == 0)) {
                Sint64 end = SDL_GetIOSize(in);
#ifdef SESSION_MIP_FIRST
                if (first == 3) end = b.resume;
#endif
                if (SDL_TellIO(in) != end) return false;
            }
            const uint8_t *data = unpack(&s->decoder, n, w, rows, !b.baked, mode+16);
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
        if (level == last) return true;
    }
}
#endif

static bool load(Pictures *s, Strip b, SDL_IOStream *in) {
    uint32_t header[6];
    if (!in) return false;
#ifdef SESSION_MIP_FIRST
    if (b.resume && SDL_SeekIO(in,b.resume,SDL_IO_SEEK_SET) != b.resume) return false;
#endif
    if (SDL_ReadIO(in, header, 16) != 16) return false;
#ifdef SESSION_MIP_FIRST
    if (!b.resume && !SDL_memcmp(header,"RMP1",4)) {
        if (SDL_ReadIO(in, header+4, 8) != 8 || !mip_header(header)) return false;
        b.resume = 24 + header[4];
        b.width = header[1];
        b.height = header[2];
        b.early = b.reverse = true;
        if (!levels(s,b,in,header[3],3,3,-1)) return false;
#ifdef SESSION_RESIDENCY
        if (b.base == 3) return true;
#endif
        SDL_LockMutex(s->lock);
        if (current(s,&b)) {
            Place *p = &s->slots[b.place];
            p->resume = b.resume;
            p->width = b.width;
            p->height = b.height;
            p->mode = header[3];
        }
        SDL_UnlockMutex(s->lock);
        return true;
    }
    if (b.resume && (header[1] != b.width || header[2] != b.height)) return false;
#endif
    if (SDL_memcmp(header, "RPI2", 4)) return false;
    b.width = header[1];
    b.height = header[2];
    unsigned codec = header[3];
#ifdef SESSION_MIP_FIRST
    if (b.resume) {
        b.early = true;
        if (codec == 32 + b.mode) {
            b.reverse = true;
            int last = 0;
#ifdef SESSION_RESIDENCY
            last = b.base;
#endif
            return levels(s,b,in,b.mode,2,last,-1);
        }
        if (codec != 4 && codec != 8) return false;
    }
#endif
#ifdef REND_BAKED
    if (codec == 17 || codec == 19) return levels(s,b,in,codec-16,0,3,1);
#endif
    if (!b.width || !b.height || b.width > 4096 || b.height > 4096 || b.width % 8 || b.height % 8 ||
        (SESSION_CHANNELS == 1 ? codec != 1 : (codec != 4 && codec != 8))) return false;
    if (!(b.width % 32 || b.height % 32)) b.format = s->format;
#ifdef SESSION_MIP_FIRST
    if (b.early && b.format != b.mode) b.format = 0;
#endif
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
#ifdef SESSION_RESIDENCY
        // Drop unused levels before the queue copy. A partial block can
        // produce no bytes yet, but the encoder must still retain its rows.
        if (b.early && (b.format || b.base)) {
            unsigned skip = 0;
            b.bytes = 0;
            b.level = b.base;
            b.end = 3;
            for (unsigned i = 0; i < 3; i++) {
                unsigned n = (b.width >> i) * (line(b.y+b.rows,i,b.format)-line(b.y,i,b.format)) * (b.format ? 1 : 4);
                if (i < b.base) skip += n;
                else b.bytes += n;
            }
            if (b.bytes > STRIP) return false;
            if (b.format) pixels = encode_detail(d,b.width,b.rows,b.y,b.format,b.base,b.bytes);
            else pixels += skip;
            if (!pixels) return false;
            if (b.bytes) {
                b.pixels = SDL_malloc(b.bytes);
                if (!b.pixels) return false;
                SDL_memcpy(b.pixels,pixels,b.bytes);
                if (!push(s,b)) return true;
            }
            b.y += b.rows;
            continue;
        }
#endif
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

#ifdef SESSION_RESIDENCY
void pictures_resize(Pictures *s, int w, int h, int pressure) {
    if (!s) return;
    SDL_LockMutex(s->lock);
    if (w > 0 && h > 0) s->plan[2] = (uint32_t)SDL_min((Uint64)w*h, 33554432);
    if (pressure >= 0) {
        s->news |= s->plan[3] != (uint32_t)pressure;
        s->plan[3] = pressure;
    }
    s->dirty = true;
    SDL_SignalCondition(s->changed);
    SDL_UnlockMutex(s->lock);
}

// Called under the queue lock between jobs. A new depth invalidates
// queued strips, but the last complete texture stays visible.
static bool replan(Pictures *s, unsigned *next) {
    static const uint32_t areas[] = SESSION_AREAS;
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        uint32_t file = s->slots[i].file;
        s->plan[8+4*i] = file;
        s->plan[9+4*i] = file <= SESSION_PICTURES ? areas[file] : 0;
    }
    s->plan[128] = (uint32_t)SDL_GetTicks();
    unsigned offered = 0;
    for (unsigned i = 0; i < s->spared; i++) {
        const Spare *spare = &s->spares[i];
        if (spare->gone) continue;
        uint32_t *entry = &s->plan[140+4*offered++];
        entry[0] = spare->file;
        entry[1] = areas[spare->file];
        entry[2] = spare->base;
    }
    s->plan[134] = offered;
    uint32_t guess;
    if (!choose(&s->decoder, s->plan, &guess)) return false;
    // Quiet calls have no news about demand and leave the prediction alone.
    if (s->news) s->guess = guess;
    s->news = false;
    s->plan[5] = 0;
    s->due = s->plan[129] ? SDL_GetTicks() + s->plan[129] : 0;
    offered = 0;
    unsigned left = 0;
    for (unsigned i = 0; i < s->spared; i++) {
        Spare spare = s->spares[i];
        if (!spare.gone) {
            uint32_t answer = s->plan[143+4*offered++];
            if (spare.taken) continue;
            spare.gone = answer != 1;
        }
        if (spare.gone) SDL_SetAtomicInt(&s->tidy, 1);
        s->spares[left++] = spare;
    }
    s->spared = left;
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        Place *slot = &s->slots[i];
        unsigned base = s->plan[10+4*i];
        if (!slot->file || base == slot->base) continue;
        if (base > slot->base) *next = i;
        slot->keep = (s->plan[136] >> i & 1) && slot->whole && slot->held >= slot->base;
        slot->base = base;
        slot->ticket++;
        slot->resume = 0;
        // The texture on screen may be the one the new plan wants.
        slot->requested = !(slot->whole && slot->held == base);
        slot->undo = !slot->requested;
        if (slot->undo) SDL_SetAtomicInt(&s->tidy, 1);
    }
    return true;
}
#endif

static int SDLCALL loader(void *context) {
    Pictures *s = context;
    bool started = decoder_open(&s->decoder);
    unsigned next = 0;
    SDL_LockMutex(s->lock);
#ifdef SESSION_RESIDENCY
    if (started) for (unsigned kind = 0; kind < 2; ++kind) {
        s->grants[kind] = upload_plan(&s->decoder, 0, 0, 0, 0, kind);
        if (!(s->grants[kind] & 31)) s->schedule_error = true;
    }
#endif
    while (!s->quit) {
#ifdef SESSION_RESIDENCY
        if (started) feedback(s);
        if (s->dirty || (s->due && SDL_GetTicks() >= s->due)) {
            s->due = 0;
            if (started && !replan(s, &next)) started = decoder_ready(&s->decoder) && replan(s, &next);
            s->dirty = false;
        }
#endif
        unsigned i = 0;
        while (i < SESSION_PLACES && !s->slots[next].requested) {
            next = (next + 1) % SESSION_PLACES;
            i++;
        }
        bool idle = i == SESSION_PLACES;
#ifdef SESSION_MIP_FIRST
        // All requested previews outrank every queued detail transfer.
        if (idle) for (i = 0; i < SESSION_PLACES; ++i) {
            if (s->slots[next].resume) { idle = false; break; }
            next = (next+1)%SESSION_PLACES;
        }
#endif
        Place *slot = &s->slots[next];
        Strip b = { .place = next, .ticket = slot->ticket };
        uint32_t file = slot->file;
#if defined(SESSION_FORECAST) || defined(SESSION_RESIDENCY)
        if (idle && s->guess && s->guess != s->cached) {
            file = s->guess;
            s->guess = 0;
        } else
#endif
        if (idle) {
#ifdef SESSION_RESIDENCY
            const Uint64 now = SDL_GetTicks();
            if (s->due) SDL_WaitConditionTimeout(s->changed, s->lock, s->due > now ? (Sint32)(s->due - now) : 1);
            else
#endif
            SDL_WaitCondition(s->changed, s->lock);
            continue;
        }
        if (!idle) {
            slot->requested = false;
#ifdef SESSION_MIP_FIRST
#ifdef SESSION_RESIDENCY
            b.base = slot->base;
            b.keep = slot->keep;
#endif
            b.resume = slot->resume;
            b.width = slot->width;
            b.height = slot->height;
            b.mode = slot->mode;
            slot->resume = 0;
#endif
            next = (next + 1) % SESSION_PLACES;
        }
        SDL_UnlockMutex(s->lock);
        char path[REND_PATH];
        SDL_IOStream *in;
#if defined(SESSION_FORECAST) || defined(SESSION_RESIDENCY)
        if (!idle && !b.resume && file == s->cached) {
            in = SDL_IOFromConstMem(s->warm,s->length);
        } else
#endif
        in = SDL_snprintf(path, sizeof path, "%sp%u.rpi", s->folder, file) < REND_PATH ?
            SDL_IOFromFile(path, "rb") : NULL;
#if defined(SESSION_FORECAST) || defined(SESSION_RESIDENCY)
        if (idle) prefetch(s,file,in);
        else
#endif
        {
            const bool loaded = started && load(s, b, in);
            // While `room` waits, it asks the decoder how much to send next.
            if (started) started = decoder_ready(&s->decoder);
            if (!loaded && room(s, &b)) push(s, b);
        }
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
#if defined(SESSION_FORECAST) || defined(SESSION_RESIDENCY)
    SDL_free(s->warm);
#endif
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
#ifdef SESSION_FORECAST
        s->guess = forecast[0];
#endif
#ifdef REND_BLOCKS
        s->format = quads_blocks();
#endif
#ifdef SESSION_RESIDENCY
        s->news = true;
        s->plan[0] = SESSION_PLACES;
        s->plan[1] = SESSION_RESIDENCY;
#ifdef REND_MOBILE
        s->plan[4] = s->format == 3;
#else
        s->plan[4] = s->format == 1;
#endif
#ifdef SESSION_FORECAST
        s->plan[5] = forecast[0];
#endif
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

#ifdef SESSION_RESIDENCY
// The display thread frees what the plan gave up. Call it with the lock.
static void tidy(Pictures *s, unsigned room) {
    SDL_SetAtomicInt(&s->tidy, 0);
    unsigned left = 0;
    for (unsigned i = 0; i < s->spared; i++) {
        const Spare spare = s->spares[i];
        if (!spare.taken && (spare.gone || left >= room)) quads_discard(s->renderer, spare.slot);
        else if (left < room) s->spares[left++] = spare;
    }
    s->spared = left;
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        if (s->slots[i].undo) quads_undo(s->renderer, SESSION_FIRST + i);
        s->slots[i].undo = false;
    }
}

// Nothing that is complete is thrown away before the plan has seen it.
static void park(Pictures *s, unsigned place) {
    Place *slot = &s->slots[place];
    tidy(s, PARKED - 1);
    for (unsigned i = 0; i < s->spared; i++) if (s->spares[i].taken == place + 1) {
        SDL_memmove(&s->spares[i], &s->spares[i+1], (--s->spared - i) * sizeof *s->spares);
        break;
    }
    unsigned used = 0, free = 0;
    for (unsigned i = 0; i < s->spared; i++) if (!s->spares[i].taken) used |= 1u << s->spares[i].slot;
    while (used >> free & 1) free++;
    SDL_memmove(&s->spares[1], s->spares, s->spared++ * sizeof *s->spares);
    s->spares[0] = (Spare){ .file = slot->file, .base = slot->held, .slot = free };
    quads_park(s->renderer, SESSION_FIRST + place, free);
    slot->whole = false;
}

static void adopt(Pictures *s, unsigned place) {
    Place *slot = &s->slots[place];
    for (unsigned i = 0; i < s->spared; i++) {
        Spare *spare = &s->spares[i];
        if (spare->taken || spare->gone || spare->file != slot->file) continue;
        quads_unpark(s->renderer, SESSION_FIRST + place, spare->slot, spare->base);
        spare->taken = place + 1;
        slot->base = slot->held = spare->base;
        slot->whole = slot->ready = true;
        slot->requested = false;
        return;
    }
}
#endif

void pictures_follow(Pictures *s, const uint32_t *wanted) {
    bool locked = false;
#ifdef SESSION_RESIDENCY
    uint32_t changed = 0;
#endif
    for (unsigned i = 0; i < SESSION_PLACES; i++) {
        Place *slot = &s->slots[i];
        uint32_t file = wanted[i] & FILE_NUMBER;
        if (slot->file == file) continue;
        if (!locked) SDL_LockMutex(s->lock);
        locked = true;
#ifdef SESSION_RESIDENCY
        changed |= 1u << i;
        if (slot->file && slot->whole) park(s, i);
        else
#endif
        if (slot->file) quads_drop(s->renderer, SESSION_FIRST + i);
        slot->ticket++;
#ifdef SESSION_MIP_FIRST
        slot->resume = 0;
#ifdef SESSION_RESIDENCY
        slot->base = 0;
        slot->whole = slot->undo = slot->keep = false;
        s->dirty = s->news = true;
#ifdef SESSION_FORECAST
        if (file && file <= SESSION_PICTURES) s->plan[5] = forecast[file];
#endif
#elif defined(SESSION_FORECAST)
        if (file && file <= SESSION_PICTURES) {
            s->guess = forecast[file];
            for (unsigned j = 0; j < SESSION_PLACES; ++j)
                if ((wanted[j] & FILE_NUMBER) == s->guess) s->guess = 0;
        }
#endif
#endif
        slot->file = file;
        slot->requested = file != 0;
        slot->ready = false;
    }
    if (locked) {
#ifdef SESSION_RESIDENCY
        for (unsigned i = 0; i < SESSION_PLACES; i++) if (changed >> i & 1 && s->slots[i].file) adopt(s, i);
#endif
        SDL_SignalCondition(s->changed);
        SDL_UnlockMutex(s->lock);
    }
}

static bool transfer(Pictures *s, char *error, Uint64 until, unsigned *sent, unsigned *kind) {
    unsigned budget = STRIP;
#ifdef REND_BAKED
    bool first_band = true;
#endif
#ifdef SESSION_MIP_FIRST
    bool presented = false;
#endif
#ifndef SESSION_RESIDENCY
    (void)sent;
    (void)kind;
#endif
    for (;;) {
        SDL_LockMutex(s->lock);
        if (!s->used) { SDL_UnlockMutex(s->lock); break; }
        Strip *b = &s->queue[s->first];
        bool valid = current(s, b);
#ifdef SESSION_RESIDENCY
        if (s->schedule_error) {
            SDL_UnlockMutex(s->lock);
            SDL_snprintf(error, REND_ERROR, "Cannot schedule picture uploads");
            return false;
        }
        if (valid && first_band) {
            *kind = !!b->format;
            budget = (s->grants[*kind] & 31) * 65536;
        }
#endif
        SDL_UnlockMutex(s->lock);
#ifdef REND_BAKED
#ifdef SESSION_MIP_FIRST
        // Give a newly usable page a frame before spending time on detail.
        if (presented && b->early && b->level != 3) return true;
#endif
#ifdef SESSION_RESIDENCY
        if (valid && *kind != (unsigned)!!b->format) return true;
#else
        if (valid && b->format && first_band) budget = 4*STRIP;
        if (valid && !b->format && budget > STRIP) return true;
#endif
        if (valid) first_band = false;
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
#ifdef SESSION_RESIDENCY
            rows = SDL_min(rows, 65536 / pitch);
#else
            if (b->format) rows = SDL_min(rows, 65536 / pitch);
#endif
#endif
            if (b->format) rows &= ~3u;
            if (!rows) return true;
            bool last = b->level + 1 == SESSION_CHANNELS && rows == left && b->y + b->rows == b->height;
            bool visible = last;
            int lod = -1;
#ifdef SESSION_MIP_FIRST
            if (b->early) {
                const bool complete = rows == left && b->y + b->rows == b->height;
                if (complete && b->reverse) lod = (int)b->level;
                if (complete && !b->reverse && b->level == 2) lod = 0;
#ifdef SESSION_RESIDENCY
                if (b->level == 3 && !y) {
                    const Place *p = &s->slots[b->place];
                    unsigned until = b->keep && p->whole ? SDL_max(p->held, b->base) : 3;
                    quads_rebase(s->renderer, SESSION_FIRST + b->place, b->base, until);
                }
                if (lod == 0) lod = (int)b->base;
#endif
                last = lod == 3;
                presented |= last;
                visible = last || s->slots[b->place].ready;
            }
#endif
            if (!quads_strip(s->renderer, SESSION_FIRST + b->place, SESSION_CHANNELS, b->width, b->height,
                             b->format, b->level, y, rows, b->pixels + b->offset, visible, lod, error)) return false;
            if (last) s->slots[b->place].ready = true;
#ifdef SESSION_RESIDENCY
            if (b->early ? lod >= 0 && !quads_replacing(s->renderer, SESSION_FIRST + b->place) : last) {
                Place *p = &s->slots[b->place];
                SDL_LockMutex(s->lock);
                p->held = b->base;
                p->whole = !b->early || lod == (int)b->base;
                SDL_UnlockMutex(s->lock);
            }
#endif
            b->offset += rows * pitch;
            budget -= rows * pitch;
#ifdef SESSION_RESIDENCY
            *sent += rows * pitch;
#endif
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

bool pictures_upload(Pictures *s, char *error) {
#ifdef SESSION_RESIDENCY
    if (SDL_GetAtomicInt(&s->tidy)) {
        SDL_LockMutex(s->lock);
        tidy(s, PARKED);
        SDL_UnlockMutex(s->lock);
    }
#endif
    if (!SDL_GetAtomicInt(&s->queued)) {
#ifdef SESSION_RESIDENCY
        s->previous = 0;
#endif
        return true;
    }
    unsigned sent = 0, kind = 0;
    Uint64 start = SDL_GetTicksNS();
    if (!transfer(s, error, start + 1500000, &sent, &kind)) return false;
#ifdef SESSION_RESIDENCY
    if (sent) {
        Uint64 busy = (SDL_GetTicksNS() - start) / 1000;
        Uint64 gap = s->previous ? (start - s->previous) / 1000 : 0;
        s->previous = start;
        SDL_LockMutex(s->lock);
        // Coalesce while the producer is decoding. A slow frame wins.
        if (!s->sent || busy >= s->busy) {
            s->sent = sent;
            s->busy = (unsigned)SDL_min(busy, 1000000);
            s->gap = (unsigned)SDL_min(gap, 1000000);
            s->kind = kind;
        }
        SDL_SignalCondition(s->changed);
        SDL_UnlockMutex(s->lock);
    }
#endif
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
