// @vitest-environment jsdom
import {
  writeClipboard,
  all,
  expand,
  get,
  hover,
  mountSchema,
  names,
  query,
  schemaServer,
  tableTitle,
} from "./test/schemaHarness"
import { table } from "./TableDetailsDrawer/test/catalogFixtures"
import { setSectionExpanded, TABLES_GROUP_KEY } from "./localStorageUtils"
import { createGroupsServer, type GroupsServer } from "./test/groupsServer"
import { getGroupKey } from "./schemaGroups"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, it, expect, vi } from "vitest"
import { eventBus } from "../../modules/EventBus"
import { EventType } from "../../modules/EventBus/types"

const filter = () =>
  document.querySelector<HTMLInputElement>('input[name="table_filter"]')!
const key = async (value: string) => userEvent.keyboard(`{${value}}`)
const rowContaining = (text: string | RegExp) =>
  screen.getByText(text).closest<HTMLElement>("[data-id]")!

describe("schema filtering and selection", () => {
  it("filters the exact table name and restores all names when cleared", async () => {
    // Given
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    await mountSchema()
    // When
    await userEvent.type(filter(), "btc_trades")
    // Then
    await waitFor(() => expect(all("schema-table-title")).toHaveLength(1))
    expect(get("schema-table-title")).toHaveTextContent("btc_trades")
    // When
    await userEvent.click(get("schema-search-clear-button"))
    // Then
    await waitFor(() => expect(all("schema-table-title")).toHaveLength(4))
    names.forEach((name) => expect(tableTitle(name)).toBeInTheDocument())
    expect(query("schema-search-clear-button")).not.toBeInTheDocument()
  })

  it("finds matching columns and clears automatic table expansion", async () => {
    // Given
    const server = schemaServer()
    server.tables = [table("contains_magicword"), table("contains_simpleword")]
    server.columns = [
      {
        table_name: "contains_magicword",
        ordinal_position: 1,
        column_name: "magicword",
        data_type: "STRING",
      },
      {
        table_name: "contains_magicword",
        ordinal_position: 2,
        column_name: "ts",
        data_type: "TIMESTAMP",
      },
      {
        table_name: "contains_simpleword",
        ordinal_position: 1,
        column_name: "simpleword",
        data_type: "STRING",
      },
    ]
    await mountSchema()
    // When / Then
    for (const word of ["magicword", "simpleword"]) {
      await userEvent.type(filter(), word)
      await waitFor(() =>
        expect(
          document.querySelectorAll('[data-search-match="true"]'),
        ).toHaveLength(2),
      )
      expect(get("schema-table-title")).toHaveTextContent(`contains_${word}`)
      expect(get("schema-column-title")).toHaveTextContent(word)
      await userEvent.click(get("schema-search-clear-button"))
      await waitFor(() => expect(all("schema-table-title")).toHaveLength(2))
      expect(
        document.querySelector('[data-expanded="true"][data-kind="table"]'),
      ).not.toBeInTheDocument()
    }
    await userEvent.type(filter(), "ts")
    await waitFor(() => expect(all("schema-table-title")).toHaveLength(1))
    expect(get("schema-table-title")).toHaveTextContent("contains_magicword")
    expect(
      document.querySelector('[data-kind="column"][data-search-match="true"]'),
    ).toHaveTextContent("ts")
  })

  it("selects, deselects, and toggles all table schemas before copying", async () => {
    // Given
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    await mountSchema()
    await userEvent.click(get("schema-select-button"))
    const copy = screen.getByRole("button", {
      name: "Copy schemas to clipboard",
    })
    expect(copy).toBeDisabled()
    // When / Then
    await userEvent.click(tableTitle("btc_trades"))
    expect(copy).toBeEnabled()
    await userEvent.click(tableTitle("btc_trades"))
    expect(copy).toBeDisabled()
    await userEvent.click(get("schema-select-all-button"))
    await userEvent.click(get("schema-select-all-button"))
    expect(copy).toBeDisabled()
    await userEvent.click(get("schema-select-all-button"))
    await userEvent.click(copy)
    await waitFor(() =>
      expect(
        server.queries.filter((sql) => sql.startsWith("SHOW CREATE")),
      ).toHaveLength(4),
    )
    await waitFor(() => expect(copy).not.toBeInTheDocument())
    expect(get("schema-select-button")).toBeInTheDocument()
    await waitFor(() => expect(writeClipboard).toHaveBeenCalledOnce())
  })
})

const mountGrouped = async (
  server: ReturnType<typeof schemaServer>,
  seed: (groups: GroupsServer) => void = () => undefined,
) => {
  const groups = createGroupsServer(server)
  seed(groups)
  await mountSchema()
  await screen.findByRole("button", { name: /More actions for Tables/ })
  return groups
}

describe("schema groups", () => {
  it("leaves grouping controls hidden on unsupported servers", async () => {
    schemaServer()
    await mountSchema()
    expect(
      screen.queryByRole("button", { name: /More actions for/ }),
    ).not.toBeInTheDocument()
    fireEvent.contextMenu(tableTitle("btc_trades"))
    expect(
      screen.getByRole("menuitem", { name: "View details" }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: "Move to group" }),
    ).not.toBeInTheDocument()
  })

  it("opens the group menu from a visible more-actions control", async () => {
    await mountGrouped(schemaServer())

    await userEvent.click(
      screen.getByRole("button", { name: /More actions for Tables/ }),
    )

    expect(
      screen.getByRole("menuitem", { name: "New group…" }),
    ).toBeInTheDocument()
  })

  it("opens the group menu with keyboard activation", async () => {
    await mountGrouped(schemaServer())
    const trigger = screen.getByRole("button", {
      name: /More actions for Tables/,
    })
    trigger.focus()

    await userEvent.keyboard("{Enter}")

    expect(
      screen.getByRole("menuitem", { name: "New group…" }),
    ).toBeInTheDocument()
  })

  it("announces while shared schema groups are loading", async () => {
    const groups = createGroupsServer(schemaServer())
    vi.spyOn(groups, "get").mockReturnValue(new Promise(() => {}))
    await mountSchema()

    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading schema groups...",
    )
  })

  it("shows shared groups but hides editing controls when read-only", async () => {
    const server = schemaServer()
    const groups = createGroupsServer(server)
    groups.seed("table", ["Analytics"], { btc_trades: "Analytics" })
    vi.spyOn(groups, "get").mockReturnValue(
      Response.json({ editable: false, sections: groups.sections }),
    )
    await mountSchema()

    await userEvent.dblClick(await screen.findByText("Analytics (1)"))
    expect(
      screen.queryByRole("button", { name: /More actions for/ }),
    ).not.toBeInTheDocument()
    fireEvent.contextMenu(tableTitle("btc_trades"))
    expect(
      screen.getByRole("menuitem", { name: "View details" }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: "Move to group" }),
    ).not.toBeInTheDocument()
  })

  it("keeps Schema usable when the shared layout cannot be refreshed", async () => {
    const server = schemaServer()
    const groups = await mountGrouped(server, (groups) =>
      groups.seed("table", ["Analytics"], { btc_trades: "Analytics" }),
    )
    vi.spyOn(groups, "get").mockReturnValueOnce(
      Response.json(
        { error: "Could not load schema groups." },
        { status: 500 },
      ),
    )
    act(() => eventBus.publish(EventType.MSG_QUERY_SCHEMA))

    expect(
      await screen.findByText("Could not load schema groups."),
    ).toBeInTheDocument()
    expect(screen.getByText("Analytics (1)")).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /More actions for/ }),
    ).not.toBeInTheDocument()
  })

  it("reports a rejected stale write without closing the dialog", async () => {
    const groups = await mountGrouped(schemaServer())
    const post = vi
      .spyOn(groups, "post")
      .mockReturnValueOnce(new Response(null, { status: 409 }))

    fireEvent.keyDown(rowContaining(/^Live views \(/), {
      key: "F10",
      shiftKey: true,
    })
    await userEvent.click(screen.getByRole("menuitem", { name: "New group…" }))
    await userEvent.type(get("table-group-name-input"), "Analytics")
    await userEvent.click(screen.getByRole("button", { name: "Create" }))

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your edit was not saved.",
    )
    expect(post).toHaveBeenCalledWith({
      kind: "liveview",
      type: "create",
      name: "Analytics",
      version: "1",
    })
    expect(
      screen.getByRole("dialog", { name: "New group in Live views" }),
    ).toBeInTheDocument()
  })

  it("clears a failed move error when opening the group editor", async () => {
    const groups = await mountGrouped(schemaServer(), (groups) =>
      groups.seed("table", ["Analytics"]),
    )
    vi.spyOn(groups, "post").mockReturnValueOnce(
      Response.json({ error: "Could not move objects." }, { status: 500 }),
    )

    fireEvent.contextMenu(tableTitle("btc_trades"))
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Move to group" }),
    )
    await userEvent.click(screen.getByRole("menuitem", { name: "Analytics" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not move objects.",
    )

    await userEvent.click(
      screen.getByRole("button", { name: /More actions for Tables/ }),
    )
    await userEvent.click(screen.getByRole("menuitem", { name: "New group…" }))

    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("keeps a group draft when editing temporarily becomes unavailable", async () => {
    const groups = await mountGrouped(schemaServer())
    const post = vi.spyOn(groups, "post")
    fireEvent.keyDown(rowContaining(/^Live views \(/), {
      key: "F10",
      shiftKey: true,
    })
    await userEvent.click(screen.getByRole("menuitem", { name: "New group…" }))
    await userEvent.type(
      screen.getByRole("textbox", { name: "New group name" }),
      "Analytics",
    )

    vi.spyOn(groups, "get").mockReturnValueOnce(
      Response.json({ error: "Network error" }, { status: 500 }),
    )
    act(() => eventBus.publish(EventType.MSG_QUERY_SCHEMA))

    expect(
      await screen.findByText("Group editing is unavailable."),
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled()

    act(() => eventBus.publish(EventType.MSG_QUERY_SCHEMA))
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Create" })).toBeEnabled(),
    )
    expect(screen.getByRole("textbox", { name: "New group name" })).toHaveValue(
      "Analytics",
    )
    await userEvent.click(screen.getByRole("button", { name: "Create" }))
    expect(post).toHaveBeenCalledWith({
      kind: "liveview",
      type: "create",
      name: "Analytics",
      version: "1",
    })
  })

  it("shows shared groups in the Views section", async () => {
    const server = schemaServer()
    await mountGrouped(server, (groups) =>
      groups.seed("view", ["Analytics"], { btc_trades_view: "Analytics" }),
    )

    await expand("views")

    await userEvent.dblClick(screen.getByText("Analytics (1)"))
    expect(screen.getByText("btc_trades_view")).toBeInTheDocument()
  })

  it("expands grouped tables and navigates back to their group", async () => {
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    server.tables.push(table("group"))
    await mountGrouped(server, (groups) =>
      groups.seed("table", ["Analytics"], { btc_trades: "Analytics" }),
    )

    await userEvent.dblClick(screen.getByText("Analytics (1)"))
    await userEvent.dblClick(tableTitle("btc_trades"))
    await userEvent.dblClick(screen.getByText("Columns"))

    await userEvent.dblClick(screen.getByText("symbol"))
    expect(await screen.findByText("256")).toBeInTheDocument()

    await userEvent.click(tableTitle("btc_trades"))
    await key("ArrowLeft")
    await key("ArrowLeft")

    expect(rowContaining("Analytics (1)")).toHaveFocus()
  })

  it("lets a group collapse during search without changing its personal expansion", async () => {
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    const groups = createGroupsServer(server)
    groups.seed("table", ["Analytics"], { btc_trades: "Analytics" })
    const groupKey = getGroupKey(
      TABLES_GROUP_KEY,
      groups.sections.table.groups[0].id,
    )
    setSectionExpanded(groupKey, true)
    await mountSchema()
    await screen.findByText("Analytics (1)")
    await userEvent.type(filter(), "btc_trades")

    await waitFor(() =>
      expect(rowContaining("Analytics (1)")).toHaveAttribute(
        "data-expanded",
        "true",
      ),
    )
    await userEvent.dblClick(screen.getByText("Analytics (1)"))
    await waitFor(() =>
      expect(rowContaining("Analytics (1)")).toHaveAttribute(
        "data-expanded",
        "false",
      ),
    )
    await userEvent.clear(filter())
    await waitFor(() =>
      expect(rowContaining("Analytics (1)")).toHaveAttribute(
        "data-expanded",
        "true",
      ),
    )
  })

  it("creates a group, batch-moves regular tables, and persists the assignments", async () => {
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    server.tables.push(table("group-analytics"))
    const groups = await mountGrouped(server)

    fireEvent.contextMenu(rowContaining(/^Tables \(/))
    await userEvent.click(screen.getByRole("menuitem", { name: "New group…" }))
    await userEvent.type(get("table-group-name-input"), "Analytics")
    await userEvent.click(screen.getByRole("button", { name: "Create" }))
    expect(screen.getByText("Analytics (0)")).toBeInTheDocument()

    await userEvent.click(get("schema-select-button"))
    await userEvent.click(tableTitle("btc_trades"))
    await userEvent.click(tableTitle("chicago_weather_stations"))
    await userEvent.click(
      screen.getByRole("button", { name: "Selection actions" }),
    )
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Move to group" }),
    )
    await userEvent.click(screen.getByRole("menuitem", { name: "Analytics" }))

    await userEvent.dblClick(screen.getByText("Analytics (2)"))
    const groupKey = getGroupKey(
      TABLES_GROUP_KEY,
      groups.sections.table.groups[0].id,
    )
    expect(rowContaining("btc_trades").getAttribute("data-id")).toContain(
      `${groupKey}:`,
    )
    expect(rowContaining("chicago_weather_stations")).toHaveAttribute(
      "data-id",
      `${groupKey}:chicago_weather_stations`,
    )
    const rowIds = all("schema-row").map((row) => row.getAttribute("data-id"))
    expect(rowIds.indexOf(`${TABLES_GROUP_KEY}:ecommerce_stats`)).toBeLessThan(
      rowIds.indexOf(groupKey),
    )
    expect(rowContaining("group-analytics").getAttribute("data-id")).toBe(
      `${TABLES_GROUP_KEY}:group-analytics`,
    )
    expect(rowContaining("Analytics (2)").getAttribute("data-id")).toBe(
      groupKey,
    )
    expect(screen.queryByText(/Ungrouped \(/)).not.toBeInTheDocument()
    expect(query("schema-select-button")).toBeInTheDocument()
    expect(server.queries.some((sql) => sql.startsWith("SHOW CREATE"))).toBe(
      false,
    )
  })

  it.each(["replaced", "removed"] as const)(
    "handles a selected table that was %s before a bulk move",
    async (change) => {
      const server = schemaServer()
      const groups = await mountGrouped(server, (groups) =>
        groups.seed("table", ["Analytics"]),
      )
      const post = vi.spyOn(groups, "post")

      await userEvent.click(get("schema-select-button"))
      await userEvent.click(tableTitle("btc_trades"))
      if (change === "replaced") {
        server.tables[0].id = 99
      } else {
        await userEvent.click(tableTitle(String(server.tables[1].table_name)))
        server.tables.shift()
      }
      act(() => eventBus.publish(EventType.MSG_QUERY_SCHEMA))
      await waitFor(() =>
        expect(
          server.queries.filter((query) => query.startsWith("tables()")),
        ).toHaveLength(2),
      )

      await userEvent.click(
        screen.getByRole("button", { name: "Selection actions" }),
      )
      if (change === "removed") {
        expect(
          screen.queryByRole("menuitem", { name: "Move to group" }),
        ).not.toBeInTheDocument()
        expect(post).not.toHaveBeenCalled()
        return
      }
      await userEvent.click(
        screen.getByRole("menuitem", { name: "Move to group" }),
      )
      await userEvent.click(screen.getByRole("menuitem", { name: "Analytics" }))

      await waitFor(() =>
        expect(post).toHaveBeenCalledWith({
          kind: "table",
          type: "move",
          objectIds: [99],
          groupId: groups.sections.table.groups[0].id,
          version: "1",
        }),
      )
    },
  )

  it("returns an object to the section rows when removed from a group", async () => {
    const server = schemaServer()
    const groups = await mountGrouped(server, (groups) =>
      groups.seed("table", ["Analytics"], { btc_trades: "Analytics" }),
    )
    await userEvent.dblClick(screen.getByText("Analytics (1)"))

    fireEvent.contextMenu(tableTitle("btc_trades"))
    expect(
      screen.queryByRole("menuitem", { name: "Move to group" }),
    ).not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Remove from group" }),
    )

    const rowIds = all("schema-row").map((row) => row.getAttribute("data-id"))
    const objectIndex = rowIds.indexOf(`${TABLES_GROUP_KEY}:btc_trades`)
    expect(objectIndex).toBeGreaterThanOrEqual(0)
    expect(objectIndex).toBeLessThan(
      rowIds.indexOf(
        getGroupKey(TABLES_GROUP_KEY, groups.sections.table.groups[0].id),
      ),
    )
    expect(screen.queryByText(/^Ungrouped\b/)).not.toBeInTheDocument()
  })

  it("shows move progress and hides other group mutations until the move finishes", async () => {
    const groups = await mountGrouped(schemaServer(), (groups) =>
      groups.seed("table", ["Analytics"]),
    )
    let finishMove!: () => void
    const move = new Promise<Response>((resolve) => {
      finishMove = () => resolve(groups.get())
    })
    vi.spyOn(groups, "post").mockReturnValueOnce(move)

    const tablesSection = rowContaining(/^Tables \(/)
    fireEvent.contextMenu(tableTitle("btc_trades"))
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Move to group" }),
    )
    await userEvent.click(screen.getByRole("menuitem", { name: "Analytics" }))
    expect(screen.getByText("Saving group changes...")).toBeInTheDocument()

    expect(rowContaining(/^Tables \(/)).toBe(tablesSection)
    fireEvent.contextMenu(tablesSection)
    expect(
      screen.getByRole("menuitem", { name: "New group…" }),
    ).toHaveAttribute("aria-disabled", "true")
    await key("Escape")
    fireEvent.contextMenu(tableTitle("btc_trades"))
    expect(screen.getByRole("menu")).toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: "Move to group" }),
    ).not.toBeInTheDocument()
    await key("Escape")
    finishMove()
    await waitFor(() =>
      expect(
        screen.queryByText("Saving group changes..."),
      ).not.toBeInTheDocument(),
    )
    fireEvent.contextMenu(tableTitle("btc_trades"))
    expect(
      screen.getByRole("menuitem", { name: "Move to group" }),
    ).toBeInTheDocument()
  })

  it("hides group actions for mixed kinds but offers them for a single kind", async () => {
    const server = schemaServer()
    await mountGrouped(server, (groups) =>
      groups.seed("matview", ["Analytics"]),
    )

    await userEvent.click(get("schema-select-button"))
    await userEvent.click(tableTitle("btc_trades"))
    await expand("materialized-views")
    await userEvent.click(get("schema-matview-title"))

    const selectionActions = screen.getByRole("button", {
      name: "Selection actions",
    })
    await userEvent.click(selectionActions)
    expect(
      screen.getByRole("menuitem", { name: "Copy schemas to clipboard" }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("menuitem", { name: "Move to group" }),
    ).not.toBeInTheDocument()
    await key("Escape")
    await userEvent.click(tableTitle("btc_trades"))
    await userEvent.click(selectionActions)
    expect(
      screen.getByRole("menuitem", { name: "Move to group" }),
    ).toBeInTheDocument()
  })

  it("selects grouped tables by keyboard and skips hidden columns", async () => {
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    const groups = createGroupsServer(server)
    groups.seed("table", ["Analytics"], { btc_trades: "Analytics" })
    const groupKey = getGroupKey(
      TABLES_GROUP_KEY,
      groups.sections.table.groups[0].id,
    )
    const tableKey = `${groupKey}:btc_trades`
    setSectionExpanded(groupKey, true)
    setSectionExpanded(tableKey, true)
    setSectionExpanded(`${tableKey}:columns`, true)
    await mountSchema()

    await waitFor(() => expect(get("schema-column-title")).toBeInTheDocument())
    await userEvent.click(get("schema-select-button"))

    expect(query("schema-column-title")).not.toBeInTheDocument()
    rowContaining("btc_trades").focus()
    await userEvent.keyboard(" ")
    expect(
      screen.getByRole("button", { name: "Selection actions" }),
    ).toBeEnabled()
    await key("ArrowDown")
    expect(rowContaining("Materialized views (0)")).toHaveFocus()
  })

  it("moves one regular table from its context menu", async () => {
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type === "T")
    await mountGrouped(server, (seeded) => seeded.seed("table", ["Analytics"]))

    fireEvent.contextMenu(tableTitle("btc_trades"))
    expect(
      screen.queryByRole("menuitem", { name: "Remove from group" }),
    ).not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Move to group" }),
    )
    await userEvent.click(screen.getByRole("menuitem", { name: "Analytics" }))

    await userEvent.dblClick(screen.getByText("Analytics (1)"))
    expect(tableTitle("btc_trades")).toBeInTheDocument()
  })

  it("does not restore expansion when a deleted group is recreated with the same name", async () => {
    const server = schemaServer()
    await mountGrouped(server, (groups) =>
      groups.seed("table", ["Analytics"], { btc_trades: "Analytics" }),
    )
    await userEvent.dblClick(screen.getByText("Analytics (1)"))
    const oldKey = rowContaining("Analytics (1)").getAttribute("data-id")!
    expect(localStorage.getItem(oldKey)).toBe("true")

    fireEvent.contextMenu(rowContaining("Analytics (1)"))
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Delete group…" }),
    )
    await userEvent.click(screen.getByRole("button", { name: "Delete group" }))
    expect(screen.queryByText("Analytics (1)")).not.toBeInTheDocument()
    fireEvent.contextMenu(rowContaining(/^Tables \(/))
    await userEvent.click(screen.getByRole("menuitem", { name: "New group…" }))
    await userEvent.type(get("table-group-name-input"), "Analytics")
    await userEvent.click(screen.getByRole("button", { name: "Create" }))
    fireEvent.contextMenu(tableTitle("btc_trades"))
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Move to group" }),
    )
    await userEvent.click(screen.getByRole("menuitem", { name: "Analytics" }))

    expect(rowContaining("Analytics (1)")).toHaveAttribute(
      "data-expanded",
      "false",
    )
    expect(rowContaining("Analytics (1)")).not.toHaveAttribute(
      "data-id",
      oldKey,
    )
    expect(localStorage.getItem(oldKey)).toBe("true")
  })
})

describe("schema table icon", () => {
  it("describes a WAL day-partitioned table from its tree row metadata", async () => {
    // Given
    const server = schemaServer()
    server.tables = server.tables.map((row) =>
      row.table_name === "btc_trades"
        ? row
        : { ...row, walEnabled: false, partitionBy: "MONTH" },
    )
    await mountSchema()
    // When
    await hover(
      tableTitle("btc_trades")
        .closest<HTMLElement>('[data-hook="schema-row"]')!
        .querySelector<HTMLElement>('[data-hook="table-icon"]')!,
    )
    // Then
    expect(get("tooltip")).toHaveTextContent(
      'WAL-based table. Partitioned by "day", ordered on "timestamp" column.',
    )
    expect(get("tooltip")).toHaveTextContent(
      "WAL-based tables are the current and most up-to-date table format.",
    )
  })
})

describe("schema keyboard handlers", () => {
  it("walks table, column, symbol, and base-table hierarchies with arrow keys", async () => {
    // Given
    schemaServer()
    await mountSchema()
    await userEvent.dblClick(tableTitle("btc_trades"))
    // When / Then
    await key("ArrowDown")
    await key("ArrowRight")
    expect(get("schema-column-title")).toHaveTextContent("symbol")
    await key("ArrowRight")
    await key("ArrowRight")
    await screen.findByText("Indexed:")
    await key("ArrowLeft")
    expect(screen.queryByText("Indexed:")).not.toBeInTheDocument()
    await key("ArrowLeft")
    expect(document.activeElement).toHaveTextContent("Columns")
    await key("ArrowLeft")
    expect(query("schema-column-title")).not.toBeInTheDocument()
    await key("ArrowLeft")
    expect(document.activeElement).toHaveTextContent("btc_trades")
    await key("ArrowLeft")
    expect(screen.queryByText("Columns")).not.toBeInTheDocument()
    await key("ArrowLeft")
    expect(document.activeElement).toHaveTextContent("Tables (4)")
    await key("ArrowLeft")
    expect(query("schema-table-title")).not.toBeInTheDocument()
    await key("ArrowDown")
    await key("ArrowRight")
    expect(get("schema-matview-title")).toHaveTextContent("btc_trades_mv")
    await key("ArrowRight")
    await key("ArrowRight")
    await userEvent.dblClick(screen.getByText("Base tables"))
    expect(get("schema-detail-title")).toHaveTextContent("btc_trades")
    await key("ArrowLeft")
    expect(query("schema-detail-title")).not.toBeInTheDocument()
    await userEvent.dblClick(get("schema-matview-title"))
    expect(screen.queryByText("Base tables")).not.toBeInTheDocument()
    await key("ArrowUp")
    await key("ArrowLeft")
    expect(query("schema-matview-title")).not.toBeInTheDocument()
  })

  it("focuses the first and last roots with Home and End", async () => {
    // Given
    const server = schemaServer()
    server.tables = server.tables.filter((row) => row.table_type !== "L")
    await mountSchema()
    await expand("materialized-views")
    // When / Then
    await key("Home")
    expect(document.activeElement).toHaveTextContent("Tables (4)")
    await key("End")
    expect(document.activeElement).toHaveTextContent("Views (1)")
  })
})

describe("view catalog joins and warnings", () => {
  for (const [kind, status, reason, message] of [
    [
      "matview",
      "invalid",
      "this is an invalidation reason",
      "Materialized view is invalid: this is an invalidation reason",
    ],
    ["matview", "invalid", null, "Materialized view is invalid"],
    [
      "liveview",
      "invalid",
      "this is an invalidation reason",
      "Live view is invalid: this is an invalidation reason",
    ],
    [
      "liveview",
      "state_unreadable",
      null,
      "Live view state files are unreadable",
    ],
  ] as const) {
    it(`joins ${kind} ${status} metadata with ${reason === null ? "no reason" : "its reason"} to the matching row`, async () => {
      // Given
      const server = schemaServer()
      await mountSchema()
      await expand(kind === "matview" ? "materialized-views" : "live-views")
      expect(query("schema-row-error-icon")).not.toBeInTheDocument()
      // When
      Object.assign(
        (kind === "matview" ? server.matviews : server.liveviews)[0],
        { view_status: status, invalidation_reason: reason },
      )
      await userEvent.click(get("schema-auto-refresh-button"))
      // Then
      await waitFor(() =>
        expect(
          get(`schema-${kind}-title`)
            .closest('[data-hook="schema-row"]')
            ?.querySelector('[data-hook="schema-row-error-icon"]'),
        ).toBeInTheDocument(),
      )
      await hover(get("schema-row-error-icon"))
      expect(get("tooltip")).toHaveTextContent(message)
      expect(get("tooltip")).not.toHaveTextContent("null")
      if (kind === "matview" && reason === null)
        expect(get("tooltip")).not.toHaveTextContent("invalid:")
    })
  }

  it("shows partition storage without a WAL row for a live view", async () => {
    // Given
    schemaServer()
    await mountSchema()
    await expand("live-views")
    // When
    await userEvent.dblClick(get("schema-liveview-title"))
    await userEvent.dblClick(screen.getByText("Storage details"))
    // Then
    expect(rowContaining("Partitioning:")).toHaveTextContent("By day")
    expect(screen.queryByText("WAL:")).not.toBeInTheDocument()
  })

  it("offers live-view details but no materialized-view creation action", async () => {
    // Given
    schemaServer()
    await mountSchema()
    await expand("live-views")
    // When
    fireEvent.contextMenu(get("schema-liveview-title"))
    // Then
    expect(get("table-context-menu-view-details")).toBeInTheDocument()
    expect(query("table-context-menu-create-matview")).not.toBeInTheDocument()
    // When
    await key("Escape")
    // Then
    expect(query("table-context-menu-view-details")).not.toBeInTheDocument()
  })

  it("passes the live-view kind from its row through the resume dialog to SQL", async () => {
    // Given
    const server = schemaServer()
    server.tables.find(
      (row) => row.table_name === "btc_trades_lv",
    )!.table_suspended = true
    await mountSchema()
    await expand("live-views")
    // When
    fireEvent.contextMenu(get("schema-liveview-title"))
    await userEvent.click(get("table-context-menu-resume-wal"))
    // Then
    expect(get("schema-suspension-dialog")).toHaveAttribute(
      "data-table-name",
      "btc_trades_lv",
    )
    // When the dialog has loaded the view's WAL state
    await userEvent.click(
      await waitFor(() => get("schema-suspension-dialog-restart-transaction")),
    )
    // Then
    await waitFor(() =>
      expect(server.queries).toContain(
        "ALTER LIVE VIEW 'btc_trades_lv' RESUME WAL",
      ),
    )
    await waitFor(() =>
      expect(get("schema-suspension-dialog")).toHaveTextContent("successfully"),
    )
    // When
    await userEvent.click(get("schema-suspension-dialog-dismiss"))
    // Then
    expect(query("schema-suspension-dialog")).not.toBeInTheDocument()
  })
})

describe("materialized view creation eligibility", () => {
  for (const [name, overrides] of [
    ["no_wal", { walEnabled: false }],
    ["no_timestamp", { designatedTimestamp: "", partitionBy: "NONE" }],
  ] as const) {
    it(`blocks creation from ${name} without requesting DDL`, async () => {
      // Given
      const server = schemaServer()
      server.tables = [table("eligible"), { ...table(name), ...overrides }]
      await mountSchema()
      // When
      fireEvent.contextMenu(tableTitle(name))
      // Then
      expect(get("table-context-menu-create-matview")).toHaveAttribute(
        "data-disabled",
      )
      expect(get("table-context-menu-create-matview")).toHaveAttribute(
        "aria-disabled",
        "true",
      )
      // When
      await expect(
        userEvent.click(get("table-context-menu-create-matview")),
      ).rejects.toThrow("pointer-events")
      await key("Escape")
      // Then
      expect(
        server.queries.filter((sql) => sql.startsWith("SHOW CREATE")),
      ).toHaveLength(0)
      // When
      fireEvent.contextMenu(tableTitle("eligible"))
      // Then
      expect(get("table-context-menu-create-matview")).not.toHaveAttribute(
        "data-disabled",
      )
    })
  }
})
