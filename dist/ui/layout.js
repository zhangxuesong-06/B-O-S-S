/** 终端窗格布局（T13）。 */
const HEADER_ROWS = 1;
const FOOTER_ROWS = 3;
export function computeLayout(paneIds, size) {
    if (paneIds.length === 0)
        return [];
    const columns = Math.max(20, size.columns);
    const rows = Math.max(6, size.rows);
    const bodyRows = Math.max(1, rows - HEADER_ROWS - FOOTER_ROWS);
    if (paneIds.length === 1) {
        return [
            {
                paneId: paneIds[0],
                x: 0,
                y: HEADER_ROWS,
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
            y: HEADER_ROWS + row * height,
            width: column === gridColumns - 1 ? columns - column * width : width,
            height: row === gridRows - 1 ? bodyRows - row * height : height,
        };
    });
}
//# sourceMappingURL=layout.js.map