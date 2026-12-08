/** 发布出口命令（T26）。 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { auditRelease, buildHashOf, } from "../app/release-audit.js";
export async function auditReleasePackage(options) {
    const acceptancePath = path.resolve(options.acceptance);
    const parsed = JSON.parse(await readFile(acceptancePath, "utf8"));
    if (!Array.isArray(parsed.rows)) {
        throw new Error("acceptance file has no rows array");
    }
    let declared = String(parsed.build?.zipSha256 ?? "");
    let hashVerified = false;
    let hashMismatch = false;
    const declaredHash = declared;
    if (options.zip) {
        const bytes = await readFile(path.resolve(options.zip));
        const actual = buildHashOf(bytes);
        hashVerified = true;
        if (declared && declared.toLowerCase() !== actual) {
            hashMismatch = true;
        }
        // 发布入口以实际分发的包为准，不采信验收表自报值。
        declared = actual;
    }
    else if (!declared) {
        throw new Error("no build hash: pass --zip <package.zip> or set build.zipSha256 in the acceptance file");
    }
    const report = auditRelease({
        build: {
            zipSha256: declared,
            version: String(parsed.build?.version ?? "0.1.0"),
            signed: parsed.build?.signed === true,
        },
        rows: parsed.rows,
        ...(hashMismatch ? { declaredBuildHash: declaredHash } : {}),
        environment: parsed.environment,
    });
    const reportPath = path.resolve(options.out ?? path.join(path.dirname(acceptancePath), "release-report.json"));
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return { report, reportPath, hashVerified, hashMismatch };
}
//# sourceMappingURL=release.js.map