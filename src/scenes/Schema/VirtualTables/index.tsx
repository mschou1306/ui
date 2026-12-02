import React, {
  type FC,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useContext,
  useRef,
} from "react"
import { Virtuoso, type VirtuosoHandle, type ListRange } from "react-virtuoso"
import styled from "styled-components"
import { Loader3, FileCopy, Restart } from "../../../components/icons"
import { MaterializedViewIcon } from "../table-icon"
import { InfoIcon } from "@phosphor-icons/react"
import { spinAnimation, toast } from "../../../components"
import { trackEvent } from "../../../modules/ConsoleEventTracker"
import { ConsoleEvent } from "../../../modules/ConsoleEventTracker/events"
import { color, type ErrorResult } from "../../../utils"
import * as QuestDB from "../../../utils/questdb"
import { View, type State } from ".."
import LoadingError from "../LoadingError"
import Row, { type TreeNodeKind } from "../Row"
import {
  createTableNode,
  updateAndGetSchemaTree,
  flattenTree,
  createSymbolDetailsNodes,
  createSymbolDetailsPlaceholderNodes,
} from "./utils"
import { useRetainLastFocus } from "./useRetainLastFocus"
import {
  getSectionExpanded,
  setSectionExpanded,
  TABLES_GROUP_KEY,
  MATVIEWS_GROUP_KEY,
  VIEWS_GROUP_KEY,
  LIVEVIEWS_GROUP_KEY,
} from "../localStorageUtils"
import type {
  SchemaGroup,
  SchemaGroupsSnapshot,
} from "../../../utils/questdb/types"
import { getGroupKey, getMoveTargets } from "../schemaGroups"
import { useSchema } from "../SchemaContext"
import { getLiveViewFailure } from "../TableDetailsDrawer/healthCheck"
import { QuestContext } from "../../../providers"
import {
  getTableKindLabel,
  type PartitionBy,
  type SymbolColumnDetails,
  type TableKind,
} from "../../../utils/questdb/types"
import { useSelector, useDispatch } from "react-redux"
import { selectors, actions } from "../../../store"
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  MenuItem,
} from "../../../components/ContextMenu"
import { copyToClipboard } from "../../../utils/copyToClipboard"
import { useEditor } from "../../../providers/EditorProvider"
import { generateMatViewDDL } from "../../../utils/generateMatViewDDL"
import { SuspensionDialog } from "../SuspensionDialog"
import {
  useAIStatus,
  isBlockingAIStatus,
} from "../../../providers/AIStatusProvider"
import { AISparkle } from "../../../components/AISparkle"
import { useAIQuickActions } from "../../../hooks"

type VirtualTablesProps = {
  tables: QuestDB.Table[]
  materializedViews?: QuestDB.MaterializedView[]
  views?: QuestDB.View[]
  liveViews?: QuestDB.LiveView[]
  filterSuspendedOnly: boolean
  state: State
  loadingError: ErrorResult | null
  groups: SchemaGroupsSnapshot["sections"]
  groupActions?: {
    pending: boolean
    edit: (kind: TableKind, group?: SchemaGroup) => void
    move: (kind: TableKind, objectIds: number[], groupId: string | null) => void
  }
}

type BaseTreeColumn = {
  column: string
  type: Exclude<string, "TIMESTAMP" | "SYMBOL">
}

type TimestampColumn = BaseTreeColumn & {
  designated: boolean
  type: "TIMESTAMP"
}

type SymbolColumn = BaseTreeColumn & {
  symbolCached: boolean
  symbolCapacity: number
  indexed: boolean
  type: "SYMBOL"
}

export type TreeColumn = TimestampColumn | SymbolColumn | BaseTreeColumn

export type TreeNode = {
  id: string
  kind: TreeNodeKind
  name: string
  value?: string
  table?: QuestDB.Table
  column?: TreeColumn
  matViewData?: QuestDB.MaterializedView
  viewData?: QuestDB.View
  liveViewData?: QuestDB.LiveView
  walTableData?: QuestDB.WalTable
  groupHeader?: { kind: TableKind; group?: SchemaGroup }
  isExpanded?: boolean
  isLoading?: boolean
  designatedTimestamp?: string
  partitionBy?: PartitionBy
  walEnabled?: boolean
  type?: string
  children: TreeNode[]
}

export type FlattenedTreeItem = {
  node: TreeNode
  level: number
  parentIndex: number | null
}

type TableWithColumnMatches = QuestDB.Table & { hasColumnMatches: boolean }

const indexViews = <T extends { view_name: string }>(views?: T[]) => {
  const byName = new Map<string, T>()
  for (const view of views ?? []) {
    if (!byName.has(view.view_name)) byName.set(view.view_name, view)
  }
  return byName
}

export type TreeNavigationOptions =
  | { to: "start" }
  | { to: "end" }
  | { to: "next" | "previous" | "parent"; index: number }
  | { to: "pageUp" }
  | { to: "pageDown" }

export type SchemaTree = {
  [key: string]: TreeNode
}

const sectionHookLabels: Record<string, string> = {
  [TABLES_GROUP_KEY]: "tables",
  [MATVIEWS_GROUP_KEY]: "materialized-views",
  [VIEWS_GROUP_KEY]: "views",
  [LIVEVIEWS_GROUP_KEY]: "live-views",
}

const SectionHeader = styled(Row)<{ $disabled: boolean }>`
  cursor: ${({ $disabled }) => ($disabled ? "not-allowed" : "default")};
  pointer-events: ${({ $disabled }) => ($disabled ? "none" : "auto")};

  ${({ $disabled }) =>
    $disabled &&
    `
    opacity: 0.5;
  `}
`

const TableRow = styled(Row)<{ $contextMenuOpen: boolean }>`
  padding-right: 3rem;
  ${({ $contextMenuOpen, theme }) =>
    $contextMenuOpen &&
    `
    background: ${theme.color.interactionNeutral};
    box-shadow: inset 0 0 0 1px ${theme.color.borderDefault};
  `}
`

const FlexSpacer = styled.div`
  flex: 1;
`

const Loader = styled(Loader3)`
  margin-left: 1rem;
  align-self: center;
  color: ${color("contentPrimary")};
  ${spinAnimation};
`

const Loading = () => {
  const [loaderShown, setLoaderShown] = useState(false)
  // Show the loader only for delayed fetching process
  useEffect(() => {
    const timeout = setTimeout(() => setLoaderShown(true), 1000)
    return () => clearTimeout(timeout)
  }, [])

  return loaderShown ? <Loader size="22px" /> : null
}

const VirtualTables: FC<VirtualTablesProps> = ({
  tables,
  materializedViews,
  views,
  liveViews,
  filterSuspendedOnly,
  state,
  loadingError,
  groups,
  groupActions,
}) => {
  const { query, selectOpen, focusedIndex, setFocusedIndex } = useSchema()
  const { quest } = useContext(QuestContext)
  const allColumns = useSelector(selectors.query.getColumns)
  const activeSidebar = useSelector(selectors.console.getActiveSidebar)
  const tableDetailsTarget = useSelector(
    selectors.console.getTableDetailsTarget,
  )
  const {
    status: aiStatus,
    canUse,
    isConfigured,
    hasSchemaAccess,
  } = useAIStatus()

  const { handleExplainSchema } = useAIQuickActions()
  const { appendQuery } = useEditor()

  const [schemaTree, setSchemaTree] = useState<SchemaTree>({})
  const [openedContextMenu, setOpenedContextMenu] = useState<string | null>(
    null,
  )
  // Lives outside the rows: a status update can clear the suspension or
  // filter the row out while the dialog is open, and it must stay open.
  // The target is kept after closing, so the dialog stays mounted and its
  // close animation can play.
  const [suspensionDialogState, setSuspensionDialogState] = useState<{
    tableName: string
    kind: Exclude<TableKind, "view">
    open: boolean
  } | null>(null)
  const dispatch = useDispatch()

  const symbolColumnDetailsRef = useRef<Map<string, SymbolColumnDetails>>(
    new Map(),
  )
  const fetchedSymbolsRef = useRef<Set<string>>(new Set())
  const schemaTreeRef = useRef<SchemaTree>(schemaTree)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const rangeRef = useRef<ListRange | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  useRetainLastFocus({ virtuosoRef, focusedIndex, setFocusedIndex, wrapperRef })

  const tablesByKind = useMemo(() => {
    const byKind: Record<TableKind, TableWithColumnMatches[]> = {
      table: [],
      matview: [],
      liveview: [],
      view: [],
    }
    const normalizedQuery = query.toLowerCase()
    for (const table of tables) {
      if (filterSuspendedOnly && !(table.walEnabled && table.table_suspended)) {
        continue
      }
      const nameMatches = table.table_name
        .toLowerCase()
        .includes(normalizedQuery)
      const hasColumnMatches =
        !!query &&
        !!allColumns[table.table_name]?.some((column) =>
          column.column_name.toLowerCase().includes(normalizedQuery),
        )
      if (nameMatches || hasColumnMatches) {
        byKind[QuestDB.getTableKind(table)].push({
          ...table,
          hasColumnMatches,
        })
      }
    }
    for (const rows of Object.values(byKind)) {
      rows.sort((a, b) =>
        a.table_name.toLowerCase().localeCompare(b.table_name.toLowerCase()),
      )
    }
    return byKind
  }, [tables, query, filterSuspendedOnly, allColumns])

  const flattenedItems = useMemo(() => {
    const items: FlattenedTreeItem[] = []
    for (const node of Object.values(schemaTree)) {
      flattenTree(node, items, selectOpen)
    }
    return items
  }, [schemaTree, selectOpen])

  const getTableSchema = async (
    tableName: string,
    kind: TableKind,
  ): Promise<string | null> => {
    try {
      const response = await quest.showDDL(tableName, kind)

      if (response?.type === QuestDB.Type.DQL && response.data?.[0]?.ddl) {
        return response.data[0].ddl
      }
    } catch (_error) {
      toast.error(
        `Cannot fetch schema for ${getTableKindLabel(kind).toLowerCase()} '${tableName}'`,
      )
    }
    return null
  }

  const handleCopyQuery = async (tableName: string, kind: TableKind) => {
    void trackEvent(ConsoleEvent.SCHEMA_CONTEXT_COPY_DDL, { kind })
    const schema = await getTableSchema(tableName, kind)
    if (schema) {
      await copyToClipboard(schema)
      toast.success("Schema copied to clipboard")
    }
  }

  const fetchSymbolColumnDetails = useCallback(
    async (
      tableName: string,
      columnName: string,
    ): Promise<SymbolColumnDetails | null> => {
      try {
        const response = await quest.showSymbolColumnDetails(
          tableName,
          columnName,
        )
        if (
          response &&
          response.type === QuestDB.Type.DQL &&
          response.data.length > 0
        ) {
          return response.data[0]
        }
      } catch (error) {
        toast.error(
          `Cannot fetch column details from table '${tableName}' for column ${columnName}`,
        )
      }
      return null
    },
    [quest],
  )

  const getOrFetchSymbolDetails = useCallback(
    async (
      id: string,
      tableName: string,
      columnName: string,
    ): Promise<TreeNode[]> => {
      fetchedSymbolsRef.current.add(id)
      const cached = symbolColumnDetailsRef.current.get(id)
      if (cached) {
        return createSymbolDetailsNodes(cached, id)
      }

      const details = await fetchSymbolColumnDetails(tableName, columnName)
      if (details) {
        symbolColumnDetailsRef.current.set(id, details)
        return createSymbolDetailsNodes(details, id)
      }

      return []
    },
    [fetchSymbolColumnDetails],
  )

  const toggleNodeExpansion = useCallback(
    ({ id, kind, type, isExpanded, groupHeader }: TreeNode) => {
      const expanded = !isExpanded
      const isSymbol = kind === "column" && type === "SYMBOL"
      const children =
        isSymbol && expanded ? createSymbolDetailsPlaceholderNodes(id) : []
      if (isSymbol && !expanded) fetchedSymbolsRef.current.delete(id)

      let nextTree = schemaTree
      // Search force-expands groups, so toggling one must not touch its saved state
      const keys =
        query && groupHeader?.group ? [id] : setSectionExpanded(id, expanded)
      for (const key of keys) {
        nextTree = updateAndGetSchemaTree(nextTree, key, (node) => ({
          ...node,
          isExpanded: expanded,
          children: key === id && isSymbol ? children : node.children,
        }))
      }
      setSchemaTree(nextTree)
    },
    [query, schemaTree],
  )

  const navigateInTree = useCallback(
    (options: TreeNavigationOptions) => {
      if (!virtuosoRef.current) {
        return
      }
      const { to } = options

      switch (to) {
        case "start":
          virtuosoRef.current.scrollIntoView({
            index: 0,
            align: "start",
            done: () => setFocusedIndex(0),
          })
          break
        case "end":
          virtuosoRef.current.scrollIntoView({
            index: flattenedItems.length - 1,
            align: "end",
            done: () => setFocusedIndex(flattenedItems.length - 1),
          })
          break
        case "next": {
          const nextIndex = Math.min(
            flattenedItems.length - 1,
            options.index + 1,
          )
          virtuosoRef.current.scrollIntoView({
            index: nextIndex,
            done: () => setFocusedIndex(nextIndex),
          })
          break
        }
        case "previous": {
          const prevIndex = Math.max(0, options.index - 1)
          virtuosoRef.current.scrollIntoView({
            index: prevIndex,
            done: () => setFocusedIndex(prevIndex),
          })
          break
        }
        case "parent": {
          const parentIndex = flattenedItems[options.index]?.parentIndex
          if (parentIndex != null) {
            virtuosoRef.current.scrollIntoView({
              index: parentIndex,
              done: () => setFocusedIndex(parentIndex),
            })
          }
          break
        }
        case "pageUp": {
          if (!rangeRef.current) return
          const { startIndex: upStart, endIndex: upEnd } = rangeRef.current
          const upRangeLength = upEnd - upStart
          const upIndex =
            focusedIndex !== -1 && focusedIndex !== upStart
              ? upStart
              : Math.max(0, upStart - upRangeLength)
          virtuosoRef.current.scrollIntoView({
            index: upIndex,
            align: "start",
            done: () => setFocusedIndex(upIndex),
          })
          break
        }
        case "pageDown": {
          if (!rangeRef.current) return
          const { startIndex: downStart, endIndex: downEnd } = rangeRef.current
          const downRangeLength = downEnd - downStart
          const downIndex =
            focusedIndex !== -1 && focusedIndex !== downEnd
              ? downEnd
              : Math.min(flattenedItems.length - 1, downEnd + downRangeLength)
          virtuosoRef.current.scrollIntoView({
            index: downIndex,
            align: "end",
            done: () => setFocusedIndex(downIndex),
          })
          break
        }
        default:
          break
      }
    },
    [flattenedItems, virtuosoRef, rangeRef, focusedIndex, setFocusedIndex],
  )

  const renderRow = useCallback(
    (index: number) => {
      const { node: item, level } = flattenedItems[index]
      if (
        item.kind === "column" &&
        item.isExpanded &&
        item.type === "SYMBOL" &&
        item.table &&
        !fetchedSymbolsRef.current.has(item.id) &&
        item.children.some((child) => child.isLoading)
      ) {
        void getOrFetchSymbolDetails(
          item.id,
          item.table.table_name,
          item.name,
        ).then((children) => {
          setSchemaTree((currentTree) =>
            updateAndGetSchemaTree(currentTree, item.id, (node) => ({
              ...node,
              children,
            })),
          )
        })
      }

      if (item.kind === "detail") {
        return (
          <Row
            level={level}
            kind="detail"
            index={index}
            name={item.value ? `${item.name}:` : item.name}
            value={item.value}
            isLoading={item.isLoading}
            id={item.id}
            onExpandCollapse={() => {}}
            navigateInTree={navigateInTree}
          />
        )
      }

      if (item.kind === "folder") {
        const isSection = level === 1
        const FolderRow = isSection ? SectionHeader : Row
        const header = item.groupHeader
        const hasContextMenu = Boolean(groupActions && header)
        const row = (
          <FolderRow
            hasContextMenu={hasContextMenu}
            $disabled={
              isSection && !hasContextMenu && item.children.length === 0
            }
            kind="folder"
            level={level}
            index={index}
            name={item.name}
            expanded={item.isExpanded}
            data-hook={
              isSection
                ? `${item.isExpanded ? "collapse" : "expand"}-${sectionHookLabels[item.id]}`
                : undefined
            }
            onExpandCollapse={() => toggleNodeExpansion(item)}
            id={item.id}
            navigateInTree={navigateInTree}
          />
        )
        if (!groupActions || !header) return row

        return (
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div>{row}</div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <MenuItem
                disabled={groupActions.pending}
                onSelect={() => groupActions.edit(header.kind, header.group)}
              >
                {header.group ? "Delete group\u2026" : "New group\u2026"}
              </MenuItem>
            </ContextMenuContent>
          </ContextMenu>
        )
      }

      if (
        item.kind === "table" ||
        item.kind === "matview" ||
        item.kind === "view" ||
        item.kind === "liveview"
      ) {
        // A view's WAL can suspend (its ALTER VIEW ... AS definition change is
        // a WAL transaction), but no ALTER grammar can resume it
        const suspendableKind = item.kind === "view" ? null : item.kind
        const kind = item.kind
        const section =
          groupActions && !groupActions.pending && openedContextMenu === item.id
            ? groups[kind]
            : undefined
        const objectIds = section && item.table ? [item.table.id] : undefined
        const moveTargets = objectIds && getMoveTargets(section, objectIds)
        const canSuspend = suspendableKind !== null
        const liveViewFailure = item.liveViewData
          ? getLiveViewFailure(item.liveViewData)
          : null
        const handleOpenDetailsDrawer = () => {
          if (
            activeSidebar?.type === "tableDetails" &&
            tableDetailsTarget?.tableName === item.name
          ) {
            dispatch(actions.console.closeSidebar())
            return
          }
          void trackEvent(ConsoleEvent.TABLE_DETAILS_OPEN, {
            kind: item.kind,
          })
          dispatch(
            actions.console.pushSidebarHistory({
              type: "tableDetails",
              payload: { tableName: item.name, kind: item.kind as TableKind },
            }),
          )
          setTimeout(() => setFocusedIndex(index))
        }
        return (
          <>
            <ContextMenu
              onOpenChange={(open) => {
                if (open) {
                  void trackEvent(ConsoleEvent.SCHEMA_CONTEXT_MENU_OPEN, {
                    kind: item.kind,
                  })
                }
                setOpenedContextMenu(open ? item.id : null)
              }}
            >
              <ContextMenuTrigger>
                <>
                  <TableRow
                    level={level}
                    $contextMenuOpen={openedContextMenu === item.id}
                    kind={item.kind}
                    name={item.name}
                    index={index}
                    expanded={item.isExpanded}
                    onExpandCollapse={() => toggleNodeExpansion(item)}
                    onOpenDetailsDrawer={handleOpenDetailsDrawer}
                    navigateInTree={navigateInTree}
                    partitionBy={item.partitionBy}
                    walEnabled={item.walEnabled}
                    designatedTimestamp={item.designatedTimestamp}
                    id={item.id}
                    errors={[
                      ...(item.matViewData?.view_status === "invalid"
                        ? [
                            `Materialized view is invalid${item.matViewData.invalidation_reason ? `: ${item.matViewData.invalidation_reason}` : ""}`,
                          ]
                        : []),
                      ...(item.viewData?.view_status === "invalid"
                        ? [
                            `View is invalid${item.viewData.invalidation_reason ? `: ${item.viewData.invalidation_reason}` : ""}`,
                          ]
                        : []),
                      ...(liveViewFailure ? [liveViewFailure.message] : []),
                      ...(item.table?.table_suspended ? [`Suspended`] : []),
                    ]}
                  />
                </>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <MenuItem
                  data-hook="table-context-menu-view-details"
                  onClick={handleOpenDetailsDrawer}
                  icon={<InfoIcon size={16} />}
                >
                  View details
                </MenuItem>
                <MenuItem
                  data-hook="table-context-menu-copy-schema"
                  onClick={async () =>
                    await handleCopyQuery(item.name, item.kind as TableKind)
                  }
                  icon={<FileCopy size={16} />}
                >
                  Copy schema
                </MenuItem>
                {groupActions &&
                  objectIds &&
                  moveTargets &&
                  moveTargets.destinations.length > 0 && (
                    <ContextMenuSub>
                      <ContextMenuSubTrigger>
                        Move to group
                      </ContextMenuSubTrigger>
                      <ContextMenuSubContent>
                        {moveTargets.destinations.map(({ id, name }) => (
                          <MenuItem
                            key={id}
                            onSelect={() =>
                              groupActions.move(kind, objectIds, id)
                            }
                          >
                            {name}
                          </MenuItem>
                        ))}
                      </ContextMenuSubContent>
                    </ContextMenuSub>
                  )}
                {groupActions &&
                  moveTargets &&
                  moveTargets.groupedIds.length > 0 && (
                    <MenuItem
                      onSelect={() =>
                        groupActions.move(kind, moveTargets.groupedIds, null)
                      }
                    >
                      Remove from group
                    </MenuItem>
                  )}
                {(item.kind === "table" || item.kind === "matview") && (
                  <span
                    title={
                      item.kind === "table" &&
                      (!item.table?.designatedTimestamp ||
                        !item.table?.walEnabled)
                        ? "Only WAL tables with a designated timestamp can be used as a materialized view base"
                        : undefined
                    }
                  >
                    <MenuItem
                      data-hook="table-context-menu-create-matview"
                      onClick={async () => {
                        void trackEvent(
                          ConsoleEvent.SCHEMA_CONTEXT_CREATE_MATVIEW,
                          { kind: item.kind },
                        )
                        const sourceDDL = await getTableSchema(
                          item.name,
                          item.kind as "table" | "matview",
                        )
                        if (!sourceDDL) return
                        try {
                          const existingNames = tables.map((t) => t.table_name)
                          const ddl = generateMatViewDDL(
                            sourceDDL,
                            existingNames,
                          )
                          appendQuery(ddl)
                        } catch (e) {
                          console.error(e)
                          toast.error(
                            e instanceof Error
                              ? `Failed to generate materialized view DDL: ${e.message}`
                              : "Failed to generate materialized view DDL",
                          )
                        }
                      }}
                      icon={<MaterializedViewIcon size="16px" />}
                      disabled={
                        item.kind === "table" &&
                        (!item.table?.designatedTimestamp ||
                          !item.table?.walEnabled)
                      }
                    >
                      Create materialized view
                    </MenuItem>
                  </span>
                )}
                {isConfigured && (
                  <MenuItem
                    data-hook="table-context-menu-explain-schema"
                    onClick={async () => {
                      if (item.table?.id == null) {
                        toast.error("Cannot find table ID")
                        return
                      }
                      void trackEvent(ConsoleEvent.SCHEMA_CONTEXT_EXPLAIN, {
                        kind: item.kind,
                      })
                      await handleExplainSchema(
                        item.table.id,
                        item.name,
                        item.kind as TableKind,
                        {
                          partitionBy: item.partitionBy,
                          walEnabled: item.walEnabled,
                          designatedTimestamp: item.designatedTimestamp,
                        },
                      )
                    }}
                    icon={<AISparkle size={16} variant="filled" />}
                    disabled={
                      !canUse ||
                      !hasSchemaAccess ||
                      isBlockingAIStatus(aiStatus)
                    }
                  >
                    Explain schema with AI
                  </MenuItem>
                )}
                {canSuspend && (
                  <MenuItem
                    data-hook="table-context-menu-resume-wal"
                    onClick={() => {
                      void trackEvent(ConsoleEvent.SCHEMA_CONTEXT_RESUME_WAL)
                      if (item.table?.table_suspended && suspendableKind) {
                        setTimeout(() =>
                          setSuspensionDialogState({
                            tableName: item.name,
                            kind: suspendableKind,
                            open: true,
                          }),
                        )
                      }
                    }}
                    icon={<Restart size={16} />}
                    disabled={!item.table?.table_suspended}
                  >
                    Resume WAL
                  </MenuItem>
                )}
              </ContextMenuContent>
            </ContextMenu>
          </>
        )
      }

      if (item.kind === "column") {
        return (
          <Row
            kind="column"
            level={level}
            name={item.name}
            index={index}
            expanded={item.isExpanded}
            onExpandCollapse={() => toggleNodeExpansion(item)}
            designatedTimestamp={item.designatedTimestamp}
            type={item.type}
            isLoading={item.isLoading}
            id={item.id}
            navigateInTree={navigateInTree}
          />
        )
      }

      return null
    },
    [
      activeSidebar,
      tableDetailsTarget,
      flattenedItems,
      toggleNodeExpansion,
      openedContextMenu,
      navigateInTree,
      getOrFetchSymbolDetails,
      groupActions,
      groups,
    ],
  )

  const matViewsByName = useMemo(
    () => indexViews(materializedViews),
    [materializedViews],
  )
  const viewsByName = useMemo(() => indexViews(views), [views])
  const liveViewsByName = useMemo(() => indexViews(liveViews), [liveViews])

  useEffect(() => {
    if (state.view === View.ready) {
      const createTableNodes = (
        groupTables: TableWithColumnMatches[],
        parentId: string,
        kind: TableKind,
      ): TreeNode[] =>
        groupTables.map((table) =>
          createTableNode(
            table,
            parentId,
            kind,
            {
              matViewData:
                kind === "matview"
                  ? matViewsByName.get(table.table_name)
                  : undefined,
              viewData:
                kind === "view" ? viewsByName.get(table.table_name) : undefined,
              liveViewData:
                kind === "liveview"
                  ? liveViewsByName.get(table.table_name)
                  : undefined,
            },
            allColumns[table.table_name] ?? [],
            table.hasColumnMatches,
          ),
        )

      const createSection = (
        sectionKey: string,
        objects: TableWithColumnMatches[],
        kind: TableKind,
      ): TreeNode => {
        const preferences = groups[kind]
        let children: TreeNode[]
        if (preferences?.groups.length) {
          const ungrouped: TableWithColumnMatches[] = []
          const groupsById = new Map<
            string,
            { group: SchemaGroup; members: TableWithColumnMatches[] }
          >()
          for (const group of preferences.groups) {
            groupsById.set(group.id, { group, members: [] })
          }
          for (const object of objects) {
            const members =
              groupsById.get(preferences.assignments[object.id])?.members ??
              ungrouped
            members.push(object)
          }
          children = createTableNodes(ungrouped, sectionKey, kind)
          for (const { group, members } of groupsById.values()) {
            const id = getGroupKey(sectionKey, group.id)
            children.push({
              id,
              kind: "folder",
              name: `${group.name} (${members.length})`,
              isExpanded:
                members.length > 0 &&
                (Boolean(query) || getSectionExpanded(id)),
              groupHeader: { kind, group },
              children: createTableNodes(members, id, kind),
            })
          }
        } else {
          children = createTableNodes(objects, sectionKey, kind)
        }

        return {
          id: sectionKey,
          kind: "folder",
          name: `${getTableKindLabel(kind)}s (${objects.length})`,
          isExpanded:
            children.length > 0 &&
            ((Boolean(preferences?.groups.length) && Boolean(query)) ||
              getSectionExpanded(sectionKey)),
          groupHeader: { kind },
          children,
        }
      }

      const newTree: SchemaTree = {
        [TABLES_GROUP_KEY]: createSection(
          TABLES_GROUP_KEY,
          tablesByKind.table,
          "table",
        ),
        [MATVIEWS_GROUP_KEY]: createSection(
          MATVIEWS_GROUP_KEY,
          tablesByKind.matview,
          "matview",
        ),
        [LIVEVIEWS_GROUP_KEY]: createSection(
          LIVEVIEWS_GROUP_KEY,
          tablesByKind.liveview,
          "liveview",
        ),
        [VIEWS_GROUP_KEY]: createSection(
          VIEWS_GROUP_KEY,
          tablesByKind.view,
          "view",
        ),
      }

      fetchedSymbolsRef.current.clear()
      setSchemaTree(newTree)
    }
  }, [
    state.view,
    tablesByKind,
    matViewsByName,
    viewsByName,
    liveViewsByName,
    allColumns,
    groups,
    query,
  ])

  useEffect(() => {
    symbolColumnDetailsRef.current.clear()
    fetchedSymbolsRef.current.clear()
  }, [allColumns])

  useEffect(() => {
    schemaTreeRef.current = schemaTree
  }, [schemaTree])

  const suspensionDialog = suspensionDialogState && (
    <SuspensionDialog
      key={`${suspensionDialogState.kind}:${suspensionDialogState.tableName}`}
      tableName={suspensionDialogState.tableName}
      kind={suspensionDialogState.kind}
      open={suspensionDialogState.open}
      onOpenChange={(open) => {
        setSuspensionDialogState((prev) => prev && { ...prev, open })
      }}
    />
  )

  // One tree position for the dialog in every view state, so a schema reload
  // cannot remount it and reset its state
  return (
    <>
      {state.view === View.loading ? (
        <Loading />
      ) : state.view === View.error ? (
        loadingError ? (
          <LoadingError error={loadingError} />
        ) : (
          <FlexSpacer />
        )
      ) : (
        <div ref={wrapperRef} style={{ height: "100%" }}>
          <Virtuoso
            totalCount={flattenedItems.length}
            ref={virtuosoRef}
            data-hook="schema-tree"
            rangeChanged={(newRange) => {
              rangeRef.current = newRange
            }}
            data={flattenedItems}
            itemContent={(index) => renderRow(index)}
            style={{ height: "100%" }}
          />
        </div>
      )}
      {suspensionDialog}
    </>
  )
}

export default VirtualTables
