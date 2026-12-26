// Packaged Android assets and Windows paths need SDL. The macOS player and the
// interpreter's command-line hosts use ordinary files and can build without SDL.
#ifndef REND_FILES_H
#define REND_FILES_H
#include <stdbool.h>
#include <stdint.h>

#if defined(REND_NATIVE) || defined(REND_STDIO)
#include <errno.h>
#include <stdio.h>
#include <string.h>
typedef FILE File;
static inline File *open_file(const char *path, const char *mode) { return fopen(path, mode); }
static inline const char *file_error(void) { return strerror(errno); }
static inline int64_t file_size(File *file) {
    long size = fseek(file, 0, SEEK_END) ? -1 : ftell(file);
    rewind(file);
    return size;
}
static inline bool read_file(File *file, void *bytes, size_t size) { return fread(bytes, 1, size, file) == size; }
static inline void close_file(File *file) { fclose(file); }
#else
#include <SDL3/SDL.h>
typedef SDL_IOStream File;
static inline File *open_file(const char *path, const char *mode) {
#if defined(REND_MOBILE) && !defined(REND_PLAYER)
    // SDL may redirect relative paths to platform-specific directories.
    char *directory = SDL_GetCurrentDirectory(), *full = NULL; // Ends in a slash.
    if (directory) SDL_asprintf(&full, "%s%s", directory, path);
    SDL_IOStream *io = full ? SDL_IOFromFile(full, mode) : NULL;
    SDL_free(full);
    SDL_free(directory);
    return io;
#else
    return SDL_IOFromFile(path, mode); // An Android player's relative paths name packaged assets.
#endif
}
static inline const char *file_error(void) { return SDL_GetError(); }
static inline int64_t file_size(File *file) { return SDL_GetIOSize(file); }
static inline bool read_file(File *file, void *bytes, size_t size) { return SDL_ReadIO(file, bytes, size) == size; }
static inline void close_file(File *file) { SDL_CloseIO(file); }
#endif
#endif
