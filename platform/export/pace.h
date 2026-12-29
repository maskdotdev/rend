// The stopwatch of the portable player, which only `./rend export GAME --pace` compiles. session.c includes it before
// present(). The same package runs on Windows, Linux, iOS and Android: the game's own bot plays seed 1 over the whole
// screen, every picture gives a row and the end writes pace.json. `./rend pace GAME --from pace.json` checks it.
//
// The time of a picture is when the swap returned. SDL cannot say when the display showed it, so that is an estimate.
#include <time.h>
#if defined(SDL_PLATFORM_WINDOWS)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <psapi.h>
#else
#include <sys/resource.h>
#include <unistd.h>
#endif
#if defined(SDL_PLATFORM_APPLE)
#include <TargetConditionals.h>
#include <mach/mach.h>
#define Method ObjcMethod // The session has an enum of that name.
#include <objc/message.h>
#include <objc/runtime.h>
#undef Method
#include <sys/sysctl.h>
#include <sys/time.h>
#elif defined(SDL_PLATFORM_ANDROID)
#include <dlfcn.h>
#include <sys/system_properties.h>
#endif

enum { PACE_ROWS = 1 << 18, PACE_SAMPLES = 1 << 12, PACE_WARM = 3 }; // Half an hour at 120 Hz, a sample a second.
static struct {
    float rows[PACE_ROWS][6]; // interval, ticks, list, showing, quads, waiting for the swap
    double samples[PACE_SAMPLES][5]; // when, processor time, memory, thermal state or -1, load of a desktop or -1
    uint32_t count, looks, ticks, before;
    double tick, draw, drawn; // seconds since the last picture, and when its list was ready
    double first, last, measured, startup; // seconds of SDL's clock, startup in milliseconds
    bool hidden, written;
    char model[128], os[128];
    bool simulated;
} pace;

static double pace_now(void) { return (double)SDL_GetPerformanceCounter() / (double)SDL_GetPerformanceFrequency(); }

// ---- What each system can say about itself. Unknown stays empty or below zero. ----

#if defined(SDL_PLATFORM_WINDOWS)
static double pace_filetime(FILETIME t) { return (double)((uint64_t)t.dwHighDateTime << 32 | t.dwLowDateTime) / 1e4; }
static double pace_age(void) {
    FILETIME made, gone, kernel, user, now;
    if (!GetProcessTimes(GetCurrentProcess(), &made, &gone, &kernel, &user)) return -1;
    GetSystemTimePreciseAsFileTime(&now);
    return pace_filetime(now) - pace_filetime(made);
}
static double pace_processor(void) {
    FILETIME made, gone, kernel, user;
    return GetProcessTimes(GetCurrentProcess(), &made, &gone, &kernel, &user) ? pace_filetime(kernel) + pace_filetime(user) : -1;
}
static double pace_memory(void) {
    PROCESS_MEMORY_COUNTERS_EX use = { .cb = sizeof use };
    return K32GetProcessMemoryInfo(GetCurrentProcess(), (PROCESS_MEMORY_COUNTERS *)&use, sizeof use) ? (double)use.PrivateUsage : -1;
}
static void pace_registry(const char *key, const char *name, char *out, DWORD room) {
    if (RegGetValueA(HKEY_LOCAL_MACHINE, key, name, RRF_RT_REG_SZ, NULL, out, &room)) out[0] = 0;
}
static void pace_about(void) {
    char build[32];
    pace_registry("HARDWARE\\DESCRIPTION\\System\\BIOS", "SystemProductName", pace.model, sizeof pace.model);
    pace_registry("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", "CurrentBuildNumber", build, sizeof build);
    if (build[0]) SDL_snprintf(pace.os, sizeof pace.os, "Windows build %s", build);
}
static int pace_thermal(void) { return -1; }
// Windows keeps no load average, so this averages the busy processors over a minute as the others do.
static double pace_load(void) {
    static double idle, all, load = -1;
    FILETIME rest, kernel, user;
    if (!GetSystemTimes(&rest, &kernel, &user)) return -1;
    const double rested = pace_filetime(rest), total = pace_filetime(kernel) + pace_filetime(user); // The kernel's time holds the idle time.
    if (all > 0 && total > all) {
        const double busy = (1 - (rested - idle) / (total - all)) * SDL_GetNumLogicalCPUCores();
        load = load < 0 ? busy : load + (busy - load) / 60;
    }
    idle = rested;
    all = total;
    return load;
}
#else
static double pace_processor(void) {
    struct rusage use;
    if (getrusage(RUSAGE_SELF, &use)) return -1;
    return (double)(use.ru_utime.tv_sec + use.ru_stime.tv_sec) * 1e3 + (double)(use.ru_utime.tv_usec + use.ru_stime.tv_usec) / 1e3;
}
#if defined(SDL_PLATFORM_APPLE)
static double pace_age(void) {
    struct kinfo_proc self;
    struct timeval now;
    size_t size = sizeof self;
    if (sysctl((int[]){CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()}, 4, &self, &size, NULL, 0) || size != sizeof self) return -1;
    gettimeofday(&now, NULL);
    const struct timeval made = self.kp_proc.p_starttime;
    return (double)(now.tv_sec - made.tv_sec) * 1e3 + (double)(now.tv_usec - made.tv_usec) / 1e3;
}
static double pace_memory(void) {
    task_vm_info_data_t use;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    return task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&use, &count) ? -1 : (double)use.phys_footprint;
}
static void pace_about(void) {
    size_t size = sizeof pace.model;
    char version[64] = "";
#if TARGET_OS_OSX
    const char *model = "hw.model", *system = "macOS";
#else
    const char *model = "hw.machine", *system = "iOS";
#endif
    pace.simulated = TARGET_OS_SIMULATOR;
    if (sysctlbyname(model, pace.model, &size, NULL, 0)) pace.model[0] = 0;
    size = sizeof version;
    if (!sysctlbyname("kern.osproductversion", version, &size, NULL, 0)) SDL_snprintf(pace.os, sizeof pace.os, "%s %s", system, version);
}
static int pace_thermal(void) {
    id info = ((id (*)(Class, SEL))objc_msgSend)(objc_getClass("NSProcessInfo"), sel_registerName("processInfo"));
    return (int)((long (*)(id, SEL))objc_msgSend)(info, sel_registerName("thermalState"));
}
static double pace_load(void) {
#if TARGET_OS_OSX
    double load;
    return getloadavg(&load, 1) == 1 ? load : -1;
#else
    return -1;
#endif
}
#else
static bool pace_file(const char *name, char *text, size_t room) {
    text[0] = 0;
    FILE *in = fopen(name, "r");
    if (!in) return false;
    const size_t n = fread(text, 1, room - 1, in);
    fclose(in);
    text[n] = 0;
    return n > 0;
}
static double pace_age(void) {
    char text[1024];
    struct timespec now;
    if (!pace_file("/proc/self/stat", text, sizeof text) || clock_gettime(CLOCK_BOOTTIME, &now)) return -1;
    char *at = strrchr(text, ')'); // The name before it may hold spaces.
    for (int field = 2; at && field < 22; ++field) at = strchr(at + 1, ' ');
    if (!at) return -1;
    return (double)now.tv_sec * 1e3 + (double)now.tv_nsec / 1e6 - strtod(at, NULL) * 1e3 / (double)sysconf(_SC_CLK_TCK);
}
static double pace_memory(void) {
    char text[128];
    if (!pace_file("/proc/self/statm", text, sizeof text)) return -1;
    char *at = strchr(text, ' ');
    return at ? strtod(at, NULL) * (double)sysconf(_SC_PAGESIZE) : -1;
}
#ifdef SDL_PLATFORM_ANDROID
static void pace_about(void) {
    char maker[PROP_VALUE_MAX] = "", model[PROP_VALUE_MAX] = "", version[PROP_VALUE_MAX] = "", emulator[PROP_VALUE_MAX] = "", board[PROP_VALUE_MAX] = "";
    __system_property_get("ro.product.manufacturer", maker);
    __system_property_get("ro.product.model", model);
    __system_property_get("ro.build.version.release", version);
    __system_property_get("ro.boot.qemu", emulator);
    __system_property_get("ro.hardware", board);
    pace.simulated = emulator[0] == '1' || !strcmp(board, "ranchu") || !strcmp(board, "goldfish");
    if (model[0]) SDL_snprintf(pace.model, sizeof pace.model, "%s %s", maker, model);
    if (version[0]) SDL_snprintf(pace.os, sizeof pace.os, "Android %s", version);
}
// Android 11 brought these. The states are none, light, moderate, severe and worse, told in Apple's four.
static int pace_thermal(void) {
    static void *manager;
    static int (*status)(void *);
    static bool looked;
    if (!looked) {
        looked = true;
        void *(*acquire)(void) = (void *(*)(void))dlsym(RTLD_DEFAULT, "AThermal_acquireManager");
        status = (int (*)(void *))dlsym(RTLD_DEFAULT, "AThermal_getCurrentThermalStatus");
        if (acquire && status) manager = acquire();
    }
    const int now = manager ? status(manager) : -1;
    return now < 0 ? -1 : now < 2 ? now : now == 2 ? 1 : now == 3 ? 2 : 3;
}
static double pace_load(void) { return -1; }
#else
static void pace_about(void) {
    char text[2048];
    if (pace_file("/sys/class/dmi/id/product_name", text, sizeof text)) SDL_strlcpy(pace.model, text, sizeof pace.model);
    if (!pace_file("/etc/os-release", text, sizeof text)) return;
    const char *name = strstr(text, "PRETTY_NAME=\"");
    if (name) SDL_strlcpy(pace.os, name + 13, sizeof pace.os);
    pace.os[strcspn(pace.os, "\"")] = 0;
}
static int pace_thermal(void) { return -1; }
static double pace_load(void) {
    char text[128];
    return pace_file("/proc/loadavg", text, sizeof text) ? strtod(text, NULL) : -1;
}
#endif
#endif
#endif

// ---- Measuring ----

static bool SDLCALL pace_event(void *state, SDL_Event *event) {
    (void)state;
    if (event->type == SDL_EVENT_WINDOW_FOCUS_LOST || event->type == SDL_EVENT_WILL_ENTER_BACKGROUND ||
        event->type == SDL_EVENT_WINDOW_MINIMIZED || event->type == SDL_EVENT_WINDOW_OCCLUDED) {
        if (pace.count) pace.hidden = true;
    }
    return true;
}

/** An installed app has no arguments, so the build itself says what it plays. */
static bool pace_start(Player *p) {
    if (!SESSION_DEMO) return problem(p, "This game has no bot to measure.");
    if (p->source != PLAYER) return problem(p, "This build measures its own demo and takes no other.");
    p->access = DEMO;
    p->source = SPECTATOR;
    p->seed = 1;
    p->fixed_seed = true;
    pace_about();
    SDL_AddEventWatch(pace_event, NULL);
    return true;
}

static void pace_text(SDL_IOStream *out, const char *name, const char *text) {
    SDL_IOprintf(out, "\"%s\":\"", name);
    for (; *text; ++text) if (*text >= 32 && *text < 127 && *text != '"' && *text != '\\') SDL_WriteU8(out, (Uint8)*text);
    SDL_IOprintf(out, "\",");
}

static bool pace_write(Player *p) {
    char file[REND_PATH], temp[REND_PATH];
#ifdef SDL_PLATFORM_ANDROID
    // The one folder of an app that adb can read without a debug build.
    const char *folder = SDL_GetAndroidExternalStoragePath();
    if (!folder || SDL_snprintf(file, sizeof file, "%s/pace.json", folder) >= REND_PATH ||
        SDL_snprintf(temp, sizeof temp, "%s/pace.tmp", folder) >= REND_PATH) return problem(p, "No folder for the measurement");
#else
    if (!pref(p, file, "pace.json") || !pref(p, temp, "pace.tmp")) return problem(p, "No folder for the measurement");
#endif
    int w = 0, h = 0;
    SDL_GetWindowSizeInPixels(p->window, &w, &h);
    const SDL_DisplayMode *mode = SDL_GetCurrentDisplayMode(SDL_GetDisplayForWindow(p->window));
    const char *gpu = "";
#ifdef REND_PACKED
    const unsigned char *(*name)(unsigned) = (const unsigned char *(*)(unsigned))SDL_GL_GetProcAddress("glGetString");
    if (name && name(0x1F01)) gpu = (const char *)name(0x1F01); // GL_RENDERER
#else
    if (SDL_GetRendererName(p->renderer)) gpu = SDL_GetRendererName(p->renderer);
#endif
    SDL_IOStream *out = SDL_IOFromFile(temp, "wb");
    if (!out) return problem(p, SDL_GetError());
    SDL_IOprintf(out, "{\"format\":\"rend.stopwatch.1\",\"id\":\"" PACE_ID "\",\"content\":\"" PACE_CONTENT "\",");
    pace_text(out, "gpu", gpu);
    pace_text(out, "model", pace.model);
    pace_text(out, "os", pace.os);
    SDL_IOprintf(out, "\"simulated\":%s,\"hidden\":%s,\"size\":[%d,%d],\"refresh\":%.3f,\"cores\":%d,\"ticks\":%u,",
        pace.simulated ? "true" : "false", pace.hidden ? "true" : "false", w, h, mode ? (double)mode->refresh_rate : 0.0,
        SDL_GetNumLogicalCPUCores(), (unsigned)(pace.ticks - pace.before));
    if (pace.startup > 0) SDL_IOprintf(out, "\"startup\":{\"firstPicture\":%.1f,\"clock\":\"process start to the return of the first swap\"},", pace.startup);
    SDL_IOprintf(out, "\"rows\":[");
    for (uint32_t i = 0; i < pace.count; ++i) {
        const float *row = pace.rows[i];
        SDL_IOprintf(out, "%s[%.3f,%.3f,%.3f,%.3f,%.0f,%.3f]", i ? "," : "", (double)row[0], (double)row[1], (double)row[2], (double)row[3], (double)row[4], (double)row[5]);
    }
    SDL_IOprintf(out, "],\"samples\":[");
    for (uint32_t i = 0; i < pace.looks; ++i) {
        const double *look = pace.samples[i];
        SDL_IOprintf(out, "%s[%.0f,%.1f,%.0f,null,", i ? "," : "", look[0], look[1], look[2]); // Nobody here can say what it cost in energy.
        if (look[3] < 0) SDL_IOprintf(out, "null]");
        else SDL_IOprintf(out, "%.0f]", look[3]);
    }
    // How busy the whole computer was. A phone does not say, and stays without any.
    SDL_IOprintf(out, "],\"loads\":[");
    for (uint32_t i = 0, n = 0; i < pace.looks; ++i) if (pace.samples[i][4] >= 0) SDL_IOprintf(out, "%s%.2f", n++ ? "," : "", pace.samples[i][4]);
    SDL_IOprintf(out, "]}\n");
    const bool whole = SDL_GetIOStatus(out) != SDL_IO_STATUS_ERROR;
    if (!SDL_CloseIO(out) || !whole || !SDL_RenamePath(temp, file)) return problem(p, SDL_GetError());
    SDL_Log("Measured %u pictures: %s", (unsigned)pace.count, file);
    return true;
}

// Called where present() swaps. The list was finished before, and what lies between is the drawing.
static bool pace_picture(Player *p, bool (*swap)(Player *)) {
    const double began = pace_now();
    if (!swap(p)) return false;
    const double now = pace_now(), show = began - pace.drawn;
    if (pace.written) return true;
    if (!pace.first) {
        const double age = pace_age();
        pace.first = now;
        pace.startup = age;
#ifndef REND_MOBILE
        SDL_SetWindowFullscreen(p->window, true);
#endif
    } else if (now - pace.first >= PACE_WARM && pace.count < PACE_ROWS) {
        if (p->source != SPECTATOR) return problem(p, "Somebody took over the measurement. Start it again.");
        if (!pace.count) {
            pace.before = pace.ticks;
            pace.measured = pace.last;
        }
        const double at = now - pace.measured;
        if (pace.looks < PACE_SAMPLES && (!pace.looks || at >= pace.looks)) {
            double *look = pace.samples[pace.looks++];
            look[0] = at * 1e3;
            look[1] = pace_processor();
            look[2] = pace_memory();
            look[3] = pace_thermal();
            look[4] = pace_load();
        }
        float *row = pace.rows[pace.count++];
        row[0] = (float)((now - pace.last) * 1e3);
        row[1] = (float)(pace.tick * 1e3);
        row[2] = (float)(pace.draw * 1e3);
        row[3] = (float)(show * 1e3);
#ifdef REND_PACKED
        row[4] = (float)vm_view(p->game, p->frame)[32];
#endif
        row[5] = (float)((now - began) * 1e3);
        if (at >= PACE_SECONDS || pace.count == PACE_ROWS) {
            pace.written = true;
            if (!pace_write(p)) return false;
            SDL_PushEvent(&(SDL_Event){ .type = SDL_EVENT_QUIT });
        }
    }
    pace.last = now;
    pace.tick = pace.draw = 0;
    return true;
}

static uint32_t pace_ask(Player *p, Method method, uint32_t *cells, size_t count) {
    const double began = pace_now();
    const uint32_t result = ask(p, method, cells, count);
    if (method == VM_DRAW) pace.draw += (pace.drawn = pace_now()) - began;
    return result;
}

static bool pace_step(Player *p) {
    const double began = pace_now();
    const bool passed = step(p);
    pace.tick += pace_now() - began;
    pace.ticks++;
    return passed;
}

#ifdef REND_PACKED
static bool pace_swap(Player *p) { return SDL_GL_SwapWindow(p->window); }
#define SDL_GL_SwapWindow(window) pace_picture(p, pace_swap)
#else
static bool pace_swap(Player *p) { return SDL_RenderPresent(p->renderer); }
#define SDL_RenderPresent(renderer) pace_picture(p, pace_swap)
#endif
#define ask(...) pace_ask(__VA_ARGS__)
#define step(...) pace_step(__VA_ARGS__)
