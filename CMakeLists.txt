cmake_minimum_required(VERSION 3.22)
project(DMMGameBrowser VERSION 0.1.0 LANGUAGES C CXX)

if(APPLE)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "13.0" CACHE STRING "Minimum macOS deployment version")
  enable_language(OBJCXX)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(DGB_BUILD_TESTS "Build C++ unit tests" ON)
option(DGB_BUILD_CEF_ENGINE "Build desktop CEF Alloy engine (requires CEF_ROOT)" OFF)

# Match CEF's default static CRT (/MT) on Windows MSVC so dgb_core_static links cleanly with libcef_dll_wrapper
if(MSVC AND DGB_BUILD_CEF_ENGINE)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

# 5-platform shared C++20 core (zero heavy network/TLS dependencies)
add_subdirectory(packages/core-cpp)

# Desktop CEF Alloy engine (Windows / macOS / Linux)
if(DGB_BUILD_CEF_ENGINE)
  add_subdirectory(packages/cef-engine)
endif()

if(DGB_BUILD_TESTS)
  enable_testing()
  add_test(NAME dgb_core_tests COMMAND dgb_core_tests)
endif()
