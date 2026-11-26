import React, { useState, type ReactNode } from "react"
import styled from "styled-components"
import {
  Box,
  Button,
  Dialog,
  ForwardRef,
  Input,
  Overlay,
  Text,
} from "../../components"
import { getTableKindLabel, type TableKind } from "../../utils/questdb/types"
import {
  groupKinds,
  validateGroupName,
  type GroupOperation,
  type SchemaGroup,
} from "./schemaGroups"

const Content = styled(Dialog.Content)`
  padding: 0;
  overflow: hidden;
`

const Body = styled.div`
  display: grid;
  gap: 1.6rem;
  padding: 2rem;
`

const GroupList = styled.div`
  display: grid;
  gap: 0.8rem;
  max-height: 24rem;
  overflow-y: auto;
`

const GroupButton = styled(Button)`
  flex: 1;
  justify-content: flex-start;
`

const CreateForm = styled.form`
  display: flex;
  align-items: center;
  gap: 0.8rem;
`

type Apply = (operation: GroupOperation) => Promise<"saved" | "conflict">

const useGroupOperation = (onApply: Apply) => {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (operation: GroupOperation) => {
    if (pending) return false
    setPending(true)
    setError(null)
    try {
      if ((await onApply(operation)) === "saved") return true
      setError("The group layout changed. Your edit was not saved.")
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Could not save group changes.",
      )
    } finally {
      setPending(false)
    }
    return false
  }

  return { pending, error, setError, run }
}

const DialogShell = ({
  title,
  description,
  doneLabel,
  error,
  pending,
  onClose,
  children,
}: {
  title: string
  description: string
  doneLabel: string
  error: string | null
  pending: boolean
  onClose: () => void
  children: ReactNode
}) => (
  <Dialog.Root open onOpenChange={(open) => !open && !pending && onClose()}>
    <Dialog.Portal>
      <ForwardRef>
        <Overlay primitive={Dialog.Overlay} />
      </ForwardRef>

      <Content>
        <Dialog.Title>{title}</Dialog.Title>
        <Body>
          <Dialog.Description>{description}</Dialog.Description>
          {children}
          {error && (
            <div role="alert">
              <Text color="statusDanger">{error}</Text>
            </div>
          )}
        </Body>
        <Dialog.ActionButtons>
          <Dialog.Close asChild>
            <Button type="button" variant="secondary" disabled={pending}>
              {doneLabel}
            </Button>
          </Dialog.Close>
        </Dialog.ActionButtons>
      </Content>
    </Dialog.Portal>
  </Dialog.Root>
)

type ManageProps = {
  groups: SchemaGroup[]
  kind: TableKind
  onKindChange: (kind: TableKind) => void
  onClose: () => void
  onApply: Apply
}

export const ManageGroupsDialog = ({
  groups,
  kind,
  onKindChange,
  onClose,
  onApply,
}: ManageProps) => {
  const { pending, error, setError, run } = useGroupOperation(onApply)
  const [groupName, setGroupName] = useState("")
  const [deleteGroup, setDeleteGroup] = useState<SchemaGroup | null>(null)

  const selectKind = (option: TableKind) => {
    setError(null)
    setDeleteGroup(null)
    setGroupName("")
    onKindChange(option)
  }

  const handleCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = validateGroupName(groups, groupName)
    if (!result.ok) {
      setError(result.error)
      return
    }
    if (await run({ kind, type: "create", name: result.groupName })) {
      setGroupName("")
    }
  }

  const handleDelete = async (groupId: string) => {
    if (await run({ kind, type: "delete", groupId })) setDeleteGroup(null)
  }

  return (
    <DialogShell
      title="Manage schema groups"
      description="Groups organize schema objects for everyone using this instance."
      doneLabel="Done"
      error={error}
      pending={pending}
      onClose={onClose}
    >
      <Box gap="0.8rem">
        {groupKinds.map((option) => (
          <Button
            key={option}
            type="button"
            variant="secondary"
            aria-pressed={kind === option}
            disabled={pending}
            onClick={() => selectKind(option)}
          >
            {getTableKindLabel(option)}s
          </Button>
        ))}
      </Box>

      <GroupList>
        {groups.length === 0 ? (
          <Text color="contentSecondary">No groups yet.</Text>
        ) : (
          groups.map((group) => (
            <Box key={group.id} align="center" gap="0.8rem">
              <Text>{group.name}</Text>
              <Button
                type="button"
                variant="dangerGhost"
                aria-label={`Delete group ${group.name}`}
                data-hook="table-group-delete-button"
                disabled={pending}
                onClick={() => setDeleteGroup(group)}
              >
                Delete
              </Button>
            </Box>
          ))
        )}
      </GroupList>

      {deleteGroup !== null && (
        <>
          <Text>
            Delete {deleteGroup.name} and remove all its members from the group?
          </Text>
          <Box gap="0.8rem">
            <Button
              type="button"
              variant="dangerGhost"
              disabled={pending}
              onClick={() => void handleDelete(deleteGroup.id)}
            >
              Delete group
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => setDeleteGroup(null)}
            >
              Cancel deletion
            </Button>
          </Box>
        </>
      )}

      <CreateForm onSubmit={(event) => void handleCreate(event)}>
        <Input
          aria-label="New group name"
          autoComplete="off"
          data-hook="table-group-name-input"
          disabled={pending}
          onChange={(event) => {
            setGroupName(event.target.value)
            setError(null)
          }}
          placeholder="New group name"
          value={groupName}
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={pending}
          data-hook="table-group-create-button"
        >
          Create group
        </Button>
      </CreateForm>
    </DialogShell>
  )
}

type MoveProps = {
  groups: SchemaGroup[]
  kind: TableKind
  objectIds: number[]
  onClose: () => void
  onMoved: () => void
  onApply: Apply
}

export const MoveToGroupDialog = ({
  groups,
  kind,
  objectIds,
  onClose,
  onMoved,
  onApply,
}: MoveProps) => {
  const { pending, error, run } = useGroupOperation(onApply)
  const label = getTableKindLabel(kind).toLowerCase()

  const move = async (groupId: string | null) => {
    if (await run({ kind, type: "move", objectIds, groupId })) onMoved()
  }

  return (
    <DialogShell
      title={`Move ${label}s to a group`}
      description={`Move ${objectIds.length} selected ${label}${objectIds.length === 1 ? "" : "s"}.`}
      doneLabel="Cancel"
      error={error}
      pending={pending}
      onClose={onClose}
    >
      <GroupButton
        variant="secondary"
        disabled={pending}
        data-hook="table-group-remove-membership"
        onClick={() => void move(null)}
      >
        Remove from group
      </GroupButton>

      <GroupList>
        {groups.length === 0 ? (
          <Text color="contentSecondary">No groups yet.</Text>
        ) : (
          groups.map((group) => (
            <GroupButton
              key={group.id}
              variant="secondary"
              data-hook="table-group-move-button"
              disabled={pending}
              onClick={() => void move(group.id)}
            >
              Move to {group.name}
            </GroupButton>
          ))
        )}
      </GroupList>
    </DialogShell>
  )
}
