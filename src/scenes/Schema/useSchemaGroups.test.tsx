// @vitest-environment jsdom
import React from "react"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import { useSchemaGroups } from "./useSchemaGroups"
import { Button } from "../../components"
import { renderComponent } from "../../test/component"

const Groups = () => {
  const groups = useSchemaGroups()
  return (
    <>
      <Button onClick={groups.refresh}>Refresh</Button>
      {groups.status === "editable" && (
        <Button
          onClick={() =>
            void groups
              .apply({
                kind: "table",
                type: "create",
                name: "Analytics",
              })
              .catch(() => undefined)
          }
        >
          Create group
        </Button>
      )}
      <output>
        {groups.status === "unavailable" ? groups.error : groups.status}
      </output>
    </>
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it("reports loading until the first snapshot arrives", async () => {
  let respond!: (response: Response) => void
  const load = new Promise<Response>((resolve) => {
    respond = resolve
  })
  vi.stubGlobal("fetch", vi.fn().mockReturnValue(load))
  renderComponent(<Groups />)

  expect(screen.getByText("loading")).toBeInTheDocument()
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  expect(screen.getByText("loading")).toBeInTheDocument()

  await act(async () => {
    respond(
      new Response(
        JSON.stringify({ version: "1", editable: true, sections: {} }),
      ),
    )
    await load
  })

  expect(screen.getByText("editable")).toBeInTheDocument()
})

it("keeps grouping disabled without an error when the endpoint is missing", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("Not found", { status: 404 })),
  )
  renderComponent(<Groups />)

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))

  expect(await screen.findByText("readonly")).toBeInTheDocument()
  expect(
    screen.queryByRole("button", { name: "Create group" }),
  ).not.toBeInTheDocument()
})

it("reports a non-JSON HTTP failure and recovers on refresh", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("Bad gateway", { status: 502 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ version: "1", editable: true, sections: {} }),
        ),
      ),
  )
  renderComponent(<Groups />)

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))

  expect(
    await screen.findByText("Could not load schema groups (HTTP 502)."),
  ).toBeInTheDocument()

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))

  expect(await screen.findByText("editable")).toBeInTheDocument()
})

it("ignores a superseded refresh failure after a newer snapshot loads", async () => {
  let failFirst!: (error: Error) => void
  const firstRequest = new Promise<Response>((_, reject) => {
    failFirst = reject
  })
  const fetch = vi
    .fn()
    .mockReturnValueOnce(firstRequest)
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ version: "1", editable: true, sections: {} }),
      ),
    )
  vi.stubGlobal("fetch", fetch)
  renderComponent(<Groups />)

  const refresh = screen.getByRole("button", { name: "Refresh" })
  fireEvent.click(refresh)
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  fireEvent.click(refresh)
  await screen.findByText("editable")
  await act(async () => {
    failFirst(new Error("Old request failed"))
    await firstRequest.catch(() => undefined)
  })

  expect(screen.getByText("editable")).toBeInTheDocument()
})

it("does not reload after an unmounted save returns a conflict", async () => {
  let respond!: (response: Response) => void
  const save = new Promise<Response>((resolve) => {
    respond = resolve
  })
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ version: "1", editable: true, sections: {} }),
      ),
    )
    .mockReturnValueOnce(save)
    .mockResolvedValue(new Response('{"editable":false,"sections":{}}'))
  vi.stubGlobal("fetch", fetch)
  const { unmount } = renderComponent(<Groups />)
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  fireEvent.click(await screen.findByRole("button", { name: "Create group" }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

  unmount()
  await act(async () => {
    respond(new Response(null, { status: 409 }))
    await save
  })

  expect(fetch).toHaveBeenCalledTimes(2)
})

it("uses the refreshed revision when retrying a conflicting edit", async () => {
  const fetch = vi
    .fn<[string, { method: string; body?: string }], Promise<Response>>()
    .mockResolvedValueOnce(
      Response.json({ version: "1", editable: true, sections: {} }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({ version: "2", editable: true, sections: {} }),
    )
    .mockResolvedValueOnce(
      Response.json({ version: "3", editable: false, sections: {} }),
    )
  vi.stubGlobal("fetch", fetch)
  renderComponent(<Groups />)

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  const create = await screen.findByRole("button", { name: "Create group" })
  await act(async () => {
    fireEvent.click(create)
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
  })
  fireEvent.click(create)

  expect(await screen.findByText("readonly")).toBeInTheDocument()
  expect(
    fetch.mock.calls
      .filter(([, init]) => init.method === "POST")
      .map(
        ([, init]) =>
          (JSON.parse(init.body ?? "{}") as { version: string }).version,
      ),
  ).toEqual(["1", "2"])
})
