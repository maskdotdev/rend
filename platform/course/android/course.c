// Lets CourseActivity call the course. The game is in libgame.so, which Android loads along with this library.
#include "../app.h"
#include <jni.h>
#include <stdlib.h>

/** The line of JSON and what it means to a person. */
JNIEXPORT jobjectArray JNICALL Java_org_rend_course_CourseActivity_play(JNIEnv *env, jclass type, jstring path, jstring art) {
    (void)type;
    char said[512];
    const char *files[] = {(*env)->GetStringUTFChars(env, path, NULL), (*env)->GetStringUTFChars(env, art, NULL)};
    if (!files[0] || !files[1]) return NULL; // Java has the exception already.
    char *text = play_course(files[0], files[1], 0, said, sizeof said);
    (*env)->ReleaseStringUTFChars(env, path, files[0]);
    (*env)->ReleaseStringUTFChars(env, art, files[1]);
    jobjectArray both = (*env)->NewObjectArray(env, 2, (*env)->FindClass(env, "java/lang/String"), NULL);
    if (both) {
        (*env)->SetObjectArrayElement(env, both, 0, (*env)->NewStringUTF(env, text ? text : "{\"error\":\"no memory left\"}"));
        (*env)->SetObjectArrayElement(env, both, 1, (*env)->NewStringUTF(env, said));
    }
    free(text);
    return both;
}
