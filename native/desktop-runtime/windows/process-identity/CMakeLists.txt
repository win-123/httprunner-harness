cmake_minimum_required(VERSION 3.24)
project(process_identity_helper LANGUAGES CXX)

if(NOT WIN32)
  message(FATAL_ERROR "The process identity helper is Windows-only.")
endif()

add_executable(process-identity-helper src/main.cpp)
target_compile_features(process-identity-helper PRIVATE cxx_std_17)
target_compile_definitions(process-identity-helper PRIVATE UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX)
if(MSVC)
  target_compile_options(process-identity-helper PRIVATE /W4 /WX /permissive- /sdl)
  target_link_options(process-identity-helper PRIVATE /guard:cf)
endif()
