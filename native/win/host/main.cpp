#include "scope.h"

#include <windows.h>

#include <iostream>

int wmain(int argc, wchar_t** argv) {
  if (argc >= 2 && wcscmp(argv[1], L"--child") == 0) {
    return RunScopeChild(argc - 1, argv + 1);
  }
  if (argc >= 2 && wcscmp(argv[1], L"--grandchild") == 0) {
    return RunScopeGrandchild(argc - 1, argv + 1);
  }
  if (argc >= 2 && wcscmp(argv[1], L"scope") == 0) {
    return RunScope(argc - 1, argv + 1);
  }
  if (argc >= 2 && wcscmp(argv[1], L"run") == 0) {
    return RunMember(argc - 1, argv + 1);
  }
  if (argc >= 2 && wcscmp(argv[1], L"member-probe") == 0) {
    return RunMemberProbe(argc - 1, argv + 1);
  }
  if (argc >= 2 && wcscmp(argv[1], L"--child-write") == 0) {
    return RunChildWrite(argc - 1, argv + 1);
  }
  std::wcerr << L"usage: boss-host scope --allowed <dir> --outside <dir> --report <json>\n"
             << L"       boss-host run --workspace <dir> --write <dir> --temp <dir> -- <command...>\n";
  return 2;
}
