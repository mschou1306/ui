import type {
  GroupOperation,
  GroupSection,
  SchemaGroup,
  SchemaGroupsSnapshot,
} from "../../utils/questdb/types"

export type SharedSchemaGroups = {
  sections: SchemaGroupsSnapshot["sections"]
  refresh: () => void
} & (
  | { status: "loading" }
  | { status: "readonly" }
  | { status: "unavailable"; error: string }
  | {
      status: "editable"
      apply: (operation: GroupOperation) => Promise<"saved" | "conflict">
    }
)

// Keep in sync with the API's SchemaGroupsRequest.MAX_MOVE_SIZE.
export const MAX_GROUP_MOVE_OBJECTS = 1024

export const getMoveLimitError = (objectCount: number) =>
  objectCount > MAX_GROUP_MOVE_OBJECTS
    ? `Move no more than ${MAX_GROUP_MOVE_OBJECTS} objects at a time.`
    : undefined

export const getGroupKey = (sectionKey: string, groupId: string) =>
  `${sectionKey}:group:${encodeURIComponent(groupId)}`

export const getMoveTargets = (
  section: GroupSection | undefined,
  ids: number[],
) => {
  if (!section || ids.length === 0) {
    return { destinations: [], groupedIds: [] }
  }

  let commonGroupId: string | undefined = section.assignments[ids[0]]
  const groupedIds: number[] = []

  for (const objectId of ids) {
    const groupId = section.assignments[objectId]
    if (groupId !== commonGroupId) commonGroupId = undefined
    if (groupId !== undefined) groupedIds.push(objectId)
  }

  return {
    destinations:
      commonGroupId === undefined
        ? section.groups
        : section.groups.filter(({ id }) => id !== commonGroupId),
    groupedIds,
  }
}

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
