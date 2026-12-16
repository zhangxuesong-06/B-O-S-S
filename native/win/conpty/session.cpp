// B-O-S-S ConPTY 辅助进程（前后端架构 Task 7）。
//
// 用法：boss-conpty.exe --cols <N> --rows <N> -- <program> [args...]
//
// 它在 Windows 伪控制台（ConPTY）里启动子进程，并提供按行 JSON 的 stdio 协议：
//   stdin（Node → 辅助进程）：
//     {"type":"input","data":"<base64 字节>"}
//     {"type":"resize","columns":N,"rows":N}
//     {"type":"stop"}
//   stdout（辅助进程 → Node）：
//     {"type":"output","data":"<base64 原始输出字节>"}
//     {"type":"exit","code":N}
//
// 只做进程/控制台承载与字节转发，不解析终端画面——屏幕缓冲由 Node 侧的
// src/terminal/screen.ts 维护。stdin/stdout 使用二进制模式，避免 CRLF 改写。

#include <windows.h>

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <io.h>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

namespace {

std::string Base64Encode(const unsigned char* data, size_t len) {
  static const char* table =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  size_t i = 0;
  while (i + 2 < len) {
    unsigned int v = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    out.push_back(table[(v >> 18) & 63]);
    out.push_back(table[(v >> 12) & 63]);
    out.push_back(table[(v >> 6) & 63]);
    out.push_back(table[v & 63]);
    i += 3;
  }
  if (i < len) {
    unsigned int v = data[i] << 16;
    if (i + 1 < len) v |= data[i + 1] << 8;
    out.push_back(table[(v >> 18) & 63]);
    out.push_back(table[(v >> 12) & 63]);
    out.push_back(i + 1 < len ? table[(v >> 6) & 63] : '=');
    out.push_back('=');
  }
  return out;
}

int Base64Value(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

std::vector<unsigned char> Base64Decode(const std::string& in) {
  std::vector<unsigned char> out;
  int buffer = 0;
  int bits = 0;
  for (unsigned char c : in) {
    int v = Base64Value(c);
    if (v < 0) continue;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<unsigned char>((buffer >> bits) & 0xFF));
    }
  }
  return out;
}

void WriteStdout(const std::string& line) {
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fflush(stdout);
}

std::wstring QuoteArg(const std::wstring& arg) {
  if (arg.empty()) return L"\"\"";
  bool need = arg.find_first_of(L" \t\n\v\"") != std::wstring::npos;
  if (!need) return arg;
  std::wstring out = L"\"";
  for (size_t i = 0; i < arg.size(); ++i) {
    size_t backslashes = 0;
    while (i < arg.size() && arg[i] == L'\\') {
      ++backslashes;
      ++i;
    }
    if (i == arg.size()) {
      out.append(backslashes * 2, L'\\');
      break;
    }
    if (arg[i] == L'"') {
      out.append(backslashes * 2 + 1, L'\\');
      out.push_back(L'"');
    } else {
      out.append(backslashes, L'\\');
      out.push_back(arg[i]);
    }
  }
  out.push_back(L'"');
  return out;
}

std::wstring BuildCommandLine(int argc, wchar_t** argv, int start) {
  std::wstring line;
  for (int i = start; i < argc; ++i) {
    if (!line.empty()) line.push_back(L' ');
    line += QuoteArg(argv[i]);
  }
  return line;
}

// 极简 JSON 字段读取：协议由本程序与 Node 两端独占，字符串值都是 base64
// 或 ASCII，不需要通用 JSON 解析器。
std::string StringField(const std::string& line, const std::string& key) {
  const std::string pattern = "\"" + key + "\":\"";
  size_t start = line.find(pattern);
  if (start == std::string::npos) return std::string();
  start += pattern.size();
  size_t end = line.find('"', start);
  if (end == std::string::npos) return std::string();
  return line.substr(start, end - start);
}

int IntField(const std::string& line, const std::string& key, int fallback) {
  const std::string pattern = "\"" + key + "\":";
  size_t start = line.find(pattern);
  if (start == std::string::npos) return fallback;
  start += pattern.size();
  int value = 0;
  bool any = false;
  while (start < line.size() && line[start] >= '0' && line[start] <= '9') {
    value = value * 10 + (line[start] - '0');
    ++start;
    any = true;
  }
  return any ? value : fallback;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);

  int columns = 80;
  int rows = 24;
  int commandStart = -1;
  for (int i = 1; i < argc; ++i) {
    if (wcscmp(argv[i], L"--cols") == 0 && i + 1 < argc) {
      columns = _wtoi(argv[++i]);
    } else if (wcscmp(argv[i], L"--rows") == 0 && i + 1 < argc) {
      rows = _wtoi(argv[++i]);
    } else if (wcscmp(argv[i], L"--") == 0) {
      commandStart = i + 1;
      break;
    }
  }
  if (commandStart < 0 || commandStart >= argc) {
    std::fprintf(stderr, "usage: boss-conpty --cols N --rows N -- <program> [args...]\n");
    return 2;
  }
  if (columns < 1) columns = 80;
  if (rows < 1) rows = 24;

  HANDLE inRead = nullptr;
  HANDLE inWrite = nullptr;
  HANDLE outRead = nullptr;
  HANDLE outWrite = nullptr;
  if (!CreatePipe(&inRead, &inWrite, nullptr, 0) ||
      !CreatePipe(&outRead, &outWrite, nullptr, 0)) {
    std::fprintf(stderr, "CreatePipe failed: %lu\n", GetLastError());
    return 3;
  }
  // 只有伪控制台需要的两端交给 CreatePseudoConsole；辅助进程这一端不继承。
  SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);

  HPCON hPC = nullptr;
  HRESULT hr = CreatePseudoConsole(
      COORD{static_cast<SHORT>(columns), static_cast<SHORT>(rows)},
      inRead, outWrite, 0, &hPC);
  if (FAILED(hr)) {
    std::fprintf(stderr, "CreatePseudoConsole failed: 0x%lx\n", static_cast<unsigned long>(hr));
    return 4;
  }
  CloseHandle(inRead);
  CloseHandle(outWrite);

  std::wstring command = BuildCommandLine(argc, argv, commandStart);
  std::vector<wchar_t> commandBuffer(command.begin(), command.end());
  commandBuffer.push_back(L'\0');

  SIZE_T attrSize = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
  std::vector<BYTE> attrBuffer(attrSize);
  LPPROC_THREAD_ATTRIBUTE_LIST attrList =
      reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attrBuffer.data());
  if (!InitializeProcThreadAttributeList(attrList, 1, 0, &attrSize)) {
    std::fprintf(stderr, "InitializeProcThreadAttributeList failed: %lu\n", GetLastError());
    return 5;
  }
  if (!UpdateProcThreadAttribute(
          attrList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hPC, sizeof(HPCON),
          nullptr, nullptr)) {
    std::fprintf(stderr, "UpdateProcThreadAttribute failed: %lu\n", GetLastError());
    return 6;
  }

  STARTUPINFOEXW startup{};
  startup.StartupInfo.cb = sizeof(startup);
  // 不把辅助进程自己的 stdio 管道继承给子进程：STARTF_USESTDHANDLES + 空句柄
  // 让伪控制台接管子进程的标准输入输出，子进程的输出只走 ConPTY 的 out 管道，
  // 不会旁路到辅助进程的 stdout 破坏 JSON 行协议。
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = nullptr;
  startup.StartupInfo.hStdOutput = nullptr;
  startup.StartupInfo.hStdError = nullptr;
  startup.lpAttributeList = attrList;
  PROCESS_INFORMATION process{};
  BOOL created = CreateProcessW(
      nullptr, commandBuffer.data(), nullptr, nullptr, FALSE,
      EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr,
      &startup.StartupInfo, &process);
  DeleteProcThreadAttributeList(attrList);
  if (!created) {
    std::fprintf(stderr, "CreateProcessW failed: %lu\n", GetLastError());
    ClosePseudoConsole(hPC);
    return 7;
  }
  CloseHandle(process.hThread);

  std::atomic<bool> readerDone{false};
  std::thread reader([&]() {
    std::vector<char> buffer(8192);
    DWORD read = 0;
    while (ReadFile(outRead, buffer.data(), static_cast<DWORD>(buffer.size()), &read, nullptr) &&
           read > 0) {
      std::string line = "{\"type\":\"output\",\"data\":\"";
      line += Base64Encode(reinterpret_cast<const unsigned char*>(buffer.data()), read);
      line += "\"}\n";
      WriteStdout(line);
    }
    readerDone = true;
  });

  std::thread watcher([&]() {
    WaitForSingleObject(process.hProcess, INFINITE);
    DWORD code = 0;
    GetExitCodeProcess(process.hProcess, &code);
    ClosePseudoConsole(hPC);
    if (reader.joinable()) reader.join();
    std::string line = "{\"type\":\"exit\",\"code\":" + std::to_string(static_cast<unsigned long>(code)) + "}\n";
    WriteStdout(line);
    ExitProcess(0);
  });
  watcher.detach();

  std::string line;
  while (std::getline(std::cin, line)) {
    if (line.find("\"type\":\"input\"") != std::string::npos) {
      std::vector<unsigned char> bytes = Base64Decode(StringField(line, "data"));
      DWORD written = 0;
      if (!bytes.empty()) {
        WriteFile(inWrite, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
      }
    } else if (line.find("\"type\":\"resize\"") != std::string::npos) {
      int cols = IntField(line, "columns", columns);
      int rws = IntField(line, "rows", rows);
      if (cols > 0 && rws > 0) {
        columns = cols;
        rows = rws;
        HRESULT resizeHr = ResizePseudoConsole(hPC, COORD{static_cast<SHORT>(cols), static_cast<SHORT>(rws)});
        if (FAILED(resizeHr)) {
          std::fprintf(stderr, "ResizePseudoConsole failed: 0x%lx\n", static_cast<unsigned long>(resizeHr));
        }
      }
    } else if (line.find("\"type\":\"stop\"") != std::string::npos) {
      TerminateProcess(process.hProcess, 1);
      break;
    }
  }
  // stdin 关闭（Node 退出/被杀）：一并结束子进程，避免留下孤儿。
  TerminateProcess(process.hProcess, 1);
  WaitForSingleObject(process.hProcess, 3000);
  return 0;
}
