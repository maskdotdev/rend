// The Windows half of platform/desktop/io.c, which includes this file and runs the watcher.
//
// Node's pipes have no overlapped I/O. While one thread waits in ReadFile, any other call on that
// handle waits too, even a peek, so a reader thread is the only one that touches it. It hands over
// one chunk at a time and reads no further until the main thread has taken all of it.
//
// Reads may outlive a cancellation request. The reader uses only static storage and Windows APIs,
// so shutting down SDL and the C runtime is safe even if the OS has to reclaim it on process exit.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdatomic.h>

static HANDLE input, reader;
static HANDLE wake, drained; // Auto-reset events, for the watcher and the reader.
static atomic_bool closing;

// The reader owns the chunk while full is 0, the main thread while it is 1.
static atomic_bool full;
static char chunk[LINE_BYTES];
static DWORD chunk_size; // 0 at the end of input, which stays full for good.
static DWORD chunk_taken;

static DWORD WINAPI read_chunks(void *unused) {
    (void)unused;
    while (!closing) {
        // A closed pipe fails the read. The end of a file returns nothing.
        if (!ReadFile(input, chunk, sizeof chunk, &chunk_size, NULL)) chunk_size = 0;
        bool end = !chunk_size;
        full = true;
        SetEvent(wake);
        if (end) return 0;
        WaitForSingleObject(drained, INFINITE);
    }
    return 0;
}

static ptrdiff_t read_input(char *to, size_t space) {
    if (!full) return -1;
    DWORD size = (DWORD)SDL_min(space, chunk_size - chunk_taken);
    memcpy(to, chunk + chunk_taken, size);
    chunk_taken += size;
    if (size && chunk_taken == chunk_size) {
        chunk_taken = 0;
        full = false;
        SetEvent(drained);
    }
    return size;
}

static Signal next_signal(int timeout) {
    DWORD result = WaitForSingleObject(wake, timeout < 0 ? INFINITE : (DWORD)timeout);
    if (closing || result == WAIT_FAILED) return SIGNAL_END;
    return result == WAIT_TIMEOUT ? SIGNAL_TIMEOUT : SIGNAL_WAKE;
}

static bool open_signals(char *err) {
    wake = CreateEventW(NULL, FALSE, FALSE, NULL);
    drained = CreateEventW(NULL, FALSE, FALSE, NULL);
    reader = wake && drained ? CreateThread(NULL, 0, read_chunks, NULL, 0, NULL) : NULL;
    if (!reader) {
        snprintf(err, REND_ERROR, "watching stdin: Windows error %lu", GetLastError());
        return false;
    }
    return true;
}

// Every new chunk already wakes the main thread. This covers one it has only taken part of.
void wire_arm(void) {
    if (full) SetEvent(wake);
}

void wire_wake(void) { SetEvent(wake); }

bool wire_open(char *err) {
    input = GetStdHandle(STD_INPUT_HANDLE);
    if (!input || input == INVALID_HANDLE_VALUE) {
        snprintf(err, REND_ERROR, "stdin: no handle");
        return false;
    }
    // A driver or module loaded later may inspect stdin, and would hang behind the reader.
    SetStdHandle(STD_INPUT_HANDLE, NULL);
    _setmode(_fileno(stdout), _O_BINARY); // Lines end in \n alone, as everywhere else.
    return true;
}

void wire_close(void) {
    closing = true;
    if (watcher) {
        SetEvent(wake);
        SDL_WaitThread(watcher, NULL);
        watcher = NULL;
    }
    if (reader) {
        SetEvent(drained);
        CancelSynchronousIo(reader);
        DWORD result = WaitForSingleObject(reader, 100);
        CloseHandle(reader);
        if (result != WAIT_OBJECT_0) return; // Preserve the events for the outstanding read.
    }
    if (wake) CloseHandle(wake);
    if (drained) CloseHandle(drained);
}
