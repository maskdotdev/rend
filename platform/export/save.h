// The player's saved checkpoint: exactly REND_STATE little-endian words in checkpoint.bin.
// Only main.c includes this. Blood owns what the words mean, so a file that reads well may still be refused.
#ifndef REND_SAVE_H
#define REND_SAVE_H
#include "stage.h"
#include <string.h>

_Static_assert(SDL_BYTEORDER == SDL_LIL_ENDIAN, "saves are little endian");

typedef struct {
    char file[REND_PATH]; // Empty when there is nowhere to save.
    char temp[REND_PATH], rejected[REND_PATH];
    uint32_t words[REND_STATE]; // What the file holds, or zeros if unknown.
} Save;

typedef enum { SAVE_NONE, SAVE_FOUND, SAVE_BROKEN } SaveStatus;

static bool save_path(char *path, const char *folder, const char *name) {
    return SDL_snprintf(path, REND_PATH, "%s%s", folder, name) < REND_PATH;
}

// Creates the folder if needed. Without one, every later call is harmless and save_write fails.
static bool save_open(Save *save, const char *id, char *err) {
    memset(save, 0, sizeof *save);
    char *folder = SDL_GetPrefPath("Rend", id);
    if (!folder) {
        SDL_snprintf(err, REND_ERROR, "no folder for saves: %s", SDL_GetError());
        return false;
    }
    bool fits = save_path(save->temp, folder, "checkpoint.tmp") &&
                save_path(save->rejected, folder, "checkpoint.rejected") &&
                save_path(save->file, folder, "checkpoint.bin");
    if (!fits) {
        save->file[0] = '\0';
        SDL_snprintf(err, REND_ERROR, "the path of the save folder is too long: %.400s", folder);
    }
    SDL_free(folder);
    return fits;
}

static SaveStatus save_read(Save *save, uint32_t state[REND_STATE], char *err) {
    if (!save->file[0]) return SAVE_NONE;
    size_t size = 0;
    void *bytes = SDL_LoadFile(save->file, &size);
    if (!bytes) {
        SDL_snprintf(err, REND_ERROR, "the save could not be read: %s", SDL_GetError());
        return SDL_GetPathInfo(save->file, NULL) ? SAVE_BROKEN : SAVE_NONE;
    }
    bool whole = size == sizeof save->words;
    if (whole) memcpy(state, bytes, size);
    SDL_free(bytes);
    if (!whole) {
        SDL_snprintf(err, REND_ERROR, "the save has %zu bytes, expected %zu", size, sizeof save->words);
        return SAVE_BROKEN;
    }
    if (!state[0]) { // All zeros would silently ask for a new game.
        SDL_snprintf(err, REND_ERROR, "the save has no schema");
        return SAVE_BROKEN;
    }
    memcpy(save->words, state, sizeof save->words);
    return SAVE_FOUND;
}

// Replaces the file in one step, so a player killed at any point leaves the old save or the new one.
static bool save_write(Save *save, const uint32_t state[REND_STATE]) {
    if (!save->file[0]) return SDL_SetError("there is no folder for saves");
    if (!memcmp(save->words, state, sizeof save->words)) return true;
    if (!SDL_SaveFile(save->temp, state, sizeof save->words) || !SDL_RenamePath(save->temp, save->file)) return false;
    memcpy(save->words, state, sizeof save->words);
    return true;
}

// Keeps a save the game cannot use, out of the way of the next one.
static void save_reject(Save *save) {
    memset(save->words, 0, sizeof save->words);
    if (save->file[0] && !SDL_RenamePath(save->file, save->rejected))
        SDL_Log("rend: could not set the save aside: %s", SDL_GetError());
}
#endif
