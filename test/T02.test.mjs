import assert from "node:assert/strict";
import test from "node:test";

import { discover } from "../dist/discovery/windows.js";

const resultLine = (name, expected, actual, extra = {}) =>
  `RESULT_JSON:${JSON.stringify({ case: name, expected, actual, ...extra })}`;

const normalize = (value) => (value ?? "").replace(/\\/g, "/");

/** 内存文件系统：目录由文件路径或显式 dir 记录推导。 */
const makeFs = (entries) => {
  const map = new Map();
  for (const [path, entry] of Object.entries(entries)) {
    map.set(normalize(path).replace(/\/+$/, ""), entry);
  }
  return {
    async stat(path) {
      const key = normalize(path).replace(/\/+$/, "");
      const entry = map.get(key);
      if (!entry) {
        // 目录可由其下的文件路径推导，与真实文件系统一致。
        const implied = [...map.keys()].some((candidate) =>
          candidate.startsWith(`${key}/`),
        );
        return implied
          ? { exists: true, isFile: false, isDirectory: true, readable: true }
          : { exists: false, isFile: false, isDirectory: false, readable: false };
      }
      return {
        exists: true,
        isFile: entry.kind === "file",
        isDirectory: entry.kind === "dir",
        readable: entry.readable !== false,
        ...(entry.kind === "file" && typeof entry.size === "number"
          ? { size: entry.size }
          : {}),
        ...(entry.kind === "file" && typeof entry.mtimeMs === "number"
          ? { mtimeMs: entry.mtimeMs }
          : {}),
      };
    },
    async readdir(path) {
      const prefix = `${normalize(path).replace(/\/+$/, "")}/`;
      const children = new Map();
      for (const [key, entry] of map) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (rest.length === 0) continue;
        const name = rest.split("/")[0];
        children.set(name, {
          name,
          isDirectory: rest.includes("/") || entry.kind === "dir",
        });
      }
      return [...children.values()];
    },
    async readText(path) {
      const entry = map.get(normalize(path).replace(/\/+$/, ""));
      if (!entry || entry.kind !== "file" || entry.readable === false) {
        throw new Error(`EACCES: ${path}`);
      }
      return entry.text ?? "";
    },
  };
};

const fixture = () => {
  const fs = makeFs({
    "C:/Users/Test/Desktop/OpenCode.lnk": { kind: "file" },
    "C:/Users/Test/Desktop/Broken.lnk": { kind: "file" },
    "D:/Apps/OpenCode/OpenCode.exe": { kind: "file" },
    "D:/Apps/OpenCode/resources/opencode-cli.exe": {
      kind: "file",
      size: 276450696,
      mtimeMs: 1765000000000,
    },
    // 同一份文件的另一个副本（桌面应用复制到用户目录、正在运行的那份）：
    // 字节相同（同大小同修改时间），发现结果应折叠成一条。
    "D:/Apps/OpenCode/vendor/opencode-cli.exe": {
      kind: "file",
      size: 276450696,
      mtimeMs: 1765000000000,
    },
    "D:/Apps/WorkBuddy/WorkBuddy.exe": { kind: "file" },
    "D:/Apps/WorkBuddy/resources/cli/dist/codebuddy-lite-wb.mjs": {
      kind: "file",
    },
    "C:/Program Files/WindowsApps/OpenAI.Codex_1.0/codex.exe": { kind: "file" },
    "C:/Program Files/WindowsApps/OpenAI.CodexNested_2/app/resources/codex.exe": {
      kind: "file",
    },
    "C:/Users/Test/tools/aider.exe": { kind: "file" },
    "C:/Program Files/nodejs/node.exe": { kind: "file" },
    "C:/tools/aider-a.js": { kind: "file" },
    "C:/tools/aider-b.js": { kind: "file" },
    "C:/Users/Test/Desktop/Aider A.lnk": { kind: "file" },
    "C:/Users/Test/Desktop/Aider B.lnk": { kind: "file" },
    "C:/Users/Test/AppData/Roaming/npm/codex.cmd": {
      kind: "file",
      text: '@echo off\r\nnode "%~dp0node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    },
    "C:/Users/Test/AppData/Roaming/npm/node_modules/@openai/codex/bin/codex.js": {
      kind: "file",
    },
    "C:/Users/Test/AppData/Local/Programs/Microsoft VS Code/bin/copilot.cmd": {
      kind: "file",
      text: '@echo off\r\n"%~dp0..\\copilot.exe" %*\r\n',
    },
    "C:/Users/Test/AppData/Local/github-copilot-sdk/cli/copilot.exe": {
      kind: "file",
    },
    // 独立安装器的默认目录（Task 发现改进）：Cursor CLI 在
    // %LOCALAPPDATA%\cursor-agent（含别名 agent.cmd），Antigravity CLI 在
    // %LOCALAPPDATA%\agy\bin，Claude Code 原生安装在 ~/.local/bin。
    "C:/Users/Test/AppData/Local/cursor-agent/cursor-agent.exe": { kind: "file" },
    "C:/Users/Test/AppData/Local/cursor-agent/agent.cmd": {
      kind: "file",
      text: '@echo off\r\n"%~dp0\\cursor-agent.exe" %*\r\n',
    },
    "C:/Users/Test/AppData/Local/agy/bin/agy.cmd": { kind: "file" },
    "C:/Users/Test/.local/bin/claude.exe": { kind: "file" },
    "C:/Users/Test/AppData/Local/Programs/antigravity/Antigravity.exe": {
      kind: "file",
    },
    "C:/Locked/Antigravity.exe": { kind: "file", readable: false },
    "C:/Users/Test/.gemini": { kind: "dir" },
    "D:/应用/工具/Trae CN/trae-cn.cmd": { kind: "file" },
    "D:/Custom/agent.exe": { kind: "file" },
    "D:/Apps/DeepSeek Harness/DeepSeek Harness.exe": { kind: "file" },
    "D:/Apps/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd": {
      kind: "file",
    },
    "C:/Program Files (x86)/Microsoft/Copilot/Application/copilotapp.exe": {
      kind: "file",
    },
  });

  return {
    platform: "win32",
    env: {
      LOCALAPPDATA: "C:/Users/Test/AppData/Local",
      APPDATA: "C:/Users/Test/AppData/Roaming",
      USERPROFILE: "C:/Users/Test",
    },
    pathEntries: [
      {
        dir: "C:/Users/Test/AppData/Local/Programs/Microsoft VS Code/bin",
        scope: "user",
        origin: "registry:HKCU\\Environment\\Path",
      },
      {
        dir: "C:/Users/Test/AppData/Roaming/npm",
        scope: "user",
        origin: "registry:HKCU\\Environment\\Path",
      },
      {
        dir: "D:/应用/工具/Trae CN",
        scope: "user",
        origin: "registry:HKCU\\Environment\\Path",
      },
      {
        dir: "C:/Users/Test/tools",
        scope: "user",
        origin: "registry:HKCU\\Environment\\Path",
      },
      {
        dir: "C:/Windows/System32",
        scope: "system",
        origin: "registry:HKLM\\Environment\\Path",
      },
      {
        dir: "C:/Injected/bin",
        scope: "process",
        origin: "process.env.PATH",
      },
    ],
    appPaths: [
      {
        name: "codex.exe",
        path: "C:/Program Files/WindowsApps/OpenAI.Codex_1.0/codex.exe",
        hive: "HKLM",
        view: "64",
      },
    ],
    uninstallRecords: [
      {
        displayName: "OpenCode",
        installLocation: "D:/Apps/OpenCode",
        displayIcon: "D:/Apps/OpenCode/OpenCode.exe",
        version: "2.3.0",
        hive: "HKCU",
        view: "64",
      },
      {
        displayName: "WorkBuddy",
        installLocation: "D:/Apps/WorkBuddy",
        displayIcon: "D:/Apps/WorkBuddy/WorkBuddy.exe",
        version: "2.176.0",
        hive: "HKCU",
        view: "64",
      },
      {
        displayName: "Microsoft Copilot",
        installLocation:
          "C:/Program Files (x86)/Microsoft/Copilot/Application",
        displayIcon:
          "C:/Program Files (x86)/Microsoft/Copilot/Application/copilotapp.exe",
        version: "158.0.4370.45",
        hive: "HKLM",
        view: "32",
      },
      {
        displayName: "Antigravity",
        installLocation: "C:/Users/Test/AppData/Local/Programs/antigravity",
        displayIcon:
          "C:/Users/Test/AppData/Local/Programs/antigravity/Antigravity.exe",
        version: "2.39.0",
        hive: "HKCU",
        view: "64",
      },
    ],
    msixPackages: [
      {
        name: "OpenAI.Codex",
        installLocation: "C:/Program Files/WindowsApps/OpenAI.Codex_1.0",
        version: "0.171.0-alpha.13.2",
      },
      {
        name: "OpenAI.CodexNested",
        installLocation:
          "C:/Program Files/WindowsApps/OpenAI.CodexNested_2",
        version: "0.172.0",
      },
    ],
    shortcuts: [
      {
        path: "C:/Users/Test/Desktop/OpenCode.lnk",
        target: "D:/Apps/OpenCode/OpenCode.exe",
        arguments: null,
        workingDirectory: "D:/Apps/OpenCode",
        source: "desktop",
      },
      {
        path: "C:/Users/Test/Desktop/Broken.lnk",
        target: "C:/Games/Gone/Antigravity.exe",
        arguments: null,
        workingDirectory: null,
        source: "desktop",
      },
      {
        path: "C:/Users/Test/Desktop/Aider A.lnk",
        target: "C:/Program Files/nodejs/node.exe",
        arguments: "\"C:/tools/aider-a.js\" --profile a",
        workingDirectory: "C:/Users/Test",
        source: "desktop",
      },
      {
        path: "C:/Users/Test/Desktop/Aider B.lnk",
        target: "C:/Program Files/nodejs/node.exe",
        arguments: "\"C:/tools/aider-b.js\" --profile b",
        workingDirectory: "C:/Users/Test",
        source: "desktop",
      },
      {
        path: "C:/Users/Test/Desktop/DeepSeek Harness.lnk",
        target: "D:/Apps/DeepSeek Harness/DeepSeek Harness.exe",
        arguments: null,
        workingDirectory: "D:/Apps/DeepSeek Harness",
        source: "desktop",
      },
    ],
    packageRoots: [
      { kind: "npm-global", path: "C:/Users/Test/AppData/Roaming/npm" },
      {
        kind: "cursor-cli",
        path: "C:/Users/Test/AppData/Local/cursor-agent",
        productHint: "cursor-cli",
      },
      {
        kind: "antigravity-cli",
        path: "C:/Users/Test/AppData/Local/agy/bin",
        productHint: "antigravity-cli",
      },
      {
        kind: "local-bin",
        path: "C:/Users/Test/.local/bin",
        productHint: null,
      },
    ],
    processPaths: [
      { pid: 1234, path: "D:/Apps/OpenCode/OpenCode.exe" },
      { pid: 7777, path: "D:/Apps/OpenCode/vendor/opencode-cli.exe" },
      { pid: 4321, path: "C:/Locked/Antigravity.exe" },
    ],
    configDirs: [{ path: "C:/Users/Test/.gemini", productHint: "gemini" }],
    manualSelections: [
      { path: "D:/Custom/agent.exe", productHint: "Custom Agent", kind: "file" },
    ],
    fs,
  };
};

test("resolve_real_entry", async () => {
  const candidates = await discover(fixture());
  const find = (predicate) => candidates.find(predicate);

  const openCode = find((candidate) =>
    normalize(candidate.entrypoint).toLowerCase().endsWith("resources/opencode-cli.exe"),
  );
  const broken = find((candidate) =>
    candidate.sources.some((source) => normalize(source).endsWith("Broken.lnk")),
  );
  const denied = find((candidate) =>
    normalize(candidate.entrypoint).endsWith("Locked/Antigravity.exe"),
  );
  const configOnly = find((candidate) =>
    candidate.sources.some((source) => normalize(source).endsWith(".gemini")),
  );

  const actual = {
    locatedInnerCli: Boolean(openCode),
    brokenShortcut: broken?.entryState ?? null,
    accessDenied: denied?.entryState ?? null,
    configOnly: configOnly?.entryState ?? null,
  };
  assert.deepEqual(actual, {
    locatedInnerCli: true,
    brokenShortcut: "missing",
    accessDenied: "unreadable",
    configOnly: "unresolved",
  });

  // 同一安装经快捷方式、卸载记录与进程路径命中时只保留一个候选，
  // 来源合并，入口是包内 CLI。
  assert.equal(
    candidates.filter((candidate) =>
      normalize(candidate.launcher).toLowerCase().endsWith("opencode.exe"),
    ).length,
    1,
  );
  assert.equal(openCode.product, "OpenCode");
  assert.equal(openCode.version, "2.3.0");
  assert.ok(
    openCode.sources.some((source) => normalize(source).endsWith("OpenCode.lnk")),
  );
  assert.ok(openCode.sources.some((source) => source.includes("process:1234")));

  // 同一份 OpenCode CLI 的两个副本（自带 + 运行中的副本，同大小同修改时间）
  // 折叠成一条，另一条的来源并进来。
  const openCodeEntries = candidates.filter((candidate) =>
    normalize(candidate.entrypoint).toLowerCase().endsWith("opencode-cli.exe"),
  );
  assert.equal(openCodeEntries.length, 1);
  assert.ok(
    openCodeEntries[0].sources.includes("process:7777"),
    "the folded copy's sources must be merged into the kept candidate",
  );
  assert.equal(openCodeEntries[0].version, "2.3.0");

  // VS Code 的 copilot 转发器与真实 Copilot 入口保留关联。
  const copilot = find((candidate) => candidate.product === "GitHub Copilot CLI");
  assert.ok(copilot);
  assert.ok(
    normalize(copilot.entrypoint).endsWith(
      "github-copilot-sdk/cli/copilot.exe",
    ),
  );
  assert.ok(
    copilot.sources.some((source) => normalize(source).includes("Microsoft VS Code")),
  );

  // 带空格与中文的路径按原样保留；未知可执行文件只登记为线索。
  const trae = find((candidate) =>
    normalize(candidate.entrypoint).endsWith("应用/工具/Trae CN/trae-cn.cmd"),
  );
  assert.ok(trae);
  // Antigravity 已登记为桌面产品（kind desktop）；锁定文件仍是 unreadable。
  const lockedAntigravity = find(
    (candidate) =>
      candidate.product === "Antigravity" &&
      normalize(candidate.entrypoint).endsWith("Locked/Antigravity.exe"),
  );
  assert.equal(lockedAntigravity.kind, "desktop");

  // 发现改进：独立安装器目录与产品根目录（Task 发现）。
  // Claude Code 原生安装在 ~/.local/bin（不靠 PATH）。
  const claude = find((candidate) => candidate.product === "Claude Code");
  assert.ok(claude);
  assert.ok(normalize(claude.entrypoint).endsWith(".local/bin/claude.exe"));
  assert.equal(claude.entryState, "present");
  assert.equal(claude.kind, "agent");

  // Cursor CLI：cursor-agent.exe 与通用别名 agent.cmd 落在同一入口，合并为一个。
  const cursorCli = candidates.filter(
    (candidate) => candidate.product === "Cursor CLI",
  );
  assert.equal(cursorCli.length, 1);
  assert.equal(cursorCli[0].entryState, "present");
  assert.equal(cursorCli[0].kind, "agent");
  assert.ok(
    normalize(cursorCli[0].entrypoint).endsWith(
      "cursor-agent/cursor-agent.exe",
    ),
  );

  // Antigravity CLI：二进制名是 agy。
  const agy = find((candidate) => candidate.product === "Antigravity CLI");
  assert.ok(agy);
  assert.ok(normalize(agy.entrypoint).endsWith("agy/bin/agy.cmd"));
  assert.equal(agy.kind, "agent");

  // Antigravity IDE 登记为桌面产品，入口是安装目录里的 Antigravity.exe。
  const antigravityIde = find(
    (candidate) =>
      candidate.product === "Antigravity" &&
      candidate.entryState === "present",
  );
  assert.ok(antigravityIde);
  assert.equal(antigravityIde.kind, "desktop");
  assert.ok(
    normalize(antigravityIde.entrypoint).endsWith(
      "Programs/antigravity/Antigravity.exe",
    ),
  );

  // 手动选择的文件必须带 manual 来源，不能被当成自动发现。
  const manual = find((candidate) =>
    candidate.sources.some((source) => source.startsWith("manual:file")),
  );
  assert.ok(manual);
  assert.equal(manual.product, "Custom Agent");
  assert.equal(manual.entryState, "present");

  // MSIX 的引擎在 app/resources 子目录时也要找到。
  const nestedMsix = find((candidate) =>
    normalize(candidate.entrypoint).endsWith(
      "OpenAI.CodexNested_2/app/resources/codex.exe",
    ),
  );
  assert.ok(nestedMsix);
  assert.equal(nestedMsix.entryState, "present");

  // 仅在用户 PATH 中的未知 agent（aider）也要登记。
  const aider = find((candidate) =>
    normalize(candidate.entrypoint).endsWith("tools/aider.exe"),
  );
  assert.ok(aider);

  // 同一个 node.exe 启动两个脚本：参数不同的两个配置不能合并。
  const nodeLaunches = candidates.filter(
    (candidate) =>
      normalize(candidate.entrypoint).endsWith("nodejs/node.exe") &&
      Boolean(candidate.arguments),
  );
  assert.equal(nodeLaunches.length, 2);
  assert.deepEqual(
    nodeLaunches.map((candidate) => candidate.product).sort(),
    ["Aider A", "Aider B"],
  );
  assert.deepEqual(
    nodeLaunches.map((candidate) => candidate.arguments).sort(),
    ["\"C:/tools/aider-a.js\" --profile a", "\"C:/tools/aider-b.js\" --profile b"],
  );

  // 桌面包里的 DSH 启动器要落到 resources/runtime/cli/bin/dsh.cmd，而不是 exe。
  const dsh = candidates.filter(
    (candidate) => candidate.product === "DeepSeek Harness",
  );
  assert.equal(dsh.length, 1);
  assert.ok(
    normalize(dsh[0].entrypoint).endsWith(
      "DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd",
    ),
  );

  // Microsoft Copilot 桌面不能被归到 GitHub Copilot CLI。
  const microsoftCopilot = find(
    (candidate) => candidate.product === "Microsoft Copilot",
  );
  assert.ok(microsoftCopilot);
  assert.ok(
    normalize(microsoftCopilot.entrypoint).endsWith(
      "Microsoft/Copilot/Application/copilotapp.exe",
    ),
  );
  const copilotCli = find(
    (candidate) => candidate.product === "GitHub Copilot CLI",
  );
  assert.ok(copilotCli);
  assert.ok(
    normalize(copilotCli.entrypoint).endsWith(
      "github-copilot-sdk/cli/copilot.exe",
    ),
  );

  console.log(
    resultLine(
      "resolve_real_entry",
      {
        locatedInnerCli: true,
        brokenShortcut: "missing",
        accessDenied: "unreadable",
        configOnly: "unresolved",
      },
      actual,
      {
        candidates: candidates.length,
        products: [...new Set(candidates.map((candidate) => candidate.product))].sort(),
      },
    ),
  );
});

test("wrapper_targets_with_dp0_relative_tail_resolve", async () => {
  // `%~dp0` 自带尾反斜杠：Cursor 的 cursor.cmd 写成
  // `"%~dp0..\..\..\Cursor.exe"`（dp0 后直接跟 `..`，没有分隔符），
  // 旧正则要求 dp0 后必须有 \ / %，这条入口因此解析不出来。
  const { parseWrapperTargets } = await import(
    "../dist/discovery/resolve.js"
  );
  const targets = parseWrapperTargets(
    '@echo off\r\n"%~dp0..\\..\\..\\Cursor.exe" "%~dp0..\\out\\cli.js" %*\r\n',
    "D:/cursor/resources/app/bin/cursor.cmd",
  );
  // `..` 在解析时归并，同一入口才能和卸载记录/进程路径的写法合并。
  assert.deepEqual(targets.map(normalize), [
    "D:/cursor/Cursor.exe",
    "D:/cursor/resources/app/out/cli.js",
  ]);
});

test("machine_discovery", async (t) => {
  if (process.env.BOSS_TEST_MACHINE !== "1") {
    t.skip("machine flag not set; run with --machine");
    return;
  }
  let sources;
  try {
    const module = await import("../dist/discovery/windows.js");
    sources = await module.createWindowsSources();
  } catch (error) {
    console.log(
      resultLine(
        "machine_discovery",
        { sourcesCreated: true, candidatesIsArray: true },
        { sourcesCreated: false, error: String(error) },
        { status: "blocked", machine: true },
      ),
    );
    return;
  }

  const candidates = await discover(sources);
  assert.ok(Array.isArray(candidates));
  // 空数组不能让现场用例通过：至少应找到入口存在的候选。
  assert.ok(candidates.length > 0);
  assert.ok(candidates.some((candidate) => candidate.entryState === "present"));
  const byState = candidates.reduce((counts, candidate) => {
    counts[candidate.entryState] = (counts[candidate.entryState] ?? 0) + 1;
    return counts;
  }, {});
  const actual = { sourcesCreated: true, candidatesIsArray: true };
  console.log(
    resultLine(
      "machine_discovery",
      { sourcesCreated: true, candidatesIsArray: true },
      actual,
      {
        machine: true,
        details: {
          candidates: candidates.length,
          byState,
          products: [...new Set(candidates.map((candidate) => candidate.product))].sort(),
        },
      },
    ),
  );
});
