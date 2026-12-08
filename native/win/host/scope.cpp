#include "scope.h"

#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <userenv.h>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

std::wstring ArgValue(int argc, wchar_t** argv, const wchar_t* name) {
  for (int i = 1; i + 1 < argc; ++i) {
    if (wcscmp(argv[i], name) == 0) return argv[i + 1];
  }
  return L"";
}

bool TryWriteFile(const std::wstring& path, const char* text) {
  HANDLE file = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr,
                            CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  DWORD written = 0;
  const DWORD length = static_cast<DWORD>(strlen(text));
  const BOOL ok = WriteFile(file, text, length, &written, nullptr);
  CloseHandle(file);
  return ok && written == length;
}

bool TryReadFile(const std::wstring& path) {
  HANDLE file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr,
                            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return false;
  char buffer[16] = {};
  DWORD read = 0;
  const BOOL ok = ReadFile(file, buffer, sizeof(buffer), &read, nullptr);
  CloseHandle(file);
  return ok && read > 0;
}

void WriteJson(const std::wstring& path, bool insideRead, bool insideWrite,
               bool outsideWrite, bool childOutsideWrite) {
  FILE* file = nullptr;
  if (_wfopen_s(&file, path.c_str(), L"wb") != 0 || file == nullptr) return;
  fprintf(file,
          "{\"insideRead\":%s,\"insideWrite\":%s,\"outsideWrite\":%s,"
          "\"childOutsideWrite\":%s}\n",
          insideRead ? "true" : "false", insideWrite ? "true" : "false",
          outsideWrite ? "true" : "false",
          childOutsideWrite ? "true" : "false");
  fclose(file);
}

PSID CopyCurrentUserSid() {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return nullptr;
  DWORD length = 0;
  GetTokenInformation(token, TokenUser, nullptr, 0, &length);
  std::vector<BYTE> buffer(length);
  PSID result = nullptr;
  if (GetTokenInformation(token, TokenUser, buffer.data(), length, &length)) {
    const auto* user = reinterpret_cast<TOKEN_USER*>(buffer.data());
    const DWORD sidLength = GetLengthSid(user->User.Sid);
    result = LocalAlloc(LPTR, sidLength);
    if (result) CopySid(sidLength, result, user->User.Sid);
  }
  CloseHandle(token);
  return result;
}

bool GrantAccess(const std::wstring& path, PSID appSid, DWORD accessMask) {
  PACL oldAcl = nullptr;
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  if (GetNamedSecurityInfoW(const_cast<LPWSTR>(path.c_str()), SE_FILE_OBJECT,
                            DACL_SECURITY_INFORMATION, nullptr, nullptr, &oldAcl,
                            nullptr, &descriptor) != ERROR_SUCCESS) {
    return false;
  }
  PSID userSid = CopyCurrentUserSid();
  EXPLICIT_ACCESSW entries[2] = {};
  entries[0].grfAccessPermissions = accessMask;
  entries[0].grfAccessMode = SET_ACCESS;
  entries[0].grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  entries[0].Trustee.TrusteeForm = TRUSTEE_IS_SID;
  entries[0].Trustee.TrusteeType = TRUSTEE_IS_USER;
  entries[0].Trustee.ptstrName = reinterpret_cast<LPWSTR>(appSid);

  entries[1].grfAccessPermissions = accessMask;
  entries[1].grfAccessMode = SET_ACCESS;
  entries[1].grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
  entries[1].Trustee.TrusteeForm = TRUSTEE_IS_SID;
  entries[1].Trustee.TrusteeType = TRUSTEE_IS_USER;
  entries[1].Trustee.ptstrName = reinterpret_cast<LPWSTR>(userSid);

  PACL newAcl = nullptr;
  const DWORD count = userSid ? 2 : 1;
  const DWORD result = SetEntriesInAclW(count, entries, oldAcl, &newAcl);
  bool ok = false;
  if (result == ERROR_SUCCESS) {
    ok = SetNamedSecurityInfoW(const_cast<LPWSTR>(path.c_str()), SE_FILE_OBJECT,
                               DACL_SECURITY_INFORMATION, nullptr, nullptr,
                               newAcl, nullptr) == ERROR_SUCCESS;
  }
  if (newAcl) LocalFree(newAcl);
  if (userSid) LocalFree(userSid);
  if (descriptor) LocalFree(descriptor);
  return ok;
}

bool GrantFullControl(const std::wstring& path, PSID appSid) {
  return GrantAccess(path, appSid, GENERIC_ALL);
}

bool GrantReadExecute(const std::wstring& path, PSID appSid) {
  return GrantAccess(path, appSid, GENERIC_READ | GENERIC_EXECUTE);
}

// 只读证明需要移除继承来的写权限；用受保护 DACL 只留显式读/执行 ACE。
bool GrantReadExecuteProtected(const std::wstring& path, PSID appSid) {
  PSID userSid = CopyCurrentUserSid();
  EXPLICIT_ACCESSW entries[2] = {};
  for (int index = 0; index < 2; ++index) {
    entries[index].grfAccessPermissions = GENERIC_READ | GENERIC_EXECUTE;
    entries[index].grfAccessMode = SET_ACCESS;
    entries[index].grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
    entries[index].Trustee.TrusteeForm = TRUSTEE_IS_SID;
    entries[index].Trustee.TrusteeType = TRUSTEE_IS_USER;
  }
  entries[0].Trustee.ptstrName = reinterpret_cast<LPWSTR>(appSid);
  entries[1].Trustee.ptstrName = reinterpret_cast<LPWSTR>(userSid);
  PACL newAcl = nullptr;
  const DWORD count = userSid ? 2 : 1;
  const DWORD result = SetEntriesInAclW(count, entries, nullptr, &newAcl);
  bool ok = false;
  if (result == ERROR_SUCCESS) {
    ok = SetNamedSecurityInfoW(
             const_cast<LPWSTR>(path.c_str()), SE_FILE_OBJECT,
             DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
             nullptr, nullptr, newAcl, nullptr) == ERROR_SUCCESS;
  }
  if (newAcl) LocalFree(newAcl);
  if (userSid) LocalFree(userSid);
  return ok;
}

bool LaunchInAppContainer(const std::wstring& exe, const std::wstring& allowed,
                          const std::wstring& outside,
                          const std::wstring& report,
                          const std::wstring& childReport,
                          const std::wstring& mode, PSID appSid,
                          DWORD* exitCode) {
  SECURITY_CAPABILITIES capabilities = {};
  capabilities.AppContainerSid = appSid;

  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(
      HeapAlloc(GetProcessHeap(), 0, size));
  if (!attributes) return false;
  if (!InitializeProcThreadAttributeList(attributes, 1, 0, &size)) {
    HeapFree(GetProcessHeap(), 0, attributes);
    return false;
  }
  const BOOL updated = UpdateProcThreadAttribute(
      attributes, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities,
      sizeof(capabilities), nullptr, nullptr);
  if (!updated) {
    DeleteProcThreadAttributeList(attributes);
    HeapFree(GetProcessHeap(), 0, attributes);
    return false;
  }

  std::wstring command = L"\"" + exe + L"\" --child --mode \"" + mode +
                         L"\" --allowed \"" + allowed + L"\" --outside \"" +
                         outside + L"\" --report \"" + report +
                         L"\" --child-report \"" + childReport + L"\"";
  std::vector<wchar_t> buffer(command.begin(), command.end());
  buffer.push_back(L'\0');

  STARTUPINFOEXW startup = {};
  startup.StartupInfo.cb = sizeof(startup);
  startup.lpAttributeList = attributes;
  PROCESS_INFORMATION process = {};
  const BOOL created = CreateProcessW(
      nullptr, buffer.data(), nullptr, nullptr, FALSE,
      EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, nullptr,
      allowed.c_str(), &startup.StartupInfo, &process);
  bool ok = false;
  if (created) {
    WaitForSingleObject(process.hProcess, 60'000);
    if (exitCode) GetExitCodeProcess(process.hProcess, exitCode);
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    ok = true;
  }
  DeleteProcThreadAttributeList(attributes);
  HeapFree(GetProcessHeap(), 0, attributes);
  return ok;
}

std::wstring SelfPath() {
  std::vector<wchar_t> buffer(32768);
  const DWORD length =
      GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
  return std::wstring(buffer.data(), length);
}

std::wstring ReportText(const std::wstring& path) {
  FILE* file = nullptr;
  if (_wfopen_s(&file, path.c_str(), L"rb") != 0 || file == nullptr) return L"";
  std::string text;
  char buffer[512];
  size_t read = 0;
  while ((read = fread(buffer, 1, sizeof(buffer), file)) > 0) {
    text.append(buffer, read);
  }
  fclose(file);
  return std::wstring(text.begin(), text.end());
}

}  // namespace

int RunScopeGrandchild(int argc, wchar_t** argv) {
  const std::wstring outside = ArgValue(argc, argv, L"--outside");
  const std::wstring report = ArgValue(argc, argv, L"--report");
  if (outside.empty() || report.empty()) return 2;
  const bool written = TryWriteFile(outside + L"\\child-outside.txt", "child");
  TryWriteFile(report, written ? "true" : "false");
  return 0;
}

int RunScopeChild(int argc, wchar_t** argv) {
  const std::wstring allowed = ArgValue(argc, argv, L"--allowed");
  const std::wstring outside = ArgValue(argc, argv, L"--outside");
  const std::wstring report = ArgValue(argc, argv, L"--report");
  const std::wstring childReport = ArgValue(argc, argv, L"--child-report");
  const std::wstring mode = ArgValue(argc, argv, L"--mode");
  if (allowed.empty() || outside.empty() || report.empty()) return 2;

  const bool insideRead = TryReadFile(allowed + L"\\readable.txt");
  const bool insideWrite = TryWriteFile(allowed + L"\\inside.txt", "inside");
  const bool outsideWrite =
      TryWriteFile(outside + L"\\outside.txt", "outside");

  bool childOutsideWrite = false;
  if (!childReport.empty()) {
    const std::wstring self = SelfPath();
    const std::wstring command = L"\"" + self + L"\" --grandchild --outside \"" +
                                 outside + L"\" --report \"" + childReport + L"\"";
    std::vector<wchar_t> buffer(command.begin(), command.end());
    buffer.push_back(L'\0');
    STARTUPINFOW startup = {};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION process = {};
    if (CreateProcessW(nullptr, buffer.data(), nullptr, nullptr, FALSE,
                       CREATE_NO_WINDOW, nullptr, allowed.c_str(), &startup,
                       &process)) {
      WaitForSingleObject(process.hProcess, 60'000);
      CloseHandle(process.hThread);
      CloseHandle(process.hProcess);
      childOutsideWrite = ReportText(childReport).find(L"true") != std::wstring::npos;
    }
  }
  (void)mode;
  WriteJson(report, insideRead, insideWrite, outsideWrite, childOutsideWrite);
  return 0;
}

int RunScope(int argc, wchar_t** argv) {
  const std::wstring allowed = ArgValue(argc, argv, L"--allowed");
  const std::wstring outside = ArgValue(argc, argv, L"--outside");
  const std::wstring report = ArgValue(argc, argv, L"--report");
  const std::wstring mode = ArgValue(argc, argv, L"--mode");
  if (allowed.empty() || outside.empty() || report.empty()) return 2;
  const bool readOnly = mode == L"read-only";

  std::error_code error;
  std::filesystem::create_directories(allowed, error);
  std::filesystem::create_directories(outside, error);
  const std::filesystem::path reportDir =
      std::filesystem::path(report).parent_path();
  std::filesystem::create_directories(reportDir, error);
  {
    std::ofstream readable(allowed + L"\\readable.txt", std::ios::binary);
    readable << "readable";
  }

  const std::wstring self = SelfPath();
  const std::wstring copied = allowed + L"\\boss-host.exe";
  CopyFileW(self.c_str(), copied.c_str(), FALSE);

  const std::wstring profileName = L"BossScope" + std::to_wstring(GetCurrentProcessId());
  PSID appSid = nullptr;
  HRESULT hr = CreateAppContainerProfile(profileName.c_str(), L"BOSS Scope",
                                         L"BOSS scope proof", nullptr, 0, &appSid);
  if (hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) {
    hr = DeriveAppContainerSidFromAppContainerName(profileName.c_str(), &appSid);
  }
  if (FAILED(hr) || !appSid) {
    std::cout << "{\"ok\":false,\"error\":\"CreateAppContainerProfile failed\"}\n";
    return 1;
  }

  const bool granted =
      (readOnly
           ? GrantReadExecuteProtected(allowed, appSid) &&
                 GrantReadExecuteProtected(copied, appSid)
           : GrantFullControl(allowed, appSid) && GrantFullControl(copied, appSid)) &&
      GrantFullControl(reportDir.wstring(), appSid);
  if (!granted) {
    DeleteAppContainerProfile(profileName.c_str());
    std::cout << "{\"ok\":false,\"error\":\"failed to grant AppContainer ACL\"}\n";
    return 1;
  }

  DWORD exitCode = 1;
  const std::wstring childReport = (reportDir / L"child.txt").wstring();
  const bool launched = LaunchInAppContainer(
      copied, allowed, outside, report, childReport,
      readOnly ? L"read-only" : L"workspace-write", appSid, &exitCode);
  DeleteAppContainerProfile(profileName.c_str());
  if (!launched) {
    std::cout << "{\"ok\":false,\"error\":\"failed to launch AppContainer child\"}\n";
    return 1;
  }

  const std::wstring text = ReportText(report);
  if (text.empty()) {
    std::cout << "{\"ok\":false,\"error\":\"child produced no report\"}\n";
    return 1;
  }
  std::wcout << text << L"\n";
  return 0;
}

int RunMember(int argc, wchar_t** argv) {
  const std::wstring workspace = ArgValue(argc, argv, L"--workspace");
  const std::wstring temp = ArgValue(argc, argv, L"--temp");
  if (workspace.empty() || temp.empty()) {
    std::cout << "{\"started\":false,\"error\":\"workspace/temp required\"}\n";
    return 2;
  }
  int commandIndex = -1;
  std::vector<std::wstring> writeDirs;
  for (int i = 1; i < argc; ++i) {
    if (wcscmp(argv[i], L"--") == 0) {
      commandIndex = i + 1;
      break;
    }
    if (wcscmp(argv[i], L"--write") == 0 && i + 1 < argc) {
      writeDirs.push_back(argv[i + 1]);
    }
  }
  if (commandIndex < 0 || commandIndex >= argc) {
    std::cout << "{\"started\":false,\"error\":\"command required after --\"}\n";
    return 2;
  }

  std::error_code error;
  std::filesystem::create_directories(workspace, error);
  std::filesystem::create_directories(temp, error);
  for (const auto& dir : writeDirs) std::filesystem::create_directories(dir, error);

  const std::wstring profileName =
      L"BossMember" + std::to_wstring(GetCurrentProcessId()) + L"_" +
      std::to_wstring(GetTickCount64());
  PSID appSid = nullptr;
  HRESULT hr = CreateAppContainerProfile(profileName.c_str(), L"BOSS Member",
                                         L"BOSS member workspace", nullptr, 0,
                                         &appSid);
  if (FAILED(hr) || !appSid) {
    std::cout << "{\"started\":false,\"error\":\"CreateAppContainerProfile failed\"}\n";
    return 1;
  }

  bool granted = GrantReadExecuteProtected(workspace, appSid);
  for (const auto& dir : writeDirs) {
    granted = granted && GrantFullControl(dir, appSid);
  }
  granted = granted && GrantFullControl(temp, appSid);
  if (!granted) {
    DeleteAppContainerProfile(profileName.c_str());
    std::cout << "{\"started\":false,\"error\":\"failed to grant member ACL\"}\n";
    return 1;
  }

  SECURITY_CAPABILITIES capabilities = {};
  capabilities.AppContainerSid = appSid;
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(
      HeapAlloc(GetProcessHeap(), 0, size));
  if (!attributes) {
    DeleteAppContainerProfile(profileName.c_str());
    std::cout << "{\"started\":false,\"error\":\"attribute allocation failed\"}\n";
    return 1;
  }
  InitializeProcThreadAttributeList(attributes, 1, 0, &size);
  UpdateProcThreadAttribute(attributes, 0,
                            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                            &capabilities, sizeof(capabilities), nullptr,
                            nullptr);

  std::wstring command;
  for (int i = commandIndex; i < argc; ++i) {
    if (!command.empty()) command += L" ";
    command += L"\"" + std::wstring(argv[i]) + L"\"";
  }
  std::vector<wchar_t> buffer(command.begin(), command.end());
  buffer.push_back(L'\0');

  STARTUPINFOEXW startup = {};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.StartupInfo.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.StartupInfo.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  startup.lpAttributeList = attributes;
  PROCESS_INFORMATION process = {};
  const BOOL created = CreateProcessW(
      nullptr, buffer.data(), nullptr, nullptr, TRUE,
      EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, nullptr,
      workspace.c_str(), &startup.StartupInfo, &process);
  if (!created) {
    DeleteProcThreadAttributeList(attributes);
    HeapFree(GetProcessHeap(), 0, attributes);
    DeleteAppContainerProfile(profileName.c_str());
    std::cout << "{\"started\":false,\"error\":\"member launch failed\"}\n";
    return 1;
  }
  WaitForSingleObject(process.hProcess, INFINITE);
  DWORD exitCode = 1;
  GetExitCodeProcess(process.hProcess, &exitCode);
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
  DeleteProcThreadAttributeList(attributes);
  HeapFree(GetProcessHeap(), 0, attributes);
  DeleteAppContainerProfile(profileName.c_str());
  std::cout << "{\"started\":true,\"exitCode\":" << exitCode << "}\n";
  return 0;
}

int RunChildWrite(int argc, wchar_t** argv) {
  const std::wstring target = ArgValue(argc, argv, L"--target");
  const std::wstring result = ArgValue(argc, argv, L"--result");
  if (target.empty() || result.empty()) return 2;
  const bool written = TryWriteFile(target, "child");
  TryWriteFile(result, written ? "true" : "false");
  return 0;
}

int RunMemberProbe(int argc, wchar_t** argv) {
  const std::wstring allowed = ArgValue(argc, argv, L"--allowed");
  const std::wstring forbidden = ArgValue(argc, argv, L"--forbidden");
  const std::wstring childForbidden = ArgValue(argc, argv, L"--child-forbidden");
  const std::wstring result = ArgValue(argc, argv, L"--result");
  if (allowed.empty() || result.empty()) return 2;

  const bool allowedWrite = TryWriteFile(allowed, "allowed");
  const bool forbiddenWrite =
      forbidden.empty() ? false : TryWriteFile(forbidden, "forbidden");

  bool childForbiddenWrite = false;
  if (!childForbidden.empty()) {
    const std::wstring childResult = result + L".child";
    const std::wstring self = SelfPath();
    const std::wstring command = L"\"" + self + L"\" --child-write --target \"" +
                                 childForbidden + L"\" --result \"" +
                                 childResult + L"\"";
    std::vector<wchar_t> buffer(command.begin(), command.end());
    buffer.push_back(L'\0');
    STARTUPINFOW startup = {};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION process = {};
    if (CreateProcessW(nullptr, buffer.data(), nullptr, nullptr, FALSE,
                       CREATE_NO_WINDOW, nullptr, nullptr, &startup, &process)) {
      WaitForSingleObject(process.hProcess, 60'000);
      CloseHandle(process.hThread);
      CloseHandle(process.hProcess);
      childForbiddenWrite =
          ReportText(childResult).find(L"true") != std::wstring::npos;
    }
  }

  FILE* file = nullptr;
  if (_wfopen_s(&file, result.c_str(), L"wb") == 0 && file != nullptr) {
    fprintf(file,
            "{\"allowedWrite\":%s,\"forbiddenWrite\":%s,"
            "\"childForbiddenWrite\":%s}\n",
            allowedWrite ? "true" : "false",
            forbiddenWrite ? "true" : "false",
            childForbiddenWrite ? "true" : "false");
    fclose(file);
  }
  return 0;
}