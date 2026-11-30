// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import {
  getGroupKey,
  getMoveLimitError,
  getMoveTargets,
  validateGroupName,
} from "./schemaGroups"
import {
  setSectionExpanded,
  TABLES_GROUP_KEY,
  VIEWS_GROUP_KEY,
} from "./localStorageUtils"

describe("schema group preferences", () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it("reports moves that exceed the API batch limit", () => {
    expect(getMoveLimitError(1024)).toBeUndefined()
    expect(getMoveLimitError(1025)).toBe(
      "Move no more than 1024 objects at a time.",
    )
  })

  it("offers meaningful destinations and removes only grouped objects in a mixed selection", () => {
    const group = { id: "analytics", name: "Analytics" }
    const section = { groups: [group], assignments: { 1: group.id } }

    expect(getMoveTargets(section, [1, 2])).toEqual({
      destinations: [group],
      groupedIds: [1],
    })
    expect(getMoveTargets(section, [1])).toEqual({
      destinations: [],
      groupedIds: [1],
    })
  })

  it("omits only the current destination for a same-group selection", () => {
    const groups = [
      { id: "analytics", name: "Analytics" },
      { id: "operations", name: "Operations" },
      { id: "archive", name: "Archive" },
    ]
    const section = {
      groups,
      assignments: { 1: "analytics", 2: "analytics", 3: "operations" },
    }

    expect(getMoveTargets(section, [1, 2])).toEqual({
      destinations: groups.slice(1),
      groupedIds: [1, 2],
    })
    expect(getMoveTargets(section, [1, 3])).toEqual({
      destinations: groups,
      groupedIds: [1, 3],
    })
  })

  it("keeps groups with overlapping ID prefixes expanded independently", () => {
    const groupKey = getGroupKey(TABLES_GROUP_KEY, "group-1")
    const otherGroupKey = getGroupKey(TABLES_GROUP_KEY, "group-10")
    const otherTableKey = `${otherGroupKey}:btc_trades`
    setSectionExpanded(groupKey, true)
    setSectionExpanded(otherGroupKey, true)
    setSectionExpanded(otherTableKey, true)

    setSectionExpanded(groupKey, false)

    expect(localStorage.getItem(otherGroupKey)).toBe("true")
    expect(localStorage.getItem(otherTableKey)).toBe("true")
  })

  it("trims group names and rejects case-insensitive duplicates", () => {
    expect(
      validateGroupName([{ id: "1", name: "Backups" }], " Analytics "),
    ).toEqual({
      ok: true,
      groupName: "Analytics",
    })
    expect(
      validateGroupName([{ id: "1", name: "Analytics" }], "analytics"),
    ).toEqual({
      ok: false,
      error: "A group with this name already exists.",
    })
  })

  it("isolates folder expansion by kind", () => {
    const tableGroup = getGroupKey(TABLES_GROUP_KEY, "group-1")
    const viewGroup = getGroupKey(VIEWS_GROUP_KEY, "group-1")
    setSectionExpanded(tableGroup, true)
    setSectionExpanded(viewGroup, true)

    setSectionExpanded(tableGroup, false)

    expect(localStorage.getItem(tableGroup)).toBe("false")
    expect(localStorage.getItem(viewGroup)).toBe("true")
  })
})
