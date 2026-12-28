// Offscreen GL probe. Time the first complete mip separately from detail.
// A readback also checks that the shader samples the intended colour at
// the original pixel coordinates while level zero is still incomplete.
#include "quads.c"
#include "cartridge.h"
#ifdef REND_TEST_COLD
#undef SESSION_FORECAST
#endif
#ifdef SESSION_FORECAST
static SDL_AtomicInt hits;
static SDL_IOStream *cached_prefix(const void *bytes, size_t length) {
    SDL_AddAtomicInt(&hits,1);
    return SDL_IOFromConstMem(bytes,length);
}
#define SDL_IOFromConstMem cached_prefix
#endif
#include "pictures.c"
#include <assert.h>

static void sample(GLuint program, uint8_t pixel[4]) {
    glUseProgram(program);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glReadPixels(0,0,1,1,GL_RGBA,GL_UNSIGNED_BYTE,pixel);
    assert(glGetError() == GL_NO_ERROR);
}

int main(int argc, char **argv) {
    assert(argc >= 3 && SESSION_FIRST == 1 && SESSION_PLACES >= 2);
    assert(SDL_Init(SDL_INIT_VIDEO));
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION,3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION,3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK,SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_Window *window = SDL_CreateWindow("Mip probe", 64,64,SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
    SDL_GLContext context = SDL_GL_CreateContext(window);
    assert(context);
    char error[REND_ERROR] = {0};
    const char vs[] = "void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}";
    const char fs[] = "out vec4 oColor; uniform sampler2D uPage1; uniform vec2 spot; void main(){oColor=textureLod(uPage1,spot/vec2(textureSize(uPage1,0)),0.);}";
    Quads q = {.pages=1};
    q.program = link_program((Part){vs,sizeof vs-1},(Part){fs,sizeof fs-1},error);
    if (!q.program) { fprintf(stderr,"%s\n",error); return 1; }
    Pictures *s = pictures_open(argv[1],&q,error);
    assert(s);
    GLuint vao;
    glGenVertexArrays(1,&vao);
    glBindVertexArray(vao);
    glViewport(0,0,1,1);
    glUniform2f(glGetUniformLocation(q.program,"spot"),100.0f,100.0f);
    uint8_t pixel[4];
    sample(q.program,pixel);
    const unsigned file = atoi(argv[2]);
    uint32_t waiting[SESSION_PLACES]={0x80000000u|file}, inbox[2+2*SESSION_PLACES], empty[SESSION_PLACES]={0};
    // A prediction alone cannot allocate a texture or advance a replay.
    if (SDL_getenv("REND_WARM")) SDL_Delay(35);
    assert(!pictures_arrivals(s,waiting,inbox) && !q.atlas[SESSION_FIRST]);
    const bool paced = SDL_getenv("REND_GPU_60HZ") != NULL;
    Uint64 start=SDL_GetTicksNS(), first=0, shown=0, worst=0;
    int last=4;
    pictures_follow(s,waiting);
    for (;;) {
        Uint64 begin=SDL_GetTicksNS();
        if (!pictures_upload(s,error)) { fprintf(stderr,"%s\n",error); return 1; }
        Uint64 elapsed=SDL_GetTicksNS()-begin;
        if (elapsed>worst) worst=elapsed;
        if (pictures_arrivals(s,waiting,inbox)) {
            assert(!first && inbox[2]==0 && inbox[3]==file);
            first=SDL_GetTicksNS()-start;
            assert(pictures_ready(s,waiting,inbox,4)==1);
            waiting[0]=file;
            pictures_follow(s,waiting);
        }
        if (first) {
            glActiveTexture(GL_TEXTURE3);
            GLint lod, bound;
            glGetIntegerv(GL_TEXTURE_BINDING_2D,&bound);
            assert((GLuint)bound==q.atlas[SESSION_FIRST]);
            glGetTexParameteriv(GL_TEXTURE_2D,GL_TEXTURE_MIN_LOD,&lod);
            assert(lod<=last && lod>=0);
            if (last==4) {
                assert(lod==3);
                sample(q.program,pixel);
                shown=SDL_GetTicksNS()-start;
                if (argc==4) assert(pixel[0]>210 && pixel[1]<40 && pixel[2]<40);
            }
            last=lod;
            if (!lod) break;
        }
        assert(SDL_GetTicksNS()-start<10000000000ull);
        if (!paced) SDL_DelayNS(100000);
        else if (SDL_GetTicksNS()-begin<16666667) {
            Uint64 delta=SDL_GetTicksNS()-begin;
            if (delta<16666667) SDL_DelayNS(16666667-delta);
        }
    }
#ifdef SESSION_FORECAST
    if (SDL_getenv("REND_WARM")) assert(SDL_GetAtomicInt(&hits)==1);
#endif
    sample(q.program,pixel);
    if (argc==4) assert(pixel[0]>210 && pixel[1]<40 && pixel[2]<40);
    printf("file %u usable %.3f sampled %.3f full %.3f worst %.3f ms\n",file,first/1e6,shown/1e6,
           (SDL_GetTicksNS()-start)/1e6,worst/1e6);
    GLuint name=q.atlas[SESSION_FIRST];
    pictures_follow(s,empty);
    assert(!glIsTexture(name) && !pictures_arrivals(s,waiting,inbox));
    pictures_close(s);
    glDeleteTextures(1,&q.blank);
    glDeleteVertexArrays(1,&vao);
    glDeleteProgram(q.program);
    SDL_GL_DestroyContext(context);
    SDL_DestroyWindow(window);
    SDL_Quit();
}
