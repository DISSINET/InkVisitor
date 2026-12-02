import { IResponseStats } from "@inkvisitor/shared/types";
import { useUsersSimplifiedQuery } from "hooks/react-query/useUsersSimplifiedQuery";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Column, useTable } from "react-table";
import {
  TOTAL_KEY,
  getDataCategories,
  transformDataForTable,
} from "./statsViz.utils";
import {
  StyledEmptyState,
  StyledTable,
  StyledTableContainer,
  StyledTd,
  StyledTh,
} from "./StatsTableStyles";

interface StatsTableProps {
  data: IResponseStats;
  height: number;
  width: number;
}

interface TableRow {
  timeKey: string;
  [key: string]: string | number;
}

export const StatsTable = ({ data, height, width }: StatsTableProps) => {
  const { values, aggregateBy } = data;

  const { data: dataUsers } = useUsersSimplifiedQuery();

  const userKeyMap = useMemo<Record<string, string>>(() => {
    const mapNames: Record<string, string> = {};
    for (const user of dataUsers || []) {
      mapNames[user.id] = user.name.replace(".", "_");
    }
    return mapNames;
  }, [dataUsers]);

  const dataCategories = useMemo(
    () => getDataCategories(aggregateBy, userKeyMap, values),
    [aggregateBy, userKeyMap, JSON.stringify(values)]
  );

  const tableData = useMemo(
    () =>
      transformDataForTable(values, dataCategories, aggregateBy, userKeyMap),
    [values, dataCategories, aggregateBy, userKeyMap, JSON.stringify(values)]
  );

  const columns = useMemo<Column<TableRow>[]>(
    () => [
      {
        Header: "Time",
        accessor: "timeKey",
      },
      {
        Header: "Total",
        accessor: TOTAL_KEY,
        Cell: ({ value }: { value: number | string }) => value,
        id: TOTAL_KEY,
      },
      ...dataCategories.map((category) => ({
        Header: category,
        accessor: category,
        Cell: ({ value }: { value: number | string }) => value,
        id: category,
      })),
    ],
    [dataCategories]
  );

  const { getTableProps, getTableBodyProps, headerGroups, rows, prepareRow } =
    useTable({
      columns,
      data: tableData,
    });

  // columns size to their content, so the offset the second pinned column
  // sticks at is whatever width the first column rendered, and the totals row
  // sticks right below whatever height the header rendered — both measured
  // live, since new data re-lays them out. The sizes stay fractional, since a
  // rounded width leaves a sub-pixel gap between the pinned columns that shows
  // the columns scrolling beneath. The scrollbar tracks start past the pinned
  // rows and both pinned columns, so those are measured too.
  const firstColRef = useRef<HTMLTableCellElement>(null);
  const secondColRef = useRef<HTMLTableCellElement>(null);
  const totalRowCellRef = useRef<HTMLTableCellElement>(null);
  const [firstColWidth, setFirstColWidth] = useState(0);
  const [secondColWidth, setSecondColWidth] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [totalRowHeight, setTotalRowHeight] = useState(0);
  useLayoutEffect(() => {
    const headerCell = firstColRef.current;
    const secondHeaderCell = secondColRef.current;
    const totalCell = totalRowCellRef.current;
    if (!headerCell || !secondHeaderCell || !totalCell) {
      return;
    }
    const update = () => {
      const headerRect = headerCell.getBoundingClientRect();
      setFirstColWidth(headerRect.width);
      setHeaderHeight(headerRect.height);
      setSecondColWidth(secondHeaderCell.getBoundingClientRect().width);
      setTotalRowHeight(totalCell.getBoundingClientRect().height);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(headerCell);
    observer.observe(secondHeaderCell);
    observer.observe(totalCell);
    return () => observer.disconnect();
  }, [dataCategories]);

  if (dataCategories.length === 0) {
    return (
      <StyledEmptyState $height={height} $width={width}>
        No data for the selected filters
      </StyledEmptyState>
    );
  }

  return (
    <StyledTableContainer
      $height={height}
      $width={width}
      $scrollbarTopInset={headerHeight + totalRowHeight}
      $scrollbarLeftInset={firstColWidth + secondColWidth}
    >
      <StyledTable {...getTableProps()}>
        <thead>
          {headerGroups.map((headerGroup) => {
            const { key, ...restHeaderGroupProps } =
              headerGroup.getHeaderGroupProps();
            return (
              <tr key={key} {...restHeaderGroupProps}>
                {headerGroup.headers.map((column, index) => {
                  const { key, ...restHeaderProps } = column.getHeaderProps();
                  return (
                    <StyledTh
                      key={key}
                      {...restHeaderProps}
                      ref={index === 0 ? firstColRef : index === 1 ? secondColRef : undefined}
                      $isSticky={index <= 1}
                      $stickyOffset={index === 0 ? 0 : firstColWidth}
                    >
                      {column.render("Header")}
                    </StyledTh>
                  );
                })}
              </tr>
            );
          })}
        </thead>
        <tbody {...getTableBodyProps()}>
          {rows.map((row) => {
            prepareRow(row);
            const { key, ...restRowProps } = row.getRowProps();
            // transformDataForTable puts the totals row first
            const isTotalRow = row.index === 0;
            return (
              <tr key={key} {...restRowProps}>
                {row.cells.map((cell, index) => {
                  const { key, ...restCellProps } = cell.getCellProps();
                  return (
                    <StyledTd
                      key={key}
                      {...restCellProps}
                      ref={isTotalRow && index === 0 ? totalRowCellRef : undefined}
                      $isSticky={index <= 1}
                      $stickyOffset={index === 0 ? 0 : firstColWidth}
                      $isTotalRow={isTotalRow}
                      $stickyTop={headerHeight}
                    >
                      {cell.render("Cell")}
                    </StyledTd>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </StyledTable>
    </StyledTableContainer>
  );
};
