cmake_minimum_required(VERSION 3.20)
project(boss_host LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")

add_executable(boss-host
  main.cpp
  scope.cpp
  process.cpp
  pipe.cpp
)

target_compile_options(boss-host PRIVATE /utf-8)
target_compile_definitions(boss-host PRIVATE UNICODE _UNICODE _WIN32_WINNT=0x0A00)
target_link_libraries(boss-host PRIVATE advapi32 userenv shell32 ole32)
