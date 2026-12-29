// Offscreen GL probe. Time the first complete mip separately from detail.
// A readback also checks that the shader samples the intended colour at
// the original pixel coordinates while level zero is still incomplete.
#include <assert.h>
#if defined(REND_OPENING) && !defined(_WIN32)
#include <stdbool.h>
// macOS GL has no completion query. Hold one real program behind the
// same query a parallel driver would expose, then let GL verify the
// actual link and pixels. All other jobs use the driver's capabilities.
#ifdef __APPLE__
#include <OpenGL/gl3.h>
#else
#define GL_GLEXT_PROTOTYPES
#include <SDL3/SDL_opengl.h>
#endif
static bool held;
static unsigned polls;
static void query_link(GLuint program, GLenum key, GLint *value) {
    if (held) {
        assert(key == 0x91B1);
        *value = ++polls == 3 ? GL_TRUE : GL_FALSE;
    } else glGetProgramiv(program,key,value);
}
#define glGetProgramiv query_link
#endif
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

static void sample(GLuint program, uint8_t pixel[4]) {
    glUseProgram(program);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glReadPixels(0,0,1,1,GL_RGBA,GL_UNSIGNED_BYTE,pixel);
    assert(glGetError() == GL_NO_ERROR);
}

#ifdef SESSION_RESIDENCY
static void complete(Quads *q) {
    const Uint64 start = SDL_GetTicksNS();
    while (quads_waiting(q)) {
        assert(SDL_GetTicksNS()-start < 10000000000ull);
        SDL_Delay(1);
    }
}

static bool compact_source(const Quads *q) {
    char head[256];
    glGetShaderSource(q->pending.shaders[1],sizeof head,NULL,head);
    return strstr(head,"#define REND_SIMPLE 1\n") != NULL;
}

// One cold context per run. Render the real initial session list, then
// sample a resident texel through the production sprite program. A one-
// pixel readback fences each picture. It cannot measure physical scan-out.
static void startup(const char *folder, SDL_Window *window, Uint64 launched, Uint64 ready, char *error) {
    char path[REND_PATH];
    SDL_snprintf(path,sizeof path,"%squad.art",folder);
    size_t bytes;
    uint32_t *art = SDL_LoadFile(path,&bytes);
    assert(art && bytes%4==0);
    const bool fast = SDL_getenv("REND_TEST_CLEAR") != NULL;
    const Uint64 delay = SDL_strtoull(SDL_getenv("REND_TEST_TITLE"),NULL,10)*1000000;
    uint32_t run[SESSION_WORDS]={0}, prev[SESSION_WORDS]={0}, history[SESSION_HISTORY]={0}, out[16]={0};
    uint32_t list[SESSION_FRAME_WORDS]={0}, wall=0, plan[CLEAR_WORDS];
    assert(rend_prepare(art,bytes/4,&wall,1)==1);
    assert(rend_open(2,0,SESSION_TAPE_VERSION,0,run,1,history,SESSION_HISTORY,prev,1,out,16)==1);
    Quads *q = quads_open(art,bytes/4,folder,error);
    assert(q && quads_places(q,SESSION_FIRST,SESSION_PLACES,error));
    assert(rend_draw(run,1,history,SESSION_HISTORY,prev,1,art,bytes/4,&wall,1,256,list,1,out,16)==1);
    assert(wall==1 && list[COUNT]==2 && list[WIDTH]==128 && list[HEIGHT]==64);
    const Uint64 packed = SDL_GetTicksNS();
    if (fast) {
        const StageRect view = stage_viewport((StagePoint){128,64},64,64);
        unsigned count = rend_opening(list,SESSION_FRAME_WORDS,plan,CLEAR_WORDS,view.w,view.h);
        assert(count==1 && quads_clear(plan,count,view,64,64));
    } else {
        quads_hint(q,true);
        assert(quads_draw(q,art,bytes/4,list,SESSION_FRAME_WORDS,64,64,error));
    }
    uint8_t pixel[4];
    glReadPixels(1,32,1,1,GL_RGBA,GL_UNSIGNED_BYTE,pixel);
    const Uint64 title = SDL_GetTicksNS();
    assert(pixel[0]==16 && pixel[1]==32 && pixel[2]==48 && pixel[3]==255);
    assert(SDL_GL_SwapWindow(window));
    const Uint64 start = SDL_GetTicksNS(), demand = start+delay;
    if (fast) assert(quads_submit(q,art,bytes/4,true,error));
    const Uint64 submitted = SDL_GetTicksNS();
    if (demand>submitted) SDL_DelayNS(demand-submitted);
    complete(q);
    // Keep shader and texture costs separate from streaming and ticks.
    list[FIRST+4]=0x10001;
    list[FIRST+5]=0xffffffff;
    list[FIRST+7]=1;
    quads_hint(q,true);
    assert(quads_draw(q,art,bytes/4,list,SESSION_FRAME_WORDS,64,64,error));
    glReadPixels(1,32,1,1,GL_RGBA,GL_UNSIGNED_BYTE,pixel);
    const Uint64 sprite = SDL_GetTicksNS();
    assert(pixel[0]>210 && pixel[1]<40 && pixel[2]<40 && glGetError()==GL_NO_ERROR);
    printf("{\"context\":%.3f,\"prepare\":%.3f,\"draw\":%.3f,\"title\":%.3f,\"submit\":%.3f,\"sprite\":%.3f}\n",
           (ready-launched)/1e6,(packed-ready)/1e6,(title-packed)/1e6,(title-launched)/1e6,
           (submitted-start)/1e6,(sprite-demand)/1e6);
    quads_close(q);
    SDL_free(art);
}

static void variants(const char *folder, char *error) {
    char path[REND_PATH];
    SDL_snprintf(path,sizeof path,"%squad.art",folder);
    size_t size;
    uint32_t *art = SDL_LoadFile(path,&size);
    assert(art && size%4==0);
    Quads *q = quads_open(art,size/4,folder,error);
    assert(q && !q->program && !q->cover);
    assert(quads_places(q,1,2,error));
    uint32_t list[FIRST+WORDS] = { [0]=SCHEMA, [COUNT]=1, [WIDTH]=64, [HEIGHT]=64,
        [FIRST]=8192, [FIRST+1]=8192, [FIRST+2]=0x20002000, [FIRST+5]=0xff2200ff };
    assert(quads_first(q));
    uint32_t plan[CLEAR_WORDS]={0};
    const StageRect square = {0,0,64,64};
    assert(rend_opening(list,FIRST+WORDS,plan,CLEAR_WORDS,64,64)==1);
    assert(quads_clear(plan,1,square,64,64));
    uint8_t cleared[64*64*4], drawn[sizeof cleared];
    glReadPixels(0,0,64,64,GL_RGBA,GL_UNSIGNED_BYTE,cleared);
    assert(cleared[0]==255 && cleared[1]==34 && cleared[2]==0 && cleared[3]==255);
    assert(!q->program && !q->pending.program);
    // A bad last command must not leak even the first clear to GL.
    plan[4] = 0x0000ffff;
    assert(!quads_clear(plan,2,square,64,64) && !quads_clear(plan,9,square,64,64));
    glReadPixels(0,0,64,64,GL_RGBA,GL_UNSIGNED_BYTE,drawn);
    assert(!memcmp(drawn,cleared,sizeof drawn));
#ifndef _WIN32
    const bool parallel = q->parallel;
    q->parallel = true;
    held = true;
    polls = 0;
#endif
    assert(quads_submit(q,art,size/4,true,error) && !quads_first(q));
    GLuint queued=q->pending.program;
    assert(queued && !q->program && quads_submit(q,art,size/4,true,error));
    assert(queued==q->pending.program);
#ifndef _WIN32
    assert(!polls && quads_waiting(q) && quads_waiting(q));
    assert(!q->program && queued == q->pending.program);
    assert(!quads_waiting(q) && !quads_waiting(q) && polls == 3);
    held = false;
    q->parallel = parallel;
#endif
    complete(q);
    quads_hint(q,true);
    assert(quads_draw(q,art,size/4,list,FIRST+WORDS,64,64,error));
    GLuint first=q->program;
    assert(first==queued && !q->pending.program && q->simple && !q->cover);
    glReadPixels(0,0,64,64,GL_RGBA,GL_UNSIGNED_BYTE,drawn);
    assert(!memcmp(drawn,cleared,sizeof drawn));
    quads_rebase(q,1,2,3);
    publish_base(q,1);
    quads_rebase(q,1,1,3); // No new pixels published yet.
    list[FIRST+7]=5;
    assert(!rend_opening(list,FIRST+WORDS,plan,CLEAR_WORDS,64,64));
    assert(quads_submit(q,art,size/4,false,error));
    assert(q->pending.program && q->program==first && q->simple);
    complete(q);
    assert(quads_draw(q,art,size/4,list,FIRST+WORDS,64,64,error));
    GLuint full=q->program;
    assert(full && full!=first && !q->simple && !glIsProgram(first));
    GLfloat mip[2]={0};
    glGetUniformfv(full,glGetUniformLocation(full,"uMip1"),mip);
    assert(mip[0]==3 && mip[1]==2);
    list[FIRST+7]=0;
    list[LIT]=1;
    list[DUSK]=0x808080ff;
    assert(glGetError()==GL_NO_ERROR);
    quads_hint(q,true);
    assert(quads_draw(q,art,size/4,list,FIRST+WORDS,64,64,error));
    assert(q->program==full && q->cover);
    assert(glGetError()==GL_NO_ERROR);
    // The first quad can be a clear. The light pass still has to run even
    // when there are no other vertices or light sprites on a fresh list.
    list[DUSK]=0x000000ff;
    assert(quads_draw(q,art,size/4,list,FIRST+WORDS,64,64,error));
    glReadPixels(0,0,64,64,GL_RGBA,GL_UNSIGNED_BYTE,drawn);
    assert(glGetError()==GL_NO_ERROR && !drawn[0] && !drawn[1] && !drawn[2]);
    printf("native exact opening, parallel compile %s, ",q->parallel?"available":"unavailable");
    quads_close(q);
    q=quads_open(art,size/4,folder,error);
    assert(q && quads_submit(q,art,size/4,true,error));
    assert(compact_source(q));
    assert(quads_submit(q,art,size/4,false,error));
    // GL may immediately reuse a deleted program's numeric name.
    assert(q->pending.program && !q->compact && !compact_source(q));
    queued=q->pending.program;
    quads_close(q);
    assert(!glIsProgram(queued) && glGetError()==GL_NO_ERROR);
    q=quads_open(art,size/4,folder,error);
    assert(q && quads_submit(q,art,size/4,true,error));
    assert(quads_draw(q,art,size/4,list,FIRST+WORDS,64,64,error));
    assert(q->program && !q->simple && !q->pending.program && glGetError()==GL_NO_ERROR);
    quads_close(q);
    SDL_free(art);
    puts("simple, full and lit programs, published mip preserved");
}
#endif

int main(int argc, char **argv) {
    const Uint64 launched = SDL_GetTicksNS();
    assert(argc >= 3 && SESSION_FIRST == 1 && SESSION_PLACES >= 2);
    assert(SDL_Init(SDL_INIT_VIDEO));
    const Uint64 video = SDL_GetTicksNS();
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION,3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION,3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK,SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_Window *window = SDL_CreateWindow("Mip probe", 64,64,SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
    const Uint64 windowed = SDL_GetTicksNS();
    SDL_GLContext context = SDL_GL_CreateContext(window);
    assert(context);
    const Uint64 ready = SDL_GetTicksNS();
    char error[REND_ERROR] = {0};
#ifdef SESSION_RESIDENCY
    if (SDL_getenv("REND_TEST_TITLE")) {
        startup(argv[1],window,launched,ready,error);
        SDL_GL_DestroyContext(context);
        SDL_DestroyWindow(window);
        SDL_Quit();
        return 0;
    }
#endif
    const char vs[] = "void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}";
    const char fs[] = "out vec4 oColor; uniform sampler2D uPage1; uniform vec2 spot,uMip1; void main(){oColor=textureLod(uPage1,spot/((1.+uMip1.x)*vec2(textureSize(uPage1,0))),-uMip1.y);}";
    Quads q = {.pages=1};
    q.program = link_program((Part){vs,sizeof vs-1},(Part){fs,sizeof fs-1},error);
    if (!q.program) { fprintf(stderr,"%s\n",error); return 1; }
    Pictures *s = pictures_open(argv[1],&q,error);
    assert(s);
#ifdef SESSION_RESIDENCY
    pictures_resize(s,1920,1080,0);
#endif
    GLuint vao;
    glGenVertexArrays(1,&vao);
    glBindVertexArray(vao);
    glViewport(0,0,1,1);
    glUniform2f(glGetUniformLocation(q.program,"spot"),100.0f,100.0f);
    uint8_t pixel[4];
    // Only the predicted case has already drawn a title. Charge first-use
    // shader compilation to the first textured draw on a cold start.
    if (SDL_getenv("REND_WARM")) sample(q.program,pixel);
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
    printf("video %.3f window %.3f context %.3f prepare %.3f first readback %.3f ms, ",
           (video-launched)/1e6,(windowed-video)/1e6,(ready-windowed)/1e6,(start-ready)/1e6,(start-launched+shown)/1e6);
    printf("file %u usable %.3f sampled %.3f full %.3f worst %.3f ms\n",file,first/1e6,shown/1e6,
           (SDL_GetTicksNS()-start)/1e6,worst/1e6);
#ifdef SESSION_RESIDENCY
    // Inject one expensive block upload while the worker is idle. The
    // next real transfer must be able to make progress at a one-unit grant.
    SDL_LockMutex(s->lock);
    s->sent = 65536;
    s->busy = 5000;
    s->kind = 1;
    s->gap = 0;
    SDL_SignalCondition(s->changed);
    Uint64 feedback_start = SDL_GetTicksNS();
    while (s->sent) {
        SDL_UnlockMutex(s->lock);
        assert(SDL_GetTicksNS()-feedback_start < 2000000000ull);
        SDL_DelayNS(100000);
        SDL_LockMutex(s->lock);
    }
    assert((s->grants[1] & 31) == 1 && (s->grants[0] & 31) == 4);
    SDL_UnlockMutex(s->lock);
    // Inspect actual GL storage. A sampler clamp alone cannot pass this.
    const int widths[]={1024,512,2048};
    for (int i=0; i<3; i++) {
        GLuint old=q.atlas[SESSION_FIRST];
        pictures_resize(s,i==2?1920:320,i==2?1080:240,i==1);
        Uint64 since=SDL_GetTicksNS();
        for (;;) {
            assert(SDL_GetTicksNS()-since<10000000000ull);
            assert(pictures_upload(s,error));
            assert(!pictures_arrivals(s,waiting,inbox));
            glActiveTexture(GL_TEXTURE3);
            GLint w,lod,bound,levels;
            glGetIntegerv(GL_TEXTURE_BINDING_2D,&bound);
            glGetTexLevelParameteriv(GL_TEXTURE_2D,0,GL_TEXTURE_WIDTH,&w);
            glGetTexParameteriv(GL_TEXTURE_2D,GL_TEXTURE_MIN_LOD,&lod);
            glGetTexParameteriv(GL_TEXTURE_2D,GL_TEXTURE_MAX_LEVEL,&levels);
            sample(q.program,pixel);
            if (argc==4) assert(pixel[0]>210 && pixel[1]<40 && pixel[2]<40);
            if (w==widths[i] && !lod) {
                assert(levels==(i==2?3:2-i) && !glIsTexture(old));
                printf("resident %d levels %d\n",w,levels+1);
                break;
            }
            assert((GLuint)bound==old || w==widths[i]);
            SDL_DelayNS(100000);
        }
    }
#endif
    GLuint name=q.atlas[SESSION_FIRST];
    pictures_follow(s,empty);
    assert(!q.atlas[SESSION_FIRST] && !pictures_arrivals(s,waiting,inbox));
#ifdef SESSION_RESIDENCY
    // The page still fits. Coming back takes no transfer, and pressure ends it.
    assert(glIsTexture(name));
    uint32_t back[SESSION_PLACES]={0};
    back[1]=0x80000000u|file;
    pictures_follow(s,back);
    assert(q.atlas[SESSION_FIRST+1]==name && pictures_arrivals(s,back,inbox)==4 && inbox[2]==1 && inbox[3]==file);
    SDL_Delay(20);
    assert(pictures_upload(s,error) && glIsTexture(name) && !SDL_GetAtomicInt(&s->queued));
    pictures_follow(s,empty);
    pictures_resize(s,1920,1080,1);
    for (Uint64 since=SDL_GetTicksNS(); glIsTexture(name);) {
        assert(SDL_GetTicksNS()-since<2000000000ull);
        assert(pictures_upload(s,error));
        SDL_DelayNS(100000);
    }
#else
    assert(!glIsTexture(name));
#endif
    pictures_close(s);
    glDeleteTextures(1,&q.blank);
    glDeleteVertexArrays(1,&vao);
    glDeleteProgram(q.program);
#ifdef SESSION_RESIDENCY
    variants(argv[1],error);
#endif
    SDL_GL_DestroyContext(context);
    SDL_DestroyWindow(window);
    SDL_Quit();
}
