cmake_minimum_required(VERSION 3.22)
project(dgb_mobile_core LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(DGB_BUILD_TESTS OFF CACHE BOOL "" FORCE)

# Directly reuse the 5-platform C++20 core without duplicating any rules
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../../../packages/core-cpp ${CMAKE_CURRENT_BINARY_DIR}/core-cpp)

add_library(dgb_mobile_core SHARED
  ${CMAKE_CURRENT_SOURCE_DIR}/../cpp/dgb_jsi_binding.cpp
  ${CMAKE_CURRENT_SOURCE_DIR}/jni_bridge.cpp
)

target_link_libraries(dgb_mobile_core PRIVATE dgb_core_static log)
