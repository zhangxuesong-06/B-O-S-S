/** 终端窗格布局（T13）。 */
export interface Size {
    columns: number;
    rows: number;
}
export interface PaneRect {
    paneId: string;
    x: number;
    y: number;
    width: number;
    height: number;
}
/**
 * `headerRows` 是视图头部占用的行数：有运行头部时渲染器传 2，
 * 旧式视图不传，保持单行头部。
 */
export declare function computeLayout(paneIds: string[], size: Size, headerRows?: number): PaneRect[];
