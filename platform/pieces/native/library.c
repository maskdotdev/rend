#include "library.h"
#include "opener.h" // Generated from the opener's Blood exports.
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#ifdef __linux__
#include <sys/resource.h>
#elif defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

enum {
    DROP = 1, UPLOAD, LOAD, COMING = 8, STRIPS = 16, STRIP = 262144, // As library.blood says. No picture has more strips.
    WAITING = 2 * STRIP / 64 * 85 * 4, // Bytes that wait for the card. The thread rests while there are more.
    LOST = 4 << 20, // Bytes that calls which stopped may keep, before nothing is opened any more.
    STACK = 8 << 20, ROUND = 3000000, STILL = 20000000, REST = 250000000, // Nanoseconds.
};

typedef struct { LibraryRoom room; uint32_t rows; } Strip;

// Why a picture does not come. Only DAMAGED is the fault of the picture or of what opens it.
typedef enum { FINE, REFUSED, DAMAGED, SPENT } Trouble;

// A picture on its way. `turn` is its place in the queue of the thread or 0. `got` are the rows that it opened, `told` those that the policy knows.
typedef struct {
    uint32_t ticket, picture, base, turn, wide, high, got, told;
    Trouble failed;
    Strip strips[STRIPS];
} Job;

static Job jobs[COMING];
static uint32_t *words; // The table, and behind it `places`.
static uint32_t *places; // The thread alone uses them once it runs.
static size_t count, head, waiting; // `head` are the bytes in front of the pictures and `waiting` those of strips.
static uint32_t format, turns, spent; // Microseconds.
static uint64_t last, start; // of the uploads for one picture on the screen.
static uint64_t rested; // When the policy wanted nothing and nothing was on its way, or 0 since then.
static bool started, closing, steady, spoke[SPENT + 1];
static uint64_t lost; // Only for the thread. The program never gets it back, so it counts on when the library is opened again.
static pthread_t thread;
static pthread_mutex_t door = PTHREAD_MUTEX_INITIALIZER; // For the jobs and `waiting`.
static pthread_cond_t moved = PTHREAD_COND_INITIALIZER;

static uint32_t more(void) { return format ? 31 : 7; }
static uint32_t strip_rows(uint32_t wide) { return STRIP / wide & ~more(); }

// The bytes of a strip with the copies from `base` on, and where each begins.
static size_t strip_size(uint32_t wide, uint32_t rows, uint32_t base, size_t at[4]) {
    size_t sum = 0;
    for (uint32_t k = base; k < 4; k++) {
        if (at) at[k] = sum;
        sum += ((size_t)wide * rows >> 2 * k) * (format ? 1 : 4);
    }
    return sum;
}

static void give_back(Job *job, unsigned i) {
    Strip *s = &job->strips[i];
    if (!s->rows) return;
    waiting -= strip_size(job->wide, s->rows, job->base, NULL);
    library_leave(s->room);
    *s = (Strip){0};
    pthread_cond_signal(&moved);
}

static Job *job_of(uint32_t ticket) {
    for (unsigned i = 0; i < COMING; i++) if (jobs[i].ticket == ticket) return &jobs[i];
    return NULL;
}

// The thread asks by the turn, because tickets begin anew with some cards.
static Job *job_at(uint32_t turn) {
    for (unsigned i = 0; i < COMING; i++) if (jobs[i].turn == turn) return &jobs[i];
    return NULL;
}

static void finish(uint32_t ticket) {
    Job *job = ticket ? job_of(ticket) : NULL;
    if (!job) return;
    for (unsigned i = 0; i < STRIPS; i++) give_back(job, i);
    *job = (Job){0};
    pthread_cond_signal(&moved);
}

// The caller frees `data`.
static Trouble file_of(uint32_t picture, uint8_t **data) {
    const size_t at = places[2 * picture], size = places[2 * picture + 1];
    const uint32_t *row = words + 3 * picture;
    uint32_t sides[2];
    if (size < 16) return DAMAGED;
    if (!(*data = malloc(size)) || !library_read(head + at, size, *data)) return REFUSED;
    memcpy(sides, *data + 4, sizeof sides);
    return sides[0] == (row[1] & 0xffff) && sides[1] == row[1] >> 16 ? FINE : DAMAGED;
}

// The opener gave no strip, because it takes the file for damaged or because it stopped. Then what it had asked for in this call is lost, but
// not `own`, in which the next picture begins anew. The same file would stop it again and is left alone until the library is opened anew.
static Trouble stopped(uint32_t picture, opener_Opener *own) {
    if (!opener_last_trap_code()) return DAMAGED;
    const char *why = opener_last_trap_msg();
    const bool full = why && strstr(why, "_memory"); // arena_out_of_memory or host_memory_limit
    lost += rend_opener_lost(own);
    if (!full) places[2 * picture + 1] = 0;
    return full ? REFUSED : DAMAGED;
}

// Opens the picture of `job` until its end, or until nobody wants it. The door is shut here except while a strip is being opened.
static Trouble open_rows(const Job job, const uint8_t *data, opener_Opener **own, uint32_t **scratch) {
    const uint32_t kind = format ? format | job.base << 4 : 0, most = strip_rows(job.wide);
    for (uint32_t y = 0; y < job.high;) {
        while (!closing && job_at(job.turn) && waiting >= WAITING) pthread_cond_wait(&moved, &door);
        if (closing || !job_at(job.turn)) return FINE;
        const uint32_t rows = job.high - y < most ? job.high - y : most;
        const size_t pixels = (size_t)job.wide * rows / 64 * 85, whole = strip_size(job.wide, rows, job.base, NULL);
        waiting += whole;
        pthread_mutex_unlock(&door); // From here on the card may be another, for which this job is not.
        // Blocks are made where the pixels are, which take four times as much.
        LibraryRoom room = {0};
        if (kind && !*scratch) *scratch = malloc(STRIP / 64 * 85 * 4);
        if (!*own) *own = calloc(1, sizeof **own);
        Trouble trouble = *own && (!kind || *scratch) && library_room(whole, &room) ? FINE : REFUSED;
        if (!trouble) {
            uint32_t *out = kind ? *scratch : (uint32_t *)(void *)room.bytes;
            if (rend_opener_strip(*own, data, places[2 * job.picture + 1], y == 0, kind, out, pixels) != rows) trouble = stopped(job.picture, *own);
            else if (kind) memcpy(room.bytes, out, whole);
        }
        pthread_mutex_lock(&door);
        Job *now = job_at(job.turn);
        if (trouble || !now) {
            waiting -= whole;
            if (room.bytes) library_leave(room);
            return trouble;
        }
        now->strips[y / most] = (Strip){room, rows};
        now->got = y += rows;
    }
    return FINE;
}

static void open_one(const Job job, opener_Opener **own, uint32_t **scratch) {
    pthread_mutex_unlock(&door);
    uint8_t *data = NULL;
    Trouble trouble = lost > LOST ? SPENT : file_of(job.picture, &data);
    pthread_mutex_lock(&door);
    if (!trouble) trouble = open_rows(job, data, own, scratch);
    free(data);
    if (lost > LOST && *own) {
        // No more jobs can use these buffers, even if the library stays open.
        free(*own);
        *own = NULL;
        free(*scratch);
        *scratch = NULL;
    }
    Job *now = job_at(job.turn);
    if (!now) return;
    now->failed = trouble;
    now->turn = 0;
}

static void *work(void *unused) {
    (void)unused;
#ifdef __APPLE__
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0); // Somebody waits for it, but the picture goes first.
#elif defined(__linux__)
    setpriority(PRIO_PROCESS, 0, 5); // Of this thread alone.
#elif defined(_WIN32)
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
#endif
    opener_thread_enter();
    opener_Opener *own = NULL;
    uint32_t *scratch = NULL;
    pthread_mutex_lock(&door);
    while (!closing) {
        const Job *next = NULL;
        for (unsigned i = 0; i < COMING; i++) if (jobs[i].turn && (!next || jobs[i].turn < next->turn)) next = &jobs[i];
        if (next) open_one(*next, &own, &scratch);
        else pthread_cond_wait(&moved, &door);
    }
    pthread_mutex_unlock(&door);
    free(own);
    free(scratch);
    opener_thread_leave();
    return NULL;
}

// Gives the thread enough to do until the next picture on the screen, but no more, because what is urgent may change.
static void feed(void) {
    for (;;) {
        size_t left = 0;
        bool ready = false;
        for (unsigned i = 0; i < COMING; i++) {
            if (jobs[i].turn) left += (size_t)jobs[i].wide * (jobs[i].high - jobs[i].got);
            else if (jobs[i].ticket && !jobs[i].got) ready = true;
        }
        if (!ready || left >= STRIP) return;
        const uint32_t ticket = library_ask(LIBRARY_DECODE, 0, 0, NULL);
        Job *job = ticket ? job_of(ticket) : NULL;
        if (!job) return;
        job->turn = ++turns;
        pthread_cond_signal(&moved);
        if (started) continue;
        pthread_attr_t how;
        pthread_attr_init(&how);
        pthread_attr_setstacksize(&how, STACK);
        started = !pthread_create(&thread, &how, work, NULL);
        pthread_attr_destroy(&how);
        if (!started) { job->turn = 0; job->failed = REFUSED; return; }
    }
}

// Tells the policy what the thread opened. True if there was anything.
static bool hear(uint32_t now) {
    bool heard = false;
    for (unsigned i = 0; i < COMING; i++) {
        Job *job = &jobs[i];
        if (!job->ticket) continue;
        const uint32_t ticket = job->ticket, rows = job->got - job->told;
        if (rows) {
            job->told += rows;
            heard = true;
            if (!library_ask(LIBRARY_ARRIVED, ticket, rows, NULL)) job->failed = DAMAGED;
        }
        if (!job->failed) continue;
        static const char *const why[] = {[REFUSED] = "A picture of the library found no memory or could not be read", [DAMAGED] = "A picture of the library is damaged",
                                          [SPENT] = "The opener of the library stopped too often and opens no more pictures until the game starts again"};
        if (!spoke[job->failed]) library_say(why[job->failed], job->failed == DAMAGED);
        spoke[job->failed] = heard = true;
        finish(ticket);
        library_ask(LIBRARY_FAILED, ticket, now, NULL);
    }
    return heard;
}

static void begin(const uint32_t *act) {
    Job *job = job_of(0);
    if (!job || act[1] >= count) return;
    const uint32_t sides = words[3 * act[1] + 1];
    // Blocks begin with the largest copy that may find a place. The encoder leaves out two at most.
    *job = (Job){
        .ticket = act[0], .picture = act[1], .base = !format ? 0 : act[2] < 2 ? act[2] : 2,
        .wide = ((sides & 0xffff) + more()) & ~more(), .high = ((sides >> 16) + more()) & ~more(),
    };
    library_ask(LIBRARY_ARRIVED, act[0], 0, NULL); // Its file is here already.
}

static void upload(const uint32_t *act) {
    Job *job = job_of(act[0]);
    const uint32_t first = act[1], rows = act[2], place = act[3], wide = act[4], halved = place >> 22 & 3;
    const unsigned i = first / act[6];
    if (!job || i >= STRIPS || !job->strips[i].rows) return;
    const uint32_t y = first % act[6];
    size_t at[4];
    strip_size(wide, job->strips[i].rows, job->base, at);
    const LibraryRoom room = job->strips[i].room; // Only this side gives it back, so the thread may go on meanwhile.
    pthread_mutex_unlock(&door);
    for (uint32_t k = halved; k < 4; k++) {
        const uint32_t level = k - halved, width = wide >> k;
        const size_t row = (size_t)width * 4; // Four rows of blocks have as many bytes as one of pixels.
        const size_t from = format ? (size_t)(y >> k) * width : (size_t)(y >> k) * row;
        const LibraryCopy copy = {
            .at = at[k] + from, .row = row, .size = format ? (size_t)(rows >> k) * width : (size_t)(rows >> k) * row, .level = level,
            .x = (place & 2047) * 8 >> level, .y = ((place >> 11 & 2047) * 8 >> level) + (first >> k), .width = width, .height = rows >> k,
        };
        library_copy(room, &copy);
    }
    pthread_mutex_lock(&door);
    if (y + rows == job->strips[i].rows) give_back(job, i);
}

static bool idle(void) {
    for (unsigned i = 0; i < COMING; i++) if (jobs[i].ticket) return false;
    return true;
}

// Without `began` nothing goes to the card.
static bool go(uint64_t began, uint32_t now) {
    bool shown = false;
    for (;;) {
        uint32_t act[8] = {0};
        const uint64_t at = library_clock();
        const uint32_t busy = !began ? UINT32_MAX : at > began ? (uint32_t)((at - began) / 1000) : 0; // `began` may be rounded up.
        const uint32_t what = library_ask(LIBRARY_NEXT, now, busy, act);
        if (what == DROP) finish(act[0]);
        else if (what == LOAD) begin(act);
        else if (what == UPLOAD) {
            upload(act);
            spent = (uint32_t)((library_clock() - start) / 1000);
            if (!act[5]) continue;
            finish(act[0]);
            shown = true;
        } else break;
    }
    feed();
    rested = idle() ? library_clock() : 0;
    return shown;
}

bool library_open(size_t size) {
    uint32_t n = 0;
    if (words || size < 4 || !library_read(0, 4, &n) || !n || n > 4096) return false;
    const size_t table = 20 * (size_t)n;
    head = (4 + table + 15) & ~(size_t)15;
    if (size < head || !(words = malloc(table))) return false;
    count = n;
    places = words + 3 * count;
    bool good = library_read(4, table, words);
    for (size_t i = 0; good && i < count; i++) {
        const uint32_t at = places[2 * i], wide = words[3 * i + 1] & 0xffff, high = words[3 * i + 1] >> 16;
        good = at <= size - head && places[2 * i + 1] <= size - head - at && wide && high && wide <= 2048 && high <= 2048;
    }
    closing = started = false;
    memset(spoke, 0, sizeof spoke);
    if (good) return true;
    library_close();
    return false;
}

const uint32_t *library_table(size_t *size) {
    *size = 3 * count;
    return words;
}

void library_card(uint32_t now) {
    pthread_mutex_lock(&door);
    for (unsigned i = 0; i < COMING; i++) finish(jobs[i].ticket);
    format = now;
    last = rested = 0;
    steady = false;
    pthread_mutex_unlock(&door);
}

void library_sent(void) { if (spent) spent = (uint32_t)((library_clock() - start) / 1000); }

bool library_fill(bool drawn, uint64_t began) {
    const uint64_t now = library_clock(), since = now - last;
    const uint32_t clock = (uint32_t)(now / 1000000);
    steady = steady && drawn;
    bool shown = false;
    pthread_mutex_lock(&door);
    const bool heard = hear(clock);
    // Only a new picture or time changes what the policy wants. Time brings back what failed or found no room.
    if (rested && now - rested < REST) steady = false;
    else if (since < (drawn ? ROUND : STILL)) { // A loop without a picture to draw comes by more often than a display.
        if (heard) go(0, clock);
    } else {
        library_ask(LIBRARY_BUDGET, spent, steady ? (uint32_t)(since / 1000 < UINT32_MAX ? since / 1000 : UINT32_MAX) : 0, NULL);
        last = now;
        spent = 0;
        steady = true;
        start = now;
        shown = go(began ? began : now, clock);
    }
    pthread_mutex_unlock(&door);
    return shown;
}

bool library_resting(void) { return rested != 0; }

void library_settled(void) {
    pthread_mutex_lock(&door);
    go(0, (uint32_t)(library_clock() / 1000000));
    pthread_mutex_unlock(&door);
}

void library_close(void) {
    if (!words) return;
    pthread_mutex_lock(&door);
    closing = true;
    pthread_cond_signal(&moved);
    pthread_mutex_unlock(&door);
    if (started) pthread_join(thread, NULL);
    for (unsigned i = 0; i < COMING; i++) finish(jobs[i].ticket);
    free(words);
    words = NULL;
    started = false;
}
