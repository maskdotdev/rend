# The macOS player whose loop is Blood. tools/export/apple builds that library and supplies every setting.
cmake_minimum_required(VERSION 3.21)
project(RendPlayer LANGUAGES C CXX ASM OBJC)
if(NOT IS_ABSOLUTE "${REND_BUNDLE}" OR NOT EXISTS "${REND_BUNDLE}/cartridge.h")
    message(FATAL_ERROR "REND_BUNDLE must be an absolute folder with a cartridge.h, got '${REND_BUNDLE}'.")
endif()
if(NOT EXISTS "${REND_PLAYER_LIBRARY}")
    message(FATAL_ERROR "REND_PLAYER_LIBRARY must be the static library of player.run, got '${REND_PLAYER_LIBRARY}'.")
endif()

add_subdirectory(../../portable/wamr wamr)

add_executable(Player player.m window.m image.c ../../desktop/frame.c ../../desktop/draw.c ../../portable/interpreter.c)
target_compile_features(Player PRIVATE c_std_11)
target_compile_options(Player PRIVATE -Wall -Wextra -Werror $<$<COMPILE_LANGUAGE:OBJC>:-fobjc-arc>)
target_compile_definitions(Player PRIVATE REND_NATIVE=1 REND_PLAYER=1 REND_SPRITES=1 GL_SILENCE_DEPRECATION)
# A fresh staging path must not force a rebuild of every translation unit.
configure_file("${REND_BUNDLE}/cartridge.h" cartridge.h COPYONLY)
target_include_directories(Player PRIVATE .. ../../desktop "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(Player PRIVATE "${REND_PLAYER_LIBRARY}" rend_wamr "-framework Cocoa" "-framework OpenGL"
                      "-framework CoreFoundation" "-framework CoreGraphics" "-framework QuartzCore")
# The linker only warns about a library built for a newer macOS. The finished program would hide it.
target_link_options(Player PRIVATE -Wl,-dead_strip -Wl,-x -Wl,-fatal_warnings)
