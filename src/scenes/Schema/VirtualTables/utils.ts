import { getSectionExpanded } from "../localStorageUtils"
import type {
  InformationSchemaColumn,
  SymbolColumnDetails,
} from "../../../utils/questdb/types"
import { TreeNode, SchemaTree, FlattenedTreeItem } from "."
import * as QuestDB from "../../../utils/questdb"

export const createSymbolDetailsNodes = (
  details: SymbolColumnDetails,
  parentId: string,
): TreeNode[] => {
  return [
    {
      id: `${parentId}:indexed`,
      kind: "detail",
      name: "Indexed",
      value: details.indexed ? "Yes" : "No",
      children: [],
    },
    {
      id: `${parentId}:symbolCapacity`,
      kind: "detail",
      name: "Symbol capacity",
      value: details.symbolCapacity.toString(),
      children: [],
    },
    {
      id: `${parentId}:symbolCached`,
      kind: "detail",
      name: "Cached",
      value: details.symbolCached ? "Yes" : "No",
      children: [],
    },
  ]
}

export const createSymbolDetailsPlaceholderNodes = (
  parentId: string,
): TreeNode[] => {
  return [
    {
      id: `${parentId}:indexed`,
      kind: "detail",
      name: "Indexed",
      isLoading: true,
      value: "Loading...",
      children: [],
    },
    {
      id: `${parentId}:symbolCapacity`,
      kind: "detail",
      name: "Symbol capacity",
      isLoading: true,
      value: "Loading...",
      children: [],
    },
    {
      id: `${parentId}:symbolCached`,
      kind: "detail",
      name: "Cached",
      isLoading: true,
      value: "Loading...",
      children: [],
    },
  ]
}

const createColumnNodes = (
  table: QuestDB.Table,
  parentId: string,
  columns: InformationSchemaColumn[],
): TreeNode[] => {
  return columns.map((column) => {
    const columnId = `${parentId}:${column.column_name}`
    const isExpanded = getSectionExpanded(columnId)

    const columnNode: TreeNode = {
      id: columnId,
      kind: "column",
      table,
      name: column.column_name,
      isExpanded,
      designatedTimestamp: table.designatedTimestamp,
      type: column.data_type,
      children:
        isExpanded && column.data_type === "SYMBOL"
          ? createSymbolDetailsPlaceholderNodes(columnId)
          : [],
    }

    return columnNode
  })
}

const createStorageDetailsNodes = (
  table: QuestDB.Table,
  parentId: string,
  kind: QuestDB.TableKind,
): TreeNode[] => {
  const partitionByNode: TreeNode = {
    id: `${parentId}:partitionBy`,
    kind: "detail",
    name: "Partitioning",
    value:
      table.partitionBy && table.partitionBy !== "NONE"
        ? `By ${table.partitionBy.toLowerCase()}`
        : "None",
    children: [],
  }
  const walNode: TreeNode = {
    id: `${parentId}:walEnabled`,
    kind: "detail",
    name: "WAL",
    value: table.walEnabled ? "Enabled" : "Disabled",
    children: [],
  }
  return kind === "liveview" ? [partitionByNode] : [partitionByNode, walNode]
}

export const createTableNode = (
  table: QuestDB.Table,
  parentId: string,
  kind: QuestDB.TableKind,
  materializedViews: QuestDB.MaterializedView[] | undefined,
  views: QuestDB.View[] | undefined,
  liveViews: QuestDB.LiveView[] | undefined,
  tableColumns: InformationSchemaColumn[],
): TreeNode => {
  const tableId = `${parentId}:${table.table_name}`
  const matViewData =
    kind === "matview"
      ? materializedViews?.find((mv) => mv.view_name === table.table_name)
      : undefined
  const viewData =
    kind === "view"
      ? views?.find((v) => v.view_name === table.table_name)
      : undefined
  const liveViewData =
    kind === "liveview"
      ? liveViews?.find((lv) => lv.view_name === table.table_name)
      : undefined

  const columnsId = `${tableId}:columns`
  const baseTablesId = `${tableId}:baseTables`
  const storageDetailsId = `${tableId}:storageDetails`

  const tableNode: TreeNode = {
    id: tableId,
    kind,
    name: table.table_name,
    table,
    matViewData,
    viewData,
    liveViewData,
    isExpanded: getSectionExpanded(tableId),
    partitionBy: table.partitionBy,
    walEnabled: table.walEnabled,
    designatedTimestamp: table.designatedTimestamp,
    children: [
      {
        id: columnsId,
        kind: "folder",
        name: "Columns",
        table,
        isExpanded: getSectionExpanded(columnsId),
        children: createColumnNodes(table, columnsId, tableColumns),
      },
      // Only show storage details for stored kinds (not for regular views)
      ...(kind !== "view"
        ? [
            {
              id: storageDetailsId,
              kind: "folder" as const,
              name: "Storage details",
              isExpanded: getSectionExpanded(storageDetailsId),
              children: createStorageDetailsNodes(
                table,
                storageDetailsId,
                kind,
              ),
            },
          ]
        : []),
    ],
  }

  const baseTableName =
    matViewData?.base_table_name ?? liveViewData?.base_table_name
  if (baseTableName) {
    tableNode.children.push({
      id: baseTablesId,
      kind: "folder",
      name: "Base tables",
      isExpanded: getSectionExpanded(baseTablesId),
      children: [
        {
          id: `${baseTablesId}:${baseTableName}`,
          kind: "detail",
          name: baseTableName,
          children: [],
        },
      ],
    })
  }

  return tableNode
}

export const getNodeFromSchemaTree = (
  schemaTree: SchemaTree,
  id: string,
): { node: TreeNode; parent: SchemaTree | TreeNode } | undefined => {
  const [sectionPart1, sectionPart2, sectionPart3] = id.split(":")
  const section = `${sectionPart1}:${sectionPart2}:${sectionPart3}`
  let currentNode = schemaTree[section]

  if (!currentNode) {
    return undefined
  }

  let parent: SchemaTree | TreeNode = schemaTree

  while (currentNode.id !== id) {
    let child: TreeNode | undefined
    for (const candidate of currentNode.children) {
      if (
        (id === candidate.id || id.startsWith(`${candidate.id}:`)) &&
        (!child || candidate.id.length > child.id.length)
      ) {
        child = candidate
      }
    }
    if (!child) {
      return undefined
    }
    parent = currentNode
    currentNode = child
  }
  return { node: currentNode, parent }
}

export const updateAndGetSchemaTree = (
  schemaTree: SchemaTree,
  id: string,
  update: (node: TreeNode) => TreeNode,
): SchemaTree => {
  const result = getNodeFromSchemaTree(schemaTree, id)
  if (!result) {
    return schemaTree
  }

  const { node, parent } = result
  const newTree = { ...schemaTree }
  if (node) {
    const updatedNode = update(node)
    if (parent.id) {
      parent.children = (parent.children as TreeNode[]).map(
        (child: TreeNode) => (child.id === id ? updatedNode : child),
      )
    } else {
      newTree[id] = updatedNode
    }
  }

  return newTree
}

export const findRowIndexById = (
  flattenedItems: FlattenedTreeItem[],
  id: string,
) => {
  return flattenedItems.findIndex(({ node }) => node.id === id)
}

export const flattenTree = (
  node: TreeNode,
  items: FlattenedTreeItem[],
  level = 1,
  parentIndex: number | null = null,
) => {
  const index = items.length
  items.push({ node, level, parentIndex })
  if (node.isExpanded) {
    for (const child of node.children) {
      flattenTree(child, items, level + 1, index)
    }
  }
}
