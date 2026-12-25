if(NOT DEFINED CEF_ROOT AND DEFINED ENV{CEF_ROOT})
  set(CEF_ROOT "$ENV{CEF_ROOT}")
endif()

if(NOT DEFINED CEF_ROOT)
  message(FATAL_ERROR "CEF_ROOT must point to a minimal or custom-built CEF distribution.")
endif()

file(TO_CMAKE_PATH "${CEF_ROOT}" CEF_ROOT)

if(CMAKE_SYSTEM_PROCESSOR MATCHES "arm64|aarch64|ARM64")
  set(PROJECT_ARCH "arm64")
else()
  set(PROJECT_ARCH "x86_64")
endif()

set(USE_SANDBOX OFF CACHE BOOL "Disable CEF sandbox for local builds" FORCE)
set(USE_ATL OFF CACHE BOOL "Disable optional ATL dependency on Windows" FORCE)

set(CMAKE_MODULE_PATH ${CMAKE_MODULE_PATH} "${CEF_ROOT}/cmake")
find_package(CEF REQUIRED)

# Build CEF C++ wrapper library
add_subdirectory(${CEF_LIBCEF_DLL_WRAPPER_PATH} libcef_dll_wrapper)

set(CEF_TARGET "DMMGameBrowser")
set(DGB_CEF_COMMON_SOURCES
  src/cef_flags.cpp
  src/cookie_io.cpp
  src/dgb_app.cpp
  src/dgb_client.cpp
  src/shell_window.cpp
)

# ==============================================================================
# macOS (.app bundle + 5 required CEF Helper bundles)
# ==============================================================================
if(OS_MAC)
  set(CEF_HELPER_TARGET "DMMGameBrowser_Helper")
  set(CEF_HELPER_OUTPUT_NAME "DMMGameBrowser Helper")

  set(DGB_CEF_SOURCES
    ${DGB_CEF_COMMON_SOURCES}
    src/window_ops_mac.mm
    src/main_mac.mm
  )

  set(EXECUTABLE_NAME "${CEF_TARGET}")
  set(PRODUCT_NAME "${CEF_TARGET}")
  configure_file(
    "${CMAKE_CURRENT_SOURCE_DIR}/resources/mac/Info.plist.in"
    "${CMAKE_CURRENT_BINARY_DIR}/Info.plist"
    @ONLY
  )

  add_executable(${CEF_TARGET} MACOSX_BUNDLE ${DGB_CEF_SOURCES})
  SET_EXECUTABLE_TARGET_PROPERTIES(${CEF_TARGET})
  add_dependencies(${CEF_TARGET} libcef_dll_wrapper dgb_core_static)
  target_include_directories(${CEF_TARGET} PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CEF_ROOT}
  )
  target_link_libraries(${CEF_TARGET} PRIVATE
    libcef_dll_wrapper
    dgb_core_static
    ${CEF_STANDARD_LIBS}
  )
  set_target_properties(${CEF_TARGET} PROPERTIES
    MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_BINARY_DIR}/Info.plist"
  )

  set(CEF_APP "${CMAKE_CURRENT_BINARY_DIR}/${CEF_TARGET}.app")
  set(CEF_FRAMEWORK_SRC "${CEF_BINARY_DIR_RELEASE}/Chromium Embedded Framework.framework")
  set(CEF_FRAMEWORK_DST "${CEF_APP}/Contents/Frameworks/Chromium Embedded Framework.framework")

  add_custom_command(
    TARGET ${CEF_TARGET}
    POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CEF_APP}/Contents/Frameworks"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CEF_APP}/Contents/Resources"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
      "${CMAKE_CURRENT_SOURCE_DIR}/resources/mac/AppIcon.icns"
      "${CEF_APP}/Contents/Resources/AppIcon.icns"
    COMMAND ${CMAKE_COMMAND} -E rm -rf "${CEF_FRAMEWORK_DST}"
    COMMAND cp -a "${CEF_FRAMEWORK_SRC}" "${CEF_FRAMEWORK_DST}"
    VERBATIM
  )

  foreach(_suffix_list ${CEF_HELPER_APP_SUFFIXES})
    string(REPLACE ":" ";" _suffix_list ${_suffix_list})
    list(GET _suffix_list 0 _name_suffix)
    list(GET _suffix_list 1 _target_suffix)
    list(GET _suffix_list 2 _plist_suffix)

    set(_helper_target "${CEF_HELPER_TARGET}${_target_suffix}")
    set(_helper_output_name "${CEF_HELPER_OUTPUT_NAME}${_name_suffix}")

    set(EXECUTABLE_NAME "${_helper_output_name}")
    set(PRODUCT_NAME "${_helper_output_name}")
    set(HELPER_PLIST_SUFFIX "${_plist_suffix}")
    configure_file(
      "${CMAKE_CURRENT_SOURCE_DIR}/resources/mac/Helper-Info.plist.in"
      "${CMAKE_CURRENT_BINARY_DIR}/Helper-Info${_target_suffix}.plist"
      @ONLY
    )

    add_executable(${_helper_target} MACOSX_BUNDLE src/helper_mac.cpp)
    SET_EXECUTABLE_TARGET_PROPERTIES(${_helper_target})
    add_dependencies(${_helper_target} libcef_dll_wrapper)
    target_include_directories(${_helper_target} PRIVATE ${CEF_ROOT})
    target_link_libraries(${_helper_target} PRIVATE
      libcef_dll_wrapper
      ${CEF_STANDARD_LIBS}
    )
    set_target_properties(${_helper_target} PROPERTIES
      MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_BINARY_DIR}/Helper-Info${_target_suffix}.plist"
      OUTPUT_NAME "${_helper_output_name}"
    )

    add_dependencies(${CEF_TARGET} ${_helper_target})
    add_custom_command(
      TARGET ${CEF_TARGET}
      POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E rm -rf "${CEF_APP}/Contents/Frameworks/${_helper_output_name}.app"
      COMMAND cp -a "${CMAKE_CURRENT_BINARY_DIR}/${_helper_output_name}.app" "${CEF_APP}/Contents/Frameworks/${_helper_output_name}.app"
      VERBATIM
    )
  endforeach()
endif()

# ==============================================================================
# Windows (single DMMGameBrowser.exe + co-located libcef.dll & Resources)
# ==============================================================================
if(OS_WINDOWS)
  SET_CEF_TARGET_OUT_DIR()

  add_executable(${CEF_TARGET} WIN32
    ${DGB_CEF_COMMON_SOURCES}
    src/window_ops_win_linux.cpp
    src/main_win.cpp
    resources/win/DMMGameBrowser.rc
  )
  SET_EXECUTABLE_TARGET_PROPERTIES(${CEF_TARGET})
  add_dependencies(${CEF_TARGET} libcef_dll_wrapper dgb_core_static)
  target_include_directories(${CEF_TARGET} PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CEF_ROOT}
  )
  target_link_libraries(${CEF_TARGET} PRIVATE
    "${CEF_LIB_RELEASE}"
    libcef_dll_wrapper
    dgb_core_static
    shell32.lib
    ${CEF_STANDARD_LIBS}
  )

  COPY_FILES("${CEF_TARGET}" "${CEF_BINARY_FILES}" "${CEF_BINARY_DIR_RELEASE}" "${CEF_TARGET_OUT_DIR}")
  COPY_FILES("${CEF_TARGET}" "${CEF_RESOURCE_FILES}" "${CEF_RESOURCE_DIR}" "${CEF_TARGET_OUT_DIR}")
  ADD_WINDOWS_MANIFEST("${CMAKE_CURRENT_SOURCE_DIR}/resources/win" "${CEF_TARGET}" "exe")
endif()

# ==============================================================================
# Linux (single DMMGameBrowser binary + $ORIGIN RPATH + libcef.so & Resources)
# ==============================================================================
if(OS_LINUX)
  SET_CEF_TARGET_OUT_DIR()

  add_executable(${CEF_TARGET}
    ${DGB_CEF_COMMON_SOURCES}
    src/window_ops_win_linux.cpp
    src/main_linux.cpp
  )
  SET_EXECUTABLE_TARGET_PROPERTIES(${CEF_TARGET})
  add_dependencies(${CEF_TARGET} libcef_dll_wrapper dgb_core_static)
  target_include_directories(${CEF_TARGET} PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CEF_ROOT}
  )
  target_link_libraries(${CEF_TARGET} PRIVATE
    "${CEF_LIB_RELEASE}"
    libcef_dll_wrapper
    dgb_core_static
    ${CEF_STANDARD_LIBS}
  )
  set_target_properties(${CEF_TARGET} PROPERTIES
    INSTALL_RPATH "$ORIGIN"
    BUILD_WITH_INSTALL_RPATH TRUE
  )

  COPY_FILES("${CEF_TARGET}" "${CEF_BINARY_FILES}" "${CEF_BINARY_DIR_RELEASE}" "${CEF_TARGET_OUT_DIR}")
  COPY_FILES("${CEF_TARGET}" "${CEF_RESOURCE_FILES}" "${CEF_RESOURCE_DIR}" "${CEF_TARGET_OUT_DIR}")
endif()
