// Windows links only OpenGL 1.1, so a renderer finds every later function it calls here. quads.c brings a list of its
// own and this one is for draw.c. A new GL call that fails to compile belongs in the list of its file.
#ifndef REND_WINDOWS_GL_H
#define REND_WINDOWS_GL_H
#include <stdint.h>
#include <SDL3/SDL_opengl.h> // includes SDL_opengl_glext.h for the PFN types

// SDL_opengl.h declares these as imports, so the pointers need other names.
typedef void (APIENTRY *ActiveTextureProc)(GLenum);
#define glActiveTexture active_texture
#define glBlendColor blend_color
#define glCompressedTexImage2D compressed_tex_image
#define glCompressedTexSubImage2D compressed_tex_sub_image
#define glCompressedTexImage3D compressed_tex_image_3d
#define glCompressedTexSubImage3D compressed_tex_sub_image_3d
#define glTexImage3D tex_image_3d
#define glTexSubImage3D tex_sub_image_3d

#ifndef GL_FUNCTIONS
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
#endif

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
