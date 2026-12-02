/*******************************************************************************
 *     ___                  _   ____  ____
 *    / _ \ _   _  ___  ___| |_|  _ \| __ )
 *   | | | | | | |/ _ \/ __| __| | | |  _ \
 *   | |_| | |_| |  __/\__ \ |_| |_| | |_) |
 *    \__\_\\__,_|\___||___/\__|____/|____/
 *
 *  Copyright (c) 2014-2019 Appsicle
 *  Copyright (c) 2019-2022 QuestDB
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *  http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 *
 ******************************************************************************/

import React, {
  CSSProperties,
  forwardRef,
  Ref,
  useRef,
  useEffect,
  useState,
  useContext,
  useReducer,
  useCallback,
  useMemo,
} from "react"
import { useDispatch } from "react-redux"
import { DotsThreeVerticalIcon } from "@phosphor-icons/react"
import styled, { css } from "styled-components"
import {
  CheckboxCircle,
  Close,
  FileCopy,
  Refresh,
} from "../../components/icons"
import {
  Box,
  Button,
  PaneContent,
  PaneWrapper,
  PrimaryToggleButton,
  Tooltip,
} from "../../components"
import { actions } from "../../store"
import { copyToClipboard, ErrorResult } from "../../utils"
import * as QuestDB from "../../utils/questdb"
import { Panel } from "../../components/Panel"
import { QuestContext } from "../../providers"
import { eventBus } from "../../modules/EventBus"
import { EventType } from "../../modules/EventBus/types"
import { Toolbar } from "./Toolbar/toolbar"
import { patchRowStatus, subscribeTableStatusUpdate } from "./tableStatusSync"
import VirtualTables from "./VirtualTables"
import { useLocalStorage } from "../../providers/LocalStorageProvider"
import { StoreKey } from "../../utils/localStorage/types"
import { Checkbox } from "./checkbox"
import { AddChart } from "../../components/icons"
import { useEditor } from "../../providers/EditorProvider"
import {
  metricDurations,
  MetricViewMode,
  RefreshRate,
} from "../Editor/Metrics/utils"
import type { Duration } from "../Editor/Metrics/types"
import { SchemaProvider, useSchema, type SelectedTable } from "./SchemaContext"
import { toast } from "../../components/Toast"
import { trackEvent } from "../../modules/ConsoleEventTracker"
import { ConsoleEvent } from "../../modules/ConsoleEventTracker/events"
import { authSessionState } from "../../modules/OAuth2/authSessionState"
import { useSchemaGroups } from "./useSchemaGroups"
import {
  endedFor,
  isAuthFailure,
  isAuthRefreshUnavailable,
} from "../../modules/OAuth2/session"
import { GroupEditDialog } from "./GroupsDialog"
import { DropdownMenu } from "../../components/DropdownMenu"
import { getMoveLimitError, getMoveTargets } from "./schemaGroups"

type Props = Readonly<{
  hideMenu?: boolean
  style?: CSSProperties
  open?: boolean
}>

const loadingStyles = css`
  display: flex;
  justify-content: center;
`

const Wrapper = styled(PaneWrapper)<{
  open?: boolean
}>`
  overflow-x: auto;
  height: 100%;
  && {
    background: ${({ theme }) => theme.color.surfaceRaised};
  }
  ${({ open }) =>
    !open &&
    css`
      display: none;
    `}
`

const Content = styled(PaneContent)<{
  _loading: boolean
}>`
  display: flex;
  flex-direction: column;
  overflow: auto;
  && {
    background: ${({ theme }) => theme.color.surfaceRaised};
  }
  ${({ _loading }) => _loading && loadingStyles};
`

const ToolbarToggleButton = styled(PrimaryToggleButton).attrs({
  activeTone: "info" as const,
})`
  &&:not(:disabled) {
    width: auto;
    padding: 0 1rem;
    height: 3rem;
  }
`

export enum View {
  loading,
  error,
  ready,
}

export type State = { view: View; loadingError?: ErrorResult }

const initialState: State = {
  view: View.loading,
}

const reducer = (s: State, n: Partial<State>) => ({ ...s, ...n })

const Schema = ({
  innerRef,
  ...rest
}: Props & { innerRef: Ref<HTMLDivElement> }) => {
  const [state, dispatchState] = useReducer(reducer, initialState)
  const { quest } = useContext(QuestContext)
  const sharedGroups = useSchemaGroups()
  const [loadingError, setLoadingError] = useState<ErrorResult | null>(null)
  const errorRef = useRef<ErrorResult | null>(null)
  const [tables, setTables] = useState<QuestDB.Table[]>()
  const [materializedViews, setMaterializedViews] =
    useState<QuestDB.MaterializedView[]>()
  const [views, setViews] = useState<QuestDB.View[]>()
  const [liveViews, setLiveViews] = useState<QuestDB.LiveView[]>()
  const dispatch = useDispatch()
  const [filterSuspendedOnly, setFilterSuspendedOnly] = useState(false)
  const { autoRefreshTables, updateSettings } = useLocalStorage()
  const [focusListenerActive, setFocusListenerActive] = useState(false)
  const listenerActiveRef = useRef(false)
  const latestFocusChangeTimestampRef = useRef<number>(0)
  const { addBuffer } = useEditor()
  const { selectOpen, setSelectOpen, selectedTables, setSelectedTables } =
    useSchema()
  const [groupDialog, setGroupDialog] = useState<{
    kind: QuestDB.TableKind
    group?: QuestDB.SchemaGroup
  } | null>(null)
  const [groupError, setGroupError] = useState<string>()
  const [groupWritePending, setGroupWritePending] = useState(false)
  const openGroupDialog = (
    kind: QuestDB.TableKind,
    group?: QuestDB.SchemaGroup,
  ) => {
    setGroupError(undefined)
    setGroupDialog({ kind, group })
  }
  const editableGroups =
    sharedGroups.status === "editable" ? sharedGroups : undefined
  const applyGroup = editableGroups?.apply
  const moveGroup = async (
    kind: QuestDB.TableKind,
    objectIds: number[],
    groupId: string | null,
    bulk = false,
  ) => {
    if (!applyGroup || groupWritePending) return
    const moveLimitError = getMoveLimitError(objectIds.length)
    if (moveLimitError) {
      setGroupError(moveLimitError)
      return
    }
    setGroupWritePending(true)
    setGroupError(undefined)
    try {
      if (
        (await applyGroup({ kind, type: "move", objectIds, groupId })) ===
        "conflict"
      ) {
        setGroupError("The group layout changed. Try your move again.")
      } else if (bulk) {
        setSelectOpen(false)
      }
    } catch (error) {
      setGroupError(
        error instanceof Error ? error.message : "Could not move objects.",
      )
    } finally {
      setGroupWritePending(false)
    }
  }

  // Reload the shared layout whenever the catalog reloads
  useEffect(() => {
    if (tables) void sharedGroups.refresh()
  }, [tables])

  // A failed SSO renewal publishes no MSG_CONNECTION_ERROR, because the
  // connection is fine. Record it like one, so the panel explains why it is
  // empty and MSG_CONNECTION_OK reloads it once a request succeeds again.
  // Other errors stay unrecorded: a 400 response publishes MSG_CONNECTION_OK
  // before rejecting, so recording it would reload in a loop.
  const recordRenewalFailure = (error: unknown) => {
    if (!isAuthRefreshUnavailable(error)) return
    errorRef.current = error as ErrorResult
    setLoadingError(error as ErrorResult)
  }

  const fetchTables = async () => {
    const session = authSessionState.capture()
    try {
      const response = await quest.showTables()
      // The catalog belongs to the login that read it. The next one reads its
      // own: ending the session cleared this one from the store.
      if (!session.isCurrent()) return
      if (response && response.type === QuestDB.Type.DQL) {
        // A later, unrelated failure must not show a recovered error.
        errorRef.current = null
        setLoadingError(null)
        const data = response.data.map((item) => ({
          ...item,
          table_type: item.table_type ?? (item.matView ? "M" : "T"),
        }))
        setTables(data)
        dispatch(actions.query.setTables(data))
        void fetchMaterializedViews()
        // we only need views() to get view state: invalid/valid + invalidation reason
        // so only fetch if there are views present - this avoids unnecessary errors on older servers
        if (data.some((t) => t.table_type === "V")) {
          void fetchViews()
        }
        if (data.some((t) => t.table_type === "L")) {
          void fetchLiveViews()
        }
        dispatchState({ view: View.ready })
      } else {
        dispatchState({ view: View.error })
      }
    } catch (error) {
      // Ending the session interrupted the request, and unmounts the panel.
      if (endedFor(session, error)) return
      recordRenewalFailure(error)
      dispatchState({
        view: View.error,
      })
    }
  }

  const fetchMaterializedViews = async () => {
    try {
      const matViewsResponse = await quest.showMaterializedViews()
      if (matViewsResponse && matViewsResponse.type === QuestDB.Type.DQL) {
        setMaterializedViews(matViewsResponse.data)
      }
    } catch (error) {
      // Fail silently
    }
  }

  const fetchViews = async () => {
    try {
      const viewsResponse = await quest.showViews()
      if (viewsResponse && viewsResponse.type === QuestDB.Type.DQL) {
        setViews(viewsResponse.data)
      }
    } catch (error) {
      // Fail silently
    }
  }

  const fetchLiveViews = async () => {
    try {
      const liveViewsResponse = await quest.showLiveViews()
      if (liveViewsResponse && liveViewsResponse.type === QuestDB.Type.DQL) {
        setLiveViews(liveViewsResponse.data)
      }
    } catch (error) {
      // Fail silently
    }
  }

  const fetchColumns = async () => {
    const queries = [
      "information_schema.questdb_columns()",
      "information_schema.columns()", // fallback for older servers
    ]

    const session = authSessionState.capture()
    let lastError: unknown
    for (const query of queries) {
      try {
        const response = await quest.query<QuestDB.InformationSchemaColumn>(
          query,
          { background: true },
        )
        if (!session.isCurrent()) return

        if (response?.type === QuestDB.Type.DQL) {
          dispatch(actions.query.setColumns(response.data))
          return
        }
      } catch (error) {
        // Ending the session interrupted the request: no fallback is sent
        // without the login's credentials.
        if (endedFor(session, error)) return
        lastError = error
        // The server ran no query, so it may well support this one. Otherwise,
        // let's try another query.
        if (isAuthFailure(error)) break
      }
    }

    recordRenewalFailure(lastError)
    dispatchState({ view: View.error })
  }

  const copySchemasToClipboard = async () => {
    void trackEvent(ConsoleEvent.SCHEMA_COPY_MULTIPLE)
    if (!tables) return
    const tablesWithError: SelectedTable[] = []
    const ddls = await Promise.all(
      selectedTables.map(async (table) => {
        try {
          const response = await quest.showDDL(table.name, table.type)

          if (response?.type === QuestDB.Type.DQL && response.data?.[0]?.ddl) {
            return response.data[0].ddl
          }
          tablesWithError.push(table)
        } catch (error) {
          tablesWithError.push(table)
        }
      }),
    )
    if (tablesWithError.length === 0) {
      void copyToClipboard(ddls.join("\n\n"))
      toast.success("Schemas copied to clipboard")
    } else {
      const tableNames = tablesWithError
        .map((t) => t.name)
        .sort()
        .join(", ")
      toast.error(`Cannot copy schemas from tables: ${tableNames}`)
    }
    setSelectOpen(false)
  }

  const handleAddMetricsBuffer = useCallback(async () => {
    void trackEvent(ConsoleEvent.METRIC_TAB_OPEN)
    const last1h = metricDurations.find(
      (d) => d.dateFrom === "now-1h" && d.dateTo === "now",
    ) as Duration
    await addBuffer({
      metricsViewState: {
        metrics: [],
        dateFrom: last1h.dateFrom,
        dateTo: last1h.dateTo,
        refreshRate: RefreshRate.AUTO,
        viewMode: MetricViewMode.GRID,
      },
    })
  }, [addBuffer])

  useEffect(() => {
    void fetchTables()
    void fetchColumns()

    eventBus.subscribe<ErrorResult>(EventType.MSG_CONNECTION_ERROR, (error) => {
      if (error) {
        errorRef.current = error
        setLoadingError(error)
      }
    })

    eventBus.subscribe<ErrorResult>(EventType.MSG_CONNECTION_OK, () => {
      // The connection has been re-established, and we have an error in memory
      if (errorRef.current !== null) {
        void fetchTables()
        void fetchColumns()
      }
    })
  }, [])

  const focusListener = useCallback(() => {
    const now = Date.now()
    if (
      listenerActiveRef.current &&
      now - latestFocusChangeTimestampRef.current > 10_000
    ) {
      latestFocusChangeTimestampRef.current = now
      void fetchTables()
      void fetchColumns()
    }
  }, [])

  useEffect(() => {
    if (autoRefreshTables) {
      eventBus.subscribe(EventType.MSG_QUERY_SCHEMA, () => {
        void fetchTables()
        void fetchColumns()
      })

      window.addEventListener("focus", focusListener)
      setFocusListenerActive(true)
      listenerActiveRef.current = true
    } else if (focusListenerActive) {
      eventBus.unsubscribe(EventType.MSG_QUERY_SCHEMA)

      window.removeEventListener("focus", focusListener)
      setFocusListenerActive(false)
      listenerActiveRef.current = false
    }
  }, [autoRefreshTables])

  useEffect(
    () =>
      subscribeTableStatusUpdate(
        ({ tableName, kind, table, matView, view, liveView }) => {
          const isTargetTable = (row: QuestDB.Table) =>
            row.table_name === tableName && QuestDB.getTableKind(row) === kind
          const isTargetView = (row: { view_name: string }) =>
            row.view_name === tableName

          setTables(
            (prev) => prev && patchRowStatus(prev, isTargetTable, table),
          )
          setMaterializedViews(
            (prev) => prev && patchRowStatus(prev, isTargetView, matView),
          )
          setViews((prev) => prev && patchRowStatus(prev, isTargetView, view))
          setLiveViews(
            (prev) => prev && patchRowStatus(prev, isTargetView, liveView),
          )
        },
      ),
    [],
  )

  const catalogByKind = useMemo(() => {
    if (!selectOpen || !tables) return

    const byKind = {
      table: new Map<string, number>(),
      matview: new Map<string, number>(),
      liveview: new Map<string, number>(),
      view: new Map<string, number>(),
    }
    for (const table of tables) {
      byKind[QuestDB.getTableKind(table)].set(table.table_name, table.id)
    }
    return byKind
  }, [selectOpen, tables])

  const allSelected =
    selectedTables.length === tables?.length &&
    selectedTables.every(({ type, name }) => catalogByKind?.[type].has(name))

  const suspendedTablesCount = useMemo(
    () => tables?.filter((t) => t.table_suspended).length ?? 0,
    [tables],
  )
  const editableSections = editableGroups?.sections
  const bulkMove = useMemo(() => {
    const kind = selectedTables[0]?.type
    if (!kind || !catalogByKind || groupWritePending) return
    const section = editableSections?.[kind]
    if (!section) return

    const catalog = catalogByKind[kind]
    const objectIds: number[] = []
    for (const { name, type } of selectedTables) {
      const id = catalog.get(name)
      if (type !== kind || id === undefined) return
      objectIds.push(id)
    }
    return { kind, objectIds, ...getMoveTargets(section, objectIds) }
  }, [catalogByKind, editableSections, groupWritePending, selectedTables])

  useEffect(() => {
    if (suspendedTablesCount === 0 && filterSuspendedOnly) {
      setFilterSuspendedOnly(false)
    }
  }, [suspendedTablesCount, filterSuspendedOnly])

  return (
    <Wrapper ref={innerRef} {...rest}>
      <Panel.Header
        afterTitle={
          <div
            style={{
              display: "flex",
              marginRight: "0.4rem",
              justifyContent: "space-between",
              flex: 1,
            }}
          >
            <Toolbar
              suspendedTablesCount={suspendedTablesCount}
              filterSuspendedOnly={filterSuspendedOnly}
              setFilterSuspendedOnly={setFilterSuspendedOnly}
            />
            {tables && (
              <Box align="center" gap="0.2rem">
                {selectOpen && !editableGroups && (
                  <Tooltip
                    delay={350}
                    placement="bottom"
                    content="Copy schemas to clipboard"
                  >
                    <Button
                      aria-label="Copy schemas to clipboard"
                      variant="ghost"
                      data-hook="schema-copy-to-clipboard-button"
                      disabled={selectedTables.length === 0}
                      onClick={copySchemasToClipboard}
                    >
                      <FileCopy size="18px" aria-hidden="true" />
                    </Button>
                  </Tooltip>
                )}
                {selectOpen && editableGroups && (
                  <DropdownMenu.Root>
                    <Tooltip delay={350} content="Selection actions">
                      <DropdownMenu.Trigger
                        asChild
                        disabled={selectedTables.length === 0}
                      >
                        <Button variant="ghost" aria-label="Selection actions">
                          <DotsThreeVerticalIcon
                            size={20}
                            weight="bold"
                            aria-hidden="true"
                          />
                        </Button>
                      </DropdownMenu.Trigger>
                    </Tooltip>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content sideOffset={4} align="end">
                        <DropdownMenu.Item
                          icon={<FileCopy size="16px" />}
                          onSelect={() => void copySchemasToClipboard()}
                        >
                          Copy schemas to clipboard
                        </DropdownMenu.Item>
                        {bulkMove?.destinations.length ? (
                          <DropdownMenu.Sub>
                            <DropdownMenu.SubTrigger>
                              Move to group
                            </DropdownMenu.SubTrigger>
                            <DropdownMenu.SubContent>
                              {bulkMove.destinations.map(({ id, name }) => (
                                <DropdownMenu.Item
                                  key={id}
                                  onSelect={() =>
                                    void moveGroup(
                                      bulkMove.kind,
                                      bulkMove.objectIds,
                                      id,
                                      true,
                                    )
                                  }
                                >
                                  {name}
                                </DropdownMenu.Item>
                              ))}
                            </DropdownMenu.SubContent>
                          </DropdownMenu.Sub>
                        ) : null}
                        {bulkMove?.groupedIds.length ? (
                          <DropdownMenu.Item
                            onSelect={() =>
                              void moveGroup(
                                bulkMove.kind,
                                bulkMove.groupedIds,
                                null,
                                true,
                              )
                            }
                          >
                            Remove from group
                          </DropdownMenu.Item>
                        ) : null}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                )}

                {selectOpen && (
                  <Tooltip
                    delay={350}
                    placement="bottom"
                    content={allSelected ? "Deselect all" : "Select all"}
                  >
                    <Button
                      variant="ghost"
                      data-hook="schema-select-all-button"
                      onClick={() => {
                        if (allSelected) {
                          setSelectedTables([])
                        } else if (catalogByKind) {
                          const selection: SelectedTable[] = []
                          for (const type of Object.keys(
                            catalogByKind,
                          ) as QuestDB.TableKind[]) {
                            for (const name of catalogByKind[type].keys()) {
                              selection.push({ name, type })
                            }
                          }
                          setSelectedTables(selection)
                        }
                      }}
                    >
                      <Checkbox visible checked={allSelected} />
                    </Button>
                  </Tooltip>
                )}

                {selectOpen && (
                  <Tooltip delay={350} placement="bottom" content="Cancel">
                    <Button
                      data-hook="schema-cancel-select-button"
                      variant="ghost"
                      onClick={() => setSelectOpen(false)}
                    >
                      <Close size="18px" />
                    </Button>
                  </Tooltip>
                )}

                {!selectOpen && (
                  <Tooltip delay={350} placement="bottom" content="Add metrics">
                    <ToolbarToggleButton
                      aria-label="Add metrics"
                      data-hook="schema-add-metrics-button"
                      onClick={handleAddMetricsBuffer}
                      selected={false}
                    >
                      <AddChart size="20px" />
                    </ToolbarToggleButton>
                  </Tooltip>
                )}
                {!selectOpen && (
                  <Tooltip delay={350} placement="right" content="Select">
                    <ToolbarToggleButton
                      aria-label="Select tables"
                      data-hook="schema-select-button"
                      onClick={() => setSelectOpen(true)}
                      selected={false}
                      disabled={tables?.length === 0}
                    >
                      <CheckboxCircle size="18px" />
                    </ToolbarToggleButton>
                  </Tooltip>
                )}

                {!selectOpen && (
                  <Tooltip
                    delay={350}
                    placement="right"
                    content={`Auto refresh ${autoRefreshTables ? "enabled" : "disabled"}`}
                  >
                    <ToolbarToggleButton
                      aria-label={`Auto refresh ${
                        autoRefreshTables ? "enabled" : "disabled"
                      }`}
                      data-hook="schema-auto-refresh-button"
                      onClick={() => {
                        updateSettings(
                          StoreKey.AUTO_REFRESH_TABLES,
                          !autoRefreshTables,
                        )
                        void fetchTables()
                        void fetchColumns()
                      }}
                      selected={autoRefreshTables}
                    >
                      <Refresh size="18px" />
                    </ToolbarToggleButton>
                  </Tooltip>
                )}
              </Box>
            )}
          </div>
        }
      />

      <Content _loading={state.view === View.loading}>
        {sharedGroups.status === "loading" && (
          <div role="status">Loading schema groups...</div>
        )}
        {sharedGroups.status === "unavailable" && (
          <div role="alert">{sharedGroups.error}</div>
        )}
        {groupError && <div role="alert">{groupError}</div>}
        {groupWritePending && <div role="status">Saving group changes...</div>}
        <VirtualTables
          tables={tables ?? []}
          materializedViews={materializedViews}
          views={views}
          liveViews={liveViews}
          filterSuspendedOnly={filterSuspendedOnly}
          state={state}
          loadingError={loadingError}
          groups={sharedGroups.sections}
          groupActions={
            editableGroups
              ? {
                  pending: groupWritePending,
                  edit: openGroupDialog,
                  move: (kind, objectIds, groupId) =>
                    void moveGroup(kind, objectIds, groupId),
                }
              : undefined
          }
        />
      </Content>
      {groupDialog && (
        <GroupEditDialog
          groups={sharedGroups.sections[groupDialog.kind]?.groups ?? []}
          kind={groupDialog.kind}
          group={groupDialog.group}
          onClose={() => setGroupDialog(null)}
          onApply={applyGroup}
        />
      )}
    </Wrapper>
  )
}

const SchemaWithRefAndProvider = (props: Props, ref: Ref<HTMLDivElement>) => (
  <SchemaProvider>
    <Schema {...props} innerRef={ref} />
  </SchemaProvider>
)

export default forwardRef(SchemaWithRefAndProvider)
