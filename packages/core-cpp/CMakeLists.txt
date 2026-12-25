set(DGB_CORE_SOURCES
  src/ad_blocker.cpp
  src/cookie_policy.cpp
  src/process_monitor.cpp
  src/storage_manager.cpp
  src/c_api.cpp
)

# Static library for C++ consumers (cef-engine, React Native JSI)
add_library(dgb_core_static STATIC ${DGB_CORE_SOURCES})
target_include_directories(dgb_core_static PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_features(dgb_core_static PUBLIC cxx_std_20)
target_compile_definitions(dgb_core_static PUBLIC DGB_STATIC=1)
set_target_properties(dgb_core_static PROPERTIES POSITION_INDEPENDENT_CODE ON)

# Shared library for FFI consumers (Bun desktop bun:ffi)
add_library(dgb_core SHARED ${DGB_CORE_SOURCES})
target_include_directories(dgb_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_features(dgb_core PUBLIC cxx_std_20)
target_compile_definitions(dgb_core PRIVATE DGB_BUILDING_SHARED=1)

if(WIN32)
  # Always emit dgb_core.dll (without lib prefix even under MinGW)
  set_target_properties(dgb_core PROPERTIES PREFIX "")
  target_link_libraries(dgb_core PRIVATE psapi)
  target_link_libraries(dgb_core_static PUBLIC psapi)
  if(MINGW)
    target_link_options(dgb_core PRIVATE -static-libgcc -static-libstdc++)
  endif()
endif()

if(MSVC)
  target_compile_options(dgb_core_static PRIVATE /W4)
  target_compile_options(dgb_core PRIVATE /W4)
else()
  target_compile_options(dgb_core_static PRIVATE -Wall -Wextra -Wpedantic)
  target_compile_options(dgb_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(DGB_BUILD_TESTS)
  add_executable(dgb_core_tests tests/core_tests.cpp)
  target_link_libraries(dgb_core_tests PRIVATE dgb_core_static)
endif()
