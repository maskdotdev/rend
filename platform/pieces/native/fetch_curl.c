// libcurl brings the tiles on Linux. It is looked for when the game starts, because every desktop has it but not every one that
// builds the player. Without it no tile comes, and the pieces that need one stay empty.
#include "fetch.h"
#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>

// Of curl/curl.h and curl/multi.h, whose numbers never change.
typedef struct CURL CURL;
typedef struct CURLM CURLM;
typedef struct { int msg; CURL *easy; union { void *whatever; int result; } data; } CURLMsg;
enum { GLOBAL_ALL = 3, DONE = 1, OPT_WRITEDATA = 10001, OPT_URL = 10002, OPT_AGENT = 10018, OPT_ENCODING = 10102, OPT_PRIVATE = 10103, OPT_WRITEFUNCTION = 20011,
       OPT_FOLLOW = 52, OPT_MAXREDIRS = 68, OPT_NOSIGNAL = 99, OPT_TIMEOUT = 13, OPT_REDIR = 182, REDIR_HTTPS = 2, INFO_PRIVATE = 0x100015,
       INFO_STATUS = 0x200002,
       ROUND = 1000, REST = 3600000 }; // Milliseconds, also without anything to do.

static struct {
    int (*global_init)(long);
    CURL *(*easy_init)(void);
    int (*easy_setopt)(CURL *, int, ...);
    int (*easy_getinfo)(CURL *, int, ...);
    void (*easy_cleanup)(CURL *);
    CURLM *(*multi_init)(void);
    int (*multi_add)(CURLM *, CURL *);
    int (*multi_remove)(CURLM *, CURL *);
    int (*multi_perform)(CURLM *, int *);
    int (*multi_poll)(CURLM *, void *, unsigned, int, int *);
    int (*multi_wakeup)(CURLM *);
    CURLMsg *(*multi_read)(CURLM *, int *);
    int (*multi_cleanup)(CURLM *);
} curl;

typedef struct Fetch {
    struct Fetch *next;
    Tile *tile;
    CURL *easy;
    uint32_t ticket;
    size_t refusal; // Bytes of it.
    bool stopped;
    char address[];
} Fetch;

static pthread_t thread;
static pthread_mutex_t door = PTHREAD_MUTEX_INITIALIZER;
static Fetch *running; // all of them, the oldest first
static CURLM *all;
static bool closing;

static size_t body(char *bytes, size_t one, size_t size, void *of) {
    Fetch *fetch = of;
    long status = 0;
    curl.easy_getinfo(fetch->easy, INFO_STATUS, &status);
    size *= one;
    if (status == 200) return tile_add(fetch->tile, bytes, size) ? size : 0;
    return (fetch->refusal += size) <= FETCH_REFUSAL ? size : 0;
}

static void begin(Fetch *fetch) {
    CURL *easy = fetch->easy = curl.easy_init();
    if (!easy) return;
    curl.easy_setopt(easy, OPT_URL, fetch->address);
    curl.easy_setopt(easy, OPT_PRIVATE, fetch);
    curl.easy_setopt(easy, OPT_AGENT, "Rend"); // Some servers answer nobody without a name.
    curl.easy_setopt(easy, OPT_WRITEFUNCTION, body);
    curl.easy_setopt(easy, OPT_WRITEDATA, fetch);
    curl.easy_setopt(easy, OPT_ENCODING, ""); // whatever this library can unpack
    curl.easy_setopt(easy, OPT_FOLLOW, 1L);
    curl.easy_setopt(easy, OPT_MAXREDIRS, 20L);
    curl.easy_setopt(easy, OPT_NOSIGNAL, 1L);
    curl.easy_setopt(easy, OPT_TIMEOUT, (long)FETCH_SECONDS);
    if (!strncmp(fetch->address, "https", 5)) curl.easy_setopt(easy, OPT_REDIR, (long)REDIR_HTTPS);
    if (curl.multi_add(all, easy)) {
        curl.easy_cleanup(easy);
        fetch->easy = NULL;
    }
}

// Takes it out of the list and tells its end.
static void end(Fetch *fetch, bool whole) {
    long status = 0;
    if (fetch->easy) {
        curl.easy_getinfo(fetch->easy, INFO_STATUS, &status);
        curl.multi_remove(all, fetch->easy);
        curl.easy_cleanup(fetch->easy);
    }
    pthread_mutex_lock(&door);
    Fetch **at = &running;
    while (*at != fetch) at = &(*at)->next;
    *at = fetch->next;
    pthread_mutex_unlock(&door);
    tile_end(fetch->tile, whole || status != 200 ? (int)status : 0);
    free(fetch);
}

static void *work(void *none) {
    (void)none;
    setpriority(PRIO_PROCESS, 0, 5); // Of this thread alone.
    for (;;) {
        pthread_mutex_lock(&door);
        const bool leave = closing;
        Fetch *fetch = running;
        pthread_mutex_unlock(&door);
        while (fetch) { // Others only add to its end, and nobody else takes one away.
            pthread_mutex_lock(&door);
            Fetch *next = fetch->next;
            const bool stopped = fetch->stopped || leave;
            pthread_mutex_unlock(&door);
            if (!stopped && !fetch->easy) begin(fetch);
            if (stopped || !fetch->easy) end(fetch, false);
            fetch = next;
        }
        if (leave) return NULL;
        int left = 0, coming = 0;
        curl.multi_perform(all, &coming);
        for (CURLMsg *said; (said = curl.multi_read(all, &left));) {
            if (said->msg != DONE) continue;
            Fetch *of = NULL;
            const int failed = said->data.result;
            curl.easy_getinfo(said->easy, INFO_PRIVATE, &of);
            end(of, !failed);
        }
        curl.multi_poll(all, NULL, 0, coming ? ROUND : REST, &left); // fetch_start and the others end it.
    }
}

static bool find(void) {
    static bool tried, found;
    if (tried) return found;
    tried = true;
    void *library = NULL;
    static const char *const names[] = {"libcurl.so.4", "libcurl-gnutls.so.4"};
    for (int i = 0; i < 2 && !library; i++) library = dlopen(names[i], RTLD_NOW | RTLD_LOCAL);
    if (!library) return false;
    static const struct { void *to; const char *name; } all_of[] = {
        {&curl.global_init, "curl_global_init"}, {&curl.easy_init, "curl_easy_init"}, {&curl.easy_setopt, "curl_easy_setopt"},
        {&curl.easy_getinfo, "curl_easy_getinfo"}, {&curl.easy_cleanup, "curl_easy_cleanup"}, {&curl.multi_init, "curl_multi_init"},
        {&curl.multi_add, "curl_multi_add_handle"}, {&curl.multi_remove, "curl_multi_remove_handle"}, {&curl.multi_perform, "curl_multi_perform"},
        {&curl.multi_poll, "curl_multi_poll"}, {&curl.multi_wakeup, "curl_multi_wakeup"}, {&curl.multi_read, "curl_multi_info_read"},
        {&curl.multi_cleanup, "curl_multi_cleanup"},
    };
    for (size_t i = 0; i < sizeof all_of / sizeof *all_of; i++) {
        void *at = dlsym(library, all_of[i].name);
        if (!at) return false;
        memcpy(all_of[i].to, &at, sizeof at);
    }
    return found = !curl.global_init(GLOBAL_ALL);
}

bool fetch_open(void) {
    if (!find() || !(all = curl.multi_init())) {
        all = NULL;
        return true;
    }
    closing = false;
    if (!pthread_create(&thread, NULL, work, NULL)) return true;
    curl.multi_cleanup(all);
    all = NULL;
    return false;
}

void fetch_start(Tile *tile, uint32_t ticket, const char *address) {
    const size_t size = strlen(address) + 1;
    Fetch *fetch = all ? calloc(1, sizeof *fetch + size) : NULL;
    if (!fetch) {
        tile_end(tile, 0);
        return;
    }
    fetch->tile = tile;
    fetch->ticket = ticket;
    memcpy(fetch->address, address, size);
    pthread_mutex_lock(&door);
    Fetch **end = &running;
    while (*end) end = &(*end)->next;
    *end = fetch;
    pthread_mutex_unlock(&door);
    curl.multi_wakeup(all);
}

void fetch_stop(uint32_t ticket) {
    if (!all) return;
    pthread_mutex_lock(&door);
    for (Fetch *fetch = running; fetch; fetch = fetch->next) if (fetch->ticket == ticket) fetch->stopped = true;
    pthread_mutex_unlock(&door);
    curl.multi_wakeup(all);
}

void fetch_close(void) {
    if (!all) return;
    pthread_mutex_lock(&door);
    closing = true;
    pthread_mutex_unlock(&door);
    curl.multi_wakeup(all);
    pthread_join(thread, NULL);
    curl.multi_cleanup(all);
    all = NULL;
}
