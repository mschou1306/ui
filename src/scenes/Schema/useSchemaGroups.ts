import { useContext, useEffect, useRef, useState } from "react"

import { QuestContext } from "../../providers"
import { endedFor } from "../../modules/OAuth2/session"
import {
  authSessionState,
  type AuthSession,
} from "../../modules/OAuth2/authSessionState"
import type { SchemaGroupsSnapshot } from "../../utils/questdb/types"
import type { SharedSchemaGroups } from "./schemaGroups"

const emptySections: SharedSchemaGroups["sections"] = {}

export const useSchemaGroups = (): SharedSchemaGroups => {
  const { quest } = useContext(QuestContext)
  const [{ snapshot, error }, setLayout] = useState<{
    snapshot?: SchemaGroupsSnapshot
    error?: string
  }>({})
  const request = useRef<AbortController | null>(null)
  const writing = useRef(false)

  useEffect(() => () => request.current?.abort(), [])

  const startRequest = () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    return controller
  }

  const publish = (
    next: SchemaGroupsSnapshot,
    signal: AbortSignal,
    session: AuthSession,
  ) => {
    if (!signal.aborted && session.isCurrent()) {
      setLayout({ snapshot: next })
    }
  }

  const refresh = async () => {
    if (writing.current) return
    const controller = startRequest()
    const session = authSessionState.capture()
    try {
      const next = await quest.requestSchemaGroups(controller)
      publish(next, controller.signal, session)
    } catch (reason) {
      if (controller.signal.aborted || endedFor(session, reason)) return
      const error =
        reason instanceof Error
          ? reason.message
          : "Could not load schema groups."
      setLayout((layout) => ({ ...layout, error }))
    }
  }

  const sections = snapshot?.sections ?? emptySections
  if (error) return { status: "unavailable", error, sections, refresh }
  if (!snapshot) return { status: "loading", sections, refresh }
  if (!snapshot.editable) return { status: "readonly", sections, refresh }
  return {
    status: "editable",
    sections,
    refresh,
    apply: async (operation) => {
      const session = authSessionState.capture()
      writing.current = true
      try {
        const controller = startRequest()
        const result = await quest.requestSchemaGroups(controller, {
          version: snapshot.version,
          ...operation,
        })
        if (result === "conflict") {
          if (!controller.signal.aborted && session.isCurrent()) {
            const next = await quest.requestSchemaGroups(controller)
            publish(next, controller.signal, session)
          }
          return "conflict"
        }
        publish(result, controller.signal, session)
        return "saved"
      } finally {
        writing.current = false
      }
    },
  }
}
