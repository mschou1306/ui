import type {
  GroupOperation,
  GroupSection,
  SchemaGroup,
  TableKind,
} from "../../../utils/questdb/types"
import type { schemaServer } from "./schemaHarness"

export const createGroupsServer = (
  catalog: ReturnType<typeof schemaServer>,
) => {
  catalog.tables = catalog.tables.map((row, index) => ({
    ...row,
    id: index + 1,
  }))
  const idByName = new Map(
    catalog.tables.map((row) => [row.table_name as string, row.id as number]),
  )

  let nextGroupId = 0
  let version = 1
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
  }

  const snapshot = () =>
    Response.json({ editable: true, version: String(version), sections })

  const server = {
    get sections() {
      return sections
    },
    seed(
      kind: TableKind,
      groups: string[],
      membersByName: Record<string, string> = {},
    ) {
      const seeded = groups.map(createGroup)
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
    get(): Response | Promise<Response> {
      return snapshot()
    },
    post(
      operation: GroupOperation & { version: string },
    ): Response | Promise<Response> {
      if (operation.version !== String(version)) {
        return new Response(null, { status: 409 })
      }
      const { groups, assignments } = sections[operation.kind]
      if (operation.type === "create") {
        replace(operation.kind, {
          groups: [...groups, createGroup(operation.name)],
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
      version++
      return snapshot()
    },
  }
  catalog.schemaGroups = (init) => {
    if (init?.method !== "POST") return server.get()
    if (typeof init.body !== "string") throw new Error("Expected a JSON body")
    const operation = JSON.parse(init.body) as GroupOperation & {
      version: string
    }
    return server.post(operation)
  }
  return server
}

export type GroupsServer = ReturnType<typeof createGroupsServer>
