// Lua runs one text chunk per request, in a fresh state. A yielded message
// crosses to Blood and returns a value. No file, project or engine handles
// enter the VM, and no Lua error can unwind through the Blood caller.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"

enum { HEAP = 4 * 1024 * 1024, CHURN = 64 * 1024 * 1024, INSTRUCTIONS = 2000000 };

typedef struct {
    lua_State *main, *thread;
    size_t used, allocated;
    unsigned int fuel;
    const char *input;
    size_t length;
} Execution;

static void *allocate(void *userdata, void *ptr, size_t old, size_t size) {
    Execution *vm = userdata;
    if (!ptr) old = 0; // Lua uses osize as a type tag for new objects.
    if (!size) {
        free(ptr);
        vm->used -= old;
        return NULL;
    }
    size_t extra = size > old ? size - old : 0;
    if (extra > HEAP - vm->used || extra > CHURN - vm->allocated) return NULL;
    void *result = realloc(ptr, size);
    if (result) {
        vm->used = vm->used - old + size;
        vm->allocated += extra;
    }
    return result;
}

static Execution *execution(lua_State *L) {
    void *userdata;
    lua_getallocf(L, &userdata);
    return userdata;
}

static void budget(lua_State *L, lua_Debug *unused) {
    (void)unused;
    if (!--execution(L)->fuel) {
        lua_pushliteral(L, "Studio instruction limit reached");
        lua_error(L);
    }
}

static int exchange(lua_State *L) {
    luaL_checktype(L, 1, LUA_TSTRING);
    return lua_yield(L, 1);
}

static int input(lua_State *L) {
    Execution *vm = execution(L);
    lua_pushlstring(L, vm->input, vm->length);
    return 1;
}

// Only the bundled wrapper sees these libraries. It builds the smaller
// environment in code.lua for the user chunk. No OS, IO, debug or package lib.
static int prepare(lua_State *L) {
    Execution *vm = execution(L);
    luaL_requiref(L, "_G", luaopen_base, 1);
    luaL_requiref(L, "math", luaopen_math, 1);
    luaL_requiref(L, "string", luaopen_string, 1);
    luaL_requiref(L, "table", luaopen_table, 1);
    lua_register(L, "exchange", exchange);
    lua_register(L, "input", input);
    vm->thread = lua_newthread(L);
    if (luaL_loadbufferx(L, vm->input, vm->length, "=Studio", "t") != LUA_OK) return lua_error(L);
    lua_xmove(L, vm->thread, 1);
    return 1; // the main stack keeps the thread alive
}

uint64_t rend_studio_lua_open(const uint8_t *api, size_t length) {
    Execution *vm = calloc(1, sizeof *vm);
    if (!vm) return 0;
    vm->main = lua_newstate(allocate, vm);
    if (!vm->main) { free(vm); return 0; }
    vm->input = (const char *)api;
    vm->length = length;
    lua_pushcfunction(vm->main, prepare);
    if (lua_pcall(vm->main, 0, 1, 0) != LUA_OK) {
        lua_close(vm->main);
        free(vm);
        return 0;
    }
    vm->fuel = INSTRUCTIONS / 1000;
    lua_sethook(vm->thread, budget, LUA_MASKCOUNT, 1000);
    vm->input = NULL;
    return (uint64_t)(uintptr_t)vm;
}

// The first byte distinguishes a request to Studio, a final JSON value
// and a diagnostic. Only copy bytes while the Lua value is still rooted.
uint64_t rend_studio_lua_step(uint64_t handle, const uint8_t *reply, size_t length,
                              uint8_t *out, size_t capacity) {
    Execution *vm = (Execution *)(uintptr_t)handle;
    lua_State *L = vm->thread;
    vm->input = (const char *)reply;
    vm->length = length;
    int count = 0;
    int status = lua_resume(L, NULL, 0, &count);
    vm->input = NULL;
    int failed = status != LUA_OK && status != LUA_YIELD;
    if (!count || lua_type(L, -1) != LUA_TSTRING) {
        static const char message[] = "!Script stopped without an error message.";
        if (capacity < sizeof message - 1) return 0;
        memcpy(out, message, sizeof message - 1);
        return sizeof message - 1;
    }
    size_t n = 0;
    const char *text = lua_tolstring(L, -1, &n);
    if (failed && n > 384) n = 384;
    if (n >= capacity) return 0;
    out[0] = failed ? '!' : status == LUA_YIELD ? '?' : '=';
    memcpy(out + 1, text, n);
    if (status == LUA_YIELD) lua_pop(L, count);
    return n + 1;
}

void rend_studio_lua_close(uint64_t handle) {
    Execution *vm = (Execution *)(uintptr_t)handle;
    lua_close(vm->main);
    free(vm);
}
