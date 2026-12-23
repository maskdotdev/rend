#ifndef REND_STAGE_H
#define REND_STAGE_H
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#ifdef REND_NATIVE // The native player has no SDL.
typedef struct { int x, y; } StagePoint;
typedef struct { int x, y, w, h; } StageRect;
#else
#include <SDL3/SDL.h>
typedef SDL_Point StagePoint;
typedef SDL_Rect StageRect;
#endif
#define REND_COUNT(array) (sizeof(array) / sizeof *(array))
#define REND_INPUT 40u
#define REND_WORDS 12328u
#define REND_STATE 32u
#define REND_ERROR 512
#define REND_PATH 512
#define STAGE_W 960 // The wide stage. Games with a fixed stage always have this one.
#define STAGE_H 540
#define TALL_W 390 // Offered to dynamic games in a window that is taller than wide.
#define TALL_H 844
#define STAGE_MAX 4096
#define STAGE_W_WORD 36
#define STAGE_H_WORD 37
#define FIXED_SCHEMA 1   // Checkpoint word 0 of a game with a fixed stage.
#define DYNAMIC_SCHEMA 3 // The same for a game that reports its stage in every frame.

static inline bool dynamic_stage(const uint32_t *frame) { return frame[0] == DYNAMIC_SCHEMA; }

// The logical size of an accepted frame, as width and height.
static inline StagePoint frame_stage(const uint32_t *frame) {
    if (!dynamic_stage(frame)) return (StagePoint){STAGE_W, STAGE_H};
    return (StagePoint){(int)frame[STAGE_W_WORD], (int)frame[STAGE_H_WORD]};
}

// The top and left margins round down on both input and output. Coordinates
// are framebuffer pixels, even when SDL reports mouse locations in points.
static inline StageRect stage_viewport(StagePoint stage, int width, int height) {
    int w = width, h = height;
    bool wide = (int64_t)width * stage.y > (int64_t)height * stage.x;
    int *fit = wide ? &w : &h;
    *fit = (int)(wide ? (int64_t)height * stage.x / stage.y : (int64_t)width * stage.y / stage.x);
    if (*fit < 1) *fit = 1;
    return (StageRect){(width - w) / 2, (height - h) / 2, w, h};
}

// Paths are UTF-8 relative to the working directory.
typedef struct {
    char vertex[REND_PATH], fragment[REND_PATH], lake[REND_PATH], atlas[REND_PATH];
    float material[4];
} Assets;
typedef struct Renderer Renderer;
Renderer *renderer_create(char *err);
bool renderer_prepare(Renderer *renderer, const Assets *assets, char *err); // stages only changed parts
void renderer_preview(Renderer *renderer); // draws use the staged revision until commit or abort
void renderer_commit(Renderer *renderer);  // makes staged active and frees what it replaced
void renderer_abort(Renderer *renderer);   // drops staged, active draws exactly as before
// Render to the drawable framebuffer. host swaps after draw. If png is non-null save actual framebuffer before swap.
bool renderer_draw(Renderer *renderer, const uint32_t *frame, int width, int height, const char *png, char *err);
void renderer_destroy(Renderer *renderer);
void renderer_forget(Renderer *renderer); // For a lost context only. Makes no GL calls.
typedef struct Game Game;
// A native cdylib. Opening is the slow part and may run on any thread. The rest is main thread only.
void *game_open(const char *path, char *err);
Game *game_activate(void *library, char *err); // takes the opened library, even on failure
Game *game_load(const char *path, char *err);  // both at once
void game_destroy(Game *game);
bool game_frame(Game *game, const uint32_t *input, uint32_t *output, char *err); // validates result incl frame packets
bool accept_frame(uint32_t status, const uint32_t *input, const uint32_t *frame, uint32_t *output, char *err);
uint32_t frame_hash(const uint32_t *frame);
#ifdef REND_OTA
bool same_frame(const uint32_t *a, const uint32_t *b); // both frames already validated
#endif
#endif
