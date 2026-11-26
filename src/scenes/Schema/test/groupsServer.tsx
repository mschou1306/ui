import React, { useReducer } from "react"
import Schema from "../index"
import type { TableKind } from "../../../utils/questdb/types"
import {
  validateGroupName,
  type GroupOperation,
  type GroupSection,
  type SchemaGroup,
} from "../schemaGroups"

type CatalogRow = Record<string, unknown>

const sortGroups = (groups: SchemaGroup[]) =>
  [...groups].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  )

// In-memory stand-in for the shared layout: versioned, one section per kind
export const createGroupsServer = (catalog: { tables: CatalogRow[] }) => {
  catalog.tables = catalog.tables.map((row, index) => ({
    ...row,
    id: index + 1,
  }))
  const idByName = new Map(
    catalog.tables.map((row) => [row.table_name as string, row.id as number]),
  )
  const nameById = new Map([...idByName].map(([name, id]) => [id, name]))

  let version = 0
  let nextGroupId = 0
  const createGroup = (name: string): SchemaGroup => ({
    id: `group-${++nextGroupId}`,
    name,
  })
  const emptySection = (): GroupSection => ({ groups: [], assignments: {} })
  let sections: Record<TableKind, GroupSection> = {
    table: emptySection(),
    matview: emptySection(),
    view: emptySection(),
    liveview: emptySection(),
  }

  const replace = (kind: TableKind, section: GroupSection) => {
    sections = { ...sections, [kind]: section }
    version += 1
  }

  return {
    get version() {
      return String(version)
    },
    get sections() {
      return sections
    },
    seed(
      kind: TableKind,
      groups: string[],
      membersByName: Record<string, string> = {},
    ) {
      const seeded = sortGroups(groups.map(createGroup))
      const groupByName = new Map(seeded.map((group) => [group.name, group]))
      replace(kind, {
        groups: seeded,
        assignments: Object.fromEntries<string>(
          Object.entries(membersByName).map(([name, group]) => [
            idByName.get(name) as number,
            groupByName.get(group)!.id,
          ]),
        ),
      })
    },
    // Members keyed by object name, for assertions
    layout(kind: TableKind) {
      const { groups, assignments } = sections[kind]
      return {
        groups: groups.map((group) => group.name),
        members: Object.fromEntries<string>(
          Object.entries(assignments).map(([id, group]) => [
            nameById.get(Number(id)) as string,
            groups.find((candidate) => candidate.id === group)!.name,
          ]),
        ),
      }
    },
    apply(
      expected: string,
      operation: GroupOperation,
    ): Promise<"saved" | "conflict"> {
      if (expected !== this.version) return Promise.resolve("conflict")
      const { groups, assignments } = sections[operation.kind]
      if (operation.type === "create") {
        const result = validateGroupName(groups, operation.name)
        if (!result.ok) return Promise.reject(new Error(result.error))
        replace(operation.kind, {
          groups: sortGroups([...groups, createGroup(result.groupName)]),
          assignments,
        })
      } else if (operation.type === "delete") {
        replace(operation.kind, {
          groups: groups.filter((group) => group.id !== operation.groupId),
          assignments: Object.fromEntries(
            Object.entries(assignments).filter(
              ([, group]) => group !== operation.groupId,
            ),
          ),
        })
      } else {
        const next = { ...assignments }
        for (const id of operation.objectIds) {
          if (operation.groupId === null) delete next[id]
          else next[id] = operation.groupId
        }
        replace(operation.kind, { groups, assignments: next })
      }
      return Promise.resolve("saved")
    },
  }
}

export type GroupsServer = ReturnType<typeof createGroupsServer>

export const GroupedSchema = ({ groups }: { groups: GroupsServer }) => {
  const [, rerender] = useReducer((count: number) => count + 1, 0)
  return (
    <Schema
      open
      sharedGroups={{
        status: "editable",
        version: groups.version,
        sections: groups.sections,
        refresh: () => undefined,
        apply: async (expected, operation) => {
          const result = await groups.apply(expected, operation)
          rerender()
          return result
        },
      }}
    />
  )
}
