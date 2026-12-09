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

const HEADER_ROWS = 1;
const FOOTER_ROWS = 3;

/**
 * `headerRows` 是视图头部占用的行数：有运行头部时渲染器传 2，
 * 旧式视图不传，保持单行头部。
 */
export function computeLayout(
  paneIds: string[],
  size: Size,
  headerRows: number = HEADER_ROWS,
): PaneRect[] {
  if (paneIds.length === 0) return [];
  const columns = Math.max(20, size.columns);
  const rows = Math.max(6, size.rows);
  const bodyRows = Math.max(1, rows - headerRows - FOOTER_ROWS);
  if (paneIds.length === 1) {
    return [
      {
        paneId: paneIds[0] as string,
        x: 0,
        y: headerRows,
        width: columns,
        height: bodyRows,
      },
    ];
  }
  const gridColumns = paneIds.length === 2 ? 2 : Math.ceil(Math.sqrt(paneIds.length));
  const gridRows = Math.ceil(paneIds.length / gridColumns);
  const width = Math.floor(columns / gridColumns);
  const height = Math.floor(bodyRows / gridRows);
  return paneIds.map((paneId, index) => {
    const row = Math.floor(index / gridColumns);
    const column = index % gridColumns;
    return {
      paneId,
      x: column * width,
      y: headerRows + row * height,
      width: column === gridColumns - 1 ? columns - column * width : width,
      height: row === gridRows - 1 ? bodyRows - row * height : height,
    };
  });
}
