// Java brings the tiles on Android, see platform/export/android/Tiles.java. No other part of the system knows its certificates.
#include "fetch.h"
#include <SDL3/SDL_system.h>
#include <jni.h>

enum { READS = 16384 }; // bytes at once

static jclass tiles;
static jmethodID start, stop, end_all;

static jboolean add(JNIEnv *env, jclass of, jlong tile, jbyteArray bytes, jint size) {
    (void)of;
    jbyte part[READS];
    bool room = true;
    for (jint at = 0; room && at < size; at += READS) {
        const jint some = size - at < READS ? size - at : READS;
        (*env)->GetByteArrayRegion(env, bytes, at, some, part);
        room = tile_add((Tile *)(intptr_t)tile, part, (size_t)some);
    }
    return room;
}

static void end(JNIEnv *env, jclass of, jlong tile, jint status) {
    (void)env;
    (void)of;
    tile_end((Tile *)(intptr_t)tile, status);
}

static bool failed(JNIEnv *env) {
    if (!(*env)->ExceptionCheck(env)) return false;
    (*env)->ExceptionClear(env);
    return true;
}

bool fetch_open(void) {
    JNIEnv *env = SDL_GetAndroidJNIEnv();
    if (!env) return false;
    if (tiles) return true; // Android keeps the process when a game ends.
    const JNINativeMethod own[] = {{"add", "(J[BI)Z", (void *)add}, {"end", "(JI)V", (void *)end}};
    jclass found = (*env)->FindClass(env, "org/rend/game/Tiles");
    if (found && !(*env)->RegisterNatives(env, found, own, 2)) {
        start = (*env)->GetStaticMethodID(env, found, "start", "(JILjava/lang/String;II)V");
        stop = start ? (*env)->GetStaticMethodID(env, found, "stop", "(I)V") : NULL;
        end_all = stop ? (*env)->GetStaticMethodID(env, found, "close", "()V") : NULL;
        if (end_all) tiles = (*env)->NewGlobalRef(env, found);
    }
    if (found) (*env)->DeleteLocalRef(env, found);
    return !failed(env) && tiles;
}

void fetch_start(Tile *tile, uint32_t ticket, const char *address) {
    JNIEnv *env = SDL_GetAndroidJNIEnv();
    jstring text = (*env)->NewStringUTF(env, address);
    if (text) (*env)->CallStaticVoidMethod(env, tiles, start, (jlong)(intptr_t)tile, (jint)ticket, text, (jint)FETCH_SECONDS, (jint)FETCH_REFUSAL);
    if (text) (*env)->DeleteLocalRef(env, text);
    if (failed(env)) tile_end(tile, 0);
}

void fetch_stop(uint32_t ticket) {
    JNIEnv *env = SDL_GetAndroidJNIEnv();
    (*env)->CallStaticVoidMethod(env, tiles, stop, (jint)ticket);
    failed(env);
}

void fetch_close(void) {
    JNIEnv *env = SDL_GetAndroidJNIEnv();
    if (tiles) (*env)->CallStaticVoidMethod(env, tiles, end_all);
    failed(env);
}
