// Link: -framework Foundation, with AudioToolbox for sound and IOKit for gamepads.
// GameController is deliberately NOT linked; it is loaded when a pad is first seen.
#import "pixel_devices.h"

#import <Foundation/Foundation.h>
#include <stdatomic.h>

// ---------------------------------------------------------------- audio
#if REND_CUES
#import <AudioToolbox/AudioToolbox.h>
#include <string.h>
#include <unistd.h>

enum { CUES = REND_CUES, CUE_MASK = (1 << CUES) - 1, TABLE = REND_CUE_TABLE, VOICES = 16, RING = 64 };

typedef struct { const uint32_t *pcm; uint32_t length, at; } Voice;

// Main thread only.
static AudioUnit unit;
static bool paused, running; // requested state, and whether the unit is actually started

static Voice cues[CUES]; // templates, immutable while the unit runs

// Main -> audio SPSC ring. Entries are epoch << CUES | cue mask. Silencing bumps
// the epoch, so it can never be lost to a full ring and voids cues queued before it.
static uint32_t ring[RING];
static _Atomic uint32_t ring_head, ring_tail, epoch;

// Owned by the audio thread while the unit runs.
static Voice voices[VOICES]; // the first `active` are playing, the rest are unused
static int active;
static uint32_t seen_epoch;
static int32_t last_out, residue; // residue decays cut-off voices to avoid clicks

static inline int32_t pcm_at(const uint32_t *pcm, uint32_t i) {
    return (int16_t)(pcm[i >> 1] >> ((i & 1) * 16));
}

static void start_voice(const Voice *cue) {
    if (active < VOICES) {
        voices[active++] = *cue;
        return;
    }
    Voice *v = voices; // full: replace the voice closest to finishing
    for (int i = 1; i < VOICES; i++)
        if (voices[i].length - voices[i].at < v->length - v->at) v = &voices[i];
    if (v->at) residue += pcm_at(v->pcm, v->at - 1);
    *v = *cue;
}

static OSStatus render(void *context, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *time,
                       UInt32 bus, UInt32 frames, AudioBufferList *io) {
    (void)context; (void)time; (void)bus;
    int16_t *out = io->mBuffers[0].mData;

    // Head before epoch: no visible entry can then be newer than the epoch we read.
    uint32_t head = atomic_load_explicit(&ring_head, memory_order_acquire);
    uint32_t now = atomic_load_explicit(&epoch, memory_order_relaxed);
    uint32_t tail = atomic_load_explicit(&ring_tail, memory_order_relaxed);
    uint32_t start = 0; // identical cues landing in one buffer coalesce
    for (; tail != head; tail++) {
        uint32_t entry = ring[tail % RING];
        if ((entry & ~(uint32_t)CUE_MASK) == now << CUES) start |= entry & CUE_MASK;
    }
    atomic_store_explicit(&ring_tail, tail, memory_order_release);

    if (now != seen_epoch) {
        seen_epoch = now;
        residue = last_out;
        active = 0;
    }
    if (start)
        for (int i = 0; i < CUES; i++)
            if ((start >> i & 1) && cues[i].length) start_voice(&cues[i]);

    if (!active && !residue) {
        last_out = 0;
        memset(out, 0, frames * 2 * sizeof *out);
        *flags |= kAudioUnitRenderAction_OutputIsSilence;
        return noErr;
    }
    for (UInt32 f = 0; f < frames; f++) {
        int32_t mix = residue;
        residue = residue * 31 / 32;
        for (int i = 0; i < active;) {
            Voice *v = &voices[i];
            mix += pcm_at(v->pcm, v->at++);
            if (v->at < v->length) i++;
            else *v = voices[--active]; // finished: the last voice takes its place
        }
        mix = mix > INT16_MAX ? INT16_MAX : mix < INT16_MIN ? INT16_MIN : mix;
        out[2 * f] = out[2 * f + 1] = (int16_t)mix;
        last_out = mix;
    }
    return noErr;
}

// Starts the stopped unit with nothing playing or queued.
static bool run_unit(void) {
    active = 0;
    last_out = residue = 0;
    seen_epoch = atomic_load(&epoch);
    atomic_store(&ring_tail, atomic_load(&ring_head));
    return AudioOutputUnitStart(unit) == noErr;
}

void pixel_audio_stop(void) {
    if (!unit) return;
    running = false;
    AudioOutputUnitStop(unit);
    AudioUnitUninitialize(unit);
    AudioComponentInstanceDispose(unit); // no callback can run past this point
    unit = NULL;
}

void pixel_audio_start(const uint32_t *art, size_t count) {
    pixel_audio_stop();
    if (!art || count < TABLE + 2 * CUES) return;
    size_t page = (size_t)getpagesize() / sizeof *art;
    for (int i = 0; i < CUES; i++) {
        size_t offset = art[TABLE + 2 * i], length = art[TABLE + 1 + 2 * i];
        size_t words = (length + 1) / 2;
        if (!words || offset >= count || words > count - offset) {
            cues[i] = (Voice){NULL, 0, 0};
            continue;
        }
        cues[i] = (Voice){art + offset, (uint32_t)length, 0};
        // Fault the samples in once here so the audio thread does not wait on paging.
        const volatile uint32_t *pcm = art + offset;
        for (size_t w = 0; w < words; w += page) (void)pcm[w];
        (void)pcm[words - 1];
    }

    AudioComponentDescription want = {kAudioUnitType_Output, kAudioUnitSubType_DefaultOutput,
                                      kAudioUnitManufacturer_Apple, 0, 0};
    AudioComponent component = AudioComponentFindNext(NULL, &want);
    if (!component || AudioComponentInstanceNew(component, &unit) != noErr) {
        unit = NULL;
        return;
    }
    // Stereo so mono cues reach both speakers; the unit resamples to the device
    // rate and follows changes of the default output.
    AudioStreamBasicDescription format = {
        .mSampleRate = REND_CUE_RATE, .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        .mBytesPerPacket = 4, .mFramesPerPacket = 1, .mBytesPerFrame = 4,
        .mChannelsPerFrame = 2, .mBitsPerChannel = 16};
    AURenderCallbackStruct callback = {render, NULL};
    UInt32 slice = 4096; // tolerate devices with large buffers; best effort
    AudioUnitSetProperty(unit, kAudioUnitProperty_MaximumFramesPerSlice,
                         kAudioUnitScope_Global, 0, &slice, sizeof slice);
    if (AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0,
                             &format, sizeof format) != noErr ||
        AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0,
                             &callback, sizeof callback) != noErr ||
        AudioUnitInitialize(unit) != noErr) {
        pixel_audio_stop();
        return;
    }
    if (!paused) running = run_unit(); // on failure, the next unpause tries again
}

// Stops the device callbacks entirely so a hidden game lets the audio hardware sleep.
// Pausing drops playing voices, and cues played while paused are ignored. The setting
// outlives pixel_audio_stop, so a unit started while paused stays quiet until resumed.
void pixel_audio_set_paused(bool pause) {
    paused = pause;
    if (!unit) return;
    if (pause && running) {
        running = false;
        AudioOutputUnitStop(unit);
    } else if (!pause && !running) {
        running = run_unit();
    }
}

void pixel_audio_play(uint32_t mask) {
    if (!running) return;
    if (!mask) {
        atomic_fetch_add_explicit(&epoch, 1, memory_order_release);
        return;
    }
    mask &= CUE_MASK;
    uint32_t head = atomic_load_explicit(&ring_head, memory_order_relaxed);
    if (!mask || head - atomic_load_explicit(&ring_tail, memory_order_acquire) >= RING) return;
    ring[head % RING] = atomic_load_explicit(&epoch, memory_order_relaxed) << CUES | mask;
    atomic_store_explicit(&ring_head, head + 1, memory_order_release);
}

#endif

// -------------------------------------------------------------- gamepad
#if REND_PAD
#import <GameController/GameController.h>
#import <IOKit/IOKitLib.h>
#import <IOKit/hid/IOHIDKeys.h>
#include <dlfcn.h>
#include <math.h>
#include <time.h>

enum { A, B, X, Y, LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_TRIGGER, RIGHT_TRIGGER, OPTIONS, MENU,
       LEFT_STICK, RIGHT_STICK, PAD_UP, PAD_DOWN, PAD_LEFT, PAD_RIGHT,
       STICK_LEFT = PAD_STICK, STICK_RIGHT, STICK_UP, STICK_DOWN };
enum { ACROSS = 1 << PAD_LEFT | 1 << PAD_RIGHT | 1 << STICK_LEFT | 1 << STICK_RIGHT,
       ALONG = 1 << PAD_UP | 1 << PAD_DOWN | 1 << STICK_UP | 1 << STICK_DOWN };

// Published by pad_queue, read by pixel_pad.
static _Atomic uint32_t held; // everything down now, on any pad
static _Atomic uint32_t taps; // everything newly pressed since the last poll

// Serial queue that watches for devices, receives pad input and owns the state below.
static dispatch_queue_t pad_queue;
static GCController *pads[PADS]; // nil when the slot is free
static uint32_t pad_held[PADS];

#ifdef REND_AXES
// Published by pad_queue, read by pixel_pad_axes. Both halves of a stick change together.
static _Atomic uint64_t pad_sticks[PADS];
static _Atomic uint32_t pad_triggers[PADS];

// What is no number rests, as in a page.
static uint64_t pad_half(float value) { return isfinite(value) ? (uint16_t)(int16_t)(fminf(fmaxf(value, -1), 1) * 32767) : 0; }

// On pad_queue. GameController counts up, and the game down. Pass nil for a pad that is gone.
static void update_axes(int slot, GCExtendedGamepad *g) {
    GCControllerDirectionPad *l = g.leftThumbstick, *r = g.rightThumbstick;
    atomic_store_explicit(&pad_sticks[slot], pad_half(l.xAxis.value) | pad_half(-l.yAxis.value) << 16 |
                          pad_half(r.xAxis.value) << 32 | pad_half(-r.yAxis.value) << 48, memory_order_relaxed);
    atomic_store_explicit(&pad_triggers[slot], (uint32_t)(pad_half(g.leftTrigger.value) | pad_half(g.rightTrigger.value) << 16),
                          memory_order_relaxed);
}

bool pixel_pad_axes(int slot, int32_t axes[6]) {
    const uint64_t sticks = atomic_load_explicit(&pad_sticks[slot], memory_order_relaxed);
    const uint32_t triggers = atomic_load_explicit(&pad_triggers[slot], memory_order_relaxed);
    for (int i = 0; i < 4; i++) axes[i] = (int16_t)(sticks >> 16 * i);
    for (int i = 0; i < 2; i++) axes[4 + i] = (int16_t)(triggers >> 16 * i);
    return sticks | triggers;
}
#else
static inline void update_axes(int slot, GCExtendedGamepad *g) { (void)slot; (void)g; }
#endif

static uint32_t pad_bits(GCExtendedGamepad *g) {
    uint32_t bits = 0;
    float x = g.leftThumbstick.xAxis.value, y = g.leftThumbstick.yAxis.value;
    float size = sqrtf(x * x + y * y);
    if (size > 0.35f) { // radial deadzone, then eight equal sectors
        float edge = size * 0.3827f; // sin(22.5 degrees)
        bits |= (uint32_t)(x < -edge) << STICK_LEFT | (uint32_t)(x > edge) << STICK_RIGHT;
        bits |= (uint32_t)(y > edge) << STICK_UP | (uint32_t)(y < -edge) << STICK_DOWN;
    }
    GCControllerDirectionPad *d = g.dpad;
    const bool pressed[PAD_BUTTONS] = {
        [A] = g.buttonA.isPressed, [B] = g.buttonB.isPressed, [X] = g.buttonX.isPressed, [Y] = g.buttonY.isPressed,
        [LEFT_SHOULDER] = g.leftShoulder.isPressed, [RIGHT_SHOULDER] = g.rightShoulder.isPressed,
        [LEFT_TRIGGER] = g.leftTrigger.value > 0.3f, [RIGHT_TRIGGER] = g.rightTrigger.value > 0.3f,
        [OPTIONS] = g.buttonOptions.isPressed, [MENU] = g.buttonMenu.isPressed,
        [LEFT_STICK] = g.leftThumbstickButton.isPressed, [RIGHT_STICK] = g.rightThumbstickButton.isPressed,
        [PAD_UP] = d.up.isPressed, [PAD_DOWN] = d.down.isPressed,
        [PAD_LEFT] = d.left.isPressed, [PAD_RIGHT] = d.right.isPressed,
    };
    for (int i = 0; i < PAD_BUTTONS; i++) bits |= (uint32_t)pressed[i] << i;
    return bits;
}

// On pad_queue. Only rising edges latch, so releases and stick drift are not taps.
static void update_pad(int slot, uint32_t bits) {
    uint32_t before = pad_held[slot];
    if (bits == before) return;
    pad_held[slot] = bits;
    uint32_t all = 0;
    for (int i = 0; i < PADS; i++) all |= pad_held[i];
    atomic_fetch_or_explicit(&taps, bits & ~before, memory_order_relaxed);
    atomic_store_explicit(&held, all, memory_order_release);
}

// On pad_queue. Pass nil to find a free slot.
static int slot_of(GCController *pad) {
    for (int i = 0; i < PADS; i++)
        if (pads[i] == pad) return i;
    return -1;
}

static void attach_pad(GCController *pad) {
    GCExtendedGamepad *g = pad.extendedGamepad;
    if (!g) return;
    // Input arrives off the main thread, where a stalled frame can't delay it, and
    // is only ever read on this queue.
    pad.handlerQueue = pad_queue;
    dispatch_async(pad_queue, ^{
        if (slot_of(pad) >= 0) return; // both listed and announced
        int slot = slot_of(nil);
        if (slot < 0) return;
        pads[slot] = pad;
        g.valueChangedHandler = ^(GCExtendedGamepad *changed, GCControllerElement *element) {
            (void)element;
            // A block of the pad before can still wait here when another one has its slot.
            if (!pads[slot] || changed.controller != pads[slot]) return;
            update_axes(slot, changed);
            update_pad(slot, pad_bits(changed));
        };
        update_axes(slot, g);
        update_pad(slot, pad_bits(g));
    });
}

static void detach_pad(GCController *pad) {
    dispatch_async(pad_queue, ^{
        int slot = pad ? slot_of(pad) : -1;
        if (slot < 0) return;
        pad.extendedGamepad.valueChangedHandler = nil;
        pads[slot] = nil;
        update_axes(slot, nil);
        update_pad(slot, 0);
    });
}

// On pad_queue, so the main thread never waits for the framework to load.
static void load_game_controller(void) {
    static BOOL tried;
    if (tried) return;
    tried = YES;
    void *image = dlopen("/System/Library/Frameworks/GameController.framework/GameController", RTLD_LAZY);
    if (!image) return;
    const CFStringRef *connected = dlsym(image, "GCControllerDidConnectNotification");
    const CFStringRef *disconnected = dlsym(image, "GCControllerDidDisconnectNotification");
    Class controller_class = NSClassFromString(@"GCController");
    if (!connected || !disconnected || !controller_class) return;

    dispatch_async(dispatch_get_main_queue(), ^{
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        [center addObserverForName:(__bridge NSString *)*connected object:nil queue:nil
                        usingBlock:^(NSNotification *note) { attach_pad(note.object); }];
        [center addObserverForName:(__bridge NSString *)*disconnected object:nil queue:nil
                        usingBlock:^(NSNotification *note) { detach_pad(note.object); }];
        NSArray<GCController *> *present = [controller_class controllers];
        for (GCController *pad in present) attach_pad(pad);
    });
}

// On pad_queue. Draining the iterator also arms the next notification.
static void devices_matched(void *context, io_iterator_t devices) {
    (void)context;
    BOOL found = NO;
    io_service_t device;
    while ((device = IOIteratorNext(devices))) {
        IOObjectRelease(device);
        found = YES;
    }
    if (found) load_game_controller();
}

// On pad_queue. Registry matching only: the device is never opened, so no permission
// prompt. The port and iterators live as long as the process.
static void watch_devices(void) {
    IONotificationPortRef port = IONotificationPortCreate(kIOMainPortDefault);
    if (!port) return;
    IONotificationPortSetDispatchQueue(port, pad_queue);
    for (int usage = 4; usage <= 5; usage++) { // generic desktop joystick, gamepad
        NSMutableDictionary *match = CFBridgingRelease(IOServiceMatching(kIOHIDDeviceKey));
        match[@kIOHIDDeviceUsagePageKey] = @1;
        match[@kIOHIDDeviceUsageKey] = @(usage);
        io_iterator_t devices = IO_OBJECT_NULL;
        if (IOServiceAddMatchingNotification(
                port, kIOFirstMatchNotification,
                (CFDictionaryRef)CFBridgingRetain(match), // consumes match
                devices_matched, NULL, &devices) == KERN_SUCCESS)
            devices_matched(NULL, devices);
    }
}

// Call and ignore the result to discard pending taps, e.g. when input focus changes.
uint32_t pixel_pad(void) {
    static dispatch_once_t once;
    static uint64_t last_poll;
    dispatch_once(&once, ^{
        pad_queue = dispatch_queue_create_with_target(
            "rend.pad", DISPATCH_QUEUE_SERIAL_WITH_AUTORELEASE_POOL,
            dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0));
        dispatch_async(pad_queue, ^{ watch_devices(); });
    });

    // Held before taps: a press seen as held then has its tap consumed with it.
    uint32_t down = atomic_load_explicit(&held, memory_order_acquire);
    uint32_t tapped = atomic_exchange_explicit(&taps, 0, memory_order_relaxed);
    uint64_t now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    if (now - last_poll > NSEC_PER_SEC / 4) tapped = 0; // polling was suspended: stale
    last_poll = now;
    if (down & ACROSS) tapped &= ~(uint32_t)ACROSS; // live direction wins
    if (down & ALONG) tapped &= ~(uint32_t)ALONG;
    return down | tapped;
}
#endif
