// Desktop GL integration probe. Include the renderer to query its real
// texture names without adding inspection calls to exported games.
#include "quads.c"
#include "pictures.c"
#include <assert.h>

int main(int argc, char **argv) {
    assert((argc == 3 || argc == 4) && SESSION_CHANNELS == 4);
    assert(SDL_Init(SDL_INIT_VIDEO));
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_Window *window = SDL_CreateWindow("Residency probe", 128, 64, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
    assert(window);
    SDL_GLContext context = SDL_GL_CreateContext(window);
    assert(context);
    const char vs[] = "void main(){gl_Position=vec4(0.0);}";
    const char fs[] = "out vec4 c; void main(){c=vec4(0.0);}";
    char error[REND_ERROR] = {0};
    Quads q = {.pages = SESSION_FIRST};
    q.program = link_program((Part){vs, sizeof vs-1}, (Part){fs, sizeof fs-1}, error);
    assert(q.program);
    Pictures *s = pictures_open(argv[1], &q, error);
    assert(s);
    const unsigned file = (unsigned)atoi(argv[2]);
#ifdef REND_ATLAS_BLOCKS
    if (argc == 4 && s->format == 1) {
        char source[REND_PATH];
        SDL_snprintf(source, sizeof source, "%swalk/one.png", argv[1]);
        size_t n;
        void *png = SDL_LoadFile(source, &n);
        assert(png && !load_blocks(argv[1], 0, GL_TEXTURE0, (Part){png, n-1}, 3));
        GLuint tex = load_blocks(argv[1], 0, GL_TEXTURE0, (Part){png, n}, 3);
        assert(tex && glIsTexture(tex));
        FILE *expected = fopen(argv[3], "rb");
        assert(expected);
        for (unsigned i = 0; i < 4; i++) {
            GLint bytes = 0;
            glGetTexLevelParameteriv(GL_TEXTURE_2D, i, GL_TEXTURE_COMPRESSED_IMAGE_SIZE, &bytes);
            assert(bytes == ((1024*544) >> (i*2)));
            uint8_t *raw = malloc(2*bytes);
            assert(raw && fread(raw, 1, bytes, expected) == (size_t)bytes);
            glGetCompressedTexImage(GL_TEXTURE_2D, i, raw+bytes);
            assert(!memcmp(raw, raw+bytes, bytes));
            free(raw);
        }
        fclose(expected);
        glDeleteTextures(1, &tex);
        SDL_free(png);
    }
#endif
    const uint32_t waiting[SESSION_PLACES] = {0x80000000u | file}, empty[SESSION_PLACES] = {0};
    uint32_t inbox[2+2*SESSION_PLACES];
    unsigned passes = 0;
    Uint64 worst = 0, submit = 0, start = SDL_GetTicksNS();
    const bool paced = SDL_getenv("REND_GPU_60HZ") != NULL;
    pictures_follow(s, waiting);
#ifdef REND_BLOCKS
    if (argc == 4 && s->format) {
        // Before consuming anything, a large compressed page should fill
        // a frame, without exceeding the former two-strip byte budget.
        for (;;) {
            SDL_LockMutex(s->lock);
            const unsigned bytes = s->bytes, count = s->used;
            SDL_UnlockMutex(s->lock);
#ifdef REND_BAKED
            if (bytes == 739840) {
                assert(count > 2 && bytes <= 4*STRIP);
#else
            if (bytes >= STRIP) {
                assert(count > 2 && bytes <= 2*STRIP);
#endif
                break;
            }
            assert(SDL_GetTicksNS()-start < 10000000000ull);
            SDL_Delay(1);
        }
    }
#endif
    while (!pictures_arrivals(s, waiting, inbox)) {
        Uint64 before = SDL_GetTicksNS();
        if (!pictures_upload(s, error)) { fprintf(stderr,"%s\n", error); return 1; }
        Uint64 took = SDL_GetTicksNS()-before;
        submit += took;
        if (took > worst) worst = took;
        passes++;
        assert(before-start < 30000000000ull);
        if (!paced) SDL_DelayNS(100000);
        else if (took < 16666667) SDL_DelayNS(16666667-took);
    }
    glFinish();
    Uint64 elapsed = SDL_GetTicksNS()-start;
    const GLuint name = q.atlas[SESSION_FIRST];
    assert(name && glIsTexture(name));
    glActiveTexture(GL_TEXTURE0 + SESSION_FIRST + 2);
    GLint bound = 0;
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &bound);
    assert((GLuint)bound == name);
    FILE *reference = argc == 4 ? fopen(argv[3], "rb") : NULL;
    if (argc == 4) assert(reference);
    unsigned size = 0;
    GLint compressed = 0;
    for (unsigned i = 0; i < 4; i++) {
        GLint w, h, bytes;
        glGetTexLevelParameteriv(GL_TEXTURE_2D, i, GL_TEXTURE_WIDTH, &w);
        glGetTexLevelParameteriv(GL_TEXTURE_2D, i, GL_TEXTURE_HEIGHT, &h);
        glGetTexLevelParameteriv(GL_TEXTURE_2D, i, GL_TEXTURE_COMPRESSED, &compressed);
        assert(w > 0 && h > 0);
#ifdef REND_BLOCKS
        assert(!!compressed == !!(quads_blocks() && !((w<<i)%32 || (h<<i)%32)));
#else
        assert(!compressed);
#endif
        if (compressed) {
            glGetTexLevelParameteriv(GL_TEXTURE_2D, i, GL_TEXTURE_COMPRESSED_IMAGE_SIZE, &bytes);
            assert(bytes == w*h);
            if (reference) {
                uint8_t *actual = malloc(bytes), *expected = malloc(bytes);
                assert(actual && expected);
                glGetCompressedTexImage(GL_TEXTURE_2D, i, actual);
                assert(fread(expected, 1, bytes, reference) == (size_t)bytes);
                assert(memcmp(actual, expected, bytes) == 0);
                free(actual);
                free(expected);
            }
        } else bytes = w*h*4;
        size += (unsigned)bytes;
    }
    if (reference) {
        if (compressed) assert(fgetc(reference) == EOF);
        fclose(reference);
    }
    pictures_follow(s, empty);
    assert(!glIsTexture(name) && !q.atlas[SESSION_FIRST] && !pictures_arrivals(s, empty, inbox));
    assert(glGetError() == GL_NO_ERROR);
    printf("%s %u %u %.3f %.3f %.3f %u\n", compressed ? "blocks" : "plain", file, size,
           elapsed/1e6, submit/1e6, worst/1e6, passes);
    pictures_close(s);
    glDeleteTextures(1, &q.blank);
    glDeleteProgram(q.program);
    SDL_GL_DestroyContext(context);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}
