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
export declare function computeLayout(paneIds: string[], size: Size): PaneRect[];
