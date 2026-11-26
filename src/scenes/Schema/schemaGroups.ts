import type { TableKind } from "../../utils/questdb/types"

export const groupKinds: TableKind[] = ["table", "matview", "view", "liveview"]

export type SchemaGroup = { id: string; name: string }

export type GroupOperation = { kind: TableKind } & (
  | { type: "create"; name: string }
  | { type: "delete"; groupId: string }
  | { type: "move"; objectIds: number[]; groupId: string | null }
)

export type GroupSection = {
  groups: SchemaGroup[]
  assignments: Record<number, string>
}

export type SharedSchemaGroups = {
  sections: Partial<Record<TableKind, GroupSection>>
  // The adapter owns reads and keeps snapshots scoped to the current session.
  refresh: () => void
} & (
  | { status: "readonly" }
  | { status: "unavailable"; error: string }
  | {
      status: "editable"
      version: string
      // Publish the updated snapshot on success and refresh it on conflict.
      apply: (
        version: string,
        operation: GroupOperation,
      ) => Promise<"saved" | "conflict">
    }
)

export const getGroupKey = (sectionKey: string, groupId: string) =>
  `${sectionKey}:group:${encodeURIComponent(groupId)}`

export const validateGroupName = (groups: SchemaGroup[], name: string) => {
  const groupName = name.trim()
  const normalized = groupName.toLowerCase()
  if (!groupName) {
    return { ok: false, error: "Enter a group name." } as const
  }
  if (groups.some((existing) => existing.name.toLowerCase() === normalized)) {
    return {
      ok: false,
      error: "A group with this name already exists.",
    } as const
  }
  return { ok: true, groupName } as const
}
