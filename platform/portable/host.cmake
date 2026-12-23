# SDL provides the window, input, PNG and GL context. Rend draws its own packets.
set(SDL_INSTALL OFF)
set(SDL_TEST_LIBRARY OFF)
set(SDL_TESTS OFF)
set(SDL_EXAMPLES OFF)
set(SDL_GPU OFF)
set(SDL_VULKAN OFF)
set(SDL_RENDER OFF)
set(SDL_AUDIO OFF)
set(SDL_CAMERA OFF)
set(SDL_DIALOG OFF)
add_subdirectory("${SDL_SOURCE}" sdl EXCLUDE_FROM_ALL)
add_subdirectory("${CMAKE_CURRENT_LIST_DIR}/wamr" wamr)

set(REND_SOURCES ../desktop/main.c ../desktop/draw.c ../desktop/io.c ../desktop/frame.c
                 ../portable/interpreter.c)
