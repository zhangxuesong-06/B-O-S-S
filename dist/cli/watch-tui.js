/** `run watch --tui`：在同一个终端里重绘多窗格视图（协议事件，不是原生 TUI 镜像）。 */
import { readFile } from "node:fs/promises";
import { renderView } from "../ui/transcript.js";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function watchTui(viewPath) {
    if (!process.stdout.isTTY || !process.stdin.isTTY) {
        throw new Error("--tui 需要交互式终端");
    }
    const out = process.stdout;
    const input = process.stdin;
    let stopped = false;
    const stop = () => {
        stopped = true;
    };
    const onKey = (chunk) => {
        const text = chunk.toString();
        if (text.includes("q") || text.includes("\u0003") || text.includes("\u001b")) {
            stop();
        }
    };
    input.setRawMode?.(true);
    input.resume();
    input.on("data", onKey);
    out.write("\u001b[?1049h\u001b[?25l");
    try {
        let first = true;
        while (!stopped) {
            let state = null;
            try {
                state = JSON.parse(await readFile(viewPath, "utf8"));
            }
            catch {
                // 运行尚未写出第一帧。
            }
            const columns = Math.max(40, out.columns ?? 120);
            const rows = Math.max(10, out.rows ?? 32);
            const frame = state
                ? renderView(state, { columns, rows })
                : {
                    lines: [
                        "B-O-S-S  等待窗格…",
                        ...Array.from({ length: rows - 1 }, () => ""),
                    ],
                };
            if (first) {
                out.write("\u001b[2J");
                first = false;
            }
            out.write("\u001b[H");
            out.write(frame.lines
                .slice(0, rows)
                .map((line) => line.slice(0, columns).padEnd(columns))
                .join("\n"));
            out.write("\nq 退出");
            await wait(250);
        }
    }
    finally {
        input.off("data", onKey);
        input.setRawMode?.(false);
        out.write("\u001b[?25h\u001b[?1049l");
    }
}
//# sourceMappingURL=watch-tui.js.map