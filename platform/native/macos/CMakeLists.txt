# The macOS players whose loop is Blood. tools/export/apple builds the libraries and supplies every setting.
cmake_minimum_required(VERSION 3.21)
project(RendPlayer LANGUAGES C CXX ASM OBJC)
if(NOT IS_ABSOLUTE "${REND_BUNDLE}" OR NOT EXISTS "${REND_BUNDLE}/cartridge.h")
    message(FATAL_ERROR "REND_BUNDLE must be an absolute folder with a cartridge.h, got '${REND_BUNDLE}'.")
endif()
if(NOT EXISTS "${REND_PLAYER_LIBRARY}")
    message(FATAL_ERROR "REND_PLAYER_LIBRARY must be the static library of player.run, got '${REND_PLAYER_LIBRARY}'.")
endif()

# The light player draws with a second Blood library instead of OpenGL.
if(REND_LIGHT)
    if(NOT EXISTS "${REND_RASTER_LIBRARY}")
        message(FATAL_ERROR "REND_RASTER_LIBRARY must be the static library of raster.draw, got '${REND_RASTER_LIBRARY}'.")
    endif()
    if(NOT REND_LIGHT_POOL_BYTES MATCHES "^[1-9][0-9]*$" OR REND_LIGHT_POOL_BYTES LESS_EQUAL 65536
       OR REND_LIGHT_POOL_BYTES GREATER 114688)
        message(FATAL_ERROR "Set REND_LIGHT_POOL_BYTES to 65537 through 114688 bytes.")
    endif()
    set(drawing light.m ../../desktop/frame.c)
    set(graphics "${REND_RASTER_LIBRARY}" "-framework IOSurface")
else()
    set(drawing image.c ../../desktop/frame.c ../../desktop/draw.c)
    set(graphics "-framework OpenGL")
endif()

add_subdirectory(../../portable/wamr wamr)

add_executable(Player player.m window.m ${drawing} ../../portable/interpreter.c)
target_link_libraries(Player PRIVATE "${REND_PLAYER_LIBRARY}" rend_wamr "-framework Cocoa" ${graphics}
                      "-framework CoreFoundation" "-framework CoreGraphics" "-framework QuartzCore")
set(programs Player)
if(REND_LIGHT)
    # Never shipped. tools/export/apple plays the game in it before packaging, so both share every setting below.
    add_executable(LightSmoke EXCLUDE_FROM_ALL ../../../tools/export/light-smoke.c ../../desktop/frame.c
                   ../../portable/interpreter.c)
    target_link_libraries(LightSmoke PRIVATE "${REND_RASTER_LIBRARY}" rend_wamr)
    list(APPEND programs LightSmoke)
endif()

# A fresh staging path must not force a rebuild of every translation unit.
configure_file("${REND_BUNDLE}/cartridge.h" cartridge.h COPYONLY)
foreach(program IN LISTS programs)
    target_compile_features(${program} PRIVATE c_std_11)
    target_compile_options(${program} PRIVATE -Wall -Wextra -Werror $<$<COMPILE_LANGUAGE:OBJC>:-fobjc-arc>)
    target_compile_definitions(${program} PRIVATE REND_NATIVE=1 REND_PLAYER=1 REND_SPRITES=1 GL_SILENCE_DEPRECATION
                               $<$<BOOL:${REND_LIGHT}>:REND_LIGHT=1>
                               $<$<BOOL:${REND_LIGHT}>:REND_LIGHT_POOL_BYTES=${REND_LIGHT_POOL_BYTES}>)
    target_include_directories(${program} PRIVATE .. ../../desktop "${CMAKE_CURRENT_BINARY_DIR}")
    # The linker only warns about a library built for a newer macOS. The finished program would hide it.
    target_link_options(${program} PRIVATE -Wl,-dead_strip -Wl,-x -Wl,-fatal_warnings)
endforeach()
