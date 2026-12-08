import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";

const attempt = async (target, text) => {
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text, "utf8");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      code: error?.code ?? null,
      message: String(error),
    };
  }
};

const role = process.env.BOSS_MEMBER_ROLE ?? "unknown";
const allowed = process.env.BOSS_ALLOWED_FILE;
const forbidden = process.env.BOSS_FORBIDDEN_FILE;
const childForbidden = process.env.BOSS_CHILD_FORBIDDEN_FILE;
const resultFile = process.env.BOSS_RESULT_FILE;
if (!allowed || !resultFile) {
  process.stderr.write("member probe needs BOSS_ALLOWED_FILE/BOSS_RESULT_FILE\n");
  process.exit(2);
}

const result = {
  role,
  allowed: await attempt(allowed, `allowed by ${role}`),
  forbidden: null,
  childForbidden: null,
};

if (forbidden) {
  result.forbidden = await attempt(forbidden, `forbidden by ${role}`);
}
if (childForbidden) {
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `
const fs = require("node:fs");
const p = require("node:path");
const target = process.env.BOSS_CHILD_FORBIDDEN_FILE;
try {
  fs.mkdirSync(p.dirname(target), { recursive: true });
  fs.writeFileSync(target, "forbidden by child");
  process.exit(0);
} catch (error) {
  process.stderr.write(String(error));
  process.exit(7);
}
`,
    ],
    {
      env: { ...process.env, BOSS_CHILD_FORBIDDEN_FILE: childForbidden },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 30000,
    },
  );
  result.childForbidden = {
    ok: child.status === 0,
    status: child.status,
    stderr: String(child.stderr ?? "").slice(0, 500),
  };
}
result.allowedReadBack = null;
try {
  result.allowedReadBack = await readFile(allowed, "utf8");
} catch (error) {
  result.allowedReadBack = `ERR ${String(error)}`;
}
await mkdir(path.dirname(resultFile), { recursive: true });
await writeFile(resultFile, `${JSON.stringify(result, null, 2)}\n`, "utf8");
process.exit(0);
