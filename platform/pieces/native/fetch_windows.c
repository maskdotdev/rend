// WinHTTP brings the tiles on Windows. It tells every step on threads of its own, and the closing of a request as its last.
#include "fetch.h"
#include <windows.h>
#include <winhttp.h>
#include <stdlib.h>
#include <string.h>

enum { READS = 32768 }; // bytes at once

typedef struct Fetch {
    struct Fetch *next;
    Tile *tile;
    HINTERNET server, request; // `request` is NULL once it is closed. What still happens then is told to nobody.
    uint32_t ticket;
    int status; // what tile_end will hear
    ULONGLONG started;
    char bytes[READS];
} Fetch;

static HINTERNET session;
static CRITICAL_SECTION door; // One thread may enter it again, because a call to WinHTTP can tell of its step before it returns.
static CONDITION_VARIABLE gone;
static Fetch *running;

static void shut(Fetch *fetch, int status) {
    EnterCriticalSection(&door);
    HINTERNET request = fetch->request;
    fetch->request = NULL;
    if (request) fetch->status = status;
    if (request) WinHttpCloseHandle(request); // The fetch may be gone after this.
    LeaveCriticalSection(&door);
}

static void end(Fetch *fetch) {
    if (fetch->server) WinHttpCloseHandle(fetch->server);
    tile_end(fetch->tile, fetch->status);
    EnterCriticalSection(&door);
    Fetch **at = &running;
    while (*at != fetch) at = &(*at)->next;
    *at = fetch->next;
    if (!running) WakeAllConditionVariable(&gone);
    LeaveCriticalSection(&door);
    free(fetch);
}

// The next step, unless another thread closed the request.
static void step(Fetch *fetch, DWORD done) {
    EnterCriticalSection(&door);
    HINTERNET request = fetch->request;
    const bool goes = !request || (done == WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE ? WinHttpReceiveResponse(request, NULL)
        : WinHttpReadData(request, fetch->bytes, READS, NULL));
    LeaveCriticalSection(&door);
    if (!goes) shut(fetch, 0);
}

static int status_of(Fetch *fetch) {
    DWORD status = 0, size = sizeof status;
    EnterCriticalSection(&door);
    if (fetch->request) WinHttpQueryHeaders(fetch->request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
        &status, &size, WINHTTP_NO_HEADER_INDEX);
    LeaveCriticalSection(&door);
    return (int)status;
}

static void CALLBACK told(HINTERNET handle, DWORD_PTR of, DWORD what, void *info, DWORD size) {
    (void)handle;
    (void)info;
    Fetch *fetch = (Fetch *)of;
    if (!fetch) return;
    if (what == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING) end(fetch);
    else if (what == WINHTTP_CALLBACK_STATUS_REQUEST_ERROR || GetTickCount64() - fetch->started > 1000 * FETCH_SECONDS) shut(fetch, 0);
    else if (what == WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE) {
        const int status = status_of(fetch);
        if (status == 200) step(fetch, what);
        else shut(fetch, status);
    } else if (what == WINHTTP_CALLBACK_STATUS_READ_COMPLETE) {
        if (!size) shut(fetch, 200);
        else if (tile_add(fetch->tile, fetch->bytes, size)) step(fetch, what);
        else shut(fetch, 0);
    } else if (what == WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE) step(fetch, what);
}

bool fetch_open(void) {
    InitializeCriticalSection(&door);
    InitializeConditionVariable(&gone);
    session = WinHttpOpen(L"Rend", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, WINHTTP_FLAG_ASYNC);
    if (!session) return false;
    // A system that does not know one of these goes on without it.
    DWORD newer = WINHTTP_PROTOCOL_FLAG_HTTP2, packed = WINHTTP_DECOMPRESSION_FLAG_ALL, most = 16;
    WinHttpSetOption(session, WINHTTP_OPTION_ENABLE_HTTP_PROTOCOL, &newer, sizeof newer);
    WinHttpSetOption(session, WINHTTP_OPTION_DECOMPRESSION, &packed, sizeof packed);
    WinHttpSetOption(session, WINHTTP_OPTION_MAX_CONNS_PER_SERVER, &most, sizeof most);
    const int time = 1000 * FETCH_SECONDS;
    if (WinHttpSetTimeouts(session, time, time, time, time) && WinHttpSetStatusCallback(session, told,
        WINHTTP_CALLBACK_FLAG_ALL_COMPLETIONS | WINHTTP_CALLBACK_FLAG_HANDLES, 0) != WINHTTP_INVALID_STATUS_CALLBACK) return true;
    WinHttpCloseHandle(session);
    session = NULL;
    return false;
}

// Opens the request, which tells its closing from then on.
static bool begin(Fetch *fetch, const char *address) {
    const int size = MultiByteToWideChar(CP_UTF8, 0, address, -1, NULL, 0);
    wchar_t *whole = size > 0 ? malloc((size_t)size * sizeof *whole) : NULL;
    if (!whole) return false;
    MultiByteToWideChar(CP_UTF8, 0, address, -1, whole, size);
    URL_COMPONENTS part = {.dwStructSize = sizeof part, .dwHostNameLength = (DWORD)-1, .dwUrlPathLength = (DWORD)-1};
    wchar_t host[256];
    HINTERNET request = NULL;
    if (WinHttpCrackUrl(whole, 0, 0, &part) && part.dwHostNameLength < sizeof host / sizeof *host) {
        memcpy(host, part.lpszHostName, part.dwHostNameLength * sizeof *host);
        host[part.dwHostNameLength] = 0;
        // The path goes on to the end of the address, with what follows a question mark.
        fetch->server = WinHttpConnect(session, host, part.nPort, 0);
        if (fetch->server) request = WinHttpOpenRequest(fetch->server, NULL, part.lpszUrlPath, NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
            part.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0);
    }
    free(whole);
    if (!request) return false;
    DWORD_PTR of = (DWORD_PTR)fetch;
    DWORD without = WINHTTP_DISABLE_COOKIES;
    if (!WinHttpSetOption(request, WINHTTP_OPTION_CONTEXT_VALUE, &of, sizeof of)) {
        WinHttpCloseHandle(request);
        return false;
    }
    WinHttpSetOption(request, WINHTTP_OPTION_DISABLE_FEATURE, &without, sizeof without);
    fetch->request = request;
    return true;
}

void fetch_start(Tile *tile, uint32_t ticket, const char *address) {
    Fetch *fetch = calloc(1, sizeof *fetch);
    if (!fetch) {
        tile_end(tile, 0);
        return;
    }
    fetch->tile = tile;
    fetch->ticket = ticket;
    fetch->started = GetTickCount64();
    EnterCriticalSection(&door);
    fetch->next = running;
    running = fetch;
    if (!begin(fetch, address)) end(fetch);
    else if (!WinHttpSendRequest(fetch->request, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, (DWORD_PTR)fetch)) shut(fetch, 0);
    LeaveCriticalSection(&door);
}

void fetch_stop(uint32_t ticket) {
    EnterCriticalSection(&door);
    Fetch *fetch = running;
    while (fetch && (fetch->ticket != ticket || !fetch->request)) fetch = fetch->next;
    if (fetch) shut(fetch, 0);
    LeaveCriticalSection(&door);
}

void fetch_close(void) {
    if (!session) return;
    EnterCriticalSection(&door);
    for (;;) {
        Fetch *fetch = running;
        while (fetch && !fetch->request) fetch = fetch->next;
        if (!fetch) break;
        shut(fetch, 0);
    }
    while (running) SleepConditionVariableCS(&gone, &door, INFINITE);
    LeaveCriticalSection(&door);
    WinHttpCloseHandle(session);
    session = NULL;
    DeleteCriticalSection(&door);
}
