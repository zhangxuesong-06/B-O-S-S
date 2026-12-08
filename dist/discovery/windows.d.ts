/**
 * Windows 安装来源发现（T02）。
 *
 * 枚举 PATH、App Paths、卸载记录、MSIX、快捷方式、包管理器安装根、可读
 * 进程路径与配置目录，交给 `resolve.ts` 解析成 Candidate。发现器不执行
 * 产品，也不声明会话能力；能力由 T03 探测。
 */
import type { Candidate } from "../core/contracts.js";
export type PathScope = "user" | "system" | "process";
export interface PathEntry {
    dir: string;
    scope: PathScope;
    origin: string;
}
export interface AppPathRecord {
    name: string;
    path: string;
    hive: string;
    view: string;
}
export interface UninstallRecord {
    displayName: string;
    installLocation: string | null;
    displayIcon: string | null;
    version: string | null;
    hive: string;
    view: string;
}
export interface MsixPackage {
    name: string;
    installLocation: string;
    version: string | null;
}
export interface ShortcutRecord {
    path: string;
    target: string | null;
    arguments: string | null;
    workingDirectory: string | null;
    source: string;
}
export interface PackageRootRecord {
    kind: string;
    path: string;
}
export interface ProcessRecord {
    pid: number;
    path: string | null;
}
export interface ConfigDirRecord {
    path: string;
    productHint: string | null;
}
/** 用户手动选择的文件或目录；来源必须标注为 manual。 */
export interface ManualSelection {
    path: string;
    productHint: string | null;
    kind: "file" | "directory";
}
export interface FsEntry {
    name: string;
    isDirectory: boolean;
}
export interface FsStat {
    exists: boolean;
    isFile: boolean;
    isDirectory: boolean;
    readable: boolean;
}
export interface FsProbe {
    stat(path: string): Promise<FsStat>;
    readdir(path: string): Promise<FsEntry[]>;
    readText(path: string): Promise<string>;
}
export interface DiscoverySources {
    platform: string;
    env: Record<string, string | undefined>;
    pathEntries: PathEntry[];
    appPaths: AppPathRecord[];
    uninstallRecords: UninstallRecord[];
    msixPackages: MsixPackage[];
    shortcuts: ShortcutRecord[];
    packageRoots: PackageRootRecord[];
    processPaths: ProcessRecord[];
    configDirs: ConfigDirRecord[];
    manualSelections?: ManualSelection[];
    fs: FsProbe;
}
/**
 * 从注入的来源发现候选。合成测试传入内存文件系统，现场模式传入
 * `createWindowsSources()` 的扫描结果。
 */
export declare function discover(sources: DiscoverySources): Promise<Candidate[]>;
/** 现场扫描：PowerShell 提供注册表/快捷方式/MSIX，Node 负责文件系统探测。 */
export declare function createWindowsSources(): Promise<DiscoverySources>;
