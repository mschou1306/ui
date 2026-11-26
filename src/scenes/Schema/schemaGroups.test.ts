// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import { getGroupKey, validateGroupName } from "./schemaGroups"
import {
  setSectionExpanded,
  TABLES_GROUP_KEY,
  VIEWS_GROUP_KEY,
} from "./localStorageUtils"

describe("schema group preferences", () => {
  beforeEach(() => {
    localStorage.clear()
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
