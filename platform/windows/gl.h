// Windows links only OpenGL 1.1, so draw.c finds every later function it calls here.
// Only draw.c includes this. A new GL call there that fails to compile belongs in this list.
#ifndef REND_WINDOWS_GL_H
#define REND_WINDOWS_GL_H
#include <stdint.h>
#include <SDL3/SDL_opengl.h> // includes SDL_opengl_glext.h for the PFN types

// SDL_opengl.h declares this one as an import, so the pointer needs another name.
typedef void (APIENTRY *ActiveTextureProc)(GLenum);
#define glActiveTexture active_texture

#define GL_FUNCTIONS(X) \
    X(ActiveTextureProc, glActiveTexture) \
    X(PFNGLATTACHSHADERPROC, glAttachShader) \
    X(PFNGLBINDATTRIBLOCATIONPROC, glBindAttribLocation) \
    X(PFNGLBINDBUFFERPROC, glBindBuffer) \
    X(PFNGLBINDVERTEXARRAYPROC, glBindVertexArray) \
    X(PFNGLBLENDFUNCSEPARATEPROC, glBlendFuncSeparate) \
    X(PFNGLBUFFERDATAPROC, glBufferData) \
    X(PFNGLCOMPILESHADERPROC, glCompileShader) \
    X(PFNGLCREATEPROGRAMPROC, glCreateProgram) \
    X(PFNGLCREATESHADERPROC, glCreateShader) \
    X(PFNGLDELETEBUFFERSPROC, glDeleteBuffers) \
    X(PFNGLDELETEPROGRAMPROC, glDeleteProgram) \
    X(PFNGLDELETESHADERPROC, glDeleteShader) \
    X(PFNGLDELETEVERTEXARRAYSPROC, glDeleteVertexArrays) \
    X(PFNGLDRAWARRAYSINSTANCEDPROC, glDrawArraysInstanced) \
    X(PFNGLENABLEVERTEXATTRIBARRAYPROC, glEnableVertexAttribArray) \
    X(PFNGLGENBUFFERSPROC, glGenBuffers) \
    X(PFNGLGENVERTEXARRAYSPROC, glGenVertexArrays) \
    X(PFNGLGETACTIVEATTRIBPROC, glGetActiveAttrib) \
    X(PFNGLGETACTIVEUNIFORMPROC, glGetActiveUniform) \
    X(PFNGLGETATTRIBLOCATIONPROC, glGetAttribLocation) \
    X(PFNGLGETPROGRAMINFOLOGPROC, glGetProgramInfoLog) \
    X(PFNGLGETPROGRAMIVPROC, glGetProgramiv) \
    X(PFNGLGETSHADERINFOLOGPROC, glGetShaderInfoLog) \
    X(PFNGLGETSHADERIVPROC, glGetShaderiv) \
    X(PFNGLGETUNIFORMLOCATIONPROC, glGetUniformLocation) \
    X(PFNGLLINKPROGRAMPROC, glLinkProgram) \
    X(PFNGLSHADERSOURCEPROC, glShaderSource) \
    X(PFNGLUNIFORM1FPROC, glUniform1f) \
    X(PFNGLUNIFORM1IPROC, glUniform1i) \
    X(PFNGLUNIFORM4FVPROC, glUniform4fv) \
    X(PFNGLUSEPROGRAMPROC, glUseProgram) \
    X(PFNGLVERTEXATTRIBDIVISORPROC, glVertexAttribDivisor) \
    X(PFNGLVERTEXATTRIBIPOINTERPROC, glVertexAttribIPointer)

#define DECLARE_GL(type, name) static type name;
GL_FUNCTIONS(DECLARE_GL)
#undef DECLARE_GL

// Returns the first missing function, or NULL. Pointers belong to the current context.
// Some drivers report a missing function as 1, 2, 3 or -1, which SDL passes on.
static const char *load_gl(void) {
#define LOAD_GL(type, name) \
    name = (type)SDL_GL_GetProcAddress(#name); \
    if ((uintptr_t)name + 1 <= 4) return #name;
    GL_FUNCTIONS(LOAD_GL)
#undef LOAD_GL
    return NULL;
}
#endif
